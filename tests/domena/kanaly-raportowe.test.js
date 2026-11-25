import { describe, it, expect } from 'vitest';
import { kanalOms } from '../../src/domena/kanaly-raportowe.js';
import { klasyfikacjaHistorycznaFixture } from '../pomoc/przykladowe-dane-raportow.js';

describe('kanaly OMS', () => {
  it('znacznik indywidualnego wygrywa ze sklepem — oba maja sklep=swietlik', () => {
    expect(kanalOms({ sklep: 'swietlik', indywidualne: 1 }, klasyfikacjaHistorycznaFixture)).toBe('INDYWIDUALNE');
    expect(kanalOms({ sklep: 'swietlik', indywidualne: 0 }, klasyfikacjaHistorycznaFixture)).toBe('SWIETLIK_PL');
  });

  it('reczne dzieli okres rozliczeniowy — bez okresu to RECZNE, nie B2B', () => {
    expect(kanalOms({ sklep: 'reczne', okres_rozliczeniowy_id: 7 }, klasyfikacjaHistorycznaFixture)).toBe(
      'DROPSHIPPING',
    );
    // ⚠️ Odpowiednik konta 21 z historii. OMS nie ma dzis czym oznaczyc hurtu, wiec kanal
    // B2B po granicy jest PUSTY — i to jest prawda o danych, a nie usterka do zalatania.
    expect(kanalOms({ sklep: 'reczne', okres_rozliczeniowy_id: null }, klasyfikacjaHistorycznaFixture)).toBe('RECZNE');
  });

  it('sklepy kanalowe', () => {
    expect(kanalOms({ sklep: 'pro' }, klasyfikacjaHistorycznaFixture)).toBe('SWIETLIK_PRO');
    expect(kanalOms({ sklep: 'allegro_swietlik' }, klasyfikacjaHistorycznaFixture)).toBe('ALLEGRO_SWIETLIK');
    expect(kanalOms({ sklep: 'allegro_polcien2' }, klasyfikacjaHistorycznaFixture)).toBe('ALLEGRO_POLCIEN2');
  });

  it('NIEZNANY sklep PRZERYWA', () => {
    expect(() => kanalOms({ sklep: 'etsy' }, klasyfikacjaHistorycznaFixture)).toThrow(/nieznany sklep OMS: etsy/);
  });
});
