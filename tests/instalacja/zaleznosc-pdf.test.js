// Scalanie PDF-ów idzie przez rozwijany fork `@cantoo/pdf-lib`; stary `pdf-lib` (bez wydań od 2021) nie może wrócić
// ani do zależności, ani do importów.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const KORZEN = fileURLToPath(new URL('../../', import.meta.url));
const json = (plik) => JSON.parse(readFileSync(new URL(`../../${plik}`, import.meta.url), 'utf8'));

describe('zależność PDF', () => {
  it('package.json: @cantoo/pdf-lib przypięty dokładnie, bez pdf-lib', () => {
    const pakiet = json('package.json');
    expect(pakiet.dependencies['@cantoo/pdf-lib']).toBe('2.11.1');
    expect(pakiet.dependencies['pdf-lib']).toBeUndefined();
    expect(pakiet.devDependencies?.['pdf-lib']).toBeUndefined();
  });

  it('package-lock.json: brak pakietu pdf-lib', () => {
    const zamek = json('package-lock.json');
    const pdfLib = Object.keys(zamek.packages).filter((p) => /(^|\/)node_modules\/pdf-lib$/.test(p));
    expect(pdfLib).toEqual([]);
    expect(zamek.packages['node_modules/@cantoo/pdf-lib']?.version).toBe('2.11.1');
  });

  it("src/ i tests/: żadnego importu z 'pdf-lib'", () => {
    // Wzorzec sklejany z części, żeby ten plik sam siebie nie znajdował.
    const nazwa = ['pdf', 'lib'].join('-');
    const wynik = spawnSync(
      'git',
      ['grep', '--untracked', '-l', '-E', `(from|import\\(|require\\() *'${nazwa}'`, '--', 'src', 'tests'],
      {
        cwd: KORZEN,
        encoding: 'utf8',
      },
    );
    expect(wynik.stdout.split('\n').filter(Boolean)).toEqual([]);
    expect(wynik.status).toBe(1); // git grep: 1 = brak trafień, 2 = błąd
  });
});
