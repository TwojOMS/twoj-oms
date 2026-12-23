import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { MODULY } from '../../../src/moduly/lista.ts';
import { kolejnoscBudowy } from '../../../src/core/sprawdz-moduly.ts';
import { zapiszZamowienie } from '../../../src/oms/db/zamowienia.js';
import { createNadanie } from '../../../src/moduly/wysylka/services/nadanie.js';
import {
  rozpocznijPrzesylke,
  oznaczPlatnoscOdrzucona,
  oznaczTworzonaUKuriera,
  zapiszProbeOplaty,
  odblokujPrzesylke,
  createZapytania,
} from '../../../src/moduly/wysylka/db/przesylki.js';
import { createInpostClient, LIMIT_ODPYTYWANIA_MS } from '../../../src/oms/kurierzy/inpost.js';
import { stanPrzesylki, sprawyPrzesylki, mozliwaKolejnaPaczka } from '../../../src/domena/przesylka-stan.js';

// Odrzucona płatność przesyłki w usłudze nadania: zapis wiersza, „Opłać ponownie”, „Anuluj u kuriera”.
// ⚠️ ŻADNE żądanie nie idzie do prawdziwego InPostu: atrapa klienta albo prawdziwy klient ShipX
// z `fetchImpl` odtwarzającym zanonimizowane nagrania (tests/fixtures/inpost-shipx/).

const nagranie = (plik) =>
  JSON.parse(readFileSync(new URL(`../../fixtures/inpost-shipx/${plik}.json`, import.meta.url), 'utf8'));
const N1 = () => nagranie('1-get-po-odrzuconej-platnosci');
const N4 = () => nagranie('4-put-odpowiedz');
const N5 = () => nagranie('5-get-po-put-offers-prepared');
const N6 = () => nagranie('6-buy-200');
const N7 = () => nagranie('7-get-confirmed');

const SID = 3100000001;
const AT = '2026-12-17T12:06:34.419+01:00';
const AT_NOWE = '2026-12-17T12:35:00.000+01:00';
const NUMER = '620000000000000000000001';
const OFERTA_ALLEGRO = 3152404277;
const URL_API = 'https://shipx.test/v1';
const PDF = '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n';
const ZPL = '^XA^FO50,50^FDInPost^FS^XZ';
const NADAWCA = {
  nazwa: 'Pracownia Półcień',
  ulica: 'ul. Przykładowa 1',
  kod: '00-001',
  miasto: 'Lampowo',
  kraj: 'PL',
  phone: '600000000',
  email: 'sklep@example.com',
};

const zmapowane = (nad = {}) => ({
  zrodlo_id: 70001,
  numer: '70001',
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
  ...nad,
});
const paczka = { waga: 1, gabaryt: 'A' };

const bazy = [];
afterEach(() => {
  vi.useRealTimers();
  while (bazy.length) bazy.pop().close();
});
const baza = () => {
  const db = openOmsDb(':memory:', { moduly: kolejnoscBudowy(MODULY) });
  bazy.push(db);
  return db;
};
const wiersz = (db, id) => db.prepare('SELECT * FROM przesylki WHERE zamowienie_id = ? ORDER BY id DESC').get(id);
const wiersze = (db, id) => db.prepare('SELECT * FROM przesylki WHERE zamowienie_id = ?').all(id);
const logi = (db, akcja) =>
  db
    .prepare('SELECT wynik FROM log WHERE akcja = ? ORDER BY id')
    .all(akcja)
    .map((w) => w.wynik);

const wynikOdrzucony = (nad = {}) => ({
  shipmentId: SID,
  numerListu: null,
  wTrakcieTworzenia: false,
  platnoscOdrzucona: { kod: 'debt_collection', at: AT },
  etykietaPdf: null,
  etykietaZpl: null,
  zplBladOpis: null,
  surowa: '{"id":3100000001,"status":"offer_selected"}',
  ...nad,
});
const wynikGotowy = (nad = {}) => ({
  shipmentId: SID,
  numerListu: NUMER,
  wTrakcieTworzenia: false,
  platnoscOdrzucona: null,
  etykietaPdf: Buffer.from(PDF),
  etykietaZpl: Buffer.from(ZPL),
  zplBladOpis: null,
  surowa: '{"id":3100000001}',
  ...nad,
});
const wynikWTrakcie = () => ({
  shipmentId: SID,
  numerListu: null,
  wTrakcieTworzenia: true,
  platnoscOdrzucona: null,
  etykietaPdf: null,
  etykietaZpl: null,
  zplBladOpis: null,
  surowa: '{"id":3100000001,"tracking_number":null}',
});
const blad = (komunikat, meta = {}) => Object.assign(new Error(komunikat), { dlaOperatora: true, ...meta });

function zestaw(inpost, { sklep = 'pro', zamowienie = {} } = {}) {
  const db = baza();
  const dpd = { nadaj: vi.fn() };
  const woo = { dodajNotatke: vi.fn().mockResolvedValue({}) };
  const katalog = mkdtempSync(join(tmpdir(), 'oms-platnosc-'));
  const nadanie = createNadanie({ db, kurierzy: { dpd, inpost }, klienci: { pro: woo }, katalogEtykiet: katalog });
  const id = zapiszZamowienie(db, sklep, zmapowane(zamowienie), {});
  return { db, nadanie, id, dpd, woo };
}

/** Wiersz w stanie „płatność odrzucona” bez przechodzenia przez nadanie. */
function zOdrzucona(inpost, opcje) {
  const z = zestaw(inpost, opcje);
  const p = rozpocznijPrzesylke(z.db, z.id, 'inpost', 1);
  oznaczPlatnoscOdrzucona(z.db, p.id, {
    idPrzesylkiKuriera: SID,
    kod: 'debt_collection',
    at: AT,
    adresUzyty: JSON.stringify({ nazwa: 'Jan Przykładowy', punkt_odbioru: 'ABC01N' }),
  });
  return { ...z, przesylkaId: p.id };
}

describe('zapis wiersza z odrzuconą płatnością', () => {
  it('oznaczPlatnoscOdrzucona: w_trakcie, identyfikator jako napis, kod, chwila, opis i adres', () => {
    const { db, id, przesylkaId } = zOdrzucona({ nadaj: vi.fn() });
    const p = wiersz(db, id);
    expect(p.id).toBe(przesylkaId);
    expect(p.status).toBe('w_trakcie');
    expect(p.id_przesylki_kuriera).toBe('3100000001');
    expect(p.platnosc_odrzucona).toBe('debt_collection');
    expect(p.platnosc_odrzucona_at).toBe(AT);
    expect(JSON.parse(p.adres_uzyty).punkt_odbioru).toBe('ABC01N');
    expect(stanPrzesylki(p)).toBe('platnosc_odrzucona');
  });

  it('bez adresu nie kasuje zapisanego adresu (COALESCE)', () => {
    const { db, id, przesylkaId } = zOdrzucona({ nadaj: vi.fn() });
    oznaczPlatnoscOdrzucona(db, przesylkaId, { idPrzesylkiKuriera: SID, kod: 'x', at: null, opis: 'opis' });
    const p = wiersz(db, id);
    expect(JSON.parse(p.adres_uzyty).punkt_odbioru).toBe('ABC01N');
    expect(p.blad_opis).toBe('opis');
    expect(p.platnosc_odrzucona_at).toBeNull();
  });

  it('oznaczTworzonaUKuriera zeruje obie kolumny', () => {
    const { db, id, przesylkaId } = zOdrzucona({ nadaj: vi.fn() });
    oznaczTworzonaUKuriera(db, przesylkaId, { idPrzesylkiKuriera: SID });
    const p = wiersz(db, id);
    expect(p.platnosc_odrzucona).toBeNull();
    expect(p.platnosc_odrzucona_at).toBeNull();
    expect(stanPrzesylki(p)).toBe('tworzona_u_kuriera');
  });

  it('zapiszProbeOplaty zmienia wyłącznie opis', () => {
    const { db, id, przesylkaId } = zOdrzucona({ nadaj: vi.fn() });
    const przed = wiersz(db, id);
    zapiszProbeOplaty(db, przesylkaId, 'InPost odrzucił opłatę: x');
    expect(wiersz(db, id)).toEqual({ ...przed, blad_opis: 'InPost odrzucił opłatę: x' });
  });

  it('kolejne nadanie odmawia tekstem kolizji z identyfikatorem przesyłki', async () => {
    const inpost = { nadaj: vi.fn() };
    const { db, nadanie, id } = zOdrzucona(inpost);
    await expect(nadanie.nadaj(id, paczka)).rejects.toThrow(
      'Przesyłka do tego zamówienia istnieje u kuriera z odrzuconą płatnością (identyfikator 3100000001).',
    );
    await expect(nadanie.nadaj(id, paczka, { kolejnosc: 2 })).rejects.toThrow(
      'Przesyłka do tego zamówienia istnieje u kuriera z odrzuconą płatnością (identyfikator 3100000001).',
    );
    expect(inpost.nadaj).not.toHaveBeenCalled();
    expect(wiersze(db, id)).toHaveLength(1);
  });

  it('odblokowanie odmawia tym samym tekstem i niczego nie zmienia', () => {
    const { db, id, przesylkaId } = zOdrzucona({ nadaj: vi.fn() });
    const przed = wiersz(db, id);
    expect(() => odblokujPrzesylke(db, przesylkaId, { opis: 'x' })).toThrow(
      'Przesyłka do tego zamówienia istnieje u kuriera z odrzuconą płatnością (identyfikator 3100000001).',
    );
    expect(wiersz(db, id)).toEqual(przed);
  });

  it('zapytania modułu wystawiają oba nowe zapisy', () => {
    const q = createZapytania(baza());
    expect(typeof q.oznaczPlatnoscOdrzucona).toBe('function');
    expect(typeof q.zapiszProbeOplaty).toBe('function');
  });
});

describe('nadaj — kurier odrzucił płatność', () => {
  it('wiersz w_trakcie z kolumnami, wynik z kodem, log, sprawa do załatwienia', async () => {
    const inpost = { nadaj: vi.fn().mockResolvedValue(wynikOdrzucony()) };
    const { db, nadanie, id } = zestaw(inpost);
    expect(await nadanie.nadaj(id, paczka)).toEqual({
      numerListu: null,
      kodOdrzuconejPlatnosci: 'debt_collection',
      idPrzesylkiKuriera: SID,
      kurier: 'inpost',
    });
    const p = wiersz(db, id);
    expect(p.status).toBe('w_trakcie');
    expect(p.numer_listu).toBeNull();
    expect(p.id_przesylki_kuriera).toBe('3100000001');
    expect(p.platnosc_odrzucona).toBe('debt_collection');
    expect(p.platnosc_odrzucona_at).toBe(AT);
    expect(p.odpowiedz_surowa).toBe('{"id":3100000001,"status":"offer_selected"}');
    expect(JSON.parse(p.adres_uzyty).punkt_odbioru).toBe('ABC01N');
    expect(stanPrzesylki(p)).toBe('platnosc_odrzucona');
    expect(sprawyPrzesylki(p)).toEqual(['płatność u kuriera odrzucona']);
    expect(mozliwaKolejnaPaczka([p])).toBe(false);
    expect(logi(db, 'nadanie')).toEqual(['PŁATNOŚĆ ODRZUCONA (przesyłka 3100000001): debt_collection']);
  });

  it('prawdziwy klient ShipX z nagraniem odrzuconej płatności → wiersz nie jest „nadana”', async () => {
    vi.useFakeTimers();
    const n1 = N1();
    const odp = (status, cialo) => ({ status, ok: status < 300, text: async () => JSON.stringify(cialo) });
    const fetchImpl = vi.fn(async (adres, o = {}) =>
      (o.method ?? 'GET') === 'POST' ? odp(201, { ...n1, transactions: [] }) : odp(200, n1),
    );
    const klient = createInpostClient({
      url: URL_API,
      token: 'eyJTESTOWY',
      organizacja: 1,
      nadawca: NADAWCA,
      fetchImpl,
    });
    const { db, nadanie, id } = zestaw(klient);
    const obietnica = nadanie.nadaj(id, paczka);
    await vi.advanceTimersByTimeAsync(LIMIT_ODPYTYWANIA_MS + 5000);
    expect((await obietnica).kodOdrzuconejPlatnosci).toBe('debt_collection');
    const p = wiersz(db, id);
    expect(p.status).not.toBe('nadana');
    expect(stanPrzesylki(p)).toBe('platnosc_odrzucona');
    expect(fetchImpl.mock.calls.some(([a]) => String(a).includes('/label'))).toBe(false);
  });

  it('wynik bez numeru, bez odrzucenia i bez „w trakcie” → nie „nadana”, przesyłka czeka na sprawdzenie', async () => {
    const inpost = { nadaj: vi.fn().mockResolvedValue(wynikGotowy({ numerListu: null, etykietaPdf: null })) };
    const { db, nadanie, id } = zestaw(inpost);
    expect((await nadanie.nadaj(id, paczka)).numerListu).toBeNull();
    expect(stanPrzesylki(wiersz(db, id))).toBe('tworzona_u_kuriera');
  });
});

describe('sprawdzPonownie — odrzucona płatność wykryta przy sprawdzaniu', () => {
  it('wiersz przechodzi w „płatność odrzucona” z adresem z wiersza', async () => {
    const inpost = {
      nadaj: vi.fn().mockResolvedValue(wynikWTrakcie()),
      sprawdzPrzesylke: vi.fn().mockResolvedValue(wynikOdrzucony()),
    };
    const { db, nadanie, id } = zestaw(inpost);
    await nadanie.nadaj(id, paczka);
    const adres = wiersz(db, id).adres_uzyty;
    expect(await nadanie.sprawdzPonownie(wiersz(db, id).id)).toEqual({
      numerListu: null,
      kodOdrzuconejPlatnosci: 'debt_collection',
    });
    const p = wiersz(db, id);
    expect(stanPrzesylki(p)).toBe('platnosc_odrzucona');
    expect(p.adres_uzyty).toBe(adres);
    expect(p.platnosc_odrzucona_at).toBe(AT);
    expect(logi(db, 'nadanie.sprawdzenie')).toEqual(['PŁATNOŚĆ ODRZUCONA (przesyłka 3100000001): debt_collection']);
  });

  it('wynik z identyfikatorem, bez numeru i bez „w trakcie” → nie „nadana”, czeka na sprawdzenie', async () => {
    const inpost = {
      nadaj: vi.fn().mockResolvedValue(wynikWTrakcie()),
      sprawdzPrzesylke: vi.fn().mockResolvedValue(wynikGotowy({ numerListu: null, etykietaPdf: null })),
    };
    const { db, nadanie, id } = zestaw(inpost);
    await nadanie.nadaj(id, paczka);
    expect((await nadanie.sprawdzPonownie(wiersz(db, id).id)).numerListu).toBeNull();
    const p = wiersz(db, id);
    expect(p.status).toBe('w_trakcie');
    expect(p.numer_listu).toBeNull();
    expect(stanPrzesylki(p)).toBe('tworzona_u_kuriera');
  });

  it('pusty kod błędu z prawdziwego klienta ShipX → stan „płatność odrzucona” z kodem „nieznany”', async () => {
    const n1 = N1();
    n1.transactions[0].details = { status: 422, error: '', message: '' };
    const odp = (status, cialo) => ({ status, ok: status < 300, text: async () => JSON.stringify(cialo) });
    const klient = createInpostClient({
      url: URL_API,
      token: 'eyJTESTOWY',
      organizacja: 1,
      nadawca: NADAWCA,
      fetchImpl: vi.fn(async () => odp(200, n1)),
    });
    const inpost = { nadaj: vi.fn().mockResolvedValue(wynikWTrakcie()), sprawdzPrzesylke: klient.sprawdzPrzesylke };
    const { db, nadanie, id } = zestaw(inpost);
    await nadanie.nadaj(id, paczka);
    expect((await nadanie.sprawdzPonownie(wiersz(db, id).id)).kodOdrzuconejPlatnosci).toBe('nieznany');
    expect(stanPrzesylki(wiersz(db, id))).toBe('platnosc_odrzucona');
  });

  it('„Sprawdź ponownie” odmawia przy odrzuconej płatności (stan inny niż tworzona)', async () => {
    const inpost = { nadaj: vi.fn(), sprawdzPrzesylke: vi.fn() };
    const { nadanie, przesylkaId } = zOdrzucona(inpost);
    await expect(nadanie.sprawdzPonownie(przesylkaId)).rejects.toThrow(/nie czeka na numer/);
    expect(inpost.sprawdzPrzesylke).not.toHaveBeenCalled();
  });
});

describe('oplacPonownie(przesylkaId)', () => {
  it('numer listu → nadana z etykietami, klient dostaje identyfikator i zamówienie, log przed i po', async () => {
    const inpost = { nadaj: vi.fn(), oplacPonownie: vi.fn().mockResolvedValue(wynikGotowy()) };
    const { db, nadanie, id, przesylkaId } = zOdrzucona(inpost);
    expect(await nadanie.oplacPonownie(przesylkaId)).toEqual({ numerListu: NUMER });
    expect(inpost.oplacPonownie).toHaveBeenCalledTimes(1);
    expect(inpost.oplacPonownie).toHaveBeenCalledWith('3100000001', expect.objectContaining({ id, sklep: 'pro' }));
    const p = wiersz(db, id);
    expect(p.status).toBe('nadana');
    expect(p.numer_listu).toBe(NUMER);
    expect(existsSync(p.etykieta_sciezka)).toBe(true);
    expect(existsSync(p.etykieta_zpl_sciezka)).toBe(true);
    expect(JSON.parse(p.adres_uzyty).punkt_odbioru).toBe('ABC01N');
    expect(logi(db, 'nadanie.oplata')).toEqual(['ponowna opłata przesyłki 3100000001', `OK (list ${NUMER})`]);
    expect(inpost.nadaj).not.toHaveBeenCalled();
  });

  it('opłacona, numeru jeszcze nie ma → „tworzona u kuriera”, kolumny wyzerowane', async () => {
    const inpost = { nadaj: vi.fn(), oplacPonownie: vi.fn().mockResolvedValue(wynikWTrakcie()) };
    const { db, nadanie, id, przesylkaId } = zOdrzucona(inpost);
    expect(await nadanie.oplacPonownie(przesylkaId)).toEqual({ numerListu: null, wTrakcieTworzenia: true });
    const p = wiersz(db, id);
    expect(stanPrzesylki(p)).toBe('tworzona_u_kuriera');
    expect(p.platnosc_odrzucona).toBeNull();
    expect(logi(db, 'nadanie.oplata')[1]).toBe('OPŁACONA, czeka na numer');
  });

  it('znów odrzucona → stan bez zmian, nowa chwila odrzucenia', async () => {
    const inpost = {
      nadaj: vi.fn(),
      oplacPonownie: vi
        .fn()
        .mockResolvedValue(wynikOdrzucony({ platnoscOdrzucona: { kod: 'debt_collection', at: AT_NOWE } })),
    };
    const { db, nadanie, id, przesylkaId } = zOdrzucona(inpost);
    expect(await nadanie.oplacPonownie(przesylkaId)).toEqual({
      numerListu: null,
      kodOdrzuconejPlatnosci: 'debt_collection',
    });
    const p = wiersz(db, id);
    expect(stanPrzesylki(p)).toBe('platnosc_odrzucona');
    expect(p.platnosc_odrzucona_at).toBe(AT_NOWE);
    expect(JSON.parse(p.adres_uzyty).punkt_odbioru).toBe('ABC01N');
    expect(logi(db, 'nadanie.oplata')[1]).toBe('PŁATNOŚĆ ODRZUCONA: debt_collection');
  });

  it('wyjątek bez znaczników → stan bez zmian, opis próby zapisany, wyjątek dalej', async () => {
    const e = blad('InPost nie oferuje taryfy inpost_locker_allegro dla tej przesyłki: brak oferty', {
      shipmentId: SID,
    });
    const inpost = { nadaj: vi.fn(), oplacPonownie: vi.fn().mockRejectedValue(e) };
    const { db, nadanie, id, przesylkaId } = zOdrzucona(inpost);
    await expect(nadanie.oplacPonownie(przesylkaId)).rejects.toBe(e);
    const p = wiersz(db, id);
    expect(stanPrzesylki(p)).toBe('platnosc_odrzucona');
    expect(p.platnosc_odrzucona).toBe('debt_collection');
    expect(p.blad_opis).toBe(e.message);
    expect(logi(db, 'nadanie.oplata')[1]).toBe(`BŁĄD: ${e.message}`);
  });

  it('wyjątek po zakupie → „tworzona u kuriera” z opisem (opłata mogła pójść)', async () => {
    const e = blad('InPost: błąd odpytywania', { shipmentId: SID, poZakupie: true });
    const inpost = { nadaj: vi.fn(), oplacPonownie: vi.fn().mockRejectedValue(e) };
    const { db, nadanie, id, przesylkaId } = zOdrzucona(inpost);
    await expect(nadanie.oplacPonownie(przesylkaId)).rejects.toBe(e);
    const p = wiersz(db, id);
    expect(stanPrzesylki(p)).toBe('tworzona_u_kuriera');
    expect(p.platnosc_odrzucona).toBeNull();
    expect(p.platnosc_odrzucona_at).toBeNull();
    expect(p.blad_opis).toBe(e.message);
    expect(p.id_przesylki_kuriera).toBe('3100000001');
  });

  it('wyjątek z numerem listu → do wyjaśnienia z numerem', async () => {
    const e = blad('InPost: etykieta niedostępna', { shipmentId: SID, numerListu: NUMER, poZakupie: true });
    const inpost = { nadaj: vi.fn(), oplacPonownie: vi.fn().mockRejectedValue(e) };
    const { db, nadanie, id, przesylkaId } = zOdrzucona(inpost);
    await expect(nadanie.oplacPonownie(przesylkaId)).rejects.toBe(e);
    const p = wiersz(db, id);
    expect(stanPrzesylki(p)).toBe('do_wyjasnienia');
    expect(p.numer_listu).toBe(NUMER);
  });

  it('równoległe drugie wywołanie → „Operacja na tej przesyłce już trwa.”, klient raz', async () => {
    // Tylko pierwsze wywołanie klienta czeka; każde następne kończy się od razu — bez blokady
    // drugie kliknięcie przeszłoby więc natychmiast, zamiast zawisnąć.
    let zwolnij;
    const inpost = {
      nadaj: vi.fn(),
      oplacPonownie: vi
        .fn()
        .mockImplementationOnce(() => new Promise((r) => (zwolnij = () => r(wynikGotowy()))))
        .mockResolvedValue(wynikGotowy()),
      anulujNieoplacona: vi.fn().mockResolvedValue({ anulowana: true, status: 'brak' }),
    };
    const { nadanie, przesylkaId } = zOdrzucona(inpost);
    const pierwsze = nadanie.oplacPonownie(przesylkaId);
    await expect(nadanie.oplacPonownie(przesylkaId)).rejects.toThrow('Operacja na tej przesyłce już trwa.');
    await expect(nadanie.anulujUKuriera(przesylkaId)).rejects.toThrow('Operacja na tej przesyłce już trwa.');
    zwolnij();
    expect((await pierwsze).numerListu).toBe(NUMER);
    expect(inpost.oplacPonownie).toHaveBeenCalledTimes(1);
    expect(inpost.anulujNieoplacona).not.toHaveBeenCalled();
  });

  it('blokada zwalnia się także po wyjątku', async () => {
    const inpost = {
      nadaj: vi.fn(),
      oplacPonownie: vi.fn().mockRejectedValueOnce(blad('raz')).mockResolvedValueOnce(wynikGotowy()),
    };
    const { nadanie, przesylkaId } = zOdrzucona(inpost);
    await expect(nadanie.oplacPonownie(przesylkaId)).rejects.toThrow('raz');
    expect((await nadanie.oplacPonownie(przesylkaId)).numerListu).toBe(NUMER);
  });

  it('inny stan → odmowa, klient niewołany', async () => {
    const inpost = { nadaj: vi.fn().mockResolvedValue(wynikWTrakcie()), oplacPonownie: vi.fn() };
    const { db, nadanie, id } = zestaw(inpost);
    await nadanie.nadaj(id, paczka);
    await expect(nadanie.oplacPonownie(wiersz(db, id).id)).rejects.toThrow('Ta przesyłka nie ma odrzuconej płatności.');
    expect(inpost.oplacPonownie).not.toHaveBeenCalled();
  });

  it('zamówienie anulowane → odmowa, klient niewołany', async () => {
    const inpost = { nadaj: vi.fn(), oplacPonownie: vi.fn() };
    const { db, nadanie, id, przesylkaId } = zOdrzucona(inpost);
    db.prepare('UPDATE zamowienia SET anulowane = 1 WHERE id = ?').run(id);
    await expect(nadanie.oplacPonownie(przesylkaId)).rejects.toThrow('Zamówienie jest anulowane — nie wolno go nadać.');
    expect(inpost.oplacPonownie).not.toHaveBeenCalled();
  });

  it('kurier bez metody → odmowa z nazwą kuriera, nie TypeError', async () => {
    const { nadanie, przesylkaId } = zOdrzucona({ nadaj: vi.fn() });
    await expect(nadanie.oplacPonownie(przesylkaId)).rejects.toMatchObject({
      message: 'Kurier InPost nie obsługuje ponownej opłaty.',
      dlaOperatora: true,
    });
  });

  it('nieznana przesyłka → odmowa', async () => {
    const { nadanie } = zestaw({ nadaj: vi.fn(), oplacPonownie: vi.fn() });
    await expect(nadanie.oplacPonownie(999)).rejects.toThrow('Nie ma takiej przesyłki.');
  });
});

describe('oplacPonownie — prawdziwy klient ShipX z nagrań (taryfa przesyłki)', () => {
  const G = `GET /shipments/${SID}`;
  function atrapaShipx(trasy) {
    const kolejki = Object.fromEntries(Object.entries(trasy).map(([k, v]) => [k, [...v]]));
    const wywolania = [];
    const fetchImpl = vi.fn(async (adres, o = {}) => {
      const klucz = `${o.method ?? 'GET'} ${String(adres).slice(URL_API.length)}`;
      wywolania.push({ klucz, body: o.body === undefined ? undefined : JSON.parse(o.body) });
      const k = kolejki[klucz];
      if (!k?.length) throw new Error(`atrapa: nieprzewidziane żądanie ${klucz}`);
      return k.length > 1 ? k.shift() : k[0];
    });
    const klient = createInpostClient({
      url: URL_API,
      token: 'eyJTESTOWY',
      organizacja: 1,
      nadawca: NADAWCA,
      fetchImpl,
    });
    return { klient, wywolania };
  }
  const json = (status, cialo) => ({ status, ok: status < 300, text: async () => JSON.stringify(cialo) });
  const bin = (tresc) => ({
    status: 200,
    ok: true,
    arrayBuffer: async () => {
      const b = Buffer.from(tresc, 'latin1');
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    },
  });

  it('kupuje ofertę taryfy przesyłki (allegro), nie pierwszą dostępną; wiersz nadany', async () => {
    vi.useFakeTimers();
    const { klient, wywolania } = atrapaShipx({
      [G]: [json(200, N1()), json(200, N5()), json(200, N7())],
      [`PUT /shipments/${SID}`]: [json(200, N4())],
      [`POST /shipments/${SID}/buy`]: [json(200, N6())],
      [`GET /shipments/${SID}/label?format=pdf`]: [bin(PDF)],
      [`GET /shipments/${SID}/label?format=zpl`]: [bin(ZPL)],
    });
    const { db, nadanie, id, przesylkaId } = zOdrzucona(klient, { sklep: 'allegro_polcien' });
    const obietnica = nadanie.oplacPonownie(przesylkaId);
    await vi.advanceTimersByTimeAsync(LIMIT_ODPYTYWANIA_MS + 5000);
    expect(await obietnica).toEqual({ numerListu: NUMER });
    const kupna = wywolania.filter((w) => w.klucz.endsWith('/buy'));
    expect(kupna.map((w) => w.body)).toEqual([{ offer_id: OFERTA_ALLEGRO }]);
    expect(wiersz(db, id).status).toBe('nadana');
  });

  it('taryfa przesyłki niedostępna → zero zakupu, stan bez zmian, opis próby zapisany', async () => {
    vi.useFakeTimers();
    const n5 = N5();
    for (const o of n5.offers) {
      if (o.service?.id === 'inpost_locker_allegro') {
        o.status = 'unavailable';
        o.unavailability_reasons = [{ code: 'allegro_unavailable', message: 'allegro_unavailable' }];
      }
    }
    const { klient, wywolania } = atrapaShipx({
      [G]: [json(200, N1()), json(200, n5)],
      [`PUT /shipments/${SID}`]: [json(200, N4())],
    });
    const { db, nadanie, id, przesylkaId } = zOdrzucona(klient, { sklep: 'allegro_polcien' });
    const obietnica = nadanie.oplacPonownie(przesylkaId).catch((e) => e);
    await vi.advanceTimersByTimeAsync(LIMIT_ODPYTYWANIA_MS + 5000);
    const e = await obietnica;
    expect(e.message).toMatch(/nie oferuje taryfy inpost_locker_allegro/);
    expect(wywolania.some((w) => w.klucz.endsWith('/buy'))).toBe(false);
    const p = wiersz(db, id);
    expect(stanPrzesylki(p)).toBe('platnosc_odrzucona');
    expect(p.blad_opis).toBe(e.message);
  });
});

describe('anulujUKuriera(przesylkaId)', () => {
  it('sukces → wiersz „blad” z opisem, log, wolno nadać od nowa', async () => {
    const inpost = {
      nadaj: vi.fn().mockResolvedValue(wynikGotowy({ shipmentId: 3100000002 })),
      anulujNieoplacona: vi.fn().mockResolvedValue({ anulowana: true, status: 'brak' }),
    };
    const { db, nadanie, id, przesylkaId } = zOdrzucona(inpost);
    expect(await nadanie.anulujUKuriera(przesylkaId)).toEqual({ anulowana: true, status: 'brak' });
    expect(inpost.anulujNieoplacona).toHaveBeenCalledWith('3100000001');
    const p = db.prepare('SELECT * FROM przesylki WHERE id = ?').get(przesylkaId);
    expect(p.status).toBe('blad');
    expect(p.blad_opis).toBe('anulowana u kuriera (przesyłka 3100000001, status brak)');
    expect(logi(db, 'nadanie.anulowanie')).toEqual(['anulowana u kuriera (przesyłka 3100000001, status brak)']);
    expect(mozliwaKolejnaPaczka(wiersze(db, id))).toBe(true);
    expect((await nadanie.nadaj(id, paczka)).numerListu).toBe(NUMER);
  });

  it('porażka → stan bez zmian, opis próby, log, wyjątek dalej', async () => {
    const e = blad('InPost odmówił anulowania: shipment_status_incorrect');
    const inpost = { nadaj: vi.fn(), anulujNieoplacona: vi.fn().mockRejectedValue(e) };
    const { db, nadanie, id, przesylkaId } = zOdrzucona(inpost);
    await expect(nadanie.anulujUKuriera(przesylkaId)).rejects.toBe(e);
    const p = wiersz(db, id);
    expect(stanPrzesylki(p)).toBe('platnosc_odrzucona');
    expect(p.blad_opis).toBe(e.message);
    expect(logi(db, 'nadanie.anulowanie')).toEqual([`BŁĄD: ${e.message}`]);
  });

  it('zamówienie anulowane — anulowanie u kuriera wolno', async () => {
    const inpost = {
      nadaj: vi.fn(),
      anulujNieoplacona: vi.fn().mockResolvedValue({ anulowana: true, status: 'canceled' }),
    };
    const { db, nadanie, id, przesylkaId } = zOdrzucona(inpost);
    db.prepare('UPDATE zamowienia SET anulowane = 1 WHERE id = ?').run(id);
    await nadanie.anulujUKuriera(przesylkaId);
    expect(wiersz(db, id).status).toBe('blad');
  });

  it('inny stan → odmowa, klient niewołany', async () => {
    const inpost = { nadaj: vi.fn().mockResolvedValue(wynikWTrakcie()), anulujNieoplacona: vi.fn() };
    const { db, nadanie, id } = zestaw(inpost);
    await nadanie.nadaj(id, paczka);
    await expect(nadanie.anulujUKuriera(wiersz(db, id).id)).rejects.toThrow(
      'Ta przesyłka nie ma odrzuconej płatności.',
    );
    expect(inpost.anulujNieoplacona).not.toHaveBeenCalled();
  });

  it('kurier bez metody → odmowa, nie TypeError', async () => {
    const { nadanie, przesylkaId } = zOdrzucona({ nadaj: vi.fn() });
    await expect(nadanie.anulujUKuriera(przesylkaId)).rejects.toMatchObject({
      message: 'Kurier InPost nie obsługuje anulowania nieopłaconej przesyłki.',
      dlaOperatora: true,
    });
  });
});
