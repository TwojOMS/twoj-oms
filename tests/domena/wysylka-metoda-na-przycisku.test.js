import { describe, it, expect } from 'vitest';
import { metodaNaPrzycisku, ETYKIETY_WYSYLKI } from '../../src/domena/wysylka.js';

const zam = (d = {}) => ({
  metoda_wysylki: 'dpd',
  pobranie: 0,
  kwota_pobrania: null,
  wysylka_reczna_json: null,
  ...d,
});

describe('metodaNaPrzycisku — nazwa metody na przycisku nadania', () => {
  it('Allegro Paczkomat ma pełną nazwę usługi', () => {
    expect(metodaNaPrzycisku(zam({ metoda_wysylki: 'allegro_paczkomat' }))).toBe('Allegro Paczkomat InPost');
  });
  it('metoda kuriera DPD ma nazwę ze słownika etykiet', () => {
    expect(metodaNaPrzycisku(zam())).toBe(ETYKIETY_WYSYLKI.dpd);
  });
  it('ręczna zmiana metody wygrywa ze sklepem', () => {
    const z = zam({ wysylka_reczna_json: JSON.stringify({ metoda: 'inpost_paczkomat', pobranie: 0 }) });
    expect(metodaNaPrzycisku(z)).toBe(ETYKIETY_WYSYLKI.inpost_paczkomat);
  });
  it('pobranie nie dokleja dopisku o pobraniu', () => {
    const z = zam({ pobranie: 1, kwota_pobrania: '149.00' });
    expect(metodaNaPrzycisku(z)).toBe(ETYKIETY_WYSYLKI.dpd);
    expect(metodaNaPrzycisku(z)).not.toContain('pobranie');
  });
  it('metoda nieznana i „inna metoda Allegro” dają pusty napis', () => {
    expect(metodaNaPrzycisku(zam({ metoda_wysylki: 'nieznana' }))).toBe('');
    expect(metodaNaPrzycisku(zam({ metoda_wysylki: null }))).toBe('');
    expect(metodaNaPrzycisku(zam({ metoda_wysylki: 'allegro_inne' }))).toBe('');
  });
});
