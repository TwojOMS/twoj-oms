import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { modulMagazyn } from '../../../src/moduly/magazyn/modul.ts';

const AT = '2025-01-01T12:00:00.000Z';
const wpis = { kanal: 'polcien', kartaId: 601, cel: 'produkt:123', kto: 'administrator', at: AT };
let db: DatabaseSync;

beforeEach(() => {
  db = new DatabaseSync(':memory:');
});

afterEach(() => db.close());

function migracjaDziennika() {
  expect(modulMagazyn.migracje).toContainEqual(
    expect.objectContaining({ numer: 8, nazwa: 'dziennik zmian pól w kanałach' }),
  );
  return modulMagazyn.migracje.find(({ numer }) => numer === 8)!;
}

function dodajWpis(pole: string, wynik: string) {
  return db
    .prepare(
      `INSERT INTO zmiany_pol_w_kanalach (karta_id, kanal, cel, pole, kto, at, wynik) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(wpis.kartaId, wpis.kanal, wpis.cel, pole, wpis.kto, AT, wynik);
}

it('migracja magazynu tworzy tabelę dziennika i indeks po karcie i czasie', () => {
  migracjaDziennika().wykonaj(db);

  expect(
    db
      .prepare('PRAGMA table_info(zmiany_pol_w_kanalach)')
      .all()
      .map(({ name }) => name),
  ).toEqual(['id', 'karta_id', 'kanal', 'cel', 'pole', 'stara', 'nowa', 'kto', 'at', 'wynik', 'blad']);
  expect(
    db
      .prepare('PRAGMA index_info(zmiany_pol_w_kanalach_karta)')
      .all()
      .map(({ name }) => name),
  ).toEqual(['karta_id', 'at']);
});

it('dziennik przyjmuje zmiany obsługiwanych pól, w tym wagi, i odrzuca cenę oraz nieznany wynik', () => {
  migracjaDziennika().wykonaj(db);

  for (const pole of ['sku', 'marka', 'producent', 'wymiary', 'waga']) dodajWpis(pole, 'ok');
  dodajWpis('sku', 'blad');
  expect(() => dodajWpis('cena', 'ok')).toThrow(/CHECK/);
  expect(() => dodajWpis('sku', 'nieznany')).toThrow(/CHECK/);
});

it('ponowne wykonanie migracji zachowuje wpis dziennika', () => {
  const migracja = migracjaDziennika();
  migracja.wykonaj(db);
  dodajWpis('sku', 'ok');

  migracja.wykonaj(db);
  migracja.wykonaj(db);

  expect(db.prepare('SELECT pole, wynik FROM zmiany_pol_w_kanalach').all()).toEqual([{ pole: 'sku', wynik: 'ok' }]);
});

it('zapisuje wartości jako tekst lub null i czyta wpisy danej karty od najnowszych', async () => {
  const { zapiszZmianePola, zmianyPolKarty } = await import('../../../src/oms/db/zmiany-pol-w-kanalach.js');
  migracjaDziennika().wykonaj(db);
  const najnowszy = { ...wpis, at: '2025-01-02T12:00:00.000Z' };
  const id = zapiszZmianePola(db, { ...najnowszy, pole: 'waga', stara: null, nowa: 1250, wynik: 'ok' });
  const starszyId = zapiszZmianePola(db, {
    ...wpis,
    pole: 'sku',
    stara: '000123',
    nowa: null,
    wynik: 'blad',
    blad: 'Odrzucono zmianę',
  });
  zapiszZmianePola(db, { ...najnowszy, kartaId: 602, pole: 'marka', stara: null, nowa: 'Lumenka', wynik: 'ok' });

  const wiersze = zmianyPolKarty(db, wpis.kartaId);
  expect(wiersze).toEqual([
    {
      id,
      karta_id: wpis.kartaId,
      kanal: wpis.kanal,
      cel: wpis.cel,
      pole: 'waga',
      stara: null,
      nowa: '1250',
      kto: wpis.kto,
      at: najnowszy.at,
      wynik: 'ok',
      blad: null,
    },
    expect.objectContaining({
      id: starszyId,
      pole: 'sku',
      stara: '000123',
      nowa: null,
      wynik: 'blad',
      blad: 'Odrzucono zmianę',
    }),
  ]);
  expect(zmianyPolKarty(db, wpis.kartaId, 1)).toEqual(wiersze.slice(0, 1));
  expect(zmianyPolKarty(db, 603)).toEqual([]);
});

it('domyślnie zwraca do 50 wpisów, rozstrzygając ten sam czas kolejnością zapisu', async () => {
  const { zmianyPolKarty } = await import('../../../src/oms/db/zmiany-pol-w-kanalach.js');
  migracjaDziennika().wykonaj(db);
  for (let i = 0; i < 51; i += 1) dodajWpis('sku', 'ok');

  const wiersze = zmianyPolKarty(db, wpis.kartaId);
  expect(wiersze).toHaveLength(50);
  expect(wiersze[0].id).toBe(51);
  expect(wiersze[49].id).toBe(2);
});
