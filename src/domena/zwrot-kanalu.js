import { dzienWarszawa } from './format-daty.js';

// Zgłoszenie zwrotu pobrane z kanału sprzedaży: wspólny status niezależny od kanału, polski opis powodu
// i terminy liczone od dnia doręczenia paczki zwrotnej. Funkcje czyste — bez bazy i bez zegara.

/** Wspólne statusy zgłoszenia; `nieznany` = status kanału spoza mapy, do decyzji człowieka. */
export const STATUSY_ZGLOSZENIA = Object.freeze([
  'zgloszony',
  'w_drodze',
  'doreczony',
  'pieniadze_oddane',
  'odrzucony',
  'nieznany',
]);

// Map zamiast literału obiektu: klucze prototypu (`toString`, `__proto__`) nie mogą dać statusu.
const STATUS_KANALU = new Map(
  Object.entries({
    CREATED: 'zgloszony',
    DISPATCHED: 'w_drodze',
    IN_TRANSIT: 'w_drodze',
    DELIVERED: 'doreczony',
    WAREHOUSE_DELIVERED: 'doreczony',
    WAREHOUSE_VERIFICATION: 'doreczony',
    FINISHED: 'pieniadze_oddane',
    FINISHED_APT: 'pieniadze_oddane',
    COMMISSION_REFUND_CLAIMED: 'pieniadze_oddane',
    COMMISSION_REFUNDED: 'pieniadze_oddane',
    REJECTED: 'odrzucony',
  }),
);

/** Status kanału → wspólny status zgłoszenia. Status spoza mapy nigdy nie udaje znanego. */
export function statusZgloszenia(statusKanalu) {
  return (typeof statusKanalu === 'string' && STATUS_KANALU.get(statusKanalu)) || 'nieznany';
}

const POWODY = new Map(
  Object.entries({
    DONT_LIKE_IT: 'Nie podoba się',
    MISTAKE: 'Pomyłka przy zakupie',
    TRANSPORT: 'Uszkodzenie w transporcie',
    DAMAGED: 'Uszkodzony',
    HIDDEN_FLAW: 'Wada ukryta',
    NOT_AS_DESCRIBED: 'Niezgodny z opisem',
    OTHER_FLAW: 'Inna wada',
  }),
);

/** Kod powodu zwrotu → polski opis; `NONE` i brak kodu → `null`, kod spoza mapy zostaje sobą. */
export function opisPowoduZwrotu(typ) {
  if (typ == null || typ === '' || typ === 'NONE') return null;
  return POWODY.get(typ) ?? String(typ);
}

/**
 * Data doręczenia po kolejnej obserwacji statusu: pierwsza obserwacja `doreczony` ustala ją na `teraz`
 * i potem się nie zmienia. Zgłoszenie widziane pierwszy raz już po doręczeniu (pieniądze oddane, odrzucone)
 * nie ma tej daty — nie wiadomo, kiedy paczka dotarła.
 */
export function doreczonoPoObserwacji(dotychczas, status, teraz) {
  if (dotychczas) return dotychczas;
  return status === 'doreczony' ? teraz : null;
}

/** Dni od doręczenia na decyzję sprzedawcy. */
export const DNI_NA_DECYZJE = 7;
/** Dni od doręczenia, po których kanał sam zwraca pieniądze kupującemu. */
export const DNI_DO_ZWROTU_AUTOMATYCZNEGO = 8;

// Dzień warszawski jako północ UTC, żeby dodawanie dni nie zależało od zmiany czasu.
function dzienPlus(chwila, dni) {
  const dzien = dzienWarszawa(chwila);
  if (!dzien) return null;
  const data = new Date(`${dzien}T00:00:00Z`);
  if (!Number.isFinite(data.getTime())) return null;
  data.setUTCDate(data.getUTCDate() + dni);
  return data.toISOString().slice(0, 10);
}

/** Ostatni dzień decyzji (`RRRR-MM-DD`, Warszawa): dzień doręczenia + 7; bez doręczenia `null`. */
export function terminDecyzji(doreczonoAt) {
  return dzienPlus(doreczonoAt, DNI_NA_DECYZJE);
}

/** Dzień automatycznego zwrotu pieniędzy przez kanał (`RRRR-MM-DD`, Warszawa): doręczenie + 8. */
export function terminZwrotuAutomatycznego(doreczonoAt) {
  return dzienPlus(doreczonoAt, DNI_DO_ZWROTU_AUTOMATYCZNEGO);
}

/** Dni bez zmiany w kanale, po których nierozliczone zgłoszenie przed decyzją trafia do archiwum listy zwrotów. */
export const DNI_DO_ARCHIWUM = 60;
