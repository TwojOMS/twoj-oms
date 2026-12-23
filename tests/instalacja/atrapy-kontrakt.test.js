// Kontrakt atrap piaskownicy z prawdziwymi klientami: atrapa na poziomie metod
// i test kontraktu. Rozjazd atrapy z klientem ma łamać ten test, a nie wychodzić dopiero w piaskownicy:
//   1) atrapy mają KAŻDĄ metodę prawdziwych klientów — nowa metoda w kliencie bez atrapy = czerwony test;
//   2) prawdziwy klient inFaktu karmiony przez fetchImpl surowymi encjami atrapy oddaje to samo co atrapa;
//   3) encje atrapy mają pola, które czytają widok listy i reguły domeny.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createInfaktClient } from '../../src/oms/infakt/client.js';
import { createFakturowniaClient } from '../../src/oms/fakturownia/client.js';
import { createAtrapaFakturowni, createTransportAtrapyFakturowni } from '../../deploy/proba/atrapy/fakturownia.mjs';
import { createWooClient } from '../../src/oms/woo/client.js';
import { createAllegroClient } from '../../src/oms/allegro/client.js';
import { createErliClient } from '../../src/oms/erli/client.js';
import { createAtrapaErli } from '../../deploy/proba/atrapy/erli.mjs';
import { utworzBazeDemo, ENV_DEMO } from '../../scripts/demo-dane.mjs';
import { katalogWoo, eanDemo, ofertyAllegro } from '../../scripts/demo-dane-katalog.mjs';
import { createAtrapaInfaktu } from '../../deploy/proba/atrapy/infakt.mjs';
import { createDpdClient } from '../../src/oms/kurierzy/dpd.js';
import {
  createAtrapaDpd,
  ODMOWY_DPD,
  zdarzeniaAtrapyDpd,
  surowaOdpowiedzDpd,
  surowaOdpowiedzTerminowDpd,
  surowaOdpowiedzZamowieniaDpd,
} from '../../deploy/proba/atrapy/dpd.mjs';
import { createInpostClient } from '../../src/oms/kurierzy/inpost.js';
import {
  createAtrapaInpost,
  ODMOWY_INPOST,
  zdarzeniaAtrapyInpost,
  surowaOdpowiedzInpost,
} from '../../deploy/proba/atrapy/inpost.mjs';
import { openOmsDb } from '../../src/oms/db/db.ts';
import { dowodOdbioru } from '../../src/domena/dowod-odbioru.js';
import { opisKategorii, trescOfertyAllegro } from '../../src/domena/tresc-oferty-allegro.js';
import { poprawnyEan } from '../../src/domena/ean.js';
import {
  createAtrapaWoo,
  createAtrapaAllegro,
  zbudujAtrapyKanalow,
  ODMOWY_WOO,
  ODMOWY_ALLEGRO,
} from '../../deploy/proba/atrapy/kanaly.mjs';
import { wczytajTokeny } from '../../src/oms/db/tokeny.js';
import { uprawnieniaZTokenu } from '../../src/domena/uprawnienia-kanalu.js';
import { groszeZKwoty } from '../../src/domena/kwota.js';
import { createMailer } from '../../src/core/poczta/smtp.js';
import { createGusClient, METODY_GUS } from '../../src/oms/gus/client.js';
import { createAtrapaGus } from '../../deploy/proba/atrapy/gus.mjs';
import { createKsefClient } from '../../src/oms/ksef/client.js';
import { createAtrapaKsef } from '../../deploy/proba/atrapy/ksef.mjs';
import { odmowaKsefWProbie } from '../../src/moduly/koszty/ksef-ustawien.ts';
import { modulyPiaskownicy } from '../../deploy/proba/atrapy/index.mjs';
import { pocztaZUstawien } from '../../src/moduly/wiadomosci/poczta-ustawien.ts';
import { createAtrapaPoczty, createModulWiadomosciAtrapy } from '../../deploy/proba/atrapy/poczta.mjs';
import { wykonajZlecenieResetu, zlecResetDemo } from '../../src/oms/db/reset-demo.js';
import { createHash } from 'node:crypto';
import {
  API_ATRAPY_ALLEGRO,
  METODY_OFERT_ALLEGRO,
  createSerwerOfertAllegro,
} from '../../deploy/proba/atrapy/allegro-oferty.mjs';

// Napis na stronie PDF (pdfkit bez kompresji: tekst jako <hex> w tablicach TJ), nie metadane dokumentu.
const tekstPdf = (b) =>
  [...b.toString('latin1').matchAll(/\[([^\]]*)\]\s*TJ/g)]
    .map((m) => [...m[1].matchAll(/<([0-9a-f]+)>/gi)].map((h) => Buffer.from(h[1], 'hex').toString('latin1')).join(''))
    .join('\n');
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

const DZIS = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Warsaw' });
const metody = (o) =>
  Object.keys(o)
    .filter((k) => typeof o[k] === 'function')
    .sort();
const ciche = () => {};

describe('kontrakt Fakturowni bez sieci', () => {
  const opcje = {
    env: { OMS_TRYB: 'proba' },
    token: 'demo',
    log: ciche,
    teraz: () => new Date('2026-11-12T12:00:00Z'),
  };
  const bazy = [];
  const nowaBaza = () => {
    const db = new DatabaseSync(':memory:');
    bazy.push(db);
    return db;
  };
  afterAll(() => bazy.forEach((db) => db.close()));
  const fixture = (plik) =>
    JSON.parse(fs.readFileSync(new URL(`../fixtures/fakturownia/${plik}`, import.meta.url), 'utf8')).wymiany;
  const pomiar = fixture('F04-faktura-minimalna.json').find((w) => w.zadanie.metoda === 'POST');
  const invoice = pomiar.zadanie.cialo.invoice;
  it('dzieli stan i numerację między połączeniami tej samej bazy, chroni oid', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baza-'));
    const plik = path.join(dir, 'atrapa.sqlite');
    const db1 = new DatabaseSync(plik),
      db2 = new DatabaseSync(plik);
    try {
      const a = createAtrapaFakturowni({ ...opcje, db: db1 });
      const f = await a.wystaw({ ...invoice, oid: 'demo-wspolne', oid_unique: 'yes' });
      const b = createAtrapaFakturowni({ ...opcje, db: db2 });
      expect(await b.pobierzFakture(f.id)).toEqual(f);
      const drugi = await b.wystaw(invoice);
      expect(drugi.id).toBe(f.id + 1);
      expect(drugi.number).toBe('2/11/2026');
      await expect(b.wystaw({ ...invoice, oid: 'demo-wspolne', oid_unique: 'yes' })).rejects.toMatchObject({
        status: 422,
      });
      expect((await b.listaFaktur()).map((d) => d.id)).toEqual([drugi.id, f.id]);
      const { odpowiedzFakturowni: wyslany } = await a.wyslijDokumentDoKsef(f.id);
      expect(wyslany).toMatchObject({ gov_status: 'ok', gov_id: `ATRAPA-20261112-${f.id}` });
      expect(await b.pobierzFakture(f.id)).toMatchObject({ gov_status: 'ok', gov_id: wyslany.gov_id });
    } finally {
      db1.close();
      db2.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('liczy netto i VAT pozycji oraz numeruje korekty niezależnie od faktur', async () => {
    const db = nowaBaza();
    const a = createAtrapaFakturowni({ ...opcje, db });
    const f = await a.wystaw({
      ...invoice,
      positions: [{ name: 'Towar demo', quantity: 2, total_price_gross: 246, tax: 23 }],
    });
    expect(f.positions[0]).toMatchObject({
      total_price_net: '200.0',
      total_price_tax: '46.0',
      price_net: '100.0',
      price_tax: '23.0',
    });
    const pomiar = fixture('F15-korekta.json').find(
      (w) => w.zadanie.cialo?.invoice?.kind === 'correction' && w.odpowiedz.status === 201,
    );
    const dane = { ...pomiar.zadanie.cialo.invoice, from_invoice_id: f.id, number: undefined };
    const k1 = await a.wystawKorekte(dane);
    const b = createAtrapaFakturowni({ ...opcje, db });
    const k2 = await b.wystawKorekte(dane);
    expect([k1.number, k2.number]).toEqual(['K1', 'K2']);
    expect(k1.positions[0].price_gross).toBe(pomiar.odpowiedz.cialo.positions[0].price_gross);
    expect((await b.wystaw(invoice)).number).toBe('2/11/2026');
  });

  it('dla token null odpowiada 401 bez wyjątku', async () => {
    const transport = createTransportAtrapyFakturowni({ ...opcje, db: nowaBaza(), token: null });
    expect((await transport('https://demo.fakturownia.pl/invoices.json')).status).toBe(401);
  });

  it('reset próby usuwa dokumenty, klientów i numerację Fakturowni', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-'));
    const baza = path.join(dir, 'oms.sqlite');
    try {
      const db = openOmsDb(baza);
      await createAtrapaFakturowni({ ...opcje, db }).wystaw(invoice);
      zlecResetDemo(db, { login: 'operator-demo' });
      db.close();
      fs.writeFileSync(`${baza}.reset-proba`, '');
      expect(await wykonajZlecenieResetu({ baza, utworzBaze: () => openOmsDb(baza).close() })).toBeTruthy();
      const nowe = openOmsDb(baza);
      try {
        const a = createAtrapaFakturowni({ ...opcje, db: nowe });
        expect(await a.listaFaktur()).toEqual([]);
        expect(await a.znajdzKlientowPoNip(invoice.buyer_tax_no)).toEqual([]);
        expect(await a.wystaw(invoice)).toMatchObject({ id: 1, number: '1/11/2026' });
      } finally {
        nowe.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  const serwerFakturowniZ = () => {
    const transport = createTransportAtrapyFakturowni({ ...opcje, db: nowaBaza() });
    const wywolania = [];
    return {
      wywolania,
      fetchImpl: async (url, init) => {
        wywolania.push(new URL(url));
        return transport(url, init);
      },
    };
  };

  it('ma każdą metodę klienta i odmawia poza próbą', () => {
    const a = createAtrapaFakturowni({ ...opcje, db: nowaBaza() });
    const klient = createFakturowniaClient({
      token: 'demo',
      domena: 'demo',
      fetchImpl: async () => {
        throw Error('sieć');
      },
    });
    expect(metody(klient).filter((m) => !metody(a).includes(m))).toEqual([]);
    expect(() => createAtrapaFakturowni({ env: {} })).toThrow('OMS_TRYB=proba');
    expect(() => createTransportAtrapyFakturowni({ env: {} })).toThrow('OMS_TRYB=proba');
  });

  it('prawdziwy klient na encjach atrapy oddaje te same dokumenty, płatność i KSeF', async () => {
    const a = createAtrapaFakturowni({ ...opcje, db: nowaBaza() });
    const serwer = serwerFakturowniZ();
    const klient = createFakturowniaClient({ token: 'demo', domena: 'demo', fetchImpl: serwer.fetchImpl });
    const logi = [];
    const zLogiem = createAtrapaFakturowni({ ...opcje, db: nowaBaza(), log: (t) => logi.push(t) });
    await zLogiem.wystaw(invoice);
    expect(logi.join('\n')).toMatch(/atrapa Fakturowni:.*nic nie poszło/);
    expect(await a.sprawdzPolaczenie()).toEqual(await klient.sprawdzPolaczenie());
    const dokument = await a.wystaw(invoice);
    expect(await klient.wystaw(invoice)).toEqual(dokument);
    expect(dokument).toMatchObject({
      id: expect.any(Number),
      number: expect.any(String),
      gov_status: null,
      price_gross: pomiar.odpowiedz.cialo.price_gross,
      paid: pomiar.odpowiedz.cialo.paid,
    });
    expect(await a.pobierzFakture(dokument.id)).toEqual(await klient.pobierzFakture(dokument.id));
    const zaplata = await a.oznaczZaplacona(dokument.id);
    expect(await klient.oznaczZaplacona(dokument.id)).toEqual(zaplata);
    const odpowiedzZaplaty = fixture('F09-zaplata.json').find((w) => w.zadanie.url.includes('change_status')).odpowiedz
      .cialo;
    expect(zaplata).toEqual({ ...odpowiedzZaplaty, id: dokument.id });
    expect(await klient.pobierzFakture(dokument.id)).toMatchObject({
      status: 'paid',
      paid: dokument.price_gross,
      paid_date: '2026-11-12',
      gov_status: null,
    });
    // Data zapłaty z zamówienia (PUT paid_date po change_status) — atrapa ją zapisuje.
    const zData = await a.oznaczZaplacona(dokument.id, { paidDate: '2026-11-10' });
    expect(zData).toMatchObject({ id: dokument.id, paid_date: '2026-11-10' });
    expect(await klient.oznaczZaplacona(dokument.id, { paidDate: '2026-11-10' })).toEqual(zData);
    expect(await a.pobierzFakture(dokument.id)).toMatchObject({ status: 'paid', paid_date: '2026-11-10' });
    const pomiarKorekty = fixture('F15-korekta.json').find(
      (w) => w.zadanie.cialo?.invoice?.kind === 'correction' && w.odpowiedz.status === 201,
    );
    const korekta = { ...pomiarKorekty.zadanie.cialo.invoice, from_invoice_id: dokument.id, number: 'K1' };
    expect(await a.wystawKorekte(korekta)).toEqual(await klient.wystawKorekte(korekta));
    expect((await a.listaFaktur()).find((d) => d.number === 'K1').kind).toBe('correction');
    expect(await a.iluMaNumer(dokument.number)).toBe(await klient.iluMaNumer(dokument.number));
    expect(await klient.iluMaNumer(dokument.number)).toBe(1);
    expect(await klient.iluMaNumer('nie-ma')).toBe(0);
    expect(await a.znajdzKlientowPoNip(invoice.buyer_tax_no)).toEqual(
      await klient.znajdzKlientowPoNip(invoice.buyer_tax_no),
    );
    expect(await klient.znajdzKlientowPoNip('nie-ma')).toEqual([]);
    expect((await klient.znajdzKlientowPoNip(invoice.buyer_tax_no))[0]).toMatchObject({
      tax_no: invoice.buyer_tax_no,
      name: invoice.buyer_name,
    });
    expect(await a.wyslijDokumentDoKsef(dokument.id)).toEqual(await klient.wyslijDokumentDoKsef(dokument.id));
    expect((await klient.pobierzFakture(dokument.id)).gov_status).toBe('ok');
    for (const c of [a, klient]) {
      const pdf = await c.pobierzPdf(dokument.id);
      expect(Buffer.isBuffer(pdf)).toBe(true);
      expect(pdf.toString('latin1')).toMatch(/^%PDF-[\s\S]*%%EOF\s*$/);
      await expect(c.pobierzFakture('99999')).rejects.toMatchObject({ status: 404 });
    }
  });

  it('odtwarza HTTP 201, duplikat 422 z F11, 401 z F02 i puste strony z F07', async () => {
    const serwer = serwerFakturowniZ();
    const klient = createFakturowniaClient({ token: 'demo', domena: 'demo', fetchImpl: serwer.fetchImpl });
    const naglowki = { Authorization: 'Bearer demo' };
    const res = await serwer.fetchImpl('https://demo.fakturownia.pl/invoices.json', {
      method: 'POST',
      headers: naglowki,
      body: JSON.stringify({ invoice: { ...invoice, oid: 'zam-demo', oid_unique: 'yes' } }),
    });
    expect(res.status).toBe(pomiar.odpowiedz.status);
    const duplikat = fixture('F11-podwojne-wystawienie.json').find((w) => w.odpowiedz.status === 422).odpowiedz.cialo;
    await expect(klient.wystaw({ ...invoice, oid: 'zam-demo', oid_unique: 'yes' })).rejects.toMatchObject({
      status: 422,
      tresc: duplikat,
    });
    await klient.wystaw({ ...invoice, oid: 'zam-demo' });
    for (let i = 2; i < 100; i++) await klient.wystaw({ ...invoice, number: `DEMO/${i}` });
    serwer.wywolania.length = 0;
    expect(await klient.listaFaktur()).toHaveLength(100);
    expect(serwer.wywolania.map((u) => u.searchParams.get('page'))).toEqual(['1', '2']);
    const pusta = await serwer.fetchImpl('https://demo.fakturownia.pl/invoices.json?page=3&per_page=100', {
      headers: naglowki,
    });
    expect(await pusta.json()).toEqual([]);
    await klient.wystaw(invoice);
    expect(await klient.listaFaktur()).toHaveLength(101);
    expect(await klient.listaFaktur({ number: 'nie-ma' })).toEqual([]);
    for (const token of ['zle', '']) {
      const odmowa = await serwer.fetchImpl('https://demo.fakturownia.pl/invoices.json', {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(odmowa.status).toBe(401);
    }
    await expect(
      createFakturowniaClient({ token: 'zle', domena: 'demo', fetchImpl: serwer.fetchImpl }).sprawdzPolaczenie(),
    ).rejects.toMatchObject({ status: 401 });
  });
});

describe('nadanie WzA atrapy', () => {
  it('reset demo usuwa stan przesyłek atrapy', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wza-reset-'));
    const baza = path.join(dir, 'oms.sqlite');
    try {
      const stare = openOmsDb(baza);
      const a = createAtrapaAllegro({ db: stare, kanal: 'allegro', env: ENV_DEMO, log: ciche });
      await a.utworzPrzesylke({ commandId: 'przed-resetem', input: { deliveryMethodId: 'demo' } });
      zlecResetDemo(stare, { login: 'operator-demo' });
      stare.close();
      expect(
        await wykonajZlecenieResetu({
          baza,
          utworzBaze: () => {
            openOmsDb(baza).close();
          },
        }),
      ).toBeTruthy();
      const nowe = openOmsDb(baza);
      try {
        const po = createAtrapaAllegro({ db: nowe, kanal: 'allegro', env: ENV_DEMO, log: ciche });
        expect(nowe.prepare('SELECT count(*) AS n FROM atrapa_allegro_przesylki').get().n).toBe(0);
        await expect(po.stanTworzeniaPrzesylki('przed-resetem')).rejects.toThrow();
      } finally {
        nowe.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it('zachowuje commandId i przesyłkę po odtworzeniu klienta, oddaje PDF i ZPL', async () => {
    const baza = openOmsDb(':memory:');
    try {
      const opcje = { db: baza, kanal: 'allegro', env: ENV_DEMO, log: ciche };
      const a = createAtrapaAllegro(opcje);
      const input = {
        deliveryMethodId: '03f26351-f683-4db2-8895-f2c599280e3c',
        labelFormat: 'PDF',
        packages: [{ weight: { value: 1, unit: 'KILOGRAMS' } }],
      };
      const pierwszy = await a.utworzPrzesylke({ commandId: 'demo-command', input });
      const drugi = await createAtrapaAllegro(opcje).utworzPrzesylke({ commandId: 'demo-command', input });
      expect(drugi).toEqual(pierwszy);
      expect(pierwszy).toEqual({
        commandId: 'demo-command',
        status: 'SUCCESS',
        errors: null,
        shipmentId: expect.any(String),
      });
      expect(await a.stanTworzeniaPrzesylki('demo-command')).toEqual(pierwszy);
      const p = await a.pobierzPrzesylkeWza(pierwszy.shipmentId);
      expect(p).toMatchObject({
        id: pierwszy.shipmentId,
        labelFormat: 'PDF',
        packages: [{ waybill: expect.stringContaining('ATRAPA') }],
      });
      expect(baza.prepare('SELECT count(*) AS n FROM atrapa_allegro_przesylki').get().n).toBe(1);
      const pdf = await a.pobierzEtykieteWza([p.id]);
      expect(Buffer.isBuffer(pdf)).toBe(true);
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(tekstPdf(pdf).split('\n')).toContain('ATRAPA');
      const zpl = (await a.pobierzEtykieteWza([p.id], 'ZPL')).toString();
      expect(zpl).toContain('^XA');
      expect(zpl).toContain('ATRAPA');
      expect(zpl).toContain('^XZ');
      await expect(a.utworzPrzesylke({ input })).rejects.toThrow('commandId');
      await expect(a.utworzPrzesylke({ commandId: 'brak-uslugi' })).rejects.toThrow('deliveryMethodId');
      await expect(a.pobierzEtykieteWza([])).rejects.toThrow();
      await expect(a.pobierzPrzesylkeWza('nieznana')).rejects.toThrow();
      await expect(
        createAtrapaAllegro({ ...opcje, kanal: 'inne-konto' }).stanTworzeniaPrzesylki('demo-command'),
      ).rejects.toThrow();
      expect(() => createAtrapaAllegro({ ...opcje, env: {} })).toThrow('OMS_TRYB=proba');
    } finally {
      baza.close();
    }
  });
});

let katalog, db, infakt;
beforeAll(async () => {
  katalog = fs.mkdtempSync(path.join(os.tmpdir(), 'oms-atrapy-kontrakt-'));
  const env = { ...ENV_DEMO, OMS_PROFORMY_KATALOG: katalog, OMS_ETYKIETY_KATALOG: katalog };
  await utworzBazeDemo({ baza: path.join(katalog, 'oms.sqlite'), dzis: DZIS, env });
  db = new DatabaseSync(path.join(katalog, 'oms.sqlite'));
  infakt = createAtrapaInfaktu({ db, env: ENV_DEMO, log: ciche });
}, 60000);
afterAll(() => {
  db?.close();
  fs.rmSync(katalog, { recursive: true, force: true });
});

describe('komplet metod', () => {
  it('atrapa ERLI ma każdą metodę createErliClient', () => {
    const baza = new DatabaseSync(':memory:');
    try {
      const atrapa = createAtrapaErli({ db: baza, kanal: 'polcien', env: { OMS_TRYB: 'proba' } });
      expect(metody(createErliClient()).filter((m) => !metody(atrapa).includes(m))).toEqual([]);
    } finally {
      baza.close();
    }
  });
  it('status korekty atrapy wskazuje zapisany dokument także po odtworzeniu klienta', async () => {
    const [faktura] = await infakt.listaFaktur();
    const zlecenie = await infakt.wystawKorekte({
      corrected_invoice_uuid: faktura.uuid,
      services: [],
      notes: 'Zwrot towaru',
    });
    const status = await infakt.statusKorekty(zlecenie.referencja);
    expect(zlecenie.referencja).toMatch(/^atrapa-/);
    expect(status).toEqual({ stan: 'wystawiona', uuid: expect.any(String), bledy: [] });
    expect((await infakt.listaKorekt()).some((k) => k.uuid === status.uuid)).toBe(true);
    const odtworzony = createAtrapaInfaktu({ db, env: ENV_DEMO, log: ciche });
    expect(await odtworzony.statusKorekty(zlecenie.referencja)).toEqual(status);
    expect(await odtworzony.statusKorekty('atrapa-nieznana')).toEqual({ stan: 'nieznany', uuid: null, bledy: [] });
    expect(await odtworzony.statusKorekty('')).toEqual({ stan: 'nieznany', uuid: null, bledy: [] });
  });
  it('atrapa inFaktu ma każdą metodę createInfaktClient', () => {
    const prawdziwy = metody(
      createInfaktClient({
        apiKey: 'x',
        fetchImpl: async () => {
          throw new Error('sieć');
        },
      }),
    );
    expect(prawdziwy.length).toBeGreaterThanOrEqual(13);
    expect(prawdziwy.filter((m) => !metody(infakt).includes(m))).toEqual([]);
  });

  it('atrapa Woo ma każdą metodę createWooClient; odmowy to podzbiór metod klienta', async () => {
    const prawdziwy = metody(
      createWooClient({
        baseUrl: 'https://x.invalid',
        ck: 'a',
        cs: 'b',
        fetchImpl: async () => {
          throw new Error('sieć');
        },
      }),
    );
    const klientAtrapy = createAtrapaWoo({ db, kanal: 'polcien', env: ENV_DEMO, log: ciche });
    const atrapa = metody(klientAtrapy);
    expect(prawdziwy).toEqual(
      expect.arrayContaining(['sprawdzPolaczenie', 'pobierzMetodyWysylki', 'pobierzBramkiPlatnosci']),
    );
    expect(atrapa).toContain('pobierzBramkiPlatnosci');
    expect(await klientAtrapy.pobierzBramkiPlatnosci()).toEqual([
      { id: 'cod', tytul: 'Płatność przy odbiorze', nazwaWoo: 'Pobranie', wlaczona: true },
      { id: 'bacs', tytul: 'Przelew bankowy', nazwaWoo: 'Przelew', wlaczona: true },
    ]);
    expect(prawdziwy.length).toBeGreaterThanOrEqual(10);
    expect(prawdziwy.filter((m) => !atrapa.includes(m))).toEqual([]);
    expect(ODMOWY_WOO.filter((m) => !prawdziwy.includes(m))).toEqual([]);
  });

  it('atrapa Woo pokazuje różnice między kartami demo a odczytem sklepu', async () => {
    const woo = createAtrapaWoo({ db, kanal: 'polcien', env: ENV_DEMO, log: ciche });
    const karty = db.prepare(
      `SELECT k.sku, k.marka, k.waga_g, k.wysokosc_mm, k.szerokosc_mm, k.glebokosc_mm, p.produkt_id
      FROM karty_produktow k JOIN produkty_sklepowe p ON p.karta_id = k.id
      WHERE p.kanal = 'polcien' AND k.sku = ?`,
    );
    const odczyt = async (sku) => {
      const karta = karty.get(sku);
      return [karta, await woo.pobierzProdukt(karta.produkt_id)];
    };
    const marki = await woo.pobierzMarki();
    expect(marki).toEqual([
      expect.objectContaining({ id: 1, name: 'Lumenka' }),
      expect.objectContaining({ id: 2, name: 'Półcień' }),
    ]);
    const [zMarka, produkt] = await odczyt('LMP-STO-001');
    expect(zMarka.marka).toBe('Pracownia Półcień');
    expect(marki.map((m) => m.name)).not.toContain(zMarka.marka);
    expect(produkt.brands).toEqual([{ id: 2, name: 'Półcień', slug: 'polcien' }]);
    const [zWaga, lzejsza] = await odczyt('LMP-STO-002');
    expect(Number(lzejsza.weight) * 1000).toBeLessThan(zWaga.waga_g);
    const [zWymiarami, nizsza] = await odczyt('LMP-STO-003');
    expect(Number(nizsza.dimensions.length) * 10).toBeLessThan(zWymiarami.wysokosc_mm);
    expect(Number(nizsza.dimensions.width) * 10).toBe(zWymiarami.szerokosc_mm);
    expect(Number(nizsza.dimensions.height) * 10).toBe(zWymiarami.glebokosc_mm);
    const [zSku, bezSku] = await odczyt('LMP-STO-005');
    expect(zSku.sku).toBe('LMP-STO-005');
    expect(bezSku.sku).toBe('');
    expect(await woo.ustawienieSklepu('woocommerce_weight_unit')).toBe('kg');
    expect(await woo.ustawienieSklepu('woocommerce_dimension_unit')).toBe('cm');
  });

  it('atrapa klienta Woo zapisuje pomiary i markę oraz odróżnia wariant od rodzica', async () => {
    const baza = new DatabaseSync(':memory:');
    try {
      const woo = createAtrapaWoo({ db: baza, kanal: 'polcien', env: ENV_DEMO, log: ciche });
      const [[rodzic, [wariant]]] = katalogWoo('polcien').warianty;
      const sciezka = `products/${rodzic}`;
      const sciezkaWariantu = `${sciezka}/variations/${wariant.id}`;
      expect(await woo.pobierzProdukt(rodzic)).toEqual(await woo.pobierzProdukt(sciezka));
      expect(await woo.pobierzWariant(rodzic, wariant.id)).toMatchObject({ id: wariant.id, weight: wariant.weight });
      const pola = { sku: 'LMP-ORBI-02', weight: '1.7', dimensions: { length: '30', width: '20', height: '10' } };
      await woo.zapiszProdukt(sciezka, { ...pola, brands: [{ id: 1 }] });
      await woo.zapiszProdukt(sciezkaWariantu, { ...pola, brands: [{ id: 2 }] });
      const po = await woo.pobierzProdukt(rodzic);
      expect(po).toMatchObject({ ...pola, brands: [{ id: 1, name: 'Lumenka', slug: 'lumenka' }] });
      const poWariantu = await woo.pobierzWariant(rodzic, wariant.id);
      expect(poWariantu).toMatchObject(pola);
      expect(poWariantu).not.toHaveProperty('brands');
      await expect(woo.zapiszProdukt(sciezka, { weight: '9', brands: [{ id: 999 }] })).rejects.toMatchObject({
        status: 400,
        code: 'woocommerce_rest_invalid_term',
      });
      expect(await woo.pobierzProdukt(rodzic)).toEqual(po);
    } finally {
      baza.close();
    }
  });

  // Kategorie produktów sklepu — kształt `GET /products/categories` (nazwa z encjami HTML, count).
  it('atrapa Woo oddaje kategorie produktów: te z katalogu z liczbą produktów, nazwę z encją i pustą', async () => {
    const lista = await createAtrapaWoo({
      db,
      kanal: 'polcien',
      env: ENV_DEMO,
      log: ciche,
    }).pobierzKategorieProduktow();
    const zKatalogu = new Set(katalogWoo('polcien').produkty.flatMap((p) => p.categories.map((k) => k.id)));
    expect(lista.length).toBeGreaterThan(zKatalogu.size);
    for (const k of lista)
      expect(k).toEqual({
        id: expect.any(Number),
        name: expect.any(String),
        slug: expect.any(String),
        parent: expect.any(Number),
        count: expect.any(Number),
      });
    expect(lista.filter((k) => zKatalogu.has(k.id)).every((k) => k.count > 0)).toBe(true);
    expect(lista.some((k) => k.name.includes('&amp;'))).toBe(true);
    expect(lista.some((k) => k.count === 0)).toBe(true);
  });

  // Cena i status produktu: atrapa ma te same granice pól co klient, a szkic znika z katalogu `publish`
  // jak w sklepie. Osobna baza w pamięci, żeby szkic nie przeciekł do innych testów.
  describe('atrapa Woo — cena regularna, status produktu, powiązane szkice', () => {
    const nowaAtrapa = (baza, opcje = {}) =>
      createAtrapaWoo({ db: baza, kanal: 'polcien', env: ENV_DEMO, log: ciche, ...opcje });
    const prawdziwy = createWooClient({
      baseUrl: 'https://x.invalid',
      ck: 'a',
      cs: 'b',
      fetchImpl: async () => {
        throw new Error('sieć — żądanie nie powinno wyjść');
      },
    });
    const zBaza = async (fn) => {
      const baza = new DatabaseSync(':memory:');
      try {
        await fn(baza);
      } finally {
        baza.close();
      }
    };

    it('atrapa ma trzy nowe metody klienta', () =>
      zBaza(async (baza) => {
        const atrapa = metody(nowaAtrapa(baza));
        for (const m of ['zapiszCenyHurtem', 'ustawStatusProduktu', 'pobierzProduktyPowiazane']) {
          expect(metody(prawdziwy)).toContain(m);
          expect(atrapa).toContain(m);
        }
      }));

    it('te same odmowy co klient: obce pola (sale_price, price), zła cena, status spoza publish/draft', () =>
      zBaza(async (baza) => {
        const atrapa = nowaAtrapa(baza);
        const [produkt] = await atrapa.pobierzWszystkieProdukty();
        const zle = [
          [{ id: produkt.id, regular_price: '110.00', sale_price: '99.00' }],
          [{ id: produkt.id, regular_price: '110.00', price: '110.00' }],
          [{ id: produkt.id, regular_price: '110' }],
          [{ id: produkt.id, regular_price: '0.00' }],
          [{ id: 'x/../orders', regular_price: '1.00' }],
        ];
        for (const lista of zle) {
          const [odAtrapy, odKlienta] = await Promise.all(
            [atrapa, prawdziwy].map((k) =>
              k.zapiszCenyHurtem(null, lista).then(
                () => 'zapisane',
                (e) => e.message,
              ),
            ),
          );
          expect(odAtrapy, JSON.stringify(lista)).not.toBe('zapisane');
          expect(odAtrapy).toBe(odKlienta);
        }
        for (const status of ['pending', 'private', 'trash']) {
          const [odAtrapy, odKlienta] = await Promise.all(
            [atrapa, prawdziwy].map((k) =>
              k.ustawStatusProduktu(produkt.id, status).then(
                () => 'zapisane',
                (e) => e.message,
              ),
            ),
          );
          expect(odAtrapy, status).not.toBe('zapisane');
          expect(odAtrapy).toBe(odKlienta);
        }
        expect(baza.prepare('SELECT COUNT(*) AS n FROM atrapa_kanaly_zmiany').get().n).toBe(0);
      }));

    it('zapis ceny zmienia tylko regular_price (i liczoną z niej price), nigdy sale_price', () =>
      zBaza(async (baza) => {
        const atrapa = nowaAtrapa(baza);
        const produkty = await atrapa.pobierzWszystkieProdukty();
        const prosty = produkty.find((p) => p.type === 'simple');
        const rodzic = produkty.find((p) => p.type === 'variable');
        const [wariant] = await atrapa.pobierzWarianty(rodzic.id);
        expect(
          await atrapa.zapiszCenyHurtem(null, [
            { id: prosty.id, regular_price: '110.00' },
            { id: 999999, regular_price: '5.00' },
          ]),
        ).toEqual([
          { id: prosty.id, ok: true, cena: '110.00' },
          { id: 999999, ok: false, blad: expect.any(String) },
        ]);
        expect(await atrapa.zapiszCenyHurtem(rodzic.id, [{ id: wariant.id, regular_price: '45.50' }])).toEqual([
          { id: wariant.id, ok: true, cena: '45.50' },
        ]);
        const drugi = nowaAtrapa(baza);
        expect((await drugi.pobierzStany([prosty.id]))[0]).toEqual({
          ...prosty,
          regular_price: '110.00',
          price: '110.00',
        });
        expect((await drugi.pobierzStanyWariantow(rodzic.id, [wariant.id]))[0]).toMatchObject({
          regular_price: '45.50',
          price: '45.50',
        });
        const zapisanePola = baza
          .prepare('SELECT pola_json FROM atrapa_kanaly_zmiany')
          .all()
          .flatMap((w) => Object.keys(JSON.parse(w.pola_json)));
        expect(zapisanePola).not.toContain('sale_price');
      }));

    it('szkic znika z katalogu publish i z miniatur, ale czyta go pobierzProduktyPowiazane; publish przywraca', () =>
      zBaza(async (baza) => {
        const atrapa = nowaAtrapa(baza);
        const [produkt, inny] = await atrapa.pobierzWszystkieProdukty();
        expect(await atrapa.pobierzProduktyPowiazane([produkt.id])).toEqual([]);
        expect(await atrapa.ustawStatusProduktu(produkt.id, 'draft')).toMatchObject({
          id: produkt.id,
          status: 'draft',
        });
        const katalogPublish = await atrapa.pobierzWszystkieProdukty();
        expect(katalogPublish.map((p) => p.id)).not.toContain(produkt.id);
        expect(katalogPublish.every((p) => p.status === 'publish')).toBe(true);
        expect((await atrapa.pobierzMiniatury()).has(String(produkt.id))).toBe(false);
        expect(await atrapa.pobierzProduktyPowiazane([produkt.id, inny.id])).toEqual([{ ...produkt, status: 'draft' }]);
        await atrapa.ustawStatusProduktu(produkt.id, 'publish');
        expect((await atrapa.pobierzWszystkieProdukty()).map((p) => p.id)).toContain(produkt.id);
        await expect(atrapa.ustawStatusProduktu(999999, 'draft')).rejects.toThrow(/404/);
      }));

    it('klucz „Odczyt”: atrapa odmawia zapisu ceny i statusu, odczyt szkiców działa', () =>
      zBaza(async (baza) => {
        const atrapa = nowaAtrapa(baza, { uprawnienia: 'odczyt' });
        expect(atrapa.tylkoOdczyt).toBe(true);
        const [produkt] = await atrapa.pobierzWszystkieProdukty();
        await expect(
          atrapa.zapiszCenyHurtem(null, [{ id: produkt.id, regular_price: '110.00' }]),
        ).rejects.toMatchObject({ name: 'WooTylkoOdczyt' });
        await expect(atrapa.ustawStatusProduktu(produkt.id, 'draft')).rejects.toMatchObject({
          name: 'WooTylkoOdczyt',
        });
        expect(await atrapa.pobierzProduktyPowiazane([produkt.id])).toEqual([]);
        expect(baza.prepare('SELECT COUNT(*) AS n FROM atrapa_kanaly_zmiany').get().n).toBe(0);
      }));
  });

  // Wystawianie ofert działa w piaskownicy na atrapie — żadna metoda E3 nie jest już odmową.
  it('ODMOWY_ALLEGRO nie zawiera metod ofert; atrapa ma je wszystkie, demo ma mapę, marki i 4 oferty', async () => {
    const prawdziwy = metody(
      createAllegroClient({
        ustawienia: { api: 'https://x.invalid', userAgent: 'a/1 (+https://x.invalid)' },
        tokeny: { waznyToken: async () => 't' },
        fetchImpl: async () => {
          throw new Error('sieć');
        },
      }),
    );
    expect(METODY_OFERT_ALLEGRO).toHaveLength(21); // E4.19: +komendaPublikacji
    expect(METODY_OFERT_ALLEGRO.filter((m) => !prawdziwy.includes(m))).toEqual([]);
    expect(ODMOWY_ALLEGRO.filter((m) => METODY_OFERT_ALLEGRO.includes(m))).toEqual([]);
    const allegro = createAtrapaAllegro({ db, kanal: 'allegro', env: ENV_DEMO, log: ciche });
    expect((await allegro.pobierzCenniki()).map((c) => c.name)).toEqual(['Standard']);
    expect(
      db.prepare('SELECT kategoria_karty, srodowisko, kategoria_allegro_id FROM allegro_mapa_kategorii').all(),
    ).toEqual([{ kategoria_karty: 'Lampy wiszące', srodowisko: 'produkcja', kategoria_allegro_id: '257' }]);
    const marki = db
      .prepare('SELECT marka, parametr_id, wartosc_id, kategorie_sprawdzone_json FROM allegro_marki ORDER BY marka')
      .all();
    expect(marki).toHaveLength(2);
    const slownik = (await allegro.pobierzParametryKategorii('257')).parameters.find(
      (p) => p.id === '248811',
    ).dictionary;
    for (const m of marki) {
      expect(m).toMatchObject({ parametr_id: '248811', kategorie_sprawdzone_json: '["257"]' });
      expect(slownik.find((v) => v.id === m.wartosc_id)?.value, m.marka).toBe(m.marka);
    }
    const oferty = db
      .prepare(
        `SELECT o.stan, o.id_zewnetrzne, o.problemy_json FROM oferty_kanalow o
      WHERE o.kanal = 'allegro' AND o.pochodzenie = 'oms' ORDER BY o.id`,
      )
      .all();
    expect(oferty.map((o) => o.stan).sort()).toEqual(['aktywna', 'nieaktywna', 'problem', 'szkic']);
    expect(JSON.parse(oferty.find((o) => o.stan === 'problem').problemy_json).length).toBeGreaterThan(0);
    expect(oferty.find((o) => o.stan === 'szkic').id_zewnetrzne).toMatch(/^ext:/);
    const status = async (stan) =>
      (await allegro.pobierzOferte(oferty.find((o) => o.stan === stan).id_zewnetrzne)).publication.status;
    expect(await status('aktywna')).toBe('ACTIVE');
    expect(await status('nieaktywna')).toBe('INACTIVE');
  });

  it('atrapa Allegro ma każdą metodę createAllegroClient; odmowy to podzbiór metod klienta', () => {
    const prawdziwy = metody(
      createAllegroClient({
        ustawienia: { api: 'https://x.invalid', userAgent: 'a/1 (+https://x.invalid)' },
        tokeny: { waznyToken: async () => 't' },
        fetchImpl: async () => {
          throw new Error('sieć');
        },
      }),
    );
    const atrapa = metody(createAtrapaAllegro({ db, kanal: 'allegro', env: ENV_DEMO, log: ciche }));
    expect(prawdziwy.length).toBeGreaterThanOrEqual(26);
    expect(prawdziwy.filter((m) => !atrapa.includes(m))).toEqual([]);
    expect(ODMOWY_ALLEGRO.filter((m) => !prawdziwy.includes(m))).toEqual([]);
  });

  // Pełny odczyt oferty i kategorii w piaskownicy — kształt jak `GET /sale/product-offers/{id}`.
  it('atrapa Allegro oddaje ofertę, kategorię i parametry w pełnym kształcie; obce id = 404', async () => {
    const allegro = createAtrapaAllegro({ db, kanal: 'allegro', env: ENV_DEMO, log: ciche });
    const [pierwsza] = await allegro.pobierzOferty();
    const oferta = await allegro.pobierzOferte(pierwsza.id);
    const sciezka = [];
    for (let id = oferta.category.id; id; id = sciezka[0].parent?.id)
      sciezka.unshift(await allegro.pobierzKategorie(id));
    const kategoria = opisKategorii(sciezka, await allegro.pobierzParametryKategorii(oferta.category.id));
    const w = trescOfertyAllegro(oferta, kategoria);
    expect(w.pola).toEqual({
      nazwa: pierwsza.name,
      ean: expect.stringMatching(/^\d{13}$/),
      cena_gr: expect.any(Number),
      stawka_vat: '23',
    });
    expect(poprawnyEan(w.pola.ean)).toBe(true);
    // Demo ma 2–3 zdjęcia na ofertę; pierwsze = zdjęcie główne.
    expect(w.zdjecia[0]).toBe(pierwsza.primaryImage.url);
    expect(w.zdjecia.length).toBeGreaterThanOrEqual(2);
    expect(w.zdjecia.length).toBeLessThanOrEqual(3);
    expect(w.opisSekcje.sekcje[0].elementy.map((e) => e.typ)).toEqual(['zdjecie', 'tekst']);
    expect(w.daneKanalu).toMatchObject({ kategoria_id: '257', oferta_id: pierwsza.id, ai_wspoltworzone: 0 });
    expect(w.daneKanalu.sciezka.map((k) => k.nazwa)).toEqual(['Dom i Ogród', 'Oświetlenie', 'Lampy']);
    expect(w.daneKanalu.parametry.produkt.map((p) => p.id)).toContain('225693');
    expect(w.daneKanalu.parametry.oferta.map((p) => p.id)).toContain('11323');
    for (const p of [...w.daneKanalu.parametry.produkt, ...w.daneKanalu.parametry.oferta])
      expect(p.typ, p.id).not.toBeNull();
    for (const zle of [
      () => allegro.pobierzOferte('1'),
      () => allegro.pobierzKategorie('1'),
      () => allegro.pobierzParametryKategorii('1'),
    ]) {
      expect((await zle().catch((e) => e))?.status).toBe(404);
    }
  });

  // Kurier DPD z Ustawień w piaskownicy.
  it('atrapa DPD ma każdą metodę createDpdClient; nadanie odmawia 400, sprawdzenie nie wychodzi do sieci', async () => {
    const opcje = {
      url: 'https://x.invalid',
      login: 'l',
      haslo: 'h',
      fid: '1',
      infoUrl: '',
      channel: '',
      nadawca: { nazwa: 'N', ulica: 'U 1', kod: '00-001', miasto: 'M' },
      fetchImpl: async () => {
        throw new Error('sieć');
      },
    };
    const prawdziwy = metody(createDpdClient(opcje));
    const atrapa = createAtrapaDpd({ env: ENV_DEMO })(opcje);
    expect(prawdziwy).toEqual(expect.arrayContaining(['nadaj', 'statusPrzesylki', 'sprawdzPolaczenie']));
    expect(prawdziwy.filter((m) => !metody(atrapa).includes(m))).toEqual([]);
    expect(ODMOWY_DPD.filter((m) => !prawdziwy.includes(m))).toEqual([]);
    for (const m of ODMOWY_DPD) {
      const e = await atrapa[m]().catch((x) => x);
      expect(e?.status, m).toBe(400);
      expect(e?.message, m).toContain('Piaskownica');
    }
    await expect(atrapa.sprawdzPolaczenie()).resolves.toEqual({ ok: true });
    await expect(createAtrapaDpd({ env: ENV_DEMO })({ ...opcje, haslo: 'zle' }).sprawdzPolaczenie()).rejects.toThrow(
      'odrzuciło',
    );
    expect(() => createAtrapaDpd({ env: {} })).toThrow('OMS_TRYB=proba');
  });

  it('atrapa DPD: terminy odbioru i zamówienie kuriera — to samo, co prawdziwy klient czyta z jej surowej odpowiedzi', async () => {
    const opcje = {
      url: 'https://x.invalid',
      login: 'login-atrapy',
      haslo: 'haslo-atrapy',
      fid: '424242',
      infoUrl: '',
      channel: '',
      nadawca: { nazwa: 'Pracownia Półcień', ulica: 'Lampowa 1', kod: '00-950', miasto: 'Warszawa' },
    };
    const atrapa = createAtrapaDpd({ env: ENV_DEMO })(opcje);
    const terminy = await atrapa.terminyOdbioru({ kod: '00-950', kraj: 'PL' });
    expect(terminy.przedzialy.map((p) => p.range)).toEqual(['10:00-13:00', '13:00-16:00']);
    const zPrawdziwego = (xml) =>
      createDpdClient({ ...opcje, fetchImpl: async () => new Response(xml, { status: 200 }) });
    expect(await zPrawdziwego(surowaOdpowiedzTerminowDpd()).terminyOdbioru({ kod: '00-950', kraj: 'PL' })).toEqual(
      terminy,
    );

    const zlecenie = {
      dzien: '2026-12-10',
      od: '10:00',
      do: '13:00',
      nadawca: {
        name: 'Pracownia Półcień',
        street: 'Lampowa 1',
        postalCode: '00-950',
        city: 'Warszawa',
        countryCode: 'PL',
        phone: '500600700',
      },
      paczki: { liczba: 1, wagaLaczna: 2, wagaMax: 2, dlugoscMax: 40, szerokoscMax: 30, wysokoscMax: 20 },
    };
    const zamowienie = await atrapa.zamowKuriera(zlecenie);
    expect(zamowienie).toMatchObject({ stan: 'potwierdzony', status: 'OK' });
    expect(zamowienie.numer).toMatch(/^\d+$/);
    expect(await zPrawdziwego(surowaOdpowiedzZamowieniaDpd(zamowienie.numer)).zamowKuriera(zlecenie)).toEqual(
      zamowienie,
    );
    const drugie = await atrapa.zamowKuriera(zlecenie);
    expect(drugie.numer).not.toBe(zamowienie.numer);
  });

  // Kurier InPost z Ustawień w piaskownicy.
  it('atrapa InPost ma każdą metodę createInpostClient; nadanie odmawia 400, sprawdzenie nie wychodzi do sieci', async () => {
    const opcje = {
      url: 'https://x.invalid',
      token: 't',
      organizacja: 1,
      nadawca: { nazwa: 'N', ulica: 'U 1', kod: '00-001', miasto: 'M' },
      fetchImpl: async () => {
        throw new Error('sieć');
      },
    };
    const prawdziwy = metody(createInpostClient(opcje));
    const atrapa = createAtrapaInpost({ env: ENV_DEMO })(opcje);
    expect(prawdziwy).toEqual(
      expect.arrayContaining(['nadaj', 'sprawdzPrzesylke', 'pobierzEtykiete', 'statusPrzesylki', 'sprawdzPolaczenie']),
    );
    expect(prawdziwy.filter((m) => !metody(atrapa).includes(m))).toEqual([]);
    expect(ODMOWY_INPOST.filter((m) => !prawdziwy.includes(m))).toEqual([]);
    expect(ODMOWY_INPOST).toContain('nadaj');
    // Ponowna opłata i anulowanie u kuriera to żądania płatne/nieodwracalne — w piaskownicy tylko odmowa.
    expect(ODMOWY_INPOST).toEqual(expect.arrayContaining(['oplacPonownie', 'anulujNieoplacona']));
    for (const m of ODMOWY_INPOST) {
      const e = await atrapa[m]().catch((x) => x);
      expect(e?.status, m).toBe(400);
      expect(e?.message, m).toContain('Piaskownica');
    }
    await expect(atrapa.sprawdzPolaczenie()).resolves.toEqual({ ok: true });
    await expect(createAtrapaInpost({ env: ENV_DEMO })({ ...opcje, token: 'zle' }).sprawdzPolaczenie()).rejects.toThrow(
      'odrzucił',
    );
    expect(() => createAtrapaInpost({ env: {} })).toThrow('OMS_TRYB=proba');
  });

  // Klucz GUS z Ustawień w piaskownicy — „Sprawdź połączenie” na atrapie, pobranie firmy odmawia jak w demo.
  it('atrapa GUS ma każdą metodę createGusClient i pośrednika z Ustawień; sprawdzenie nie wychodzi do sieci', async () => {
    const prawdziwy = metody(
      createGusClient(
        { klucz: 'k', url: 'https://x.invalid' },
        {
          fetchImpl: async () => {
            throw new Error('sieć');
          },
        },
      ),
    ).filter((m) => !m.startsWith('_')); // `_sesja` to podgląd stanu dla testów klienta, nie metoda usługi
    const atrapa = createAtrapaGus({ env: ENV_DEMO, klucz: 'k' });
    expect(prawdziwy).toEqual(expect.arrayContaining(['firmaPoNip', 'zaloguj', 'sprawdzPolaczenie']));
    expect([...prawdziwy, ...METODY_GUS].filter((m) => !metody(atrapa).includes(m))).toEqual([]);
    await expect(atrapa.sprawdzPolaczenie()).resolves.toEqual({ ok: true });
    await expect(createAtrapaGus({ env: ENV_DEMO, klucz: 'zle' }).sprawdzPolaczenie()).rejects.toThrow('odrzuciła');
    await expect(atrapa.firmaPoNip('1234563218')).rejects.toThrow('wersji demonstracyjnej');
    expect(() => createAtrapaGus({ env: {} })).toThrow('OMS_TRYB=proba');
  });

  // Token KSeF (faktury kosztowe) z Ustawień w piaskownicy — logowanie i lista faktur bez sieci, PDF odmawia.
  it('atrapa KSeF i odmowa piaskownicy mają każdą metodę createKsefClient; logowanie i lista nie wychodzą do sieci', async () => {
    const prawdziwy = metody(
      createKsefClient({
        token: 't',
        nip: '1234563218',
        fetchImpl: async () => {
          throw new Error('sieć');
        },
      }),
    );
    const atrapa = createAtrapaKsef({ env: ENV_DEMO, token: 'zmyslony' });
    expect(prawdziwy).toEqual(['odswiez', 'pobierzMetadane', 'pobierzXml', 'zaloguj']);
    expect(prawdziwy.filter((m) => !metody(atrapa).includes(m))).toEqual([]);
    expect(metody(odmowaKsefWProbie())).toEqual(prawdziwy);
    await expect(atrapa.zaloguj()).resolves.toHaveProperty('accessToken');
    await expect(
      atrapa.pobierzMetadane({ accessToken: 'a', from: '2026-10-19T00:00:00Z', to: '2026-10-20T00:00:00Z' }),
    ).resolves.toMatchObject({ faktury: [], hasMore: false });
    await expect(atrapa.pobierzXml({ accessToken: 'a', ksefNumber: 'K-1' })).rejects.toMatchObject({ status: 400 });
    await expect(createAtrapaKsef({ env: ENV_DEMO, token: 'zle' }).zaloguj()).rejects.toThrow('odrzuciła');
    for (const m of prawdziwy) await expect(odmowaKsefWProbie()[m](), m).rejects.toMatchObject({ status: 400 });
    expect(() => createAtrapaKsef({ env: {} })).toThrow('OMS_TRYB=proba');
    // Skład piaskownicy wpina atrapę w moduł kosztów; poza trybem próby moduł z atrapą odmawia konfiguracji.
    const koszty = modulyPiaskownicy(ENV_DEMO).find((m) => m.nazwa === 'koszty');
    expect(() => koszty.konfiguracja(ENV_DEMO)).not.toThrow();
    expect(() => koszty.konfiguracja({ ...ENV_DEMO, OMS_TRYB: 'produkcja' })).toThrow('atrapaKsef');
  });

  // Poczta z Ustawień w piaskownicy — atrapa poczty zastępuje i mailer z pliku, i pośrednika z ekranu.
  it('atrapa poczty ma każdą metodę createMailer i pośrednika poczty z Ustawień; wysyłka nie wychodzi do sieci', async () => {
    const poczta = {
      smtp: { host: 'smtp.example.invalid', port: 465, user: 'u@example.invalid', pass: 'p' },
      mailFrom: 'u@example.invalid',
    };
    const prawdziwy = metody(
      createMailer({
        ...poczta,
        transportFactory: () => ({
          sendMail: async () => {
            throw new Error('sieć');
          },
        }),
      }),
    );
    const zUstawien = metody(
      pocztaZUstawien({
        wczytaj: () => null,
        fabryka: () => {
          throw new Error('sieć');
        },
      }),
    ).filter((m) => m !== 'gotowy'); // `gotowy` mówi tylko, czy zapis z ekranu jest kompletny — atrapa jest zawsze gotowa
    const logi = [];
    const atrapa = createAtrapaPoczty({ env: ENV_DEMO, log: (t) => logi.push(t) });
    expect(prawdziwy).toContain('sendMail');
    expect([...prawdziwy, ...zUstawien].filter((m) => !metody(atrapa).includes(m))).toEqual([]);
    await expect(
      atrapa.sendMail({ to: 'a@example.invalid', subject: 'Wiadomość próbna z panelu' }),
    ).resolves.toHaveProperty('messageId');
    expect(logi.join('\n')).toContain('nic nie poszło');
    expect(createModulWiadomosciAtrapy(ENV_DEMO).konfiguracja({}).atrapaPoczty).toBe(true);
    expect(() => createAtrapaPoczty({ env: {} })).toThrow('OMS_TRYB=proba');
  });

  it('metoda z listy odmów odmawia czytelnie, kodem 4xx (usługi zwalniają wtedy rezerwację)', async () => {
    const allegro = createAtrapaAllegro({ db, kanal: 'allegro', env: ENV_DEMO, log: ciche });
    for (const m of ODMOWY_ALLEGRO) {
      const e = await allegro[m]().catch((x) => x);
      expect(e?.status, m).toBe(400);
      expect(e?.message, m).toContain('Piaskownica');
    }
  });
});

// Serwer inFaktu „z encji atrapy”: stronicowanie po 10 jak w prawdziwym API (inFakt ignoruje `limit`).
function serwerZ(encje) {
  const wolania = [];
  const fetchImpl = async (url, opcje = {}) => {
    wolania.push({ url, metoda: opcje.method ?? 'GET' });
    const u = new URL(url);
    const offset = Number(u.searchParams.get('offset') ?? 0);
    const odp =
      typeof encje === 'function'
        ? encje(u, opcje)
        : {
            metainfo: { count: Math.min(10, encje.length - offset), total_count: encje.length },
            entities: encje.slice(offset, offset + 10),
          };
    return { ok: true, status: 200, json: async () => odp, arrayBuffer: async () => odp };
  };
  return { fetchImpl, wolania };
}
const bezRodzaju = ({ rodzaj, ...e }) => e;

describe('kształty inFaktu: prawdziwy klient na encjach atrapy oddaje to samo', () => {
  it('listaFaktur, listaKorekt, listaNieoplaconych — te same wiersze i ten sam `rodzaj`', async () => {
    for (const [metoda, zakres] of [
      ['listaFaktur', { od: `${DZIS.slice(0, 7)}-01`, do: DZIS }],
      ['listaKorekt', {}],
      ['listaNieoplaconych', undefined],
    ]) {
      const zAtrapy = await infakt[metoda](zakres);
      expect(zAtrapy.length, metoda).toBeGreaterThan(0);
      const { fetchImpl } = serwerZ(zAtrapy.map(bezRodzaju));
      const zKlienta = await createInfaktClient({ apiKey: 'x', fetchImpl })[metoda](zakres);
      expect(zKlienta, metoda).toEqual(zAtrapy);
    }
  });

  it('pobierzFakture — mapowanie pól jak w kliencie (numer, ksefNumer, status, left_to_pay, services)', async () => {
    for (const { uuid } of (await infakt.listaFaktur({})).slice(0, 5)) {
      const { fetchImpl } = serwerZ(() => infakt.surowaEncja(uuid));
      expect(await createInfaktClient({ apiKey: 'x', fetchImpl }).pobierzFakture(uuid)).toEqual(
        await infakt.pobierzFakture(uuid),
      );
    }
  });

  it('wystaw — wynik jak z klienta dla tej samej encji; korekta i oznaczenie zapłaty — te same klucze', async () => {
    const klient = await infakt.zalozKlienta({ company_name: 'Kontrahent kontraktu (demo)', nip: '9990000019' });
    const w = await infakt.wystaw({
      client_id: klient,
      services: [{ name: 'Lampa (demo)', quantity: 1, gross_price: 12300, tax_symbol: '23' }],
    });
    const { fetchImpl } = serwerZ(() => infakt.surowaEncja(w.uuid));
    const prawdziwy = createInfaktClient({ apiKey: 'x', fetchImpl });
    expect(await prawdziwy.wystaw({ client_id: klient, services: [] })).toEqual(w);
    expect(Object.keys(await infakt.wystawKorekte({ corrected_invoice_uuid: w.uuid, services: [] })).sort()).toEqual(
      Object.keys(await prawdziwy.wystawKorekte({})).sort(),
    );
    expect(Object.keys(await infakt.oznaczZaplacona(w.uuid)).sort()).toEqual(
      Object.keys(await prawdziwy.oznaczZaplacona(w.uuid)).sort(),
    );
    expect(Object.keys(await infakt.wyslijDokumentDoKsef(w.uuid)).sort()).toEqual(
      Object.keys(await prawdziwy.wyslijDokumentDoKsef(w.uuid)).sort(),
    );
    // Pułapka odtworzona wiernie: zapłata zmienia status, `left_to_pay` zostaje.
    const po = await infakt.pobierzFakture(w.uuid);
    expect([po.status, po.left_to_pay]).toEqual(['paid', 12300]);
  });

  it('PDF faktury i korekty: bajty zaczynają się od %PDF (klient odrzuca wszystko inne); obcy uuid = 404', async () => {
    const [f] = await infakt.listaFaktur({});
    const [k] = await infakt.listaKorekt({});
    for (const pdf of [await infakt.pobierzPdf(f.uuid), await infakt.pobierzPdfKorekty(k.uuid)]) {
      expect(Buffer.isBuffer(pdf)).toBe(true);
      expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    }
    await expect(infakt.pobierzPdf(k.uuid)).rejects.toMatchObject({ status: 404 });
    await expect(infakt.pobierzPdfKorekty(f.uuid)).rejects.toMatchObject({ status: 404 });
  });

  it('encje mają pola czytane przez widok Faktur i domenę (lista-faktur, termin, KSeF)', async () => {
    const POLA = [
      'uuid',
      'number',
      'invoice_date',
      'sale_date',
      'payment_date',
      'status',
      'left_to_pay',
      'gross_price',
      'payment_method',
      'ksef_number',
      'client_company_name',
      'client_first_name',
      'client_last_name',
      'client_tax_code',
    ];
    for (const d of [...(await infakt.listaFaktur({})), ...(await infakt.listaKorekt({}))]) {
      expect(
        POLA.filter((p) => !Object.hasOwn(d, p)),
        d.number,
      ).toEqual([]);
      expect(Number.isInteger(d.gross_price), d.number).toBe(true);
      // Kolumna „Nabywca” (faktury.ejs): firma albo imię i nazwisko — pusta wartość byłaby błędem atrapy.
      expect(
        d.client_company_name || [d.client_first_name, d.client_last_name].filter(Boolean).join(' '),
        d.number,
      ).toBeTruthy();
    }
  });
});

// Atrapy DPD i InPost oddają realistyczny przebieg paczki — zarejestrowana →
// odebrana przez kuriera (10 min po nadaniu) → w drodze → doręczona — liczony od `utworzona_at` paczki w bazie piaskownicy.
// Bez tego „Kurier odebrał paczkę” byłoby w piaskownicy martwe (statusPrzesylki() → null). Kształt odpowiedzi atrapy =
// to, co prawdziwy klient wyczytuje z surowej odpowiedzi kuriera zbudowanej przez atrapę (SOAP DPD, JSON ShipX).
describe('przebieg przesyłki w atrapach DPD i InPost', () => {
  const MIN = 60_000;
  const T0 = Date.parse('2026-10-21T10:00:00.000Z');
  const opcjeDpd = {
    url: 'https://x.invalid',
    login: 'l',
    haslo: 'h',
    fid: '1',
    infoUrl: 'https://x.invalid/info',
    channel: 'k',
    nadawca: { nazwa: 'N', ulica: 'U 1', kod: '00-001', miasto: 'M' },
  };
  const opcjeInpost = {
    url: 'https://x.invalid',
    token: 't',
    organizacja: 1,
    nadawca: { nazwa: 'N', ulica: 'U 1', kod: '00-001', miasto: 'M' },
  };
  let baza;
  const otworz = () => {
    baza = openOmsDb(':memory:');
    const zam = baza.prepare(
      "INSERT INTO zamowienia (sklep, zrodlo_id, numer, kwota_brutto, utworzone_at) VALUES ('sklep', ?, ?, '1.00', '2026-10-21')",
    );
    const pacz = baza.prepare(
      'INSERT INTO przesylki (zamowienie_id, kurier, status, numer_listu, kolejnosc, utworzona_at) VALUES (?, ?, ?, ?, 1, ?)',
    );
    for (const [i, [kurier, status, numer]] of [
      ['dpd', 'nadana', '0000000000001U'],
      ['inpost', 'nadana', '000000000000000000000001'],
      ['dpd', 'do_wyjasnienia', '0000000000002U'],
      ['dpd', 'blad', '0000000000003U'],
    ].entries()) {
      const id = Number(zam.run(i + 1, String(i + 1)).lastInsertRowid);
      pacz.run(id, kurier, status, numer, new Date(T0).toISOString());
    }
  };
  const dpd = (terazMs) =>
    createAtrapaDpd({ env: ENV_DEMO, baza: () => baza, teraz: () => new Date(terazMs) })(opcjeDpd);
  const inpost = (terazMs) =>
    createAtrapaInpost({ env: ENV_DEMO, baza: () => baza, teraz: () => new Date(terazMs) })(opcjeInpost);
  afterAll(() => baza?.close());

  it('DPD: zarejestrowana do 10 min, potem „odebrana przez Kuriera” (dowód z białej listy), na końcu doręczona; czasy rosną', async () => {
    otworz();
    const przed = await dpd(T0 + 9 * MIN).statusPrzesylki('0000000000001U');
    expect(przed.opis).toBe('Zarejestrowano dane przesyłki, przesyłka jeszcze nie nadana');
    expect(dowodOdbioru({ status_kuriera: przed.opis }, { historia: przed.historia })).toBeNull();
    const po = await dpd(T0 + 10 * MIN).statusPrzesylki('0000000000001U');
    expect(po.opis).toBe('Przesyłka odebrana przez Kuriera');
    expect(dowodOdbioru({ status_kuriera: po.opis }, { historia: po.historia })).toBe('dpd:ODEBRANA_PRZEZ_KURIERA');
    const koniec = await dpd(T0 + 3 * 24 * 60 * MIN).statusPrzesylki('0000000000001U');
    expect(koniec.opis).toBe('Przesyłka doręczona');
    const czasy = koniec.historia.map((z) => z.at);
    expect([...czasy].sort()).toEqual(czasy);
    expect(koniec.historia.length).toBeGreaterThanOrEqual(4);
  });

  it('InPost: „Przesyłka zarejestrowana” do 10 min, potem „Przyjęta w oddziale nadawczym”, na końcu „Odebrana przez klienta”', async () => {
    otworz();
    expect((await inpost(T0 + 9 * MIN).statusPrzesylki('000000000000000000000001')).opis).toBe(
      'Przesyłka zarejestrowana',
    );
    const po = await inpost(T0 + 10 * MIN).statusPrzesylki('000000000000000000000001');
    expect(dowodOdbioru({ status_kuriera: po.opis })).toBe('inpost:adopted_at_source_branch');
    expect((await inpost(T0 + 3 * 24 * 60 * MIN).statusPrzesylki('000000000000000000000001')).opis).toBe(
      'Odebrana przez klienta',
    );
  });

  it('bez nadania nie ma odbioru: nieznany numer, paczka „do wyjaśnienia” albo z błędem, numer innego kuriera, brak bazy → null', async () => {
    otworz();
    const pozniej = T0 + 3 * 24 * 60 * MIN;
    for (const numer of ['9999999999999U', '0000000000002U', '0000000000003U', '000000000000000000000001']) {
      expect(await dpd(pozniej).statusPrzesylki(numer), numer).toBeNull();
    }
    expect(await inpost(pozniej).statusPrzesylki('0000000000001U')).toBeNull();
    expect(await createAtrapaDpd({ env: ENV_DEMO })(opcjeDpd).statusPrzesylki('0000000000001U')).toBeNull();
    expect(
      await createAtrapaInpost({ env: ENV_DEMO })(opcjeInpost).statusPrzesylki('000000000000000000000001'),
    ).toBeNull();
  });

  it('prawdziwy klient DPD na surowej odpowiedzi SOAP atrapy oddaje to samo co atrapa (w każdym etapie)', async () => {
    otworz();
    for (const minut of [0, 10, 300, 1230, 4000]) {
      const teraz = T0 + minut * MIN;
      const xml = surowaOdpowiedzDpd(zdarzeniaAtrapyDpd(new Date(T0).toISOString(), teraz));
      const prawdziwy = createDpdClient({ ...opcjeDpd, fetchImpl: async () => new Response(xml, { status: 200 }) });
      expect(await prawdziwy.statusPrzesylki('0000000000001U'), `${minut} min`).toEqual(
        await dpd(teraz).statusPrzesylki('0000000000001U'),
      );
    }
  });

  it('prawdziwy klient InPost na surowej odpowiedzi ShipX atrapy oddaje to samo co atrapa (w każdym etapie)', async () => {
    otworz();
    for (const minut of [0, 10, 300, 1230, 4000]) {
      const teraz = T0 + minut * MIN;
      const json = JSON.stringify(
        surowaOdpowiedzInpost('000000000000000000000001', zdarzeniaAtrapyInpost(new Date(T0).toISOString(), teraz)),
      );
      const prawdziwy = createInpostClient({
        ...opcjeInpost,
        fetchImpl: async () => new Response(json, { status: 200, headers: { 'content-type': 'application/json' } }),
      });
      expect(await prawdziwy.statusPrzesylki('000000000000000000000001'), `${minut} min`).toEqual(
        await inpost(teraz).statusPrzesylki('000000000000000000000001'),
      );
    }
  });
});

// Atrapa ofert Allegro: surowy serwer HTTP w kształtach z pomiaru, za nim PRAWDZIWY klient Allegro.
describe('atrapa ofert Allegro', () => {
  const T0 = new Date('2026-11-14T10:00:00.000Z');
  const bazy = [];
  afterAll(() => bazy.forEach((b) => b.close()));
  const nowaBaza = () => {
    const b = new DatabaseSync(':memory:');
    bazy.push(b);
    return b;
  };
  const atrapa = (baza = nowaBaza()) =>
    createAtrapaAllegro({ db: baza, kanal: 'allegro', env: ENV_DEMO, log: ciche, teraz: () => T0 });
  const ofertaNowa = (nazwa, dodatki = {}) => ({
    name: nazwa,
    category: { id: '257' },
    external: { id: 'LMP-TEST-001' },
    productSet: [
      {
        product: {
          name: nazwa,
          category: { id: '257' },
          parameters: [
            { id: '248811', valuesIds: ['248811_9001'] },
            { id: '225693', values: ['2000000000015'] },
          ],
        },
      },
    ],
    sellingMode: { format: 'BUY_NOW', price: { amount: '199.00', currency: 'PLN' } },
    stock: { available: 3 },
    images: ['https://atrapa.invalid/z/abc'],
    ...dodatki,
  });
  const surowy = (baza) => {
    const { fetchImpl, api } = createSerwerOfertAllegro({ db: baza, kanal: 'allegro', env: ENV_DEMO, teraz: () => T0 });
    return (metoda, sciezka, cialo, auth = { Authorization: 'Bearer x' }) =>
      fetchImpl(`${api}${sciezka}`, {
        method: metoda,
        headers: { ...auth, 'Content-Type': 'application/vnd.allegro.public.v1+json' },
        ...(cialo ? { body: JSON.stringify(cialo) } : {}),
      });
  };
  const wiersze = (baza, tabela) => baza.prepare(`SELECT count(*) AS n FROM ${tabela}`).get().n;

  it('ta sama sygnatura dwa razy = dwie oferty (POST nie jest idempotentny); aktywacja 202 → 202 → 303', async () => {
    const a = atrapa();
    const p1 = await a.utworzOferte(ofertaNowa('Lampa testowa'));
    const p2 = await a.utworzOferte(ofertaNowa('Lampa testowa'));
    expect(p1).toMatchObject({
      status: 201,
      operacja: null,
      dane: { publication: { status: 'INACTIVE' }, validation: { errors: [] } },
    });
    expect(p1.ofertaId).toMatch(/^\d{11}$/);
    expect(p2.ofertaId).not.toBe(p1.ofertaId);
    expect((await a.ofertyPoSygnaturze('LMP-TEST-001')).map((o) => o.id).sort()).toEqual(
      [p1.ofertaId, p2.ofertaId].sort(),
    );
    const e = await a.edytujOferte(p1.ofertaId, { publication: { status: 'ACTIVE' } });
    expect(e).toMatchObject({ status: 202, ofertaId: p1.ofertaId, retryAfterS: 1 });
    expect(e.operacja.startsWith(`${API_ATRAPY_ALLEGRO}/sale/product-offers/${p1.ofertaId}/operations/`)).toBe(true);
    expect(await a.stanOperacji(e.operacja)).toMatchObject({ status: 202, wToku: true, gotowe: false, retryAfterS: 1 });
    expect((await a.pobierzOferte(p1.ofertaId)).publication.status).toBe('INACTIVE');
    expect(await a.stanOperacji(e.operacja)).toMatchObject({
      status: 303,
      gotowe: true,
      location: `${API_ATRAPY_ALLEGRO}/sale/product-offers/${p1.ofertaId}`,
    });
    expect((await a.pobierzOferte(p1.ofertaId)).publication.status).toBe('ACTIVE');
    expect((await a.stanOperacji(e.operacja)).status).toBe(303);
    // Stan 0 na aktywnej ofercie kończy ją (bez operacji: zmiana bez publikacji jest synchroniczna).
    expect(await a.edytujOferte(p1.ofertaId, { stock: { available: 0 } })).toMatchObject({
      status: 200,
      operacja: null,
    });
    expect((await a.pobierzOferte(p1.ofertaId)).publication.status).toBe('ENDED');
    // ENDED na nieaktywnym szkicu: 202, a operacja kończy się 422.
    const k = await a.edytujOferte(p2.ofertaId, { publication: { status: 'ENDED' } });
    expect(k.status).toBe(202);
    await a.stanOperacji(k.operacja);
    await expect(a.stanOperacji(k.operacja)).rejects.toMatchObject({ status: 422 });
    await expect(
      a.stanOperacji(`${API_ATRAPY_ALLEGRO}/sale/product-offers/${p2.ofertaId}/operations/nie-ma`),
    ).rejects.toMatchObject({ status: 404 });
    // Od razu ACTIVE przy poprawnej ofercie = 202 z operacją.
    const n = await a.utworzOferte(ofertaNowa('Lampa od razu', { publication: { status: 'ACTIVE' } }));
    expect(n.status).toBe(202);
    expect(n.operacja).toContain(`/sale/product-offers/${n.ofertaId}/operations/`);
  });

  it('„[błąd]” daje szkic z błędem walidacji, „[duplikat]” — szkic, którego nie da się aktywować', async () => {
    const baza = nowaBaza();
    const a = atrapa(baza);
    const b = await a.utworzOferte(ofertaNowa('Lampa [błąd]'));
    expect(b.status).toBe(201);
    expect(b.dane.validation.errors).toEqual([
      expect.objectContaining({
        code: 'ConstraintViolationException.AfterSalesServiceConditionsRequiredByCompany',
      }),
    ]);
    await expect(a.edytujOferte(b.ofertaId, { publication: { status: 'ACTIVE' } })).rejects.toMatchObject({
      status: 422,
    });
    const d = await a.utworzOferte(ofertaNowa('Lampa [duplikat]'));
    expect(d.status).toBe(201);
    await expect(a.edytujOferte(d.ofertaId, { publication: { status: 'ACTIVE' } })).rejects.toThrow(/duplikat/);
    const przed = wiersze(baza, 'atrapa_allegro_oferty');
    await expect(a.utworzOferte(ofertaNowa('Lampa [duplikat]', { publication: { status: 'ACTIVE' } }))).rejects.toThrow(
      /duplikat/,
    );
    expect(wiersze(baza, 'atrapa_allegro_oferty')).toBe(przed);
  });

  it('surowy serwer: brak parametrów produktu 422 bez zapisu, PARAMETER_MISMATCH, 401 bez Bearer, 404 obcej ścieżki', async () => {
    const baza = nowaBaza();
    const http = surowy(baza);
    const bez = ofertaNowa('Bez parametrów');
    bez.productSet[0].product.parameters = [];
    const r = await http('POST', '/sale/product-offers', bez);
    expect(r.status).toBe(422);
    expect((await r.json()).errors[0]).toMatchObject({
      code: 'ProductValidationException',
      path: 'productSet[0].product.parameters',
      metadata: {
        missingParameterNames: 'Marka, EAN (GTIN)',
        missingParameterIds: '248811, 225693',
        categoryId: '257',
      },
    });
    expect(wiersze(baza, 'atrapa_allegro_oferty')).toBe(0);
    const produkt = (ean) => ({
      ...ofertaNowa('Z katalogu'),
      productSet: [
        { product: { id: '00000000-0000-4000-8000-000000000001', parameters: [{ id: '225693', values: [ean] }] } },
      ],
    });
    const zly = await http('POST', '/sale/product-offers', produkt(eanDemo(2)));
    expect(zly.status).toBe(422);
    expect((await zly.json()).errors[0]).toMatchObject({
      code: 'PARAMETER_MISMATCH',
      metadata: { productId: '00000000-0000-4000-8000-000000000001', parameterId: '225693' },
    });
    const dobry = await http('POST', '/sale/product-offers', produkt(eanDemo(1)));
    expect(dobry.status).toBe(201);
    expect(dobry.headers.get('Location')).toBe(`${API_ATRAPY_ALLEGRO}/sale/product-offers/${(await dobry.json()).id}`);
    expect((await http('GET', '/sale/shipping-rates', null, {})).status).toBe(401);
    expect((await http('GET', '/sale/nie-ma-takiej')).status).toBe(404);
  });

  it('produkty po EAN: 1 trafienie z katalogu demo, 2 dla prefiksu 2009, 0 dla obcego', async () => {
    const a = atrapa();
    expect(await a.szukajProduktow(eanDemo(1))).toEqual([
      expect.objectContaining({ id: '00000000-0000-4000-8000-000000000001' }),
    ]);
    expect(await a.szukajProduktow('2009000000001')).toHaveLength(2);
    expect(await a.szukajProduktow('5901234123457')).toEqual([]);
  });

  it('komendy ilości i ceny: taskCount, idempotencja, 409, zadania SUCCESS/FAIL, skutek na ofercie', async () => {
    const a = atrapa();
    const { oferty, razem } = await a.ofertyKonta();
    expect(razem).toBe(oferty.length);
    expect(oferty.length).toBe(ofertyAllegro('allegro').length + 2);
    const [x, y] = oferty;
    const pozycje = [
      { ofertaId: x.id, ilosc: 0 },
      { ofertaId: '99999999999', ilosc: 0 },
    ];
    const k1 = await a.komendaIlosci('kom-1', pozycje);
    expect(k1).toMatchObject({ id: 'kom-1', taskCount: { total: 2, success: 1, failed: 1 } });
    expect(await a.komendaIlosci('kom-1', pozycje)).toEqual(k1);
    await expect(a.komendaIlosci('kom-1', [{ ofertaId: x.id, ilosc: 5 }])).rejects.toMatchObject({ status: 409 });
    expect(await a.wynikKomendy('ilosc', 'kom-1')).toEqual([
      expect.objectContaining({ offer: { id: x.id }, status: 'SUCCESS' }),
      expect.objectContaining({ offer: { id: '99999999999' }, status: 'FAIL', message: expect.any(String) }),
    ]);
    const po = await a.pobierzOferte(x.id);
    expect([po.stock.available, po.publication.status]).toEqual([0, 'ENDED']);
    await a.komendaCeny('kom-2', [{ ofertaId: y.id, cena: '149.90' }]);
    expect((await a.pobierzOferte(y.id)).sellingMode.price.amount).toBe('149.90');
    expect((await a.ofertyKonta()).oferty.find((o) => o.id === y.id).sellingMode.price.amount).toBe('149.90');
    await expect(a.wynikKomendy('cena', 'nie-ma')).rejects.toMatchObject({ status: 404 });
  });

  it('zdjęcia: adres z sha, ważność 6 h, 413 ponad 25 MiB; 17 zdjęć i sygnatura ponad 100 znaków = 422', async () => {
    const baza = nowaBaza();
    const a = atrapa(baza);
    const bajty = new Uint8Array([1, 2, 3]);
    const sha = createHash('sha256').update(bajty).digest('hex');
    const z = await a.wgrajZdjecie(bajty, 'image/png');
    expect(z).toEqual({ location: `https://atrapa.invalid/z/${sha}`, expiresAt: '2026-11-14T16:00:00.000Z' });
    expect(baza.prepare('SELECT sha, adres, wygasa_at FROM atrapa_allegro_zdjecia').all()).toEqual([
      { sha, adres: z.location, wygasa_at: z.expiresAt },
    ]);
    await expect(a.wgrajZdjecie(new Uint8Array(26214401), 'image/jpeg')).rejects.toMatchObject({ status: 413 });
    const zdjecia = (n) => Array.from({ length: n }, (_, i) => `https://atrapa.invalid/z/${i}`);
    expect((await a.utworzOferte(ofertaNowa('Szesnaście', { images: zdjecia(16) }))).status).toBe(201);
    await expect(a.utworzOferte(ofertaNowa('Siedemnaście', { images: zdjecia(17) }))).rejects.toThrow(/16/);
    await expect(a.utworzOferte(ofertaNowa('Długa', { external: { id: 'x'.repeat(101) } }))).rejects.toThrow(
      /100 znaków/,
    );
  });

  it('słowniki konta, dopasowanie kategorii, podatek, opłaty i słownik marek', async () => {
    const a = atrapa();
    expect((await a.pobierzCenniki())[0]).toMatchObject({ id: 'atrapa-cennik-standard', name: 'Standard' });
    expect(await a.pobierzZwroty()).toHaveLength(1);
    expect(await a.pobierzReklamacje()).toHaveLength(1);
    expect(await a.pobierzGwarancje()).toEqual([]);
    expect((await a.pobierzProducentow())[0].name).toContain('Półcień');
    expect(await a.pobierzOsobyOdpowiedzialne()).toHaveLength(1);
    // Dopasowanie z fikcyjnego katalogu: najlepsze trafienie pierwsze, same liście, każdy znany `pobierzKategorie`
    // (ekran przypisania sprawdza liść i ścieżkę), parametry kategorii jak w drzewie demo.
    const kat = await a.dopasujKategorie('Lampa wisząca');
    expect(kat[0]).toMatchObject({
      id: '311703',
      name: 'Lampy wiszące',
      leaf: true,
      parentCategory: { id: '256', name: 'Oświetlenie', parentCategory: { id: '5', name: 'Dom i Ogród' } },
    });
    expect(kat.map((k) => k.id)).toContain('257');
    expect(kat.length).toBeLessThanOrEqual(12);
    for (const k of kat) {
      expect(k.leaf).toBe(true);
      expect((await a.pobierzKategorie(k.id)).leaf, k.id).toBe(true);
      expect((await a.pobierzParametryKategorii(k.id)).parameters.length, k.id).toBeGreaterThan(0);
    }
    const abazury = await a.dopasujKategorie('abażur');
    expect(abazury.map((k) => k.name)).toEqual(['Abażury i klosze']);
    expect(await a.pobierzKategorie(abazury[0].parentCategory.id)).toMatchObject({
      leaf: false,
      parent: { id: '256' },
    });
    expect(await a.dopasujKategorie('Kubek ceramiczny')).toEqual([]);
    await expect(a.pobierzKategorie('999999')).rejects.toMatchObject({ status: 404 });
    expect((await a.ustawieniaPodatku('257')).rates[0].values.map((v) => v.value)).toEqual(['23.00', '8.00', '5.00']);
    const pod = await a.podgladOplat({ sellingMode: { price: { amount: '199.00', currency: 'PLN' } } });
    expect(pod.commissions[0].fee).toEqual({ amount: '19.90', currency: 'PLN', tax: 'GROSS' });
    expect(pod.quotes[0].fee.amount).toBe('0.00');
    expect((await a.oplatyOferty('123')).quotes[0]).toMatchObject({ fee: { amount: '0.00' }, offer: { id: '123' } });
    const marki = (await a.pobierzParametryKategorii('257')).parameters.find((p) => p.id === '248811').dictionary;
    expect(marki.length).toBeGreaterThan(200);
    expect(marki.slice(0, 2).map((m) => [m.id, m.value])).toEqual([
      ['248811_9001', 'Pracownia Półcień'],
      ['248811_9002', 'bez marki'],
    ]);
    expect(new Set(marki.map((m) => m.id)).size).toBe(marki.length);
  });

  it('niezależny prawdziwy klient na surowym serwerze oddaje to samo co atrapa', async () => {
    const baza = nowaBaza();
    const a = atrapa(baza);
    const { fetchImpl, api } = createSerwerOfertAllegro({ db: baza, kanal: 'allegro', env: ENV_DEMO, teraz: () => T0 });
    const prawdziwy = createAllegroClient({
      ustawienia: { api, userAgent: 'test/1 (+https://x.invalid)' },
      tokeny: { waznyToken: async () => 'inny' },
      fetchImpl,
    });
    await a.utworzOferte(ofertaNowa('Wspólna'));
    expect(await prawdziwy.pobierzCenniki()).toEqual(await a.pobierzCenniki());
    expect(await prawdziwy.ofertyKonta()).toEqual(await a.ofertyKonta());
    expect(await prawdziwy.ofertyPoSygnaturze('LMP-TEST-001')).toEqual(await a.ofertyPoSygnaturze('LMP-TEST-001'));
    expect(() => createSerwerOfertAllegro({ db: baza, kanal: 'allegro', env: {} })).toThrow('OMS_TRYB=proba');
  });

  it('reset demo czyści stan atrapy ofert', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oferty-reset-'));
    const baza = path.join(dir, 'oms.sqlite');
    try {
      const stare = openOmsDb(baza);
      const a = createAtrapaAllegro({ db: stare, kanal: 'allegro', env: ENV_DEMO, log: ciche });
      await a.utworzOferte(ofertaNowa('Przed resetem'));
      await a.wgrajZdjecie(new Uint8Array([9]), 'image/png');
      await a.komendaIlosci('przed-resetem', [{ ofertaId: '99999999999', ilosc: 1 }]);
      zlecResetDemo(stare, { login: 'operator-demo' });
      stare.close();
      expect(
        await wykonajZlecenieResetu({
          baza,
          utworzBaze: () => {
            openOmsDb(baza).close();
          },
        }),
      ).toBeTruthy();
      const nowe = openOmsDb(baza);
      try {
        createAtrapaAllegro({ db: nowe, kanal: 'allegro', env: ENV_DEMO, log: ciche });
        for (const t of ['atrapa_allegro_oferty', 'atrapa_allegro_operacje', 'atrapa_allegro_zdjecia'])
          expect(wiersze(nowe, t), t).toBe(0);
      } finally {
        nowe.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Zgłoszenia zwrotów, rabaty i zwrot pieniędzy w atrapie Allegro — z zamówień demo kanału, bez losowania.
describe('atrapa Allegro — zwroty kupujących', () => {
  const DOBA = 24 * 3600 * 1000;
  const TERAZ = new Date(`${DZIS}T12:00:00.000Z`);
  const STATUSY_FIXTURY = [
    'CREATED',
    'IN_TRANSIT',
    'DELIVERED',
    'FINISHED',
    'COMMISSION_REFUNDED',
    'REJECTED',
    'SOME_NEW_STATUS',
  ];
  const odPoczatku = { utworzoneOd: '2000-01-01T00:00:00Z' };
  const atrapa = (baza = db, kanal = 'allegro', zegar = TERAZ) =>
    createAtrapaAllegro({ db: baza, kanal, env: ENV_DEMO, log: ciche, teraz: () => zegar });
  const kopie = [];
  const kopia = () => {
    const plik = path.join(katalog, `zwroty-${kopie.length}.sqlite`);
    db.exec(`VACUUM INTO '${plik}'`);
    const baza = new DatabaseSync(plik);
    kopie.push(baza);
    return baza;
  };
  afterAll(() => kopie.forEach((b) => b.close()));

  it('oddaje 7 zgłoszeń o statusach fixtury i ósme archiwalne, zbudowane z zamówień demo kanału', async () => {
    const { customerReturns, count } = await atrapa().pobierzZwrotyKupujacych(odPoczatku);
    expect(count).toBe(8);
    expect(customerReturns.map((z) => z.status).sort()).toEqual([...STATUSY_FIXTURY, 'CREATED'].sort());
    // Lista od najstarszego createdAt, jak w Allegro; archiwalne (70 dni) jest pierwsze.
    const daty = customerReturns.map((z) => Date.parse(z.createdAt));
    expect(daty).toEqual([...daty].sort((a, b) => a - b));
    expect(customerReturns[0]).toMatchObject({
      status: 'CREATED',
      createdAt: new Date(Date.parse(`${DZIS}T00:00:00.000Z`) - 70 * DOBA).toISOString(),
    });
    expect(new Set(customerReturns.map((z) => z.orderId)).size).toBe(8);
    expect(new Set(customerReturns.map((z) => z.id)).size).toBe(8);
    for (const z of customerReturns) {
      expect(typeof z.orderId).toBe('string');
      const zam = db.prepare('SELECT id FROM zamowienia WHERE sklep = ? AND zrodlo_id = ?').get('allegro', z.orderId);
      expect(zam, z.orderId).toBeTruthy();
      expect(Date.parse(z.updatedAt)).toBeGreaterThanOrEqual(Date.parse(z.createdAt));
      expect(Date.parse(z.updatedAt)).toBeLessThanOrEqual(TERAZ.getTime());
      const pozycje = db
        .prepare("SELECT oferta_id, ilosc FROM pozycje WHERE zamowienie_id = ? AND zrodlo = 'sklep'")
        .all(zam.id)
        .map((p) => ({ ...p }));
      expect(z.items.length).toBeGreaterThan(0);
      for (const poz of z.items) {
        expect(pozycje).toContainEqual({ oferta_id: poz.offerId, ilosc: poz.quantity });
        expect(poz.price).toEqual({ amount: expect.stringMatching(/^\d+(\.\d+)?$/), currency: 'PLN' });
        expect(poz.reason.type).toEqual(expect.any(String));
      }
    }
    const wg = (status) => customerReturns.find((z) => z.status === status);
    expect(wg('SOME_NEW_STATUS').items[0].reason.type).toBe('SOME_NEW_REASON');
    expect(wg('REJECTED').rejection).toMatchObject({ code: 'NO_RETURN_RIGHT' });
    expect(wg('DELIVERED').parcels.length).toBeGreaterThan(0);
    // Ten sam stan bazy — ten sam wynik, także kilka godzin później tego samego dnia: daty zgłoszeń nie
    // przesuwają się z zegarem, więc kursor pollera nie widzi ich przy każdym przebiegu jako zmienionych.
    expect(await atrapa().pobierzZwrotyKupujacych(odPoczatku)).toEqual({ customerReturns, count });
    const pozniej = new Date(TERAZ.getTime() + 6 * 3600 * 1000);
    expect(await atrapa(db, 'allegro', pozniej).pobierzZwrotyKupujacych(odPoczatku)).toEqual({
      customerReturns,
      count,
    });
  });

  it('kursor updatedAt.gte zawęża listę; podłoga createdAt nie ukrywa archiwalnego; offset stronicuje', async () => {
    const a = atrapa();
    const { customerReturns } = await a.pobierzZwrotyKupujacych(odPoczatku);
    const prog = customerReturns.map((z) => z.updatedAt).sort()[4];
    const po = await a.pobierzZwrotyKupujacych({ zmienioneOd: prog });
    expect(po.customerReturns.map((z) => z.id).sort()).toEqual(
      customerReturns
        .filter((z) => z.updatedAt >= prog)
        .map((z) => z.id)
        .sort(),
    );
    expect(po.count).toBe(po.customerReturns.length);
    expect(po.count).toBeLessThan(8);
    // Pierwszy przebieg pollera filtruje po dacie najstarszego zamówienia — archiwalne ma się mimo to pojawić.
    expect((await a.pobierzZwrotyKupujacych({ utworzoneOd: TERAZ.toISOString() })).count).toBe(8);
    expect(await a.pobierzZwrotyKupujacych({ ...odPoczatku, offset: 8 })).toEqual({ customerReturns: [], count: 8 });
    expect(await a.pobierzZwrotKupujacego(customerReturns[3].id)).toEqual(customerReturns[3]);
    await expect(a.pobierzZwrotKupujacego('nie-ma-takiego')).rejects.toMatchObject({ status: 404 });
  });

  it('rabat transakcyjny GRANTED na każdą linię zgłoszenia z odzyskaną prowizją', async () => {
    const a = atrapa();
    const { customerReturns } = await a.pobierzZwrotyKupujacych(odPoczatku);
    const zwrot = customerReturns.find((z) => z.status === 'COMMISSION_REFUNDED');
    const { id: idZam } = db
      .prepare('SELECT id FROM zamowienia WHERE sklep = ? AND zrodlo_id = ?')
      .get('allegro', zwrot.orderId);
    const linie = db
      .prepare("SELECT zrodlo_id FROM pozycje WHERE zamowienie_id = ? AND zrodlo = 'sklep'")
      .all(idZam)
      .map((p) => String(p.zrodlo_id));
    const { refundClaims, count } = await a.pobierzRabatyTransakcyjne();
    expect(count).toBe(refundClaims.length);
    expect(refundClaims.map((r) => r.lineItem.offer.id).sort()).toEqual(zwrot.items.map((i) => i.offerId).sort());
    for (const r of refundClaims) {
      expect(r).toMatchObject({ status: 'GRANTED', type: 'AUTOMATIC', commission: { currency: 'PLN' } });
      expect(typeof r.commission.amount).toBe('number');
      expect(r.commission.amount).toBeGreaterThan(0);
      expect(linie).toContain(r.lineItem.id);
    }
    expect(await a.pobierzRabatyTransakcyjne({ offset: count })).toEqual({ refundClaims: [], count });
  });

  it('z lineItems w surowym zamówieniu wynik jest ten sam co z pozycji OMS', async () => {
    const baza = kopia();
    const zgloszenia = await atrapa(baza).pobierzZwrotyKupujacych(odPoczatku);
    const rabaty = await atrapa(baza).pobierzRabatyTransakcyjne();
    for (const z of baza.prepare("SELECT id, zrodlo_id FROM zamowienia WHERE sklep = 'allegro'").all()) {
      const lineItems = baza
        .prepare(
          `SELECT zrodlo_id, oferta_id, ilosc, cena_brutto FROM pozycje
          WHERE zamowienie_id = ? AND zrodlo = 'sklep' ORDER BY zrodlo_id`,
        )
        .all(z.id)
        .map((p) => ({
          id: String(p.zrodlo_id),
          offer: { id: p.oferta_id, name: 'Nazwa oferty w Allegro' },
          quantity: p.ilosc,
          price: { amount: p.cena_brutto, currency: 'PLN' },
        }));
      baza
        .prepare('UPDATE zamowienia SET surowe_json = ? WHERE id = ?')
        .run(JSON.stringify({ demo: true, id: String(z.zrodlo_id), lineItems }), z.id);
    }
    expect(await atrapa(baza).pobierzZwrotyKupujacych(odPoczatku)).toEqual(zgloszenia);
    expect(await atrapa(baza).pobierzRabatyTransakcyjne()).toEqual(rabaty);
  });

  it('zwrot pieniędzy: NEW, przy odczycie SUCCESS; ten sam commandId to ten sam zwrot; ponad wpłatę 422', async () => {
    const baza = kopia();
    const a = atrapa(baza);
    const zam = baza
      .prepare(
        "SELECT * FROM zamowienia WHERE sklep = 'allegro' AND anulowane = 0 AND pobranie = 0 ORDER BY zrodlo_id LIMIT 1",
      )
      .get();
    const [linia] = baza
      .prepare("SELECT zrodlo_id, cena_brutto FROM pozycje WHERE zamowienie_id = ? AND zrodlo = 'sklep' ORDER BY id")
      .all(zam.id);
    const orderId = String(zam.zrodlo_id);
    // Płatność z surowego zamówienia demo — atrapa odmawia płatności spoza zamówienia.
    const platnosc = JSON.parse(zam.surowe_json).payment.id;
    const ladunek = (commandId, lineItems) => ({
      payment: { id: platnosc },
      order: { id: orderId },
      commandId,
      reason: 'REFUND',
      lineItems,
    });
    const sztuka = [{ id: String(linia.zrodlo_id), type: 'QUANTITY', quantity: 1 }];
    const kwota = (gr) => [
      { id: String(linia.zrodlo_id), type: 'AMOUNT', value: { amount: (gr / 100).toFixed(2), currency: 'PLN' } },
    ];
    const wiersze = (commandId) =>
      baza.prepare('SELECT count(*) AS n FROM atrapa_zwroty_pieniedzy WHERE command_id = ?').get(commandId).n;
    const CMD = ['1', '2', '3', '4'].map((n) => `33333333-cccc-4000-8000-00000000000${n}`);

    const zlecony = await a.zlecZwrotPieniedzy(ladunek(CMD[0], sztuka));
    expect(zlecony).toMatchObject({
      status: 'NEW',
      order: { id: orderId },
      payment: { id: platnosc },
      totalValue: { amount: (groszeZKwoty(linia.cena_brutto, 'test') / 100).toFixed(2), currency: 'PLN' },
    });
    expect(zlecony.id).toEqual(expect.any(String));
    expect(await a.pobierzZwrotPieniedzy(zlecony.id)).toMatchObject({ id: zlecony.id, status: 'SUCCESS' });
    // Powtórka z tym samym commandId nie tworzy drugiego zwrotu.
    expect((await a.zlecZwrotPieniedzy(ladunek(CMD[0], sztuka))).id).toBe(zlecony.id);
    expect(wiersze(CMD[0])).toBe(1);
    expect(await a.pobierzZwrotyPieniedzyZamowienia(orderId)).toEqual([
      expect.objectContaining({ id: zlecony.id, status: 'SUCCESS', order: { id: orderId } }),
    ]);
    expect(await a.pobierzZwrotPieniedzy('nie-ma-takiego')).toBeNull();

    // Suma zwrotów ponad wpłatę: 422 z komunikatem dla człowieka, nic nie zapisane.
    const reszta = groszeZKwoty(zam.kwota_brutto, 'test') - groszeZKwoty(linia.cena_brutto, 'test');
    const blad = await a.zlecZwrotPieniedzy(ladunek(CMD[1], kwota(reszta + 1))).catch((e) => e);
    expect(blad.status).toBe(422);
    expect(blad.message).toMatch(/^Allegro: HTTP 422 przy \/payments\/refunds: \S/);
    expect(wiersze(CMD[1])).toBe(0);
    expect((await a.zlecZwrotPieniedzy(ladunek(CMD[2], kwota(reszta)))).status).toBe('NEW');
    // Nieznana linia zamówienia — 422; obce zamówienie — 404.
    await expect(
      a.zlecZwrotPieniedzy(ladunek(CMD[3], [{ id: 'obca-linia', type: 'QUANTITY', quantity: 1 }])),
    ).rejects.toMatchObject({ status: 422 });
    await expect(a.zlecZwrotPieniedzy({ ...ladunek(CMD[3], sztuka), order: { id: 'nie-ma' } })).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      a.zlecZwrotPieniedzy({ ...ladunek(CMD[3], sztuka), payment: { id: 'obca-platnosc' } }),
    ).rejects.toMatchObject({ status: 422 });
    expect(wiersze(CMD[3])).toBe(0);
  });

  it('główne konto ma zakresy payments, Outlet nie ma ich ani zgłoszeń', async () => {
    const baza = openOmsDb(':memory:');
    try {
      zbudujAtrapyKanalow({ db: baza, config: {}, log: ciche, env: ENV_DEMO });
      const zakresy = (k) => uprawnieniaZTokenu(wczytajTokeny(baza, k).access_token);
      expect(zakresy('allegro')).toEqual(
        expect.arrayContaining(['allegro:api:payments:read', 'allegro:api:payments:write']),
      );
      expect(zakresy('allegro-outlet').filter((z) => z.includes(':payments:'))).toEqual([]);
    } finally {
      baza.close();
    }
    const outlet = atrapa(db, 'allegro-outlet');
    expect(await outlet.pobierzZwrotyKupujacych(odPoczatku)).toEqual({ customerReturns: [], count: 0 });
    expect(await outlet.pobierzRabatyTransakcyjne()).toEqual({ refundClaims: [], count: 0 });
  });
});
