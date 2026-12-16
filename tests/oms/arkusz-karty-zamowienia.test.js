import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/public/oms-uklad.css', 'utf8').replace(/\r/g, '');
const sekcja = css.slice(css.indexOf('/* KARTA ZAMÓWIENIA */'));

function cialo(selektor, zrodlo = sekcja) {
  const wzor = new RegExp(`(?:^|[\\s,}])${selektor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`);
  return zrodlo.match(wzor)?.[1] ?? null;
}

describe('arkusz karty zamówienia', () => {
  it('szerokość karty do 1680 px bez marginesów auto', () => {
    expect(css).toMatch(/\.szer-karta-zamowienia > :not\(style\) \{ max-width: 1680px; \}/);
    expect(css).toMatch(/\.szer-karta > :not\(\.strona-kampania\):not\(style\) \{ max-width: 1222px; \}/);
  });

  it('sekcja karty stoi za sekcją listy zamówień', () => {
    expect(css.indexOf('/* KARTA ZAMÓWIENIA */')).toBeGreaterThan(css.indexOf('/* LISTA ZAMÓWIEŃ */'));
  });

  it('rzędy okien: dwie kolumny, równa wysokość, pojedyncze okno na całą szerokość', () => {
    const rzad = cialo('.szer-karta-zamowienia .rzad-karty');
    expect(rzad).toMatch(/grid-template-columns:\s*1fr 1fr/);
    expect(rzad).toMatch(/align-items:\s*stretch/);
    expect(cialo('.szer-karta-zamowienia .rzad-karty > .panel')).toMatch(/margin-top:\s*0/);
    expect(cialo('.szer-karta-zamowienia .rzad-karty > .panel:only-child')).toMatch(/grid-column:\s*1 \/ -1/);
    expect(cialo('.szer-karta-zamowienia .metryczka')).toMatch(/align-items:\s*stretch/);
    expect(cialo('.szer-karta-zamowienia .panel-glowa')).toMatch(/min-height:\s*2\.6rem/);
    expect(sekcja).toMatch(
      /@media \(max-width: 1000px\)\s*\{\s*\.szer-karta-zamowienia \.rzad-karty \{ grid-template-columns: 1fr; \}/,
    );
  });

  it('współdzielone układy poza kartą zostają przy starcie', () => {
    expect(cialo('.dwie-kolumny', css)).toMatch(/align-items:\s*start/);
    expect(cialo('.metryczka', css)).toMatch(/align-items:\s*start/);
  });

  it('przycisk ostrożny z palety błędu, bez nazwy groza', () => {
    expect(cialo('.btn--ostrozny')).toMatch(/color:\s*var\(--blad-tekst\)[\s\S]*border-color:\s*var\(--blad-ramka\)/);
    expect(cialo('.btn--ostrozny:hover')).toMatch(/background:\s*var\(--blad-tlo\)/);
    expect(sekcja).not.toMatch(/\.btn--groza/);
  });

  it('rozwijane objaśnienie i termin w nagłówku', () => {
    expect(cialo('.szer-karta-zamowienia .co-to summary')).toMatch(/color:\s*var\(--link\)[\s\S]*width:\s*max-content/);
    expect(cialo('.termin-naglowek')).toMatch(/white-space:\s*nowrap/);
    expect(cialo('.termin-naglowek--dzis')).toMatch(
      /var\(--uwaga-tlo\)[\s\S]*var\(--uwaga-tekst\)[\s\S]*var\(--uwaga-kreska\)/,
    );
    expect(cialo('.termin-naglowek--po')).toMatch(
      /var\(--blad-tlo\)[\s\S]*var\(--blad-tekst\)[\s\S]*var\(--blad-ramka\)/,
    );
  });

  it('objaśnienie i lista wiadomości w rozmiarach makiety', () => {
    expect(cialo('.szer-karta-zamowienia .co-to')).toMatch(
      /font-size:\s*\.8125rem[\s\S]*color:\s*var\(--tekst-przygaszony\)/,
    );
    expect(cialo('.szer-karta-zamowienia .wiad li')).toMatch(/grid-template-columns:\s*auto 1fr auto/);
    expect(cialo('.szer-karta-zamowienia .wiad')).toMatch(/list-style:\s*none/);
  });

  it('rozmiary w rem, kolory tylko z palety', () => {
    expect(sekcja).not.toMatch(/font-size:\s*\d+px/);
    expect(sekcja).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });
});
