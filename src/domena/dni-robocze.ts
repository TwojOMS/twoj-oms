import { dzienWarszawa } from './format-daty.js';

const DZIEN_MS = 24 * 60 * 60 * 1000;
const SWIETA_STALE = new Set([101, 106, 501, 503, 815, 1101, 1111, 1225, 1226]);

// Datę kalendarzową Europe/Warsaw zapisujemy w UTC na potrzeby arytmetyki niezależnej od zmiany czasu.
function dataKalendarzowa(dzien: string): Date | null {
  const data = new Date(`${dzien}T00:00:00Z`);
  return Number.isFinite(data.getTime()) && data.toISOString().slice(0, 10) === dzien ? data : null;
}

// Algorytm Meeusa–Jonesa–Butchera dla kalendarza gregoriańskiego.
function wielkanoc(rok: number): number {
  const resztaCykluKsiezyca = rok % 19;
  const wiek = Math.floor(rok / 100);
  const rokWieku = rok % 100;
  const lataPrzestepne = Math.floor(wiek / 4);
  const korektaSloneczna = Math.floor((wiek + 8) / 25);
  const korektaKsiezyca = Math.floor((wiek - korektaSloneczna + 1) / 3);
  const epakta = (19 * resztaCykluKsiezyca + wiek - lataPrzestepne - korektaKsiezyca + 15) % 30;
  const doNiedzieli = (32 + 2 * (wiek % 4) + 2 * Math.floor(rokWieku / 4) - epakta - (rokWieku % 4)) % 7;
  const korektaDaty = Math.floor((resztaCykluKsiezyca + 11 * epakta + 22 * doNiedzieli) / 451);
  const dataWielkanocy = epakta + doNiedzieli - 7 * korektaDaty + 114;
  const data = new Date(0);
  data.setUTCFullYear(rok, Math.floor(dataWielkanocy / 31) - 1, (dataWielkanocy % 31) + 1);
  return data.getTime();
}

function swieto(data: Date): boolean {
  const rok = data.getUTCFullYear();
  const miesiac = data.getUTCMonth() + 1;
  const miesiacIDzien = miesiac * 100 + data.getUTCDate();
  if (SWIETA_STALE.has(miesiacIDzien) || (miesiacIDzien === 1224 && rok >= 2025)) return true;
  if (miesiac < 3 || miesiac > 6) return false;

  const dniOdWielkanocy = (data.getTime() - wielkanoc(rok)) / DZIEN_MS;
  // Poniedziałek Wielkanocny, Zielone Świątki i Boże Ciało wypadają odpowiednio 1, 49 i 60 dni po Wielkanocy.
  return dniOdWielkanocy === 0 || dniOdWielkanocy === 1 || dniOdWielkanocy === 49 || dniOdWielkanocy === 60;
}

function roboczy(data: Date): boolean {
  const dzienTygodnia = data.getUTCDay();
  return dzienTygodnia !== 0 && dzienTygodnia !== 6 && !swieto(data);
}

/** Święto ustawowe dla warszawskiej daty `RRRR-MM-DD`, także gdy przypada w weekend. */
export function czySwieto(dzien: string): boolean {
  const data = dataKalendarzowa(dzien);
  return data !== null && swieto(data);
}

/** Dzień od poniedziałku do piątku bez święta ustawowego, jako warszawska data `RRRR-MM-DD`. */
export function czyDzienRoboczy(dzien: string): boolean {
  const data = dataKalendarzowa(dzien);
  return data !== null && roboczy(data);
}

/** Liczy dni po dacie startu do daty końca włącznie. Znaczniki czasu sprowadza do dni Europe/Warsaw. */
export function dniRoboczeMiedzy(od: string | null | undefined, doDnia: string | null | undefined): number {
  const poczatek = dataKalendarzowa(dzienWarszawa(od));
  const koniec = dataKalendarzowa(dzienWarszawa(doDnia));
  if (!poczatek || !koniec) return 0;

  let robocze = 0;
  for (let dzien = poczatek.getTime() + DZIEN_MS; dzien <= koniec.getTime(); dzien += DZIEN_MS) {
    if (roboczy(new Date(dzien))) robocze += 1;
  }
  return robocze;
}

/** Zwraca warszawską datę po dodaniu `n` dni roboczych. Zero zachowuje datę startu. */
export function dodajDniRobocze(od: string, n: number): string | null {
  const data = dataKalendarzowa(dzienWarszawa(od));
  if (!data || !Number.isSafeInteger(n) || n < 0) return null;

  let dodane = 0;
  while (dodane < n) {
    data.setUTCDate(data.getUTCDate() + 1);
    if (data.getUTCFullYear() > 9999) return null;
    if (roboczy(data)) dodane += 1;
  }
  return data.toISOString().slice(0, 10);
}
