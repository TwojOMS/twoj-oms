import { describe, it, expect } from 'vitest';
import { wystawienieFaktury } from '../../src/domena/wystawienie-faktury.js';

const POWOD_ZEWNETRZNY =
  'Klient nie prosił o fakturę. Administrator może to włączyć w Ustawienia → Faktury i podatki → Zasady wystawiania („faktura także bez prośby klienta”).';

const programZewnetrzny = {
  opis: { nazwa: { mianownik: 'Program Abażur', miejscownik: 'Programie Abażur' }, wbudowany: false },
};
const programWbudowany = {
  opis: { nazwa: { mianownik: 'Faktury OMS', miejscownik: 'Fakturach OMS' }, wbudowany: true },
};

const zam = (d = {}) => ({
  id: 1,
  numer: 'PC-101',
  anulowane: 0,
  okres_rozliczeniowy_id: null,
  chce_fakture: 0,
  chce_fakture_reczne: null,
  klient: { company: 'Pracownia Półcień', address_1: 'ul. Lampowa 1', postcode: '00-001', city: 'Kloszowo' },
  ...d,
});

const opcje = (d = {}) => ({
  mozliwaFaktura: true,
  mozeAdres: true,
  dlaKazdego: false,
  program: programZewnetrzny,
  ...d,
});

describe('wystawienieFaktury — krótkie zdanie na karcie', () => {
  it('klient nie prosił, program zewnętrzny: pole na kartę i niezmieniony powód', () => {
    const w = wystawienieFaktury(zam(), opcje());
    expect(w.mozna).toBe(false);
    expect(w.naKarcie).toBe('Klient nie prosił o fakturę');
    expect(w.powod).toBe(POWOD_ZEWNETRZNY);
    expect(w.odnosnik).toBeNull();
    expect(w.poOdnosniku).toBe('');
  });

  it('klient nie prosił, program wbudowany: bez pola na kartę, powód z dopiskiem', () => {
    const w = wystawienieFaktury(zam(), opcje({ program: programWbudowany }));
    expect(w.mozna).toBe(false);
    expect(w).not.toHaveProperty('naKarcie');
    expect(w.powod).toContain('Faktury konsumenckie w KSeF');
  });

  it('inne powody blokady nie mają pola na kartę', () => {
    expect(wystawienieFaktury(zam({ anulowane: 1 }), opcje())).not.toHaveProperty('naKarcie');
    expect(wystawienieFaktury(zam(), opcje({ mozeAdres: false }))).not.toHaveProperty('naKarcie');
    const bezAdresu = wystawienieFaktury(zam({ chce_fakture: 1, klient: { company: 'Pracownia Półcień' } }), opcje());
    expect(bezAdresu.powod).toContain('Brak adresu nabywcy');
    expect(bezAdresu).not.toHaveProperty('naKarcie');
  });

  it('faktura dostępna — bez pola na kartę', () => {
    const w = wystawienieFaktury(zam({ chce_fakture: 1 }), opcje());
    expect(w.mozna).toBe(true);
    expect(w).not.toHaveProperty('naKarcie');
  });
});
