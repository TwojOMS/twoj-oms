import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openOmsDb } from '../../pomoc/testowe-dane-miesieczne.js';
import { ustawGranice } from '../../../src/oms/db/granice.js';
import { KANALY } from '../../pomoc/przykladowe-dane-raportow.js';
import { regulyRaportowFixture } from '../../pomoc/testowe-reguly-raportow.js';
import { sprzedazWOkresie, zwrotyWOkresie } from '../../../src/domena/sprzedaz-okresu.js';
import { wczytajSzewHistorii, odmowaHistoriiBezModulu } from '../../../src/domena/szew-historii.js';
import { createRequire } from 'node:module';

// Kontrakt szwu historii sprzedaży, strona RDZENIA: brak modułu historii (`historia: null`) daje pusty
// strumień historii i NIE zmienia ani jednej liczby sprzedaży z OMS-u. Test nie importuje modułu historii,
// więc działa także w drzewie, które go nie ma.

let db;
let n = 0;

beforeEach(() => {
  db = openOmsDb(':memory:');
  for (const k of KANALY) ustawGranice(db, k, '2026-07-02', 'test', null);
});

const wOms = (utworzone, kwota, sklep = 'swietlik', klient = null) => {
  n += 1;
  db.prepare(
    'INSERT INTO zamowienia (sklep, zrodlo_id, numer, kwota_brutto, utworzone_at, indywidualne, klient_json)' +
      ' VALUES (?,?,?,?,?,0,?)',
  ).run(sklep, n, `O${n}`, kwota, utworzone, klient ? JSON.stringify(klient) : null);
};

describe('szew historii — bez modułu liczby OMS-u są te same', () => {
  it('sprzedaż i zwroty z modułem i bez modułu: identyczne wiersze', () => {
    wOms('2026-07-03 12:00:00', '250.00');
    wOms('2026-07-15 09:00:00', '99.99', 'reczne');
    wOms('2026-08-01 10:00:00', '10.00', 'swietlik', { email: 'a@example.org' });
    const zakres = { od: '2026-06-01', do: '2026-08-31' };
    const z = sprzedazWOkresie(db, zakres, regulyRaportowFixture);
    const bez = sprzedazWOkresie(db, zakres, { ...regulyRaportowFixture, historia: null });
    expect(z.length).toBe(3);
    expect(bez).toEqual(z);
    expect(zwrotyWOkresie(db, zakres, { ...regulyRaportowFixture, historia: null })).toEqual(
      zwrotyWOkresie(db, zakres, regulyRaportowFixture),
    );
  });

  it('bez modułu dzień przed granicą nie dostaje sprzedaży z OMS-u (granica zostaje w rdzeniu)', () => {
    wOms('2026-07-02 12:00:00', '100.00');
    const bez = sprzedazWOkresie(
      db,
      { od: '2026-07-01', do: '2026-07-31' },
      { ...regulyRaportowFixture, historia: null },
    );
    expect(bez).toEqual([]);
  });

  it('bez modułu kanał bez granicy dalej przerywa raport', () => {
    db.prepare("DELETE FROM granice_historii WHERE kanal = 'SWIETLIK_PL'").run();
    wOms('2026-07-03 12:00:00', '100.00');
    expect(() =>
      sprzedazWOkresie(db, { od: '2026-07-01', do: '2026-07-31' }, { ...regulyRaportowFixture, historia: null }),
    ).toThrow(/granica historii dla kanału SWIETLIK_PL/);
  });
});

describe('wczytajSzewHistorii', () => {
  it('brak pliku szwu = null; plik z błędem przerywa start', async () => {
    const k = mkdtempSync(join(tmpdir(), 'szew-historii-'));
    try {
      expect(await wczytajSzewHistorii(pathToFileURL(join(k, 'szew.js')))).toBeNull();
      writeFileSync(join(k, 'szew.js'), "import './brak-pliku.js';\nexport const szewHistorii = {};\n");
      await expect(wczytajSzewHistorii(pathToFileURL(join(k, 'szew.js')))).rejects.toThrow(/brak-pliku/);
      writeFileSync(join(k, 'bez-eksportu.js'), 'export const cos = 1;\n');
      await expect(wczytajSzewHistorii(pathToFileURL(join(k, 'bez-eksportu.js')))).rejects.toThrow(/bez eksportu/);
      writeFileSync(join(k, 'ok.js'), 'export const szewHistorii = { znacznik: 1 };\n');
      expect(await wczytajSzewHistorii(pathToFileURL(join(k, 'ok.js')))).toEqual({ znacznik: 1 });
    } finally {
      rmSync(k, { recursive: true, force: true });
    }
  });
});

describe('odmowaHistoriiBezModulu', () => {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  it('baza z wierszami historii i drzewo bez modułu: odmowa dla operatora; bez tabeli albo pusta tabela: nic', () => {
    const db = new DatabaseSync(':memory:');
    expect(() => odmowaHistoriiBezModulu(db)).not.toThrow();
    db.exec('CREATE TABLE sprzedaz_historyczna (dzien TEXT)');
    expect(() => odmowaHistoriiBezModulu(db)).not.toThrow();
    db.exec("INSERT INTO sprzedaz_historyczna VALUES ('2020-01-01')");
    let blad;
    try {
      odmowaHistoriiBezModulu(db);
    } catch (e) {
      blad = e;
    }
    expect(blad?.dlaOperatora).toBe(true);
    expect(blad?.message).toMatch(/nie ma modułu historii sprzedaży/);
  });
});
