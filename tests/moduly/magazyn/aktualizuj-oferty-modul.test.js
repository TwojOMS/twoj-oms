import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { powiazProdukt, utworzKarte, zapiszProduktSklepowy } from '../../../src/oms/db/magazyn.js';
import { zapiszUstawieniaOfertKonta } from '../../../src/oms/db/oferty-kanalow.ts';
import { zmianyPolKarty } from '../../../src/oms/db/zmiany-pol-w-kanalach.js';
import { jako } from '../../pomoc/panel-konta-testowe.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';

const KANAL = 'lampy';
const PRODUKT_ID = '42';
const definicje = [{ klucz: KANAL, typ: 'woo', etykieta: 'Sklep Półcień' }];

let db, app, kartaId, klient, produkt;

beforeEach(async () => {
  db = openOmsDb(':memory:');
  kartaId = utworzKarte(db, { nazwa: 'Lampa Półcień 40', sku: 'POLCIEN-40', cena_gr: 10000, waga_g: 1250 });
  const lustroId = zapiszProduktSklepowy(db, {
    kanal: KANAL,
    produkt_id: PRODUKT_ID,
    nazwa: 'Lampa Półcień w sklepie',
    odczytane_at: new Date().toISOString(),
  });
  powiazProdukt(db, lustroId, kartaId);
  zalozKonto(db, { login: 'opiekun', imie: 'Opiekun', haslo: 'atrapa', rola: 'administrator', admin: true });

  produkt = { id: 42, type: 'simple', status: 'publish', sku: 'POLCIEN-40', regular_price: '100.00', weight: '1' };
  const ustawienia = { woocommerce_dimension_unit: 'cm', woocommerce_weight_unit: 'kg', woocommerce_calc_taxes: 'no' };
  klient = {
    tylkoOdczyt: false,
    ustawienieSklepu: async (id) => ustawienia[id],
    pobierzProdukt: async () => structuredClone(produkt),
    pobierzMarki: async () => [],
    pobierzStany: async () => [structuredClone(produkt)],
    zapiszProdukt: vi.fn(async (_sciezka, pola) => Object.assign(produkt, pola)),
    zapiszCenyHurtem: vi.fn(),
  };
  app = buildOmsServer({
    db,
    config: { auth: { user: 'serwis-testowy', pass: 'atrapa' }, definicje, sklepy: { [KANAL]: {} }, kanaly: {} },
    nadpisania: { 'kanaly.klienciSklepow': { [KANAL]: klient }, 'kanaly.klienciKanalow': {} },
  });
  await app.ready();
  // Ustawienia ofert żyją w tabeli z migracji modułu, więc dopiero po starcie serwera.
  zapiszUstawieniaOfertKonta(db, KANAL, { czynne: true });
});

afterEach(async () => {
  await app?.close();
  db?.close();
});

function post(url, pola) {
  return app.inject({
    method: 'POST',
    url,
    headers: {
      ...jako(db, 'opiekun'),
      origin: 'http://localhost',
      'content-type': 'application/x-www-form-urlencoded',
    },
    payload: new URLSearchParams(pola).toString(),
  });
}

it('moduł magazynu wysyła wybraną wagę do sklepu i zapisuje ją w dzienniku pól', async () => {
  const podglad = await post('/magazyn/aktualizuj-oferty', { zaznaczone: kartaId });
  expect(podglad.statusCode).toBe(200);
  const podpis = podglad.body.match(/name="podpis" value="([^"]+)"/u)?.[1];
  expect(podpis).toBeTruthy();

  const r = await post('/magazyn/aktualizuj-oferty/wyslij', [
    ['podpis', podpis],
    ['w', `${kartaId}|${KANAL}|produkt:${PRODUKT_ID}|waga`],
  ]);
  expect(r.statusCode).toBe(200);
  expect(klient.zapiszProdukt).toHaveBeenCalledExactlyOnceWith(`products/${PRODUKT_ID}`, { weight: '1.25' });
  expect(zmianyPolKarty(db, kartaId)).toMatchObject([
    { kanal: KANAL, pole: 'waga', stara: '1 kg', nowa: '1.25 kg', kto: 'opiekun', wynik: 'ok' },
  ]);
});

it('moduł magazynu pokazuje przy zapisanej wadze uwagę o awarii dziennika', async () => {
  db.exec(`CREATE TRIGGER odmowa_dziennika BEFORE INSERT ON zmiany_pol_w_kanalach
    BEGIN SELECT RAISE(ABORT, 'dziennik niedostępny'); END`);
  const podglad = await post('/magazyn/aktualizuj-oferty', { zaznaczone: kartaId });
  expect(podglad.statusCode).toBe(200);
  const podpis = podglad.body.match(/name="podpis" value="([^"]+)"/u)?.[1];
  expect(podpis).toBeTruthy();

  const r = await post('/magazyn/aktualizuj-oferty/wyslij', [
    ['podpis', podpis],
    ['w', `${kartaId}|${KANAL}|produkt:${PRODUKT_ID}|waga`],
  ]);

  expect(r.statusCode).toBe(200);
  expect(produkt.weight).toBe('1.25');
  expect(r.body).toMatch(/Zapisane \(1\)[\s\S]*zapisano w sklepie, ale nie zapisano dziennika: dziennik niedostępny/u);
  expect(zmianyPolKarty(db, kartaId)).toEqual([]);
});

it('moduł magazynu pokazuje przy odmowie sklepu także uwagę o awarii dziennika', async () => {
  db.exec(`CREATE TRIGGER odmowa_dziennika BEFORE INSERT ON zmiany_pol_w_kanalach
    BEGIN SELECT RAISE(ABORT, 'dziennik niedostępny'); END`);
  klient.zapiszProdukt.mockRejectedValueOnce(new Error('sklep odrzucił zmianę'));
  const podglad = await post('/magazyn/aktualizuj-oferty', { zaznaczone: kartaId });
  const podpis = podglad.body.match(/name="podpis" value="([^"]+)"/u)?.[1];

  const r = await post('/magazyn/aktualizuj-oferty/wyslij', [
    ['podpis', podpis],
    ['w', `${kartaId}|${KANAL}|produkt:${PRODUKT_ID}|waga`],
  ]);

  expect(r.statusCode).toBe(200);
  expect(r.body).toMatch(/Błędy \(1\)[\s\S]*sklep odrzucił zmianę[\s\S]*nie zapisano dziennika: dziennik niedostępny/u);
});
