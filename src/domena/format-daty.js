// Jeden format daty dla całego modułu OMS. Bez tego panel miesza dwie skale czasu, gołym okiem nierozróżnialne:
//
//  - NASZE znaczniki (poller, wpłaty ręczne, przesyłki, rezerwacja faktury, kolejka druku —
//    wszystkie przez `teraz()` = `new Date().toISOString()` w warstwie `db/`, kontener
//    chodzi z TZ=UTC) — to jest UTC i ma być PRZELICZONE na Europe/Warsaw;
//  - daty ZE SKLEPU (`utworzone_at`, data wpłaty z Woo) — przychodzą JUŻ w czasie sklepu,
//    bez oznaczenia strefy, więc mają być TYLKO przeformatowane, bez żadnej arytmetyki.
//
// Doklejenie obu do jednego formatera bez rozróżnienia pokazywałoby je na dwóch skalach
// w jednej tabeli — różnica to dwie godziny latem. Dokładnie ten błąd zdarzył się przy znaczniku próby
// statusu DPD; ten moduł rozwiązuje go przeliczeniem, bez dopisku „UTC" w treści.
//
// Technika: Intl.DateTimeFormat z timeZone: 'Europe/Warsaw', z godziną, minutą i sekundą, nie tylko dniem.
// Wartość bez oznaczenia strefy nie może przejść przez `new Date()`, bo ten zakłada, że WEJŚCIE
// już ma jednoznaczną chwilę w czasie — dokładnie to, czego brakuje datom ze sklepu.

// "Z" na końcu albo przesunięcie +/-GG:MM (z dwukropkiem albo bez) — jedyny sygnał, że wartość
// niesie WŁASNE oznaczenie strefy, a nie że akurat da się ją sparsować przez `new Date()`.
const ZE_STREFA = /(?:Z|[+-]\d{2}:?\d{2})$/;

// Rozbiór wartości BEZ oznaczenia strefy — REGEXEM, nigdy przez `new Date()`: w kontenerze
// z TZ=UTC `new Date('2026-07-30T18:40:20')` czytałoby ten napis jako UTC, a przeliczenie na
// Warszawę przesunęłoby go o godzinę (dwie latem) do przodu — czyli dokładnie ten błąd, który
// ta funkcja ma wykluczyć. Godzina/minuta/sekunda są opcjonalne: sama data (np. z ręcznie
// wpisanego pola „data wpłaty", bez czasu) dostaje północ, żeby oba formaty wyjściowe miały
// zawsze komplet cyfr.
const WZORZEC_LOKALNY = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/;

// ⚠️ FORMATER STOI NA POZIOMIE MODUŁU, NIE W FUNKCJI — i to jest zmiana o wydajności, nie
// o stylu. `Intl.DateTimeFormat` jest BEZSTANOWY dla stałej lokalizacji i opcji (datę bierze
// argumentem `formatToParts`), a jego budowa kosztuje: zmierzone, gdy
// tworzył się przy każdym wywołaniu, zakładka STATYSTYKI przy około dwustu zamówieniach liczyła blisko sekundę,
// bo `dzienWarszawa`/`fmtDataCzasKrotko` woła się po kilka razy na zamówienie. Ten sam koszt
// płaciła lista zamówień pod `/` przy każdym wierszu.
//
// hourCycle: 'h23' JAWNIE obok hour12: false — bez niego ICU potrafi oddać „24" zamiast
// „00" o północy w niektórych ustawieniach lokalnych, co dawałoby np. „2026-07-31 24:05".
const FORMATER_WARSZAWA = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Warsaw',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
  hourCycle: 'h23',
});

const PAMIEC_WARSZAWA = new Map();
const LIMIT_PAMIECI_WARSZAWA = 4096;

function skladoweWarszawa(d) {
  const znacznik = d.getTime();
  const zapisane = PAMIEC_WARSZAWA.get(znacznik);
  if (zapisane) return zapisane;
  const czesci = FORMATER_WARSZAWA.formatToParts(d);
  const g = (t) => czesci.find((x) => x.type === t)?.value;
  const wynik = {
    rok: g('year'),
    miesiac: g('month'),
    dzien: g('day'),
    godzina: g('hour'),
    minuta: g('minute'),
    sekunda: g('second'),
  };
  if (PAMIEC_WARSZAWA.size >= LIMIT_PAMIECI_WARSZAWA) {
    PAMIEC_WARSZAWA.delete(PAMIEC_WARSZAWA.keys().next().value);
  }
  PAMIEC_WARSZAWA.set(znacznik, wynik);
  return wynik;
}

function skladoweLokalne(s) {
  const m = WZORZEC_LOKALNY.exec(s);
  if (!m) return null;
  const [, rok, miesiac, dzien, godzina = '00', minuta = '00', sekunda = '00'] = m;
  return { rok, miesiac, dzien, godzina, minuta, sekunda };
}

// Regex sam przepuściłby „2026-13-40 25:99:99" — bez tej walidacji wartość bez strefy,
// ale bezsensowna, wyszłaby na ekran zamiast pustego stringa.
function poprawne({ miesiac, dzien, godzina, minuta, sekunda }) {
  return (
    Number(miesiac) >= 1 &&
    Number(miesiac) <= 12 &&
    Number(dzien) >= 1 &&
    Number(dzien) <= 31 &&
    Number(godzina) <= 23 &&
    Number(minuta) <= 59 &&
    Number(sekunda) <= 59
  );
}

function sklej({ rok, miesiac, dzien, godzina, minuta, sekunda }, zSekundami) {
  const data = `${rok}-${miesiac}-${dzien}`;
  return zSekundami ? `${data} ${godzina}:${minuta}:${sekunda}` : `${data} ${godzina}:${minuta}`;
}

function sformatuj(wartosc, zSekundami) {
  if (wartosc == null) return '';
  const s = String(wartosc).trim();
  if (!s) return '';
  if (ZE_STREFA.test(s)) {
    const d = new Date(s);
    // Nieparsowalna wartość ma dać PUSTY STRING, nigdy „Invalid Date" na ekranie — karta
    // czyta to samo, co reszta panelu (np. `wart()` w zamowienie.ejs zamienia pusty string
    // na kreskę zamiast pokazywać usterkę renderowania).
    if (Number.isNaN(d.getTime())) return '';
    return sklej(skladoweWarszawa(d), zSekundami);
  }
  const skladowe = skladoweLokalne(s);
  if (!skladowe || !poprawne(skladowe)) return '';
  return sklej(skladowe, zSekundami);
}

/**
 * `RRRR-MM-DD GG:MM:SS` — wszędzie POZA kolumną „Zamówienie" w tabeli na stronie głównej.
 * Wartość z oznaczeniem strefy przelicza na Europe/Warsaw; wartość bez niego (data ze sklepu)
 * tylko przeformatowuje. Pusta / nieparsowalna wartość → pusty string.
 */
export const fmtDataCzas = (wartosc) => sformatuj(wartosc, true);

/**
 * `RRRR-MM-DD GG:MM` (bez sekund) — WYŁĄCZNIE kolumna „Zamówienie" w tabeli zamówień na
 * stronie głównej. Ta sama reguła przeliczenia co `fmtDataCzas`.
 */
export const fmtDataCzasKrotko = (wartosc) => sformatuj(wartosc, false);

/**
 * Sam dzień kalendarzowy `RRRR-MM-DD` w czasie warszawskim — do porównywania z zakresem
 * dat z filtrów nad tabelą (domena/filtry-listy.js).
 *
 * ⚠️ Liczony TĄ SAMĄ funkcją, co data drukowana w wierszu, i to jest cały powód, dla którego
 * mieszka tutaj, a nie w module filtrów. Filtr „lipiec" ma brać dokładnie te zamówienia,
 * które w kolumnie „Zamówienie" mają lipcową datę — druga implementacja rozjechałaby się
 * na obu skalach czasu naraz: daty ze sklepu (bez strefy, czas Warszawy) i naszych własnych
 * znaczników UTC przy zamówieniach ręcznych (`utworzone_at` spada wtedy na `teraz()`).
 * Różnica to dwie godziny latem, czyli zamówienie z nocy widoczne w innym dniu, niż filtruje.
 */
export const dzienWarszawa = (wartosc) => sformatuj(wartosc, false).slice(0, 10);

/**
 * Początek dnia kalendarzowego w Warszawie jako znacznik UTC.
 * @param {string} data
 */
export function poczatekDniaWarszawa(data) {
  if (!/^\d{4}-\d\d-\d\d$/.test(data)) return null;
  const [rok, miesiac, dzien] = data.split('-').map(Number);
  const polnocUtc = Date.UTC(rok, miesiac - 1, dzien);
  if (new Date(polnocUtc).toISOString().slice(0, 10) !== data) return null;
  let chwila = polnocUtc;
  // Przesunięcie strefy liczymy dla tej daty, także w dniu zmiany czasu.
  for (let i = 0; i < 3; i++) {
    const lokalne = skladoweWarszawa(new Date(chwila));
    const jakoUtc = Date.UTC(
      Number(lokalne.rok),
      Number(lokalne.miesiac) - 1,
      Number(lokalne.dzien),
      Number(lokalne.godzina),
      Number(lokalne.minuta),
      Number(lokalne.sekunda),
    );
    chwila = polnocUtc - (jakoUtc - chwila);
  }
  return new Date(chwila).toISOString();
}

/** DD.MM, z rokiem dla dat spoza bieżącego roku w Warszawie. */
export function fmtDzienKrotko(iso) {
  const dzien = dzienWarszawa(iso);
  if (!dzien) return '';
  const [rok, miesiac, d] = dzien.split('-');
  const biezacyRok = dzienWarszawa(new Date().toISOString()).slice(0, 4);
  return `${d}.${miesiac}${rok === biezacyRok ? '' : `.${rok}`}`;
}

const MIESIACE_DOPELNIACZ = [
  'stycznia',
  'lutego',
  'marca',
  'kwietnia',
  'maja',
  'czerwca',
  'lipca',
  'sierpnia',
  'września',
  'października',
  'listopada',
  'grudnia',
];

/** Dzień przed `RRRR-MM-DD` (kalendarzowo, bez strefy — sam dzień już jest warszawski). */
function dzienWczesniej(dzien) {
  const [rok, miesiac, d] = dzien.split('-').map(Number);
  return new Date(Date.UTC(rok, miesiac - 1, d - 1)).toISOString().slice(0, 10);
}

/**
 * Czas „kiedy” na liście połączeń — `dziś 22:22`, `wczoraj 08:10`, `3 listopada 14:05`
 * (z rokiem przed godziną, gdy inny niż bieżący: `3 listopada 2025 14:05`). Granica dnia w Europe/Warsaw: ta sama `sformatuj`, co reszta panelu,
 * dla wartości i dla „teraz”. Pusta / nieparsowalna wartość → pusty string (widok wtedy nie pisze linii).
 */
export function fmtKiedy(wartosc, teraz = new Date()) {
  const pelna = sformatuj(wartosc, false);
  if (!pelna) return '';
  const dzien = pelna.slice(0, 10);
  const godzina = pelna.slice(11, 16);
  const dzis = sformatuj(teraz.toISOString(), false).slice(0, 10);
  if (dzien === dzis) return `dziś ${godzina}`;
  if (dzien === dzienWczesniej(dzis)) return `wczoraj ${godzina}`;
  const [rok, miesiac, d] = dzien.split('-');
  return `${Number(d)} ${MIESIACE_DOPELNIACZ[Number(miesiac) - 1]}${rok === dzis.slice(0, 4) ? '' : ` ${rok}`} ${godzina}`;
}
