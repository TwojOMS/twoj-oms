import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zapiszZamowienie, pobierzZamowienie } from '../../../src/oms/db/zamowienia.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { createSyncSklep } from '../../../src/moduly/zamowienia/services/sync-sklep.js';
import { zlecOdeslania, zakonczOdeslanie } from '../../../src/oms/db/odeslania-statusow.js';
import { fmtKiedy } from '../../../src/domena/format-daty.js';
import { zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { nowyPanel, jako, get as getJako } from '../../pomoc/panel-konta-testowe.js';

// Trasy karty zlecają odesłanie statusu kolejce w tle — odpowiedź nie czeka na kanał.

const config = { auth: { user: 'adam', pass: 'x' } };
const naglowek = { authorization: 'Basic ' + Buffer.from('adam:x').toString('base64'), origin: 'http://localhost' };
const poller = { stan: () => ({ ostatni_przebieg_at: null, ostatni_blad: null }) };

const zmapowane = (id) => ({
  zrodlo_id: id,
  numer: `PP-${id}`,
  klient: { first_name: 'Ewa', last_name: 'Półcień', email: 'ewa@example.invalid' },
  dostawa: {
    first_name: 'Ewa',
    last_name: 'Półcień',
    address_1: 'Cienista 3',
    postcode: '00-002',
    city: 'Testowo',
    country: 'PL',
  },
  metoda_wysylki: 'dpd',
  kwota_pobrania: null,
  chce_fakture: 0,
  nip: null,
  kwota_brutto: '10.00',
  koszt_dostawy_brutto: '0.00',
  status_woo: 'processing',
  oplacone_at: null,
  anulowane: 0,
  utworzone_at: '2026-10-01T09:00:00',
  pozycje: [{ nazwa: 'Szablon', sku: 'T-1', ilosc: 1, cena_brutto: '10.00', brutto_linii: '10.00', vat: null }],
});

const zdazy = (obietnica, ms = 2000) => {
  let t;
  return Promise.race([obietnica, new Promise((ok) => (t = setTimeout(() => ok('zegar'), ms)))]).finally(() =>
    clearTimeout(t),
  );
};

describe('trasy karty zlecają odesłanie statusu', () => {
  let db, app, woo, zwolnij;
  beforeEach(async () => {
    db = openOmsDb(':memory:');
    const blokada = new Promise((ok) => {
      zwolnij = ok;
    });
    woo = {
      ustawStatus: vi.fn(async (id, status) => {
        await blokada;
        return { id, status };
      }),
    };
    app = buildOmsServer({ db, config, poller, syncSklep: createSyncSklep({ db, klienci: { sklep_a: woo } }) });
    await app.ready();
  });
  afterEach(async () => {
    zwolnij();
    await app.close();
  });
  const wiersze = () => db.prepare('SELECT zamowienie_id, stan, kto, partia FROM odeslania_statusow').all();
  const przebieg = async () => (await app.usluga('zamowienia', 'wysylkaStatusow')).przebieg();
  const post = (url, payload = {}) => app.inject({ method: 'POST', url, headers: naglowek, payload });

  it('POST /zamowienia/:id/status → 302 na kartę bez czekania na klienta, wiersz „czeka”', async () => {
    const id = zapiszZamowienie(db, 'sklep_a', zmapowane(8100), {});

    const r = await zdazy(post(`/zamowienia/${id}/status`, { status: 'wyslane' }));

    expect(r).not.toBe('zegar');
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toBe(`/zamowienia/${id}`);
    expect(pobierzZamowienie(db, id).wyslane_at).toBeTruthy();
    expect(wiersze()).toEqual([{ zamowienie_id: id, stan: 'czeka', kto: 'adam', partia: null }]);

    zwolnij();
    await przebieg();
    expect(wiersze()[0].stan).toBe('wyslane');
    expect(woo.ustawStatus).toHaveBeenCalledWith(8100, 'completed');
  });

  it('POST /zamowienia/:id/sync-sklep → wiersz „czeka”, odpowiedź bez czekania na kanał', async () => {
    const id = zapiszZamowienie(db, 'sklep_a', zmapowane(8101), {});
    expect(await zdazy(post(`/zamowienia/${id}/status`, { status: 'wyslane' }))).not.toBe('zegar');
    expect(woo.ustawStatus).toHaveBeenCalledTimes(1);

    const r = await zdazy(post(`/zamowienia/${id}/sync-sklep`));

    expect(r).not.toBe('zegar');
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toBe(`/zamowienia/${id}`);
    // Jedno zamówienie = jeden wiersz „czeka”; drugie zlecenie go podbija, a kanał dalej ma jedno wywołanie w locie.
    expect(db.prepare('SELECT stan, zlecen FROM odeslania_statusow').all()).toEqual([{ stan: 'czeka', zlecen: 2 }]);
    expect(woo.ustawStatus).toHaveBeenCalledTimes(1);

    zwolnij();
    await przebieg();
    expect(woo.ustawStatus).toHaveBeenCalledTimes(2);
    expect(wiersze()[0].stan).toBe('wyslane');
  });
});

describe('instalacja bez kanałów', () => {
  it('POST /zamowienia/:id/status zapisuje status i nie dokłada wiersza do kolejki', async () => {
    const db = openOmsDb(':memory:');
    const odeslij = vi.fn();
    const sync = createSyncSklep({ db, klienci: {}, czynny: () => false });
    const app = buildOmsServer({ db, config, poller, syncSklep: { ...sync, odeslijStatus: odeslij } });
    await app.ready();
    const id = zapiszZamowienie(db, 'sklep_a', zmapowane(8200), {});

    const r = await app.inject({
      method: 'POST',
      url: `/zamowienia/${id}/status`,
      headers: naglowek,
      payload: { status: 'wyslane' },
    });

    expect(r.statusCode).toBe(302);
    expect(pobierzZamowienie(db, id).wyslane_at).toBeTruthy();
    expect(db.prepare('SELECT COUNT(*) AS n FROM odeslania_statusow').get().n).toBe(0);
    expect(odeslij).not.toHaveBeenCalled();
    const karta = await app.inject({ method: 'GET', url: `/zamowienia/${id}`, headers: naglowek });
    expect(karta.statusCode).toBe(200);
    expect(karta.body).not.toContain('Wysyłanie');
    expect(karta.body).not.toContain('id="status-kanalu"');
    await app.close();
  });
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KANALY = [
  { klucz: 'sklep_a', typ: 'woo', prefiks: 'A', etykieta: 'Pracownia Półcień' },
  { klucz: 'sklep_b', typ: 'woo', prefiks: 'B', etykieta: 'Pracownia Półmrok' },
];

/** Serwer z prawdziwą kolejką; `ustawStatus(zrodloId, status)` sterowany przez test. */
async function serwer(ustawStatus) {
  const db = openOmsDb(':memory:');
  const klient = { ustawStatus: vi.fn(ustawStatus) };
  const app = buildOmsServer({
    db,
    config: { ...config, definicje: KANALY },
    poller,
    syncSklep: createSyncSklep({ db, klienci: { sklep_a: klient, sklep_b: klient } }),
  });
  await app.ready();
  const usluga = () => app.usluga('zamowienia', 'wysylkaStatusow');
  return {
    db,
    app,
    klient,
    usluga,
    przebieg: async () => (await usluga()).przebieg(),
    /** Status „wysłane” w panelu (kanał dostaje go z kolejki), potem partia `partia` z tymi samymi zamówieniami. */
    async zlecPartie(ids, partia) {
      for (const id of ids)
        await app.inject({
          method: 'POST',
          url: `/zamowienia/${id}/status`,
          headers: naglowek,
          payload: { status: 'wyslane' },
        });
      await (await usluga()).przebieg();
      const wynik = (await usluga()).zlec(ids, { kto: 'adam', partia });
      await (await usluga()).przebieg();
      return wynik;
    },
    get: (url) => app.inject({ method: 'GET', url, headers: naglowek }),
    post: (url, payload = {}) => app.inject({ method: 'POST', url, headers: naglowek, payload }),
  };
}

/** Atrybut adresu odpytania — HTML escapuje `&`, więc porównujemy po odkodowaniu encji. */
const adresOdpytania = (html, id) =>
  html.match(new RegExp(`<[^>]*id="${id}"[^>]*data-odeslanie-adres="([^"]*)"`))?.[1]?.replaceAll('&amp;', '&');
const skrypt = /<script type="module" src="\/public\/odeslania-statusow\.js[^"]*"><\/script>/;

describe('karta: stan odesłania statusu', () => {
  let s;
  let zwolnij = () => {};
  afterEach(async () => {
    zwolnij();
    await s?.app.close();
    s = null;
  });

  it('wiersz „czeka” → ukryty znacznik z adresem odpytania i skryptem za elementem (bez napisu o wysyłce)', async () => {
    const blokada = new Promise((ok) => (zwolnij = ok));
    s = await serwer(async () => {
      await blokada;
    });
    const id = zapiszZamowienie(s.db, 'sklep_a', zmapowane(8300), {});
    expect((await s.post(`/zamowienia/${id}/status`, { status: 'wyslane' })).statusCode).toBe(302);

    const karta = (await s.get(`/zamowienia/${id}?powrot=${encodeURIComponent('/?strona=2')}`)).body;
    expect(karta).not.toContain('Wysyłanie statusu');
    expect(karta).toMatch(/<div id="status-kanalu" data-odeslanie-adres="[^"]*" data-czeka="1" hidden><\/div>/);
    expect(adresOdpytania(karta, 'status-kanalu')).toBe(
      `/zamowienia/${id}/odeslanie?powrot=${encodeURIComponent('/?strona=2')}`,
    );
    // Skrypt stoi ZA elementem z `id` — podmiana elementu go nie zabiera.
    const el = karta.indexOf('id="status-kanalu"');
    const koniec = karta.indexOf('</div>', el);
    expect(karta.slice(koniec).match(skrypt)).toBeTruthy();
    expect(karta.slice(el, koniec)).not.toMatch(skrypt);

    const frag = await s.get(`/zamowienia/${id}/odeslanie?powrot=${encodeURIComponent('/?strona=2')}`);
    expect(frag.statusCode).toBe(200);
    expect(frag.body).toContain('data-czeka="1"');
    expect(frag.body).toContain('hidden');
    expect(frag.body).not.toContain('Wysyłanie statusu');

    zwolnij();
    await s.przebieg();
  });

  it('błąd 400 → fragment z formularzem „Wyślij ponownie” (powód escapowany), bez data-czeka', async () => {
    s = await serwer(async () => {
      throw Object.assign(new Error('Sklep odpowiedział 400: <b>zły</b> status'), { status: 400 });
    });
    const id = zapiszZamowienie(s.db, 'sklep_a', zmapowane(8301), {});
    await s.post(`/zamowienia/${id}/status`, { status: 'wyslane' });
    await s.przebieg();

    const frag = await s.get(`/zamowienia/${id}/odeslanie?powrot=${encodeURIComponent('/?strona=2')}`);
    expect(frag.statusCode).toBe(200);
    expect(frag.body).toMatch(/<div id="status-kanalu">\s*<form class="sync-blad" method="post"/);
    expect(frag.body).toContain(`action="/zamowienia/${id}/sync-sklep"`);
    expect(frag.body).toContain('Sklep nie przyjął statusu');
    expect(frag.body).toContain('Wyślij ponownie');
    expect(frag.body).toContain('value="/?strona=2"');
    expect(frag.body).not.toContain('<b>zły</b>');
    expect(frag.body).toContain('&lt;b&gt;zły&lt;/b&gt;');
    expect(frag.body).not.toContain('data-czeka');
    expect(frag.body).not.toMatch(skrypt);

    const karta = (await s.get(`/zamowienia/${id}`)).body;
    expect(karta).toContain('Wyślij ponownie');
    expect(karta).not.toContain('Wysyłanie statusu');
  });

  it('sukces → zielony znikający fragment „Status wysłany do sklepu.”; karta renderowana całością tego nie mówi', async () => {
    s = await serwer(async () => {});
    const id = zapiszZamowienie(s.db, 'sklep_a', zmapowane(8302), {});
    await s.post(`/zamowienia/${id}/status`, { status: 'wyslane' });
    await s.przebieg();

    const frag = await s.get(`/zamowienia/${id}/odeslanie`);
    expect(frag.statusCode).toBe(200);
    expect(frag.body.trim()).toBe(
      '<p class="pasek-ok" id="status-kanalu" data-znika-ms="3500">Status wysłany do sklepu.</p>',
    );

    const karta = (await s.get(`/zamowienia/${id}`)).body;
    expect(karta).not.toContain('Status wysłany');
    expect(karta).not.toContain('dojechał');
    expect(karta).not.toContain('id="status-kanalu"');
    expect(karta).not.toMatch(skrypt);
  });

  it('zamówienie bez odesłań → fragment z pustym elementem', async () => {
    s = await serwer(async () => {});
    const id = zapiszZamowienie(s.db, 'sklep_a', zmapowane(8303), {});
    const frag = await s.get(`/zamowienia/${id}/odeslanie`);
    expect(frag.statusCode).toBe(200);
    expect(frag.body.trim()).toBe('<div id="status-kanalu"></div>');
  });

  it('zamówienie z Allegro → ukryte oczekiwanie i „Status wysłany do Allegro.” po sukcesie', async () => {
    s = await serwer(async () => {});
    const id = zapiszZamowienie(s.db, 'allegro_polcien', { ...zmapowane(8304), metoda_wysylki: 'allegro_dpd' }, {});
    zlecOdeslania(s.db, [id], { kto: 'adam', teraz: '2026-12-01T10:00:00.000Z' });
    const karta = (await s.get(`/zamowienia/${id}`)).body;
    expect(karta).not.toContain('Wysyłanie statusu');
    expect(karta).toContain('data-czeka="1" hidden');
    const w = s.db.prepare('SELECT id, zlecen FROM odeslania_statusow').get();
    zakonczOdeslanie(s.db, {
      id: w.id,
      zlecen: w.zlecen,
      stan: 'wyslane',
      wynik: 'READY',
      teraz: '2026-12-01T10:00:01Z',
    });
    expect((await s.get(`/zamowienia/${id}/odeslanie`)).body).toContain('Status wysłany do Allegro.');
  });

  it('nieznane zamówienie → 404 z pustym ciałem', async () => {
    s = await serwer(async () => {});
    const r = await s.get('/zamowienia/999999/odeslanie');
    expect(r.statusCode).toBe(404);
    expect(r.body).toBe('');
  });
});

describe('lista: pasek partii', () => {
  let s;
  afterEach(async () => {
    await s?.app.close();
    s = null;
  });
  const pasek = (html) => html.match(/<(p|div) class="pasek-uwaga" id="odeslania-statusow"[\s\S]*?<\/\1>/)?.[0];

  it('w trakcie bez błędów i przerw → ukryty znacznik w tle, zero widocznego paska', async () => {
    let zwolnij = () => {};
    const blokada = new Promise((ok) => (zwolnij = ok));
    s = await serwer(async () => {
      await blokada;
    });
    const ids = [8405, 8406].map((n) => zapiszZamowienie(s.db, 'sklep_a', zmapowane(n), {}));
    const partia = 'a7a0c3e1-0d2f-4c5a-9e8b-1a2b3c4d5e6f';
    zlecOdeslania(s.db, ids, { kto: 'adam', partia, teraz: '2026-12-01T10:00:00.000Z' });

    const lista = (await s.get(`/?odeslanie=${partia}`)).body;
    expect(pasek(lista)).toBeUndefined();
    expect(lista).not.toContain('Wysyłanie statusów');
    expect(lista).toContain(
      `<div id="odeslania-statusow" data-odeslanie-adres="/zamowienia/odeslania/${partia}" data-czeka="1" hidden></div>`,
    );
    expect(lista).toMatch(skrypt);

    const frag = await s.get(`/zamowienia/odeslania/${partia}`);
    expect(frag.statusCode).toBe(200);
    expect(frag.body.trim()).toBe(
      `<div id="odeslania-statusow" data-odeslanie-adres="/zamowienia/odeslania/${partia}" data-czeka="1" hidden></div>`,
    );
    zwolnij();
  });

  it('w trakcie z przerwą kanału → widoczny pasek problemu z nazwą kanału; skrypt za elementem', async () => {
    s = await serwer(async (zrodloId) => {
      if (zrodloId >= 8410) throw Object.assign(new Error('Sklep odpowiedział 429'), { status: 429, retryAfterS: 600 });
    });
    const ids = [8400, 8401].map((n) => zapiszZamowienie(s.db, 'sklep_a', zmapowane(n), {}));
    ids.push(...[8410, 8411, 8412].map((n) => zapiszZamowienie(s.db, 'sklep_b', zmapowane(n), {})));
    const { partia } = await s.zlecPartie(ids, 'b7a0c3e1-0d2f-4c5a-9e8b-1a2b3c4d5e6f');
    const koniec = (await s.usluga()).pauzy().get('sklep_b');
    expect(koniec).toBeInstanceOf(Date);

    const lista = (await s.get(`/?odeslanie=${partia}`)).body;
    const p = pasek(lista);
    expect(p).toBe(
      `<div class="pasek-uwaga" id="odeslania-statusow" data-odeslanie-adres="/zamowienia/odeslania/${partia}" data-czeka="1">` +
        `Problem z wysyłką statusów do kanałów · Pracownia Półmrok: przerwa do ${fmtKiedy(koniec.toISOString())}\n</div>`,
    );
    expect(lista.slice(lista.indexOf(p) + p.length)).toMatch(skrypt);

    const frag = await s.get(`/zamowienia/odeslania/${partia}`);
    expect(frag.statusCode).toBe(200);
    expect(pasek(frag.body)).toBe(p);
  });

  it('po końcu z błędami: „nie wysłano 2 · wysłano 3” + numery z powodem (escapowanym); bez skryptu', async () => {
    s = await serwer(async (zrodloId) => {
      if (zrodloId >= 8510) throw new Error('Sklep odpowiedział 400: <i>nie</i>');
    });
    const ids = [8500, 8501, 8502, 8510, 8511].map((n) => zapiszZamowienie(s.db, 'sklep_a', zmapowane(n), {}));
    const { partia } = await s.zlecPartie(ids, 'c1d2e3f4-0a1b-4c2d-8e3f-a1b2c3d4e5f6');

    const frag = await s.get(`/zamowienia/odeslania/${partia}`);
    const p = pasek(frag.body);
    expect(p).toMatch(
      /^<div class="pasek-uwaga" id="odeslania-statusow">Statusy w kanałach: nie wysłano 2 · wysłano 3\s*<ul class="lista-wyniku">/,
    );
    expect(p).not.toContain('bez zmian');
    expect(p).not.toContain('dojechały');
    expect(p).not.toContain('data-czeka');
    expect(p).toContain(`<a class="link-numer" href="/zamowienia/${ids[3]}">PP-8510</a> — `);
    expect(p).toContain(`<a class="link-numer" href="/zamowienia/${ids[4]}">PP-8511</a> — `);
    expect(p).not.toContain('<i>nie</i>');
    expect(p.match(/<li>/g)).toHaveLength(2);
    expect(frag.body).not.toMatch(skrypt);
    expect(pasek((await s.get(`/?odeslanie=${partia}`)).body)).toBe(p);
  });

  it('po końcu bez błędów → ukryty pusty znacznik, bez komunikatu sukcesu', async () => {
    s = await serwer(async () => {});
    const ids = [8600, 8601].map((n) => zapiszZamowienie(s.db, 'sklep_a', zmapowane(n), {}));
    await s.post(`/zamowienia/${ids[0]}/status`, { status: 'wyslane' });
    await s.przebieg();
    const { partia } = (await s.usluga()).zlec(ids, { kto: 'adam', partia: 'd1d2e3f4-0a1b-4c2d-8e3f-a1b2c3d4e5f6' });
    await s.przebieg();
    const stany = s.db.prepare('SELECT stan FROM odeslania_statusow WHERE partia = ? ORDER BY id').all(partia);
    expect(stany.map((w) => w.stan).sort()).toEqual(['pominiete', 'wyslane']);

    const frag = await s.get(`/zamowienia/odeslania/${partia}`);
    expect(pasek(frag.body)).toBeUndefined();
    expect(frag.body.trim()).toBe('<div id="odeslania-statusow" hidden></div>');
    expect(frag.body).not.toContain('bez zmian');
    expect(frag.body).not.toContain('data-czeka');
  });

  it('25 błędów → 20 punktów + „i 5 więcej”', async () => {
    s = await serwer(async () => {
      throw new Error('Sklep odpowiedział 400');
    });
    const ids = Array.from({ length: 25 }, (_, i) => zapiszZamowienie(s.db, 'sklep_a', zmapowane(8700 + i), {}));
    const { partia } = await s.zlecPartie(ids, 'e1d2e3f4-0a1b-4c2d-8e3f-a1b2c3d4e5f6');

    const p = pasek((await s.get(`/zamowienia/odeslania/${partia}`)).body);
    expect(p).toContain('Statusy w kanałach: nie wysłano 25');
    expect(p).not.toContain('wysłano 0');
    expect(p.match(/<li>/g)).toHaveLength(21);
    expect(p.match(/class="link-numer"/g)).toHaveLength(20);
    expect(p).toMatch(/<li>i 5 więcej<\/li>\s*<\/ul>/);
  });

  it('bez parametru, ze złym i z nieznanym — brak paska; fragment partii 404 pusty', async () => {
    s = await serwer(async () => {});
    expect((await s.get('/')).body).not.toContain('id="odeslania-statusow"');
    expect((await s.get('/?odeslanie=nie-uuid')).body).not.toContain('id="odeslania-statusow"');
    const nieznana = 'f1d2e3f4-0a1b-4c2d-8e3f-a1b2c3d4e5f6';
    expect(UUID.test(nieznana)).toBe(true);
    expect((await s.get(`/?odeslanie=${nieznana}`)).body).not.toContain('id="odeslania-statusow"');
    for (const zla of ['nie-uuid', 'F1D2E3F4-0A1B-4C2D-8E3F-A1B2C3D4E5F6', `${nieznana}x`, nieznana]) {
      const r = await s.get(`/zamowienia/odeslania/${zla}`);
      expect([zla, r.statusCode, r.body]).toEqual([zla, 404, '']);
    }
  });
});

describe('fragmenty a ekran zamówień', () => {
  it('konto bez ekranu zamówień → 403 na obu trasach fragmentów', async () => {
    const p = nowyPanel();
    await p.app.ready();
    zalozKonto(p.db, {
      login: 'magazynier-test',
      imie: 'Magazynier',
      haslo: 'h',
      rola: 'produkcja',
      ekrany: ['magazyn'],
    });
    zalozKonto(p.db, {
      login: 'pakowacz-test',
      imie: 'Pakowacz',
      haslo: 'h',
      rola: 'produkcja',
      ekrany: ['zamowienia'],
    });
    const id = zapiszZamowienie(p.db, 'sklep_a', zmapowane(8800), {});
    zlecOdeslania(p.db, [id], { partia: 'a1d2e3f4-0a1b-4c2d-8e3f-a1b2c3d4e5f6', teraz: '2026-12-01T10:00:00Z' });
    const magazynier = jako(p.db, 'magazynier-test');
    const pakowacz = jako(p.db, 'pakowacz-test');
    for (const url of [`/zamowienia/${id}/odeslanie`, '/zamowienia/odeslania/a1d2e3f4-0a1b-4c2d-8e3f-a1b2c3d4e5f6']) {
      expect([url, (await getJako(p.app, url, magazynier)).statusCode]).toEqual([url, 403]);
      expect([url, (await getJako(p.app, url, pakowacz)).statusCode]).toEqual([url, 200]);
    }
    await p.app.close();
    p.db.close();
  });
});
