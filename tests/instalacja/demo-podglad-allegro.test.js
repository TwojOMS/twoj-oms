// Demo pokazuje podgląd ofert Allegro z blokadami do poprawienia w miejscu: konto Allegro gotowe do wystawiania,
// co najmniej dwie karty bez EAN z tym samym brakiem wymaganego parametru (ta sama kategoria Allegro, pamięć
// opisu kategorii w bazie) i karta bez kategorii Allegro. Żadna z tych kart nie ma oferty na koncie.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { KANALY_DEMO, utworzBazeDemo } from '../../scripts/demo-dane.mjs';
import { ofertaAllegroKarty } from '../../src/moduly/magazyn/services/tresc-oferty-allegro.js';
import { gotowoscOfertAllegro } from '../../src/moduly/kanaly/services/oferty-allegro-ustawienia.ts';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

const KONTO = { klucz: 'allegro', nazwa: 'Allegro Półcień', srodowisko: 'produkcja' };
const katalogi = [];
let db;

beforeAll(async () => {
  const k = fs.mkdtempSync(path.join(os.tmpdir(), 'oms-demo-podglad-allegro-'));
  katalogi.push(k);
  const baza = path.join(k, 'oms.sqlite');
  await utworzBazeDemo({ baza, dzis: '2026-10-14' });
  db = new DatabaseSync(baza);
}, 120000);

afterAll(() => {
  db?.close();
  for (const p of katalogi.splice(0)) fs.rmSync(p, { recursive: true, force: true });
});

/** Karty, które podgląd konta może wystawić: bez oferty w rejestrze i w lustrze konta, niewycofane. */
function kartyBezOferty() {
  return db
    .prepare(
      `SELECT k.id, k.sku, k.ean FROM karty_produktow k
    WHERE COALESCE(k.wycofana, 0) = 0
      AND NOT EXISTS (SELECT 1 FROM oferty_kanalow o WHERE o.karta_id = k.id AND o.kanal = ?)
      AND NOT EXISTS (SELECT 1 FROM produkty_sklepowe p WHERE p.karta_id = k.id AND p.kanal = ? AND p.zniknal_at IS NULL)
    ORDER BY k.id`,
    )
    .all(KONTO.klucz, KONTO.klucz);
}

function odmowy() {
  const kontaSrodowiska = KANALY_DEMO.filter((k) => k.typ === 'allegro').map((k) => k.klucz);
  return kartyBezOferty().map((k) => ({
    ...k,
    bledy: ofertaAllegroKarty(db, k.id, KONTO, { kontaSrodowiska, tworzenie: true }).bledy,
  }));
}

describe('demo: podgląd ofert Allegro z blokadami do poprawy', () => {
  it('konto Allegro demo ma komplet ustawień ofert — podgląd rysuje wiersze kart', () => {
    expect(gotowoscOfertAllegro(db, KONTO.klucz).braki).toEqual([]);
  });

  it('każdy brak wymaganego parametru jest wspólny dla co najmniej dwóch kart bez EAN tej samej kategorii', () => {
    const grupy = new Map();
    for (const k of odmowy()) {
      for (const b of k.bledy.filter((x) => x.kod === 'parametr')) {
        // Ten sam tekst = ta sama kategoria Allegro i ten sam parametr.
        const klucz = `${b.kategoriaId ?? ''}|${b.parametrId ?? ''}|${b.tekst}`;
        grupy.set(klucz, [...(grupy.get(klucz) ?? []), k]);
      }
    }
    expect(grupy.size).toBeGreaterThanOrEqual(2);
    for (const [klucz, karty] of grupy) {
      expect(karty.length, klucz).toBeGreaterThanOrEqual(2);
      for (const k of karty) expect(k.ean, k.sku).toBeNull();
    }
    const kategorie = new Set([...grupy.keys()].map((t) => t.match(/Kategoria „([^”]+)”/)?.[1]));
    expect([...kategorie]).toHaveLength(1);
    expect([...kategorie][0]).toBeTruthy();
  });

  it('wymagane parametry kategorii demo: liczba z jednostką i słownik, bez reguł kategorii', () => {
    const wiersz = db
      .prepare("SELECT kategoria_id, parametry_json FROM kanaly_kategorie WHERE polaczenie = 'allegro'")
      .all()
      .map((w) => ({ id: w.kategoria_id, ...JSON.parse(w.parametry_json) }))
      .find((o) => o.parametry.some((p) => p.wymaganyDlaProduktu));
    expect(wiersz).toBeTruthy();
    const wymagane = wiersz.parametry.filter((p) => p.wymaganyDlaProduktu);
    expect(wymagane.some((p) => ['float', 'integer'].includes(p.typ) && p.jednostka)).toBe(true);
    expect(wymagane.some((p) => p.typ === 'dictionary' && p.slownik?.length)).toBe(true);
    const reguly = db
      .prepare('SELECT COUNT(*) AS n FROM allegro_reguly_parametrow WHERE kategoria_allegro_id = ?')
      .get(wiersz.id);
    expect(reguly.n).toBe(0);
  });

  it('jest karta bez EAN bez kategorii Allegro', () => {
    const bez = odmowy().filter((k) => !k.ean && k.bledy.some((b) => b.kod === 'kategoria'));
    expect(bez.length).toBeGreaterThanOrEqual(1);
  });
});
