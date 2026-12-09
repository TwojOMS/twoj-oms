// Podjazd kuriera DPD z umowy własnej: część serwisu podjazdów, która nie dotyczy Allegro.
// DPD nie ma odczytu złożonego zamówienia kuriera, więc wynik zamówienia jest ostateczny: „potwierdzony”,
// „odrzucony” (po stronie DPD nic nie powstało, rezerwacja paczek zwolniona) albo „nieznany” (zlecenie mogło
// powstać — paczki zostają zarezerwowane do ręcznego sprawdzenia, zamówienie nie jest ponawiane).
import { MODULY_KURIEROW } from '../../../domena/moduly-kurierow.ts';
import { odczytajSzablony } from '../../../domena/szablony-paczek.js';
import { przesylkaUkryta } from '../../../domena/przesylka-stan.js';
import { wczytajUstawienia } from '../../../oms/db/ustawienia.js';

/** Wartość `podjazdy.przewoznik` zlecenia DPD z umowy własnej; `podjazdy.kanal` = klucz kuriera DPD. */
export const PRZEWOZNIK_DPD_UMOWA = 'dpd_umowa';
export const GRUPA_DPD_UMOWA = 'dpd_umowa';
export const KURIER_DPD = MODULY_KURIEROW.dpd.klucz;
export const ETYKIETA_DPD_UMOWA = 'DPD — umowa własna';

/** Parametry paczek zamówienia kuriera (nazwy jak w `zamowKuriera` klienta DPD). */
export const POLA_PACZEK = Object.freeze([
  'liczba',
  'wagaLaczna',
  'wagaMax',
  'dlugoscMax',
  'szerokoscMax',
  'wysokoscMax',
]);

const zaokraglij = (n) => Math.round(n * 100) / 100;

/** Paczka DPD z umowy, którą wolno objąć zamówieniem kuriera; inaczej wyjątek z powodem. */
export function paczkaDpd(p, aktywneZlecenie) {
  const odmowa = (powod) => new Error(`Przesyłka ${p.id}: ${powod}`);
  if (p.kurier !== KURIER_DPD || p.status !== 'nadana' || !p.numer_listu) {
    throw odmowa('to nie jest nadana paczka DPD.');
  }
  if (p.przejeta_at) throw odmowa('paczka została już przejęta.');
  if (przesylkaUkryta(p)) throw odmowa('przesyłka jest ukryta.');
  if (aktywneZlecenie) throw odmowa('dla przesyłki trwa już zlecenie podjazdu.');
  // DPD nie zna identyfikatora przesyłki poza numerem listu — ten sam numer trafia do `shipment_id` rezerwacji.
  return { przesylkaId: p.id, shipmentId: p.numer_listu, numerListu: p.numer_listu, kanal: KURIER_DPD, dpd: true };
}

/** Parametry paczek z domyślnego szablonu: liczba = paczki grupy, łączna waga = liczba × waga szablonu. */
export function domyslnePaczki(db, liczba) {
  const { domyslnyId, szablony } = odczytajSzablony(wczytajUstawienia(db));
  const s = szablony.find((x) => x.id === domyslnyId) ?? szablony[0];
  return {
    liczba,
    wagaLaczna: zaokraglij(liczba * s.waga),
    wagaMax: s.waga,
    dlugoscMax: s.dlugosc,
    szerokoscMax: s.szerokosc,
    wysokoscMax: s.wysokosc,
  };
}

const liczbaZ = (v) => {
  const t = String(v ?? '')
    .trim()
    .replace(',', '.');
  const n = t === '' ? NaN : Number(t);
  return Number.isFinite(n) ? n : NaN;
};

/** Każdy parametr > 0, liczba paczek całkowita. Błąd niesie `pola` — nazwy złych parametrów. */
export function walidujPaczki(paczki) {
  const wynik = {};
  const pola = [];
  for (const k of POLA_PACZEK) {
    const n = liczbaZ(paczki?.[k]);
    if (!(n > 0) || (k === 'liczba' && !Number.isInteger(n))) pola.push(k);
    else wynik[k] = n;
  }
  if (pola.length) {
    throw Object.assign(new Error('Niepoprawne parametry paczek.'), { pola });
  }
  return wynik;
}

/** Klient DPD, który umie podać przedziały i zamówić kuriera; inaczej wyjątek przed jakimkolwiek wywołaniem. */
export function klientDpd(dpdDla) {
  const klient = dpdDla?.() ?? null;
  if (!klient || typeof klient.terminyOdbioru !== 'function' || typeof klient.zamowKuriera !== 'function') {
    throw new Error('Kurier DPD nie jest skonfigurowany.');
  }
  return klient;
}

/** Przedziały odczytane z DPD jako terminy podglądu `{ date, minTime, maxTime }` wybranego dnia. */
export const terminyDpd = (data, przedzialy) =>
  (przedzialy ?? []).map((p) => ({ date: data, minTime: p.od, maxTime: p.do }));

export function grupaDpd({ data, przesylki, odpowiedz, paczki }) {
  return {
    id: GRUPA_DPD_UMOWA,
    rodzaj: PRZEWOZNIK_DPD_UMOWA,
    kanal: KURIER_DPD,
    metoda: PRZEWOZNIK_DPD_UMOWA,
    etykieta: ETYKIETA_DPD_UMOWA,
    kurierOdbierajacy: null,
    przesylki,
    terminy: terminyDpd(data, odpowiedz?.przedzialy),
    diagnoza: null,
    // Surowe przedziały (z `offset` bez interpretacji) i te, których nie dało się odczytać — do szczegółów.
    dpd: {
      przedzialy: (odpowiedz?.przedzialy ?? []).map((p) => ({ range: p.range, offset: p.offset ?? null })),
      nieparsowalne: odpowiedz?.nieparsowalne ?? [],
    },
    paczki,
  };
}

export const opisPaczek = (p) =>
  `paczek: ${p.liczba}, łączna waga ${p.wagaLaczna} kg, najcięższa ${p.wagaMax} kg, ` +
  `największa ${p.dlugoscMax}×${p.szerokoscMax}×${p.wysokoscMax} cm`;

/** Wynik `zamowKuriera` → zapis wiersza `podjazdy`. Potwierdzenie tylko z numerem zlecenia i statusem OK. */
export function wynikZamowieniaDpd(wynik) {
  if (wynik?.stan === 'potwierdzony' && wynik.numer && wynik.status === 'OK') {
    return { stan: 'potwierdzony', pickupId: String(wynik.numer) };
  }
  if (wynik?.stan === 'odrzucony' && !wynik.numer) {
    return { stan: 'odrzucony', bladOpis: wynik.opis || 'DPD odrzuciło zamówienie kuriera.' };
  }
  return {
    stan: 'nieznany',
    pickupId: wynik?.numer ? String(wynik.numer) : null,
    bladOpis:
      `Nieustalony wynik zamówienia kuriera DPD (${wynik?.powod ?? 'odpowiedz_nieczytelna'})` +
      (wynik?.opis ? `: ${wynik.opis}` : ''),
  };
}
