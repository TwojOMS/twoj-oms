import { describe, expect, it } from 'vitest';
import { czyFokusSzukania, ileWybranych } from '../../src/public/filtry-wyboru.js';

const zdarzenie = (nadpisz = {}) => ({
  key: '/',
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  isComposing: false,
  target: { tagName: 'BODY', isContentEditable: false },
  ...nadpisz,
});

describe('klawisz „/” przenosi fokus do szukania na liście', () => {
  it('„/” na stronie (poza polem) — tak', () => {
    expect(czyFokusSzukania(zdarzenie())).toBe(true);
    expect(czyFokusSzukania(zdarzenie({ target: { tagName: 'A' } }))).toBe(true);
    expect(czyFokusSzukania(zdarzenie({ target: { tagName: 'BUTTON' } }))).toBe(true);
  });

  it('inny klawisz — nie', () => {
    expect(czyFokusSzukania(zdarzenie({ key: '?' }))).toBe(false);
    expect(czyFokusSzukania(zdarzenie({ key: 'Escape' }))).toBe(false);
  });

  it('w polach formularza i w edytowalnej treści — nie (tam „/” to zwykły znak)', () => {
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) {
      expect(czyFokusSzukania(zdarzenie({ target: { tagName } }))).toBe(false);
    }
    expect(czyFokusSzukania(zdarzenie({ target: { tagName: 'DIV', isContentEditable: true } }))).toBe(false);
  });

  it('z Ctrl, Cmd albo Alt — nie (skróty przeglądarki zostają)', () => {
    expect(czyFokusSzukania(zdarzenie({ ctrlKey: true }))).toBe(false);
    expect(czyFokusSzukania(zdarzenie({ metaKey: true }))).toBe(false);
    expect(czyFokusSzukania(zdarzenie({ altKey: true }))).toBe(false);
  });

  it('w trakcie składania znaku (IME) — nie', () => {
    expect(czyFokusSzukania(zdarzenie({ isComposing: true }))).toBe(false);
  });

  it('bez celu zdarzenia — tak', () => {
    expect(czyFokusSzukania(zdarzenie({ target: null }))).toBe(true);
  });
});

describe('odmiana liczby wybranych opcji', () => {
  it('2 wybrane, 5 wybranych, 12 wybranych, 22 wybrane', () => {
    expect([2, 5, 12, 22].map(ileWybranych)).toEqual(['2 wybrane', '5 wybranych', '12 wybranych', '22 wybrane']);
  });
});
