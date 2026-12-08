import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { modulyDla } from '../../../src/moduly/lista.ts';
import { modulMagazyn } from '../../../src/moduly/magazyn/modul.ts';
import { ENV_DEMO } from '../../../scripts/demo-dane.mjs';
import { migracjaSzablonowOpisow } from '../../../src/moduly/magazyn/migracje/0009-szablony-opisow.ts';

// Migracja magazyn/0009: tabela szablonów opisów Allegro, wyłącznie dokładanie.

const T0 = '2026-12-01T10:00:00.000Z';
const TERAZ = () => new Date(T0);

const katalogi = [];
const bazy = [];
afterEach(() => {
  for (const db of bazy.splice(0)) if (db.isOpen) db.close();
  for (const k of katalogi.splice(0)) rmSync(k, { recursive: true, force: true });
});

function nowyPlik() {
  const k = mkdtempSync(join(tmpdir(), 'oms-szablony-opisow-'));
  katalogi.push(k);
  return join(k, 'oms.sqlite');
}
const otworz = (plik, moduly) => {
  const db = openOmsDb(plik, { moduly, teraz: TERAZ });
  bazy.push(db);
  return db;
};
const bezSzablonow = (moduly) =>
  moduly.map((m) => (m.nazwa === 'magazyn' ? { ...m, migracje: m.migracje.filter((x) => x.numer !== 9) } : m));
const kolumny = (db) =>
  db
    .prepare('PRAGMA table_info(szablony_opisow)')
    .all()
    .map((k) => ({ nazwa: k.name, typ: k.type, wymagana: k.notnull === 1, domyslna: k.dflt_value, pk: k.pk }));
const maTabele = (db) =>
  db.prepare("SELECT 1 AS jest FROM sqlite_master WHERE type = 'table' AND name = 'szablony_opisow'").get() !==
  undefined;

const OCZEKIWANE_KOLUMNY = [
  { nazwa: 'id', typ: 'INTEGER', wymagana: false, domyslna: null, pk: 1 },
  { nazwa: 'nazwa', typ: 'TEXT', wymagana: true, domyslna: null, pk: 0 },
  { nazwa: 'opis_krotki', typ: 'TEXT', wymagana: true, domyslna: "''", pk: 0 },
  { nazwa: 'sekcje_json', typ: 'TEXT', wymagana: true, domyslna: null, pk: 0 },
  { nazwa: 'utworzyl', typ: 'TEXT', wymagana: false, domyslna: null, pk: 0 },
  { nazwa: 'utworzono_at', typ: 'TEXT', wymagana: true, domyslna: null, pk: 0 },
  { nazwa: 'zmienil', typ: 'TEXT', wymagana: false, domyslna: null, pk: 0 },
  { nazwa: 'zmieniono_at', typ: 'TEXT', wymagana: true, domyslna: null, pk: 0 },
];

describe('migracja szablonów opisów (magazyn/0009)', () => {
  it('moduł magazynu niesie migrację numer 9 jako ostatnią', () => {
    expect(migracjaSzablonowOpisow.numer).toBe(9);
    expect(modulMagazyn.migracje.at(-1)).toBe(migracjaSzablonowOpisow);
  });

  it('czysta baza: tabela szablony_opisow z kolumnami ze specyfikacji', () => {
    const db = otworz(':memory:', modulyDla(ENV_DEMO));
    expect(kolumny(db)).toEqual(OCZEKIWANE_KOLUMNY);
    const autoinkrement = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'szablony_opisow'").get();
    expect(autoinkrement.sql).toMatch(/AUTOINCREMENT/);
  });

  it('istniejąca baza bez 0009: po aktualizacji tabela dochodzi, dane kart zostają bez zmian', () => {
    const plik = nowyPlik();
    let db = otworz(plik, bezSzablonow(modulyDla(ENV_DEMO)));
    expect(maTabele(db)).toBe(false);
    db.prepare('INSERT INTO karty_produktow (id, sku, nazwa, utworzony_at, zmieniony_at) VALUES (?, ?, ?, ?, ?)').run(
      701,
      'LMP-701',
      'Lampa Półcień stojąca',
      T0,
      T0,
    );
    const przed = db.prepare('SELECT * FROM karty_produktow ORDER BY id').all();
    db.close();

    db = otworz(plik, modulyDla(ENV_DEMO));
    expect(kolumny(db)).toEqual(OCZEKIWANE_KOLUMNY);
    expect(db.prepare('SELECT * FROM karty_produktow ORDER BY id').all()).toEqual(przed);
    db.close();

    // Ponowne otwarcie tej samej wersji nie rusza tabeli.
    db = otworz(plik, modulyDla(ENV_DEMO));
    expect(kolumny(db)).toEqual(OCZEKIWANE_KOLUMNY);
  });

  it('dwukrotne wykonanie migracji nie rzuca i nie gubi wierszy', () => {
    const db = otworz(':memory:', modulyDla(ENV_DEMO));
    db.prepare(
      `INSERT INTO szablony_opisow (nazwa, sekcje_json, utworzono_at, zmieniono_at) VALUES ('Lampa stołowa', '[]', ?, ?)`,
    ).run(T0, T0);
    expect(() => {
      migracjaSzablonowOpisow.wykonaj(db);
      migracjaSzablonowOpisow.wykonaj(db);
    }).not.toThrow();
    expect(db.prepare('SELECT nazwa, opis_krotki FROM szablony_opisow').all()).toEqual([
      { nazwa: 'Lampa stołowa', opis_krotki: '' },
    ]);
  });
});
