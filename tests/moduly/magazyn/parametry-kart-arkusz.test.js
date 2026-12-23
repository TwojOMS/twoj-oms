import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';

// Strony parametrów kart w Magazynie nie ładują arkusza działu Ustawień, więc ich style muszą
// być w arkuszu ładowanym wszędzie. Test zbiera arkusze z odpowiedzi i sprawdza ich treść.

const config = { auth: { user: 'adam', pass: 'x' } };
const auth = {
  authorization: `Basic ${Buffer.from('adam:x').toString('base64')}`,
  origin: 'http://localhost',
};
const STAN_PUSTY = { trwa: false, zaczety_at: null, skonczony_at: null, postep: null, kanaly: [], blad: null };

let db;
const serwer = () => buildOmsServer({ db, config, magazyn: { start: vi.fn(), stan: () => STAN_PUSTY } });

async function arkusze(url) {
  const app = await serwer();
  const res = await app.inject({ method: 'GET', url, headers: auth });
  expect(res.statusCode).toBe(200);
  const hrefy = [...res.body.matchAll(/<link\b[^>]*>/g)]
    .map((m) => m[0])
    .filter((tag) => /rel=["']stylesheet["']/.test(tag))
    .map((tag) => /href=["']([^"']+)["']/.exec(tag)?.[1])
    .filter(Boolean)
    .map((href) => href.split('?')[0]);
  expect(hrefy.length).toBeGreaterThan(0);
  return hrefy
    .map((href) =>
      readFileSync(new URL(`../../../src/public/${href.replace(/^\/(public\/)?/, '')}`, import.meta.url), 'utf8'),
    )
    .join('\n');
}

describe('style formularza i listy parametrów kart w Magazynie', () => {
  beforeEach(() => {
    db = openOmsDb(':memory:');
  });

  it('formularz nowego parametru dostaje reguły typu, radio i pól zależnych od typu', async () => {
    const css = await arkusze('/magazyn/ustawienia/parametry/nowy');
    expect(css).toContain('.ust-parametr-typ{');
    expect(css).toContain(':has([name=typ][value=liczba]:not(:checked)) .ust-tylko-liczba');
    expect(css).toContain('.ust-tylko-lista{display:none}');
    expect(css).toContain('.ust-parametr-formularz :is(input[type=radio],input[type=checkbox]){width:auto');
  });

  it('lista parametrów dostaje regułę kolejności', async () => {
    const css = await arkusze('/magazyn/ustawienia/parametry');
    expect(css).toContain('.ust-parametr-kolejnosc{');
  });
});
