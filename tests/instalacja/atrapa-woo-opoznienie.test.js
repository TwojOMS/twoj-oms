import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { createAtrapaWoo } from '../../deploy/proba/atrapy/kanaly.mjs';
import { KANALY } from '../../scripts/demo-dane-firma.mjs';

const kanal = KANALY.find((k) => k.typ === 'woo').klucz;
function przygotuj(opcje = {}) {
  const db = new DatabaseSync(':memory:');
  return { db, woo: createAtrapaWoo({ db, kanal, env: { OMS_TRYB: 'proba' }, log: () => {}, ...opcje }) };
}

describe('atrapa Woo — opóźnienie zapisu statusu i odpowiedź 429', () => {
  it('opoznienieStatusuMs: odpowiedź przychodzi po zadanym czasie', async () => {
    const { db, woo } = przygotuj({ opoznienieStatusuMs: 50 });
    try {
      const start = performance.now();
      expect(await woo.ustawStatus(7, 'completed')).toEqual({ id: 7, status: 'completed' });
      expect(performance.now() - start).toBeGreaterThanOrEqual(45);
    } finally {
      db.close();
    }
  });

  it('domyślnie status zapisuje się od razu i nigdy nie rzuca 429', async () => {
    const { db, woo } = przygotuj();
    try {
      const start = performance.now();
      for (let i = 0; i < 5; i++) await woo.ustawStatus(i, 'completed');
      expect(performance.now() - start).toBeLessThan(40);
    } finally {
      db.close();
    }
  });

  it('co429: 2 — drugie, czwarte… wywołanie kończy się 429 z retryAfterS 3', async () => {
    const { db, woo } = przygotuj({ co429: 2 });
    try {
      expect(await woo.ustawStatus(1, 'completed')).toEqual({ id: 1, status: 'completed' });
      const blad = await woo.ustawStatus(2, 'completed').then(
        () => null,
        (e) => e,
      );
      expect(blad).toMatchObject({ status: 429, retryAfterS: 3 });
      expect(blad.message).toContain('429');
      expect(await woo.ustawStatus(3, 'completed')).toEqual({ id: 3, status: 'completed' });
      await expect(woo.ustawStatus(4, 'completed')).rejects.toMatchObject({ status: 429 });
    } finally {
      db.close();
    }
  });
});
