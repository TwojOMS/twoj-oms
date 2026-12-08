// Wyszukiwarka kategorii Allegro po nazwie i numerze (GET /magazyn/allegro/kategorie-szukaj).
//
// Kandydaci przychodzą z bazy (`kanaly_kategorie` — opisy kategorii pobrane przez konta, `allegro_mapa_kategorii`
// — kategorie przypisane do kategorii kart) i z żywego `matching-categories`. Tu są czyste funkcje dopasowania
// i zbieranie z bazy; wołanie Allegro i odporność na jego błędy zostają w trasie.
//
// Kontrakt wyniku (na nim stoi komponent wyboru kategorii w przeglądarce):
//   { id: string, nazwa: string, sciezka: string, zrodlo: 'baza' | 'mapa' | 'allegro' }
// `nazwa` to zawsze prawdziwa nazwa kategorii — wpis, który ma sam numer, nie wychodzi (nigdy „257 / 257”).

/** Najwięcej wyników jednej odpowiedzi. */
export const LIMIT_WYNIKOW = 12;
/** Najdłuższe zapytanie (dłuższe jest przycinane). */
export const NAJDLUZSZE_ZAPYTANIE = 120;
const SEPARATOR = ' › ';
// Drzewo kategorii Allegro ma kilka poziomów; granica chroni przed pętlą rodziców w odpowiedzi.
const MAKS_POZIOMOW = 10;

const napis = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const jsonLubNull = (tekst) => {
  try {
    return JSON.parse(tekst);
  } catch {
    return null;
  }
};

/** Fraza do porównań: małe litery, bez znaków diakrytycznych (NFD), `ł → l`, pojedyncze spacje. */
export function normalizujFraze(tekst) {
  return String(tekst ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/g, 'l')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Prosty rdzeń: słowo od 5 znaków traci końcowe samogłoski (`lampa` → `lamp`, trafia „Lampy” i „Lampki”).
 * Krótsze słowa i słowa z samych samogłosek zostają bez zmian.
 */
export function rdzen(slowo) {
  const s = String(slowo ?? '');
  if (s.length < 5) return s;
  return s.replace(/[aeiouy]+$/, '') || s;
}

const maNazwe = (k) => k.nazwa !== '' && k.nazwa !== k.id;

/**
 * Łączy kandydatów po `id` (pierwszy z prawdziwą nazwą wygrywa; wpis z nazwą ulepsza wcześniejszy wpis bez nazwy),
 * zostawia tylko te, w których każde słowo zapytania pasuje do nazwy, ścieżki albo numeru, i sortuje:
 * dokładny numer, potem początek nazwy, potem alfabetycznie po polsku.
 * @param {Array<{id: any, nazwa?: any, sciezka?: any, zrodlo?: any}>} kandydaci
 * @param {string} q
 * @param {number} [limit]
 * @returns {Array<{id: string, nazwa: string, sciezka: string, zrodlo: string}>}
 */
export function dopasujIPosortuj(kandydaci, q, limit = LIMIT_WYNIKOW) {
  const fraza = String(q ?? '').trim();
  const slowa = normalizujFraze(fraza).split(' ').filter(Boolean).map(rdzen);
  if (!slowa.length) return [];

  /** @type {Map<string, {id: string, nazwa: string, sciezka: string, zrodlo: string}>} */
  const wpisy = new Map();
  for (const k of Array.isArray(kandydaci) ? kandydaci : []) {
    const id = napis(k?.id);
    if (!id) continue;
    const nazwa = napis(k?.nazwa);
    const wpis = { id, nazwa, sciezka: napis(k?.sciezka) || nazwa, zrodlo: napis(k?.zrodlo) };
    const byl = wpisy.get(id);
    if (!byl || (!maNazwe(byl) && maNazwe(wpis))) wpisy.set(id, wpis);
  }

  const pasujace = [];
  for (const w of wpisy.values()) {
    if (!maNazwe(w)) continue;
    const tekst = normalizujFraze(`${w.nazwa} ${w.sciezka} ${w.id}`);
    if (slowa.every((s) => tekst.includes(s))) pasujace.push(w);
  }
  const ranga = (w) => (w.id === fraza ? 0 : normalizujFraze(w.nazwa).startsWith(slowa[0]) ? 1 : 2);
  pasujace.sort(
    (a, b) => ranga(a) - ranga(b) || a.nazwa.localeCompare(b.nazwa, 'pl') || a.id.localeCompare(b.id, 'pl'),
  );
  return pasujace.slice(0, limit);
}

// Pozycja ścieżki w bazie: `{id, nazwa}` (opis kategorii, mapa) albo sam napis (starsze dane demo).
const nazwaPozycji = (k) => napis(typeof k === 'string' ? k : (k?.nazwa ?? k?.name));

/** Nazwa i ścieżka z zapisu w bazie; ostatnia pozycja to sama kategoria — bez jej nazwy wiersz odpada. */
function zeSciezki(sciezkaJson) {
  const lista = jsonLubNull(sciezkaJson);
  if (!Array.isArray(lista) || !lista.length) return null;
  const nazwa = nazwaPozycji(lista.at(-1));
  if (!nazwa) return null;
  return { nazwa, sciezka: lista.map(nazwaPozycji).filter(Boolean).join(SEPARATOR) };
}

const tabelaIstnieje = (db, nazwa) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(nazwa));

/**
 * Klucz połączenia → środowisko dla połączeń, które da się ustalić: konta Allegro z listy kont i z
 * `kanaly_sprzedazy`. Połączenie innego kanału ma środowisko `null` (nie pasuje do żadnego).
 */
function znanePolaczenia(db, kontaAllegro) {
  const znane = new Map();
  if (tabelaIstnieje(db, 'kanaly_sprzedazy')) {
    const wiersze = db
      .prepare("SELECT klucz, CASE WHEN typ = 'allegro' THEN srodowisko END AS srodowisko FROM kanaly_sprzedazy")
      .all();
    for (const w of wiersze) znane.set(String(w.klucz), w.srodowisko ?? null);
  }
  for (const k of Array.isArray(kontaAllegro) ? kontaAllegro : []) {
    if (k?.klucz) znane.set(String(k.klucz), k.srodowisko ?? null);
  }
  return znane;
}

/**
 * Kandydaci z bazy dla środowiska: opisy kategorii pobrane przez konta Allegro tego środowiska (`zrodlo: 'baza'`;
 * połączenie innego środowiska albo innego kanału odpada, nieznane zostaje) i mapa kategorii kart środowiska
 * (`zrodlo: 'mapa'`). Pomija wiersze bez nazwy kategorii i kategorie zapisane jako nie-liść.
 * @param {any} db
 * @param {'produkcja'|'sandbox'} srodowisko
 * @param {Array<{klucz: string, srodowisko: string}>} [kontaAllegro]
 */
export function kategorieZBazy(db, srodowisko, kontaAllegro = []) {
  const wynik = [];
  if (tabelaIstnieje(db, 'kanaly_kategorie')) {
    const znane = znanePolaczenia(db, kontaAllegro);
    const wiersze = db
      .prepare(
        `SELECT polaczenie, kategoria_id, sciezka_json,
          CASE WHEN json_valid(parametry_json) AND json_type(parametry_json) = 'object'
            THEN json_extract(parametry_json, '$.lisc') END AS lisc
        FROM kanaly_kategorie ORDER BY pobrano_at DESC, kategoria_id`,
      )
      .all();
    for (const w of wiersze) {
      const pol = String(w.polaczenie);
      if (znane.has(pol) && znane.get(pol) !== srodowisko) continue;
      // JSON `false` wraca z SQLite jako 0; stary zapis (sama tablica parametrów) nie wie, czy to liść.
      const lisc = w.lisc === null || w.lisc === undefined ? null : Boolean(w.lisc);
      if (lisc === false) continue;
      const opis = zeSciezki(w.sciezka_json);
      if (opis) wynik.push({ id: String(w.kategoria_id), ...opis, zrodlo: 'baza' });
    }
  }
  if (tabelaIstnieje(db, 'allegro_mapa_kategorii')) {
    const wiersze = db
      .prepare(
        'SELECT kategoria_allegro_id, sciezka_json FROM allegro_mapa_kategorii WHERE srodowisko = ? ORDER BY kategoria_karty',
      )
      .all(srodowisko);
    for (const w of wiersze) {
      const opis = zeSciezki(w.sciezka_json);
      if (opis) wynik.push({ id: String(w.kategoria_allegro_id), ...opis, zrodlo: 'mapa' });
    }
  }
  return wynik;
}

/**
 * Kandydaci z odpowiedzi `matching-categories` (`[{id, name, leaf?, parentCategory: {name, parentCategory…}}]`).
 * Kategoria oznaczona jako nie-liść odpada; ścieżka z łańcucha rodziców.
 * @returns {Array<{id: string, nazwa: string, sciezka: string, zrodlo: 'allegro'}>}
 */
export function kategorieZDopasowania(lista) {
  const wynik = [];
  for (const k of Array.isArray(lista) ? lista : []) {
    const id = napis(k?.id);
    const nazwa = napis(k?.name);
    if (!id || !nazwa || k?.leaf === false) continue;
    const czlony = [nazwa];
    for (let r = k?.parentCategory, i = 0; r && i < MAKS_POZIOMOW; r = r.parentCategory, i++) {
      const n = napis(r?.name);
      if (n) czlony.unshift(n);
    }
    wynik.push({ id, nazwa, sciezka: czlony.join(SEPARATOR), zrodlo: 'allegro' });
  }
  return wynik;
}
