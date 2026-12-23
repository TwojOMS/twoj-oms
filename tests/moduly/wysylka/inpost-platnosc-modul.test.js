// „Opłać ponownie” i „Anuluj u kuriera” na panelu złożonym z PRAWDZIWEGO modułu wysyłki — usługa `wysylka.nadanie`
// NIE jest nadpisana, więc trasy wołają opakowanie z modul.ts, a ono prawdziwe createNadanie i prawdziwy klient ShipX.
// ⚠️ ŻADNE żądanie nie idzie do prawdziwego InPostu: InPost z pliku ma zmyślony token i adres `shipx.test`, a klient
// dostaje atrapę `fetchImpl` (odpowiedzi z zanonimizowanych nagrań tests/fixtures/inpost-shipx/; zmiany kopii — jawnie).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { zapiszZamowienie } from '../../../src/oms/db/zamowienia.js';
import { rozpocznijPrzesylke, oznaczPlatnoscOdrzucona } from '../../../src/moduly/wysylka/db/przesylki.js';
import { stanPrzesylki } from '../../../src/domena/przesylka-stan.js';
import { createInpostClient } from '../../../src/oms/kurierzy/inpost.js';
import { nowyPanel, jako, ORIGIN, HTML } from '../../pomoc/panel-konta-testowe.js';
import { modulRdzen } from '../../../src/moduly/rdzen/modul.ts';
import { modulWeb } from '../../../src/core/web/modul.ts';
import { modulKanaly } from '../../../src/moduly/kanaly/modul.ts';
import { modulFaktury } from '../../../src/moduly/faktury/modul.ts';
import { modulWiadomosci } from '../../../src/moduly/wiadomosci/modul.ts';
import { createModulZamowienia } from '../../../src/moduly/zamowienia/modul.ts';
import { createModulWysylka } from '../../../src/moduly/wysylka/modul.ts';
import { modulMagazyn } from '../../../src/moduly/magazyn/modul.ts';
import { modulUstawienia } from '../../../src/moduly/ustawienia/modul.ts';
import { modulMarketing } from '../../../src/moduly/marketing/modul.ts';
import { modulZdrowie } from '../../../src/moduly/zdrowie/modul.ts';

const nagranie = (plik) =>
  JSON.parse(readFileSync(new URL(`../../fixtures/inpost-shipx/${plik}.json`, import.meta.url), 'utf8'));

const URL_API = 'https://shipx.test/v1';
const SID = 3100000001;
const NUMER_N7 = '620000000000000000000001';
const OFERTA_STANDARD = 3152404270;
const PDF = '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n';
const ZPL = '^XA^FO50,50^FDInPost^FS^XZ';
const ENV = {
  INPOST_TOKEN: 'eyJ.ZMYSLONY-TOKEN.modul',
  INPOST_ORGANIZACJA: '4242',
  INPOST_URL: URL_API,
  INPOST_PACZKOMAT_NADAWCZY: 'xyz01m',
  DPD_NADAWCA_NAZWA: 'Pracownia Testowa',
  DPD_NADAWCA_ULICA: 'Zmyślona 1',
  DPD_NADAWCA_KOD: '00-950',
  DPD_NADAWCA_MIASTO: 'Lampowo',
  DPD_NADAWCA_TELEFON: '000000000',
  DPD_NADAWCA_EMAIL: 'nadawca@example.invalid',
};

// Zamówienie sklepowe → taryfa sklepowa. Nagranie N1 było przesyłką allegrową, więc kopia dostaje taryfę standard
// (zmiana jawna): oferta ma być kupiona wyłącznie po taryfie przesyłki, a ta zgadza się z zamówieniem.
const TARYFA = 'inpost_locker_standard';
const N1 = () => {
  const n = nagranie('1-get-po-odrzuconej-platnosci');
  n.service = TARYFA;
  if (n.selected_offer?.service) n.selected_offer.service.id = TARYFA;
  return n;
};
const N4 = () => ({ ...nagranie('4-put-odpowiedz'), service: TARYFA });
const N5 = () => nagranie('5-get-po-put-offers-prepared');
const N6 = () => nagranie('6-buy-200');
const N7 = () => ({ ...nagranie('7-get-confirmed'), service: TARYFA });

const json = (status, cialo) => ({
  status,
  ok: status >= 200 && status < 300,
  text: async () => (cialo === undefined ? '' : JSON.stringify(cialo)),
});
const bin = (status, tresc) => ({
  status,
  ok: status >= 200 && status < 300,
  arrayBuffer: async () => {
    const b = Buffer.from(tresc, 'latin1');
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  },
});
const G = `GET /shipments/${SID}`;
const PUT = `PUT /shipments/${SID}`;
const BUY = `POST /shipments/${SID}/buy`;
const DEL = `DELETE /shipments/${SID}`;

/** Atrapa ShipX po trasach (kolejka odpowiedzi, ostatnia się powtarza). Inny adres niż `shipx.test` = błąd testu. */
function atrapaShipx(trasy) {
  const kolejki = Object.fromEntries(Object.entries(trasy).map(([k, v]) => [k, [...v]]));
  const wywolania = [];
  const fetchImpl = vi.fn(async (adres, opcje = {}) => {
    const a = String(adres);
    if (!a.startsWith(URL_API)) throw new Error(`atrapa: żądanie poza atrapą ShipX: ${a}`);
    const klucz = `${opcje.method ?? 'GET'} ${a.slice(URL_API.length)}`;
    wywolania.push({ klucz, body: opcje.body === undefined ? undefined : JSON.parse(opcje.body) });
    const kolejka = kolejki[klucz];
    if (!kolejka?.length) throw new Error(`atrapa: nieprzewidziane żądanie ${klucz}`);
    return kolejka.length > 1 ? kolejka.shift() : kolejka[0];
  });
  const ile = (klucz) => wywolania.filter((w) => w.klucz === klucz).length;
  const ciala = (klucz) => wywolania.filter((w) => w.klucz === klucz).map((w) => w.body);
  return { fetchImpl, wywolania, ile, ciala };
}

const zamowienie = () => ({
  zrodlo_id: 70101,
  numer: '70101',
  klient: { email: 'kupujacy@example.com', phone: '+48500000000' },
  dostawa: {
    first_name: 'Jan',
    last_name: 'Przykładowy',
    address_1: 'Polna 1',
    postcode: '00-001',
    city: 'Lampowo',
    country: 'PL',
  },
  metoda_wysylki: 'inpost_paczkomat',
  kwota_pobrania: null,
  chce_fakture: 0,
  nip: null,
  kwota_brutto: '99.00',
  punkt_odbioru: 'ABC01N',
  status_woo: 'processing',
  oplacone_at: '2026-12-17T10:00:00',
  anulowane: 0,
  utworzone_at: '2026-12-17T09:00:00',
  pozycje: [],
});

const panele = [];
afterEach(async () => {
  vi.useRealTimers();
  while (panele.length) await panele.pop().close();
});

/** Panel z prawdziwym modułem wysyłki; `podglad.nadanie` = usługa z rejestru, którą widzą trasy. */
function panel(trasy = {}) {
  const shipx = atrapaShipx(trasy);
  const createInpost = vi.fn((opcje) => createInpostClient({ ...opcje, fetchImpl: shipx.fetchImpl }));
  const podglad = {};
  const podgladacz = {
    nazwa: 'test-podgladacz',
    wersja: '1.0.0',
    wymaga: ['wysylka'],
    migracje: [],
    menu: [],
    uprawnienia: [],
    konfiguracja: () => null,
    zbuduj: (ctx) => {
      podglad.nadanie = ctx.usluga('wysylka', 'nadanie');
      return {};
    },
  };
  const sklep = { dodajNotatke: vi.fn(async () => ({ id: 1 })) };
  const p = nowyPanel({
    env: ENV,
    sklepy: { pro: sklep },
    moduly: [
      modulRdzen,
      modulWeb,
      modulKanaly,
      modulFaktury,
      modulWiadomosci,
      createModulZamowienia({ zWiadomosciami: true }),
      createModulWysylka({ fabryki: { createInpost } }),
      modulMagazyn,
      modulUstawienia,
      modulMarketing,
      modulZdrowie,
      podgladacz,
    ],
  });
  panele.push(p.app);
  zalozKonto(p.db, { login: 'adam', imie: 'Adam', haslo: 'h', rola: 'administrator', admin: true });
  const id = zapiszZamowienie(p.db, 'pro', zamowienie(), {});
  rozpocznijPrzesylke(p.db, id, 'inpost');
  const przesylkaId = p.db.prepare('SELECT id FROM przesylki WHERE zamowienie_id = ?').get(id).id;
  oznaczPlatnoscOdrzucona(p.db, przesylkaId, {
    idPrzesylkiKuriera: SID,
    kod: 'debt_collection',
    at: '2026-12-17T12:06:34.419+01:00',
  });
  const post = async (akcja) => {
    await p.app.ready(); // wtyczki Fastify startują na prawdziwym zegarze
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const odp = p.app.inject({
      method: 'POST',
      url: `/zamowienia/${id}/przesylki/${przesylkaId}/${akcja}`,
      headers: { ...HTML, ...ORIGIN, ...jako(p.db, 'adam') },
    });
    await vi.advanceTimersByTimeAsync(40_000); // odpytywanie ShipX co 1 s, limit 30 s
    return odp;
  };
  const wiersz = () => p.db.prepare('SELECT * FROM przesylki WHERE id = ?').get(przesylkaId);
  return { ...p, ...shipx, createInpost, podglad, id, przesylkaId, post, wiersz };
}

describe('trasy płatności przesyłki przez usługę modułu wysyłki (bez nadpisania wysylka.nadanie)', () => {
  it('„Opłać ponownie”: PUT, buy oferty taryfy przesyłki, wiersz nadany z numerem, bez strony odmowy', async () => {
    const t = panel({
      [G]: [json(200, N1()), json(200, N5()), json(200, N7())],
      [PUT]: [json(200, N4())],
      [BUY]: [json(200, N6())],
      [`GET /shipments/${SID}/label?format=pdf`]: [bin(200, PDF)],
      [`GET /shipments/${SID}/label?format=zpl`]: [bin(200, ZPL)],
    });
    expect(t.createInpost).toHaveBeenCalledTimes(1);
    const r = await t.post('oplac');
    expect(r.body).not.toContain('Nie udało się opłacić przesyłki');
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toMatch(new RegExp(`^/zamowienia/${t.id}(\\?|#|$)`));
    expect(t.ile(PUT)).toBe(1);
    expect(t.ile(BUY)).toBe(1);
    expect(t.ciala(BUY)[0]).toEqual({ offer_id: OFERTA_STANDARD });
    expect(t.ile(DEL)).toBe(0);
    const w = t.wiersz();
    expect(w.status).toBe('nadana');
    expect(w.numer_listu).toBe(NUMER_N7);
    expect(stanPrzesylki(w)).toBe('nadana'); // kolumna kodu zostaje (plan D4: zakonczPrzesylke bez zmian)
  });

  it('„Anuluj u kuriera”: PUT bez taryfy, DELETE, wiersz „blad” (miejsce pod nowe nadanie), bez strony odmowy', async () => {
    const t = panel({
      [G]: [json(200, N1()), json(200, N5()), json(404, { error: 'resource_not_found', message: 'not found' })],
      [PUT]: [json(200, N4())],
      [DEL]: [json(204)],
    });
    const r = await t.post('anuluj-u-kuriera');
    expect(r.body).not.toContain('Nie udało się anulować przesyłki');
    expect(r.statusCode).toBe(302);
    expect(t.ile(PUT)).toBe(1);
    expect(t.ciala(PUT)[0]).not.toHaveProperty('service');
    expect(t.ile(DEL)).toBe(1);
    expect(t.ile(BUY)).toBe(0);
    const w = t.wiersz();
    expect(w.status).toBe('blad');
    expect(w.blad_opis).toBe(`anulowana u kuriera (przesyłka ${SID}, status brak)`);
  });
});

// Każda metoda `nadanie.*` wołana przez trasy i inne moduły musi istnieć w opakowaniu z modul.ts — inaczej
// trasa dostaje TypeError, choć testy wstrzykujące createNadanie wprost są zielone.
const SRC = fileURLToPath(new URL('../../../src/', import.meta.url));
const pliki = (kat) =>
  readdirSync(kat).flatMap((n) => {
    const s = join(kat, n);
    return statSync(s).isDirectory() ? pliki(s) : /\.(js|ts|ejs)$/.test(n) ? [s] : [];
  });

function metodyWolaneNaNadaniu() {
  const nazwy = new Map();
  for (const plik of pliki(SRC)) {
    const rel = relative(SRC, plik).replaceAll('\\', '/');
    if (rel === 'moduly/wysylka/services/nadanie.js') continue; // sama implementacja
    const tresc = readFileSync(plik, 'utf8');
    // `nadanie.x` / `nadanie?.x` w kodzie — bez napisów ('nadanie.sprawdzenie' w logu) i nazw plików (nadanie.js).
    for (const m of tresc.matchAll(/(?<![\w'"`./-])nadanie\??\.([A-Za-z_]\w*)\b(?!\.)/g))
      if (m[1] !== 'js') nazwy.set(m[1], rel);
    // Wywołanie pośrednie `nadanie[wykonaj]` — nazwy z tablicy operacji w tym samym pliku.
    if (/\bnadanie\[wykonaj\]/.test(tresc))
      for (const m of tresc.matchAll(/\bwykonaj:\s*'(\w+)'/g)) nazwy.set(m[1], `${rel} (nadanie[wykonaj])`);
  }
  return nazwy;
}

describe('zgodność opakowania wysylka.nadanie z wołającymi', () => {
  it('skan znajduje wywołania tras (sanity) — w tym oba przyciski płatności', () => {
    const nazwy = [...metodyWolaneNaNadaniu().keys()];
    expect(nazwy).toEqual(expect.arrayContaining(['nadaj', 'sprawdzPonownie', 'oplacPonownie', 'anulujUKuriera']));
  });

  it('każda metoda wołana na usłudze nadania istnieje w opakowaniu modułu', () => {
    const { podglad } = panel();
    const wOpakowaniu = new Set(Object.keys(podglad.nadanie));
    const brakujace = [...metodyWolaneNaNadaniu()]
      .filter(([nazwa]) => !wOpakowaniu.has(nazwa))
      .map(([nazwa, gdzie]) => `${nazwa} ← ${gdzie}`);
    expect(brakujace).toEqual([]);
  });
});
