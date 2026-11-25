import { describe, it, expect, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { zbudujOms } from '../../../src/oms/bootstrap.ts';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { ustawGranice } from '../../../src/oms/db/granice.js';
import { KANALY, envRaportowHistorycznyFixture } from '../../pomoc/przykladowe-dane-raportow.js';

// Produkcyjna kompozycja raportów: domyślna lista modułów bootstrapu,
// prawdziwa baza z migracji i jawnie fikcyjne dane.
const env = {
  ...envRaportowHistorycznyFixture,
  OMS_USER: 'operator027',
  OMS_PASS: 'fixture-027',
  OMS_SPRZEDAWCA_NIP: '1234563218',
  OMS_RACHUNEK: '34109010140000000000000000',
  OMS_PROFORMY_KATALOG: tmpdir(),
  OMS_ETYKIETY_KATALOG: tmpdir(),
};
const headers = { authorization: `Basic ${Buffer.from('operator027:fixture-027').toString('base64')}` };
const BOM = String.fromCharCode(65279);
const CRLF = String.fromCharCode(13) + String.fromCharCode(10);

// Kanał RECZNE: sklep 'reczne' w OMS po granicy. Neutralne dane,
// bez nazw sklepów i bez filtrów firmy, więc brak konfiguracji WDT/testowych niczego nie wyklucza.
function zasiej(db: any) {
  for (const k of KANALY) ustawGranice(db, k, '2026-07-02', 'fixture-027', null);
  // Zamówienie OMS po granicy: kwota ręcznego zamówienia jest kwotą oczekiwaną.
  db.prepare(
    'INSERT INTO zamowienia (sklep, zrodlo_id, numer, kwota_brutto, klient_json, utworzone_at, indywidualne)' +
      " VALUES ('reczne', 27001, 'R-2001', '123.00', ?, '2026-07-10T10:00:00Z', 0)",
  ).run(JSON.stringify({ email: 'oms@klient.example' }));
  // Statystyki sierpnia: dwie paczki DPD (jedna w dniu wpłaty, jedna po 5 dniach) i jeden paczkomat.
  const wysylka = (zrodloId: number, metoda: string, wyslane: string) => {
    db.prepare(
      `INSERT INTO zamowienia (sklep, zrodlo_id, numer, metoda_wysylki, pobranie, b2b, indywidualne,
      metoda_platnosci, kwota_brutto, klient_json, oplacone_at, wyslane_at, anulowane, utworzone_at)
      VALUES ('reczne', ?, ?, ?, 0, 0, 0, 'BLIK', '100.00', ?, '2026-08-13T06:00:00Z', ?, 0, '2026-08-13T06:00:00Z')`,
    ).run(zrodloId, `S-${zrodloId}`, metoda, JSON.stringify({ email: 'stat@klient.example' }), wyslane);
    const { id } = db.prepare("SELECT id FROM zamowienia WHERE sklep = 'reczne' AND zrodlo_id = ?").get(zrodloId);
    db.prepare(
      "INSERT INTO platnosci (zamowienie_id, kwota, data, metoda, uwaga, zrodlo, utworzona_at) VALUES (?,?,?,?,NULL,'sklep',?)",
    ).run(id, '100.00', '2026-08-13T06:00:00Z', 'BLIK', '2026-08-13T06:00:00Z');
  };
  wysylka(27101, 'dpd', '2026-08-13T14:00:00Z');
  wysylka(27102, 'dpd', '2026-08-18T07:00:00Z');
  wysylka(27103, 'inpost_paczkomat', '2026-08-13T15:00:00Z');
}

async function zAplikacja(test: (z: Awaited<ReturnType<typeof zbudujOms>>) => Promise<void>) {
  const transport = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Sieć zabroniona'));
  const db = openOmsDb();
  let z: Awaited<ReturnType<typeof zbudujOms>> | undefined;
  try {
    zasiej(db);
    z = await zbudujOms({ env, db });
    await test(z);
    expect(transport).not.toHaveBeenCalled();
  } finally {
    try {
      if (z) await z.app.close();
    } finally {
      db.close();
      transport.mockRestore();
    }
  }
}

describe('kompozycja — kontrola bramki (zielona przed i po implementacji)', () => {
  it('BasicAuth odrzuca brak poświadczeń i przepuszcza operatora do routera', async () => {
    await zAplikacja(async (z) => {
      expect((await z.app.inject({ method: 'GET', url: '/raporty' })).statusCode).toBe(401);
      expect((await z.app.inject({ method: 'GET', url: '/prz027-nie-ma-takiej-trasy', headers })).statusCode).toBe(404);
      // UI Finansów jest dostępne w kompozycji produktu.
      for (const url of ['/finanse', '/finanse/dane', '/raporty/zarzadczy', '/raporty/dane', '/raporty/dane/:miesiac'])
        expect(z.app.hasRoute({ method: 'GET', url })).toBe(true);
    });
  });
});

describe('kompozycja — RED brakujących tras raportów i statystyk', () => {
  it('GET /statystyki liczy przewoźników, terminowość i płatności z efektywnych wpłat', async () => {
    await zAplikacja(async (z) => {
      const odp = await z.app.inject({ method: 'GET', url: '/statystyki?od=2026-08-01&do=2026-08-31', headers });
      expect(odp.statusCode).toBe(200);
      expect(z.app.hasRoute({ method: 'GET', url: '/statystyki' })).toBe(true);
      expect(odp.body).toMatch(/<td>Kurier DPD<\/td>\s*<td[^>]*>2<\/td>/);
      expect(odp.body).toMatch(/<td>InPost Paczkomat<\/td>\s*<td[^>]*>1<\/td>/);
      expect(odp.body).toMatch(/<td>BLIK<\/td>\s*<td[^>]*>3<\/td>/);
      // 2 z 3 paczek wyszły w dniu wpłaty, trzecia po pięciu dniach.
      expect(odp.body).toContain('66,7%');
    });
  });
});
