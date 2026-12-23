// Skrypt odświeżania statusu podjazdu na atrapie DOM (w repo nie ma jsdom) i atrapach fetch oraz zegara.
import { describe, it, expect, vi } from 'vitest';
import { podlaczOdswiezanie, ODSTEPY_MS } from '../../../src/public/podjazdy-odswiezanie.js';

class Wezel {
  constructor(tag, atrybuty = {}, dzieci = []) {
    this.tag = tag;
    this.atrybuty = { ...atrybuty };
    this.dzieci = [];
    this.rodzic = null;
    this.hidden = false;
    this.className = '';
    this.klasy = new Set();
    this.tekst = '';
    this.classList = { add: (k) => this.klasy.add(k), contains: (k) => this.klasy.has(k) };
    dzieci.forEach((d) => this.append(d));
  }
  get textContent() {
    return this.tekst;
  }
  set textContent(v) {
    this.tekst = String(v);
  }
  append(...w) {
    for (const d of w) {
      d.rodzic = this;
      this.dzieci.push(d);
    }
  }
  remove() {
    if (this.rodzic) this.rodzic.dzieci = this.rodzic.dzieci.filter((d) => d !== this);
    this.rodzic = null;
  }
  getAttribute(n) {
    return this.atrybuty[n] ?? null;
  }
  ma(sel) {
    if (sel.startsWith('.')) return this.klasy.has(sel.slice(1)) || this.className.split(' ').includes(sel.slice(1));
    const nazwa = sel.slice(1, -1);
    return nazwa in this.atrybuty;
  }
  wszystkie(sel) {
    return this.dzieci.flatMap((d) => [...(d.ma(sel) ? [d] : []), ...d.wszystkie(sel)]);
  }
  querySelector(sel) {
    return this.wszystkie(sel)[0] ?? null;
  }
  querySelectorAll(sel) {
    return this.wszystkie(sel);
  }
}

function ekran(tryb = 'wynik') {
  const wir = new Wezel('span');
  wir.className = 'wir';
  const tekst = new Wezel('span', { 'data-podjazd-tekst': '' });
  tekst.textContent = 'Wysłano do Allegro — oczekiwanie na potwierdzenie';
  const stan = new Wezel('strong', { 'data-podjazd-stan': '' }, [wir, tekst]);
  const kurier = new Wezel('p', { 'data-podjazd-kurier': '' });
  kurier.hidden = true;
  const blad = new Wezel('p', { 'data-podjazd-blad': '' });
  blad.hidden = true;
  const lista = new Wezel('dl', { 'data-podjazd-szczegoly-lista': '' });
  const ponow = new Wezel('p', { 'data-podjazd-ponow': '' });
  const kontener = new Wezel('div', { 'data-podjazd-odswiez': '5 /x', 'data-podjazd-tryb': tryb }, [
    stan,
    kurier,
    blad,
    lista,
    ponow,
  ]);
  const korzen = new Wezel('body', {}, [kontener]);
  const nasluch = [];
  const dok = {
    hidden: false,
    querySelectorAll: (s) => korzen.querySelectorAll(s),
    createElement: (tag) => new Wezel(tag),
    addEventListener: (nazwa, fn) => nasluch.push({ nazwa, fn }),
  };
  return { dok, kontener, stan, tekst, wir, kurier, blad, lista, ponow, nasluch };
}

// Zegar: zapamiętuje zaplanowane próby; `uplyw()` uruchamia najstarszą i czeka, aż jej obietnice się skończą.
function zegar() {
  const kolejka = [];
  return {
    ustawCzas: (fn, ms) => kolejka.push({ fn, ms }),
    odstepy: () => kolejka.map((k) => k.ms),
    liczba: () => kolejka.length,
    async uplyw() {
      const k = kolejka.shift();
      await k.fn();
      await new Promise((r) => setImmediate(r));
    },
  };
}
const odpowiedz = (dane, status = 200) => ({ status, json: async () => dane });

describe('odświeżanie statusu podjazdu', () => {
  it('pierwsza próba po 2 s; potwierdzenie usuwa wskaźnik, uzupełnia szczegóły i kończy odpytywanie', async () => {
    const e = ekran();
    const z = zegar();
    const pobierz = vi.fn(async () =>
      odpowiedz({
        stan: 'potwierdzony',
        nazwaKuriera: 'Allegro One Kurier',
        pickupId: 'odbior-1',
        carrierPickupId: 'przewoznik-1',
      }),
    );
    podlaczOdswiezanie(e.dok, { pobierz, ustawCzas: z.ustawCzas });
    expect(ODSTEPY_MS).toEqual([2000, 5000, 10000, 20000]);
    expect(z.odstepy()).toEqual([2000]);
    await z.uplyw();
    expect(pobierz).toHaveBeenCalledTimes(1);
    expect(pobierz).toHaveBeenCalledWith('/przesylki/podjazdy/5%20%2Fx/stan', {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    });
    expect(e.stan.querySelector('.wir')).toBeNull();
    expect(e.tekst.textContent).toBe('Potwierdzony');
    expect(e.stan.classList.contains('stan-ok')).toBe(true);
    expect(e.ponow.hidden).toBe(true);
    expect(e.kurier.textContent).toBe('Odbierze: Allegro One Kurier');
    expect(e.kurier.hidden).toBe(false);
    expect(e.lista.dzieci.map((d) => `${d.tag}:${d.textContent}`)).toEqual([
      'dt:ID podjazdu',
      'dd:odbior-1',
      'dt:ID u przewoźnika',
      'dd:przewoznik-1',
    ]);
    expect(z.liczba()).toBe(0);
  });

  it('cztery razy „oczekuje” w odstępach 2, 5, 10, 20 s: wskaźnik znika, napis się zmienia, piątej próby nie ma', async () => {
    const e = ekran();
    const z = zegar();
    const pobierz = vi.fn(async () => odpowiedz({ stan: 'oczekuje' }));
    podlaczOdswiezanie(e.dok, { pobierz, ustawCzas: z.ustawCzas });
    for (let i = 0; i < 3; i++) {
      await z.uplyw();
      expect(e.stan.querySelector('.wir')).not.toBeNull();
    }
    await z.uplyw();
    expect(pobierz).toHaveBeenCalledTimes(4);
    expect(e.stan.querySelector('.wir')).toBeNull();
    expect(e.tekst.textContent).toBe('Wysłano do Allegro — czeka na potwierdzenie');
    expect(z.liczba()).toBe(0);
    expect(e.ponow.hidden).toBe(false);
  });

  it('kolejne próby są planowane z odstępami 2000, 5000, 10000, 20000', async () => {
    const e = ekran();
    const planowane = [];
    const z = zegar();
    const ustawCzas = (fn, ms) => {
      planowane.push(ms);
      z.ustawCzas(fn, ms);
    };
    podlaczOdswiezanie(e.dok, { pobierz: async () => odpowiedz({ stan: 'oczekuje' }), ustawCzas });
    for (let i = 0; i < 10 && z.liczba(); i++) await z.uplyw();
    expect(planowane).toEqual([2000, 5000, 10000, 20000]);
  });

  it('ukryta karta wstrzymuje próbę do powrotu na wierzch', async () => {
    const e = ekran('podglad');
    const z = zegar();
    const pobierz = vi.fn(async () => odpowiedz({ stan: 'potwierdzony' }));
    e.dok.hidden = true;
    podlaczOdswiezanie(e.dok, { pobierz, ustawCzas: z.ustawCzas });
    await z.uplyw();
    expect(pobierz).not.toHaveBeenCalled();
    expect(e.nasluch.map((n) => n.nazwa)).toEqual(['visibilitychange']);
    e.dok.hidden = false;
    e.nasluch[0].fn();
    await new Promise((r) => setImmediate(r));
    expect(pobierz).toHaveBeenCalledTimes(1);
    expect(e.tekst.textContent).toBe('Potwierdzony');
  });

  it('odrzucony pokazuje powód i chowa „Sprawdź ponownie”', async () => {
    const e = ekran();
    const z = zegar();
    podlaczOdswiezanie(e.dok, {
      pobierz: async () => odpowiedz({ stan: 'odrzucony', bladOpis: 'Allegro odrzuciło zlecenie.' }),
      ustawCzas: z.ustawCzas,
    });
    await z.uplyw();
    expect(e.stan.querySelector('.wir')).toBeNull();
    expect(e.tekst.textContent).toBe('Odrzucony');
    expect(e.stan.classList.contains('stan-zle')).toBe(true);
    expect(e.blad.textContent).toBe('Allegro odrzuciło zlecenie.');
    expect(e.blad.hidden).toBe(false);
    expect(e.ponow.hidden).toBe(true);
    expect(z.liczba()).toBe(0);
  });

  it('błąd sieci i HTTP inny niż 200 usuwają wskaźnik i kończą odpytywanie', async () => {
    for (const pobierz of [
      vi.fn(async () => {
        throw new Error('siec');
      }),
      vi.fn(async () => odpowiedz({ blad: 'x' }, 400)),
    ]) {
      const e = ekran();
      const z = zegar();
      podlaczOdswiezanie(e.dok, { pobierz, ustawCzas: z.ustawCzas });
      await z.uplyw();
      expect(e.stan.querySelector('.wir')).toBeNull();
      expect(e.tekst.textContent).toBe('Wysłano do Allegro — czeka na potwierdzenie');
      expect(z.liczba()).toBe(0);
    }
  });

  it('nieznany: „Nieustalony”, powód widoczny, „Sprawdź ponownie” zostaje', async () => {
    const e = ekran();
    const z = zegar();
    podlaczOdswiezanie(e.dok, {
      pobierz: async () => odpowiedz({ stan: 'nieznany', bladOpis: 'Sukces bez pickupId.' }),
      ustawCzas: z.ustawCzas,
    });
    await z.uplyw();
    expect(e.tekst.textContent).toBe('Nieustalony');
    expect(e.blad.textContent).toBe('Sukces bez pickupId.');
    expect(e.ponow.hidden).toBe(false);
    expect(e.stan.querySelector('.wir')).toBeNull();
  });
});
