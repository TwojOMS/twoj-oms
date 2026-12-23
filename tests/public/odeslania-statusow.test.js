import { describe, expect, it, vi, afterEach } from 'vitest';
import { nastepneOdpytanie, czasZnikniecia, sledz, ODSTEP_MS } from '../../src/public/odeslania-statusow.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('nastepneOdpytanie', () => {
  it.each([
    [{ status: 200, czeka: true, licznik: 0 }, 3000],
    [{ status: 200, czeka: true, licznik: 199 }, 3000],
    [{ status: 200, czeka: true, licznik: 200 }, null],
    [{ status: 404, czeka: true, licznik: 0 }, null],
    [{ status: 403, czeka: true, licznik: 0 }, null],
    [{ status: 500, czeka: true, licznik: 0 }, null],
    [{ status: 200, czeka: false, licznik: 0 }, null],
  ])('%o → %s', (wejscie, wynik) => {
    expect(nastepneOdpytanie(wejscie)).toBe(wynik);
  });
});

describe('czasZnikniecia', () => {
  it.each([
    ['3500', 3500],
    ['1', 1],
    ['0', null],
    ['-100', null],
    ['abc', null],
    ['', null],
    [null, null],
    [undefined, null],
  ])('%o → %s', (wejscie, wynik) => {
    expect(czasZnikniecia(wejscie)).toBe(wynik);
  });
});

describe('sledz — automatyczne usunięcie po data-znika-ms', () => {
  it('podmienia element i usuwa go dokładnie po 3500 ms', async () => {
    vi.useFakeTimers();
    const remove = vi.fn();
    const nowy = {
      getAttribute: (n) => (n === 'data-znika-ms' ? '3500' : null),
      hasAttribute: () => false,
      remove,
    };
    const replaceWith = vi.fn();
    const stary = {
      id: 'status-kanalu',
      getAttribute: (n) => (n === 'data-odeslanie-adres' ? '/zamowienia/1/odeslanie' : null),
      replaceWith,
    };
    const dokument = {
      createElement: () => ({
        innerHTML: '',
        content: { getElementById: (id) => (id === 'status-kanalu' ? nowy : null) },
      }),
      getElementById: (id) => (id === 'status-kanalu' ? stary : null),
    };
    const fetchImpl = vi.fn(async () => ({
      redirected: false,
      status: 200,
      text: async () => '<p id="status-kanalu" data-znika-ms="3500">Status wysłany do sklepu.</p>',
    }));

    sledz(dokument, stary, fetchImpl);
    await vi.advanceTimersByTimeAsync(ODSTEP_MS);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(replaceWith).toHaveBeenCalledWith(nowy);
    expect(remove).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(3499);
    expect(remove).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
