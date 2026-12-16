import { describe, it, expect } from 'vitest';
import { numerKrotki } from '../../src/domena/numer-krotki.js';

describe('numerKrotki — numer zamówienia w tytule karty', () => {
  it('długi identyfikator skraca do ośmiu znaków i wielokropka', () => {
    expect(numerKrotki('0d5c2e1a-7b3f-11f1-9e2a-5a1f0c8d4b27')).toBe('0d5c2e1a…');
  });
  it('krótki numer zostaje bez zmian', () => {
    expect(numerKrotki('PC-101')).toBe('PC-101');
  });
  it('dwanaście znaków bez zmian, trzynaście — skrót', () => {
    expect(numerKrotki('ABCDEFGHIJKL')).toBe('ABCDEFGHIJKL');
    expect(numerKrotki('ABCDEFGHIJKLM')).toBe('ABCDEFGH…');
  });
  it('brak numeru daje pusty napis', () => {
    expect(numerKrotki(null)).toBe('');
    expect(numerKrotki(undefined)).toBe('');
    expect(numerKrotki('')).toBe('');
  });
  it('numer liczbowy traktuje jak tekst', () => {
    expect(numerKrotki(1234567890123)).toBe('12345678…');
  });
});
