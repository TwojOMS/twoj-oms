// Wyszukiwarka kategorii Allegro [data-kat-allegro] na dwóch ekranach: karta produktu (panel Allegro w trybie
// edycji) i przypisanie kategorii (/magazyn/kategorie/:nazwa/allegro). Widok sprawdzamy na HTML-u z serwera,
// logikę komponentu — na czystych funkcjach z magazyn-karta.js, a podpięcie zdarzeń — na małej atrapie DOM niżej
// (repo nie ma biblioteki DOM).
// Klienci Allegro to atrapy; dane zmyślone („Pracownia Półcień”).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { definicjeKanalowHistoryczne } from '../../pomoc/przykladowe-definicje-kanalow.js';
import { szyfrTestowy } from '../../pomoc/sejf-testowy.ts';
import { utworzKarte } from '../../../src/oms/db/magazyn.js';
import { zalozKonto, ustawUprawnienia } from '../../../src/core/bezpieczenstwo/konta.js';
import { podpisz, NAZWA_CIASTECZKA_OMS } from '../../../src/core/bezpieczenstwo/sesja.js';
import { wczytajSekret } from '../../../src/core/bezpieczenstwo/sekret-sesji.js';
import {
  adresSzukaniaKategorii,
  decyzjaEnter,
  decyzjaZapisu,
  frazaPodpowiedzi,
  podlaczKategorie,
  utworzSzukanieKategorii,
  wartoscPoWpisaniu,
  wyborKategorii,
  wyborRadia,
} from '../../../src/public/magazyn-karta.js';

const auth = {
  authorization: `Basic ${Buffer.from('operator:atrapa').toString('base64')}`,
  origin: 'http://localhost',
};
const jwt = (scope) => ['e30', Buffer.from(JSON.stringify({ scope })).toString('base64url'), 'podpis'].join('.');
const KATEGORIE = {
  256: { id: '256', name: 'Oświetlenie', leaf: false, options: {} },
  257: {
    id: '257',
    name: 'Lampy stołowe',
    parent: { id: '256' },
    leaf: true,
    options: { productCreationEnabled: true },
  },
};
const atrapaKlienta = () => ({
  pobierzKategorie: vi.fn(async (id) => {
    if (!KATEGORIE[id]) throw Object.assign(new Error('nie ma'), { status: 404 });
    return structuredClone(KATEGORIE[id]);
  }),
  pobierzParametryKategorii: vi.fn(async () => ({ parameters: [] })),
  dopasujKategorie: vi.fn(async () => []),
});

let db, app, karta;
const ADRES = `/magazyn/kategorie/${encodeURIComponent('Lampy stołowe')}/allegro`;
const get = (url, headers = auth) => app.inject({ method: 'GET', url, headers });
const post = (url, payload, headers = auth) => app.inject({ method: 'POST', url, payload, headers });
const sekcjaAllegro = (body) => body.match(/<section[^>]*id="allegro-karty"[\s\S]*?<\/section>/)?.[0] ?? '';
const komponent = (html) => html.match(/<div[^>]*data-kat-allegro[\s\S]*?data-kat-lista[^>]*>/)?.[0] ?? '';

beforeEach(async () => {
  db = openOmsDb(':memory:');
  const klienci = { 'allegro-polcien': atrapaKlienta(), 'allegro-polcien-sb': atrapaKlienta() };
  const konta = [
    { klucz: 'allegro-polcien', nazwa: 'Półcień', autoryzacja: 'polaczone', srodowisko: 'produkcja' },
    { klucz: 'allegro-polcien-sb', nazwa: 'Półcień test', autoryzacja: 'polaczone', srodowisko: 'sandbox' },
  ];
  app = buildOmsServer({
    db,
    config: { auth: { user: 'operator', pass: 'atrapa' }, definicje: definicjeKanalowHistoryczne },
    magazyn: { stan: () => ({ trwa: false, kanaly: [] }) },
    nadpisania: {
      'kanaly.klienciKanalow': klienci,
      'kanaly.repozytoriumKanalow': {
        listaTypu: (typ) => (typ === 'allegro' ? konta : []),
        zapisyZablokowane: () => false,
        konfliktKlucza: () => false,
      },
    },
  });
  await app.ready();
  for (const k of ['allegro-polcien', 'allegro-polcien-sb'])
    db.prepare(
      `INSERT OR REPLACE INTO tokeny_kanalu (kanal, access_token, refresh_token, wygasa_at, refresh_wygasa_at, zaktualizowane_at)
      VALUES (?, ?, ?, '2026-11-14T11:00:00Z', '2027-01-01T00:00:00Z', '2026-11-14T10:00:00Z')`,
    ).run(
      k,
      szyfrTestowy(db, 'tokeny_kanalu', 'access_token', k, jwt(['allegro:api:sale:offers:read'])),
      szyfrTestowy(db, 'tokeny_kanalu', 'refresh_token', k, 'REFRESH-ATRAPA'),
    );
  db.prepare('INSERT OR IGNORE INTO kategorie_kart (nazwa, utworzona_at) VALUES (?, ?)').run(
    'Lampy stołowe',
    '2026-11-01T10:00:00Z',
  );
  karta = utworzKarte(db, { nazwa: 'Lampa & klosz', sku: 'LMP-07', kategoria_glowna: 'Lampy stołowe' });
});
afterEach(async () => {
  await app?.close();
  db?.close();
});

describe('karta produktu — panel Allegro', () => {
  it('odczyt: tytuł z licznikiem znaków (& liczy się jak 5), kategoria „nieustawiona” z przyciskiem wyboru', async () => {
    const r = await get(`/magazyn/${karta}`);
    expect(r.statusCode).toBe(200);
    const s = sekcjaAllegro(r.body);
    const odczyt = s.match(/<div data-kp-odczyt-cialo="allegro">[\s\S]*?<div[^>]*data-kp-edycja-cialo="allegro"/)?.[0];
    expect(odczyt).toBeTruthy();
    expect(odczyt).toContain('Lampa &amp; klosz');
    expect(odczyt).toContain('(17/75)');
    expect(odczyt).toContain('nieustawiona');
    expect(odczyt).toMatch(
      /<button[^>]*data-kp-przelacz="allegro"[^>]*data-kat-fokus[^>]*>Wybierz kategorię<\/button>/,
    );
    expect(odczyt).not.toMatch(/<input(?![^>]*type="hidden")/);
  });

  it('edycja: komponent [data-kat-allegro] z ukrytą wartością `kategoria` (wyjątek karty) w schowanym formularzu', async () => {
    db.prepare('INSERT INTO karty_allegro (karta_id, kategoria_id, zmieniono_at) VALUES (?, ?, ?)').run(
      karta,
      '311732',
      '2026-11-14T08:00:00Z',
    );
    const s = sekcjaAllegro((await get(`/magazyn/${karta}`)).body);
    expect(s).toMatch(/<button[^>]*data-kp-przelacz="allegro"[^>]*aria-expanded="false"[^>]*>Edytuj<\/button>/);
    const edycja = s.slice(s.indexOf('data-kp-edycja-cialo="allegro"') - 30);
    expect(edycja).toMatch(/^[\s\S]*?data-kp-edycja-cialo="allegro" hidden>/);
    const k = komponent(edycja);
    expect(k).toContain('data-nazwa-karty="Lampa &amp; klosz"');
    expect(k).toContain('<input type="hidden" name="kategoria" value="311732" data-kat-wartosc>');
    expect(k).toMatch(/role="combobox"[^>]*aria-expanded="false"[^>]*aria-controls="allegro-kat-lista"/);
    expect(k).toContain('id="allegro-kat-lista"');
    expect(k).toContain('role="listbox"');
    expect(edycja).toContain('Wyczyść (użyj z mapy/importu)');
    expect(edycja).toContain('data-kat-podpowiedz');
    // komunikat o tekście bez wyboru: w HTML-u schowany, pole nie jest oznaczone jako błędne (pokazuje go dopiero JS)
    expect(edycja).toMatch(/<p[^>]*id="allegro-kat-blad"[^>]*data-kat-blad[^>]*hidden>/);
    expect(edycja).not.toContain('aria-invalid');
    expect(edycja).toMatch(/id="allegro-kat-szukaj"[^>]*aria-describedby="allegro-kat-pomoc"/);
  });

  it('konto bez prawa edycji ofert: odczyt bez „Edytuj”, „Wybierz kategorię” i bez wyszukiwarki', async () => {
    zalozKonto(db, { login: 'admin', imie: 'Admin', haslo: 'test', rola: 'admin', admin: true });
    const id = zalozKonto(db, { login: 'magazynier', imie: 'Magazynier', haslo: 'test', rola: 'operator' });
    ustawUprawnienia(db, id, ['magazyn']);
    const headers = { cookie: `${NAZWA_CIASTECZKA_OMS}=${podpisz('magazynier', wczytajSekret(db), Date.now(), 0)}` };
    const r = await get(`/magazyn/${karta}`, headers);
    expect(r.statusCode).toBe(200);
    const s = sekcjaAllegro(r.body);
    expect(s).toContain('(17/75)');
    expect(s).not.toContain('data-kp-przelacz');
    expect(s).not.toContain('Wybierz kategorię');
    expect(s).not.toContain('data-kat-allegro');
    expect(s).toContain('Dane Allegro tej karty zmienia administrator.');
  });

  it('zapis z ukrytego pola `kategoria`: numer przechodzi, tekst nadal odrzucany', async () => {
    const ok = await post(`/magazyn/${karta}/allegro`, { kategoria: '257' });
    expect(ok.statusCode).toBe(303);
    expect(db.prepare('SELECT kategoria_id FROM karty_allegro WHERE karta_id = ?').get(karta)).toEqual({
      kategoria_id: '257',
    });
    expect((await post(`/magazyn/${karta}/allegro`, { kategoria: 'lampa stołowa' })).statusCode).toBe(400);
  });
});

describe('ekran przypisania kategorii', () => {
  it('ma komponent z `kategoria_reczna`, nazwą kategorii, środowiskiem, skryptem i arkuszem karty; radio zostają', async () => {
    const r = await get(`${ADRES}?srodowisko=sandbox&podpowiedzi=1`);
    expect(r.statusCode).toBe(200);
    const k = komponent(r.body);
    expect(k).toContain('data-nazwa-karty="Lampy stołowe"');
    expect(k).toContain('data-srodowisko="sandbox"');
    expect(k).toContain('<input type="hidden" name="kategoria_reczna" value="" data-kat-wartosc>');
    expect(k).toMatch(/role="combobox"[^>]*aria-controls="kategoria-reczna-lista"/);
    expect(r.body).toMatch(/<script type="module" src="[^"]*magazyn-karta\.js[^"]*"><\/script>/);
    expect(r.body).toMatch(/<link rel="stylesheet" href="[^"]*magazyn-karta\.css/);
    expect(r.body).toContain('>Zatwierdź kategorię</button>');
    expect(r.body).toMatch(/<p[^>]*id="kategoria-reczna-blad"[^>]*data-kat-blad[^>]*hidden>/);
    expect(r.body).not.toContain('aria-invalid');
    expect((await get(`${ADRES}?srodowisko=produkcja`)).body).toContain('data-srodowisko="produkcja"');
  });

  it('POST z samym numerem w `kategoria_reczna` zapisuje mapę jak dawniej (wygrywa z radiem)', async () => {
    const r = await post(ADRES, { srodowisko: 'produkcja', kategoria_reczna: '257', kategoria_id: '' });
    expect(r.statusCode).toBe(303);
    expect(db.prepare('SELECT srodowisko, kategoria_allegro_id FROM allegro_mapa_kategorii').all()).toEqual([
      { srodowisko: 'produkcja', kategoria_allegro_id: '257' },
    ]);
  });
});

describe('logika wyszukiwarki (czyste funkcje)', () => {
  it('tekst inny niż sam numer czyści wartość; sam numer (do 12 cyfr) zostaje wartością', () => {
    expect(wartoscPoWpisaniu('311732')).toBe('311732');
    expect(wartoscPoWpisaniu('  257 ')).toBe('257');
    expect(wartoscPoWpisaniu('abażur')).toBe('');
    expect(wartoscPoWpisaniu('Abażury (311732)')).toBe('');
    expect(wartoscPoWpisaniu('1234567890123')).toBe('');
    expect(wartoscPoWpisaniu('')).toBe('');
  });

  it('adres zapytania koduje tekst i dokleja środowisko tylko, gdy jest', () => {
    expect(adresSzukaniaKategorii('lampa & klosz')).toBe('/magazyn/allegro/kategorie-szukaj?q=lampa%20%26%20klosz');
    expect(adresSzukaniaKategorii('257', 'sandbox')).toBe('/magazyn/allegro/kategorie-szukaj?q=257&srodowisko=sandbox');
  });

  it('starsza odpowiedź, która przyszła później, nie nadpisuje nowszych wyników', async () => {
    const czekajace = new Map();
    const pobierz = vi.fn(
      (adres) =>
        new Promise((resolve) => {
          czekajace.set(adres, (wyniki) => resolve({ ok: true, json: async () => ({ wyniki }) }));
        }),
    );
    const pokaz = vi.fn();
    const szukaj = utworzSzukanieKategorii({ pobierz, pokaz, srodowisko: 'produkcja' });
    const stare = szukaj('la');
    const nowe = szukaj('lampa');
    czekajace.get('/magazyn/allegro/kategorie-szukaj?q=lampa&srodowisko=produkcja')([{ id: '257' }]);
    await nowe;
    czekajace.get('/magazyn/allegro/kategorie-szukaj?q=la&srodowisko=produkcja')([{ id: '1' }, { id: '2' }]);
    await stare;
    expect(pokaz).toHaveBeenCalledTimes(1);
    expect(pokaz).toHaveBeenCalledWith([{ id: '257' }], 'lampa');
  });

  it('błąd sieci albo odpowiedź nie-OK nie wywraca wyszukiwarki i niczego nie pokazuje', async () => {
    const pokaz = vi.fn();
    await utworzSzukanieKategorii({ pobierz: async () => ({ ok: false }), pokaz })('lampa');
    await utworzSzukanieKategorii({
      pobierz: async () => {
        throw new Error('sieć');
      },
      pokaz,
    })('lampa');
    expect(pokaz).not.toHaveBeenCalled();
  });

  it('wybór z wyszukiwarki odznacza radio; zaznaczenie radia czyści wyszukiwarkę', () => {
    const radia = [{ checked: true }, { checked: false }];
    expect(wyborKategorii({ id: '311732', nazwa: 'Abażury i klosze' }, radia)).toEqual({
      wartosc: '311732',
      tekst: 'Abażury i klosze (311732)',
    });
    expect(radia.map((r) => r.checked)).toEqual([false, false]);
    expect(wyborRadia()).toEqual({ wartosc: '', tekst: '' });
  });

  it('Enter wysyła formularz tylko przy pustym polu, samym numerze albo tekście wybranej kategorii', () => {
    const wybrana = 'Abażury i klosze (311732)';
    const enter = (tekst, listaOtwarta = false, podswietlona = false) =>
      decyzjaEnter({ tekst, listaOtwarta, podswietlona, etykietaWyboru: wybrana });
    // szukany tekst przy zamkniętej liście nie wysyła (ukryta wartość jest wtedy pusta — wysłanie skasowałoby wyjątek)
    expect(enter('abażur')).toBe('szukaj');
    expect(enter('  lampa stołowa ')).toBe('szukaj');
    // otwarta lista: podświetlona pozycja się wybiera, bez podświetlenia nic się nie wysyła
    expect(enter('abażur', true, true)).toBe('wybierz');
    expect(enter('abażur', true, false)).toBe('nic');
    expect(enter('257', true, false)).toBe('nic');
    // wysyła: puste pole, sam numer, tekst z wyboru
    expect(enter('')).toBe('wyslij');
    expect(enter('  ')).toBe('wyslij');
    expect(enter('257')).toBe('wyslij');
    expect(enter(wybrana)).toBe('wyslij');
    expect(enter('1234567890123')).toBe('szukaj');
    expect(decyzjaEnter({ tekst: 'Abażury', listaOtwarta: false, podswietlona: false, etykietaWyboru: '' })).toBe(
      'szukaj',
    );
  });

  it('zapis formularza wstrzymany tylko przy tekście bez wyboru (pusto, sam numer, wybór, radio — wysyła)', () => {
    const wybrana = 'Abażury i klosze (311732)';
    const zapis = (tekst, etykietaWyboru = '', radioZaznaczone = false) =>
      decyzjaZapisu({ tekst, etykietaWyboru, radioZaznaczone });
    // tekst bez wyboru: ukryta wartość jest pusta — wysłanie skasowałoby kategorię
    expect(zapis('abażur')).toBe('wstrzymaj');
    expect(zapis('  lampa stołowa ', wybrana)).toBe('wstrzymaj');
    expect(zapis('Abażury i klosze (31173)', wybrana)).toBe('wstrzymaj');
    expect(zapis('1234567890123')).toBe('wstrzymaj');
    // świadome „Wyczyść” albo puste pole
    expect(zapis('')).toBe('wyslij');
    expect(zapis('   ')).toBe('wyslij');
    // sam numer
    expect(zapis('257')).toBe('wyslij');
    expect(zapis(' 311732 ', wybrana)).toBe('wyslij');
    // wybór z listy (albo wyjątek z serwera)
    expect(zapis(wybrana, wybrana)).toBe('wyslij');
    expect(zapis(` ${wybrana} `, wybrana)).toBe('wyslij');
    // ekran przypisania: zaznaczona podpowiedź radio decyduje sama
    expect(zapis('abażur', '', true)).toBe('wyslij');
  });

  it('sam numer w wyszukiwarce odznacza radio; tekst bez numeru i puste pole radia nie ruszają', () => {
    const radia = [{ checked: true }, { checked: false }];
    expect(wartoscPoWpisaniu('abażur', radia)).toBe('');
    expect(radia.map((r) => r.checked)).toEqual([true, false]);
    expect(wartoscPoWpisaniu('', radia)).toBe('');
    expect(radia.map((r) => r.checked)).toEqual([true, false]);
    expect(wartoscPoWpisaniu(' 257 ', radia)).toBe('257');
    expect(radia.map((r) => r.checked)).toEqual([false, false]);
  });

  it('podpowiedź szuka po pierwszym słowie nazwy', () => {
    expect(frazaPodpowiedzi('Lampa & klosz')).toBe('Lampa');
    expect(frazaPodpowiedzi('  Abażur – len ')).toBe('Abażur');
    expect(frazaPodpowiedzi('')).toBe('');
  });
});

// Atrapa DOM tylko na tyle, ile używa podlaczKategorie: elementy z atrybutami, słuchaczami i wartością. Sprawdza
// podpięcie zdarzeń (input, keydown, change, submit), którego czyste funkcje same nie pokrywają.
class AtrapaElementu {
  constructor(dok, atrybuty = {}) {
    this.ownerDocument = dok;
    this.atrybuty = { ...atrybuty };
    this.sluchacze = {};
    this.dataset = {};
    this.hidden = false;
    this.value = '';
    this.checked = false;
    this.mapa = {};
  }
  addEventListener(typ, f) {
    (this.sluchacze[typ] ??= []).push(f);
  }
  zdarzenie(typ, pola = {}, cel = this) {
    const e = {
      type: typ,
      target: cel,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...pola,
    };
    for (const f of this.sluchacze[typ] ?? []) f(e);
    return e;
  }
  setAttribute(n, w) {
    this.atrybuty[n] = String(w);
  }
  getAttribute(n) {
    return this.atrybuty[n] ?? null;
  }
  removeAttribute(n) {
    delete this.atrybuty[n];
  }
  hasAttribute(n) {
    return n in this.atrybuty;
  }
  querySelector(sel) {
    return this.mapa[sel] ?? null;
  }
  querySelectorAll(sel) {
    return this.mapa[sel] ?? [];
  }
  matches(sel) {
    return sel === 'input[type="radio"][name="kategoria_id"]' && this.atrybuty.type === 'radio';
  }
  closest(sel) {
    return sel === 'form' ? this.formularz : null;
  }
  contains(el) {
    return el === this || Object.values(this.mapa).includes(el);
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  replaceChildren() {}
  append() {}
  scrollIntoView() {}
}

function zbudujKomponent({ tekst = '', wartosc = '', radioZaznaczone = false, wyniki = null } = {}) {
  const dok = { activeElement: null, addEventListener() {}, createElement: () => new AtrapaElementu(dok) };
  const el = (atr) => new AtrapaElementu(dok, atr);
  const korzen = el();
  const formularz = el();
  const pole = el({ 'aria-describedby': 'kat-pomoc' });
  pole.value = tekst;
  const ukryte = el({ type: 'hidden' });
  ukryte.value = wartosc;
  const lista = el();
  lista.hidden = true;
  const blad = el();
  blad.id = 'kat-blad';
  blad.hidden = true;
  const radio = el({ type: 'radio' });
  radio.checked = radioZaznaczone;
  korzen.formularz = formularz;
  korzen.mapa = {
    '[data-kat-szukaj]': pole,
    '[data-kat-wartosc]': ukryte,
    '[data-kat-lista]': lista,
    '[data-kat-blad]': blad,
  };
  formularz.mapa = { 'input[type="radio"][name="kategoria_id"]': [radio] };
  // bez `wyniki` fetch nie odpowiada — szukanie nic nie pokazuje
  const pobierz = wyniki
    ? async () => ({ ok: true, json: async () => ({ wyniki: structuredClone(wyniki) }) })
    : () => new Promise(() => {});
  podlaczKategorie(korzen, { pobierz });
  const wpisz = (t) => {
    pole.value = t;
    return pole.zdarzenie('input');
  };
  const enter = () => pole.zdarzenie('keydown', { key: 'Enter' });
  const wyslij = () => formularz.zdarzenie('submit');
  return { dok, pole, ukryte, lista, blad, radio, formularz, wpisz, enter, wyslij };
}

describe('podpięcie zdarzeń wyszukiwarki (atrapa DOM)', () => {
  it('Zapisz z tekstem bez wyboru: zapis wstrzymany, komunikat przy polu, aria-invalid, fokus na polu', () => {
    const k = zbudujKomponent({ tekst: 'Abażury i klosze (311732)', wartosc: '311732' });
    k.wpisz('abażur');
    expect(k.ukryte.value).toBe('');
    const e = k.wyslij();
    expect(e.defaultPrevented).toBe(true);
    expect(k.blad.hidden).toBe(false);
    expect(k.pole.getAttribute('aria-invalid')).toBe('true');
    expect(k.pole.getAttribute('aria-describedby')).toBe('kat-pomoc kat-blad');
    expect(k.dok.activeElement).toBe(k.pole);
    // poprawka tekstu chowa komunikat; sam numer wysyła
    k.wpisz('257');
    expect(k.blad.hidden).toBe(true);
    expect(k.pole.getAttribute('aria-invalid')).toBe('false');
    expect(k.pole.getAttribute('aria-describedby')).toBe('kat-pomoc');
    expect(k.wyslij().defaultPrevented).toBe(false);
  });

  it('Zapisz wysyła: puste pole, sam numer, wyjątek z serwera, zaznaczone radio', () => {
    const puste = zbudujKomponent({ tekst: 'Abażury i klosze (311732)', wartosc: '311732' });
    puste.wpisz('');
    expect(puste.wyslij().defaultPrevented).toBe(false);
    expect(puste.blad.hidden).toBe(true);
    expect(zbudujKomponent({ tekst: '311732', wartosc: '311732' }).wyslij().defaultPrevented).toBe(false);
    expect(zbudujKomponent({ tekst: 'Abażury i klosze (311732)', wartosc: '311732' }).wyslij().defaultPrevented).toBe(
      false,
    );
    const zRadiem = zbudujKomponent({ radioZaznaczone: true });
    zRadiem.wpisz('abażur');
    expect(zRadiem.wyslij().defaultPrevented).toBe(false);
    const bezRadia = zbudujKomponent();
    bezRadia.wpisz('abażur');
    expect(bezRadia.wyslij().defaultPrevented).toBe(true);
  });

  it('sam numer wpisany w wyszukiwarkę odznacza radio i trafia do ukrytego pola', () => {
    const k = zbudujKomponent({ radioZaznaczone: true });
    k.wpisz('abażur');
    expect(k.radio.checked).toBe(true);
    k.wpisz('257');
    expect(k.ukryte.value).toBe('257');
    expect(k.radio.checked).toBe(false);
  });

  it('zaznaczenie radia czyści wyszukiwarkę i komunikat', () => {
    const k = zbudujKomponent();
    k.wpisz('abażur');
    k.wyslij();
    k.radio.checked = true;
    k.formularz.zdarzenie('change', {}, k.radio);
    expect(k.pole.value).toBe('');
    expect(k.ukryte.value).toBe('');
    expect(k.blad.hidden).toBe(true);
    expect(k.wyslij().defaultPrevented).toBe(false);
  });

  it('wybór z listy (strzałka + Enter) zapamiętuje etykietę: Zapisz i Enter po wyborze wysyłają', async () => {
    const k = zbudujKomponent({ radioZaznaczone: true, wyniki: [{ id: '311732', nazwa: 'Abażury i klosze' }] });
    k.wpisz('abażur');
    // strzałka przy zamkniętej liście szuka od razu; czekamy na odpowiedź atrapy fetch
    k.pole.zdarzenie('keydown', { key: 'ArrowDown' });
    await vi.waitFor(() => expect(k.lista.hidden).toBe(false));
    k.pole.zdarzenie('keydown', { key: 'ArrowDown' });
    expect(k.enter().defaultPrevented).toBe(true);
    expect(k.pole.value).toBe('Abażury i klosze (311732)');
    expect(k.ukryte.value).toBe('311732');
    expect(k.radio.checked).toBe(false);
    expect(k.lista.hidden).toBe(true);
    const e = k.wyslij();
    expect(e.defaultPrevented).toBe(false);
    expect(k.blad.hidden).toBe(true);
    expect(k.enter().defaultPrevented).toBe(false);
  });

  it('Enter przy szukanym tekście nie wysyła; przy wyjątku z serwera, numerze i pustym polu wysyła', () => {
    const k = zbudujKomponent();
    k.wpisz('abażur');
    expect(k.enter().defaultPrevented).toBe(true);
    expect(zbudujKomponent({ tekst: 'Abażury i klosze (311732)', wartosc: '311732' }).enter().defaultPrevented).toBe(
      false,
    );
    const numer = zbudujKomponent();
    numer.wpisz('257');
    expect(numer.enter().defaultPrevented).toBe(false);
    expect(zbudujKomponent().enter().defaultPrevented).toBe(false);
  });
});
