import { describe, it, expect } from 'vitest';
import {
  stanPrzesylki,
  sprawyPrzesylki,
  mozliwaKolejnaPaczka,
  STANY_BLOKUJACE_KOLEJNA,
} from '../../src/domena/przesylka-stan.js';
import { kartaPaczki, statusPaczki } from '../../src/domena/karta-paczki.js';
import { opisOdrzuceniaPlatnosci } from '../../src/domena/platnosc-kuriera.js';

// Przesyłka utworzona u kuriera, której płatność kurier odrzucił (np. puste saldo przedpłaty).
const AT = '2026-12-17T12:06:34.419+01:00';
const TERAZ = new Date('2026-12-17T15:00:00+01:00');
const odrzucona = (nad = {}) => ({
  id: 7,
  zamowienie_id: 1,
  kolejnosc: 1,
  kurier: 'inpost',
  status: 'w_trakcie',
  id_przesylki_kuriera: '3100000001',
  numer_listu: null,
  utworzona_at: '2026-12-17T12:06:33.000+01:00',
  platnosc_odrzucona: 'debt_collection',
  platnosc_odrzucona_at: AT,
  ...nad,
});
const Z = { id: 1, numer: '70001', metoda_wysylki: 'inpost_paczkomat', punkt_odbioru: 'POL01M' };

describe('stan „płatność odrzucona”', () => {
  it('w_trakcie + identyfikator + kod odrzucenia → platnosc_odrzucona', () => {
    expect(stanPrzesylki(odrzucona(), Date.parse('2026-12-17T12:07:00+01:00'))).toBe('platnosc_odrzucona');
  });
  it('po progu zawieszenia nadal platnosc_odrzucona', () => {
    expect(stanPrzesylki(odrzucona(), Date.parse('2026-12-18T12:00:00+01:00'))).toBe('platnosc_odrzucona');
  });
  it('bez kodu odrzucenia → tworzona_u_kuriera', () => {
    expect(stanPrzesylki(odrzucona({ platnosc_odrzucona: null }))).toBe('tworzona_u_kuriera');
  });
  it('z numerem listu i kodem → nie nowy stan', () => {
    expect(stanPrzesylki(odrzucona({ numer_listu: '620000000000000000000001' }))).not.toBe('platnosc_odrzucona');
    expect(stanPrzesylki(odrzucona({ status: 'nadana', numer_listu: '620000000000000000000001' }))).toBe('nadana');
  });
  it('bez identyfikatora u kuriera → nie nowy stan', () => {
    expect(stanPrzesylki(odrzucona({ id_przesylki_kuriera: null }), Date.parse(AT))).not.toBe('platnosc_odrzucona');
  });
  it('blokuje kolejną paczkę', () => {
    expect(STANY_BLOKUJACE_KOLEJNA).toContain('platnosc_odrzucona');
    expect(mozliwaKolejnaPaczka([odrzucona()])).toBe(false);
  });
  it('sprawa do załatwienia: „płatność u kuriera odrzucona” i tylko ona', () => {
    expect(sprawyPrzesylki(odrzucona())).toEqual(['płatność u kuriera odrzucona']);
  });
});

describe('opisOdrzuceniaPlatnosci(kod)', () => {
  it('debt_collection → brak środków na koncie', () => {
    expect(opisOdrzuceniaPlatnosci('debt_collection')).toBe('brak środków na koncie');
  });
  it('inny kod → „kod x”', () => {
    expect(opisOdrzuceniaPlatnosci('x')).toBe('kod x');
  });
  it('pusty → „kod nieznany”', () => {
    expect(opisOdrzuceniaPlatnosci('')).toBe('kod nieznany');
    expect(opisOdrzuceniaPlatnosci(null)).toBe('kod nieznany');
    expect(opisOdrzuceniaPlatnosci(undefined)).toBe('kod nieznany');
  });
});

describe('karta paczki z odrzuconą płatnością', () => {
  it('status „Płatność odrzucona” w klasie złego stanu', () => {
    expect(statusPaczki(odrzucona(), 'platnosc_odrzucona', TERAZ)).toEqual({
      tekst: 'Płatność odrzucona',
      klasa: 'znacznik znacznik--w-realizacji',
    });
  });
  it('pole platnosc: kurier, opis kodu, przesyłka i czas odrzucenia', () => {
    const k = kartaPaczki({ p: odrzucona(), z: Z, stan: 'platnosc_odrzucona', kol: null, teraz: TERAZ });
    expect(k.platnosc).toBe(
      'PŁATNOŚĆ ODRZUCONA PRZEZ INPOST — brak środków na koncie · przesyłka 3100000001 · dziś 12:06',
    );
  });
  it('bez chwili odrzucenia — bez członu daty', () => {
    const p = odrzucona({ platnosc_odrzucona_at: null });
    const k = kartaPaczki({ p, z: Z, stan: 'platnosc_odrzucona', kol: null, teraz: TERAZ });
    expect(k.platnosc).toBe('PŁATNOŚĆ ODRZUCONA PRZEZ INPOST — brak środków na koncie · przesyłka 3100000001');
  });
  it('kurier spoza rejestru → „KURIERA”', () => {
    const p = odrzucona({ kurier: 'nieznany', platnosc_odrzucona: 'limit' });
    const k = kartaPaczki({ p, z: Z, stan: 'platnosc_odrzucona', kol: null, teraz: TERAZ });
    expect(k.platnosc).toBe('PŁATNOŚĆ ODRZUCONA PRZEZ KURIERA — kod limit · przesyłka 3100000001 · dziś 12:06');
  });
  it('w innych stanach platnosc = null', () => {
    const p = odrzucona({ platnosc_odrzucona: null });
    expect(kartaPaczki({ p, z: Z, stan: 'tworzona_u_kuriera', kol: null, teraz: TERAZ }).platnosc).toBeNull();
  });
});
