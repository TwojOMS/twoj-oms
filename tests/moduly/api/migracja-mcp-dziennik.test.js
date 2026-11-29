import { afterEach, beforeEach, expect, it } from 'vitest';
import { otworzBaze, wykonajMigracje } from '../../../src/core/baza.ts';
import { modulApi } from '../../../src/moduly/api/modul.ts';

let db;
beforeEach(() => {
  db = otworzBaze(':memory:');
});
afterEach(() => db.close());

const dodajWiersz = (db, wynik) =>
  db
    .prepare('INSERT INTO mcp_dziennik (at, narzedzie, wynik, czas_ms, parametry) VALUES (?, ?, ?, ?, ?)')
    .run('2026-11-29T12:00:00.000Z', 'zamowienia_lista', wynik, 12, '[]');

it('rejestruje migrację, tworzy tabelę z indeksem po czasie i zachowuje wpis po ponowieniu', () => {
  expect(wykonajMigracje(db, [modulApi])).toContainEqual(
    expect.objectContaining({ modul: 'api', numer: 1, tryb: 'wykonana' }),
  );
  expect(db.prepare("PRAGMA index_info('idx_mcp_dziennik_at')").all()).toEqual([
    expect.objectContaining({ name: 'at' }),
  ]);
  dodajWiersz(db, 'OK');

  modulApi.migracje.find(({ numer }) => numer === 1).wykonaj(db);
  wykonajMigracje(db, [modulApi]);
  expect(db.prepare('SELECT wynik FROM mcp_dziennik').all()).toEqual([{ wynik: 'OK' }]);
});

it('wymusza jeden z czterech wyników wywołania w bazie', () => {
  wykonajMigracje(db, [modulApi]);
  for (const wynik of ['OK', 'BLAD_ARGUMENTU', 'BLAD', 'ZA_DUZY']) dodajWiersz(db, wynik);
  expect(() => dodajWiersz(db, 'INNY')).toThrow(/CHECK constraint failed/);
});
