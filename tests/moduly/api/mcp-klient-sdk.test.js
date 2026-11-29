import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { zalozKluczApi } from '../../../src/core/bezpieczenstwo/klucze-api.js';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { utworzKarte } from '../../../src/oms/db/magazyn.js';
import { przelaczStany } from '../../../src/oms/db/stany-magazynowe.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';

const kanal = 'sklep-demo-lampy';
const numer = 'Z-7';
const dzien = '2025-04-01';
const data = `${dzien}T10:00:00.000Z`;
const nazwa = 'Lampa ćma';
const sku = 'CMA-1';
let db, app, klient, kartaId, naglowki;

beforeAll(async () => {
  db = openOmsDb(':memory:');
  app = buildOmsServer({ db, config: { auth: { user: 'operator', pass: 'fixture' } } });
  await app.ready();
  db.prepare(
    `INSERT INTO zamowienia (id, sklep, zrodlo_id, numer, kwota_brutto, utworzone_at)
     VALUES (1, ?, 1, ?, '12.34', ?)`,
  ).run(kanal, numer, data);
  db.prepare(
    `INSERT INTO pozycje (zamowienie_id, nazwa, sku, ilosc, cena_brutto, vat)
     VALUES (1, ?, ?, 1, '12.34', '23')`,
  ).run(nazwa, sku);
  kartaId = utworzKarte(db, { nazwa, sku }, { at: data });
  przelaczStany(db, { wlacz: true, at: data });
  const { klucz } = zalozKluczApi(db, {
    nazwa: 'Pracownia Półcień',
    zakresy: ['mcp:odczyt', 'zamowienia:odczyt', 'produkty:odczyt', 'stany:odczyt', 'sprzedaz:odczyt'],
    kontoId: null,
    teraz: data,
  });

  naglowki = { authorization: `Bearer ${klucz}` };
});

afterAll(async () => {
  try {
    await klient?.close();
  } finally {
    await app?.close();
    db?.close();
  }
});

it('uzgadnia wersję protokołu i odczytuje dane wszystkimi narzędziami przez oficjalny SDK', async () => {
  const adres = await app.listen({ host: '127.0.0.1', port: 0 });
  const transport = new StreamableHTTPClientTransport(new URL('/api/v1/mcp', adres), {
    requestInit: { headers: naglowki },
  });
  klient = new Client({ name: 'Test OMS', version: '1.0.0' });
  await klient.connect(transport);
  expect(transport.protocolVersion).toBe('2025-11-25');

  const przypadki = [
    ['zamowienia_lista', { kanal, numer }, { zamowienia: [expect.objectContaining({ id: 1, numer })] }],
    ['zamowienie', { id: 1 }, { numer, pozycje: [expect.objectContaining({ nazwa, sku })] }],
    ['statusy', undefined, { statusy: expect.arrayContaining([expect.objectContaining({ klucz: 'nowe' })]) }],
    ['produkty', { szukaj: nazwa }, { produkty: [expect.objectContaining({ id: kartaId, nazwa })] }],
    ['produkt', { id: kartaId }, { id: kartaId, nazwa, sku }],
    ['stany', { sku }, { pozycje: [expect.objectContaining({ karta_id: kartaId, sku, stan: 0 })] }],
    ['sprzedaz', { od: dzien, do: dzien }, { liczba: 1, sumy: [{ waluta: 'PLN', suma_gr: 1234, liczba: 1 }] }],
  ];
  const { tools } = await klient.listTools();
  expect(tools.map(({ name }) => name).sort()).toEqual(przypadki.map(([name]) => name).sort());
  const rozmiary = [];
  for (const [name, args, oczekiwanyWynik] of przypadki) {
    expect(tools.find((narzedzie) => narzedzie.name === name).outputSchema, name).toMatchObject({ type: 'object' });
    // listTools rejestruje schematy, dzięki czemu callTool odrzuca wynik niezgodny z outputSchema.
    const wynik = await klient.callTool({ name, arguments: args });
    expect(wynik.isError, name).not.toBe(true);
    expect(wynik.structuredContent, name).toMatchObject(oczekiwanyWynik);
    expect(wynik.content, name).toEqual([{ type: 'text', text: JSON.stringify(wynik.structuredContent) }]);
    rozmiary.push({ name, dlugosc: wynik.content[0].text.length });
  }
  const najwiekszy = rozmiary.reduce((max, wynik) => (wynik.dlugosc > max.dlugosc ? wynik : max));
  console.info(`Największy text.length wyniku MCP: ${najwiekszy.dlugosc} (${najwiekszy.name}).`);
});
