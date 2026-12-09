import { groszeZKwoty } from './kwota.js';
import { zl } from './kwoty.js';
import { kluczPozycji } from './pozycje-reczne.js';

// Zwrot pieniędzy przez kanał sprzedaży (Allegro): ładunek zlecenia, sufit kwoty, warunki przycisku,
// warunki ponownego zlecenia i opisy statusów. Funkcje czyste — bez bazy, bez zegara, bez sieci.
//
// ⚠️ Zlecenie przenosi pieniądze i nie da się go cofnąć. Każda wątpliwość (brak danych, kwota
// nieczytelna, odczyt nieudany) kończy się odmową, nigdy zgadywaniem.

/** Zlecenia, które mogą jeszcze przenieść pieniądze — najwyżej jedno na płatność. */
export const STATUSY_W_TOKU = Object.freeze([
  'zarezerwowany',
  'wyslany',
  'wynik_nieznany',
  'NEW',
  'VALIDATED',
  'IN_PROGRESS',
  'WAITING',
]);

/** Zlecenia zamknięte bez przeniesienia pieniędzy: nie liczą się do sufitu, pozwalają zlecić ponownie. */
export const STATUSY_BEZ_PIENIEDZY = Object.freeze(['CANCELED', 'VALIDATE_FAILED', 'odrzucony']);

/** Zlecenia przyjęte przez kanał i czekające na wynik (odczyt w pollerze). */
export const STATUSY_OCZEKUJACE = Object.freeze(['NEW', 'VALIDATED', 'IN_PROGRESS', 'WAITING']);

/** Wyniki końcowe zlecenia po stronie kanału. */
export const STATUSY_ZAKONCZONE = Object.freeze(['SUCCESS', 'PARTIAL', 'CANCELED', 'VALIDATE_FAILED']);

/** Powód zlecenia w kanale → opis w formularzu. */
export const POWODY_ZWROTU_PIENIEDZY = Object.freeze({ REFUND: 'Odstąpienie od umowy', COMPLAINT: 'Reklamacja' });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KLUCZ_DOPLATY = 'sdoplata';

// Map zamiast literału obiektu: klucze prototypu (`toString`, `__proto__`) nie mogą dać opisu.
const OPISY_STATUSOW = new Map(
  Object.entries({
    zarezerwowany: 'Wysyłanie',
    wyslany: 'Wysyłanie',
    wynik_nieznany: 'Wynik nieznany',
    NEW: 'Zlecony',
    VALIDATED: 'Zlecony',
    IN_PROGRESS: 'W realizacji',
    WAITING: 'W realizacji',
    SUCCESS: 'Zwrócony',
    PARTIAL: 'Zwrócony częściowo',
    CANCELED: 'Niezwrócony',
    VALIDATE_FAILED: 'Odrzucony przez Allegro',
    odrzucony: 'Odrzucony przez Allegro',
  }),
);

/** Status zlecenia → opis po polsku; status spoza listy zostaje sobą. */
export function opisStatusuZwrotuPieniedzy(status) {
  return OPISY_STATUSOW.get(status) ?? String(status ?? '');
}

/** Kwota kanału (`{ amount, currency }`, amount tekstem albo liczbą) → grosze; inna waluta albo nieczytelna → `null`. */
function groszeKanalu(wartosc) {
  if (!wartosc || typeof wartosc !== 'object') return null;
  if (wartosc.currency != null && wartosc.currency !== 'PLN') return null;
  try {
    return groszeZKwoty(wartosc.amount ?? null, 'kwota kanału');
  } catch {
    return null;
  }
}

function groszeTekstu(kwota) {
  if (kwota == null || kwota === '') return 0;
  try {
    return groszeZKwoty(kwota, 'kwota zwrotu');
  } catch {
    return null;
  }
}

const zlotowki = (gr) => ({ amount: zl(gr), currency: 'PLN' });

/**
 * Ładunek `POST /payments/refunds` ze zwrotu OMS i surowego zamówienia kanału.
 * `zwrot` = `{ kwota, kwotaDostawy | kwota_dostawy, pozycje: [{ klucz_pozycji, nazwa, ilosc, kwota }] }`.
 * Pozycja za pełną cenę sztuk → `QUANTITY`; za mniej → `AMOUNT`; za więcej → odmowa.
 * Pozycja z kwotą zero nie wchodzi do ładunku: towar wrócił, pieniądze za niego nie.
 * Zwraca `{ ladunek, kwotaGr, blad }`; przy odmowie `ladunek` i `kwotaGr` są `null`.
 */
export function ladunekZwrotuPieniedzy({ zwrot, surowe, commandId, powod = 'REFUND' }) {
  const odmowa = (blad) => ({ ladunek: null, kwotaGr: null, blad });
  if (!Object.hasOwn(POWODY_ZWROTU_PIENIEDZY, powod)) return odmowa('Nieznany powód zwrotu pieniędzy');
  if (typeof commandId !== 'string' || !UUID.test(commandId)) return odmowa('Brak identyfikatora zlecenia');
  const paymentId = surowe?.payment?.id;
  const orderId = surowe?.id;
  if (typeof paymentId !== 'string' || !paymentId || typeof orderId !== 'string' || !orderId)
    return odmowa('Brak płatności w zamówieniu Allegro');

  const linie = new Map();
  for (const li of Array.isArray(surowe.lineItems) ? surowe.lineItems : []) {
    if (li?.id != null) linie.set(kluczPozycji({ zrodlo_id: li.id }, 0), li);
  }

  const lineItems = [];
  const uzyte = new Set();
  let pozycjeGr = 0;
  for (const p of Array.isArray(zwrot?.pozycje) ? zwrot.pozycje : []) {
    if (p.klucz_pozycji === KLUCZ_DOPLATY) return odmowa('Dopłaty nie da się zwrócić przez Allegro');
    const ilosc = Number(p.ilosc);
    const kwotaGr = groszeTekstu(p.kwota);
    if (!Number.isInteger(ilosc) || ilosc < 0 || kwotaGr == null || kwotaGr < 0)
      return odmowa(`Pozycja „${p.nazwa}" ma nieczytelną ilość albo kwotę`);
    if (kwotaGr === 0) continue;
    const li = linie.get(p.klucz_pozycji);
    if (!li || typeof li.id !== 'string') return odmowa(`Pozycja „${p.nazwa}" nie ma linii w zamówieniu Allegro`);
    if (uzyte.has(li.id)) return odmowa(`Pozycja „${p.nazwa}" występuje dwa razy`);
    uzyte.add(li.id);
    if (ilosc < 1) return odmowa(`Pozycja „${p.nazwa}" ma nieczytelną ilość albo kwotę`);
    if (Number.isInteger(li.quantity) && ilosc > li.quantity) return odmowa('Ilość pozycji większa niż kupiona');
    const cenaGr = groszeKanalu(li.price);
    if (cenaGr == null) return odmowa(`Pozycja „${p.nazwa}" nie ma ceny w zamówieniu Allegro`);
    const zaSztukiGr = cenaGr * ilosc;
    if (kwotaGr > zaSztukiGr) return odmowa('Kwota pozycji większa niż zapłacona');
    lineItems.push(
      kwotaGr === zaSztukiGr
        ? { id: li.id, type: 'QUANTITY', quantity: ilosc }
        : { id: li.id, type: 'AMOUNT', value: zlotowki(kwotaGr) },
    );
    pozycjeGr += kwotaGr;
  }

  const naglowekGr = groszeTekstu(zwrot?.kwota);
  if (naglowekGr == null || naglowekGr !== pozycjeGr) return odmowa('Kwota zwrotu nie zgadza się z pozycjami');

  const dostawaGr = groszeTekstu(zwrot?.kwotaDostawy ?? zwrot?.kwota_dostawy);
  if (dostawaGr == null || dostawaGr < 0) return odmowa('Kwota dostawy jest nieczytelna');
  if (dostawaGr > 0) {
    const kosztGr = groszeKanalu(surowe.delivery?.cost);
    if (kosztGr == null || dostawaGr > kosztGr) return odmowa('Kwota dostawy większa niż zapłacona');
  }

  const kwotaGr = pozycjeGr + dostawaGr;
  if (kwotaGr <= 0) return odmowa('Zwrot bez kwoty');
  return {
    ladunek: {
      payment: { id: paymentId },
      order: { id: orderId },
      commandId,
      reason: powod,
      lineItems,
      ...(dostawaGr > 0 ? { delivery: { value: zlotowki(dostawaGr) } } : {}),
    },
    kwotaGr,
    blad: null,
  };
}

/**
 * Ile wpłaty zostało do zwrotu, w groszach: `paidAmount` − zlecenia OMS tej płatności (poza zamkniętymi
 * bez pieniędzy) − zwroty z listy kanału, których OMS nie zlecał (po `allegro_id`), poza anulowanymi.
 * Dane nieczytelne → wyjątek: sufit z połowy danych pozwoliłby zwrócić za dużo.
 */
export function pozostalaWplataGr({ surowe, zlecenia = [], zwrotyAllegro = [] }) {
  const wplataGr = groszeKanalu(surowe?.payment?.paidAmount);
  if (wplataGr == null) throw new Error('brak kwoty wpłaty');
  let zleconeGr = 0;
  const wlasne = new Set();
  for (const w of zlecenia) {
    if (w.allegro_id != null) wlasne.add(String(w.allegro_id));
    if (STATUSY_BEZ_PIENIEDZY.includes(w.status)) continue;
    if (!Number.isSafeInteger(w.kwota_gr)) throw new Error('nieczytelna kwota zlecenia');
    zleconeGr += w.kwota_gr;
  }
  let obceGr = 0;
  for (const r of zwrotyAllegro) {
    if (r?.id != null && wlasne.has(String(r.id))) continue;
    if (r?.status === 'CANCELED') continue;
    const gr = groszeKanalu(r?.totalValue);
    if (gr == null) throw new Error('nieczytelna kwota zwrotu kanału');
    obceGr += gr;
  }
  return wplataGr - zleconeGr - obceGr;
}

/** `null` = kwota mieści się w pozostałej wpłacie; inaczej powód odmowy. */
export function powodOdmowySufitu(kwotaGr, dane) {
  let pozostaloGr;
  try {
    pozostaloGr = pozostalaWplataGr(dane);
  } catch {
    return 'Nie udało się policzyć pozostałej wpłaty';
  }
  return kwotaGr > pozostaloGr ? 'Kwota większa niż pozostała wpłata' : null;
}

/**
 * Warunki zwrotu pieniędzy przez kanał — ten sam zestaw dla widoku przycisku i dla zapisu.
 * `null` = wolno; inaczej powód. `zgloszenie` może być `null` (zwrot bez zgłoszenia);
 * `zwrotyAllegro = null` znaczy nieudany odczyt listy zwrotów zamówienia z kanału.
 * `zlecenia` = zlecenia OMS tej płatności.
 */
export function powodOdmowyZwrotuPieniedzy({
  zwrotPieniedzy,
  zgoda,
  surowe,
  zlecenia = [],
  zgloszenie = null,
  pozycje = [],
  zwrotyAllegro,
}) {
  if (zwrotPieniedzy !== true) return 'Kanał nie zwraca pieniędzy';
  if (zgoda !== true) return 'Konto Allegro nie ma zgody na zwroty pieniędzy';
  if (surowe?.payment?.type !== 'ONLINE') return 'Zwrot pieniędzy przez Allegro tylko dla płatności online';
  if (groszeKanalu(surowe.payment.paidAmount) == null) return 'Brak kwoty wpłaty w zamówieniu Allegro';
  if (zlecenia.some((w) => STATUSY_W_TOKU.includes(w.status))) return 'Zwrot pieniędzy tej płatności jest w toku';
  if (zgloszenie?.status === 'pieniadze_oddane') return 'Allegro oddało już pieniądze za to zgłoszenie';
  if (pozycje.some((p) => p.klucz_pozycji === KLUCZ_DOPLATY)) return 'Dopłaty nie da się zwrócić przez Allegro';
  if (!Array.isArray(zwrotyAllegro)) return 'Nie udało się odczytać zwrotów pieniędzy z Allegro';
  return null;
}

/**
 * „Zleć ponownie" — tylko po zleceniu zamkniętym bez pieniędzy, przy zwrocie bez korekty
 * i bez oddanych pieniędzy. `ostatnie` = ostatnie zlecenie tego zwrotu. `null` = wolno.
 */
export function powodOdmowyZleceniaPonownie(ostatnie, zwrot) {
  if (!ostatnie || !STATUSY_BEZ_PIENIEDZY.includes(ostatnie.status)) return 'Tego zlecenia nie da się powtórzyć';
  if (zwrot?.korekta_zlecona_at != null || zwrot?.korekta_numer != null) return 'Zwrot ma już korektę';
  if (zwrot?.pieniadze_oddane_at != null) return 'Pieniądze za ten zwrot są już oddane';
  return null;
}
