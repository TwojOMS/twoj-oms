import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { zalozKluczApi } from '../../src/core/bezpieczenstwo/klucze-api.js';
import { openOmsDb } from '../../src/oms/db/db.ts';
import { utworzKarte } from '../../src/oms/db/magazyn.js';
import { dodajRuch, przelaczStany } from '../../src/oms/db/stany-magazynowe.js';
import { buildOmsServer } from '../pomoc/serwer-testowy-oms.ts';

const skrypt = fileURLToPath(new URL('../../scripts/twoj-oms-mcp.mjs', import.meta.url));
const fikcyjnyKlucz = `klucz-testowy-${randomUUID()}`;
const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });
const inicjalizacja = rpc(1, 'initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'test pomostu' } });
const powiadomienie = { jsonrpc: '2.0', method: 'notifications/initialized' };
const bladRpc = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

async function uruchom({ adres = 'http://[', klucz = fikcyjnyKlucz, argumenty = [], linie = [] } = {}) {
  const katalog = await mkdtemp(join(tmpdir(), 'pomost-mcp-'));
  const [wejscie, wyjscie, bledy] = ['stdin', 'stdout', 'stderr'].map((nazwa) => join(katalog, nazwa));
  const uchwyty = [];
  try {
    await writeFile(wejscie, linie.join('\n'));
    // Deskryptory plików pozwalają zebrać oba strumienie także w piaskownicy.
    uchwyty.push(await open(wejscie, 'r'));
    uchwyty.push(await open(wyjscie, 'w'));
    uchwyty.push(await open(bledy, 'w'));
    const proces = spawn(process.execPath, [skrypt, ...argumenty], {
      env: { TWOJ_OMS_ADRES: adres, TWOJ_OMS_KLUCZ: klucz },
      stdio: uchwyty.map(({ fd }) => fd),
      signal: AbortSignal.timeout(10_000),
    });
    const [kod] = await once(proces, 'close');
    const [stdout, stderr] = await Promise.all([readFile(wyjscie, 'utf8'), readFile(bledy, 'utf8')]);
    if (klucz) {
      expect(stdout.includes(klucz), 'stdout ujawnia klucz').toBe(false);
      expect(stderr.includes(klucz), 'stderr ujawnia klucz').toBe(false);
    }
    return { kod, stdout, stderr };
  } finally {
    await Promise.all(uchwyty.map((uchwyt) => uchwyt.close()));
    await rm(katalog, { recursive: true, force: true });
  }
}

describe('pomost podłączony do OMS', () => {
  let db, app, serwer, adres, klucz;
  const zadania = [];

  beforeAll(async () => {
    db = openOmsDb(':memory:');
    app = buildOmsServer({ db, config: { auth: { user: 'operator', pass: 'fixture' } } });
    serwer = createServer((req, res) => {
      const { method, url, headers } = req;
      if (url === '/api/v1/mcp') {
        zadania.push([method, headers.accept, headers['content-type'], headers['mcp-protocol-version']]);
      }
      return app.routing(req, res);
    });
    const teraz = new Date().toISOString();
    const kartaId = utworzKarte(db, { nazwa: 'Lampa ćma', sku: 'CMA-1' });
    przelaczStany(db, { wlacz: true, at: teraz });
    dodajRuch(db, { kartaId, rodzaj: 'przyjecie', ilosc: 4, at: teraz, klucz: 'przyjecie-demo' });
    ({ klucz } = zalozKluczApi(db, {
      nazwa: 'Pracownia Półcień',
      zakresy: ['mcp:odczyt', 'stany:odczyt'],
      kontoId: null,
      teraz,
    }));
    await app.ready();
    const nasluchuje = once(serwer, 'listening');
    serwer.listen(0, '127.0.0.1');
    await nasluchuje;
    adres = `http://127.0.0.1:${serwer.address().port}`;
  });

  afterAll(async () => {
    if (serwer?.listening) await new Promise((resolve) => serwer.close(resolve));
    await app?.close();
    db?.close();
  });

  it('negocjuje wersję, wysyła powiadomienie bez odpowiedzi, pobiera listę narzędzi i odczytuje stan', async () => {
    zadania.length = 0;
    const { kod, stdout, stderr } = await uruchom({
      adres: `${adres}/`,
      klucz,
      linie: [inicjalizacja, powiadomienie, rpc('lista', 'tools/list'), rpc(0, 'tools/call', { name: 'stany' })].map(
        (wiadomosc) => JSON.stringify(wiadomosc),
      ),
    });
    expect(kod, stderr).toBe(0);
    expect(stdout.endsWith('\n')).toBe(true);
    const odpowiedzi = stdout.trimEnd().split('\n').map(JSON.parse);
    expect(odpowiedzi).toMatchObject([
      { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-11-25' } },
      { jsonrpc: '2.0', id: 'lista', result: { tools: [{ name: 'stany' }] } },
      { jsonrpc: '2.0', id: 0, result: { structuredContent: { pozycje: [{ sku: 'CMA-1', stan: 4 }] } } },
    ]);
    expect(zadania).toEqual(
      [undefined, '2025-11-25', '2025-11-25', '2025-11-25'].map((wersja) => [
        'POST',
        'application/json, text/event-stream',
        'application/json',
        wersja,
      ]),
    );
  });

  it('zwraca błąd 401 z powodem tylko dla wiadomości z id', async () => {
    const { kod, stdout, stderr } = await uruchom({ adres, linie: [powiadomienie, inicjalizacja].map(JSON.stringify) });
    expect(kod, stderr).toBe(0);
    expect(JSON.parse(stdout)).toEqual(bladRpc(1, -32603, 'OMS odpowiedział 401: Brak, zły albo odwołany klucz API.'));
  });
});

it('odrzuca argument wiersza poleceń i kończy z kodem 2', async () => {
  const { kod, stdout, stderr } = await uruchom({ argumenty: [fikcyjnyKlucz] });
  expect(kod, stderr).toBe(2);
  expect(stdout).toBe('');
  expect(stderr).toMatch(/argument/i);
});

it.each([
  ['TWOJ_OMS_ADRES', { adres: '' }],
  ['TWOJ_OMS_KLUCZ', { klucz: '' }],
])('kończy z kodem 2 bez %s', async (zmienna, opcje) => {
  const { kod, stdout, stderr } = await uruchom(opcje);
  expect(kod, stderr).toBe(2);
  expect(stdout).toBe('');
  expect(stderr).toContain(zmienna);
});

it.each([
  ['bez schematu', 'oms.example.test'],
  ['bez pełnego prefiksu HTTPS', 'https:oms.example.test'],
  ['z błędem składni', `http://[${fikcyjnyKlucz}`],
  ['z protokołem FTP', 'ftp://oms.example.test'],
])('odrzuca przy starcie adres OMS %s', async (_opis, adres) => {
  const { kod, stdout, stderr } = await uruchom({ adres });
  expect(kod, stderr).toBe(2);
  expect(stdout).toBe('');
  expect(stderr).toMatch(/^Nieprawidłowy adres OMS [^\r\n]+\r?\n$/);
});

it('zwraca błąd składni i bezpieczny błąd połączenia w kolejności linii', async () => {
  const adres = `http://127.0.0.1:1/${fikcyjnyKlucz}`;
  const { kod, stdout, stderr } = await uruchom({
    adres,
    linie: ['{', JSON.stringify(rpc('dalej', 'ping')), JSON.stringify(powiadomienie)],
  });
  expect(kod, stderr).toBe(0);
  expect(`${stdout}${stderr}`).not.toContain(adres);
  expect(`${stdout}${stderr}`).not.toContain(fikcyjnyKlucz);
  expect(stdout.trimEnd().split('\n').map(JSON.parse)).toEqual([
    bladRpc(null, -32700, expect.any(String)),
    bladRpc('dalej', -32603, expect.any(String)),
  ]);
});
