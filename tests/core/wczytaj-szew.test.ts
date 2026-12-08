import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { wczytajSzew } from '../../src/core/wczytaj-szew.ts';

it('ładuje nazwany eksport dowolnego szwu i rozróżnia brak szwu od awarii ładowania', async () => {
  const katalog = mkdtempSync(join(tmpdir(), 'szew-przykladu-'));
  const adres = (plik: string) => pathToFileURL(join(katalog, plik));
  const zapisz = (plik: string, tekst: string) => writeFileSync(adres(plik), tekst);
  try {
    await expect(wczytajSzew(adres('brakujacy.mjs'), 'szewPrzykladu')).resolves.toBeNull();
    zapisz('poprawny.mjs', 'export const szewPrzykladu = { nazwa: "przyklad" };');
    await expect(wczytajSzew(adres('poprawny.mjs'), 'szewPrzykladu')).resolves.toEqual({ nazwa: 'przyklad' });
    zapisz('niepelny.mjs', 'import "./zaleznosc.mjs"; export const szewPrzykladu = {};');
    await expect(wczytajSzew(adres('niepelny.mjs'), 'szewPrzykladu')).rejects.toThrow(/zaleznosc\.mjs/u);
    zapisz('awaria.mjs', 'throw new Error("Nieprawidłowy szew przykładu");');
    await expect(wczytajSzew(adres('awaria.mjs'), 'szewPrzykladu')).rejects.toThrow('Nieprawidłowy szew przykładu');
  } finally {
    rmSync(katalog, { recursive: true, force: true });
  }
});
