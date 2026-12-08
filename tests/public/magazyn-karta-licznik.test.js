// Licznik znaków nazwy (znak & liczy się jak 5, tak jak na serwerze) i kilka wyszukiwarek kategorii na jednej stronie.
import { describe, expect, it } from 'vitest';
import { dlugoscNazwyAllegro as naSerwerze } from '../../src/domena/allegro-oferta-z-karty.js';
import { dlugoscNazwyAllegro, podlaczKategorie, podlaczLicznikiZnakow } from '../../src/public/magazyn-karta.js';

class El {
  constructor(atr = {}) {
    this.atr = { ...atr };
    this.dataset = {};
    this.sluchacze = {};
    this.klasy = new Set();
    this.textContent = '';
    this.value = '';
    this.hidden = false;
    this.mapa = {};
    this.classList = {
      toggle: (k, w) => (w ? this.klasy.add(k) : this.klasy.delete(k)),
      contains: (k) => this.klasy.has(k),
    };
  }
  addEventListener(t, f) {
    (this.sluchacze[t] ??= []).push(f);
  }
  zdarzenie(t) {
    const e = {
      type: t,
      target: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    for (const f of this.sluchacze[t] ?? []) f(e);
    return e;
  }
  setAttribute(n, w) {
    this.atr[n] = String(w);
  }
  getAttribute(n) {
    return this.atr[n] ?? null;
  }
  removeAttribute(n) {
    delete this.atr[n];
  }
  hasAttribute(n) {
    return n in this.atr;
  }
  querySelector(s) {
    return this.mapa[s] ?? null;
  }
  querySelectorAll(s) {
    return this.mapa[s] ?? [];
  }
  matches() {
    return false;
  }
  closest(s) {
    return s === 'form' ? this.formularz : null;
  }
  contains(el) {
    return el === this || Object.values(this.mapa).includes(el);
  }
  focus() {
    this.dok.activeElement = this;
  }
  replaceChildren() {}
  append() {}
  scrollIntoView() {}
}

describe('dlugoscNazwyAllegro (przeglądarka)', () => {
  it('liczy & jak 5 znaków, tak samo jak serwer', () => {
    expect(dlugoscNazwyAllegro('Lampa')).toBe(5);
    expect(dlugoscNazwyAllegro('Abażur & klosz')).toBe(18);
    for (const t of ['', 'Lampa stołowa', 'A&B&C', 'Półcień & Cień'])
      expect(dlugoscNazwyAllegro(t)).toBe(naSerwerze(t));
  });
});

function stronaLicznika(limit, { wartosc = '', tekst = '' } = {}) {
  const pole = new El({ 'data-licznik-znakow': 'licz-1', ...(limit ? { 'data-limit': String(limit) } : {}) });
  const licznik = new El();
  pole.value = wartosc;
  licznik.textContent = tekst;
  const dok = {
    getElementById: (id) => (id === 'licz-1' ? licznik : null),
    querySelectorAll: (s) => (s === 'input[data-licznik-znakow]' ? [pole] : []),
  };
  podlaczLicznikiZnakow(dok);
  const wpisz = (t) => {
    pole.value = t;
    pole.zdarzenie('input');
  };
  return { pole, licznik, wpisz };
}

describe('licznik znaków nazwy', () => {
  it('zwykła nazwa: N / 75 znaków, bez błędu', () => {
    const s = stronaLicznika();
    s.wpisz('Lampa stołowa');
    expect(s.licznik.textContent).toBe('13 / 75 znaków (znak & liczy się jak 5)');
    expect(s.pole.getAttribute('aria-invalid')).toBe('false');
    expect(s.licznik.classList.contains('blad-pola')).toBe(false);
  });

  it('znak & liczy się jak 5', () => {
    const s = stronaLicznika();
    s.wpisz('A&B');
    expect(s.licznik.textContent).toContain('7 / 75');
  });

  it('ponad limit: aria-invalid i klasa błędu, po skróceniu znikają; data-limit zmienia limit', () => {
    const s = stronaLicznika(10);
    s.wpisz('12345678&');
    expect(s.licznik.textContent).toContain('13 / 10');
    expect(s.pole.getAttribute('aria-invalid')).toBe('true');
    expect(s.licznik.classList.contains('blad-pola')).toBe(true);
    s.wpisz('1234567890');
    expect(s.pole.getAttribute('aria-invalid')).toBe('false');
    expect(s.licznik.classList.contains('blad-pola')).toBe(false);
  });

  it('puste pole: tekst licznika z serwera zostaje, po wpisaniu liczy', () => {
    const s = stronaLicznika(undefined, { tekst: '92 / 75 znaków (znak & liczy się jak 5)' });
    expect(s.licznik.textContent).toBe('92 / 75 znaków (znak & liczy się jak 5)');
    s.wpisz('abc');
    expect(s.licznik.textContent).toContain('3 / 75');
  });

  it('pole z wartością przy wczytaniu — liczone od razu', () => {
    const s = stronaLicznika(undefined, { wartosc: 'Lampa', tekst: 'stary' });
    expect(s.licznik.textContent).toContain('5 / 75');
  });

  it('strona bez pól licznika i bez elementu licznika nie rzuca', () => {
    expect(() => podlaczLicznikiZnakow({ querySelectorAll: () => [] })).not.toThrow();
    const pole = new El({ 'data-licznik-znakow': 'brak' });
    expect(() => podlaczLicznikiZnakow({ getElementById: () => null, querySelectorAll: () => [pole] })).not.toThrow();
    expect(() => pole.zdarzenie('input')).not.toThrow();
  });
});

function wiersz(dok, formularz, nr) {
  const korzen = new El();
  const pole = new El({ id: `szukaj-${nr}`, 'aria-describedby': `pomoc-${nr}` });
  const ukryte = new El({ type: 'hidden' });
  const lista = new El({ id: `lista-${nr}` });
  lista.hidden = true;
  const blad = new El();
  blad.id = `blad-${nr}`;
  blad.hidden = true;
  for (const e of [korzen, pole, ukryte, lista, blad]) e.dok = dok;
  korzen.formularz = formularz;
  korzen.ownerDocument = dok;
  korzen.mapa = {
    '[data-kat-szukaj]': pole,
    '[data-kat-wartosc]': ukryte,
    '[data-kat-lista]': lista,
    '[data-kat-blad]': blad,
  };
  podlaczKategorie(korzen, { pobierz: () => new Promise(() => {}) });
  return { pole, ukryte, blad };
}

describe('kilka wyszukiwarek kategorii na jednej stronie', () => {
  it('submit blokuje tylko egzemplarz z tekstem bez wyboru i pokazuje jego komunikat', () => {
    const dok = { activeElement: null, addEventListener() {}, createElement: () => new El() };
    const formularz = new El();
    formularz.dok = dok;
    formularz.mapa = { 'input[type="radio"][name="kategoria_id"]': [] };
    const a = wiersz(dok, formularz, 1);
    const b = wiersz(dok, formularz, 2);
    // czysty submit: nic nie zablokowane
    expect(formularz.zdarzenie('submit').defaultPrevented).toBe(false);
    expect(a.blad.hidden).toBe(true);
    // tekst bez wyboru tylko w drugim wierszu
    b.pole.value = 'abażur';
    b.pole.zdarzenie('input');
    const e = formularz.zdarzenie('submit');
    expect(e.defaultPrevented).toBe(true);
    expect(b.blad.hidden).toBe(false);
    expect(b.pole.getAttribute('aria-describedby')).toBe('pomoc-2 blad-2');
    expect(b.pole.getAttribute('aria-invalid')).toBe('true');
    expect(a.blad.hidden).toBe(true);
    expect(a.pole.getAttribute('aria-describedby')).toBe('pomoc-1');
    expect(a.pole.getAttribute('aria-invalid')).toBeNull();
  });
});
