// Układ karty produktu: nagłówek z „+ Wystaw ofertę”, pas liczb i kont, zakładki oraz okno wystawiania.
// Zakładkę otwartą po przeładowaniu wybiera serwer (błąd formularza, parametr adresu), więc bez skryptu też trafia.
// Dane zmyślone: lampy „Pracowni Półcień”, konta allegro_polcien, allegro_polcien_b i erli_polcien.
import { afterEach, describe, expect, it } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { szyfrTestowy } from '../../pomoc/sejf-testowy.ts';
import { powiazProdukt, utworzKarte, zapiszKarte, zapiszProduktSklepowy } from '../../../src/oms/db/magazyn.js';
import { dodajRuch, przelaczStany } from '../../../src/oms/db/stany-magazynowe.js';
import { createWooClient } from '../../../src/oms/woo/client.js';
import { definicjeKanalowHistoryczne } from '../../pomoc/przykladowe-definicje-kanalow.js';
import { wstawOferte, zmienOferte } from '../../../src/oms/db/oferty-kanalow.ts';
import { zapiszCeneZakupu } from '../../../src/oms/db/ceny-zakupu.js';
import { zakladkaKarty } from '../../../src/moduly/magazyn/karta.js';
import { zalozKonto, ustawUprawnienia } from '../../../src/core/bezpieczenstwo/konta.js';
import { podpisz, NAZWA_CIASTECZKA_OMS } from '../../../src/core/bezpieczenstwo/sesja.js';
import { wczytajSekret } from '../../../src/core/bezpieczenstwo/sekret-sesji.js';

const A1 = 'allegro_polcien';
const A2 = 'allegro_polcien_b';
const E1 = 'erli_polcien';
const T0 = '2026-11-20T08:00:00.000Z';
const ZAKRES_OFERT = ['allegro:api:sale:offers:write', 'allegro:api:sale:settings:read'];
const jwt = (scope) => ['e30', Buffer.from(JSON.stringify({ scope })).toString('base64url'), 'podpis'].join('.');

let db, app;
afterEach(async () => {
  await app?.close();
  db?.close();
  app = db = undefined;
});

/** Serwer z kontami kanałów (puste = bez kont), opcjonalnymi sklepami Woo i kontami logowania. */
async function serwer({ allegro = [], erli = [], sklepy } = {}) {
  db = openOmsDb(':memory:');
  const klienci = Object.fromEntries([...allegro, ...erli].map((k) => [k, {}]));
  app = buildOmsServer({
    db,
    config: { auth: { user: 'operator', pass: 'atrapa' }, ...(sklepy && { definicje: definicjeKanalowHistoryczne }) },
    magazyn: { stan: () => ({ trwa: false, kanaly: [] }) },
    ...(sklepy && { sklepy }),
    nadpisania: {
      'kanaly.klienciKanalow': klienci,
      'kanaly.repozytoriumKanalow': {
        listaTypu: (typ) =>
          (typ === 'allegro' ? allegro : typ === 'erli' ? erli : []).map((klucz) => ({
            klucz,
            nazwa: `Półcień ${klucz.endsWith('_b') ? 'B' : typ === 'erli' ? 'ERLI' : 'A'}`,
            autoryzacja: 'polaczone',
            srodowisko: 'produkcja',
          })),
        zapisyZablokowane: () => false,
        konfliktKlucza: () => false,
      },
    },
  });
  await app.ready();
  for (const klucz of allegro)
    db.prepare(
      `INSERT INTO tokeny_kanalu (kanal, access_token, refresh_token, wygasa_at, refresh_wygasa_at, zaktualizowane_at)
      VALUES (?, ?, ?, '2026-11-20T11:00:00Z', '2027-01-01T00:00:00Z', '2026-11-20T08:00:00Z')`,
    ).run(
      klucz,
      szyfrTestowy(db, 'tokeny_kanalu', 'access_token', klucz, jwt(ZAKRES_OFERT)),
      szyfrTestowy(db, 'tokeny_kanalu', 'refresh_token', klucz, 'ODSWIEZ-ATRAPA'),
    );
}

const naglowki = (login, admin, prawa) => {
  const id = zalozKonto(db, { login, imie: login, haslo: 'atrapa-testowa', rola: 'operator', admin });
  ustawUprawnienia(db, id, prawa);
  return {
    origin: 'http://localhost',
    cookie: `${NAZWA_CIASTECZKA_OMS}=${podpisz(login, wczytajSekret(db), Date.now(), 0)}`,
  };
};
const admin = () => naglowki('administrator-polcien', true, []);
const karta = (pola = {}) => utworzKarte(db, { nazwa: 'Lampa Półcień', sku: 'LMP-PC-1', cena_gr: 9090, ...pola });
const wlaczStany = () => przelaczStany(db, { wlacz: true, konto: { id: 1, login: 'adam' }, at: T0 });
const strona = async (id, headers, query = '') => {
  const r = await app.inject({ url: `/magazyn/${id}${query}`, headers });
  expect(r.statusCode).toBe(200);
  return r.body;
};

const zakladki = (html) => [...html.matchAll(/<button[^>]*role="tab"[^>]*data-kp-tab="([a-z]+)"/g)].map((m) => m[1]);
const aktywna = (html) =>
  [...html.matchAll(/<button[^>]*role="tab"[^>]*data-kp-tab="([a-z]+)"[^>]*aria-selected="true"/g)].map((m) => m[1]);
const panele = (html) =>
  [...html.matchAll(/<div role="tabpanel"[^>]*data-kp-panel="([a-z]+)"[^>]*?(hidden="until-found")?>/g)].map((m) => [
    m[1],
    m[2] ? 'ukryty' : 'widoczny',
  ]);
// Tab staje tylko na otwartym panelu: ukryty (hidden="until-found" zostaje w układzie) ma tabindex="-1".
const fokusPaneli = (html) =>
  [...html.matchAll(/<div role="tabpanel"[^>]*data-kp-panel="([a-z]+)"[^>]*tabindex="(-?\d+)"/g)].map((m) => [
    m[1],
    m[2],
  ]);
const przyciskWystaw = (html) => /<button[^>]*commandfor="kp-dialog-wystaw"[^>]*>/.exec(html)?.[0] ?? null;
const dialog = (html) => /<dialog id="kp-dialog-wystaw"[\s\S]*?<\/dialog>/.exec(html)?.[0] ?? null;
const pozycjeDialogu = (html) => [
  ...(dialog(html) ?? '').matchAll(/<input type="radio" name="konto" value="([^"]+)"/g),
];

describe('zakładki karty', () => {
  it('ze stanami magazynowymi są cztery zakładki, bez stanów trzy i nie ma panelu magazynu', async () => {
    await serwer();
    const id = karta();
    const h = admin();
    const bez = await strona(id, h);
    expect(zakladki(bez)).toEqual(['podstawowe', 'kanaly', 'allegro']);
    expect(panele(bez).map(([p]) => p)).toEqual(['podstawowe', 'kanaly', 'allegro']);
    expect(bez).not.toContain('id="stan-karty"');
    wlaczStany();
    const ze = await strona(id, h);
    expect(zakladki(ze)).toEqual(['podstawowe', 'kanaly', 'allegro', 'magazyn']);
    expect(panele(ze)).toEqual([
      ['podstawowe', 'widoczny'],
      ['kanaly', 'ukryty'],
      ['allegro', 'ukryty'],
      ['magazyn', 'ukryty'],
    ]);
    expect(aktywna(ze)).toEqual(['podstawowe']);
    expect(fokusPaneli(ze)).toEqual([
      ['podstawowe', '0'],
      ['kanaly', '-1'],
      ['allegro', '-1'],
      ['magazyn', '-1'],
    ]);
  });

  it('po odrzuconym ruchu magazynowym otwarta jest zakładka „Magazyn i ruchy” z komunikatem', async () => {
    await serwer();
    wlaczStany();
    const id = karta();
    const r = await app.inject({
      method: 'POST',
      url: `/magazyn/${id}/ruch`,
      headers: admin(),
      payload: { rodzaj: 'korekta', ilosc: '-3', powod: '', klucz: 'abcdef012345abcdef012345' },
    });
    expect(r.statusCode).toBe(400);
    expect(aktywna(r.body)).toEqual(['magazyn']);
    expect(panele(r.body).find(([p]) => p === 'magazyn')).toEqual(['magazyn', 'widoczny']);
    expect(panele(r.body).find(([p]) => p === 'podstawowe')).toEqual(['podstawowe', 'ukryty']);
    expect(fokusPaneli(r.body)).toEqual([
      ['podstawowe', '-1'],
      ['kanaly', '-1'],
      ['allegro', '-1'],
      ['magazyn', '0'],
    ]);
    expect(r.body).toContain('Korekta wymaga powodu');
  });

  it('po odrzuconym opisie otwarta jest zakładka „Allegro i opis”', async () => {
    await serwer();
    const id = karta();
    const r = await app.inject({ method: 'POST', url: `/magazyn/${id}/opis`, headers: admin(), payload: {} });
    expect(r.statusCode).toBe(400);
    expect(aktywna(r.body)).toEqual(['allegro']);
    expect(panele(r.body).find(([p]) => p === 'allegro')).toEqual(['allegro', 'widoczny']);
  });

  it('adres wybiera zakładkę: szukanie oferty → kanały, powtórzony ruch → magazyn, bez stanów → podstawowe', async () => {
    await serwer();
    const id = karta();
    const h = admin();
    expect(aktywna(await strona(id, h, '?fraza=lampa'))).toEqual(['kanaly']);
    expect(aktywna(await strona(id, h, '?ruch=powtorzony'))).toEqual(['podstawowe']);
    wlaczStany();
    expect(aktywna(await strona(id, h, '?ruch=powtorzony'))).toEqual(['magazyn']);
    expect(aktywna(await strona(id, h, '?zapisano=prog-stanu'))).toEqual(['magazyn']);
    expect(aktywna(await strona(id, h, '?edytuj=parametry'))).toEqual(['podstawowe']);
  });

  it('odmowa przypięcia oferty wraca na „Kanały i oferty” z komunikatem, nie na „Podstawowe”', async () => {
    await serwer({ allegro: [A1] });
    const id = karta();
    const h = admin();
    const zly = await app.inject({ method: 'POST', url: `/magazyn/${id}/powiaz`, headers: h, payload: {} });
    expect(zly.statusCode).toBe(400);
    expect(aktywna(zly.body)).toEqual(['kanaly']);
    expect(panele(zly.body).find(([p]) => p === 'kanaly')).toEqual(['kanaly', 'widoczny']);
    expect(zly.body).toContain('Nie rozpoznałem oferty do przypięcia');
    const obcy = await app.inject({
      method: 'POST',
      url: `/magazyn/${id}/powiaz`,
      headers: h,
      payload: { produktSklepowyId: '999999' },
    });
    expect(obcy.statusCode).toBe(409);
    expect(aktywna(obcy.body)).toEqual(['kanaly']);
  });

  it('odmowa statusu w kanale (jak odmowa przypięcia) wybiera „Kanały i oferty” mimo innych sygnałów adresu', () => {
    const bez = { bladDanych: false, opis: false, bladRuchu: false, stany: true, kanaly: false };
    expect(zakladkaKarty({ ...bez, bladKanalow: true, query: { ruch: 'powtorzony' } })).toBe('kanaly');
    expect(zakladkaKarty({ ...bez, bladKanalow: true, query: {} })).toBe('kanaly');
    expect(zakladkaKarty({ ...bez, bladKanalow: false, query: {} })).toBe('podstawowe');
  });

  it('odmowa zmiany statusu w kanale (sklep po cichu nie przełączył) wraca na „Kanały i oferty”', async () => {
    // Sklep Woo w pamięci, który przyjmuje PUT, ale statusu nie zmienia — trasa wraca na kartę z błędem w wierszu.
    const baza = 'https://sklep.polcien.invalid';
    const fetchImpl = async (url) => {
      if (!String(url).startsWith(`${baza}/wp-json/wc/v3/products/7200`)) throw new Error(`Nieznany adres ${url}`);
      const dane = { id: 7200, sku: 'LMP-PC-7200', status: 'draft' };
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => dane };
    };
    await serwer({
      sklepy: { swietlik: createWooClient({ baseUrl: baza, ck: 'test', cs: 'test', fetchImpl, uprawnienia: 'zapis' }) },
    });
    const id = karta();
    const pid = zapiszProduktSklepowy(db, {
      kanal: 'swietlik',
      produkt_id: '7200',
      wariant_id: '',
      nazwa: 'Lampa Półcień 7200',
      status_publikacji: 'draft',
      odczytane_at: T0,
    });
    powiazProdukt(db, pid, id);
    const r = await app.inject({
      method: 'POST',
      url: `/magazyn/${id}/status-kanalu`,
      headers: admin(),
      payload: { produktId: String(pid), akcja: 'opublikuj' },
    });
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain('Sklep nie zmienił statusu');
    expect(aktywna(r.body)).toEqual(['kanaly']);
    expect(panele(r.body).find(([p]) => p === 'kanaly')).toEqual(['kanaly', 'widoczny']);
  });
});

describe('pas liczb', () => {
  it('marża liczona od ceny netto (brutto bez VAT), nie od brutto', async () => {
    await serwer();
    // 123,00 zł brutto przy VAT 23% = 100,00 zł netto; zakup 60,00 zł netto → marża 40,00 zł (40,0%).
    const id = karta({ cena_gr: 12300, stawka_vat: '23' });
    zapiszCeneZakupu(db, id, { gr: 6000, od: '2026-01-01' }, { zrodlo: 'karta' });
    const html = await strona(id, admin());
    const metryka = /<span class="kp-metryka-et">Zakup netto<\/span>[\s\S]*?<\/a>/.exec(html)?.[0] ?? '';
    expect(metryka).toContain('60,00 zł');
    expect(metryka).toContain('marża 40,00 zł netto (40,0%)');
    expect(metryka).not.toContain('63,00');
  });

  it('stan na minusie ma kolor błędu, pod progiem kolor ostrzeżenia, powyżej progu bez koloru', async () => {
    await serwer();
    wlaczStany();
    const h = admin();
    const metrykaStanu = async (id) =>
      /<span class="kp-metryka-et">Stan<\/span>\s*<span class="([^"]+)">([^<]*)<\/span>\s*<span[^>]*>([^<]*)</
        .exec(await strona(id, h))
        ?.slice(1) ?? null;
    const zeStanem = (sku, ilosc) => {
      const id = karta({ sku, prog_niskiego_stanu: 2 });
      dodajRuch(db, { kartaId: id, rodzaj: 'korekta', ilosc, powod: 'Spis', klucz: sku });
      return id;
    };
    expect(await metrykaStanu(zeStanem('LMP-PC-MINUS', -3))).toEqual([
      'kp-metryka-val kp-val--blad',
      '-3 szt.',
      'brak na stanie',
    ]);
    expect(await metrykaStanu(zeStanem('LMP-PC-NISKI', 1))).toEqual([
      'kp-metryka-val kp-val--uwaga',
      '1 szt.',
      'niski stan (1 ≤ 2)',
    ]);
    const [klasa, tekst] = (await metrykaStanu(zeStanem('LMP-PC-DOSC', 5))) ?? [];
    expect([klasa, tekst]).toEqual(['kp-metryka-val', '5 szt.']);
  });
});

describe('przycisk i okno „Wystaw ofertę”', () => {
  it('karta wycofana: przycisk jest, ale nieczynny', async () => {
    await serwer({ allegro: [A1] });
    const id = karta();
    const h = admin();
    expect(przyciskWystaw(await strona(id, h))).not.toMatch(/\bdisabled\b/);
    zapiszKarte(db, id, { wycofana: 1 });
    const przycisk = przyciskWystaw(await strona(id, h));
    expect(przycisk).toMatch(/\bdisabled\b/);
    expect(przycisk).toContain('command="show-modal"');
  });

  it('konto bez prawa wystawiania nie widzi przycisku ani okna', async () => {
    await serwer({ allegro: [A1], erli: [E1] });
    const id = karta();
    const operator = naglowki('operator-polcien', false, ['magazyn']);
    const html = await strona(id, operator);
    expect(przyciskWystaw(html)).toBeNull();
    expect(dialog(html)).toBeNull();
    expect(html).not.toContain('data-kp-otworz-wystaw');
    expect(przyciskWystaw(await strona(id, admin()))).not.toBeNull();
  });

  it('bez kont okno nie ma pozycji i odsyła do integracji; dwa konta Allegro i ERLI dają trzy pozycje', async () => {
    await serwer();
    const pusta = await strona(karta(), admin());
    expect(pozycjeDialogu(pusta)).toHaveLength(0);
    expect(dialog(pusta)).toContain('href="/ustawienia/integracje"');
    await app.close();
    db.close();

    await serwer({ allegro: [A1, A2], erli: [E1] });
    const id = karta();
    const html = await strona(id, admin());
    const okno = dialog(html);
    expect(okno).toContain('closedby="any"');
    expect(okno).toMatch(/<form method="post" action="\/magazyn\/oferty\/podglad"/);
    expect(okno).toContain(`<input type="hidden" name="zaznaczone" value="${id}">`);
    expect(pozycjeDialogu(html).map((m) => m[1])).toEqual([A1, A2, E1]);
    expect(okno).not.toContain('Aktywuj szkic');
    // Konta bez oferty mają w pasie przycisk otwierający okno z wybranym kontem.
    expect([...html.matchAll(/data-kp-otworz-wystaw="([^"]+)"/g)].map((m) => m[1])).toEqual([A1, A2, E1]);
  });

  it('szkic na koncie Allegro: okno ma „Aktywuj szkic” przez trasę aktywacji, a pas kont mówi „szkic”', async () => {
    await serwer({ allegro: [A1, A2] });
    const id = karta();
    const o = wstawOferte(db, { kartaId: id, kanal: A1, idZewnetrzne: 'szkic-a1', stan: 'nieaktywna' });
    zmienOferte(db, o.id, { wyslanePola: { szkic: true } });
    const html = await strona(id, admin());
    const okno = dialog(html);
    expect(okno).toMatch(/<button[^>]*formaction="\/magazyn\/oferty\/aktywuj"[^>]*>Aktywuj szkic/);
    expect(okno).toMatch(new RegExp(`value="${A1}"[^>]*data-kp-ma-szkic="${o.id}"`));
    expect(okno).toMatch(new RegExp(`value="${A2}"[^>]*data-kp-ma-szkic=""`));
    const pas = /<div class="kp-kanaly-pasek"[\s\S]*?<\/div>/.exec(html)?.[0] ?? '';
    expect(pas).toMatch(new RegExp(`data-kp-konto="${A1}"[^>]*>[\\s\\S]*?szkic`));
    expect([...html.matchAll(/data-kp-otworz-wystaw="([^"]+)"/g)].map((m) => m[1])).toEqual([A2]);
  });
});
