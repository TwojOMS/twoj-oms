import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function pliki(katalog, koniec) {
  const wynik = [];
  for (const wpis of readdirSync(katalog, { withFileTypes: true })) {
    const sciezka = join(katalog, wpis.name);
    if (wpis.isDirectory()) wynik.push(...pliki(sciezka, koniec));
    else if (wpis.name.endsWith(koniec)) wynik.push(sciezka);
  }
  return wynik;
}

// import/export na poziomie pliku (początek wiersza) — dynamiczne import() nie liczą się.
const MA_MODULY = /^\s*(import\s+[\w{*'"]|export\s+(?:default|const|let|var|function|async|class|\{|\*))/m;

describe('skrypty ES-modułowe w widokach', () => {
  it('znacznik <script> pliku z import/export ma type="module"', () => {
    const sprawdzone = [];
    const zle = [];
    for (const widok of pliki('src', '.ejs')) {
      const tekst = readFileSync(widok, 'utf8');
      for (const m of tekst.matchAll(/<script\b[^>]*\bsrc="<%=\s*zasob\('([^']+\.js)'\)\s*%>"[^>]*>/g)) {
        const plik = join('src/public', m[1]);
        if (!existsSync(plik)) continue;
        sprawdzone.push(m[1]);
        if (MA_MODULY.test(readFileSync(plik, 'utf8')) && !/\btype="module"/.test(m[0])) zle.push(`${widok}: ${m[1]}`);
      }
    }
    expect(sprawdzone).toContain('podjazdy-odswiezanie.js');
    expect(zle).toEqual([]);
  });
});
