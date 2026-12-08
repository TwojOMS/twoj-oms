import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { zbudujAplikacje } from '../../../src/core/aplikacja.ts';
import { otworzBaze } from '../../../src/core/baza.ts';
import type { ModulOms, PozycjaMenu, PozycjaUstawien } from '../../../src/core/kontrakty.ts';
import { ustawUprawnienia, zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { podmenuUstawien } from '../../../src/domena/podmenu-ustawien.js';
import { modulyDla } from '../../../src/moduly/lista.ts';
import { jako } from '../../pomoc/panel-konta-testowe.js';

const env = { OMS_USER: 'serwis-testowy', OMS_PASS: 'haslo-testowe', OMS_PROFORMY_KATALOG: import.meta.dirname };
const klucz = 'sonda-hakow';
const href = '/sonda-hakow';
const ustawienia = {
  klucz,
  href: '/ustawienia/sonda-hakow',
  etykieta: 'Ustawienia sondy',
  grupa: 'sprzedaz',
  tylkoAdmin: true,
} satisfies PozycjaUstawien;

function modulTestowy(licznik: NonNullable<PozycjaMenu['licznik']>, nazwa = klucz): ModulOms {
  return {
    nazwa,
    wersja: '1.0.0',
    wymaga: [],
    konfiguracja: () => ({}),
    migracje: [],
    uprawnienia: [],
    ekrany: [{ klucz, href, etykieta: 'Sonda', prefiksy: [href], role: ['administrator'] }],
    menu: [{ etykieta: 'Sonda', adres: href, uprawnienie: klucz, dzial: 'sprzedaz', kolejnosc: 45, licznik }],
    ustawienia: [ustawienia],
    zbuduj: () => ({
      trasy: (app) =>
        app.get(ustawienia.href, async () => ({ podmenu: podmenuUstawien(ustawienia.href, { admin: true }) })),
    }),
  };
}

const sprzatanie: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const posprzataj of sprzatanie.splice(0).reverse()) await posprzataj();
});

async function uruchom(modul?: ModulOms) {
  const db = otworzBaze(':memory:');
  sprzatanie.push(() => db.close());
  const log = vi.fn();
  const { app } = await zbudujAplikacje({ db, env, moduly: [...modulyDla(env), ...(modul ? [modul] : [])], log });
  sprzatanie.push(() => app.close());
  zalozKonto(db, { login: 'opiekun', imie: 'Opiekun', haslo: 'haslo', rola: 'administrator', admin: true });
  const pakowacz = zalozKonto(db, { login: 'pakowacz', imie: 'Pakowacz', haslo: 'haslo', rola: 'produkcja' });
  ustawUprawnienia(db, pakowacz, ['ustawienia']);
  return { app, log, admin: jako(db, 'opiekun'), pracownik: jako(db, 'pakowacz') };
}

const kolumnaUstawien = (html: string) => html.match(/<aside class="oms-settings-column[^>]*>[\s\S]*?<\/aside>/)?.[0];
function linkSondy(html: string) {
  const menu = html.match(/<div class="oms-menu-desktop">[\s\S]*?<\/nav>/)?.[0];
  return menu?.match(/<a href="\/sonda-hakow"[^>]*>[\s\S]*?<\/a>/)?.[0];
}

describe('haki modułów w panelu', () => {
  it('dodaje pozycję do podmenu i nawigacji Ustawień uprawnionego konta', async () => {
    const { app, admin, pracownik } = await uruchom(modulTestowy(() => 0));
    const { app: wylaczona, admin: adminBezModulu } = await uruchom();
    const sonda = await app.inject({ url: ustawienia.href, headers: admin });
    expect(sonda.statusCode).toBe(200);
    const widok = await app.inject({ url: '/ustawienia/statusy', headers: admin });
    expect(widok.statusCode).toBe(200);
    const ograniczony = await app.inject({ url: '/ustawienia/statusy', headers: pracownik });
    expect(ograniczony.statusCode).toBe(200);
    const bezModulu = await wylaczona.inject({ url: '/ustawienia/statusy', headers: adminBezModulu });
    expect(bezModulu.statusCode).toBe(200);
    expect(sonda.json().podmenu).toContainEqual(expect.objectContaining({ href: ustawienia.href, aktywna: true }));
    expect(kolumnaUstawien(widok.body)).toContain(`href="${ustawienia.href}">${ustawienia.etykieta}</a>`);
    expect(kolumnaUstawien(ograniczony.body)).not.toContain(ustawienia.href);
    expect(kolumnaUstawien(bezModulu.body)).not.toContain(ustawienia.href);
  });

  it('pokazuje plakietkę z wynikiem dla widocznej pozycji i pomija licznik ukrytej pozycji', async () => {
    const licznik = vi.fn<NonNullable<PozycjaMenu['licznik']>>(({ konto }) => (konto?.admin ? 3 : 0));
    const { app, admin, pracownik } = await uruchom(modulTestowy(licznik));
    const widok = await app.inject({ url: '/ustawienia/statusy', headers: admin });
    expect(widok.statusCode).toBe(200);
    expect(linkSondy(widok.body)).toMatch(/<span class="licznik[^>]*>3<\/span>/);
    expect(licznik).toHaveBeenCalledTimes(1);
    const ograniczony = await app.inject({ url: '/ustawienia/statusy', headers: pracownik });
    expect(ograniczony.statusCode).toBe(200);
    expect(linkSondy(ograniczony.body)).toBeUndefined();
    expect(licznik).toHaveBeenCalledTimes(1);
  });

  it('po awarii licznika renderuje stronę bez plakietki i zapisuje błąd', async () => {
    const { app, log, admin } = await uruchom(
      modulTestowy(() => {
        throw new Error('testowa awaria licznika');
      }),
    );
    const widok = await app.inject({ url: '/ustawienia/statusy', headers: admin });
    expect(widok.statusCode).toBe(200);
    expect(linkSondy(widok.body)).toContain('Sonda');
    expect(linkSondy(widok.body)).not.toContain('class="licznik');
    expect(log.mock.calls.flat().join(' ')).toContain('testowa awaria licznika');
  });
});

describe('zasoby statyczne modułu', () => {
  function przygotujZasoby() {
    const nazwa = `sonda-zasobow-${randomBytes(4).toString('hex')}`;
    const katalog = join(import.meta.dirname, '../../../src/moduly', nazwa);
    mkdirSync(katalog);
    sprzatanie.push(() => rmSync(katalog, { recursive: true, force: true }));
    mkdirSync(join(katalog, 'zasoby'));
    writeFileSync(join(katalog, 'zasoby/x.css'), '.sonda { color: red; }');
    writeFileSync(join(katalog, 'modul.ts'), 'export const sonda = true;');
    return { nazwa, adres: `/moduly/${nazwa}` };
  }

  it('serwuje arkusz załadowanego modułu z tym samym cache co public', async () => {
    const { nazwa, adres } = przygotujZasoby();
    const { app } = await uruchom(modulTestowy(() => 0, nazwa));
    const zasob = await app.inject(`${adres}/x.css`);
    const publiczny = await app.inject('/public/oms-design.css');
    expect(zasob.statusCode).toBe(200);
    expect(zasob.body).toBe('.sonda { color: red; }');
    expect(zasob.headers['content-type']).toContain('text/css');
    expect(zasob.headers['cache-control']).toBe(publiczny.headers['cache-control']);
    expect(zasob.headers.etag).toBeDefined();
  });

  it('zwraca 404 dla ścieżki wychodzącej poza zasoby', async () => {
    const { nazwa, adres } = przygotujZasoby();
    const { app } = await uruchom(modulTestowy(() => 0, nazwa));
    // Para kontrolna: ten sam serwer oddaje plik leżący w zasobach.
    expect((await app.inject(`${adres}/x.css`)).statusCode).toBe(200);
    // Zakodowany ukośnik przechodzi przez URL bez normalizacji, router dekoduje go do „../modul.ts”.
    expect((await app.inject(`${adres}/..%2Fmodul.ts`)).statusCode).toBe(404);
    // Dosłowne „..” normalizuje już inject (URL), więc wysyłamy je prawdziwym klientem HTTP, który ścieżki nie rusza.
    await app.listen({ port: 0, host: '127.0.0.1' });
    const gniazdo = app.server.address();
    if (!gniazdo || typeof gniazdo === 'string') throw new Error('serwer testowy bez portu TCP');
    const { port } = gniazdo;
    const status = await new Promise<number | undefined>((gotowe, blad) =>
      get({ host: '127.0.0.1', port, path: `${adres}/../modul.ts` }, (res) => {
        res.resume();
        gotowe(res.statusCode);
      }).on('error', blad),
    );
    expect(status).toBe(404);
  });

  it('nie otwiera bez logowania innej trasy pod adresem zasobów modułu', async () => {
    const { nazwa, adres } = przygotujZasoby();
    const modul = modulTestowy(() => 0, nazwa);
    const { app } = await uruchom({
      ...modul,
      zbuduj: () => ({ trasy: (a) => a.get(`${adres}/tajne`, async () => 'tajne') }),
    });
    // Para kontrolna: arkusz jest otwarty bez logowania.
    expect((await app.inject(`${adres}/x.css`)).statusCode).toBe(200);
    const tajne = await app.inject({ url: `${adres}/tajne`, headers: { accept: 'text/html' } });
    expect(tajne.statusCode).not.toBe(200);
    expect(tajne.body).not.toBe('tajne');
  });

  it('zwraca 404 dla istniejącego arkusza modułu bez jego manifestu', async () => {
    const { adres } = przygotujZasoby();
    const { app } = await uruchom();
    expect((await app.inject(`${adres}/x.css`)).statusCode).toBe(404);
  });
});
