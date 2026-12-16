// Arkusz listy zamówień: osobna sekcja przy końcu oms-uklad.css (przed sekcją karty), każda reguła zawężona do `.lista-zamowien`,
// kolory tylko ze zmiennych palety, stany przycisków i ruch zgodne z ustawieniami systemu.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../../../src/public/oms-uklad.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const ZNACZNIK = '/* LISTA ZAMÓWIEŃ */';
// Za sekcją listy stoi sekcja karty zamówienia — sekcja listy kończy się na jej znaczniku.
const KONIEC = '/* KARTA ZAMÓWIENIA */';
const odListy = css.includes(ZNACZNIK) ? css.slice(css.lastIndexOf(ZNACZNIK)) : '';
const sekcja = odListy.includes(KONIEC) ? odListy.slice(0, odListy.indexOf(KONIEC)) : odListy;
// Wyjątek: podtytuł stoi nad kontenerem listy, ma klasę tylko na tym ekranie.
const BEZ_PREFIKSU = new Set(['.lista-podtytul', '.lista-podtytul__ptaszek']);

function reguly(tekstCss) {
  const bez = tekstCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const wynik = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(bez))) wynik.push({ selektor: m[1].trim(), tresc: m[2].trim() });
  return wynik;
}
const wszystkie = reguly(sekcja);
const znajdz = (selektor) => wszystkie.filter((r) => r.selektor.split(',').some((s) => s.trim() === selektor));
const tresc = (fragment) =>
  znajdz(fragment)
    .map((r) => r.tresc)
    .join(' ');

describe('arkusz listy zamówień', () => {
  it('sekcja jest przy końcu pliku i ma reguły', () => {
    expect(sekcja).not.toBe('');
    expect(wszystkie.length).toBeGreaterThan(30);
  });

  it('każda reguła sekcji zaczyna się od .lista-zamowien', () => {
    const obce = wszystkie
      .filter((r) => !r.selektor.startsWith('@'))
      .flatMap((r) => r.selektor.split(','))
      .map((s) => s.trim())
      .filter((s) => !s.startsWith('.lista-zamowien') && ![...BEZ_PREFIKSU].some((p) => s.startsWith(p)));
    expect(obce).toEqual([]);
  });

  it('kolory tylko ze zmiennych, poza cieniem okienka', () => {
    const bezCienia = sekcja.replace(/rgb\(0 0 0 \/ \.14\)/g, '');
    expect(bezCienia).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(bezCienia).not.toMatch(/\b(rgb|rgba|hsl|oklch)\(/i);
  });

  it('rozmiary czcionek w rem', () => {
    expect(sekcja).not.toMatch(/font-size:\s*[\d.]+px/);
  });

  it('belka jest jasną kartą bez overflow: hidden, a po zaznaczeniu zmienia tło', () => {
    expect(sekcja).not.toMatch(/overflow:\s*hidden/);
    const belka = tresc('.lista-zamowien .belka-masowa');
    expect(belka).toContain('var(--powierzchnia-2)');
    expect(belka).toContain('border-radius: .6rem .6rem 0 0');
    expect(belka).toContain('min-height: 3.5rem');
    expect(belka).toContain('transition: background .15s');
    expect(tresc('.lista-zamowien .belka-masowa--aktywna')).toContain('background: var(--edycja-glowa)');
    expect(tresc('.lista-zamowien .przewijak-tabeli')).toContain('border-radius: 0 0 .6rem .6rem');
  });

  it('ukryty licznik i przycisk „odznacz” nie są nadpisane przez display', () => {
    expect(tresc('.lista-zamowien .belka-licznik[hidden]')).toContain('display: none');
    expect(tresc('.lista-zamowien .belka-masowa .belka-odznacz[hidden]')).toContain('display: none');
  });

  it('przejście tła belki wyłączone przy prefers-reduced-motion', () => {
    expect(sekcja).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^}]*belka-masowa[^}]*transition: none/);
  });

  it('wyłączone przyciski i wydruki mają opacity .45', () => {
    expect(tresc('.lista-zamowien .belka-masowa .btn:disabled')).toContain('opacity: .45');
    expect(tresc('.lista-zamowien .belka-masowa .wydruki--wylaczone')).toContain('opacity: .45');
  });

  it('zaznaczony wiersz ma tło edycji, token aktywny ramkę marki jasnej', () => {
    expect(tresc('.lista-zamowien tr.wiersz--zaznaczony > td')).toContain('var(--edycja-glowa)');
    const aktywny = tresc('.lista-zamowien .token-filtra:has(.token-filtra__zdejmij) > summary');
    expect(aktywny).toContain('var(--marka-jasna)');
    expect(aktywny).toContain('var(--edycja-glowa)');
  });

  it('token pusty ma ramkę przerywaną, a okienko cień z makiety', () => {
    expect(tresc('.lista-zamowien .token-filtra > summary')).toContain('1px dashed var(--ramka-pola)');
    expect(tresc('.lista-zamowien .wybor-filtra-lista')).toContain('box-shadow: 0 8px 28px rgb(0 0 0 / .14)');
  });

  it('nagłówki tabeli zwykłymi literami, ikony z promieniem .45rem', () => {
    const th = tresc('.lista-zamowien .przewijak-tabeli table th');
    expect(th).toContain('text-transform: none');
    expect(th).toContain('letter-spacing: 0');
    expect(tresc('.lista-zamowien .ikona')).toContain('border-radius: .45rem');
  });

  it('nagłówki przebijają wspólną regułę tabel panelu (wersaliki)', () => {
    // Wspólna reguła `.oms-shell main table th` ma swoistość (0,1,3); selektor listy musi mieć co najmniej tyle.
    expect(znajdz('.lista-zamowien .przewijak-tabeli table th').length).toBeGreaterThan(0);
  });

  it('kolumna Kwota: do prawej, waga 600, cyfry tabelaryczne', () => {
    const kwota = tresc('.lista-zamowien .komorka-kwota');
    expect(kwota).toContain('text-align: right');
    expect(kwota).toContain('font-weight: 600');
    expect(kwota).toContain('tabular-nums');
  });

  it('zaznaczony wiersz jest słabszy niż belka, a okienka wyrównane do tokenu', () => {
    expect(tresc('.lista-zamowien tr.wiersz--zaznaczony > td')).toContain('color-mix');
    // Wyrównanie do prawej krawędzi tokenu tylko na wąskim ekranie (jedna reguła, w bloku @media).
    expect(znajdz('.lista-zamowien .token-filtra:nth-last-of-type(-n+2) .wybor-filtra-lista')).toHaveLength(1);
    expect(tresc('.lista-zamowien .wybor-filtra-lista')).toContain('left: 0');
  });

  it('tabela ma minimalną szerokość i przewija się w poziomie', () => {
    expect(tresc('.lista-zamowien .przewijak-tabeli > table')).toContain('min-width: 960px');
  });

  it('wąski ekran: okienko mieści się w oknie, kbd ukryty', () => {
    expect(sekcja).toMatch(/@media \(max-width: 760px\)/);
    expect(sekcja).toContain('max-width: calc(100vw - 2rem)');
    expect(tresc('.lista-zamowien .szukajka-pole kbd')).toContain('display: none');
  });
});
