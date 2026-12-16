import { describe, expect, it } from 'vitest';
import { stanBelki } from '../../src/public/lista-zaznaczenia.js';

describe('stan belki akcji masowych listy zamówień', () => {
  it('nic nie zaznaczono — belka cicha, wszystkie akcje wyłączone, nagłówek pusty', () => {
    expect(stanBelki({ zaznaczone: 0, wszystkie: 5, status: '' })).toEqual({
      licznik: 'Nic nie zaznaczono',
      aktywna: false,
      wylaczone: true,
      zastosujWylaczone: true,
      naglowek: 'zadne',
    });
  });

  it('nic nie zaznaczono, ale wybrany status — „Zastosuj” dalej wyłączone', () => {
    expect(stanBelki({ zaznaczone: 0, wszystkie: 5, status: 'wyslane' }).zastosujWylaczone).toBe(true);
  });

  it('2 z 5 bez statusu — akcje czynne, „Zastosuj” wyłączone, nagłówek „część”', () => {
    expect(stanBelki({ zaznaczone: 2, wszystkie: 5, status: '' })).toEqual({
      licznik: 'Zaznaczone: 2',
      aktywna: true,
      wylaczone: false,
      zastosujWylaczone: true,
      naglowek: 'czesc',
    });
  });

  it('2 z 5 ze statusem — „Zastosuj” czynne', () => {
    expect(stanBelki({ zaznaczone: 2, wszystkie: 5, status: 'wyslane' })).toEqual({
      licznik: 'Zaznaczone: 2',
      aktywna: true,
      wylaczone: false,
      zastosujWylaczone: false,
      naglowek: 'czesc',
    });
  });

  it('4 z 5 to wciąż „część”', () => {
    expect(stanBelki({ zaznaczone: 4, wszystkie: 5, status: '' }).naglowek).toBe('czesc');
  });

  it('5 z 5 — nagłówek „wszystkie”', () => {
    expect(stanBelki({ zaznaczone: 5, wszystkie: 5, status: 'wyslane' })).toEqual({
      licznik: 'Zaznaczone: 5',
      aktywna: true,
      wylaczone: false,
      zastosujWylaczone: false,
      naglowek: 'wszystkie',
    });
  });

  it('pusta strona — nagłówek „zadne”, nie „wszystkie”', () => {
    expect(stanBelki({ zaznaczone: 0, wszystkie: 0, status: '' }).naglowek).toBe('zadne');
  });
});
