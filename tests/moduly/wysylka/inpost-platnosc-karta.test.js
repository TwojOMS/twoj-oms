import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { MODULY } from '../../../src/moduly/lista.ts';
import { kolejnoscBudowy } from '../../../src/core/sprawdz-moduly.ts';
import { zapiszZamowienie } from '../../../src/oms/db/zamowienia.js';
import { createNadanie } from '../../../src/moduly/wysylka/services/nadanie.js';
import { stanPrzesylki } from '../../../src/domena/przesylka-stan.js';
import { ekranDlaAdresu } from '../../../src/domena/ekrany.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';

// Karta zamówienia z odrzuconą płatnością przesyłki i trasy „Opłać ponownie” / „Anuluj u kuriera”.
// ⚠️ ŻADNE żądanie nie idzie do prawdziwego InPostu — klient kuriera jest atrapą.

const SID = 3100000001;
const AT = '2026-12-17T12:06:34.419+01:00';
const NUMER = '620000000000000000000001';
const PDF = '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n';
const ZPL = '^XA^FO50,50^FDInPost^FS^XZ';

const config = { auth: { user: 'adam', pass: 'x' } };
const naglowek = { authorization: `Basic ${Buffer.from('adam:x').toString('base64')}`, origin: 'http://localhost' };
const poller = { stan: () => ({ ostatni_przebieg_at: null, ostatni_blad: null }) };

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

const wynikOdrzucony = () => ({
  shipmentId: SID,
  numerListu: null,
  wTrakcieTworzenia: false,
  platnoscOdrzucona: { kod: 'debt_collection', at: AT },
  etykietaPdf: null,
  etykietaZpl: null,
  zplBladOpis: null,
  surowa: '{"id":3100000001,"status":"offer_selected"}',
});
const wynikGotowy = () => ({
  shipmentId: SID,
  numerListu: NUMER,
  wTrakcieTworzenia: false,
  platnoscOdrzucona: null,
  etykietaPdf: Buffer.from(PDF),
  etykietaZpl: Buffer.from(ZPL),
  zplBladOpis: null,
  surowa: '{"id":3100000001}',
});
const blad = (komunikat, meta = {}) => Object.assign(new Error(komunikat), { dlaOperatora: true, ...meta });

const bazy = [];
afterEach(() => {
  while (bazy.length) bazy.pop().close();
});

const wiersz = (db, id) => db.prepare('SELECT * FROM przesylki WHERE zamowienie_id = ? ORDER BY id DESC').get(id);
const logi = (db, akcja) =>
  db
    .prepare('SELECT wynik FROM log WHERE akcja = ? ORDER BY id')
    .all(akcja)
    .map((w) => w.wynik);
const kolejka = (db) => db.prepare('SELECT COUNT(*) c FROM kolejka_druku').get().c;
/** Napis przycisku → adres jego formularza, dla formularzy, których adres zaczyna się od `prefiks`. */
const przyciskiFormularzy = (html, prefiks) =>
  Object.fromEntries(
    [...html.matchAll(/<form\b[^>]*\baction="([^"]*)"[^>]*>([\s\S]*?)<\/form>/g)]
      .filter(([, action]) => action.startsWith(prefiks))
      .map(([, action, wnetrze]) => [(/<button\b[^>]*>([\s\S]*?)<\/button>/.exec(wnetrze)?.[1] ?? '').trim(), action]),
  );

/** Zamówienie po nadaniu, przy którym kurier odrzucił płatność; `inpost` — atrapa klienta. */
async function zOdrzucona(inpost = {}, { zamowienie = {}, nadanieGotowe = true } = {}) {
  const db = openOmsDb(':memory:', { moduly: kolejnoscBudowy(MODULY) });
  bazy.push(db);
  const klient = { nadaj: vi.fn().mockResolvedValue(wynikOdrzucony()), ...inpost };
  const katalog = mkdtempSync(join(tmpdir(), 'oms-platnosc-karta-'));
  const nadanie = createNadanie({ db, kurierzy: { inpost: klient }, klienci: {}, katalogEtykiet: katalog });
  const id = zapiszZamowienie(db, 'pro', zmapowane(zamowienie), {});
  await nadanie.nadaj(id, { waga: 1, gabaryt: 'A' });
  const usluga = nadanieGotowe ? nadanie : { ...nadanie, gotowe: () => false };
  const app = buildOmsServer({ db, config, poller, nadanie: usluga });
  const przesylkaId = wiersz(db, id).id;
  const post = (akcja, headers = naglowek) =>
    app.inject({ method: 'POST', url: `/zamowienia/${id}/przesylki/${przesylkaId}/${akcja}`, headers });
  const karta = async () => (await app.inject({ method: 'GET', url: `/zamowienia/${id}`, headers: naglowek })).body;
  return { db, app, id, przesylkaId, klient, post, karta };
}

describe('karta zamówienia z odrzuconą płatnością przesyłki', () => {
  it('pasek z kodem i przesyłką, oba przyciski, bez „Sprawdź ponownie”, sprawa do załatwienia', async () => {
    const { db, id, przesylkaId, klient, karta } = await zOdrzucona();
    expect(await klient.nadaj.mock.results[0].value).toEqual({
      numerListu: null,
      shipmentId: SID,
      wTrakcieTworzenia: false,
      platnoscOdrzucona: { kod: 'debt_collection', at: AT },
      etykietaPdf: null,
      etykietaZpl: null,
      zplBladOpis: null,
      surowa: '{"id":3100000001,"status":"offer_selected"}',
    });
    const p = wiersz(db, id);
    expect(p.status).toBe('w_trakcie');
    expect(p.id_przesylki_kuriera).toBe('3100000001');
    expect(p.platnosc_odrzucona).toBe('debt_collection');

    const html = await karta();
    expect(html).toContain('PŁATNOŚĆ ODRZUCONA PRZEZ INPOST — brak środków na koncie · przesyłka 3100000001 · ');
    // Każdy przycisk wysyła do swojej trasy — napis i adres z tego samego formularza.
    expect(przyciskiFormularzy(html, `/zamowienia/${id}/przesylki/${przesylkaId}/`)).toEqual({
      'Opłać ponownie': `/zamowienia/${id}/przesylki/${przesylkaId}/oplac`,
      'Anuluj u kuriera': `/zamowienia/${id}/przesylki/${przesylkaId}/anuluj-u-kuriera`,
    });
    expect(html).not.toContain(`/przesylki/${przesylkaId}/sprawdz`);
    expect(html).not.toContain('Sprawdź ponownie');
    expect(html).toContain('płatność u kuriera odrzucona');
    // Bez próby — bez linii „Ostatnia próba”.
    expect(html).not.toContain('Ostatnia próba:');
  });

  it('przesyłka tworzona u kuriera (bez odrzuconej płatności) — karta bez bloku płatności', async () => {
    const wTrakcie = { ...wynikOdrzucony(), wTrakcieTworzenia: true, platnoscOdrzucona: null };
    const { przesylkaId, karta } = await zOdrzucona({ nadaj: vi.fn().mockResolvedValue(wTrakcie) });
    const html = await karta();
    expect(html).toContain(`/przesylki/${przesylkaId}/sprawdz`);
    expect(html).not.toContain(`/przesylki/${przesylkaId}/oplac`);
    expect(html).not.toContain(`/przesylki/${przesylkaId}/anuluj-u-kuriera`);
    expect(html).not.toContain('PŁATNOŚĆ ODRZUCONA');
  });

  it('nieudana próba opłaty pokazuje się w pasku jako „Ostatnia próba”', async () => {
    const { post, karta } = await zOdrzucona({ oplacPonownie: vi.fn().mockRejectedValue(blad('brak połączenia')) });
    expect((await post('oplac')).statusCode).toBe(400);
    expect(await karta()).toContain('<br>Ostatnia próba: brak połączenia');
  });

  it('ekran nadania odmawia stałym tekstem, POST nadania — tekstem kolizji z identyfikatorem', async () => {
    const { app, id, klient } = await zOdrzucona();
    const ekran = await app.inject({ method: 'GET', url: `/zamowienia/${id}/nadaj`, headers: naglowek });
    expect(ekran.statusCode).toBe(400);
    expect(ekran.body).toContain('Nadanie innej paczki tego zamówienia jeszcze się nie rozstrzygnęło');
    const r = await app.inject({
      method: 'POST',
      url: `/zamowienia/${id}/nadaj`,
      headers: naglowek,
      payload: {
        waga: '1',
        gabaryt: 'A',
        kolejnosc: '2',
        nazwa: 'Jan Przykładowy',
        ulica: 'Polna 1',
        kod: '00-001',
        miasto: 'Lampowo',
        kraj: 'PL',
        punkt_odbioru: 'ABC01N',
      },
    });
    expect(r.statusCode).toBeGreaterThanOrEqual(400);
    expect(r.body).toContain(
      'Przesyłka do tego zamówienia istnieje u kuriera z odrzuconą płatnością (identyfikator 3100000001).',
    );
    expect(klient.nadaj).toHaveBeenCalledTimes(1);
  });
});

describe('POST /zamowienia/:id/przesylki/:przesylkaId/oplac', () => {
  it('numer listu z ZPL → 302 na kartę, wiersz nadany, etykieta w kolejce druku', async () => {
    const { db, id, klient, post } = await zOdrzucona({ oplacPonownie: vi.fn().mockResolvedValue(wynikGotowy()) });
    const r = await post('oplac');
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toMatch(new RegExp(`^/zamowienia/${id}(\\?|$)`));
    expect(klient.oplacPonownie).toHaveBeenCalledTimes(1);
    expect(klient.oplacPonownie.mock.calls[0][0]).toBe('3100000001');
    const p = wiersz(db, id);
    expect(p.status).toBe('nadana');
    expect(p.numer_listu).toBe(NUMER);
    expect(kolejka(db)).toBe(1);
    expect(logi(db, 'kolejka-druku.dodanie')).toEqual(['OK (Opłać ponownie)']);
  });

  it('klient rzuca → 400 z komunikatem, stan bez zmian, opis próby zapisany', async () => {
    const { db, id, post } = await zOdrzucona({ oplacPonownie: vi.fn().mockRejectedValue(blad('konto zablokowane')) });
    const r = await post('oplac');
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain('Nie udało się opłacić przesyłki: konto zablokowane');
    const p = wiersz(db, id);
    expect(stanPrzesylki(p)).toBe('platnosc_odrzucona');
    expect(p.blad_opis).toBe('konto zablokowane');
    expect(kolejka(db)).toBe(0);
  });

  it('klient rzuca po zakupie → 400, wiersz „tworzona u kuriera” z wyzerowanymi kolumnami', async () => {
    const { db, id, post } = await zOdrzucona({
      oplacPonownie: vi.fn().mockRejectedValue(blad('zerwane połączenie', { poZakupie: true })),
    });
    expect((await post('oplac')).statusCode).toBe(400);
    const p = wiersz(db, id);
    expect(stanPrzesylki(p)).toBe('tworzona_u_kuriera');
    expect(p.platnosc_odrzucona).toBeNull();
    expect(p.platnosc_odrzucona_at).toBeNull();
  });

  it('drugie kliknięcie w trakcie pierwszego → 400 „Operacja na tej przesyłce już trwa.”, klient raz', async () => {
    // Tylko pierwsze wywołanie klienta czeka; bez blokady drugie przeszłoby od razu (302).
    let zwolnij;
    let wezwany;
    const wolanie = new Promise((r) => (wezwany = r));
    const oplacPonownie = vi
      .fn()
      .mockImplementationOnce(() => {
        wezwany();
        return new Promise((r) => (zwolnij = () => r(wynikGotowy())));
      })
      .mockResolvedValue(wynikGotowy());
    const { post } = await zOdrzucona({ oplacPonownie, anulujNieoplacona: vi.fn() });
    const pierwsze = post('oplac');
    await Promise.race([wolanie, pierwsze]);
    const drugie = await post('oplac');
    expect(drugie.statusCode).toBe(400);
    expect(drugie.body).toContain('Operacja na tej przesyłce już trwa.');
    const anulowanie = await post('anuluj-u-kuriera');
    expect(anulowanie.statusCode).toBe(400);
    expect(anulowanie.body).toContain('Operacja na tej przesyłce już trwa.');
    zwolnij();
    expect((await pierwsze).statusCode).toBe(302);
    expect(oplacPonownie).toHaveBeenCalledTimes(1);
  });

  it('przesyłka w innym stanie → 400, klient niewołany', async () => {
    const oplacPonownie = vi.fn();
    const { db, id, post } = await zOdrzucona({ oplacPonownie });
    db.prepare('UPDATE przesylki SET platnosc_odrzucona = NULL WHERE zamowienie_id = ?').run(id);
    const r = await post('oplac');
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain('Ta przesyłka nie ma odrzuconej płatności.');
    expect(oplacPonownie).not.toHaveBeenCalled();
  });

  it('zamówienie anulowane → 400, klient niewołany', async () => {
    const oplacPonownie = vi.fn();
    const { db, id, post } = await zOdrzucona({ oplacPonownie });
    db.prepare('UPDATE zamowienia SET anulowane = 1 WHERE id = ?').run(id);
    const r = await post('oplac');
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain('Zamówienie jest anulowane');
    expect(oplacPonownie).not.toHaveBeenCalled();
  });

  it('bez skonfigurowanego nadania → 503, klient niewołany', async () => {
    const oplacPonownie = vi.fn();
    const anulujNieoplacona = vi.fn();
    const { post } = await zOdrzucona({ oplacPonownie, anulujNieoplacona }, { nadanieGotowe: false });
    expect((await post('oplac')).statusCode).toBe(503);
    expect((await post('anuluj-u-kuriera')).statusCode).toBe(503);
    expect(oplacPonownie).not.toHaveBeenCalled();
    expect(anulujNieoplacona).not.toHaveBeenCalled();
  });

  it('cudza przesyłka → 404; żądanie bez nagłówka Origin → odmowa CSRF; klient niewołany', async () => {
    const oplacPonownie = vi.fn();
    const anulujNieoplacona = vi.fn();
    const { app, id, post } = await zOdrzucona({ oplacPonownie, anulujNieoplacona });
    for (const akcja of ['oplac', 'anuluj-u-kuriera']) {
      const obca = await app.inject({
        method: 'POST',
        url: `/zamowienia/${id}/przesylki/999/${akcja}`,
        headers: naglowek,
      });
      expect(obca.statusCode).toBe(404);
      const { origin: _pominiety, ...bezOrigin } = naglowek;
      expect((await post(akcja, bezOrigin)).statusCode).toBe(403);
    }
    expect(oplacPonownie).not.toHaveBeenCalled();
    expect(anulujNieoplacona).not.toHaveBeenCalled();
  });

  it('obie trasy należą do tego samego ekranu (uprawnienia) co „Sprawdź ponownie”', () => {
    const sasiednia = ekranDlaAdresu('/zamowienia/1/przesylki/2/sprawdz');
    expect(ekranDlaAdresu('/zamowienia/1/przesylki/2/oplac')).toBe(sasiednia);
    expect(ekranDlaAdresu('/zamowienia/1/przesylki/2/anuluj-u-kuriera')).toBe(sasiednia);
  });
});

describe('POST /zamowienia/:id/przesylki/:przesylkaId/anuluj-u-kuriera', () => {
  it('sukces → 302, wiersz „blad” z opisem, karta znów z „Nadaj”', async () => {
    const anulujNieoplacona = vi.fn().mockResolvedValue({ anulowana: true, status: 'canceled' });
    const { db, id, post, karta } = await zOdrzucona({ anulujNieoplacona });
    expect(await karta()).not.toContain(`href="/zamowienia/${id}/nadaj`);
    const r = await post('anuluj-u-kuriera');
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toMatch(new RegExp(`^/zamowienia/${id}(\\?|$)`));
    expect(anulujNieoplacona).toHaveBeenCalledWith('3100000001');
    const p = wiersz(db, id);
    expect(p.status).toBe('blad');
    expect(p.blad_opis).toBe('anulowana u kuriera (przesyłka 3100000001, status canceled)');
    const html = await karta();
    expect(html).toContain(`href="/zamowienia/${id}/nadaj`);
    expect(html).not.toContain('/anuluj-u-kuriera"');
  });

  it('porażka → 400 z komunikatem, stan bez zmian', async () => {
    const anulujNieoplacona = vi.fn().mockRejectedValue(blad('kurier odmówił anulowania'));
    const { db, id, post } = await zOdrzucona({ anulujNieoplacona });
    const r = await post('anuluj-u-kuriera');
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain('Nie udało się anulować przesyłki: kurier odmówił anulowania');
    const p = wiersz(db, id);
    expect(stanPrzesylki(p)).toBe('platnosc_odrzucona');
    expect(p.blad_opis).toBe('kurier odmówił anulowania');
  });
});
