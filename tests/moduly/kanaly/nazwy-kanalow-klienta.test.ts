import { wzorzecNazw } from '../../pomoc/skroty-nazw-firmy.js';
// Cały panel na kanałach pod nazwami klienta (allegro_przykladowa, woo_przykladowa) — tak, jak klient je
// skonfiguruje według docs/instalacja-docker.md, sekcja „Przejście na pracę”: definicje w OMS_KANALY
// z etykietą i identyfikatorem raportu, fałszywe klucze (bez sieci), granice raportu założone skryptem
// inicjalizuj-granice-bez-historii.mjs, nazwy raportowe w OMS_RAPORTY_NAZWY_KANALOW.
// Zamówienia przechodzą przez prawdziwe mapery kanałów (Allegro, WooCommerce) i zapis pollera.
// Każdy ekran: 200, kanał klienta widoczny tam, gdzie ma być, zero nazw firmy autora i jej kanałów.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zbudujOms } from '../../../src/oms/bootstrap.ts';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { modulyDla } from '../../../src/moduly/lista.ts';
import { zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { zapiszZamowienie } from '../../../src/oms/db/zamowienia.js';
import { zapiszProduktSklepowy, utworzKartyZNiepowiazanych } from '../../../src/oms/db/magazyn.js';
import { mapujZamowienieAllegro } from '../../../src/domena/allegro-mapowanie.js';
import { metodaZId } from '../../../src/domena/allegro-dostawa.js';
import { mapujZamowienie } from '../../../src/domena/mapowanie.js';
import { wykonaj as zalozGranice } from '../../../scripts/inicjalizuj-granice-bez-historii.mjs';
import { definicjeKanalowHistoryczne } from '../../pomoc/przykladowe-definicje-kanalow.js';

export const KANALY_KLIENTA = [
  {
    klucz: 'allegro_przykladowa',
    typ: 'allegro',
    prefiks: 'ALLEGRO_PRZYKLADOWA',
    etykieta: 'Allegro Pracownia Przykładowa',
    raport: 'ALLEGRO_PRZYKLADOWA',
  },
  {
    klucz: 'woo_przykladowa',
    typ: 'woo',
    prefiks: 'WOO_PRZYKLADOWA',
    etykieta: 'sklep.przykladowa.example',
    raport: 'SKLEP_PRZYKLADOWA',
  },
];
// Fałszywe klucze: każda integracja „włączona”, żadna nie ma jak się połączyć (fetch odrzuca).
const KLUCZE = {
  ALLEGRO_PRZYKLADOWA_CLIENT_ID: 'falszywy-id',
  ALLEGRO_PRZYKLADOWA_CLIENT_SECRET: 'falszywy-sekret',
  ALLEGRO_PRZYKLADOWA_USER_AGENT: 'PrzykladowaOMS/1.0 (+https://przykladowa.example)',
  ALLEGRO_PRZYKLADOWA_OD: '2026-10-01',
  WOO_PRZYKLADOWA_URL: 'https://sklep.przykladowa.example',
  WOO_PRZYKLADOWA_CK: 'ck_falszywy',
  WOO_PRZYKLADOWA_CS: 'cs_falszywy',
  WOO_PRZYKLADOWA_MAPOWANIE: JSON.stringify({ instancje: { 1: { metoda: 'dpd' } }, poPozycji: [] }),
  DPD_URL: 'https://dpd.przykladowa.example',
  DPD_LOGIN: 'falszywy',
  DPD_PASSWORD: 'falszywe',
  DPD_FID: '1',
  DPD_INFO_URL: 'https://dpdinfo.przykladowa.example',
  DPD_INFO_CHANNEL: 'falszywy',
  DPD_NADAWCA_NAZWA: 'Pracownia Przykładowa sp. z o.o.',
  DPD_NADAWCA_ULICA: 'Klockowa 1',
  DPD_NADAWCA_KOD: '00-950',
  DPD_NADAWCA_MIASTO: 'Warszawa',
  INFAKT_API_KEY: 'falszywy-infakt',
};
const NAZWY_RAPORTU = {
  ALLEGRO_PRZYKLADOWA: 'Allegro Pracownia Przykładowa',
  SKLEP_PRZYKLADOWA: 'sklep.przykladowa.example',
};

// Nazwy firmy autora i jej historyczne kanały z fixture testów.
const SLOWA_FIRMY = [
  wzorzecNazw([
    {
      'wzor': '\\p{L}{8}',
      'skrot': '3876cd847a24f6d3a8f3542919b9f6545e500e2eea8583bb58583508cefe9a57',
      'bezWielkosci': true,
    },
  ]),
  wzorzecNazw([
    {
      'wzor': '\\p{L}{8}',
      'skrot': 'a2ac0b2e157811634f85a0cd5e7ec6ae46b6123e724924eba975ef822566f72e',
      'bezWielkosci': true,
    },
  ]),
  wzorzecNazw([
    {
      'wzor': '\\p{L}{7}',
      'skrot': 'bbad42404dae7eccdb5c9da096a448d035cbe65c428a1f58cad5e8617dff6d6a',
      'bezWielkosci': true,
    },
  ]),
  wzorzecNazw([
    {
      'wzor': '\\p{L}{7}',
      'skrot': '621ff5bc8c1a1c6efc971f9b84d23fd0cd4d1253e9591b25270647d40c165c4b',
      'bezWielkosci': true,
    },
  ]),
  wzorzecNazw([
    {
      'wzor': '\\p{L}{6}\\s*\\p{L}{5}',
      'skrot': 'bc2697af073f87f25c42ba4846fffd02becfd0a936fd018ef3c8de7def6f9347',
      'bezWielkosci': true,
    },
  ]),
  wzorzecNazw([
    {
      'wzor': '\\p{L}{6}',
      'skrot': '22fd0120386bf44db9b2553babeb20e750484883331baed1e36f87aaf1dc7473',
      'bezWielkosci': true,
    },
    {
      'wzor': '\\p{L}{6}',
      'skrot': '2b26c3d0b5f3fff76e52503400e750bae306b5bd3fea3f861797207eb4015b4b',
      'bezWielkosci': true,
    },
  ]),
  wzorzecNazw([
    {
      'wzor': '\\p{L}{6} \\p{L}{2} \\p{L}{4}',
      'skrot': 'ab34ab845f401834235d3974c5f0fd83d4858addd09ab8ab753c246b9ac81766',
      'bezWielkosci': true,
    },
  ]),
  /\bGDD\b/,
];
function firmaW(tekst: string): string[] {
  const trafienia = SLOWA_FIRMY.flatMap((w, i) => (w.test(tekst) ? [`wzorzec nazwy firmy #${i + 1}`] : []));
  for (const k of definicjeKanalowHistoryczne) {
    if (tekst.includes(k.etykieta)) trafienia.push(`etykieta ${k.etykieta}`);
    if (new RegExp(`(value="|kanal=|>)${k.klucz}("|&|<|$)`, 'm').test(tekst)) trafienia.push(`klucz ${k.klucz}`);
    if (k.raport && tekst.includes(k.raport)) trafienia.push(`raport ${k.raport}`);
  }
  return trafienia;
}

function pdftotext(): string | null {
  try {
    execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
    return 'pdftotext';
  } catch {
    /* poza PATH */
  }
  const plik = join(
    process.env.LOCALAPPDATA ?? '',
    'Microsoft/WinGet/Packages/oschwartz10612.Poppler_Microsoft.Winget.Source_8wekyb3d8bbwe',
    'poppler-25.07.0/Library/bin/pdftotext.exe',
  );
  return process.env.LOCALAPPDATA && existsSync(plik) ? plik : null;
}

const surowyAllegro = {
  id: 'ab-062',
  updatedAt: '2026-10-05T07:00:00.000Z',
  status: 'READY_FOR_PROCESSING',
  buyer: { email: 'kupujacy@email.invalid', firstName: 'Kupujący', lastName: 'Syntetyczny', login: 'kupujacy062' },
  lineItems: [
    {
      id: 'li-1',
      offer: { id: 'of-1', name: 'Klocek syntetyczny' },
      quantity: 1,
      price: { amount: '50.00', currency: 'PLN' },
      boughtAt: '2026-10-05T06:00:00.000Z',
    },
  ],
  delivery: {
    method: { id: '03f26351-f683-4db2-8895-f2c599280e3c', name: 'Allegro Kurier DPD' },
    cost: { amount: '0.00' },
    address: {
      firstName: 'Kupujący',
      lastName: 'Syntetyczny',
      street: 'Ulica 1',
      city: 'Miasto',
      zipCode: '00-001',
      countryCode: 'PL',
    },
  },
  payment: {
    type: 'ONLINE',
    finishedAt: '2026-10-05T06:01:00.000Z',
    paidAmount: { amount: '50.00', currency: 'PLN' },
  },
  summary: { totalToPay: { amount: '50.00', currency: 'PLN' } },
};
const surowyWoo = {
  id: 701,
  number: 'W-701',
  status: 'processing',
  total: '123.00',
  date_paid: '2026-10-05T13:21:26',
  date_created: '2026-10-05T13:19:52',
  date_created_gmt: '2026-10-05T11:19:52',
  date_modified_gmt: '2026-10-05T11:19:52',
  billing: {
    first_name: 'Klient',
    last_name: 'Syntetyczny',
    email: 'k@email.invalid',
    phone: '',
    address_1: 'Ulica 2',
    postcode: '00-002',
    city: 'Miasto',
    country: 'PL',
  },
  shipping: {
    first_name: 'Klient',
    last_name: 'Syntetyczny',
    address_1: 'Ulica 2',
    postcode: '00-002',
    city: 'Miasto',
    country: 'PL',
  },
  shipping_lines: [{ method_id: 'flat_rate', instance_id: '1' }],
  shipping_total: '0.00',
  shipping_tax: '0.00',
  line_items: [
    {
      id: 1,
      product_id: 55,
      name: 'Klocek sklepowy',
      sku: 'KL-1',
      quantity: 1,
      total: '100.00',
      total_tax: '23.00',
      subtotal: '100.00',
      subtotal_tax: '23.00',
    },
  ],
  meta_data: [],
};

type Odp = { status: number; body: string; typ: string; surowe: Buffer };
async function zalogowany(srodowisko: Record<string, string>, przygotuj: (db: any) => void) {
  // Fixture granic powstaje przed startem; panel pomija istniejące granice.
  const db = openOmsDb(srodowisko.OMS_DB_PATH, { moduly: modulyDla(srodowisko) }) as any;
  przygotuj(db);
  const a = await zbudujOms({ env: srodowisko, db });
  zalozKonto(db, {
    login: 'operator062',
    imie: 'Operator',
    haslo: 'syntetyczne-haslo-062',
    rola: 'admin',
    admin: true,
  });
  const login = await a.app.inject({
    method: 'POST',
    url: '/login',
    headers: { origin: 'http://localhost', 'content-type': 'application/x-www-form-urlencoded' },
    payload: 'uzytkownik=operator062&haslo=syntetyczne-haslo-062&powrot=%2F',
  });
  expect(login.statusCode).toBe(302);
  const cookie = String(login.headers['set-cookie']).match(/sesja_oms=[^;]+/)![0];
  const get = async (url: string): Promise<Odp> => {
    const r = await a.app.inject({ url, headers: { cookie } });
    return { status: r.statusCode, body: r.body, typ: String(r.headers['content-type'] ?? ''), surowe: r.rawPayload };
  };
  const post = (url: string, pola: Record<string, string> = {}) =>
    a.app.inject({
      method: 'POST',
      url,
      headers: { cookie, origin: 'http://localhost', 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams(pola).toString(),
    });
  return { a, db, get, post };
}

describe('panel na kanałach pod nazwami klienta', () => {
  let dir: string;
  let s: Awaited<ReturnType<typeof zalogowany>>;
  let idA: number;
  let idW: number;
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  beforeAll(async () => {
    fetchSpy.mockRejectedValue(new Error('Sieć zabroniona w teście PRZ-062'));
    dir = mkdtempSync(join(tmpdir(), 'prz062-kanaly-'));
    for (const k of ['proformy', 'etykiety']) mkdirSync(join(dir, k));
    const env: Record<string, string> = {
      OMS_TRYB: 'produkcja',
      OMS_SPRZEDAWCA_NIP: '1234563218',
      OMS_RACHUNEK: '34109010140000000000000000',
      OMS_USER: 'serwis062',
      OMS_PASS: 'syntetyczne-serwisowe-062',
      OMS_DB_PATH: join(dir, 'oms.sqlite'),
      OMS_PROFORMY_KATALOG: join(dir, 'proformy'),
      OMS_ETYKIETY_KATALOG: join(dir, 'etykiety'),
      OMS_KANALY: JSON.stringify(KANALY_KLIENTA),
      OMS_RAPORTY_NAZWY_KANALOW: JSON.stringify(NAZWY_RAPORTU),
      ...KLUCZE,
    };
    s = await zalogowany(env, (db) => {
      // Krok instrukcji: granica raportu każdego kanału przed pierwszą sprzedażą (świeża baza bez historii).
      for (const r of ['ALLEGRO_PRZYKLADOWA', 'SKLEP_PRZYKLADOWA', 'RECZNE'])
        zalozGranice([env.OMS_DB_PATH, r, '2026-09-30'], env);
      idA = zapiszZamowienie(
        db,
        'allegro_przykladowa',
        mapujZamowienieAllegro(surowyAllegro, { metodaZId }),
        surowyAllegro,
      );
      idW = zapiszZamowienie(
        db,
        'woo_przykladowa',
        mapujZamowienie(surowyWoo, { instancje: { 1: { metoda: 'dpd' } }, poPozycji: [] }),
        surowyWoo,
      );
      const at = '2026-10-05T10:00:00Z';
      zapiszProduktSklepowy(db, {
        kanal: 'woo_przykladowa',
        produkt_id: 55,
        nazwa: 'Klocek sklepowy',
        sku_sklepu: 'KL-1',
        cena_gr: 12300,
        adres: 'https://sklep.przykladowa.example/klocek',
        odczytane_at: at,
      });
      zapiszProduktSklepowy(db, {
        kanal: 'allegro_przykladowa',
        produkt_id: 'of-1',
        nazwa: 'Klocek syntetyczny',
        cena_gr: 5000,
        odczytane_at: at,
      });
      utworzKartyZNiepowiazanych(db, { kanalySklepow: ['woo_przykladowa'] } as any);
    });
  }, 120_000);
  afterAll(async () => {
    await s?.a.app.close();
    s?.db.close();
    fetchSpy.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });

  const czysty = (url: string, o: Odp) => expect({ url, firma: firmaW(o.body) }).toEqual({ url, firma: [] });

  it('lista i menu filtra: oba kanały pod etykietami klienta, filtr zawęża do właściwego kanału', async () => {
    const lista = await s.get('/?wszystkie=1');
    expect(lista.status).toBe(200);
    czysty('/', lista);
    // Filtr kanału to lista wielokrotnego wyboru: pola wyboru, nie <option>.
    expect(lista.body).toContain('name="kanal" value="allegro_przykladowa"> Allegro Pracownia Przykładowa</label>');
    expect(lista.body).toContain('name="kanal" value="woo_przykladowa"> sklep.przykladowa.example</label>');
    for (const numer of ['ab-062', 'W-701']) expect(lista.body).toContain(numer);
    for (const [kanal, jest, nieMa] of [
      ['allegro_przykladowa', 'ab-062', 'W-701'],
      ['woo_przykladowa', 'W-701', 'ab-062'],
    ]) {
      const r = await s.get(`/?wszystkie=1&kanal=${kanal}`);
      expect(r.status).toBe(200);
      czysty(kanal, r);
      expect(r.body).toContain(`name="kanal" value="${kanal}" checked`);
      expect(r.body).toContain(jest);
      expect(r.body).not.toContain(`>${nieMa}<`);
    }
  });

  it('karta zamówienia każdego kanału: 200, kanał klienta, bez firmy autora', async () => {
    // Karta pokazuje etykietę kanału (jak lista), nie surowy klucz.
    for (const [id, kanal, numer, etykieta] of [
      [idA, 'allegro_przykladowa', 'ab-062', 'Allegro Pracownia Przykładowa'],
      [idW, 'woo_przykladowa', 'W-701', 'sklep.przykladowa.example'],
    ] as const) {
      const r = await s.get(`/zamowienia/${id}`);
      expect(r.status).toBe(200);
      czysty(`karta ${kanal}`, r);
      expect(r.body).toContain(numer);
      expect(r.body).toContain(etykieta);
    }
  });

  it('proforma (PDF) i ekran nadania: dane sprzedawcy i nadawcy klienta, zero firmy autora', async () => {
    const wyst = await s.post(`/zamowienia/${idW}/proforma`);
    expect(wyst.statusCode).toBe(302);
    const pdf = await s.get('/proformy/1/pdf');
    expect(pdf.status).toBe(200);
    expect(pdf.typ).toContain('pdf');
    expect(pdf.surowe.subarray(0, 4).toString()).toBe('%PDF');
    const nadaj = await s.get(`/zamowienia/${idW}/nadaj`);
    expect(nadaj.status).toBe(200);
    czysty('nadaj woo', nadaj);
    expect(nadaj.body).toContain('https://sklep.przykladowa.example/?post_type=product&amp;p=55');
  });

  // Treść PDF jest skompresowana: bez pdftotext ta część jest JAWNIE pominięta, nie zielona.
  it.skipIf(!pdftotext())('treść proformy (pdftotext): sprzedawca klienta, zero firmy autora', async () => {
    const pdf = await s.get('/proformy/1/pdf');
    const plik = join(dir, 'proforma.pdf');
    writeFileSync(plik, pdf.surowe);
    const tekst = execFileSync(pdftotext()!, ['-layout', '-enc', 'UTF-8', plik, '-'], { encoding: 'utf8' });
    expect(firmaW(tekst)).toEqual([]);
    for (const f of ['Pracownia Przykładowa sp. z o.o.', 'Klockowa 1', 'NIP: 1234563218', 'Klocek sklepowy'])
      expect(tekst).toContain(f);
  });

  it('cennik „Dodaj z magazynu”: sklep klienta jako cennik, ceny z jego katalogu (Allegro nigdy cennikiem)', async () => {
    const nowe = await s.get('/zamowienia/nowe');
    expect(nowe.status).toBe(200);
    czysty('nowe', nowe);
    expect(nowe.body).toContain('<option value="woo_przykladowa" selected>sklep.przykladowa.example</option>');
    expect(nowe.body).not.toContain('<option value="allegro_przykladowa"');
    const wyniki = await s.get('/zamowienia/nowe/magazyn/wyniki?magazyn=Klocek');
    expect(wyniki.status).toBe(200);
    czysty('wyniki nowe', wyniki);
    expect(wyniki.body).toContain('Klocek sklepowy');
    expect(wyniki.body).toContain('123.00 zł');
    const karta = await s.get(`/zamowienia/${idA}/magazyn/wyniki?magazyn=Klocek`);
    expect(karta.status).toBe(200);
    czysty('wyniki karty allegro', karta);
    expect(karta.body).toContain('Klocek sklepowy');
  });

  it('raport sprzedaży, eksport CSV i statystyki liczą oba kanały pod nazwami klienta', async () => {
    const r = await s.get('/raporty?od=2026-10-01&do=2026-10-31');
    expect(r.status, r.body.slice(0, 300)).toBe(200);
    czysty('raporty', r);
    expect(r.body).toContain('<span class="kanal-nazwa">Allegro Pracownia Przykładowa</span>');
    expect(r.body).toContain('<span class="kanal-nazwa">sklep.przykladowa.example</span>');
    const csv = await s.get('/raporty/eksport.csv?od=2026-10-01&do=2026-10-31');
    expect(csv.status).toBe(200);
    czysty('csv', csv);
    const wiersze = csv.body.replace(/^﻿/, '').trim().split(/\r?\n/);
    expect(wiersze.slice(1).sort()).toEqual([
      '2026-10-05;ALLEGRO_PRZYKLADOWA;ab-062;OMS;50,00;40,65;nie;tak',
      '2026-10-05;SKLEP_PRZYKLADOWA;W-701;OMS;123,00;100,00;nie;tak',
    ]);
    const st = await s.get('/statystyki?od=2026-10-01&do=2026-10-31');
    expect(st.status).toBe(200);
    czysty('statystyki', st);
    // Zamówienie z allegro_przykladowa rozpoznane jako Allegro (rozkład płatności je pomija).
    expect(st.body).toMatch(/<strong>1<\/strong> zamówień tego kanału stoi poza/);
  });

  it('magazyn: lista, karta produktu i powiązania pokazują kanały klienta pod etykietami', async () => {
    for (const url of ['/magazyn', '/magazyn/1', '/magazyn/powiazania', '/magazyn/pominiete']) {
      const r = await s.get(url);
      expect(r.status).toBe(200);
      czysty(url, r);
    }
    const lista = await s.get('/magazyn');
    expect(lista.body).toContain('<option value="woo_przykladowa">sklep.przykladowa.example</option>');
    expect(lista.body).toContain('<option value="allegro_przykladowa">Allegro Pracownia Przykładowa</option>');
    expect(lista.body).toContain('Klocek sklepowy');
    const karta = await s.get('/magazyn/1');
    expect(karta.body).toMatch(/sklep\.przykladowa\.example · KL-1/);
    const pow = await s.get('/magazyn/powiazania');
    expect(pow.body).toContain('Klocek syntetyczny');
    expect(pow.body).toContain('Allegro Pracownia Przykładowa');
  });

  it('przesyłki, faktury, integracje i /health: kanały klienta, alarmy łączności bez 500', async () => {
    for (const url of ['/przesylki', '/faktury', '/ustawienia/integracje', '/ustawienia/zamowienia-i-wysylka']) {
      const r = await s.get(url);
      expect(r.status, url).toBe(200);
      czysty(url, r);
    }
    expect((await s.get('/ustawienia/integracje')).body).toContain('/ustawienia/kanaly/allegro_przykladowa/wiazanie');
    const h = await s.get('/health');
    expect(h.status).toBe(200);
    czysty('health', h);
    const j = JSON.parse(h.body);
    expect(JSON.stringify(j.alarmy)).not.toMatch(/OMS_KANALY|brak kompletnej konfiguracji/);
  });
});

describe('instalacja bez kanałów: pusto jawnie, nie po firmie autora', () => {
  it('menu, cennik, magazyn i raport bez definicji kanałów nie pokazują kanałów firmy', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Sieć zabroniona'));
    const dir = mkdtempSync(join(tmpdir(), 'prz062-pusto-'));
    const env = {
      OMS_SPRZEDAWCA_NIP: '1234563218',
      OMS_RACHUNEK: '34109010140000000000000000',
      OMS_USER: 'serwis062',
      OMS_PASS: 'syntetyczne-serwisowe-062',
      OMS_PROFORMY_KATALOG: dir,
      OMS_ETYKIETY_KATALOG: dir,
      OMS_KANALY: '[]',
    };
    const s = await zalogowany(env, () => {});
    try {
      const lista = await s.get('/');
      expect(lista.status).toBe(200);
      expect(firmaW(lista.body)).toEqual([]);
      const opcje = [...lista.body.matchAll(/<input type="checkbox" name="kanal" value="([^"]*)"/g)].map((m) => m[1]);
      // „Indywidualne” (panel zamówień indywidualnych autora) tylko z OMS_KANAL_INDYWIDUALNY.
      expect(opcje).toContain('reczne');
      expect(opcje).not.toContain('indywidualne');
      expect(opcje.filter((o) => definicjeKanalowHistoryczne.some((k) => k.klucz === o))).toEqual([]);
      const nowe = await s.get('/zamowienia/nowe');
      expect(nowe.status).toBe(200);
      expect(firmaW(nowe.body)).toEqual([]);
      const magazyn = await s.get('/magazyn');
      expect(magazyn.status).toBe(200);
      expect(firmaW(magazyn.body)).toEqual([]);
      expect(magazyn.body).toContain('nie ma podpiętego żadnego sklepu');
      const raport = await s.get('/raporty?od=2026-10-01&do=2026-10-31');
      expect(raport.status).toBe(200);
      expect(firmaW(raport.body)).toEqual([]);
    } finally {
      await s.a.app.close();
      s.db.close();
      fetchSpy.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
