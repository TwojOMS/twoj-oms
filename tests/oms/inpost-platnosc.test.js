import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  createInpostClient,
  platnoscOdrzucona,
  cialoPrzeliczenia,
  LIMIT_ODPYTYWANIA_MS,
} from '../../src/oms/kurierzy/inpost.js';
import { uslugaInpost } from '../../src/domena/usluga-inpost.js';

// Odrzucona płatność przesyłki ShipX, ponowna opłata i anulowanie nieopłaconej przesyłki.
// ⚠️ ŻADNE żądanie nie idzie do prawdziwego InPostu: odpowiedzi pochodzą z zanonimizowanych nagrań
// (tests/fixtures/inpost-shipx/), a `fetchImpl` jest atrapą. Każda zmiana kopii nagrania jest jawna w teście.

const nagranie = (plik) =>
  JSON.parse(readFileSync(new URL(`../fixtures/inpost-shipx/${plik}.json`, import.meta.url), 'utf8'));
const N1 = () => nagranie('1-get-po-odrzuconej-platnosci');
const N3 = () => nagranie('3-delete-w-offer-selected-400');
const N4 = () => nagranie('4-put-odpowiedz');
const N5 = () => nagranie('5-get-po-put-offers-prepared');
const N6 = () => nagranie('6-buy-200');
const N7 = () => nagranie('7-get-confirmed');

const TOKEN = 'eyJTESTOWY.TOKEN-INPOST.PLATNOSC';
const URL_API = 'https://shipx.test/v1';
const SID = 3100000001;
const NUMER_N7 = '620000000000000000000001';
const OFERTA_ALLEGRO = 3152404277;
const OFERTA_STANDARD = 3152404270;
const STARA_PORAZKA = 2887406030;

const nadawca = {
  nazwa: 'Pracownia Półcień',
  ulica: 'ul. Przykładowa 1',
  kod: '00-001',
  miasto: 'Lampowo',
  kraj: 'PL',
  phone: '600000000',
  email: 'sklep@example.com',
};

const ZAMOWIENIE_ALLEGRO = { sklep: 'allegro_polcien', numer: '70001' };
const ZAMOWIENIE_SKLEPU = { sklep: 'polcien', numer: '70002' };

const PDF = '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n';
const ZPL = '^XA^FO50,50^FDInPost^FS^XZ';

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
const BLAD_SIECI = { bladSieci: 'socket hang up' };

const G = `GET /shipments/${SID}`;
const PUT = `PUT /shipments/${SID}`;
const BUY = `POST /shipments/${SID}/buy`;
const DEL = `DELETE /shipments/${SID}`;
const PDF_K = `GET /shipments/${SID}/label?format=pdf`;
const ZPL_K = `GET /shipments/${SID}/label?format=zpl`;

/**
 * Atrapa ShipX po trasach: każda trasa ma kolejkę odpowiedzi, ostatnia powtarza się bez końca.
 * Trasa bez odpowiedzi = błąd testu (żądanie, którego scenariusz nie przewidział).
 */
function atrapa(trasy) {
  const kolejki = Object.fromEntries(Object.entries(trasy).map(([k, v]) => [k, [...v]]));
  const wywolania = [];
  const fetchImpl = vi.fn(async (adres, opcje = {}) => {
    const klucz = `${opcje.method ?? 'GET'} ${String(adres).slice(URL_API.length)}`;
    wywolania.push({ klucz, body: opcje.body === undefined ? undefined : JSON.parse(opcje.body) });
    const kolejka = kolejki[klucz];
    if (!kolejka?.length) throw new Error(`atrapa: nieprzewidziane żądanie ${klucz}`);
    const o = kolejka.length > 1 ? kolejka.shift() : kolejka[0];
    if (o.bladSieci) throw new Error(o.bladSieci);
    return o;
  });
  const c = createInpostClient({ url: URL_API, token: TOKEN, organizacja: 13800, nadawca, fetchImpl });
  const ile = (klucz) => wywolania.filter((w) => w.klucz === klucz).length;
  const ciala = (klucz) => wywolania.filter((w) => w.klucz === klucz).map((w) => w.body);
  return { c, wywolania, ile, ciala };
}

/** Przebieg na sztucznym zegarze: wynik albo wyjątek (zwrócony, nie rzucony). */
async function przebieg(obietnica, ms = LIMIT_ODPYTYWANIA_MS + 5000) {
  const p = obietnica.then(
    (w) => ({ w }),
    (e) => ({ e }),
  );
  await vi.advanceTimersByTimeAsync(ms);
  return p;
}

const z = (dane, zmiany) => ({ ...dane, ...zmiany });
const porazka = (id, at, details = { status: 422, error: 'debt_collection', message: 'debt_collection' }) => ({
  id,
  status: 'failure',
  offer_id: 1,
  details,
  created_at: at,
  updated_at: at,
});
const sukces = (id, at) => ({ id, status: 'success', offer_id: 1, details: {}, created_at: at, updated_at: at });

afterEach(() => {
  vi.useRealTimers();
});

describe('platnoscOdrzucona(dane, pominiete) — ostatnia transakcja przesyłki bez numeru', () => {
  it('N1: porażka debt_collection z chwilą updated_at', () => {
    expect(platnoscOdrzucona(N1())).toEqual({ kod: 'debt_collection', at: '2026-12-17T12:06:34.419+01:00' });
  });
  it('N7 (opłacona, z numerem i z sukcesem po porażce) → null', () => {
    expect(platnoscOdrzucona(N7())).toBeNull();
  });
  it('N1 z numerem listu i jedyną porażką → null', () => {
    expect(platnoscOdrzucona(z(N1(), { tracking_number: NUMER_N7 }))).toBeNull();
  });
  it('N1 + późniejsza transakcja success → null', () => {
    const d = N1();
    d.transactions.push(sukces(2, '2026-12-17T12:30:00.000+01:00'));
    expect(platnoscOdrzucona(d)).toBeNull();
  });
  it('ostatnia = najpóźniejsza po czasie, nie po pozycji w tablicy', () => {
    const d = N1();
    d.transactions.unshift(porazka(5, '2026-12-17T13:00:00.000+01:00'));
    expect(platnoscOdrzucona(d)).toEqual({ kod: 'debt_collection', at: '2026-12-17T13:00:00.000+01:00' });
    const s = N1();
    s.transactions.unshift(sukces(6, '2026-12-17T13:00:00.000+01:00'));
    expect(platnoscOdrzucona(s)).toBeNull();
  });
  it('transakcja bez daty w środku listy nie odbiera wygranej późniejszemu sukcesowi', () => {
    const bezDaty = { ...porazka(11, null), created_at: undefined, updated_at: undefined };
    const d = z(N1(), {
      transactions: [
        sukces(10, '2026-12-17T13:00:00.000+01:00'),
        bezDaty,
        porazka(12, '2026-12-17T12:00:00.000+01:00'),
      ],
    });
    expect(platnoscOdrzucona(d)).toBeNull();
  });
  it('dwie porażki → at późniejszej', () => {
    const d = N1();
    d.transactions.push(porazka(7, '2026-12-17T12:40:00.000+01:00'));
    expect(platnoscOdrzucona(d)?.at).toBe('2026-12-17T12:40:00.000+01:00');
  });
  it('N1 z pominiętą starą porażką → null; nowa porażka spoza pominiętych → nowa', () => {
    const pominiete = new Set([String(STARA_PORAZKA)]);
    expect(platnoscOdrzucona(N1(), pominiete)).toBeNull();
    const d = N1();
    d.transactions.push(porazka(8, '2026-12-17T12:50:00.000+01:00'));
    expect(platnoscOdrzucona(d, pominiete)).toEqual({ kod: 'debt_collection', at: '2026-12-17T12:50:00.000+01:00' });
  });
  it('brak albo pusta lista transakcji → null', () => {
    expect(platnoscOdrzucona(z(N1(), { transactions: [] }))).toBeNull();
    const d = N1();
    delete d.transactions;
    expect(platnoscOdrzucona(d)).toBeNull();
    expect(platnoscOdrzucona(null)).toBeNull();
  });
  it('kod z message, gdy brak error; bez obu — „nieznany”', () => {
    const at = '2026-12-17T12:06:34.000+01:00';
    expect(platnoscOdrzucona(z(N1(), { transactions: [porazka(1, at, { message: 'limit' })] }))?.kod).toBe('limit');
    expect(platnoscOdrzucona(z(N1(), { transactions: [porazka(1, at, {})] }))?.kod).toBe('nieznany');
  });
  it('sukces bez daty wygrywa z każdą porażką (opłata mogła przejść — nie wolno kupić drugi raz)', () => {
    const bezDaty = { ...sukces(20, null), created_at: undefined, updated_at: undefined };
    const przed = z(N1(), { transactions: [porazka(21, '2026-12-17T12:00:00.000+01:00'), bezDaty] });
    expect(platnoscOdrzucona(przed)).toBeNull();
    const po = z(N1(), { transactions: [bezDaty, porazka(22, '2026-12-17T13:00:00.000+01:00')] });
    expect(platnoscOdrzucona(po)).toBeNull();
  });
  it('pusty albo biały kod błędu → „nieznany” (stan odrzuconej płatności, nie „tworzona”)', () => {
    const at = '2026-12-17T12:06:34.000+01:00';
    const kod = (details) => platnoscOdrzucona(z(N1(), { transactions: [porazka(1, at, details)] }))?.kod;
    expect(kod({ error: '' })).toBe('nieznany');
    expect(kod({ error: '   ', message: ' ' })).toBe('nieznany');
    expect(kod({ error: '', message: 'limit' })).toBe('limit');
  });
});

describe('nadanie kończy odpytywanie na odrzuconej płatności', () => {
  it('POST bez transakcji, pierwszy GET = N1 → platnoscOdrzucona po jednym GET, bez etykiet', async () => {
    vi.useFakeTimers();
    const { c, ile } = atrapa({
      'POST /organizations/13800/shipments': [json(201, z(N1(), { transactions: [] }))],
      [G]: [json(200, N1())],
    });
    const p = c.nadaj({
      zamowienie: { numer: '70001', punkt_odbioru: 'ABC01N', dostawa: { first_name: 'Jan', last_name: 'Przykładowy' } },
      paczka: { waga: 1, gabaryt: 'A' },
      adres: { nazwa: 'Jan Przykładowy', kraj: 'PL', phone: '500000000' },
    });
    await vi.advanceTimersByTimeAsync(1000);
    const w = await p;
    expect(w.platnoscOdrzucona).toEqual({ kod: 'debt_collection', at: '2026-12-17T12:06:34.419+01:00' });
    expect(w).toMatchObject({ shipmentId: SID, numerListu: null, wTrakcieTworzenia: false, etykietaPdf: null });
    expect(ile(G)).toBe(1);
    expect(ile(PDF_K) + ile(ZPL_K)).toBe(0);
  });

  it('sprawdzPrzesylke: porażka już w pierwszej odpowiedzi → bez żadnego GET', async () => {
    vi.useFakeTimers();
    const { c, wywolania } = atrapa({});
    const { w } = await przebieg(c.sprawdzPrzesylke(SID, { tekst: '{}', dane: N1() }));
    expect(w.platnoscOdrzucona?.kod).toBe('debt_collection');
    expect(wywolania).toHaveLength(0);
  });
});

// Udany przebieg z nagrań: N1 → PUT (N4) → offers_prepared (N5) → buy (N6) → confirmed (N7).
const trasyUdane = (n1 = N1()) => ({
  [G]: [json(200, n1), json(200, N5()), json(200, N7())],
  [PUT]: [json(200, N4())],
  [BUY]: [json(200, N6())],
  [PDF_K]: [bin(200, PDF)],
  [ZPL_K]: [bin(200, ZPL)],
});

describe('oplacPonownie(shipmentId, zamowienie)', () => {
  it('kupuje ofertę TARYFY PRZESYŁKI (allegro), nie pierwszą dostępną; PUT według odczytu', async () => {
    vi.useFakeTimers();
    const n1 = N1();
    n1.custom_attributes.customer_delivering_code = '000000';
    const { c, ile, ciala } = atrapa(trasyUdane(n1));
    const { w, e } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(e).toBeUndefined();
    expect(w.numerListu).toBe(NUMER_N7);
    expect(Buffer.isBuffer(w.etykietaPdf)).toBe(true);
    expect(ile(BUY)).toBe(1);
    expect(ciala(BUY)[0]).toEqual({ offer_id: OFERTA_ALLEGRO });
    expect(ciala(BUY)[0].offer_id).not.toBe(OFERTA_STANDARD);
    expect(ciala(PUT)[0]).toEqual({
      service: 'inpost_locker_allegro',
      reference: '0b7f2c3e-0000-4000-8000-000000000001',
      sending_method: 'any_point',
      custom_attributes: { target_point: 'ABC01N', sending_method: 'any_point', dropoff_point: 'XYZ01M' },
      receiver: { first_name: 'Jan', last_name: 'Przykładowy', email: 'kupujacy@example.com', phone: '500000000' },
      sender: {
        company_name: 'Pracownia Półcień',
        first_name: 'Anna',
        last_name: 'Nadawczyni',
        email: 'sklep@example.com',
        phone: '600000000',
        address: { line1: 'ul. Przykładowa 1', line2: null, city: 'Lampowo', post_code: '00-001', country_code: 'PL' },
      },
      parcels: [{ template: 'small', weight: { amount: 25, unit: 'kg' } }],
      insurance: { amount: 5000, currency: 'PLN' },
    });
  });

  it('bez zamówienia taryfa z odczytu przesyłki (service) wystarcza', async () => {
    vi.useFakeTimers();
    const { c, ciala } = atrapa(trasyUdane());
    const { w } = await przebieg(c.oplacPonownie(SID));
    expect(w.numerListu).toBe(NUMER_N7);
    expect(ciala(BUY)[0]).toEqual({ offer_id: OFERTA_ALLEGRO });
  });

  it('okno po zakupie: GET z samą starą porażką to nie odrzucenie; następny daje numer', async () => {
    vi.useFakeTimers();
    const trasy = trasyUdane();
    trasy[G] = [json(200, N1()), json(200, N5()), json(200, N5()), json(200, N7())];
    const { c, ile } = atrapa(trasy);
    const { w } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(w.platnoscOdrzucona ?? null).toBeNull();
    expect(w.numerListu).toBe(NUMER_N7);
    expect(ile(G)).toBe(4);
  });

  it('taryfa przesyłki niedostępna → odmowa z powodem, zero buy (nigdy inna taryfa)', async () => {
    vi.useFakeTimers();
    const n5 = N5();
    const allegro = n5.offers.find((o) => o.id === OFERTA_ALLEGRO);
    allegro.status = 'unavailable';
    allegro.unavailability_reasons = [{ key: 'allegro_unavailable', message: 'allegro_unavailable' }];
    const trasy = trasyUdane();
    trasy[G] = [json(200, N1()), json(200, n5)];
    const { c, ile } = atrapa(trasy);
    const { e } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(e.message).toBe('InPost nie oferuje taryfy inpost_locker_allegro dla tej przesyłki: allegro_unavailable');
    expect(e.dlaOperatora).toBe(true);
    expect(e.shipmentId).toBe(SID);
    expect(ile(BUY)).toBe(0);
  });

  it('brak oferty tej taryfy → „brak oferty”, zero buy', async () => {
    vi.useFakeTimers();
    const n5 = N5();
    n5.offers = n5.offers.filter((o) => o.service.id !== 'inpost_locker_allegro');
    const trasy = trasyUdane();
    trasy[G] = [json(200, N1()), json(200, n5)];
    const { c, ile } = atrapa(trasy);
    const { e } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(e.message).toBe('InPost nie oferuje taryfy inpost_locker_allegro dla tej przesyłki: brak oferty');
    expect(ile(BUY)).toBe(0);
  });

  it('taryfa nieznana (service i selected_offer puste, bez zamówienia) → odmowa, zero PUT i buy', async () => {
    vi.useFakeTimers();
    const d = z(N4(), { service: null, selected_offer: null, transactions: N1().transactions });
    const { c, ile } = atrapa({ [G]: [json(200, d)] });
    const { e } = await przebieg(c.oplacPonownie(SID, undefined));
    expect(e.message).toBe('Nie wiadomo, na jakiej taryfie nadano przesyłkę — nic nie kupiono.');
    expect(ile(PUT) + ile(BUY)).toBe(0);
  });

  it('taryfa nieznana w odczycie + zamówienie sklepowe → taryfa zamówienia', async () => {
    vi.useFakeTimers();
    const d = z(N1(), { service: null, selected_offer: null });
    const trasy = trasyUdane(d);
    const { c, ciala } = atrapa(trasy);
    expect(uslugaInpost(ZAMOWIENIE_SKLEPU)).toBe('inpost_locker_standard');
    const { w } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_SKLEPU));
    expect(w.numerListu).toBe(NUMER_N7);
    expect(ciala(PUT)[0].service).toBe('inpost_locker_standard');
    expect(ciala(BUY)[0]).toEqual({ offer_id: OFERTA_STANDARD });
  });

  it('taryfa przesyłki różna od taryfy zamówienia → odmowa, zero PUT', async () => {
    vi.useFakeTimers();
    expect(uslugaInpost(ZAMOWIENIE_SKLEPU)).toBe('inpost_locker_standard');
    const { c, ile } = atrapa({ [G]: [json(200, N1())] });
    const { e } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_SKLEPU));
    expect(e.message).toBe(
      'Taryfa przesyłki (inpost_locker_allegro) różni się od taryfy zamówienia (inpost_locker_standard) — nic nie kupiono.',
    );
    expect(ile(PUT) + ile(BUY)).toBe(0);
  });

  it('już opłacona (N7) → numer i etykiety, zero PUT i buy', async () => {
    vi.useFakeTimers();
    const { c, ile } = atrapa({ [G]: [json(200, N7())], [PDF_K]: [bin(200, PDF)], [ZPL_K]: [bin(200, ZPL)] });
    const { w } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(w.numerListu).toBe(NUMER_N7);
    expect(ile(PUT) + ile(BUY)).toBe(0);
  });

  it('zakup w toku (po porażce późniejszy success, bez numeru) → zero PUT i buy', async () => {
    vi.useFakeTimers();
    const d = N1();
    d.transactions.push(sukces(9, '2026-12-17T12:34:16.649+01:00'));
    const { c, ile } = atrapa({
      [G]: [json(200, d), json(200, N7())],
      [PDF_K]: [bin(200, PDF)],
      [ZPL_K]: [bin(200, ZPL)],
    });
    const { w } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(w.numerListu).toBe(NUMER_N7);
    expect(ile(PUT) + ile(BUY)).toBe(0);
  });

  it('zakup w toku i błąd odpytywania → wyjątek z poZakupie, zero PUT i buy', async () => {
    vi.useFakeTimers();
    const d = N1();
    d.transactions.push(sukces(9, '2026-12-17T12:34:16.649+01:00'));
    const { c, ile } = atrapa({ [G]: [json(200, d), json(500, { error: 'internal_error', message: 'boom' })] });
    const { e } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(e?.poZakupie).toBe(true);
    expect(e.shipmentId).toBe(SID);
    expect(ile(PUT) + ile(BUY)).toBe(0);
  });

  it('znów brak środków: po buy nowa porażka → platnoscOdrzucona z nowym at', async () => {
    vi.useFakeTimers();
    const ponownie = N1();
    ponownie.transactions.push(porazka(2887999999, '2026-12-17T12:35:00.000+01:00'));
    const trasy = trasyUdane();
    trasy[G] = [json(200, N1()), json(200, N5()), json(200, ponownie)];
    const { c, ile } = atrapa(trasy);
    const { w } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(w.platnoscOdrzucona).toEqual({ kod: 'debt_collection', at: '2026-12-17T12:35:00.000+01:00' });
    expect(w.numerListu).toBeNull();
    expect(ile(BUY)).toBe(1);
    expect(ile(PDF_K)).toBe(0);
  });

  it('pobranie: przeliczenie zgubiło kwotę → odmowa, zero buy', async () => {
    vi.useFakeTimers();
    const n1 = z(N1(), { cod: { amount: 12.5, currency: 'PLN' } });
    const trasy = trasyUdane(n1);
    trasy[G] = [json(200, n1), json(200, N5())];
    const { c, ile } = atrapa(trasy);
    const { e } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(e.message).toBe('InPost po przeliczeniu zmienił punkt odbioru albo kwotę pobrania — nic nie kupiono.');
    expect(ile(BUY)).toBe(0);
  });

  it('pobranie: zgodna kwota po przeliczeniu → PUT niesie cod, zakup idzie', async () => {
    vi.useFakeTimers();
    const cod = { amount: 12.5, currency: 'PLN' };
    const n1 = z(N1(), { cod });
    const trasy = trasyUdane(n1);
    trasy[G] = [json(200, n1), json(200, z(N5(), { cod })), json(200, z(N7(), { cod }))];
    const { c, ile, ciala } = atrapa(trasy);
    const { w } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(w.numerListu).toBe(NUMER_N7);
    expect(ciala(PUT)[0].cod).toEqual(cod);
    expect(ile(BUY)).toBe(1);
  });

  it('punkt odbioru zmieniony po przeliczeniu → odmowa, zero buy', async () => {
    vi.useFakeTimers();
    const n5 = N5();
    n5.custom_attributes.target_point = 'ZZZ99Z';
    const trasy = trasyUdane();
    trasy[G] = [json(200, N1()), json(200, n5)];
    const { c, ile } = atrapa(trasy);
    const { e } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(e.message).toMatch(/zmienił punkt odbioru/);
    expect(ile(BUY)).toBe(0);
  });

  it('odpowiedź PUT z innym punktem odbioru → odmowa od razu, bez odpytywania i zero buy', async () => {
    vi.useFakeTimers();
    const n4 = N4();
    n4.custom_attributes.target_point = 'ZZZ99Z';
    const trasy = trasyUdane();
    trasy[PUT] = [json(200, n4)];
    const { c, ile } = atrapa(trasy);
    const { e } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(e?.message).toBe('InPost po przeliczeniu zmienił punkt odbioru albo kwotę pobrania — nic nie kupiono.');
    expect(ile(G)).toBe(1);
    expect(ile(BUY)).toBe(0);
  });

  it('oferty nieprzygotowane w 30 s → odmowa, zero buy', async () => {
    vi.useFakeTimers();
    const trasy = trasyUdane();
    trasy[G] = [json(200, N1()), json(200, N4())];
    const { c, ile } = atrapa(trasy);
    const { e } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(e.message).toBe('InPost nie przygotował ofert w 30 s — nic nie kupiono.');
    expect(ile(BUY)).toBe(0);
  });

  it('status poza edytowalnymi → odmowa, zero PUT', async () => {
    vi.useFakeTimers();
    const { c, ile } = atrapa({ [G]: [json(200, z(N1(), { status: 'canceled' }))] });
    const { e } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(e.message).toBe(`InPost: przesyłka ${SID} ma status canceled — opłata niemożliwa.`);
    expect(ile(PUT)).toBe(0);
  });

  it('PUT odrzucony → odmowa „odrzucił przeliczenie”, zero buy', async () => {
    vi.useFakeTimers();
    const trasy = trasyUdane();
    trasy[PUT] = [json(409, { error: 'shipment_locked', message: 'shipment_locked' })];
    const { c, ile } = atrapa(trasy);
    const { e } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(e.message).toMatch(/^InPost odrzucił przeliczenie przesyłki: shipment_locked/);
    expect(e.shipmentId).toBe(SID);
    expect(ile(BUY)).toBe(0);
  });

  it('buy odrzucony (wygasła oferta) → odmowa „odrzucił opłatę”, bez poZakupie', async () => {
    vi.useFakeTimers();
    const trasy = trasyUdane();
    trasy[BUY] = [json(400, nagranie('2-buy-wygasla-oferta-400'))];
    const { c } = atrapa(trasy);
    const { e } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(e.message).toMatch(/^InPost odrzucił opłatę: .*offer_is_not_available/);
    expect(e.poZakupie).toBeUndefined();
  });

  it('zerwane połączenie przy buy → poZakupie (nie wiadomo, czy kupiono), jedno buy, bez odpytywania', async () => {
    vi.useFakeTimers();
    const trasy = trasyUdane();
    trasy[BUY] = [BLAD_SIECI];
    const { c, ile } = atrapa(trasy);
    const { e } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(e?.poZakupie).toBe(true);
    expect(e.shipmentId).toBe(SID);
    expect(ile(BUY)).toBe(1);
    expect(ile(G)).toBe(2);
  });

  it('błąd odpytywania po zakupie → wyjątek z poZakupie i shipmentId', async () => {
    vi.useFakeTimers();
    const trasy = trasyUdane();
    trasy[G] = [json(200, N1()), json(200, N5()), json(500, { error: 'internal_error', message: 'boom' })];
    const { c } = atrapa(trasy);
    const { e } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(e.poZakupie).toBe(true);
    expect(e.shipmentId).toBe(SID);
  });

  it('błąd odczytu na starcie → „nie udało się odczytać przesyłki”, nic dalej', async () => {
    vi.useFakeTimers();
    const { c, wywolania } = atrapa({ [G]: [json(500, { error: 'internal_error', message: 'boom' })] });
    const { e } = await przebieg(c.oplacPonownie(SID, ZAMOWIENIE_ALLEGRO));
    expect(e.message).toBe('InPost: nie udało się odczytać przesyłki: boom');
    expect(wywolania).toHaveLength(1);
  });
});

describe('anulujNieoplacona(shipmentId)', () => {
  const trasyAnulowania = () => ({
    [G]: [json(200, N1()), json(200, N5()), json(404, { error: 'resource_not_found', message: 'not found' })],
    [PUT]: [json(200, N4())],
    [DEL]: [json(204)],
  });

  it('offer_selected → PUT bez taryfy → offers_prepared → DELETE 204 → 404 = anulowana', async () => {
    vi.useFakeTimers();
    const { c, ile, ciala } = atrapa(trasyAnulowania());
    const { w, e } = await przebieg(c.anulujNieoplacona(SID));
    expect(e).toBeUndefined();
    expect(w).toEqual({ anulowana: true, status: 'brak' });
    expect(ile(PUT)).toBe(1);
    expect(ciala(PUT)[0]).not.toHaveProperty('service');
    expect(ile(DEL)).toBe(1);
    expect(ile(BUY)).toBe(0);
  });

  it('po DELETE GET pokazuje offers_prepared → odmowa „nie została zwolniona”', async () => {
    vi.useFakeTimers();
    const trasy = trasyAnulowania();
    trasy[G] = [json(200, N1()), json(200, N5()), json(200, N5())];
    const { c } = atrapa(trasy);
    const { e } = await przebieg(c.anulujNieoplacona(SID));
    expect(e.message).toBe('InPost po anulowaniu pokazuje status offers_prepared — przesyłka nie została zwolniona.');
  });

  it('po DELETE GET pokazuje confirmed (jeszcze bez numeru) → odmowa „nie została zwolniona”', async () => {
    vi.useFakeTimers();
    const trasy = trasyAnulowania();
    trasy[G] = [json(200, N1()), json(200, N5()), json(200, z(N7(), { tracking_number: null }))];
    const { c } = atrapa(trasy);
    const { w, e } = await przebieg(c.anulujNieoplacona(SID));
    expect(w).toBeUndefined();
    expect(e?.message).toBe('InPost po anulowaniu pokazuje status confirmed — przesyłka nie została zwolniona.');
  });

  it('po DELETE status canceled → sukces z tym statusem', async () => {
    vi.useFakeTimers();
    const trasy = trasyAnulowania();
    trasy[G] = [json(200, N1()), json(200, N5()), json(200, z(N5(), { status: 'canceled' }))];
    const { c } = atrapa(trasy);
    const { w } = await przebieg(c.anulujNieoplacona(SID));
    expect(w).toEqual({ anulowana: true, status: 'canceled' });
  });

  it('po DELETE GET rzuca błąd sieci → sukces „nieodczytany”', async () => {
    vi.useFakeTimers();
    const trasy = trasyAnulowania();
    trasy[G] = [json(200, N1()), json(200, N5()), BLAD_SIECI];
    const { c } = atrapa(trasy);
    const { w } = await przebieg(c.anulujNieoplacona(SID));
    expect(w).toEqual({ anulowana: true, status: 'nieodczytany' });
  });

  it('DELETE 400 (N3) → odmowa „odmówił anulowania”', async () => {
    vi.useFakeTimers();
    const trasy = trasyAnulowania();
    trasy[DEL] = [json(400, N3())];
    const { c } = atrapa(trasy);
    const { e } = await przebieg(c.anulujNieoplacona(SID));
    expect(e.message).toMatch(/^InPost odmówił anulowania: shipment_status_incorrect/);
    expect(e.shipmentId).toBe(SID);
  });

  it('pierwszy GET = N7 (opłacona) → odmowa bez PUT i DELETE', async () => {
    vi.useFakeTimers();
    const { c, ile } = atrapa({ [G]: [json(200, N7())] });
    const { e } = await przebieg(c.anulujNieoplacona(SID));
    expect(e.message).toBe(`InPost: przesyłka ${SID} ma status confirmed — anulowanie przez API niemożliwe.`);
    expect(ile(PUT) + ile(DEL)).toBe(0);
  });

  it('pierwszy GET 404 → sukces bez DELETE (powtórne kliknięcie)', async () => {
    vi.useFakeTimers();
    const { c, ile } = atrapa({ [G]: [json(404, { error: 'resource_not_found' })] });
    const { w } = await przebieg(c.anulujNieoplacona(SID));
    expect(w).toEqual({ anulowana: true, status: 'brak' });
    expect(ile(DEL) + ile(PUT)).toBe(0);
  });

  it('przeliczenie bez zmiany statusu w 30 s → odmowa, zero DELETE', async () => {
    vi.useFakeTimers();
    const trasy = trasyAnulowania();
    trasy[G] = [json(200, N1()), json(200, N1())];
    const { c, ile } = atrapa(trasy);
    const { e } = await przebieg(c.anulujNieoplacona(SID));
    expect(e.message).toBe('InPost nie przeliczył przesyłki w 30 s — nic nie anulowano.');
    expect(ile(DEL)).toBe(0);
  });

  it('created/offers_prepared → DELETE bez PUT', async () => {
    vi.useFakeTimers();
    const trasy = trasyAnulowania();
    trasy[G] = [json(200, N5()), json(404, {})];
    const { c, ile } = atrapa(trasy);
    const { w } = await przebieg(c.anulujNieoplacona(SID));
    expect(w.anulowana).toBe(true);
    expect(ile(PUT)).toBe(0);
    expect(ile(DEL)).toBe(1);
  });
});

describe('cialoPrzeliczenia(dane, usluga)', () => {
  it('bez taryfy — bez klucza service; puste pola odbiorcy i dodatki pominięte', () => {
    const c = cialoPrzeliczenia(z(N1(), { additional_services: [] }), null);
    expect(c).not.toHaveProperty('service');
    expect(c).not.toHaveProperty('cod');
    expect(c).not.toHaveProperty('additional_services');
    expect(c.receiver).not.toHaveProperty('company_name');
  });
  it('dodatki i pobranie przechodzą, gdy są', () => {
    const c = cialoPrzeliczenia(
      z(N1(), { additional_services: ['sms'], cod: { amount: 10, currency: 'PLN' } }),
      'inpost_locker_allegro',
    );
    expect(c.additional_services).toEqual(['sms']);
    expect(c.cod).toEqual({ amount: 10, currency: 'PLN' });
    expect(c.service).toBe('inpost_locker_allegro');
  });
});
