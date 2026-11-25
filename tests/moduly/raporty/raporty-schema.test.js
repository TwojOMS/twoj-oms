import { describe, it, expect, beforeEach } from 'vitest';
import { openOmsDb } from '../../pomoc/testowe-dane-miesieczne.js';

let db;
beforeEach(() => {
  db = openOmsDb(':memory:');
});

const kolumny = (t) =>
  db
    .prepare(`PRAGMA table_info(${t})`)
    .all()
    .map((k) => k.name);

describe('tabele raportow', () => {
  it('granice_historii trzyma jeden wiersz na kanal', () => {
    expect(kolumny('granice_historii')).toEqual(expect.arrayContaining(['kanal', 'do_dnia', 'zrodlo', 'uwaga']));
  });

  it('dane_miesieczne rozbijaja ZUS na skladniki, bo maja znaczenie podatkowe', () => {
    expect(kolumny('dane_miesieczne')).toEqual(
      expect.arrayContaining([
        'miesiac',
        'zus_spoleczne',
        'zus_zdrowotna',
        'zus_fundusz_pracy',
        'zus_razem',
        'pit5_zaplacony',
        'vat7_zaplacony',
        'kpir_przychod',
        'kpir_koszty',
        'zwroty_brutto',
      ]),
    );
  });
});
