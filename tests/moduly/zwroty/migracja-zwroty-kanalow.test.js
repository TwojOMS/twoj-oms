import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { wykonajMigracje } from '../../../src/core/baza.ts';
import { modulyDla } from '../../../src/moduly/lista.ts';
import { modulZwroty } from '../../../src/moduly/zwroty/modul.ts';
import { ENV_DEMO } from '../../../scripts/demo-dane.mjs';
import { zapiszZamowienie } from '../../../src/oms/db/zamowienia.js';
import { dodajZwrot } from '../../../src/oms/db/zwroty.js';
import { migracjaZwrotowKanalow } from '../../../src/moduly/zwroty/migracje/0001-zwroty-kanalow.ts';

// Migracja zwroty/0001: zgłoszenia zwrotów z kanałów, kursory odczytu, zlecenia zwrotu pieniędzy, rabaty
// transakcyjne i przyjęcia towaru. Wyłącznie nowe tabele — tabela `zwroty` i jej wiersze zostają bez zmian.

const T0 = '2026-12-09T10:00:00.000Z';
const TERAZ = () => new Date(T0);
const NOWE_TABELE = [
  'zwroty_kanalu',
  'zwroty_kanalu_zdarzenia',
  'zwroty_kursory',
  'zwroty_pieniedzy',
  'zwroty_rabaty',
  'zwroty_przyjecia',
];

const katalogi = [];
const bazy = [];
afterEach(() => {
  for (const db of bazy.splice(0)) if (db.isOpen) db.close();
  for (const k of katalogi.splice(0)) rmSync(k, { recursive: true, force: true });
});

function nowyPlik() {
  const k = mkdtempSync(join(tmpdir(), 'oms-zwroty-kanalow-'));
  katalogi.push(k);
  return join(k, 'oms.sqlite');
}
const otworz = (plik, moduly = modulyDla(ENV_DEMO)) => {
  const db = openOmsDb(plik, { moduly, teraz: TERAZ });
  bazy.push(db);
  return db;
};
const bezMigracji = (moduly) =>
  moduly.map((m) => (m.nazwa === 'zwroty' ? { ...m, migracje: m.migracje.filter((x) => x.numer !== 1) } : m));
const kolumny = (db, tabela) =>
  db
    .prepare(`PRAGMA table_info(${tabela})`)
    .all()
    .map((k) => [k.name, k.type, k.notnull ? 'NOT NULL' : 'NULL', k.pk ? 'PK' : ''].join(' ').trim());
const kluczeObce = (db, tabela) =>
  db
    .prepare(`PRAGMA foreign_key_list(${tabela})`)
    .all()
    .map((k) => `${k.from} → ${k.table}(${k.to}) ${k.on_delete}`)
    .sort();
const unikalne = (db, tabela) =>
  db
    .prepare(`PRAGMA index_list(${tabela})`)
    .all()
    .filter((i) => i.unique && i.origin !== 'pk')
    .map((i) =>
      db
        .prepare(`PRAGMA index_info(${JSON.stringify(i.name)})`)
        .all()
        .map((c) => c.name)
        .join(','),
    )
    .sort();
const indeksy = (db) =>
  db
    .prepare(
      `SELECT tbl_name || ': ' || name AS i FROM sqlite_master
       WHERE type = 'index' AND sql IS NOT NULL AND tbl_name IN (${NOWE_TABELE.map(() => '?').join(',')})
       ORDER BY tbl_name, name`,
    )
    .all(...NOWE_TABELE)
    .map((w) => w.i);
const maTabele = (db, nazwa) =>
  db.prepare("SELECT 1 AS j FROM sqlite_master WHERE type = 'table' AND name = ?").get(nazwa) !== undefined;
const schemat = (db) =>
  db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();

const zamowienie = (db, zrodloId) =>
  zapiszZamowienie(
    db,
    'allegro',
    {
      zrodlo_id: zrodloId,
      numer: String(zrodloId),
      klient: { email: 'kupujacy@example.com' },
      dostawa: { city: 'Lublin' },
      metoda_wysylki: 'dpd',
      kwota_pobrania: null,
      chce_fakture: 0,
      nip: null,
      kwota_brutto: '189.00',
      status_woo: 'processing',
      oplacone_at: null,
      anulowane: 0,
      utworzone_at: '2026-11-20T09:00:00',
      pozycje: [],
    },
    {},
  );

const zgloszenie = (db, nad = {}) => {
  const w = {
    kanal: 'allegro',
    zewnetrzne_id: 'zw-0001',
    zamowienie_id: null,
    zewnetrzne_zamowienie_id: '3f1c9a5e-0000-4000-8000-000000000001',
    status_kanalu: 'CREATED',
    status: 'zgloszony',
    utworzono_w_kanale_at: '2026-12-01T08:00:00.000Z',
    pozycje_json: '[]',
    zwrot_id: null,
    pobrano_at: T0,
    aktualizacja_at: T0,
    ...nad,
  };
  const pola = Object.keys(w);
  return db
    .prepare(
      `INSERT INTO zwroty_kanalu (${pola.join(', ')}) VALUES (${pola.map(() => '?').join(', ')})
       ON CONFLICT (kanal, zewnetrzne_id) DO UPDATE SET status_kanalu = excluded.status_kanalu,
         status = excluded.status, aktualizacja_at = excluded.aktualizacja_at
       RETURNING id`,
    )
    .get(...pola.map((p) => w[p])).id;
};

describe('migracja zwrotów z kanałów (zwroty/0001)', () => {
  it('moduł zwrotów niesie migrację numer 1', () => {
    expect(migracjaZwrotowKanalow).toMatchObject({ numer: 1, nazwa: 'zwroty z kanałów' });
    expect(modulZwroty.migracje).toEqual([migracjaZwrotowKanalow]);
  });

  it('czysta baza: sześć tabel z kolumnami, kluczami i indeksami ze specyfikacji', () => {
    const db = otworz(':memory:');
    expect(kolumny(db, 'zwroty_kanalu')).toEqual([
      'id INTEGER NULL PK',
      'kanal TEXT NOT NULL',
      'zewnetrzne_id TEXT NOT NULL',
      'zamowienie_id INTEGER NULL',
      'zewnetrzne_zamowienie_id TEXT NOT NULL',
      'numer_referencyjny TEXT NULL',
      'status_kanalu TEXT NOT NULL',
      'status TEXT NOT NULL',
      'utworzono_w_kanale_at TEXT NOT NULL',
      'zmieniono_w_kanale_at TEXT NULL',
      'doreczono_at TEXT NULL',
      'przewoznik TEXT NULL',
      'numer_nadania TEXT NULL',
      'powod TEXT NULL',
      'komentarz_kupujacego TEXT NULL',
      'pozycje_json TEXT NOT NULL',
      'zwrot_id INTEGER NULL',
      'pobrano_at TEXT NOT NULL',
      'aktualizacja_at TEXT NOT NULL',
    ]);
    expect(kolumny(db, 'zwroty_kanalu_zdarzenia')).toEqual([
      'id INTEGER NULL PK',
      'zwrot_kanalu_id INTEGER NOT NULL',
      'status_kanalu TEXT NOT NULL',
      'zaobserwowano_at TEXT NOT NULL',
    ]);
    expect(kolumny(db, 'zwroty_kursory')).toEqual([
      'kanal TEXT NULL PK',
      'zmienione_od TEXT NULL',
      'ostatni_przebieg_at TEXT NULL',
      'ostatni_blad TEXT NULL',
    ]);
    expect(kolumny(db, 'zwroty_pieniedzy')).toEqual([
      'id INTEGER NULL PK',
      'zwrot_id INTEGER NOT NULL',
      'kanal TEXT NOT NULL',
      'payment_id TEXT NOT NULL',
      'order_id TEXT NOT NULL',
      'command_id TEXT NOT NULL',
      'ladunek_json TEXT NOT NULL',
      'kwota_gr INTEGER NOT NULL',
      'powod TEXT NOT NULL',
      'status TEXT NOT NULL',
      'allegro_id TEXT NULL',
      'komunikat TEXT NULL',
      'zlecono_at TEXT NOT NULL',
      'wyslano_at TEXT NULL',
      'zakonczono_at TEXT NULL',
      'kto TEXT NOT NULL',
    ]);
    expect(kolumny(db, 'zwroty_rabaty')).toEqual([
      'id INTEGER NULL PK',
      'kanal TEXT NOT NULL',
      'zewnetrzne_id TEXT NOT NULL',
      'zamowienie_id INTEGER NULL',
      'line_item_id TEXT NOT NULL',
      'offer_id TEXT NULL',
      'ilosc INTEGER NOT NULL',
      'kwota_gr INTEGER NOT NULL',
      'status TEXT NOT NULL',
      'typ TEXT NOT NULL',
      'utworzono_w_kanale_at TEXT NOT NULL',
    ]);
    expect(kolumny(db, 'zwroty_przyjecia')).toEqual([
      'id INTEGER NULL PK',
      'zwrot_id INTEGER NOT NULL',
      'klucz_pozycji TEXT NOT NULL',
      'ilosc INTEGER NOT NULL',
      'ocena TEXT NOT NULL',
      'ruch_id INTEGER NULL',
      'zdarzenie TEXT NOT NULL',
      'kto TEXT NOT NULL',
      'at TEXT NOT NULL',
    ]);

    expect(kluczeObce(db, 'zwroty_kanalu')).toEqual([
      'zamowienie_id → zamowienia(id) SET NULL',
      'zwrot_id → zwroty(id) SET NULL',
    ]);
    expect(kluczeObce(db, 'zwroty_kanalu_zdarzenia')).toEqual(['zwrot_kanalu_id → zwroty_kanalu(id) CASCADE']);
    // Zlecenie pieniędzy i przyjęcie towaru blokują usunięcie zwrotu (bez ON DELETE).
    expect(kluczeObce(db, 'zwroty_pieniedzy')).toEqual(['zwrot_id → zwroty(id) NO ACTION']);
    expect(kluczeObce(db, 'zwroty_przyjecia')).toEqual(['zwrot_id → zwroty(id) NO ACTION']);
    expect(kluczeObce(db, 'zwroty_kursory')).toEqual([]);
    expect(kluczeObce(db, 'zwroty_rabaty')).toEqual([]);

    expect(unikalne(db, 'zwroty_kanalu')).toEqual(['kanal,zewnetrzne_id']);
    expect(unikalne(db, 'zwroty_pieniedzy')).toEqual(['command_id']);
    expect(unikalne(db, 'zwroty_rabaty')).toEqual(['kanal,zewnetrzne_id']);
    expect(unikalne(db, 'zwroty_przyjecia')).toEqual(['zdarzenie']);
    expect(indeksy(db)).toEqual([
      'zwroty_kanalu: zwroty_kanalu_status',
      'zwroty_kanalu: zwroty_kanalu_zamowienie',
      'zwroty_kanalu: zwroty_kanalu_zwrot',
      'zwroty_pieniedzy: zwroty_pieniedzy_platnosc',
      'zwroty_pieniedzy: zwroty_pieniedzy_zwrot',
      'zwroty_rabaty: zwroty_rabaty_linia',
    ]);
  });

  it('zgłoszenie jest jedno na (kanał, identyfikator w kanale): drugi zapis aktualizuje, nie dubluje', () => {
    const db = otworz(':memory:');
    const id = zgloszenie(db);
    expect(zgloszenie(db, { status_kanalu: 'IN_TRANSIT', status: 'w_drodze' })).toBe(id);
    // Ten sam identyfikator na drugim koncie to osobne zgłoszenie.
    expect(zgloszenie(db, { kanal: 'allegro-outlet' })).not.toBe(id);
    expect(db.prepare('SELECT kanal, status_kanalu FROM zwroty_kanalu ORDER BY id').all()).toEqual([
      { kanal: 'allegro', status_kanalu: 'IN_TRANSIT' },
      { kanal: 'allegro-outlet', status_kanalu: 'CREATED' },
    ]);
    const wstaw = db.prepare(
      `INSERT INTO zwroty_kanalu (kanal, zewnetrzne_id, zewnetrzne_zamowienie_id, status_kanalu, status,
        utworzono_w_kanale_at, pozycje_json, pobrano_at, aktualizacja_at) VALUES (?, ?, 'z', 'CREATED', 'zgloszony', ?, '[]', ?, ?)`,
    );
    expect(() => wstaw.run('allegro', 'zw-0001', T0, T0, T0)).toThrow(/UNIQUE/);
  });

  it('powiązania: usunięcie zwrotu odpina zgłoszenie, usunięcie zgłoszenia zabiera jego zdarzenia', () => {
    const db = otworz(':memory:');
    const zam = zamowienie(db, 5101);
    const zwrot = dodajZwrot(db, zam, { data: '2026-12-05', kwota: '89.00', pozycje: [] });
    const idZgl = zgloszenie(db, { zamowienie_id: zam, zwrot_id: zwrot.id });
    db.prepare(
      'INSERT INTO zwroty_kanalu_zdarzenia (zwrot_kanalu_id, status_kanalu, zaobserwowano_at) VALUES (?, ?, ?)',
    ).run(idZgl, 'CREATED', T0);

    db.prepare('DELETE FROM zwroty WHERE id = ?').run(zwrot.id);
    expect(db.prepare('SELECT zamowienie_id, zwrot_id FROM zwroty_kanalu').get()).toEqual({
      zamowienie_id: zam,
      zwrot_id: null,
    });
    db.prepare('DELETE FROM zwroty_kanalu WHERE id = ?').run(idZgl);
    expect(db.prepare('SELECT COUNT(*) AS n FROM zwroty_kanalu_zdarzenia').get()).toEqual({ n: 0 });
  });

  it('zlecenie zwrotu pieniędzy: jeden commandId raz, zwrot z takim zleceniem nie znika po cichu', () => {
    const db = otworz(':memory:');
    const zam = zamowienie(db, 5102);
    const zwrot = dodajZwrot(db, zam, { data: '2026-12-05', kwota: '89.00', pozycje: [] });
    const zlec = db.prepare(
      `INSERT INTO zwroty_pieniedzy (zwrot_id, kanal, payment_id, order_id, command_id, ladunek_json, kwota_gr,
        powod, status, zlecono_at, kto) VALUES (?, 'allegro', 'pl-1', 'zam-1', ?, '{}', 8900, 'REFUND', 'zarezerwowany', ?, 'sprzedaz')`,
    );
    zlec.run(zwrot.id, '6d7e0c1a-0000-4000-8000-00000000000a', T0);
    expect(() => zlec.run(zwrot.id, '6d7e0c1a-0000-4000-8000-00000000000a', T0)).toThrow(/UNIQUE/);
    expect(() => db.prepare('DELETE FROM zwroty WHERE id = ?').run(zwrot.id)).toThrow(/FOREIGN KEY/);
  });

  it('istniejąca baza ze zwrotami: tabele dochodzą puste, stare wiersze bez zmian; drugi start bez zmian', () => {
    const plik = nowyPlik();
    let db = otworz(plik, bezMigracji(modulyDla(ENV_DEMO)));
    for (const t of NOWE_TABELE) expect(maTabele(db, t)).toBe(false);
    const zam = zamowienie(db, 5103);
    dodajZwrot(db, zam, {
      data: '2026-11-28',
      kwota: '129.00',
      kwotaDostawy: '14.99',
      powod: 'nie pasuje do wnętrza',
      pozycje: [{ klucz_pozycji: 's88', nazwa: 'Abażur lniany 40 cm', ilosc: 1, kwota: '129.00' }],
    });
    const zwrotyPrzed = db.prepare('SELECT * FROM zwroty ORDER BY id').all();
    const pozycjePrzed = db.prepare('SELECT * FROM zwroty_pozycje ORDER BY id').all();
    db.close();

    db = otworz(plik);
    for (const t of NOWE_TABELE) {
      expect(maTabele(db, t)).toBe(true);
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });
    }
    expect(db.prepare("SELECT nazwa, zastosowana_at FROM migracje WHERE modul = 'zwroty'").all()).toEqual([
      { nazwa: 'zwroty z kanałów', zastosowana_at: T0 },
    ]);
    expect(db.prepare('SELECT * FROM zwroty ORDER BY id').all()).toEqual(zwrotyPrzed);
    expect(db.prepare('SELECT * FROM zwroty_pozycje ORDER BY id').all()).toEqual(pozycjePrzed);
    const schematPo = schemat(db);
    db.close();

    db = otworz(plik);
    expect(schemat(db)).toEqual(schematPo);
    expect(wykonajMigracje(db, modulyDla(ENV_DEMO))).toEqual([]);
    expect(db.prepare('SELECT * FROM zwroty ORDER BY id').all()).toEqual(zwrotyPrzed);
    // Ponowne wykonanie samej migracji (np. po ręcznym odtworzeniu wpisu) też niczego nie psuje.
    migracjaZwrotowKanalow.wykonaj(db);
    expect(schemat(db)).toEqual(schematPo);
  });
});
