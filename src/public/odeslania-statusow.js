// Odpytywanie stanu odesłania statusów do kanałów (pasek partii na liście, stan kanału na karcie).
//
// Element z `data-odeslanie-adres` i `data-czeka` jest co kilka sekund podmieniany na świeży fragment z serwera
// (element o tym samym `id`). Odpytywanie kończy się, gdy nowy element nie ma `data-czeka`, gdy odpowiedź nie
// jest 200, gdy fetch przeszedł przekierowanie (wygasła sesja → strona logowania) albo gdy fragment nie ma
// elementu o tym `id`. Bez przeładowania strony — karta ma pola formularzy, lista zaznaczenia.
// Bez JavaScriptu stan jest prawdziwy po każdym odświeżeniu strony.

export const ODSTEP_MS = 3000;
export const MAKS_ODPYTAN = 200;
const LIMIT_CZASU_MS = 15000;

/** Za ile ms odpytać znowu; `null` = koniec odpytywania. */
export function nastepneOdpytanie({ status, czeka, licznik }) {
  return status === 200 && czeka && licznik < MAKS_ODPYTAN ? ODSTEP_MS : null;
}

/** Po ilu ms usunąć podmieniony komunikat (atrybut `data-znika-ms`); `null` = zostaje. */
export function czasZnikniecia(atrybut) {
  if (atrybut == null || atrybut === '') return null;
  const ms = Number(atrybut);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

export function sledz(dokument, element, fetchImpl = fetch) {
  const id = element.id;
  const adres = element.getAttribute('data-odeslanie-adres');
  if (!id || !adres) return;
  let licznik = 0;
  const zaplanuj = (status, czeka) => {
    const za = nastepneOdpytanie({ status, czeka, licznik });
    if (za != null) setTimeout(odpytaj, za);
  };
  async function odpytaj() {
    licznik += 1;
    let r;
    try {
      r = await fetchImpl(adres, { credentials: 'same-origin', signal: AbortSignal.timeout(LIMIT_CZASU_MS) });
    } catch {
      return;
    }
    if (r.redirected || r.status !== 200) return;
    const szablon = dokument.createElement('template');
    szablon.innerHTML = await r.text();
    const nowy = szablon.content.getElementById(id);
    const stary = dokument.getElementById(id);
    if (!nowy || !stary) return;
    stary.replaceWith(nowy);
    const znikaMs = czasZnikniecia(nowy.getAttribute('data-znika-ms'));
    if (znikaMs != null) setTimeout(() => nowy.remove(), znikaMs);
    zaplanuj(r.status, nowy.hasAttribute('data-czeka'));
  }
  zaplanuj(200, true);
}

export function uruchomOdeslaniaStatusow(dokument = document, fetchImpl = fetch) {
  for (const el of dokument.querySelectorAll('[data-odeslanie-adres][data-czeka]')) sledz(dokument, el, fetchImpl);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') uruchomOdeslaniaStatusow();
