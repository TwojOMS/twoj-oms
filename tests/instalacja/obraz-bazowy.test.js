import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// Każdy obraz OMS-u (produkcja, narzędzia wydania, demo, piaskownica, klient, zdjęcia) stoi na tym samym
// Node przypiętym skrótem indeksu. Bez skrótu `docker build` bierze obraz z pamięci podręcznej hosta,
// więc produkcja potrafi zostać na starym Node mimo poprawek bezpieczeństwa w nowszym.
const KORZEN = path.resolve(import.meta.dirname, '../..');
const dockerfile = (plik) => fs.readFileSync(path.join(KORZEN, plik), 'utf8');
const pliki = execFileSync('git', ['ls-files'], { cwd: KORZEN, encoding: 'utf8' })
  .split('\n')
  .filter((p) => /(^|\/)Dockerfile[^/]*$/.test(p));
const PRZYPIETY = /^FROM node:24-bookworm-slim@sha256:([0-9a-f]{64})$/;
// Skrót indeksu wieloarchitekturowego (amd64 + arm64) i NODE_VERSION z konfiguracji tego obrazu.
// Zmiana obrazu bazowego = zmiana obu wartości tutaj i w każdym Dockerfile naraz.
const SKROT = '57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202';
const WERSJA = '24.24.0';

describe('obraz bazowy Node', () => {
  // Lista plików pochodzi z git ls-files, więc nowy Dockerfile trafia pod strażnika sam.
  // Tu tylko dowód, że wzorzec nazw w ogóle coś łapie.
  it('wzorzec nazw znajduje obraz klienta', () => {
    expect(pliki).toContain('deploy/klient/Dockerfile');
  });

  it('każdy FROM przypięty skrótem i wszystkie ten sam skrót', () => {
    const skroty = new Set();
    for (const plik of pliki) {
      const fromy = dockerfile(plik)
        .split(/\r?\n/)
        .filter((l) => /^FROM\s/i.test(l));
      expect(fromy.length, plik).toBeGreaterThan(0);
      for (const l of fromy) {
        const m = PRZYPIETY.exec(l);
        expect(m, `${plik}: ${l}`).not.toBeNull();
        skroty.add(m[1]);
      }
    }
    expect([...skroty]).toEqual([SKROT]);
  });

  it('komentarz w obrazie klienta podaje wersję Node przypiętego skrótu', () => {
    expect(dockerfile('deploy/klient/Dockerfile')).toMatch(/^# Wersja obrazu bazowego: Node 24\.\d+\.\d+\.$/m);
    expect(dockerfile('deploy/klient/Dockerfile')).toContain(`# Wersja obrazu bazowego: Node ${WERSJA}.\n`);
  });
});
