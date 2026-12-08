import { it, expect } from 'vitest';
import { readFileSync, existsSync, readdirSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { wczytajListyWyciecia, zaplanujWyciecie } from '../../scripts/wytnij-moduly-prywatne.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const czytaj = (p) => readFileSync(path.join(repo, p), 'utf8');
const pliki = (katalog, dir) =>
  readdirSync(path.join(katalog, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? pliki(katalog, `${dir}/${e.name}`) : [`${dir}/${e.name}`],
  );
function inwentarz(katalog) {
  return ['src', 'deploy', 'scripts', 'tests', 'vitest.config.ts'].flatMap((p) => {
    const sciezka = path.join(katalog, p);
    if (!existsSync(sciezka)) return [];
    return p.endsWith('.ts') ? [p] : pliki(katalog, p);
  });
}
function pasuje(wpis, plik) {
  if (wpis.endsWith('/')) return plik.startsWith(wpis);
  return new RegExp(
    `^${wpis
      .split('*')
      .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
  ).test(plik);
}
const wyciety = (p, wpisy) => wpisy.some((w) => !w.includes(' :: ') && pasuje(w, p));
const wszystkie = inwentarz(repo);
const listy = wczytajListyWyciecia(repo);
const wspolnePlikiIndywidualnych = [
  'src/domena/indywidualne.js',
  'tests/domena/indywidualne.test.js',
  'tests/moduly/zamowienia/status-indywidualne.test.js',
];

it.each(listy)('(8) $nazwa — testy wspólnego kodu zostają w kopii publicznej', ({ wpisy }) => {
  const wspolne = [
    'tests/domena/korekty-ksef-zdolnosci-programu.test.js',
    'tests/domena/xsd-skroty.test.js',
    'tests/domena/zgoda-modulu-faktur.test.js',
    'tests/instalacja/demo-zgoda-modulu-faktur.test.js',
    'tests/integracje/program-infakt-wdt.test.js',
    'tests/moduly/faktury/automat-ksef-ostrzezenie-b2c.test.js',
    'tests/moduly/faktury/infakt-czuwacz.test.js',
    'tests/core/straznik-sesji-ksef.test.js',
    'tests/moduly/faktury/reset-demo.test.js',
    'tests/moduly/faktury/zwolnienie-vat-sklad.test.js',
    'tests/moduly/automatyzacje/mail-okno-wspolne.test.js',
    'tests/moduly/koszty/paczka-zaznaczone-infakt.test.js',
    'tests/oms/reset-demo-wspolny.test.js',
    'tests/moduly/faktury/faktury-bez-plikow-ksef.test.js',
    'tests/domena/podsumowanie-zw-wspolne.test.js',
    'tests/moduly/faktury/zwolnienie-vat-wspolne.test.js',
    'tests/moduly/koszty/paczka-wspolna.test.js',
  ];
  for (const p of wspolne) {
    expect(existsSync(path.join(repo, p)), p).toBe(true);
    expect(wyciety(p, wpisy), p).toBe(false);
  }
});

function indeksImportow(wszystkie, czytaj) {
  const plikiZrodlowe = new Set(wszystkie);
  const importerzy = new Map();
  for (const p of wszystkie.filter((p) => /\.[cm]?[jt]s$/.test(p))) {
    const adresy = czytaj(p).matchAll(
      /\b(?:import|export)\s+(?:[^;'"`]*?\s+from\s*)?['"]([^'"]+)['"]|\bimport\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g,
    );
    for (const m of adresy) {
      const adres = m[1] ?? m[2];
      if (!adres.startsWith('.') || adres.includes('${')) continue;
      const cel = path.posix.normalize(path.posix.join(path.posix.dirname(p), adres));
      const plik = [cel, `${cel}.js`, `${cel}.ts`, `${cel}/index.js`, `${cel}/index.ts`].find((c) =>
        plikiZrodlowe.has(c),
      );
      if (!plik) continue;
      if (!importerzy.has(plik)) importerzy.set(plik, new Set());
      importerzy.get(plik).add(p);
    }
  }
  return importerzy;
}

function zestawyTestu7(katalog) {
  const listy = wczytajListyWyciecia(katalog);
  const importerzy = [...indeksImportow(inwentarz(katalog), (p) => readFileSync(path.join(katalog, p), 'utf8'))];
  return listy.map(({ nazwa, wpisy }) => ({
    nazwa,
    bledy: importerzy
      .filter(([p, skad]) => p.startsWith('src/') && !wyciety(p, wpisy) && [...skad].every((s) => wyciety(s, wpisy)))
      .map(([p]) => p),
  }));
}

it.each(zestawyTestu7(repo))('(7) $nazwa — kod używany wyłącznie przez moduł jest na liście', ({ bledy }) => {
  expect(bledy, 'Dopisz do listy wycięcia albo pozostaw wspólnego importera').toEqual([]);
});

it('strażnik wykrywa wspólny plik źródłowy używany tylko przez prywatny moduł z kolejnej listy', () => {
  const katalog = mkdtempSync(path.join(tmpdir(), 'straznik-wyciecia-'));
  const zapisz = (plik, zawartosc) => {
    const pelnaSciezka = path.join(katalog, plik);
    mkdirSync(path.dirname(pelnaSciezka), { recursive: true });
    writeFileSync(pelnaSciezka, zawartosc);
  };
  try {
    zapisz('docs/wyciecie/inny.txt', 'src/inny.js\n');
    zapisz('src/inny.js', 'export const inny = 1;\n');
    zapisz('docs/wyciecie/przyklad.txt', 'src/przyklad/\n');
    zapisz('src/przyklad/modul.js', 'import "../pozostawiony.js";\n');
    zapisz('src/pozostawiony.js', 'export const wspolny = 1;\n');
    expect(zestawyTestu7(katalog)).toEqual([
      { nazwa: 'inny', bledy: [] },
      { nazwa: 'przyklad', bledy: ['src/pozostawiony.js'] },
    ]);
    zapisz('src/wspolny.js', 'import "./pozostawiony.js";\n');
    expect(zestawyTestu7(katalog)).toEqual([
      { nazwa: 'inny', bledy: [] },
      { nazwa: 'przyklad', bledy: [] },
    ]);
  } finally {
    rmSync(katalog, { recursive: true, force: true });
  }
});

it.each(listy)('(2) $nazwa — wspólne pliki nie importują ani nie włączają plików z listy', ({ wpisy }) => {
  const bledy = [];
  for (const p of wszystkie.filter((p) => !wyciety(p, wpisy) && /\.(?:[cm]?[jt]s|ejs)$/.test(p))) {
    // Wiersze, które lista usuwa z tego pliku (sekcja linii), nie trafiają do kopii, więc ich adresy się nie liczą.
    const usuwane = new Set(wpisy.filter((w) => w.startsWith(`${p} :: `)).map((w) => w.slice(p.length + 4)));
    const tekst = czytaj(p)
      .split(/\r?\n/)
      .filter((w) => !usuwane.has(w.trim()))
      .join('\n');
    const adresy = [
      ...tekst.matchAll(
        /\b(?:import|export)\s+(?:[^;'"`]*?\s+from\s*)?['"]([^'"]+)['"]|\bimport\s*\(\s*['"`]([^'"`]+)['"`]|\binclude\s*\(\s*['"]([^'"]+)['"]|<script\b[^>]*\bsrc\s*=\s*['"]([^'"]+)['"]/g,
      ),
    ];
    // Jedyny adres do TF we wspólnym kodzie: URL dynamicznego szwu.
    if (p !== 'src/moduly/faktury/wczytaj-szew.ts') {
      adresy.push(...tekst.matchAll(/new URL\(\s*['"]([^'"]+)['"]/g));
    }
    for (const m of adresy) {
      const adres = m.slice(1).find(Boolean);
      const cel = adres.startsWith('/')
        ? `src/public${adres.split('?')[0]}`
        : path.posix.normalize(path.posix.join(path.posix.dirname(p), adres));
      if ([cel, `${cel}.ejs`, `${cel}.js`, `${cel}.ts`].some((c) => wyciety(c, wpisy))) bledy.push(`${p} → ${adres}`);
    }
  }
  expect(bledy).toEqual([]);
});

it.each(listy)('(3) $nazwa — wszystkie pliki src/tests z nazwą modułu w ścieżce są na liście', ({ nazwa, wpisy }) => {
  const wspolne = nazwa === 'indywidualne' ? wspolnePlikiIndywidualnych : [];
  expect(wszystkie.filter((p) => /^(src|tests)\//.test(p) && p.includes(nazwa) && !wyciety(p, wpisy)).sort()).toEqual(
    [...wspolne].sort(),
  );
});

it.each(listy)('(5) $nazwa — manifest konfiguracji nie trzyma odcisków wyciętych plików', ({ wpisy }) => {
  const manifest = JSON.parse(czytaj('docs/konfiguracja.json'));
  expect(manifest.odciskiPlikowOdczytow.filter((w) => wyciety(w.path, wpisy))).toEqual([]);
});

it('kopię publiczną opuszcza klient poczty z testami, atrapą i pakietami', () => {
  const { root, operacje, edycje } = zaplanujWyciecie(repo);
  for (const katalog of ['src/moduly/indywidualne', 'tests/moduly/indywidualne', 'deploy/proba/atrapy/indywidualne']) {
    expect(operacje.has(path.join(root, katalog)), katalog).toBe(true);
  }
  const przed = JSON.parse(czytaj('package.json'));
  const po = JSON.parse(edycje.get(path.join(root, 'package.json')));
  for (const pakiet of ['imapflow', 'mailparser']) {
    expect(przed.dependencies).toHaveProperty(pakiet);
    expect(po.dependencies).not.toHaveProperty(pakiet);
  }
});

// (9) Po wycięciu w docs/ nie zostaje plik z nazwą modułu ani katalogiem jego dowodów w ścieżce.
const slowaDocs = { indywidualne: ['indywidualne', 'prz224'] };
const wyjatkiDocs = {
  // Sama lista wycięcia zostaje w kopii (skrypt jej nie usuwa, a bez niej nie ma czego wycinać).
  indywidualne: ['docs/wyciecie/indywidualne.txt'],
};
it.each(listy.filter(({ nazwa }) => slowaDocs[nazwa]))(
  '(9) $nazwa — po wycięciu w docs/ nie zostaje plik z nazwą modułu ani jego dowodów',
  ({ nazwa }) => {
    const { root, operacje } = zaplanujWyciecie(repo);
    const usuniete = [...operacje];
    const zostaje = pliki(repo, 'docs').filter((p) => {
      const pelna = path.join(root, p);
      return !usuniete.some((o) => pelna === o || pelna.startsWith(o + path.sep));
    });
    const bledy = zostaje.filter(
      (p) => slowaDocs[nazwa].some((s) => p.toLowerCase().includes(s)) && !wyjatkiDocs[nazwa].includes(p),
    );
    expect(bledy).toEqual([]);
  },
);
