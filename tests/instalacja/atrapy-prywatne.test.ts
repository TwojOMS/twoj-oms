import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';

it.each(['mjs', 'ts'])('wczytuje atrapę z index.%s i pomija katalog usunięty z kopii', async (rozszerzenie) => {
  const { wczytajAtrapyPrywatne } = await import('../../deploy/proba/atrapy/index.mjs');
  const katalog = fs.mkdtempSync(path.join(tmpdir(), 'atrapy-prywatne-'));
  try {
    const adres = pathToFileURL(katalog + path.sep);
    const bezAtrapy = await wczytajAtrapyPrywatne(['przyklad'], adres);
    expect(bezAtrapy.get('przyklad')).toBeNull();

    const przyklad = path.join(katalog, 'przyklad');
    fs.mkdirSync(przyklad);
    fs.writeFileSync(
      path.join(przyklad, `index.${rozszerzenie}`),
      'export const zbudujModul = () => "moduł z atrapą";\n',
    );
    const zAtrapa = await wczytajAtrapyPrywatne(['przyklad'], adres);
    expect(zAtrapa.get('przyklad')?.()).toBe('moduł z atrapą');
  } finally {
    fs.rmSync(katalog, { recursive: true, force: true });
  }
});
