import { afterEach, expect, it } from 'vitest';
import { zbudujAplikacje, type Aplikacja } from '../../../src/core/aplikacja.ts';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { modulyPiaskownicy } from '../../../deploy/proba/atrapy/index.mjs';
import { createModulKanaly } from '../../../src/moduly/kanaly/modul.ts';
import { zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { podpisz } from '../../../src/core/bezpieczenstwo/sesja.js';
import { wczytajSekret } from '../../../src/core/bezpieczenstwo/sekret-sesji.js';
import type { ModulOms } from '../../../src/core/kontrakty.ts';
import { ustawieniaOfertKonta } from '../../../src/oms/db/oferty-kanalow.ts';
import { przelaczStany } from '../../../src/oms/db/stany-magazynowe.js';
import { MODUL_WOO } from '../../../src/domena/modul-woo.ts';

// Przełącznik „Zapis z OMS do sklepu” (oferty_czynne konta Woo) — osobna sekcja ekranu sklepu,
// widoczna bez stanów magazynowych i działająca także dla sklepu ustawionego w pliku konfiguracji.
// Wcześniej był tylko w kroku 6 „Stany”: bez stanów ukryty, a sklep z pliku konfiguracji dawał 409 —
// „Aktualizuj oferty” pomijało wtedy każde pole z powodem „konto nieczynne”.

let a: Aplikacja | undefined, db: ReturnType<typeof openOmsDb> | undefined;
afterEach(async () => {
  await a?.app.close();
  db?.close();
  a = undefined;
  db = undefined;
});
const ENV_SKLEP = 'woo_plik';
const env = {
  OMS_USER: 'serwis',
  OMS_PASS: 'fixture',
  OMS_TRYB: 'proba',
  OMS_KANALY: JSON.stringify([{ klucz: ENV_SKLEP, typ: 'woo', prefiks: 'WOO_PLIK' }]),
  WOO_PLIK_URL: 'https://plik.polcien.example',
  WOO_PLIK_CK: 'ck_fixture',
  WOO_PLIK_CS: 'cs_fixture',
  WOO_PLIK_MAPOWANIE: '{"instancje":{},"poPozycji":[]}',
  OMS_SPRZEDAWCA_NIP: '1234563218',
  OMS_RACHUNEK: '34109010140000000000000000',
  OMS_PROFORMY_KATALOG: '/tmp/woo-zapis-proformy',
  OMS_ETYKIETY_KATALOG: '/tmp/woo-zapis-etykiety',
};
const LEGENDA = '<legend>Zapis z OMS do sklepu: wstrzymany / czynny</legend>';
const ODCZYT = 'Klucz tylko do odczytu — zapisu do sklepu nie włączymy.';

async function woo() {
  const root = MODUL_WOO.konfigurator.sciezka;
  const definicje = JSON.parse(env.OMS_KANALY);
  const m = createModulKanaly(definicje, false, {
    fetchImpl: async (u) => {
      const url = String(u);
      if (url.includes('/shipping/zones/'))
        return Response.json([{ instance_id: 1, title: 'Kurier Półcień', method_id: 'flat_rate', enabled: true }]);
      if (url.includes('/shipping/zones')) return Response.json([{ id: 1, name: 'Polska' }]);
      if (url.includes('/payment_gateways'))
        return Response.json([{ id: 'cod', title: 'Za pobraniem', enabled: true }]);
      return Response.json([]);
    },
  });
  // Klucze sklepu tylko w konfiguracji kanałów — tryb próby odmawia startu z kluczami integracji w env aplikacji.
  const config = createModulKanaly(definicje).konfiguracja(env);
  const { WOO_PLIK_CK: _ck, WOO_PLIK_CS: _cs, ...envAplikacji } = env;
  db = openOmsDb();
  a = await zbudujAplikacje({
    db,
    moduly: modulyPiaskownicy(envAplikacji).map((x) =>
      x.nazwa === 'kanaly' ? { ...m, konfiguracja: () => config } : x,
    ) as ModulOms[],
    env: envAplikacji,
    teraz: () => new Date('2026-11-21T12:00:00Z'),
    log: () => {},
  });
  zalozKonto(db, { login: 'admin', imie: 'Administrator', haslo: 'fixture', rola: 'administrator', admin: true });
  zalozKonto(db, {
    login: 'operator',
    imie: 'Operator',
    haslo: 'fixture',
    rola: 'sprzedaz',
    ekrany: ['ustawienia'],
  } as any);
  const cookie = (login: string) => 'sesja_oms_proba=' + podpisz(login, wczytajSekret(db!), Date.now());
  const c = { admin: cookie('admin'), operator: cookie('operator') };
  const req = (
    method: 'GET' | 'POST',
    url: string,
    payload?: Record<string, unknown>,
    o: { cookie?: string; origin?: string | null } = {},
  ) =>
    a!.app.inject({
      method,
      url,
      payload: payload
        ? new URLSearchParams(Object.entries(payload).map(([k, v]) => [k, String(v)])).toString()
        : undefined,
      headers: {
        cookie: o.cookie ?? c.admin,
        ...(payload ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        ...(o.origin === null ? {} : { origin: o.origin ?? 'http://localhost' }),
      },
    });
  async function sklep(uprawnienia: 'zapis' | 'odczyt' = 'zapis') {
    const p = await req('POST', root + '/szkice', {
      nazwa: 'Pracownia Półcień',
      adres: 'https://sklep.polcien.example',
    });
    const formularzId = p.body.match(/name="formularzId" value="([^"]+)"/)?.[1];
    const w = await req('POST', root + '/nowy/klucze', {
      formularzId,
      wersja: 0,
      uprawnienia,
      ck: 'ck_test_polcien',
      cs: 'cs_test_polcien',
    });
    expect(w.statusCode).toBe(303);
    const klucz = decodeURIComponent(String(w.headers.location).slice(root.length + 1));
    db!.prepare("UPDATE kanaly_sprzedazy SET autoryzacja='polaczone' WHERE klucz=?").run(klucz);
    return klucz;
  }
  const adres = (k: string) => root + '/' + encodeURIComponent(k);
  const wersja = (k: string) =>
    (db!.prepare('SELECT wersja FROM kanaly_sprzedazy WHERE klucz=?').get(k) as any)?.wersja ?? 0;
  const oferty = (k: string, p: Record<string, unknown>, o?: { cookie?: string; origin?: string | null }) =>
    req('POST', adres(k) + '/oferty', { wersja: wersja(k), ...p }, o);
  const stany = (k: string, p: Record<string, unknown>) =>
    req('POST', adres(k) + '/stany', { wersja: wersja(k), ...p });
  const ceny = (k: string, p: Record<string, unknown>) => req('POST', adres(k) + '/ceny', { wersja: wersja(k), ...p });
  return { req, sklep, adres, oferty, stany, ceny, c, wersja };
}

it('bez stanów magazynowych: sekcja „Zapis z OMS do sklepu” jest, domyślnie wstrzymany; „czynny” zapisuje czynne konta', async () => {
  const f = await woo();
  const k = await f.sklep();
  const r = await f.req('GET', f.adres(k));
  expect(r.statusCode).toBe(200);
  expect(r.body).toContain('Stany magazynowe są wyłączone — ten krok nic nie robi.');
  expect(r.body).toContain('<form method="post" action="' + f.adres(k) + '/oferty"');
  expect(r.body).toContain(LEGENDA);
  expect(r.body).toMatch(/<input id="woo-oferty-wstrzymane" type="radio" name="czynne" value="wstrzymane" checked/);
  expect(r.body).not.toMatch(/<input id="woo-oferty-czynne"[^>]* checked/);
  const v = f.wersja(k);
  const z = await f.oferty(k, { czynne: 'czynne' });
  expect(z.statusCode).toBe(303);
  // Pierwszy zapis zakłada wiersz konta z progiem ceny sklepu (50%), nie wspólnym 20%.
  expect(ustawieniaOfertKonta(db!, k)).toMatchObject({ czynne: true, progPotwierdzeniaBp: 5000, aktorLogin: 'admin' });
  expect(f.wersja(k)).toBe(v);
  expect((await f.req('GET', f.adres(k))).body).toMatch(
    /<input id="woo-oferty-czynne" type="radio" name="czynne" value="czynne" checked/,
  );
  expect((await f.oferty(k, { czynne: 'wstrzymane' })).statusCode).toBe(303);
  expect(ustawieniaOfertKonta(db!, k).czynne).toBe(false);
});

it('sklep z pliku konfiguracji: sekcja ma formularz i zapis działa (ustawienia ofert są w bazie, nie w pliku)', async () => {
  const f = await woo();
  const r = await f.req('GET', f.adres(ENV_SKLEP));
  expect(r.statusCode).toBe(200);
  expect(r.body).toContain('Połączenie i adres sklepu ustawił administrator serwera');
  expect(r.body).toContain('<form method="post" action="' + f.adres(ENV_SKLEP) + '/oferty"');
  const z = await f.oferty(ENV_SKLEP, { czynne: 'czynne' });
  expect(z.statusCode).toBe(303);
  expect(ustawieniaOfertKonta(db!, ENV_SKLEP)).toMatchObject({ czynne: true, progPotwierdzeniaBp: 5000 });
  // Narzut i próg ceny to też ustawienia konta w bazie — sklep z pliku je zapisze.
  const c = await f.ceny(ENV_SKLEP, { narzutProcent: '10' });
  expect(c.statusCode).toBe(303);
  expect(ustawieniaOfertKonta(db!, ENV_SKLEP)).toMatchObject({ narzutBp: 1000, czynne: true });
  // Ustawienia połączenia z pliku nadal są zamknięte.
  expect((await f.req('POST', f.adres(ENV_SKLEP) + '/nazwa', { wersja: 0, nazwa: 'Inna' })).statusCode).toBe(409);
});

it('klucz „Odczyt”: „czynny” wyłączony na ekranie i odrzucony w zapisie, nic nie zapisane', async () => {
  const f = await woo();
  const k = await f.sklep('odczyt');
  const r = await f.req('GET', f.adres(k));
  expect(r.body).toContain(ODCZYT);
  expect(r.body).toMatch(/<input id="woo-oferty-czynne" type="radio" name="czynne" value="czynne" disabled/);
  const z = await f.oferty(k, { czynne: 'czynne' });
  expect(z.statusCode).toBe(400);
  expect(z.body).toContain(ODCZYT);
  expect(ustawieniaOfertKonta(db!, k).zapisane).toBe(false);
});

it('zapis bez Origin → 403, operator bez roli administratora → 403; nic nie zapisane', async () => {
  const f = await woo();
  const k = await f.sklep();
  expect((await f.oferty(k, { czynne: 'czynne' }, { origin: null })).statusCode).toBe(403);
  expect((await f.oferty(k, { czynne: 'czynne' }, { cookie: f.c.operator })).statusCode).toBe(403);
  expect((await f.oferty(ENV_SKLEP, { czynne: 'czynne' }, { cookie: f.c.operator })).statusCode).toBe(403);
  expect(ustawieniaOfertKonta(db!, k).zapisane).toBe(false);
  expect(ustawieniaOfertKonta(db!, ENV_SKLEP).zapisane).toBe(false);
});

it('krok 6 „Stany” nie ma już przełącznika — pokazuje stan zapisu; zapis bufora nie zmienia czynne', async () => {
  const f = await woo();
  przelaczStany(db!, { wlacz: true, at: '2026-11-10T08:00:00Z' });
  const k = await f.sklep();
  expect((await f.oferty(k, { czynne: 'czynne' })).statusCode).toBe(303);
  const r = await f.req('GET', f.adres(k));
  expect(r.body).not.toContain('<legend>Stany do sklepu: wstrzymane / czynne</legend>');
  expect(r.body).not.toMatch(/id="woo-stany-czynne"/);
  expect(r.body).toContain('Stany wysyłamy tylko przy czynnym zapisie z OMS do sklepu (teraz: czynny).');
  expect((await f.stany(k, { buforSzt: '2', progSkokuSzt: '6' })).statusCode).toBe(303);
  expect(ustawieniaOfertKonta(db!, k)).toMatchObject({ czynne: true, buforSzt: 2, progSkokuSzt: 6 });
  // Stary formularz z polem „czynne” niczego w przełączniku nie zmienia.
  expect((await f.stany(k, { czynne: 'wstrzymane', buforSzt: '2', progSkokuSzt: '6' })).statusCode).toBe(303);
  expect(ustawieniaOfertKonta(db!, k).czynne).toBe(true);
});
