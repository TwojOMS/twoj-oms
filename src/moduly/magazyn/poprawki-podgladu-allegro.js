// Poprawki blokad Allegro na podglądzie ofert: pole dla odmowy domeny, wspólne braki kilku kart i zapis całościowy.
// Bez tras i widoku — trasa podglądu woła te funkcje, a zapis idzie tymi samymi funkcjami co karta (sekcja Allegro,
// pola karty, cennik konta), więc dziennik zmian karty jest ten sam.
import { kartaPoId } from '../../oms/db/magazyn.js';
import {
  usunWyjatekCennika,
  wyjatekCennika,
  zapiszWyjatekCennika,
  zrodloWyjatkuCennika,
} from '../../oms/db/cenniki-kart.ts';
import { dlugoscNazwyAllegro, LIMIT_NAZWY } from '../../domena/allegro-oferta-z-karty.js';
import { WERSJA_OPISU_KATEGORII } from '../../domena/tresc-oferty-allegro.js';
import { STAWKI_VAT } from '../../domena/vat.js';
import { zapiszKarteAllegro, zmianyAllegroZFormularza } from './karta-allegro-formularz.js';
import { bladWyboruCennika } from './services/cenniki-kont.js';
import { transakcjaOfert } from './services/przejecie-ofert-erli.js';

/**
 * @typedef {{ wartosc: string, nazwa: string }} Opcja
 * @typedef {{ pole: string, rodzaj: 'lista'|'liczba'|'tekst'|'kategoria'|'nazwa'|'wymiary'|'cena', etykieta: string,
 *   opcje?: Opcja[], jednostka?: string|null, limit?: number, obecna?: string, pola?: { pole: string, etykieta: string, jednostka?: string }[] }} PolePoprawki
 * @typedef {{ kod: string, tekst: string, parametrId?: string, kategoriaId?: string, powod?: string }} OdmowaDomeny
 * @typedef {OdmowaDomeny & { pole: PolePoprawki | null }} OdmowaWiersza
 * @typedef {{ id: number, bledy: OdmowaWiersza[] }} WierszPoprawek
 * @typedef {{ klucz: string, etykieta: string, tekst: string, pole: PolePoprawki, kartaIds: number[] }} GrupaBrakow
 * @typedef {{ karta: { nazwa: string, nazwaAllegro: string|null }, opisKategorii: (kategoriaId: string) => any,
 *   stawkiVat?: readonly string[] }} KontekstPoprawki
 */

const napis = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const idTekst = (v) => (v == null ? null : napis(String(v)));
/** Wartość pola formularza: tekst po przycięciu, pusty = brak poprawki; pole powtórzone → ostatnia niepusta. */
const wartoscPola = (body, nazwa) => {
  const v = body?.[nazwa];
  return (Array.isArray(v) ? v : [v]).map(napis).findLast((x) => x !== null) ?? null;
};

export const nazwaPolaWiersza = (kartaId, pole) => `poprawka_${kartaId}__${pole}`;
export const nazwaPolaWspolnego = (klucz) => `wspolne__${klucz}`;
/** Cennik wiersza — ta sama nazwa co w podglądzie ERLI. */
export const nazwaCennikaWiersza = (kartaId) => `cennik_${kartaId}`;

// Ten sam podział typów co sekcja Allegro karty (`TYPY_LICZBOWE` w `karta.js`).
const TYPY_LICZBOWE = new Set(['integer', 'float']);
const POLA_WYMIAROW = [
  { pole: 'szerokosc_cm', etykieta: 'Szerokość', jednostka: 'cm' },
  { pole: 'wysokosc_cm', etykieta: 'Wysokość', jednostka: 'cm' },
  { pole: 'glebokosc_cm', etykieta: 'Głębokość', jednostka: 'cm' },
];
// Cennik rozmiaru odmawia także karcie bez wagi, więc odmowa „brak wymiarów” ma zawsze też pole wagi.
const POLE_WAGI = { pole: 'waga_kg', etykieta: 'Waga', jednostka: 'kg' };
const POLE_EAN = { pole: 'ean', rodzaj: 'tekst', etykieta: 'EAN' };
const POLE_KATEGORII = { pole: 'kategoria', rodzaj: 'kategoria', etykieta: 'Kategoria Allegro' };

/**
 * Opisy kategorii z pamięci `kanaly_kategorie` — ten sam odczyt co sekcja Allegro karty (`opisKategoriiAllegro`
 * w `karta.js`): najświeższy opis wersji 2 z kont środowiska, więc pole i zapis widzą ten sam opis.
 */
function czytnikOpisowKategorii(db, srodowisko) {
  let konta = [];
  try {
    konta = db
      .prepare("SELECT klucz FROM kanaly_sprzedazy WHERE typ = 'allegro' AND srodowisko = ?")
      .all(srodowisko)
      .map((w) => String(w.klucz));
  } catch {
    konta = [];
  } // baza bez modułu kanałów
  const zapytanie = db.prepare(
    'SELECT polaczenie, parametry_json FROM kanaly_kategorie WHERE kategoria_id = ? ORDER BY pobrano_at DESC',
  );
  return (kategoriaId) => {
    const kategoria = idTekst(kategoriaId);
    if (!kategoria) return null;
    for (const w of zapytanie.all(kategoria)) {
      if (konta.length && !konta.includes(String(w.polaczenie))) continue;
      let zapis = null;
      try {
        zapis = JSON.parse(String(w.parametry_json));
      } catch {
        continue;
      }
      if (!zapis || Array.isArray(zapis) || zapis.wersja !== WERSJA_OPISU_KATEGORII) continue;
      return { parametry: Array.isArray(zapis.parametry) ? zapis.parametry.filter((p) => idTekst(p?.id)) : [] };
    }
    return null;
  };
}

/**
 * Kontekst `polePoprawki` dla jednej karty: nazwa skuteczna dla Allegro (nadpisanie karty → nazwa karty) i opisy
 * kategorii z pamięci środowiska.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} kartaId
 * @param {'produkcja'|'sandbox'} srodowisko
 * @returns {KontekstPoprawki}
 */
export function kontekstPoprawki(db, kartaId, srodowisko) {
  const karta = /** @type {any} */ (db.prepare('SELECT nazwa FROM karty_produktow WHERE id = ?').get(kartaId));
  const ka = /** @type {any} */ (db.prepare('SELECT nazwa FROM karty_allegro WHERE karta_id = ?').get(kartaId));
  return {
    karta: { nazwa: String(karta?.nazwa ?? ''), nazwaAllegro: napis(ka?.nazwa) },
    opisKategorii: czytnikOpisowKategorii(db, srodowisko),
    stawkiVat: STAWKI_VAT,
  };
}

/** Pole parametru z opisu kategorii; `null`, gdy opisu albo parametru nie ma lub słownik nie trafił do pamięci. */
function poleParametru(blad, kontekst) {
  const parametrId = idTekst(blad.parametrId);
  const opis = parametrId ? kontekst.opisKategorii(String(blad.kategoriaId ?? '')) : null;
  const p = opis?.parametry?.find((x) => idTekst(x?.id) === parametrId);
  if (!p) return null;
  const pole = `parametr:${parametrId}`;
  const etykieta = napis(p.nazwa) || `Parametr ${parametrId}`;
  if (Array.isArray(p.slownik) && p.slownik.length) {
    const opcje = p.slownik
      .filter((w) => idTekst(w?.id))
      .map((w) => ({ wartosc: String(w.id), nazwa: napis(w.wartosc) || String(w.id) }));
    return { pole, rodzaj: 'lista', etykieta, opcje };
  }
  // Słownik bez wartości w pamięci (wycięty jako za długi): tekst wpisany w pole poszedłby jako wartość, nie id.
  if (p.typ === 'dictionary' || p.slownikWyciety) return null;
  if (TYPY_LICZBOWE.has(p.typ)) return { pole, rodzaj: 'liczba', etykieta, jednostka: napis(p.jednostka) };
  return { pole, rodzaj: 'tekst', etykieta };
}

/**
 * Pole poprawki dla odmowy domeny (`ofertaAllegroKarty(...).bledy[]`) albo `null`, gdy odmowy nie da się
 * poprawić na podglądzie (zdjęcia, opis, GPSR, marka, ustawienia konta, opis kategorii, cena konta…).
 * @param {OdmowaDomeny} blad
 * @param {KontekstPoprawki} kontekst
 * @returns {PolePoprawki | null}
 */
export function polePoprawki(blad, kontekst) {
  switch (blad?.kod) {
    case 'parametr':
      return poleParametru(blad, kontekst);
    case 'kategoria':
    case 'kategoria-nie-lisc':
      return { ...POLE_KATEGORII };
    case 'nazwa':
      return {
        pole: 'nazwa',
        rodzaj: 'nazwa',
        etykieta: 'Nazwa dla Allegro',
        limit: LIMIT_NAZWY,
        obecna: kontekst.karta.nazwaAllegro ?? kontekst.karta.nazwa,
      };
    case 'gtin':
    case 'kategoria-bez-produktow':
      return { ...POLE_EAN };
    case 'cennik':
      return blad.powod === 'brak-wymiarow'
        ? {
            pole: 'wymiary',
            rodzaj: 'wymiary',
            etykieta: 'Wymiary i waga',
            pola: [...POLA_WYMIAROW, POLE_WAGI].map((p) => ({ ...p })),
          }
        : null;
    case 'vat':
      return {
        pole: 'stawka_vat',
        rodzaj: 'lista',
        etykieta: 'Stawka VAT',
        opcje: (kontekst.stawkiVat ?? STAWKI_VAT).map((s) => ({ wartosc: s, nazwa: `${s}%` })),
      };
    case 'cena':
      return blad.powod === 'cena-karty'
        ? { pole: 'cena_zl', rodzaj: 'cena', etykieta: 'Cena brutto karty (zł)' }
        : null;
    default:
      return null;
  }
}

/**
 * Powód odmowy przy polu poprawki: jedno zdanie z pól odmowy (`kod`, `powod`) i deskryptora pola — bez tekstu
 * domeny, który niesie też instrukcję naprawy na karcie. Odmowa spoza listy → tekst domeny.
 * @param {OdmowaDomeny} blad
 * @param {PolePoprawki} pole
 * @returns {string}
 */
export function powodOdmowyZPolem(blad, pole) {
  switch (blad?.kod) {
    case 'parametr':
      return `brak parametru „${pole.etykieta}”.`;
    case 'kategoria':
      return 'brak kategorii Allegro.';
    case 'kategoria-nie-lisc':
      return 'brak najniższej kategorii Allegro.';
    case 'nazwa': {
      const dlugosc = pole.obecna ? dlugoscNazwyAllegro(pole.obecna) : 0;
      return dlugosc ? `nazwa dla Allegro ma ${dlugosc} znaków (najwyżej ${LIMIT_NAZWY}).` : 'brak nazwy dla Allegro.';
    }
    case 'gtin':
    case 'kategoria-bez-produktow':
      return 'brak EAN.';
    case 'cennik':
      return 'brak wymiarów i wagi.';
    case 'vat':
      return 'brak stawki VAT obsługiwanej przez Allegro.';
    case 'cena':
      return 'brak ceny brutto karty.';
    default:
      return blad?.tekst ?? '';
  }
}

/** Klucz wspólnego braku albo `null` (EAN, nazwa, wymiary i cena są różne na każdej karcie — nigdy wspólne). */
function kluczWspolny(b) {
  if (b.kod === 'parametr') {
    const kategoria = idTekst(b.kategoriaId);
    const parametr = idTekst(b.parametrId);
    return kategoria && parametr ? `parametr:${kategoria}:${parametr}` : null;
  }
  if (b.kod === 'kategoria') return 'kategoria';
  if (b.kod === 'kategoria-nie-lisc')
    return idTekst(b.kategoriaId) ? `kategoria-nie-lisc:${idTekst(b.kategoriaId)}` : null;
  if (b.kod === 'vat') return 'vat';
  return null;
}

/**
 * Ten sam brak w co najmniej dwóch kartach → jedna grupa (jedno pole nad listą). Powód, etykieta i pole z pierwszej
 * odmowy grupy. Odmowa bez pola (np. podgląd nie-admina) nie tworzy grupy.
 * @param {readonly WierszPoprawek[]} wiersze
 * @returns {GrupaBrakow[]}
 */
export function grupyWspolnychBrakow(wiersze) {
  /** @type {Map<string, GrupaBrakow>} */
  const grupy = new Map();
  for (const w of wiersze ?? []) {
    for (const b of w.bledy ?? []) {
      if (!b?.pole) continue;
      const klucz = kluczWspolny(b);
      if (!klucz) continue;
      const g = grupy.get(klucz);
      if (!g)
        grupy.set(klucz, {
          klucz,
          etykieta: b.pole.etykieta,
          tekst: powodOdmowyZPolem(b, b.pole),
          pole: b.pole,
          kartaIds: [w.id],
        });
      else if (!g.kartaIds.includes(w.id)) g.kartaIds.push(w.id);
    }
  }
  return [...grupy.values()].filter((g) => g.kartaIds.length >= 2);
}

/** Klucze formularza, które przyjmuje pole poprawki (wymiary — trzy pola w cm i waga w kg). */
const kluczePola = (pole) => (pole.pole === 'wymiary' ? (pole.pola ?? []).map((p) => p.pole) : [pole.pole]);
const KLUCZE_ALLEGRO = (klucz) => klucz === 'nazwa' || klucz === 'kategoria' || klucz.startsWith('parametr:');
// Kolejność zapisu Allegro: kategoria przed parametrami — parametry sprawdza opis kategorii po zmianie.
const kolejnoscAllegro = (klucz) => (klucz === 'nazwa' ? 0 : klucz === 'kategoria' ? 1 : 2);
// Pola karty sprawdzane razem — wymiary jedną parą, bo połowiczny wymiar odrzuca dopiero komplet. Waga osobno:
// jej błąd trafia do pola wagi, a sama waga bez wymiarów jest zwykłą poprawką.
const GRUPY_POL_KARTY = [['ean'], POLA_WYMIAROW.map((p) => p.pole), [POLE_WAGI.pole], ['stawka_vat'], ['cena_zl']];

class OdrzuconePoprawki extends Error {}

/**
 * Zapis poprawek z podglądu: pola wiersza, pola wspólne (na każdą kartę grupy z serwera; pole własne wygrywa)
 * i cennik wiersza. Przyjmuje tylko pola, które wiersz oferuje (`wiersze[].bledy[].pole`) — reszta formularza
 * nic nie zapisuje. Całość w jednej transakcji: jedno złe pole → nic nie zapisane, `bledy` przy nazwie pola
 * (pole wspólne → nazwa wspólna; połowiczny wymiar → pierwsze przysłane pole wymiaru), `zmienione: []`.
 * `zmienione` — karty, w których coś zapisano z inną wartością niż dotąd (te same wartości nic nie zapisują).
 * @param {{ db: import('node:sqlite').DatabaseSync, pomoc: { zmianyZFormularza: Function, zapiszKarte: Function },
 *   body: any, wiersze: readonly WierszPoprawek[], grupy: readonly GrupaBrakow[], srodowisko: 'produkcja'|'sandbox',
 *   konto: string, kontoCennikow: { etykieta: string, cenniki: Opcja[] | null } | null, aktor?: string | null }} o
 * @returns {{ poprawki: boolean, bledy: Record<string, string>, wpisane: Record<string, string>, zmienione: number[] }}
 */
export function zapiszPoprawkiZPodgladu({ db, pomoc, body, wiersze, grupy, srodowisko, konto, kontoCennikow, aktor }) {
  /** @type {Record<string, string>} */
  const wpisane = {};
  /** @type {Map<number, { pola: Map<string, { wartosc: string, nazwa: string }>, cennik: string | null, obecny: string, oferowane: Set<string> }>} */
  const plan = new Map();
  for (const w of wiersze ?? []) {
    const id = Number(w.id);
    if (!Number.isSafeInteger(id) || plan.has(id)) continue;
    const pola = new Map();
    for (const b of w.bledy ?? []) {
      if (!b?.pole) continue;
      for (const klucz of kluczePola(b.pole)) {
        const nazwa = nazwaPolaWiersza(id, klucz);
        const wartosc = wartoscPola(body, nazwa);
        if (wartosc === null || pola.has(klucz)) continue;
        pola.set(klucz, { wartosc, nazwa });
        wpisane[nazwa] = wartosc;
      }
    }
    let cennik = null;
    let obecny = '';
    const surowy = body?.[nazwaCennikaWiersza(id)];
    if (kontoCennikow && typeof surowy === 'string') {
      const klucz = { kartaId: id, konto };
      obecny = zrodloWyjatkuCennika(db, klucz)?.rodzaj === 'konto' ? (wyjatekCennika(db, klucz) ?? '') : '';
      if (surowy.trim() !== obecny) {
        cennik = surowy.trim();
        wpisane[nazwaCennikaWiersza(id)] = cennik;
      }
    }
    plan.set(id, {
      pola,
      cennik,
      obecny,
      oferowane: new Set((w.bledy ?? []).flatMap((b) => (b?.pole ? kluczePola(b.pole) : []))),
    });
  }
  // Pole wspólne: członkowie grupy z serwera, tylko wiersze, które to pole oferują; wartość własna wiersza wygrywa.
  for (const g of grupy ?? []) {
    const nazwa = nazwaPolaWspolnego(g.klucz);
    const wartosc = wartoscPola(body, nazwa);
    if (wartosc === null || !g.pole) continue;
    wpisane[nazwa] = wartosc;
    for (const kartaId of g.kartaIds ?? []) {
      const p = plan.get(Number(kartaId));
      if (!p) continue;
      for (const klucz of kluczePola(g.pole)) {
        if (p.oferowane.has(klucz) && !p.pola.has(klucz)) p.pola.set(klucz, { wartosc, nazwa });
      }
    }
  }
  const poprawki = [...plan.values()].some((p) => p.pola.size > 0 || p.cennik !== null);
  if (!poprawki) return { poprawki: false, bledy: {}, wpisane: {}, zmienione: [] };

  /** @type {Record<string, string>} */
  const bledy = {};
  /** @type {number[]} */
  const zmienione = [];
  const teraz = new Date().toISOString();
  const opcjeCennika = { teraz, aktor: aktor ?? null };
  try {
    transakcjaOfert(db, () => {
      for (const [id, p] of plan) {
        if (!p.pola.size && p.cennik === null) continue;
        const karta = kartaPoId(db, id);
        if (!karta) continue;
        let zmieniona = false;
        // Dane Allegro karty: każde pole osobno, żeby odmowę przypisać polu, które ją dało.
        const allegro = [...p.pola.keys()]
          .filter(KLUCZE_ALLEGRO)
          .sort((a, b) => kolejnoscAllegro(a) - kolejnoscAllegro(b));
        for (const klucz of allegro) {
          const { wartosc, nazwa } = /** @type {{ wartosc: string, nazwa: string }} */ (p.pola.get(klucz));
          const w = zmianyAllegroZFormularza(db, karta, { [klucz]: wartosc }, srodowisko);
          if (w.blad) {
            bledy[nazwa] ??= w.blad;
            continue;
          }
          if (w.pola.length) {
            zapiszKarteAllegro(db, id, w.zmiany, w.pola, teraz);
            zmieniona = true;
          }
        }
        // Pola karty: ta sama funkcja i ten sam zapis co formularz karty.
        const zmiany = {};
        for (const klucze of GRUPY_POL_KARTY) {
          const przyslane = klucze.filter((k) => p.pola.has(k));
          if (!przyslane.length) continue;
          const wycinek = Object.fromEntries(przyslane.map((k) => [k, p.pola.get(k)?.wartosc]));
          const w = pomoc.zmianyZFormularza(db, karta, wycinek, { podglad: true });
          if (w.blad) {
            const nazwa = /** @type {string} */ (p.pola.get(przyslane[0])?.nazwa);
            bledy[nazwa] ??= w.blad;
          } else Object.assign(zmiany, w.zmiany);
        }
        // Wartość równa tej na karcie to nie zmiana — bez zapisu i bez komunikatu „Zapisano poprawki.”.
        for (const [kolumna, wartosc] of Object.entries(zmiany))
          if ((karta[kolumna] ?? null) === wartosc) delete zmiany[kolumna];
        if (Object.keys(zmiany).length) {
          pomoc.zapiszKarte(db, id, zmiany);
          zmieniona = true;
        }
        if (p.cennik !== null && kontoCennikow) {
          const blad = bladWyboruCennika(kontoCennikow, p.cennik, p.obecny);
          const klucz = { kartaId: id, konto };
          if (blad) bledy[nazwaCennikaWiersza(id)] = blad;
          else if (p.cennik) zapiszWyjatekCennika(db, { ...klucz, cennik: p.cennik }, opcjeCennika);
          else usunWyjatekCennika(db, klucz, opcjeCennika);
          if (!blad) zmieniona = true;
        }
        if (zmieniona) zmienione.push(id);
      }
      if (Object.keys(bledy).length) throw new OdrzuconePoprawki('odrzucone poprawki z podglądu');
    });
  } catch (e) {
    if (!(e instanceof OdrzuconePoprawki)) throw e;
    return { poprawki: true, bledy, wpisane, zmienione: [] };
  }
  return { poprawki: true, bledy: {}, wpisane, zmienione };
}
