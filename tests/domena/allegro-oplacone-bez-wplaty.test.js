import { describe, it, expect } from 'vitest';
import { mapujZamowienieAllegro } from '../../src/domena/allegro-mapowanie.js';

// „OPŁACONE” Z ALLEGRO TYLKO PRZY WPŁACIE.
//
// `payment.finishedAt` znaczy „próba płatności się zakończyła”, a nie „pieniądze są”: płatność
// zakończona bez wpłaty (w Allegro „anulowana”) też ma tę datę, tylko `paidAmount` zostaje `null`.
// Wpłatę wyznacza dopiero kwota `paidAmount.amount` większa od zera.
// Dane zmyślone („Pracownia Półcień”, example.test).

const formularz = ({ status = 'READY_FOR_PROCESSING', payment } = {}) => ({
  id: 'b7c1e2d4-0000-4000-8000-000000000001',
  status,
  payment,
  buyer: { email: 'pracownia@example.test', address: null },
  delivery: {
    method: { id: 'm-1', name: 'Allegro Kurier DPD' },
    cost: { amount: '0.00', currency: 'PLN' },
    address: null,
  },
  invoice: { required: false },
  lineItems: [
    {
      id: 'li-1',
      offer: { id: '1000000001', name: 'Szablon Półcień', external: null },
      quantity: 1,
      price: { amount: '74.90', currency: 'PLN' },
      tax: { rate: '23.00' },
      boughtAt: '2026-11-20T10:00:00Z',
    },
  ],
  surcharges: [],
  summary: { totalToPay: { amount: '74.90', currency: 'PLN' } },
});
const m = { metodaZId: () => ({ metoda: 'allegro_dpd', etykieta: 'Allegro Kurier DPD' }) };
const KONIEC = '2026-11-20T10:05:00.000Z';
const oplacone = (payment, status) => mapujZamowienieAllegro(formularz({ payment, status }), m).oplacone_at;

describe('mapowanie Allegro: opłacone tylko przy wpłacie', () => {
  it('płatność zakończona bez wpłaty (FILLED_IN, ONLINE, finishedAt, paidAmount null) → oplacone_at null', () => {
    expect(
      oplacone(
        { type: 'ONLINE', provider: 'AF', finishedAt: KONIEC, paidAmount: null, reconciliation: null, features: [] },
        'FILLED_IN',
      ),
    ).toBeNull();
  });

  it('finishedAt bez pola paidAmount → oplacone_at null', () => {
    expect(oplacone({ type: 'ONLINE', finishedAt: KONIEC })).toBeNull();
  });

  it('wpłata „74.90” (napis) → oplacone_at = finishedAt', () => {
    expect(oplacone({ type: 'ONLINE', finishedAt: KONIEC, paidAmount: { amount: '74.90', currency: 'PLN' } })).toBe(
      KONIEC,
    );
  });

  it('wpłata „0.00” → oplacone_at null', () => {
    expect(
      oplacone({ type: 'ONLINE', finishedAt: KONIEC, paidAmount: { amount: '0.00', currency: 'PLN' } }),
    ).toBeNull();
  });

  it('kwota nieliczbowa albo pusta → oplacone_at null', () => {
    expect(
      oplacone({ type: 'ONLINE', finishedAt: KONIEC, paidAmount: { amount: 'brak', currency: 'PLN' } }),
    ).toBeNull();
    expect(oplacone({ type: 'ONLINE', finishedAt: KONIEC, paidAmount: { amount: '', currency: 'PLN' } })).toBeNull();
    expect(oplacone({ type: 'ONLINE', finishedAt: KONIEC, paidAmount: {} })).toBeNull();
  });

  it('wpłata bez finishedAt → oplacone_at null (data wpłaty pochodzi wyłącznie z finishedAt)', () => {
    expect(oplacone({ type: 'ONLINE', paidAmount: { amount: '74.90', currency: 'PLN' } })).toBeNull();
  });

  it('pobranie bez zmian: nawet z finishedAt i kwotą → oplacone_at null', () => {
    expect(
      oplacone({ type: 'CASH_ON_DELIVERY', finishedAt: KONIEC, paidAmount: { amount: '74.90', currency: 'PLN' } }),
    ).toBeNull();
    expect(oplacone({ type: 'CASH_ON_DELIVERY', finishedAt: KONIEC, paidAmount: null })).toBeNull();
  });
});
