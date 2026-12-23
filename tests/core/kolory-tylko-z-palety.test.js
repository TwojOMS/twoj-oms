import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const czytaj = (p) => readFileSync(p, 'utf8');
const bezKomentarzy = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

// Arkusze, w których kolor wprost jest dozwolony — ścieżka → powód.
const WYJATKI = {
  'src/public/wiadomosci.css': 'ekran Wiadomości zostaje w dotychczasowym wyglądzie',
  'src/public/oms-logowanie.css': 'zielony ekranu logowania to kolor marki produktu',
};

function arkusze() {
  const publiczne = readdirSync('src/public')
    .filter((n) => n.endsWith('.css'))
    .map((n) => `src/public/${n}`);
  const moduly = readdirSync('src/moduly', { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join('src/moduly', d.name, 'zasoby')))
    .flatMap((d) =>
      readdirSync(join('src/moduly', d.name, 'zasoby'))
        .filter((n) => n.endsWith('.css'))
        .map((n) => `src/moduly/${d.name}/zasoby/${n}`),
    );
  return [...publiczne, ...moduly].sort();
}

const sprawdzane = arkusze().filter((p) => !(p in WYJATKI));

describe('kolory tylko z palety', () => {
  it.each(sprawdzane)('%s nie ma koloru #hex poza paletami', (plik) => {
    let css = bezKomentarzy(czytaj(plik));
    if (plik === 'src/public/oms-uklad.css') {
      css = css.replace(/:root\s*\{[\s\S]*?\}/, '').replace(/html\[data-motyw="ciemny"\]\s*\{[\s\S]*?\}/, '');
    }
    const zostaly = css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    expect(zostaly, `${plik}: kolory wpisane wprost: ${zostaly.join(', ')}`).toEqual([]);
  });

  it('każdy wyjątek istnieje na dysku', () => {
    expect(Object.keys(WYJATKI).filter((p) => !existsSync(p))).toEqual([]);
  });

  it('sprawdza co najmniej 8 arkuszy', () => {
    expect(sprawdzane.length).toBeGreaterThanOrEqual(8);
  });
});

describe('zaokrąglenie przycisków', () => {
  const css = bezKomentarzy(czytaj('src/public/oms-uklad.css'));
  const promien = (selektor) => {
    const blok = css.match(
      new RegExp(`^\\s*${selektor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]+)\\}`, 'm'),
    )?.[1];
    expect(blok, selektor).toBeTruthy();
    return blok.match(/border-radius\s*:\s*([^;]+)/)?.[1].trim();
  };
  it.each(['.btn', '.lista-zamowien .belka-masowa .btn', '.szukajka button', '.menu-uzytkownika-panel button'])(
    '%s ma border-radius: var(--r-el)',
    (selektor) => {
      expect(promien(selektor)).toBe('var(--r-el)');
    },
  );
});
