// Wzorce strażnika komentarzy (tests/core/straznik-komentarzy-o-instalacji.test.js).
// Komentarz ma mówić, co robi kod i przed czym broni test, a nie opisywać zdarzenia z jednej instalacji
// („zmierzone na produkcji”, „prawdziwe zamówienie”, „decyzja właściciela”). Takie zdania starzeją się od razu
// i nic nie mówią komuś, kto uruchamia OMS u siebie — historia zmian jest w gicie.
// Moduł bez zależności, żeby dało się go uruchomić gołym `node` (lista naruszeń przy porządkach).
import fs from 'node:fs';
import path from 'node:path';

export const WZORCE = [
  ['opis produkcji', /\b(?:z|na)\s+produkcji\b/i],
  ['pomiar na żywym systemie', /\bna\s+[zż]ywym\s+(?:koncie|sklepie|serwerze|api|zam[oó]wieni\w*)/i],
  [
    'opis prawdziwych danych',
    /\bprawdziw\w*\s+(?:zam[oó]wie\w*|danych|dane|baz\w*|faktur\w*|ofert\w*|odczyt\w*|sklep\w*|przesy[lł]k\w*|kont\w*|koncie|lustr\w*|katalog\w*|paczk\w*)/i,
  ],
  [
    'opis decyzji właściciela',
    /\b(?:decyzj|pro[sś]b|zg[lł]oszeni|uwag|rozstrzygni[eę]ci|polece[nń])\w*\s+(?:od\s+)?w[lł]a[sś]ciciel/i,
  ],
  [
    'opis decyzji właściciela',
    /\bw[lł]a[sś]ciciel\w*\s+(?:prosi|poprosi|chce|chcia|zdecydowa|powiedzia|zg[lł]osi|kaza|zatwierdzi|napisa)/i,
  ],
];

/** Nazwy wzorców, które trafiają w podany tekst (komentarz albo tytuł testu). */
export const trafienia = (tekst) => WZORCE.filter(([, w]) => w.test(tekst)).map(([n]) => n);

// Linia komentarza: zaczyna się od znacznika komentarza albo ma komentarz `//` po kodzie (poza napisem —
// prosta reguła: przed `//` parzysta liczba apostrofów i cudzysłowów, a `//` nie jest częścią `://`).
const POCZATEK = /^\s*(?:\/\/|\/\*|\*|<%#|#(?!!))/;
function komentarzWLinii(linia) {
  if (POCZATEK.test(linia)) return linia;
  for (let i = linia.indexOf('//'); i >= 0; i = linia.indexOf('//', i + 2)) {
    if (linia[i - 1] === ':') continue;
    const przed = linia.slice(0, i);
    const parzyste = (z) => (przed.split(z).length - 1) % 2 === 0;
    if (parzyste("'") && parzyste('"') && parzyste('`')) return linia.slice(i);
  }
  return null;
}
const TYTUL = /\b(?:describe|it|test)(?:\.\w+)*\s*\(\s*(['"`])(.*?)\1/;

/** Naruszenia w jednym pliku: { linia, wzorce, tekst } dla komentarzy i tytułów testów. */
export function naruszeniaPliku(tekst) {
  const wynik = [];
  tekst.split('\n').forEach((linia, i) => {
    const kawalki = [komentarzWLinii(linia), (linia.match(TYTUL) || [])[2]].filter(Boolean);
    const wzorce = [...new Set(kawalki.flatMap(trafienia))];
    if (wzorce.length) wynik.push({ linia: i + 1, wzorce, tekst: linia.trim().slice(0, 160) });
  });
  return wynik;
}

export const ROZSZERZENIA = new Set(['.js', '.mjs', '.cjs', '.ts', '.ejs', '.css', '.sh', '.yml', '.yaml', '.ps1']);
// Dane zamiast kodu i zamrożony klient — tak jak w strażniku numerów zadań; sam strażnik cytuje wzorce.
export const POMIJANE = [
  'tests/fixtures/',
  'tests/dane/',
  'tests/pomoc/klient-oms-frozen.js',
  'tests/pomoc/komentarze-o-instalacji.js',
  'tests/core/straznik-komentarzy-o-instalacji.test.js',
];

/** Wszystkie pliki do sprawdzenia: src/, tests/, scripts/, deploy/ (ścieżki względne, z ukośnikiem). */
export function plikiDoSprawdzenia(korzen) {
  const wynik = [];
  const chodz = (wzgl) => {
    for (const e of fs.readdirSync(path.join(korzen, wzgl), { withFileTypes: true })) {
      const p = `${wzgl}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && e.name !== '__migawki__') chodz(p);
      } else if (ROZSZERZENIA.has(path.extname(e.name)) && !e.name.endsWith('.snap')) {
        if (!POMIJANE.some((x) => (x.endsWith('/') ? p.startsWith(x) : p === x))) wynik.push(p);
      }
    }
  };
  for (const k of ['src', 'tests', 'scripts', 'deploy']) if (fs.existsSync(path.join(korzen, k))) chodz(k);
  return wynik.sort();
}

// Uruchomione wprost: `node tests/pomoc/dane-produkcji-w-komentarzach.js` wypisuje naruszenia (TSV).
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1'))
) {
  const korzen = process.cwd();
  let n = 0;
  for (const p of plikiDoSprawdzenia(korzen)) {
    for (const x of naruszeniaPliku(fs.readFileSync(path.join(korzen, p), 'utf8'))) {
      n++;
      console.log(`${p}:${x.linia}\t${x.wzorce.join(', ')}\t${x.tekst}`);
    }
  }
  console.error(`naruszeń: ${n}`);
}
