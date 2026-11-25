import { describe, it, expect, beforeEach } from 'vitest';

import { openOmsDb } from '../../pomoc/testowe-dane-miesieczne.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { ustawGranice } from '../../../src/oms/db/granice.js';
import { KANALY } from '../../pomoc/przykladowe-dane-raportow.js';

const naglowek = { authorization: `Basic ${Buffer.from('adam:x').toString('base64')}` };
const config = { auth: { user: 'adam', pass: 'x' }, klienciZbiorczy: [] };
const BOM = String.fromCharCode(65279);

let db;

beforeEach(() => {
  db = openOmsDb(':memory:');
  for (const k of KANALY) ustawGranice(db, k, '2026-07-02', 'test', null);

  // Zamowienie PANELU po granicy.
  db.prepare(
    'INSERT INTO zamowienia (sklep, zrodlo_id, numer, kwota_brutto, utworzone_at, indywidualne)' +
      " VALUES ('swietlik', 9001, '28500', '123.00', '2026-07-10 12:00:00', 0)",
  ).run();
});

const wejdz = async (url) => {
  const app = buildOmsServer({ db, config });
  const odp = await app.inject({ method: 'GET', url, headers: naglowek });
  await app.close();
  return odp;
};

describe('eksport CSV z raportów', () => {
  it('oddaje plik do pobrania: typ, nazwa z zakresem i BOM dla Excela', async () => {
    const odp = await wejdz('/raporty/eksport.csv?od=2026-06-01&do=2026-06-30');
    expect(odp.statusCode).toBe(200);
    expect(odp.headers['content-type']).toContain('text/csv');
    expect(odp.headers['content-type']).toContain('utf-8');
    expect(odp.headers['content-disposition']).toContain('attachment');
    expect(odp.headers['content-disposition']).toContain('sprzedaz-2026-06-01_2026-06-30.csv');
    // ⚠️ BEZ BOM-u Excel czyta plik jako windows-1250 i „Kanał" staje się „KanaÅ‚".
    expect(odp.body.startsWith(BOM)).toBe(true);
  });

  it('zabezpiecza numer zamówienia przed wykonaniem formuły w arkuszu', async () => {
    db.prepare('UPDATE zamowienia SET numer = ? WHERE zrodlo_id = ?').run('=1+1', 9001);
    const odp = await wejdz('/raporty/eksport.csv?od=2026-07-01&do=2026-07-31');
    expect(odp.statusCode).toBe(200);
    expect(odp.body).toContain(";'=1+1;OMS;");
    expect(odp.body).not.toContain(';=1+1;');
  });

  // ⚠️ TA SAMA REGULA, CO NA EKRANIE: zla data i odwrocony zakres to BLAD, nie pusty plik.
  // Plik z zerem wierszy wyglada jak „nie bylo sprzedazy" i nikt go nie zakwestionuje.
  it('zła data odmawia zamiast oddać pusty plik', async () => {
    const odp = await wejdz('/raporty/eksport.csv?od=2026-02-30&do=2026-06-30');
    expect(odp.statusCode).toBe(400);
  });

  it('odwrócony zakres odmawia', async () => {
    const odp = await wejdz('/raporty/eksport.csv?od=2026-06-30&do=2026-06-01');
    expect(odp.statusCode).toBe(400);
  });

  // Bez przycisku eksport istnieje wylacznie dla tego, kto zna adres — czyli dla nikogo.
  it('ekran ma odnośnik do pobrania z ZACHOWANYM zakresem', async () => {
    const odp = await wejdz('/raporty?od=2026-06-01&do=2026-06-30');
    // Goly `&` w adresie — tak samo, jak buduje odnosniki reszta panelu (faktury.ejs).
    expect(odp.body).toContain('/raporty/eksport.csv?od=2026-06-01&do=2026-06-30');
  });

  it('odnośnik zachowuje też skrót, a nie tylko zakres dat', async () => {
    const odp = await wejdz('/raporty?skrot=poprzedni-miesiac');
    expect(odp.body).toContain('/raporty/eksport.csv?od=');
  });

  it('bez parametrów bierze ten sam skrót, co ekran (bieżący miesiąc)', async () => {
    const odp = await wejdz('/raporty/eksport.csv');
    expect(odp.statusCode).toBe(200);
    expect(odp.headers['content-disposition']).toContain('sprzedaz-');
  });
});
