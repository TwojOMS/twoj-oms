// Okno „Podgląd na Allegro” w edytorze opisu: znaczniki w partialu i zachowanie skryptu na atrapie DOM.
import { fileURLToPath } from 'node:url';
import ejs from 'ejs';
import { describe, expect, it, vi } from 'vitest';
import { KLUCZ_PRODUKTU, podlaczPodglad } from '../../src/public/opis-podglad.js';

const widok = fileURLToPath(new URL('../../src/moduly/magazyn/widoki/_karta-opis-edytor.ejs', import.meta.url));

const renderuj = (trybSzablonu) =>
  ejs.renderFile(widok, {
    nowa: false,
    trybSzablonu,
    karta: trybSzablonu ? undefined : { id: 41 },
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

const ile = (html, wzor) => (html.match(wzor) ?? []).length;

describe('edytor opisu: przycisk i okno podglądu oferty (widok)', () => {
  it('w szablonie: przycisk, okno, wyszukiwarka produktu i przełącznik', async () => {
    const html = await renderuj(true);
    const akcje = html.slice(html.lastIndexOf('<span class="oe-dol-akcje">'));
    expect(akcje.slice(0, akcje.indexOf('</span>'))).toMatch(
      /<button type="button"[^>]*data-opa-otworz[^>]*>Podgląd na Allegro<\/button>/,
    );
    expect(ile(html, /<dialog[^>]*data-opa-okno/g)).toBe(1);
    expect(html).toMatch(/<dialog[^>]*data-opa-rodzaj="szablon"/);
    expect(html).toMatch(/data-wybor-karty="\/magazyn\/karty\/podpowiedzi"/);
    expect(html).toMatch(/role="combobox"/);
    expect(html).toMatch(/role="listbox"/);
    expect(html).toContain('/wybor-karty.js');
    expect(html).toContain('/opis-podglad.js');
    expect(html).toContain('/opis-podglad.css');
    expect(html).toMatch(/data-opa-przelacz="komputer"[^>]*aria-pressed="true"[^>]*>Komputer</);
    expect(html).toMatch(/data-opa-przelacz="telefon"[^>]*aria-pressed="false"[^>]*>Telefon</);
    expect(html).toMatch(/data-opa-ramka[^>]*data-opa-widok="komputer"/);
    expect(html).toMatch(/data-opa-zamknij[^>]*>Zamknij</);
    expect(ile(html, /data-opa-stan/g)).toBe(1);
    expect(ile(html, /data-oe-dodaj=/g)).toBe(1);
  });

  it('czytnik dostaje krótki stan z osobnego role="status", nie cały podgląd z ramki', async () => {
    for (const trybSzablonu of [true, false]) {
      const html = await renderuj(trybSzablonu);
      const okno = html.slice(html.indexOf('<dialog'), html.indexOf('</dialog>'));
      const ramka = okno.match(/<div[^>]*data-opa-ramka[^>]*>/)?.[0] ?? '';
      expect(ramka).not.toBe('');
      expect(ramka).not.toContain('aria-live');
      expect(ramka).not.toContain('role=');
      expect(okno).toMatch(/<[a-z]+ class="opa-okno-stan" role="status" data-opa-stan><\/[a-z]+>/);
    }
  });

  it('pola wyszukiwarki nie mają nazw, więc „Zapisz szablon” ich nie wysyła', async () => {
    const html = await renderuj(true);
    const okno = html.slice(html.indexOf('<dialog'), html.indexOf('</dialog>'));
    expect(okno).not.toMatch(/<(input|select|textarea)[^>]*\sname=/);
    expect(okno).not.toMatch(/<button(?![^>]*type="button")/);
  });

  it('na karcie: przycisk i okno tej karty, bez wyszukiwarki', async () => {
    const html = await renderuj(false);
    expect(html).toMatch(/data-opa-otworz[^>]*>Podgląd na Allegro</);
    expect(html).toMatch(/<dialog[^>]*data-opa-rodzaj="karta"[^>]*data-opa-karta="41"/);
    expect(html).not.toContain('data-wybor-karty');
    expect(html).not.toContain('/wybor-karty.js');
    expect(html).toMatch(/data-opa-przelacz="telefon"/);
    expect(ile(html, /data-oe-dodaj=/g)).toBe(1);
  });
});

// ——— Atrapa DOM ————————————————————————————————————————————————————————————————————————————

class El {
  constructor(dok, atr = {}) {
    this.dok = dok;
    this.ownerDocument = dok;
    this.atr = { ...atr };
    this.sluchacze = {};
    this.mapa = {};
    this.value = '';
    this.innerHTML = '';
    this.dzieci = [];
    this.open = false;
  }
  addEventListener(t, f) {
    (this.sluchacze[t] ??= []).push(f);
  }
  zdarzenie(t, target = this, dodatki = {}) {
    const e = {
      type: t,
      target,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...dodatki,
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
  querySelector(s) {
    const w = this.mapa[s];
    return Array.isArray(w) ? w[0] : (w ?? null);
  }
  querySelectorAll(s) {
    const w = this.mapa[s];
    return Array.isArray(w) ? w : w ? [w] : [];
  }
  matches(s) {
    return Boolean(this.atr[s.replace(/^\[|\]$/g, '')] !== undefined);
  }
  focus() {
    this.dok.activeElement = this;
  }
  replaceChildren(...d) {
    this.dzieci = d;
    this.innerHTML = '';
  }
  get textContent() {
    return this.dzieci.map((d) => (typeof d === 'string' ? d : d.textContent)).join('') || this._tekst || '';
  }
  set textContent(t) {
    this._tekst = t;
  }
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
    this.zdarzenie('close');
  }
}

function strona({ rodzaj = 'szablon', kartaId = '', sekcje, magazyn, pobierz } = {}) {
  const dok = { activeElement: null };
  dok.createElement = () => new El(dok);
  const root = new El(dok);
  const przycisk = new El(dok, { 'data-opa-otworz': '' });
  const okno = new El(dok, {
    'data-opa-okno': '',
    'data-opa-rodzaj': rodzaj,
    'data-opa-karta': kartaId,
    'data-opa-adres': '/magazyn/oferty/podglad-opisu',
  });
  const ramka = new El(dok, { 'data-opa-ramka': '', 'data-opa-widok': 'komputer' });
  const zamknij = new El(dok, { 'data-opa-zamknij': '' });
  const stanEl = new El(dok, { role: 'status', 'data-opa-stan': '' });
  const komputer = new El(dok, { 'data-opa-przelacz': 'komputer', 'aria-pressed': 'true' });
  const telefon = new El(dok, { 'data-opa-przelacz': 'telefon', 'aria-pressed': 'false' });
  const produkt = new El(dok, { 'data-wybor-karty': '/magazyn/karty/podpowiedzi' });
  const pole = new El(dok, { role: 'combobox' });
  const poleId = new El(dok, { type: 'hidden' });
  produkt.mapa = { '[role="combobox"]': pole, 'input[type="hidden"]': poleId };
  okno.mapa = {
    '[data-opa-ramka]': ramka,
    '[data-opa-zamknij]': zamknij,
    '[data-opa-stan]': stanEl,
    '[data-opa-przelacz]': [komputer, telefon],
    '[data-wybor-karty]': rodzaj === 'szablon' ? produkt : undefined,
  };
  root.mapa = { '[data-opa-otworz]': przycisk, '[data-opa-okno]': okno };
  // Stan edytora: to, co zwraca opis-edytor.js po `zbierz()` — także niezapisana zmiana.
  let stan = sekcje ?? [{ elementy: [{ typ: 'tekst', html: '<p>Zapisany abażur</p>' }] }];
  root.sekcjeOpisu = () => stan.map((s) => ({ elementy: s.elementy.map((e) => ({ ...e })) }));
  const zapytania = [];
  const fetchAtrapa =
    pobierz ??
    (async (adres, opcje) => {
      zapytania.push({ adres, ...opcje, cialo: JSON.parse(opcje.body) });
      return {
        ok: true,
        status: 200,
        text: async () =>
          '<div class="opa" data-podglad-opisu><select name="konto" data-opa-konto><option>konto-a</option></select></div>',
      };
    });
  podlaczPodglad(root, { pobierz: fetchAtrapa, magazyn: () => magazyn });
  const zmienStan = (nowy) => {
    stan = nowy;
  };
  return {
    dok,
    root,
    przycisk,
    okno,
    ramka,
    stan: stanEl,
    zamknij,
    komputer,
    telefon,
    produkt,
    pole,
    poleId,
    zapytania,
    zmienStan,
  };
}

const poczekaj = () => new Promise((r) => setTimeout(r, 0));

function magazynZ(poczatek = {}) {
  const dane = { ...poczatek };
  return {
    dane,
    getItem: (k) => (k in dane ? dane[k] : null),
    setItem: (k, w) => {
      dane[k] = String(w);
    },
  };
}

describe('okno podglądu oferty (skrypt)', () => {
  it('otwarcie wysyła POST z sekcjami ze stanu edytora, z niezapisaną zmianą', async () => {
    const s = strona({ rodzaj: 'karta', kartaId: '41', magazyn: magazynZ() });
    s.zmienStan([{ elementy: [{ typ: 'tekst', html: '<p>Niezapisany klosz lnianny</p>' }] }]);
    s.przycisk.zdarzenie('click');
    await poczekaj();
    expect(s.okno.open).toBe(true);
    expect(s.zapytania).toHaveLength(1);
    const z = s.zapytania[0];
    expect(z.adres).toBe('/magazyn/oferty/podglad-opisu');
    expect(z.method).toBe('POST');
    expect(z.cialo).toEqual({
      rodzaj: 'karta',
      kartaId: 41,
      konto: null,
      sekcje: [{ elementy: [{ typ: 'tekst', html: '<p>Niezapisany klosz lnianny</p>' }] }],
    });
    expect(s.ramka.innerHTML).toContain('data-podglad-opisu');
  });

  it('odpowiedź 400 też trafia do ramki', async () => {
    const s = strona({
      rodzaj: 'karta',
      kartaId: '41',
      magazyn: magazynZ(),
      pobierz: async () => ({ ok: false, status: 400, text: async () => '<div class="opa">Zły opis</div>' }),
    });
    s.przycisk.zdarzenie('click');
    await poczekaj();
    expect(s.ramka.innerHTML).toContain('Zły opis');
  });

  it('błąd sieci daje komunikat w ramce', async () => {
    const s = strona({
      rodzaj: 'karta',
      kartaId: '41',
      magazyn: magazynZ(),
      pobierz: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    s.przycisk.zdarzenie('click');
    await poczekaj();
    expect(s.ramka.textContent).toMatch(/Brak połączenia/);
    expect(s.ramka.getAttribute('aria-busy')).toBeNull();
  });

  it('stan dla czytnika: „Ładuję podgląd…” w trakcie zapytania, „Podgląd gotowy.” po odpowiedzi', async () => {
    let oddaj;
    const s = strona({
      rodzaj: 'karta',
      kartaId: '41',
      magazyn: magazynZ(),
      pobierz: () =>
        new Promise((r) => {
          oddaj = r;
        }),
    });
    s.przycisk.zdarzenie('click');
    expect(s.stan.textContent).toBe('Ładuję podgląd…');
    expect(s.ramka.getAttribute('aria-busy')).toBe('true');
    oddaj({ ok: true, status: 200, text: async () => '<div class="opa" data-podglad-opisu></div>' });
    await poczekaj();
    expect(s.stan.textContent).toBe('Podgląd gotowy.');
    expect(s.ramka.getAttribute('aria-busy')).toBeNull();
  });

  it('stan dla czytnika po błędzie: treść błędu zamiast „Ładuję podgląd…”', async () => {
    const sieci = strona({
      rodzaj: 'karta',
      kartaId: '41',
      magazyn: magazynZ(),
      pobierz: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    sieci.przycisk.zdarzenie('click');
    await poczekaj();
    expect(sieci.stan.textContent).toMatch(/Brak połączenia/);
    const odmowa = strona({
      rodzaj: 'karta',
      kartaId: '41',
      magazyn: magazynZ(),
      pobierz: async () => ({ ok: false, status: 403, text: async () => '' }),
    });
    odmowa.przycisk.zdarzenie('click');
    await poczekaj();
    expect(odmowa.stan.textContent).toBe('Nie masz dostępu do podglądu oferty.');
    const zlyOpis = strona({
      rodzaj: 'karta',
      kartaId: '41',
      magazyn: magazynZ(),
      pobierz: async () => ({ ok: false, status: 400, text: async () => '<div class="opa">Zły opis</div>' }),
    });
    zlyOpis.przycisk.zdarzenie('click');
    await poczekaj();
    expect(zlyOpis.stan.textContent).not.toBe('Ładuję podgląd…');
    expect(zlyOpis.stan.textContent).not.toBe('Podgląd gotowy.');
    expect(zlyOpis.stan.textContent).not.toBe('');
  });

  it('zamknięcie okna czyści stan', async () => {
    const s = strona({ rodzaj: 'karta', kartaId: '41', magazyn: magazynZ() });
    s.przycisk.zdarzenie('click');
    await poczekaj();
    s.okno.close();
    expect(s.stan.textContent).toBe('');
  });

  it('zmiana konta wysyła drugie zapytanie z tym kontem', async () => {
    const s = strona({ rodzaj: 'karta', kartaId: '41', magazyn: magazynZ() });
    s.przycisk.zdarzenie('click');
    await poczekaj();
    const wybor = new El(s.dok, { 'data-opa-konto': '' });
    wybor.value = 'konto-b';
    s.ramka.mapa['[data-opa-konto]'] = wybor;
    s.ramka.zdarzenie('change', wybor);
    await poczekaj();
    expect(s.zapytania).toHaveLength(2);
    expect(s.zapytania[1].cialo.konto).toBe('konto-b');
    expect(s.zapytania[1].cialo.kartaId).toBe(41);
  });

  it('przełącznik ustawia data-opa-widok i aria-pressed', async () => {
    const s = strona({ rodzaj: 'karta', kartaId: '41', magazyn: magazynZ() });
    s.telefon.zdarzenie('click');
    expect(s.ramka.getAttribute('data-opa-widok')).toBe('telefon');
    expect(s.telefon.getAttribute('aria-pressed')).toBe('true');
    expect(s.komputer.getAttribute('aria-pressed')).toBe('false');
    s.komputer.zdarzenie('click');
    expect(s.ramka.getAttribute('data-opa-widok')).toBe('komputer');
  });

  it('„Zamknij” zamyka okno i oddaje fokus przyciskowi', async () => {
    const s = strona({ rodzaj: 'karta', kartaId: '41', magazyn: magazynZ() });
    s.przycisk.zdarzenie('click');
    await poczekaj();
    s.zamknij.focus();
    s.zamknij.zdarzenie('click');
    expect(s.okno.open).toBe(false);
    expect(s.dok.activeElement).toBe(s.przycisk);
    expect(s.ramka.innerHTML).toBe('');
  });

  it('Esc (zamknięcie przez przeglądarkę) też oddaje fokus przyciskowi', async () => {
    const s = strona({ rodzaj: 'karta', kartaId: '41', magazyn: magazynZ() });
    s.przycisk.zdarzenie('click');
    await poczekaj();
    s.ramka.focus();
    s.okno.close();
    expect(s.dok.activeElement).toBe(s.przycisk);
  });

  it('szablon bez produktu pyta z kartaId null', async () => {
    const s = strona({ magazyn: magazynZ() });
    s.przycisk.zdarzenie('click');
    await poczekaj();
    expect(s.zapytania[0].cialo).toMatchObject({ rodzaj: 'szablon', kartaId: null });
  });

  it('wybór produktu w wyszukiwarce pyta o podgląd i zapamiętuje produkt', async () => {
    const magazyn = magazynZ();
    const s = strona({ magazyn });
    s.przycisk.zdarzenie('click');
    await poczekaj();
    // wybor-karty.js ustawia pole i ukryte id, a zdarzenie bąbelkuje do kontenera wyszukiwarki.
    s.pole.value = 'Lampa Półcień';
    s.poleId.value = '17';
    s.produkt.zdarzenie('click');
    await poczekaj();
    expect(s.zapytania).toHaveLength(2);
    expect(s.zapytania[1].cialo.kartaId).toBe(17);
    expect(JSON.parse(magazyn.dane[KLUCZ_PRODUKTU])).toEqual({ id: 17, nazwa: 'Lampa Półcień' });
    s.produkt.zdarzenie('click');
    await poczekaj();
    expect(s.zapytania).toHaveLength(2);
  });

  it('Enter w wyszukiwarce nie wysyła formularza szablonu', async () => {
    const s = strona({ magazyn: magazynZ() });
    s.przycisk.zdarzenie('click');
    await poczekaj();
    const e = s.produkt.zdarzenie('keydown', s.pole, { key: 'Enter' });
    expect(e.defaultPrevented).toBe(true);
  });

  it('zapamiętany produkt: otwarcie od razu pyta o ten produkt', async () => {
    const magazyn = magazynZ({ [KLUCZ_PRODUKTU]: JSON.stringify({ id: 23, nazwa: 'Abażur lniany' }) });
    const s = strona({ magazyn });
    s.przycisk.zdarzenie('click');
    await poczekaj();
    expect(s.zapytania).toHaveLength(1);
    expect(s.zapytania[0].cialo.kartaId).toBe(23);
    expect(s.pole.value).toBe('Abażur lniany');
    expect(s.poleId.value).toBe('23');
  });

  it('localStorage rzuca — okno i tak działa', async () => {
    const zepsuty = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
    };
    const s = strona({ magazyn: zepsuty });
    s.przycisk.zdarzenie('click');
    await poczekaj();
    expect(s.okno.open).toBe(true);
    expect(s.zapytania[0].cialo.kartaId).toBeNull();
    s.pole.value = 'Lampa Półcień';
    s.poleId.value = '17';
    s.produkt.zdarzenie('click');
    await poczekaj();
    expect(s.zapytania[1].cialo.kartaId).toBe(17);
  });

  it('zły wpis w localStorage jest pomijany', async () => {
    const s = strona({ magazyn: magazynZ({ [KLUCZ_PRODUKTU]: '{"id":"x"' }) });
    s.przycisk.zdarzenie('click');
    await poczekaj();
    expect(s.zapytania[0].cialo.kartaId).toBeNull();
  });
});

// ——— Stan edytora dla podglądu: prawdziwy opis-edytor.js na atrapie DOM ——————————————————————

const naDataset = (k) => 'data-' + k.replace(/[A-Z]/g, (z) => '-' + z.toLowerCase());

class Wezel {
  constructor(dok, tag) {
    this.dok = dok;
    this.tag = tag;
    this.atr = {};
    this.dzieci = [];
    this.sluchacze = {};
    this.innerHTML = '';
    this.textContent = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.rodzic = null;
    this.dataset = new Proxy(
      {},
      {
        get: (_c, k) => this.atr[naDataset(String(k))],
        set: (_c, k, w) => {
          this.atr[naDataset(String(k))] = String(w);
          return true;
        },
      },
    );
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
  addEventListener(t, f) {
    (this.sluchacze[t] ??= []).push(f);
  }
  append(...d) {
    for (const x of d)
      if (typeof x === 'object') {
        x.rodzic = this;
        this.dzieci.push(x);
      }
  }
  replaceChildren(...d) {
    this.dzieci = [];
    this.append(...d);
  }
  get lastElementChild() {
    return this.dzieci.at(-1) ?? null;
  }
  focus() {
    this.dok.activeElement = this;
  }
  pasuje(s) {
    const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(s);
    if (!m) return false;
    return m[1] in this.atr && (m[2] === undefined || this.atr[m[1]] === m[2]);
  }
  matches(s) {
    return this.pasuje(s);
  }
  querySelectorAll(s) {
    const wynik = [];
    const idz = (w) => {
      for (const d of w.dzieci) {
        if (d.pasuje(s)) wynik.push(d);
        idz(d);
      }
    };
    idz(this);
    return wynik;
  }
  querySelector(s) {
    return this.querySelectorAll(s)[0] ?? null;
  }
  closest(s) {
    for (let w = this; w; w = w.rodzic) if (s === 'form' ? w.tag === 'form' : w.pasuje(s)) return w;
    return null;
  }
}

async function edytorNaAtrapie(dane) {
  const dok = { activeElement: null, execCommand() {}, queryCommandState: () => false, queryCommandValue: () => '' };
  dok.createElement = (tag) => new Wezel(dok, tag);
  const form = dok.createElement('form');
  const root = dok.createElement('div');
  root.setAttribute('data-opis-edytor', '');
  const json = dok.createElement('script');
  json.setAttribute('data-opis-dane', '');
  json.textContent = JSON.stringify(dane);
  const wizualny = dok.createElement('div');
  wizualny.setAttribute('data-opis-wizualny', '');
  const lista = dok.createElement('div');
  lista.setAttribute('data-opis-lista', '');
  wizualny.append(lista);
  root.append(json, wizualny);
  form.append(root);
  dok.querySelectorAll = (s) => form.querySelectorAll(s);
  const poprzedni = globalThis.document;
  globalThis.document = dok;
  try {
    // Świeża kopia modułu: przy imporcie uruchamia edytor na każdym [data-opis-edytor] dokumentu.
    vi.resetModules();
    await import('../../src/public/opis-edytor.js');
  } finally {
    if (poprzedni === undefined) delete globalThis.document;
    else globalThis.document = poprzedni;
  }
  return { root, lista };
}

describe('opis-edytor.js: stan edytora dla podglądu (sekcjeOpisu)', () => {
  it('zwraca tekst wpisany w pole, zanim cokolwiek go zebrało ani zapisało', async () => {
    const { root, lista } = await edytorNaAtrapie({
      sekcje: [{ elementy: [{ typ: 'tekst', html: '<p>Zapisany abażur</p>' }] }],
      zdjecia: [],
      szablony: [],
      trybSzablonu: true,
    });
    expect(typeof root.sekcjeOpisu).toBe('function');
    const [pole] = lista.querySelectorAll('[data-oe-pole]');
    expect(pole.innerHTML).toBe('<p>Zapisany abażur</p>');
    pole.innerHTML = '<p>Niezapisany klosz lniany</p>'; // pisanie w contenteditable zmienia tylko DOM
    expect(root.sekcjeOpisu()).toEqual([{ elementy: [{ typ: 'tekst', html: '<p>Niezapisany klosz lniany</p>' }] }]);
  });
});

// ——— Okno na ekranie wystawiania ofert — wiele przycisków, opis z karty, konto z okna ——————————————————

function stronaOfert({ pobierz } = {}) {
  const dok = { activeElement: null };
  dok.createElement = () => new El(dok);
  const root = new El(dok);
  const przyciski = [41, 42].map((id) => new El(dok, { 'data-opa-otworz': '', 'data-opa-karta': String(id) }));
  const okno = new El(dok, {
    'data-opa-okno': '',
    'data-opa-rodzaj': 'oferta',
    'data-opa-konto-oferty': 'konto-b',
    'data-opa-adres': '/magazyn/oferty/podglad-opisu',
  });
  const ramka = new El(dok, { 'data-opa-ramka': '', 'data-opa-widok': 'komputer' });
  const zamknij = new El(dok, { 'data-opa-zamknij': '' });
  okno.mapa = { '[data-opa-ramka]': ramka, '[data-opa-zamknij]': zamknij, '[data-opa-przelacz]': [] };
  root.mapa = { '[data-opa-otworz]': przyciski, '[data-opa-okno]': okno };
  const zapytania = [];
  podlaczPodglad(root, {
    pobierz:
      pobierz ??
      (async (adres, opcje) => {
        zapytania.push({ adres, cialo: JSON.parse(opcje.body) });
        return { ok: true, status: 200, text: async () => '<div class="opa" data-podglad-opisu></div>' };
      }),
    magazyn: () => undefined,
  });
  return { dok, przyciski, okno, ramka, zamknij, zapytania };
}

describe('okno podglądu na ekranie wystawiania (skrypt, rodzaj „oferta”)', () => {
  it('każdy przycisk pyta o swoją kartę, na koncie z okna, bez sekcji edytora', async () => {
    const s = stronaOfert();
    s.przyciski[1].zdarzenie('click');
    await poczekaj();
    expect(s.okno.open).toBe(true);
    expect(s.zapytania).toEqual([
      { adres: '/magazyn/oferty/podglad-opisu', cialo: { rodzaj: 'oferta', kartaId: 42, konto: 'konto-b' } },
    ]);
    expect(s.ramka.innerHTML).toContain('data-podglad-opisu');
    s.okno.close();
    s.przyciski[0].zdarzenie('click');
    await poczekaj();
    expect(s.zapytania[1].cialo).toEqual({ rodzaj: 'oferta', kartaId: 41, konto: 'konto-b' });
  });

  it('zamknięcie oddaje fokus temu przyciskowi, który otworzył okno', async () => {
    const s = stronaOfert();
    s.przyciski[1].zdarzenie('click');
    await poczekaj();
    s.zamknij.zdarzenie('click');
    expect(s.okno.open).toBe(false);
    expect(s.dok.activeElement).toBe(s.przyciski[1]);
  });
});
