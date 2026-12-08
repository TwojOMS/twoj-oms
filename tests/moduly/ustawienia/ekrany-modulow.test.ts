import { afterEach, describe, expect, it } from 'vitest';
import { otworzBaze } from '../../../src/core/baza.ts';
import { sprawdzKonfiguracjeModulow, zbudujAplikacje } from '../../../src/core/aplikacja.ts';
import type { EkranModulu, ModulOms } from '../../../src/core/kontrakty.ts';
import { kontoPoLoginie, zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { ekrany, ekranyRoli } from '../../../src/domena/ekrany.js';
import { menuStron } from '../../../src/domena/menu-stron.js';
import { modulyDla } from '../../../src/moduly/lista.ts';
import { jako, get, post } from '../../pomoc/panel-konta-testowe.js';

const env = { OMS_USER: 'serwis-testowy', OMS_PASS: 'haslo-testowe', OMS_PROFORMY_KATALOG: import.meta.dirname };
const href = '/pracownia-testowa';
const klucz = 'pracownia-testowa';
const ekran: EkranModulu = {
  klucz,
  etykieta: 'Pracownia testowa',
  href,
  prefiksy: [href],
  nawigacja: { dzial: 'sprzedaz', grupa: 'klienci', kolejnosc: 45 },
  role: ['administrator', 'sprzedaz'],
};
const modul: ModulOms = {
  nazwa: klucz,
  wersja: '1.0.0',
  wymaga: [],
  migracje: [],
  uprawnienia: [],
  menu: [],
  konfiguracja: () => ({}),
  zbuduj: () => ({}),
  ekrany: [ekran],
};
const sonda: ModulOms = {
  ...modul,
  nazwa: 'sonda-ekranu',
  ekrany: [],
  zbuduj: () => ({
    trasy(app) {
      // Trasa zostaje także bez modułu ekranu, żeby sprawdzić odmowę strażnika zamiast braku trasy.
      app.get(href, async () => ({
        liczbaEkranow: ekrany().length,
        administrator: ekranyRoli('administrator'),
        sprzedaz: ekranyRoli('sprzedaz'),
        produkcja: ekranyRoli('produkcja'),
        aktywna: menuStron(href).find((p) => p.aktywna)?.href,
      }));
    },
  }),
};

const bazy: ReturnType<typeof otworzBaze>[] = [];
const aplikacje: Awaited<ReturnType<typeof zbudujAplikacje>>['app'][] = [];

afterEach(async () => {
  for (const app of aplikacje.splice(0)) await app.close();
  for (const db of bazy.splice(0)) db.close();
});

function baza() {
  const db = otworzBaze(':memory:');
  bazy.push(db);
  return db;
}

async function uruchom(zEkranem: boolean, db = baza()) {
  const { app } = await zbudujAplikacje({
    env,
    db,
    moduly: [...modulyDla(env), sonda, ...(zEkranem ? [modul] : [])],
    log: () => {},
  });
  aplikacje.push(app);
  return { app, db };
}

describe('ekrany z manifestów modułów', () => {
  it('pokazuje ekran w menu, rolach i kontach oraz nadaje go nowemu kontu Sprzedaży', async () => {
    const { app, db } = await uruchom(true);
    const id = zalozKonto(db, {
      login: 'opiekun',
      imie: 'Opiekun',
      haslo: 'haslo',
      rola: 'administrator',
      admin: true,
    });
    const admin = jako(db, 'opiekun');

    const widokRol = await get(app, '/ustawienia/role', admin);
    expect(widokRol.statusCode).toBe(200);
    const menu = widokRol.body.match(/<aside class="oms-sidebar">[\s\S]*?<\/aside>/)?.[0];
    expect(menu).toContain(`href="${href}"`);
    const wiersz = [...widokRol.body.matchAll(/<tr>[\s\S]*?<\/tr>/g)].find(([html]) => html.includes(ekran.etykieta));
    expect(wiersz?.[0]).toMatch(new RegExp(`value="sprzedaz:${klucz}"\\s+checked`));
    expect(wiersz?.[0]).toMatch(new RegExp(`value="produkcja:${klucz}"(?!\\s+checked)`));

    const konta = await post(app, `/ustawienia/konta/${id}/uprawnienia`, admin, { ekran: klucz });
    expect(konta.statusCode).toBe(400);
    const formularz = konta.body.match(/<form[^>]*action="[^"]+\/uprawnienia"[^>]*>[\s\S]*?<\/form>/)?.[0];
    expect(formularz).toMatch(new RegExp(`name="ekran" value="${klucz}"\\s+checked`));

    const nowe = await post(app, '/ustawienia/konta/nowe', admin, {
      login: 'sprzedawca',
      imie: 'Sprzedawca',
      haslo: 'haslo-testowe',
      rola: 'sprzedaz',
    });
    expect(nowe.statusCode).toBe(302);
    expect(kontoPoLoginie(db, 'sprzedawca')?.uprawnienia.has(klucz)).toBe(true);
    const dostep = await get(app, href, jako(db, 'sprzedawca'));
    expect(dostep.statusCode).toBe(200);
    const wynik = dostep.json();
    expect(wynik.liczbaEkranow).toBe(17);
    expect(wynik.administrator).toHaveLength(17);
    expect(wynik.administrator).toContain(klucz);
    expect(wynik.sprzedaz).toContain(klucz);
    expect(wynik.produkcja).not.toContain(klucz);
    expect(wynik.aktywna).toBe(href);

    zalozKonto(db, { login: 'pakowacz', imie: 'Pakowacz', haslo: 'haslo', rola: 'produkcja' });
    expect((await get(app, href, jako(db, 'pakowacz'))).statusCode).toBe(403);
  });

  it('odmawia bez rejestracji ekranu mimo zachowanego klucza na koncie', async () => {
    const wylaczona = await uruchom(false);
    const { db } = wylaczona;
    zalozKonto(db, { login: 'handlowiec', imie: 'Handlowiec', haslo: 'haslo', rola: 'sprzedaz' });
    const wlaczona = await uruchom(true, db);
    const konto = jako(db, 'handlowiec');

    expect((await get(wylaczona.app, href, konto)).statusCode).toBe(403);
    expect(kontoPoLoginie(db, 'handlowiec')?.uprawnienia.has(klucz)).toBe(true);
    expect((await get(wlaczona.app, href, konto)).statusCode).toBe(200);
  });

  it('odmawia kontu serwisowemu trasy spoza rejestru także przed założeniem administratora', async () => {
    const wylaczona = await uruchom(false);
    const wlaczona = await uruchom(true);
    const authorization = `Basic ${Buffer.from(`${env.OMS_USER}:${env.OMS_PASS}`).toString('base64')}`;

    expect((await get(wylaczona.app, href, { authorization })).statusCode).toBe(403);
    expect((await get(wlaczona.app, href, { authorization })).statusCode).toBe(200);
  });

  it('edycja macierzy bez modułu zachowuje uprawnienie do jego ponownego włączenia', async () => {
    const { db, app: wlaczona } = await uruchom(true);
    zalozKonto(db, { login: 'opiekun', imie: 'Opiekun', haslo: 'haslo', rola: 'administrator', admin: true });
    const admin = jako(db, 'opiekun');
    const { app: wylaczona } = await uruchom(false, db);
    const macierz = await get(wylaczona, '/ustawienia/role', admin);
    expect(macierz.statusCode).toBe(200);
    const wierszeBezModulu = macierz.body.match(/<tbody>[\s\S]*?<\/tbody>/)?.[0];
    expect(wierszeBezModulu).toContain('value="sprzedaz:zamowienia"');
    expect(wierszeBezModulu).not.toContain(`value="sprzedaz:${klucz}"`);
    const odcisk = macierz.body.match(/name="odcisk" value="([^"]+)"/)?.[1];

    const zapis = await post(wylaczona, '/ustawienia/role', admin, {
      odcisk,
      rola: 'sprzedaz',
      uprawnienie: 'sprzedaz:zamowienia',
    });
    expect(zapis.statusCode).toBe(302);
    const rolePoWlaczeniu = await get(wlaczona, '/ustawienia/role', admin);
    const wierszeZModulem = rolePoWlaczeniu.body.match(/<tbody>[\s\S]*?<\/tbody>/)?.[0];
    expect(wierszeZModulem).toMatch(new RegExp(`value="sprzedaz:${klucz}"\\s+checked`));
  });

  it.each(['zamowienia', 'api', 'otwarte', 'kazdy'])(
    'zatrzymuje start, gdy klucz %s jest już przypisany w rdzeniu',
    (zajetyKlucz) => {
      expect(() => sprawdzKonfiguracjeModulow([{ ...modul, ekrany: [{ ...ekran, klucz: zajetyKlucz }] }], env)).toThrow(
        new RegExp(`ekran.*${zajetyKlucz}`, 'i'),
      );
    },
  );

  it('zatrzymuje start, gdy dwa moduły deklarują ten sam ekran', async () => {
    const moduly = [...modulyDla(env), modul, { ...modul, nazwa: 'drugi-modul' }];
    await expect(zbudujAplikacje({ moduly, env, db: baza() })).rejects.toThrow(new RegExp(`ekran.*${klucz}`, 'i'));
  });
});
