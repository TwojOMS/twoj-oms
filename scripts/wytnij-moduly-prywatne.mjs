import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KATALOG_LIST = 'docs/wyciecie';
const CELE_JSON = new Map([
  ['konfiguracja', 'docs/konfiguracja.json'],
  ['pakiet', 'package.json'],
]);

class BrakWpisu extends Error {}

function bezpieczna(root, p) {
  if (
    !p ||
    path.isAbsolute(p) ||
    p.includes('\\') ||
    p.includes(':') ||
    p.split('/').some((s) => s === '..' || s === '.')
  ) {
    throw new Error('Niebezpieczny wpis: ' + p);
  }
  const cel = path.resolve(root, p);
  for (let q = cel; q !== root; q = path.dirname(q)) {
    if (fs.lstatSync(q, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('Niebezpieczny wpis (dowiązanie): ' + p);
    }
  }
  return cel;
}

export function wczytajListyWyciecia(katalog) {
  const root = fs.realpathSync(katalog);
  const listy = fs
    .readdirSync(bezpieczna(root, KATALOG_LIST))
    .filter((plik) => plik.endsWith('.txt'))
    .sort()
    .map((plik) => {
      const sciezka = bezpieczna(root, `${KATALOG_LIST}/${plik}`);
      if (!fs.statSync(sciezka).isFile()) throw new Error('Lista nie jest plikiem: ' + plik);
      const wpisy = fs
        .readFileSync(sciezka, 'utf8')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s && !s.startsWith('#'));
      if (!wpisy.length || new Set(wpisy).size !== wpisy.length) {
        throw new Error('Pusta lub powtórzona lista wycięć: ' + plik);
      }
      return { nazwa: path.basename(plik, '.txt'), wpisy };
    });
  if (!listy.length) throw new Error('Brak list wycięć w ' + KATALOG_LIST);
  return listy;
}

function usunLinie(tekst, linia, plik) {
  const wiersze = tekst.match(/[^\r\n]*(?:\r\n|\n|$)/g).filter(Boolean);
  const pozostale = wiersze.filter((s) => s.trim() !== linia);
  const liczba = wiersze.length - pozostale.length;
  const komunikat = 'Linia nie występuje dokładnie raz: ' + plik;
  if (liczba === 0) throw new BrakWpisu(komunikat);
  if (liczba !== 1) throw new Error(komunikat);
  return pozostale.join('');
}

function usunWpisJson(tekst, rodzaj, nazwa) {
  const json = JSON.parse(tekst);
  if (rodzaj === 'konfiguracja') {
    const zmienne = json.zmienne.filter((zmienna) => zmienna.nazwa !== nazwa);
    const liczba = json.zmienne.length - zmienne.length;
    const komunikat = 'Zmienna nie występuje dokładnie raz w rejestrze: ' + nazwa;
    if (liczba === 0) throw new BrakWpisu(komunikat);
    if (liczba !== 1) throw new Error(komunikat);
    json.zmienne = zmienne;
  } else {
    if (!json.dependencies || !Object.hasOwn(json.dependencies, nazwa)) {
      throw new BrakWpisu('Brak pakietu w dependencies: ' + nazwa);
    }
    delete json.dependencies[nazwa];
  }
  const eol = tekst.includes('\r\n') ? '\r\n' : '\n';
  return JSON.stringify(json, null, 2).replaceAll('\n', eol) + (tekst.endsWith('\n') ? eol : '');
}

function plikiWzorca(root, wzorzec, demo) {
  if (!/^docs\/[^/*]*\*[^/*]*\.md$/.test(wzorzec)) throw new Error('Niedozwolony wzorzec: ' + wzorzec);
  const [przed, po] = path.basename(wzorzec).split('*');
  const pliki = fs.readdirSync(bezpieczna(root, 'docs')).filter((n) => n.startsWith(przed) && n.endsWith(po));
  if (!pliki.length && !demo) throw new Error('Pusty wzorzec: ' + wzorzec);
  return pliki.map((plik) => bezpieczna(root, `docs/${plik}`));
}

export function zaplanujWyciecie(katalog, { demo = false, dopuscWycieteListy = false } = {}) {
  const root = fs.realpathSync(katalog);
  const operacje = new Set();
  const edycje = new Map();
  const podsumowania = [];
  for (const { nazwa, wpisy } of wczytajListyWyciecia(root)) {
    const pliki = new Set();
    const zmienione = new Set();
    let brakWpisu;
    for (const wpis of wpisy) {
      const [p, linia, nadmiar] = wpis.split(' :: ');
      if (nadmiar !== undefined) throw new Error('Niepoprawna linia: ' + wpis);
      const json = linia !== undefined && CELE_JSON.has(p);
      const cel = bezpieczna(root, json ? CELE_JSON.get(p) : p);
      if (linia === undefined && p.includes('*')) {
        for (const plik of plikiWzorca(root, p, demo)) pliki.add(plik);
      } else if (!fs.existsSync(cel)) {
        if (!demo) throw new Error('Brak wpisu: ' + (json ? CELE_JSON.get(p) : p));
      } else if (linia !== undefined) {
        const tekst = edycje.get(cel) ?? fs.readFileSync(cel, 'utf8');
        try {
          edycje.set(cel, json ? usunWpisJson(tekst, p, linia) : usunLinie(tekst, linia, p));
        } catch (blad) {
          if (!dopuscWycieteListy || !(blad instanceof BrakWpisu)) throw blad;
          brakWpisu ??= blad;
          continue;
        }
        zmienione.add(cel);
      } else {
        if (fs.lstatSync(cel).isDirectory() !== p.endsWith('/')) throw new Error('Niezgodny typ wpisu: ' + p);
        pliki.add(cel);
      }
    }
    // Kopia po eksporcie zachowuje listy dla strażników. Częściowe wycięcie nadal jest błędem.
    if (brakWpisu && (pliki.size || zmienione.size)) throw brakWpisu;
    for (const plik of pliki) operacje.add(plik);
    podsumowania.push({ nazwa, usuniete: pliki.size, zmienione: zmienione.size });
  }
  return { root, operacje, edycje, podsumowania };
}

export function wytnijModulyPrywatne(katalog, { raportuj = console.log, ...opcje } = {}) {
  const { root, operacje, edycje, podsumowania } = zaplanujWyciecie(katalog, opcje);
  for (const [cel, tekst] of edycje) fs.writeFileSync(cel, tekst);
  // Listy mogą wskazać katalog i plik wewnątrz niego. Usuń plik przed katalogiem.
  for (const cel of [...operacje].sort((a, b) => b.length - a.length)) {
    fs.rmSync(cel, { recursive: fs.lstatSync(cel).isDirectory() });
  }
  for (const cel of operacje) if (fs.existsSync(cel)) throw new Error('Nie wycięto: ' + path.relative(root, cel));
  for (const { nazwa, usuniete, zmienione } of podsumowania) {
    raportuj(`${nazwa}: usunięto ${usuniete} plików/katalogów, zmieniono ${zmienione} plików`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (!process.argv[2]) throw new Error('Podaj katalog eksportu');
    wytnijModulyPrywatne(process.argv[2], { demo: process.argv.includes('--demo') });
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
