import { describe, it, expect, beforeEach } from 'vitest';
import { openOmsDb } from '../../pomoc/testowe-dane-miesieczne.js';
import {
  zapiszDaneMiesiaca,
  daneMiesiaca,
  daneOkresu,
  rozjazdZus,
  miesiaceZDanymi,
} from '../../pomoc/testowe-dane-miesieczne.js';

let db;
beforeEach(() => {
  db = openOmsDb(':memory:');
});

describe('dane miesieczne', () => {
  it('zapisuje i czyta miesiac', () => {
    zapiszDaneMiesiaca(db, '2026-06', {
      zusSpoleczne: '1500.00',
      zusZdrowotna: '800.00',
      zusFunduszPracy: '120.00',
      zusRazem: '2420.00',
      pit5: '700.00',
      vat7: '1500.00',
    });
    expect(daneMiesiaca(db, '2026-06')).toMatchObject({ zus_razem: '2420.00', pit5_zaplacony: '700.00' });
  });

  it('BRAKUJACY MIESIAC JEST WYMIENIONY Z NAZWY, a nie liczony jako zero', () => {
    zapiszDaneMiesiaca(db, '2026-05', { zusRazem: '2040.00' });
    const wynik = daneOkresu(db, ['2026-05', '2026-07']);
    expect(wynik.brakujace).toEqual(['2026-07']);
  });

  it('suma okresu idzie po groszach, nie po napisach', () => {
    zapiszDaneMiesiaca(db, '2026-05', { zusRazem: '2040.00', pit5: '250.00' });
    zapiszDaneMiesiaca(db, '2026-06', { zusRazem: '2420.00', pit5: '700.00' });
    const { suma } = daneOkresu(db, ['2026-05', '2026-06']);
    expect(suma.zusRazemGrosze).toBe(446000);
    expect(suma.pit5Grosze).toBe(95000);
  });

  it('ROZJAZD SKLADNIKOW I PRZELEWU jest widoczny, a nie wygladzony', () => {
    zapiszDaneMiesiaca(db, '2026-01', {
      zusSpoleczne: '1200.00',
      zusZdrowotna: '300.00',
      zusFunduszPracy: '110.00',
      zusRazem: '1810.00',
    });
    // 1200,00 + 300,00 + 110,00 = 1610,00; przelew 1810,00 → rozjazd 200,00.
    expect(rozjazdZus(daneMiesiaca(db, '2026-01'))).toBe(20000);
  });

  it('bez kompletu skladnikow rozjazdu NIE ZGADUJEMY', () => {
    zapiszDaneMiesiaca(db, '2026-02', { zusRazem: '1930.00' });
    expect(rozjazdZus(daneMiesiaca(db, '2026-02'))).toBeNull();
  });
});

describe('kwoty wpisane po polsku', () => {
  it('PRZECINEK zamienia sie na kropke — kwoty przepisuje sie z PUE ZUS', () => {
    // ⚠️ Bez tego napis '1610,00' wchodzil do bazy znak w znak, a `grosze()` na nim RZUCA:
    // kazde kolejne wejscie na ekran i kazdy rachunek odbijalby sie od wpisu, ktory
    // z ekranu wyglada zupelnie poprawnie.
    zapiszDaneMiesiaca(db, '2026-09', { zusSpoleczne: '1610,00', zusRazem: '1 810,00' });
    const w = daneMiesiaca(db, '2026-09');
    expect(w.zus_spoleczne).toBe('1610.00');
    expect(w.zus_razem).toBe('1810.00');
  });

  it('pole UWAGI zostaje nietkniete — to nie jest kwota', () => {
    zapiszDaneMiesiaca(db, '2026-09', { uwagi: 'rozjazd 200,00 do sprawdzenia' });
    expect(daneMiesiaca(db, '2026-09').uwagi).toBe('rozjazd 200,00 do sprawdzenia');
  });
});

describe('ktore miesiace roku maja juz wpis (pasek miesiecy)', () => {
  it('oddaje TYLKO miesiace z wierszem, i tylko z pytanego roku', () => {
    zapiszDaneMiesiaca(db, '2027-02', { zusRazem: '1810.00' });
    zapiszDaneMiesiaca(db, '2027-05', { zusRazem: '2020.00' });
    zapiszDaneMiesiaca(db, '2028-01', { zusRazem: '1900.00' });
    expect([...miesiaceZDanymi(db, '2027')].sort()).toEqual(['2027-02', '2027-05']);
    // Rok obok nie przecieka — `LIKE '2027-%'` nie ma prawa zlapac 2028-01.
    expect([...miesiaceZDanymi(db, '2028')]).toEqual(['2028-01']);
  });

  it('rok bez ani jednego wpisu oddaje pusty zbior, nie rzuca', () => {
    expect(miesiaceZDanymi(db, '2019').size).toBe(0);
  });

  it('⚠️ WIERSZ SAMYCH PUSTYCH POL TEZ SIE LICZY — pasek mowi „wpisano", nie „ile wpisano"', () => {
    // Miesiac, w ktorym wlasciciel zapisal formularz bez kwot, MA wiersz — a rachunek
    // zarzadczy nie zglasza go wtedy jako brakujacy (daneOkresu.brakujace patrzy na wiersz,
    // nie na kwoty). Pasek musi mowic to samo, co rachunek, inaczej ekran wysyla operatora
    // do miesiaca, ktorego rachunek juz nie szuka.
    zapiszDaneMiesiaca(db, '2026-07', {});
    expect(miesiaceZDanymi(db, '2026').has('2026-07')).toBe(true);
    expect(daneOkresu(db, ['2026-07']).brakujace).toEqual([]);
  });
});
