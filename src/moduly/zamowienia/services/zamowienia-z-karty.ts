import type { DatabaseSync } from 'node:sqlite';
import { komunikatDlaOperatora } from '../../../domena/bledy.js';
import { anulowaneEfektywnie, faktyDlaStatusu } from '../../../domena/status-reczny.js';
import { wyliczStatus } from '../../../domena/status.js';
import { parsujZamowienieZKarty } from '../../../domena/zamowienie-z-karty.js';
import { etykietyStatusow } from '../../../oms/db/statusy.js';
import {
  dopiszLog,
  ostatniWpisLogu,
  pobierzZamowienie,
  zapiszFaktyStatusu,
  znajdzZamowieniaPoNumerze,
} from '../../../oms/db/zamowienia.js';
import { czytajStawkeDomyslna } from '../../faktury/db/stawka-vat.js';
import { zwolnionaZFlagi } from '../../faktury/db/zwolnienie-vat.js';
import { numerZamowieniaZKarty, zamowieniePowiazaneZKarta } from '../db/zamowienia-z-karty.ts';
import { zalozZamowienieReczne } from './zamowienie-reczne.js';

type IdentyfikatorZamowienia = { id: number; numer: string };
type WynikZalozenia =
  | ({ rodzaj: 'zalozone' } & IdentyfikatorZamowienia)
  | ({ rodzaj: 'powtorka'; powod: string } & IdentyfikatorZamowienia)
  | { rodzaj: 'kanal_wylaczony' | 'niepoprawne_dane' | 'blad_zapisu'; powod: string };

type StanWysylki = IdentyfikatorZamowienia & { wyslane: boolean; wyslaneAt: string | null; anulowane: boolean };
type WynikRealizacji =
  | { rodzaj: 'brak' }
  | ({ rodzaj: 'odmowa'; status: string; powod: string } & IdentyfikatorZamowienia)
  | ({ rodzaj: 'ustawione'; status: string; wRealizacjiAt: string | null } & IdentyfikatorZamowienia);

type Wplata = {
  id: number;
  kwota: string;
  data: string | null;
  metoda: string | null;
  uwaga: string | null;
  zrodlo: 'reczna' | 'sklep';
  zamowienie_id: number;
  utworzona_at: string;
};

type ZamowienieZWplatami = IdentyfikatorZamowienia & {
  sklep: string;
  oplaconeAt: string | null;
  anulowane: boolean;
  kwotaBrutto: string;
  indywidualne: boolean;
  platnosci: readonly Wplata[];
};
type WynikOdczytuPoNumerze =
  | { rodzaj: 'znalezione'; zamowienie: ZamowienieZWplatami }
  | { rodzaj: 'brak' }
  | { rodzaj: 'wieloznaczne'; liczba: number };

export type UslugaZamowienZKarty = {
  zaloz: (dane: unknown) => WynikZalozenia;
  wRealizacji: (id: number) => Promise<WynikRealizacji>;
  stanWysylki: (id: number) => StanWysylki | null;
  poKarcie: (kartaId: string) => ZamowienieZWplatami | null;
  poNumerze: (numer: string, sklep: string) => WynikOdczytuPoNumerze;
};

type Opcje = {
  kanalIndywidualny: boolean;
  teraz: () => Date;
  opcjeZw: () => { zw: boolean };
  /** Kolejka odesłań statusu do kanałów; `null` — bez odesłania (np. narzędzia demo). */
  wysylkaStatusow: () => { zlec: (ids: number[], o: { kto: string }) => unknown } | null;
};

function powtorka({ id, numer }: IdentyfikatorZamowienia): WynikZalozenia {
  return { rodzaj: 'powtorka', id, numer, powod: 'Zamówienie z tej karty już istnieje.' };
}

function zalozZKarty(db: DatabaseSync, body: unknown, { kanalIndywidualny, teraz, opcjeZw }: Opcje): WynikZalozenia {
  // Bez kanału INDYWIDUALNE raport nie miałby granicy dla nowego zamówienia.
  if (!kanalIndywidualny) {
    return {
      rodzaj: 'kanal_wylaczony',
      powod: 'Kanał zamówień indywidualnych jest wyłączony (OMS_KANAL_INDYWIDUALNY).',
    };
  }
  // Data zapisu i rok serii muszą pochodzić z jednego odczytu zegara.
  const znacznik = teraz().toISOString();
  const flagaZw = opcjeZw();
  let dane;
  try {
    dane = parsujZamowienieZKarty(body ?? {}, {
      stawkaDomyslna: czytajStawkeDomyslna(db, flagaZw),
      ...flagaZw,
      zwolniona: zwolnionaZFlagi(db, flagaZw),
    });
  } catch (e) {
    return { rodzaj: 'niepoprawne_dane', powod: komunikatDlaOperatora(e) };
  }

  // Wczesny odczyt oszczędza próbę zapisu, a równoległych zapisów pilnuje indeks UNIQUE.
  const juz = zamowieniePowiazaneZKarta(db, dane.karta_id);
  if (juz) return powtorka(juz);

  try {
    // Opłaty i progi klienta zbiorczego zmieniłyby kwotę zaakceptowanej oferty.
    const { id, numer } = zalozZamowienieReczne({
      db,
      dane,
      znacznik,
      okresId: null,
      naliczajOplate: false,
      ...flagaZw,
    });
    dopiszLog(db, id, {
      akcja: 'zamowienie.z-karty',
      wynik: `Zalozone z karty ${dane.karta_id} panelu indywidualnego, ${dane.pozycje.length} poz.`,
    });
    return { rodzaj: 'zalozone', id, numer };
  } catch (e) {
    // Numer mógł już zostać nadany, choć zapis pozycji nie doszedł do skutku. Gdy wyjątek
    // zgubi identyfikator (np. jest zamrożony), czas zapisu odróżnia własny wiersz od równoległego.
    // Brak pozycji lub kwoty nie pozwala ich odróżnić, bo zamówienie bez pozycji jest dozwolone.
    let zamowienieId =
      e && typeof e === 'object' && 'zamowienieId' in e && typeof e.zamowienieId === 'number' ? e.zamowienieId : null;
    if (!zamowienieId) {
      const wiersz = zamowieniePowiazaneZKarta(db, dane.karta_id);
      if (wiersz && wiersz.utworzoneAt !== znacznik) return powtorka(wiersz);
      if (wiersz) zamowienieId = wiersz.id;
    }

    const opis = e && typeof e === 'object' && 'message' in e ? e.message : undefined;
    dopiszLog(db, zamowienieId, { akcja: 'zamowienie.z-karty', wynik: `BŁĄD ZAPISU: ${opis}` });

    const numer = zamowienieId ? numerZamowieniaZKarty(db, zamowienieId) : null;
    const slad = numer ?? (zamowienieId ? `nr wewnętrzny ${zamowienieId}` : null);
    return {
      rodzaj: 'blad_zapisu',
      powod: `${komunikatDlaOperatora(e)}${slad ? ` Zamówienie zdążyło powstać (${slad}) — dokończ je w OMS-ie zamiast zakładać drugie.` : ''}`,
    };
  }
}

async function ustawWRealizacji(
  db: DatabaseSync,
  id: number,
  { wysylkaStatusow, teraz }: Opcje,
): Promise<WynikRealizacji> {
  const z = Number.isFinite(id) ? pobierzZamowienie(db, id) : null;
  if (!z) return { rodzaj: 'brak' };

  // Spóźniona akceptacja projektu mogłaby ponownie dopuścić wysłaną paczkę do nadania.
  const odmowa = z.wyslane_at
    ? 'Zamówienie jest już wysłane — status zostaje bez zmian.'
    : anulowaneEfektywnie(z)
      ? 'Zamówienie jest anulowane — status zostaje bez zmian.'
      : z.zwrot_at || z.ma_zwrot
        ? 'Zamówienie ma zarejestrowany zwrot — status zostaje bez zmian.'
        : null;
  if (odmowa) {
    dopiszLog(db, id, { akcja: 'status.automat', wynik: `ODMOWA: akceptacja projektu w panelu, ale ${odmowa}` });
    return { rodzaj: 'odmowa', id: z.id, numer: z.numer, status: wyliczStatus(z), powod: odmowa };
  }

  const statusyWlasne: readonly { klucz: string; jak: string }[] = z.statusy_wlasne ?? [];
  const zachowajEtap = statusyWlasne.some((s) => s.klucz === z.status_wlasny && s.jak === 'w_realizacji');
  zapiszFaktyStatusu(db, id, {
    ...faktyDlaStatusu(z, 'w_realizacji', { teraz: teraz().toISOString() }),
    zachowaj_status_wlasny: zachowajEtap,
  });

  // Ponowny odczyt panelu nie powinien powielać w dzienniku tej samej akceptacji.
  const wpis = `AUTOMAT: klient zaakceptował projekt w panelu indywidualnym — status: ${etykietyStatusow(db).w_realizacji}`;
  if (ostatniWpisLogu(db, id, 'status.automat')?.wynik !== wpis) {
    dopiszLog(db, id, { akcja: 'status.automat', wynik: wpis });
  }

  // Do kanału status jedzie kolejką w tle — akceptacja nie czeka na sklep.
  wysylkaStatusow()?.zlec([id], { kto: 'automat' });

  const po = pobierzZamowienie(db, id);
  return {
    rodzaj: 'ustawione',
    id: po.id,
    numer: po.numer,
    status: wyliczStatus(po),
    wRealizacjiAt: po.w_realizacji_at,
  };
}

function stanWysylki(db: DatabaseSync, id: number): StanWysylki | null {
  const z = Number.isFinite(id) ? pobierzZamowienie(db, id) : null;
  if (!z) return null;
  return {
    id: z.id,
    numer: z.numer,
    wyslane: Boolean(z.wyslane_at),
    wyslaneAt: z.wyslane_at ?? null,
    anulowane: Boolean(z.anulowane),
  };
}

function zWplatami(z: NonNullable<ReturnType<typeof pobierzZamowienie>>): ZamowienieZWplatami {
  // Odczyt zamówienia oblicza pokrycie kwoty z listy wpłat, również przy zamówieniu ręcznym.
  return {
    id: z.id,
    numer: z.numer,
    sklep: z.sklep,
    oplaconeAt: z.oplacone_at,
    anulowane: Boolean(z.anulowane),
    kwotaBrutto: z.kwota_brutto,
    indywidualne: Boolean(z.indywidualne),
    platnosci: z.platnosci,
  };
}

function poNumerze(db: DatabaseSync, numer: string, sklep: string): WynikOdczytuPoNumerze {
  // Sklepy numerują niezależnie. Nawet w jednym sklepie mogą istnieć dwa trafienia.
  const ids: number[] = znajdzZamowieniaPoNumerze(db, numer);
  const trafienia = ids.map((id) => pobierzZamowienie(db, id)).filter((z) => z && z.sklep === sklep);
  if (!trafienia.length) return { rodzaj: 'brak' };
  if (trafienia.length > 1) return { rodzaj: 'wieloznaczne', liczba: trafienia.length };
  return { rodzaj: 'znalezione', zamowienie: zWplatami(trafienia[0]) };
}

export function utworzUslugeZamowienZKarty(db: DatabaseSync, opcje: Opcje): UslugaZamowienZKarty {
  return {
    zaloz: (dane) => zalozZKarty(db, dane, opcje),
    wRealizacji: (id) => ustawWRealizacji(db, id, opcje),
    stanWysylki: (id) => stanWysylki(db, id),
    poKarcie: (kartaId) => {
      const wiazanie = zamowieniePowiazaneZKarta(db, kartaId);
      const zamowienie = wiazanie && pobierzZamowienie(db, wiazanie.id);
      return zamowienie ? zWplatami(zamowienie) : null;
    },
    poNumerze: (numer, sklep) => poNumerze(db, numer, sklep),
  };
}
