import { describe, it, expect, vi } from 'vitest';
import { createWooClient } from '../../../src/oms/woo/client.js';

// Przerwa podana przez sklep przy przeciążeniu trafia do błędu jako liczba sekund — tylko gdy nagłówek
// jest dodatnią liczbą całkowitą (jak przy Allegro). Data HTTP i zero nie są przerwą.

const odp = (status, body, naglowki = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => body,
  headers: { get: (n) => naglowki[n.toLowerCase()] ?? null },
});

const klient = (res) =>
  createWooClient({
    baseUrl: 'https://sklep.polcien.example.test',
    ck: 'ck',
    cs: 'cs',
    fetchImpl: vi.fn().mockResolvedValue(res),
  });

const bladZapisu = async (res) => {
  try {
    await klient(res).ustawStatus(4501, 'completed');
  } catch (e) {
    return e;
  }
  throw new Error('zapis statusu nie rzucił');
};

describe('klient sklepu — Retry-After w błędzie', () => {
  it('429 z `Retry-After: 12` → status 429, retryAfterS 12', async () => {
    const e = await bladZapisu(odp(429, { code: 'too_many', message: 'za dużo żądań' }, { 'retry-after': '12' }));
    expect(e.status).toBe(429);
    expect(e.retryAfterS).toBe(12);
    expect(e.message).toBe('Sklep odpowiedział 429: za dużo żądań');
  });

  it('503 z `Retry-After: 30` → retryAfterS 30', async () => {
    const e = await bladZapisu(odp(503, null, { 'retry-after': '30' }));
    expect(e).toMatchObject({ status: 503, retryAfterS: 30 });
  });

  it.each([
    ['bez nagłówka', {}],
    ['`Retry-After: 0`', { 'retry-after': '0' }],
    ['data HTTP', { 'retry-after': 'Wed, 23 Dec 2026 10:00:00 GMT' }],
    ['ułamek', { 'retry-after': '1.5' }],
  ])('429, %s → bez retryAfterS', async (_opis, naglowki) => {
    const e = await bladZapisu(odp(429, { message: 'za dużo żądań' }, naglowki));
    expect(e.status).toBe(429);
    expect(e).not.toHaveProperty('retryAfterS');
  });
});
