import { fmtDataCzasKrotko } from './format-daty.js';

/** @typedef {'do-odpowiedzi'|'po-autoresponderze'|'zalatwione'} Zakladka */
/** @typedef {'wiadomosc'|'pytanie'|'dyskusja'|'reklamacja'} Rodzaj */
/** @typedef {''|'moje'|'nieprzypisane'} FiltrKto */
/**
 * @typedef {{
 *   kontoId: number|null,
 *   imie: string|null,
 *   login: string|null,
 *   czynne: boolean,
 *   przypisal: {kontoId: number, imie: string|null, login: string|null},
 *   at: string
 * }} Przypisanie
 */

/**
 * Id rozmowy ze sprawy ma postać `sprawa:<issueId>`, zgodną z identyfikatorem w dowodach odpowiedzi.
 * @typedef {{
 *   kanal: string,
 *   konto: string,
 *   id: string,
 *   rozmowca: string,
 *   rodzaj: Rodzaj,
 *   zakladka: Zakladka,
 *   czekaOd: string|null,
 *   termin: string|null,
 *   terminOd?: string|null,
 *   ostatniaTresc: string,
 *   ostatniaAt: string,
 *   maZalaczniki: boolean,
 *   nieprzeczytana: boolean,
 *   zamknietaAt: string|null,
 *   mozeOdpisac: boolean,
 *   mozeZamknac: boolean,
 *   zamowienieId: string|null,
 *   adresZewnetrzny: string|null,
 *   przypisanie: Przypisanie|null
 * }} Rozmowa
 */

/** @type {[Zakladka, string][]} */
export const ZAKLADKI = [
  ['do-odpowiedzi', 'Do odpowiedzi'],
  ['po-autoresponderze', 'Po autoresponderze'],
  ['zalatwione', 'Załatwione'],
];

/**
 * @param {'czeka'|'formulka'|'zalatwione'} stanCzyjRuch
 * @returns {Zakladka}
 */
export function zakladka(stanCzyjRuch) {
  if (stanCzyjRuch === 'czeka') return 'do-odpowiedzi';
  if (stanCzyjRuch === 'formulka') return 'po-autoresponderze';
  return 'zalatwione';
}

/**
 * @param {{odKupujacego: boolean, at: string}[]} wiadomosci
 * @returns {string|null}
 */
export function czekaOd(wiadomosci) {
  let poczatek = null;
  for (const { odKupujacego, at } of wiadomosci.toSorted(chronologicznie)) {
    if (odKupujacego) poczatek ??= at;
    else poczatek = null;
  }
  return poczatek;
}

/** @type {Rodzaj[]} */
export const RODZAJE = ['wiadomosc', 'pytanie', 'dyskusja', 'reklamacja'];

/**
 * @param {{typWiadomosci?: string|null, typSprawy?: string|null}} typ
 * @returns {Rodzaj}
 */
export function rodzaj({ typWiadomosci, typSprawy }) {
  if (typSprawy === 'DISPUTE') return 'dyskusja';
  if (typSprawy === 'CLAIM') return 'reklamacja';
  if (typWiadomosci === 'ASK_QUESTION') return 'pytanie';
  return 'wiadomosc';
}

const MINUTA_MS = 60_000;
const GODZINA_MS = 60 * MINUTA_MS;
export const PROGI = { uwagaH: 4, pilnaH: 24, terminPilnyH: 36 };

/**
 * @param {string|null} czekaOdIso
 * @param {string|null} terminIso
 * @param {Date} teraz
 * @param {boolean} [zamknieta]
 * @returns {'zwykla'|'uwaga'|'pilna'}
 */
export function pilnosc(czekaOdIso, terminIso, teraz, zamknieta = false) {
  if (zamknieta) return 'zwykla';
  const terazMs = teraz.getTime();
  if (terminIso && Date.parse(terminIso) - terazMs < PROGI.terminPilnyH * GODZINA_MS) return 'pilna';
  const czekaH = czekaOdIso ? (terazMs - Date.parse(czekaOdIso)) / GODZINA_MS : 0;
  if (czekaH >= PROGI.pilnaH) return 'pilna';
  if (czekaH >= PROGI.uwagaH) return 'uwaga';
  return 'zwykla';
}

/**
 * @param {Rozmowa[]} rozmowy
 * @param {{zakladka?: Zakladka|'', kanal?: string, rodzaj?: Rodzaj|'', zalaczniki?: boolean, q?: string,
 *   kto?: FiltrKto, kontoId?: number|null}} [filtry]
 * @returns {Rozmowa[]}
 */
export function filtruj(rozmowy, { zakladka, kanal, rodzaj, zalaczniki, q, kto, kontoId } = {}) {
  const szukane = q?.trim().toLocaleLowerCase('pl-PL');
  return rozmowy.filter((rozmowa) => {
    if (!szukane && zakladka && rozmowa.zakladka !== zakladka) return false;
    if (kanal && rozmowa.kanal !== kanal) return false;
    if (rodzaj && rozmowa.rodzaj !== rodzaj) return false;
    if (zalaczniki && !rozmowa.maZalaczniki) return false;
    const p = rozmowa.przypisanie;
    const przypisana = p?.kontoId != null && p.czynne;
    if (kto === 'moje' && (!przypisana || p.kontoId !== kontoId)) return false;
    if (kto === 'nieprzypisane' && przypisana) return false;
    return (
      !szukane ||
      [rozmowa.rozmowca, rozmowa.ostatniaTresc, rozmowa.zamowienieId].some((pole) =>
        pole?.toLocaleLowerCase('pl-PL').includes(szukane),
      )
    );
  });
}

/**
 * @param {Rozmowa[]} rozmowy
 * @param {'najdluzej'|'najnowsze'|'termin'} kolejnosc
 * @returns {Rozmowa[]}
 */
export function sortuj(rozmowy, kolejnosc) {
  return rozmowy.toSorted((a, b) => {
    const najnowsze = Date.parse(b.ostatniaAt) - Date.parse(a.ostatniaAt);
    if (kolejnosc === 'najnowsze') return najnowsze;
    const najdluzej = dataLubKoniec(a.czekaOd) - dataLubKoniec(b.czekaOd) || najnowsze;
    if (kolejnosc === 'termin') return dataLubKoniec(a.termin) - dataLubKoniec(b.termin) || najdluzej;
    return najdluzej;
  });
}

/** @param {string|null} iso */
function dataLubKoniec(iso) {
  return iso == null ? Infinity : Date.parse(iso);
}

/**
 * @param {{at: string}} a
 * @param {{at: string}} b
 */
function chronologicznie(a, b) {
  return Date.parse(a.at) - Date.parse(b.at);
}

/** @param {number} ms */
export function trwanie(ms) {
  const minuty = Math.max(0, Math.floor(ms / MINUTA_MS));
  if (minuty < 1) return 'przed chwilą';
  if (minuty < 60) return `${minuty} min`;
  const godziny = Math.floor(minuty / 60);
  const resztaMinut = minuty % 60;
  if (godziny < 24) return resztaMinut && godziny < 10 ? `${godziny} h ${resztaMinut} min` : `${godziny} h`;
  const dni = Math.floor(godziny / 24);
  const resztaGodzin = godziny % 24;
  return resztaGodzin ? `${dni} d ${resztaGodzin} h` : `${dni} d`;
}

/** @param {number} ms */
function trwanieDoTerminu(ms) {
  if (ms <= 0) return 'termin minął';
  const minuty = Math.floor(ms / MINUTA_MS);
  if (minuty < 60) return `${minuty} min`;
  const godziny = Math.floor(minuty / 60);
  const resztaMinut = minuty % 60;
  if (godziny < 24) {
    return `${godziny} godz.${resztaMinut && godziny < 10 ? ` ${resztaMinut} min` : ''}`;
  }
  const dni = Math.floor(godziny / 24);
  const resztaGodzin = godziny % 24;
  return `${dni} ${dni === 1 ? 'dzień' : 'dni'}${resztaGodzin ? ` ${resztaGodzin} godz.` : ''}`;
}

/**
 * @param {Pick<Rozmowa, 'rodzaj'|'termin'|'terminOd'>} rozmowa
 * @param {Date} teraz
 */
export function pasTerminu({ rodzaj, termin, terminOd }, teraz) {
  const koniec = Date.parse(termin ?? '');
  if (!Number.isFinite(koniec)) return null;

  const data = fmtDataCzasKrotko(new Date(koniec).toISOString());
  const pozostalo = koniec - teraz.getTime();
  const okres = koniec - Date.parse(terminOd ?? '');
  const lagodny = rodzaj === 'reklamacja';
  const opis = lagodny
    ? 'termin ustawowy na odpowiedź na reklamację: 14 dni'
    : 'Allegro rozstrzygnie dyskusję, jeśli nie odpowiesz';
  return {
    doKiedy: `${data.slice(8, 10)}.${data.slice(5, 7)}, ${data.slice(11)}`,
    zostalo: trwanieDoTerminu(pozostalo),
    procent: okres > 0 ? Math.min(100, Math.max(0, 100 * (1 - pozostalo / okres))) : null,
    opis,
    lagodny,
  };
}

/**
 * @param {{watek: string, odKupujacego: boolean, at: string, autoresponder: boolean}[]} wiadomosci
 * @param {string} odIso Początek okna, włącznie.
 * @returns {string}
 */
export function medianaPierwszejOdpowiedzi(wiadomosci, odIso) {
  const od = Date.parse(odIso);
  /** @type {Map<string, {poczatek: number, maOdpowiedz: boolean}>} */
  const watki = new Map();
  const czasy = [];
  for (const { watek, odKupujacego, at, autoresponder } of wiadomosci.toSorted(chronologicznie)) {
    const czas = Date.parse(at);
    if (czas < od) continue;
    const pomiar = watki.get(watek);
    if (odKupujacego && !pomiar) watki.set(watek, { poczatek: czas, maOdpowiedz: false });
    if (!odKupujacego && !autoresponder && pomiar && !pomiar.maOdpowiedz && czas > pomiar.poczatek) {
      czasy.push(czas - pomiar.poczatek);
      pomiar.maOdpowiedz = true;
    }
  }
  if (!czasy.length) return '—';
  czasy.sort((a, b) => a - b);
  const srodek = Math.floor(czasy.length / 2);
  return trwanie(czasy.length % 2 ? czasy[srodek] : (czasy[srodek - 1] + czasy[srodek]) / 2);
}
