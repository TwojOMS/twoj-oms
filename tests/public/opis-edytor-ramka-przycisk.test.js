import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ejs from 'ejs';
import { describe, expect, it } from 'vitest';

const widok = fileURLToPath(new URL('../../src/moduly/magazyn/widoki/_karta-opis-edytor.ejs', import.meta.url));
const css = readFileSync(fileURLToPath(new URL('../../src/public/opis-edytor.css', import.meta.url)), 'utf8');

const renderuj = (trybSzablonu) =>
  ejs.renderFile(widok, {
    nowa: false,
    trybSzablonu,
    zasob: (nazwa) => `/${nazwa}`,
    opisKarty: {
      edytor: { json: '{}' },
      szablony: [],
      zdjecia: [],
      sekcje: [],
      podglad: [],
      mozeZarzadzacSzablonami: false,
    },
  });

describe('edytor opisu: ramka pola tekstu i przycisk dodawania sekcji', () => {
  it.each([
    ['karty', false],
    ['szablonu', true],
  ])('widok %s ma jeden przycisk dodawania sekcji z układem „tekst”', async (_nazwa, trybSzablonu) => {
    const html = await renderuj(trybSzablonu);
    const wartosci = [...html.matchAll(/data-oe-dodaj="([^"]*)"/g)].map((m) => m[1]);
    expect(wartosci).toEqual(['tekst']);
  });

  it('fokus pola tekstu nie rysuje własnego obrysu (zostaje ramka pudełka)', () => {
    const regula = css.match(/\.oe \.oe-tekst-pole:focus-visible\s*\{([^}]*)\}/);
    expect(regula).not.toBeNull();
    expect(regula[1]).toMatch(/outline:\s*none/);
    expect(css).toMatch(/\.oe-tekst-box:focus-within\s*\{/);
  });
});
