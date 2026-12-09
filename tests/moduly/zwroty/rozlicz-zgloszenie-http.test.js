import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zbudujOms } from '../../../src/oms/bootstrap.ts';
import { zapiszZamowienie, pobierzZamowienie } from '../../../src/oms/db/zamowienia.js';
import { dzienWarszawa } from '../../../src/domena/format-daty.js';

// „Rozlicz” zgłoszenie zwrotu z kanału: formularz zwrotu wypełniony ze zgłoszenia, identyfikator zgłoszenia
// przez oba kroki, zapis zwrotu razem z powiązaniem zgłoszenia.

const env = {
  OMS_SPRZEDAWCA_NIP: '1234563218',
  OMS_RACHUNEK: '34109010140000000000000000',
  OMS_USER: 'operator',
  OMS_PASS: 'atrapa',
  OMS_PROFORMY_KATALOG: tmpdir(),
  OMS_ETYKIETY_KATALOG: tmpdir(),
};
const basic = 'Basic ' + Buffer.from('operator:atrapa').toString('base64');
const naglowki = {
  authorization: basic,
  origin: 'http://localhost',
  'content-type': 'application/x-www-form-urlencoded',
};

const pozycja = (zrodloId, nazwa, ilosc, cena) => ({
  zrodlo_id: zrodloId,
  nazwa,
  sku: `PP-${zrodloId}`,
  ilosc,
  cena_brutto: cena,
  cena_netto: null,
  brutto_linii: (Number(cena) * ilosc).toFixed(2),
  netto_linii: null,
  vat: null,
});

async function przypadek(praca) {
  const katalog = mkdtempSync(join(tmpdir(), 'oms-rozlicz-'));
  const db = openOmsDb(join(katalog, 'oms.sqlite'));
  let aplikacja;
  try {
    aplikacja = await zbudujOms({ db, env });
    const zamowienie = (zrodloId) =>
      zapiszZamowienie(
        db,
        'kanal-testowy',
        {
          zrodlo_id: zrodloId,
          numer: String(zrodloId),
          klient: null,
          dostawa: null,
          metoda_wysylki: 'dpd',
          kwota_pobrania: null,
          chce_fakture: 0,
          nip: null,
          kwota_brutto: '400.00',
          koszt_dostawy_brutto: '20.00',
          koszt_dostawy_netto: '16.26',
          status_woo: 'processing',
          oplacone_at: null,
          anulowane: 0,
          utworzone_at: '2026-11-20T12:00:00',
          pozycje: [pozycja(811, 'Lampa Bursztyn', 2, '150.00'), pozycja(812, 'Abażur lniany', 1, '80.00')],
        },
        {},
      );
    const obce = zamowienie(4801);
    const id = zamowienie(4802);
    const [lampa, abazur] = pobierzZamowienie(db, id).pozycje.map((p) => p.klucz);
    let numer = 0;
    const zgloszenie = (zamowienieId, pozycje, { status = 'doreczony', powod = 'Niezgodny z opisem' } = {}) => {
      numer += 1;
      return Number(
        db
          .prepare(
            `INSERT INTO zwroty_kanalu (kanal, zewnetrzne_id, zamowienie_id, zewnetrzne_zamowienie_id,
               numer_referencyjny, status_kanalu, status, utworzono_w_kanale_at, powod, pozycje_json, pobrano_at,
               aktualizacja_at)
             VALUES ('allegro', ?, ?, 'zam-kanal-7', ?, 'DELIVERED', ?, '2026-11-28T09:00:00Z', ?, ?,
               '2026-11-28T09:15:00Z', '2026-11-28T09:15:00Z')`,
          )
          .run(`zw-${numer}`, zamowienieId, `REF-${numer}`, status, powod, JSON.stringify(pozycje)).lastInsertRowid,
      );
    };
    const pobierz = (url) => aplikacja.app.inject({ method: 'GET', url, headers: { authorization: basic } });
    const wyslij = (url, body) =>
      aplikacja.app.inject({ method: 'POST', url, headers: naglowki, payload: new URLSearchParams(body).toString() });
    const stan = () => ({
      zwroty: db.prepare('SELECT id, data, kwota, kwota_dostawy, powod FROM zwroty ORDER BY id').all(),
      powiazania: db.prepare('SELECT id, zwrot_id FROM zwroty_kanalu ORDER BY id').all(),
      log: db.prepare("SELECT wynik FROM log WHERE akcja = 'zwrot.rejestracja' ORDER BY id").all(),
    });
    await praca({ db, id, obce, lampa, abazur, zgloszenie, pobierz, wyslij, stan });
  } finally {
    await aplikacja?.app.close();
    db.close();
    rmSync(katalog, { recursive: true, force: true });
  }
}

// Wartość pola `name` w wierszu pozycji o danym kluczu (formularz kroku 1).
function poleWiersza(html, klucz, name) {
  const od = html.indexOf(`name="klucz" value="${klucz}"`);
  expect(od).toBeGreaterThan(-1);
  const m = html.slice(od).match(new RegExp(`name="${name}"[^>]*value="([^"]*)"`));
  return m?.[1];
}
const zaznaczonaDostawa = (html) => /name="zwroc_dostawe" value="1" checked/.test(html);
const poleUkryte = (html) => html.match(/<input type="hidden" name="zgloszenie" value="([^"]*)">/)?.[1] ?? null;
const pole = (html, name) => html.match(new RegExp(`name="${name}"[^>]*value="([^"]*)"`))?.[1];

// Ciało kroku 1 tak, jak wysłałaby je przeglądarka z wypełnionego formularza.
function cialoKroku1(html) {
  const wszystkie = (name) =>
    [...html.matchAll(new RegExp(`name="${name}"[^>]*value="([^"]*)"`, 'g'))].map((m) => m[1]);
  const body = new URLSearchParams();
  for (const name of ['powrot', 'zgloszenie', 'kwota', 'kwota_dostawy', 'data', 'powod']) {
    const v = pole(html, name);
    if (v !== undefined) body.append(name, v);
  }
  if (zaznaczonaDostawa(html) || html.includes('<input type="hidden" name="zwroc_dostawe" value="1">')) {
    body.append('zwroc_dostawe', '1');
  }
  const klucze = wszystkie('klucz');
  const nazwy = wszystkie('nazwa');
  const ilosci = wszystkie('ilosc');
  const kwoty = wszystkie('pozycja_kwota');
  const propozycje = wszystkie('pozycja_kwota_propozycja');
  klucze.forEach((k, i) => {
    body.append('klucz', k);
    body.append('nazwa', nazwy[i]);
    body.append('ilosc', ilosci[i]);
    body.append('pozycja_kwota', kwoty[i]);
    if (propozycje[i] !== undefined) body.append('pozycja_kwota_propozycja', propozycje[i]);
  });
  return body;
}

describe('formularz zwrotu ze zgłoszenia kanału', () => {
  it('krok 1 bierze ilości dopasowanych pozycji, powód i dzisiejszą datę; reszta pozycji 0', async () => {
    await przypadek(async ({ id, lampa, abazur, zgloszenie, pobierz }) => {
      const zg = zgloszenie(id, [
        { offerId: '9001', nazwa: 'Lampa Bursztyn', ilosc: 1, cenaGr: 15000, klucz: lampa },
        { offerId: '9002', nazwa: 'Klosz bez dopasowania', ilosc: 1, cenaGr: 3000, klucz: null },
      ]);
      const r = await pobierz(`/zamowienia/${id}/zwrot?zgloszenie=${zg}`);
      expect(r.statusCode).toBe(200);
      expect(poleWiersza(r.body, lampa, 'ilosc')).toBe('1');
      expect(poleWiersza(r.body, lampa, 'pozycja_kwota')).toBe('150.00');
      expect(poleWiersza(r.body, abazur, 'ilosc')).toBe('0');
      expect(pole(r.body, 'powod')).toBe('Niezgodny z opisem');
      expect(pole(r.body, 'data')).toBe(dzienWarszawa(new Date().toISOString()));
      expect(zaznaczonaDostawa(r.body)).toBe(false);
      expect(poleUkryte(r.body)).toBe(String(zg));
    });
  });

  it('zgłoszenie wszystkich pozostałych sztuk zaznacza zwrot dostawy', async () => {
    await przypadek(async ({ id, lampa, abazur, zgloszenie, pobierz }) => {
      const zg = zgloszenie(id, [
        { offerId: '9001', nazwa: 'Lampa Bursztyn', ilosc: 2, cenaGr: 15000, klucz: lampa },
        { offerId: '9003', nazwa: 'Abażur lniany', ilosc: 1, cenaGr: 8000, klucz: abazur },
      ]);
      const r = await pobierz(`/zamowienia/${id}/zwrot?zgloszenie=${zg}`);
      expect(poleWiersza(r.body, lampa, 'ilosc')).toBe('2');
      expect(poleWiersza(r.body, abazur, 'ilosc')).toBe('1');
      expect(zaznaczonaDostawa(r.body)).toBe(true);
    });
  });

  it('bez zgłoszenia formularz zostaje jak był: cała pozostała ilość, bez pola zgłoszenia', async () => {
    await przypadek(async ({ id, lampa, abazur, pobierz }) => {
      const r = await pobierz(`/zamowienia/${id}/zwrot`);
      expect(poleWiersza(r.body, lampa, 'ilosc')).toBe('2');
      expect(poleWiersza(r.body, abazur, 'ilosc')).toBe('1');
      expect(pole(r.body, 'powod')).toBe('');
      expect(poleUkryte(r.body)).toBeNull();
    });
  });

  it('zgłoszenie innego zamówienia albo nieistniejące: błąd i brak formularza', async () => {
    await przypadek(async ({ id, obce, lampa, zgloszenie, pobierz }) => {
      const zg = zgloszenie(obce, [
        { offerId: '9001', nazwa: 'Lampa Bursztyn', ilosc: 1, cenaGr: 15000, klucz: lampa },
      ]);
      for (const wartosc of [zg, 'abc', 999]) {
        const r = await pobierz(`/zamowienia/${id}/zwrot?zgloszenie=${wartosc}`);
        expect(r.statusCode).toBe(404);
        expect(r.body).toContain('Nie ma takiego zgłoszenia zwrotu przy tym zamówieniu.');
        expect(r.body).not.toContain('Dalej — sprawdź sumę');
      }
    });
  });

  it('zgłoszenie przechodzi przez krok 2 i „Wstecz — popraw” w polu ukrytym', async () => {
    await przypadek(async ({ id, lampa, zgloszenie, pobierz, wyslij }) => {
      const zg = zgloszenie(id, [{ offerId: '9001', nazwa: 'Lampa Bursztyn', ilosc: 1, cenaGr: 15000, klucz: lampa }]);
      const krok1 = await pobierz(`/zamowienia/${id}/zwrot?zgloszenie=${zg}`);
      const krok2 = await wyslij(`/zamowienia/${id}/zwrot/podglad`, cialoKroku1(krok1.body));
      expect(krok2.statusCode).toBe(200);
      expect(krok2.body).toContain('krok 2 z 2');
      expect(poleUkryte(krok2.body)).toBe(String(zg));
      const popraw = await wyslij(`/zamowienia/${id}/zwrot/popraw`, cialoKroku1(krok2.body));
      expect(popraw.statusCode).toBe(200);
      expect(poleUkryte(popraw.body)).toBe(String(zg));
      expect(poleWiersza(popraw.body, lampa, 'ilosc')).toBe('1');
    });
  });

  it('zapis z kroku 2 wiąże zgłoszenie ze zwrotem; drugie „Rozlicz” odmawia', async () => {
    await przypadek(async ({ id, lampa, zgloszenie, pobierz, wyslij, stan }) => {
      const zg = zgloszenie(id, [{ offerId: '9001', nazwa: 'Lampa Bursztyn', ilosc: 1, cenaGr: 15000, klucz: lampa }]);
      const krok1 = await pobierz(`/zamowienia/${id}/zwrot?zgloszenie=${zg}`);
      const krok2 = await wyslij(`/zamowienia/${id}/zwrot/podglad`, cialoKroku1(krok1.body));
      const zapis = await wyslij(`/zamowienia/${id}/zwrot`, cialoKroku1(krok2.body));
      expect(zapis.statusCode).toBe(302);
      const s = stan();
      expect(s.zwroty).toEqual([
        {
          id: s.zwroty[0].id,
          data: dzienWarszawa(new Date().toISOString()),
          kwota: '150.00',
          kwota_dostawy: null,
          powod: 'Niezgodny z opisem',
        },
      ]);
      expect(s.powiazania).toEqual([{ id: zg, zwrot_id: s.zwroty[0].id }]);

      // Ponowne wejście w „Rozlicz” na rozliczone zgłoszenie: błąd zamiast formularza.
      const znowu = await pobierz(`/zamowienia/${id}/zwrot?zgloszenie=${zg}`);
      expect(znowu.statusCode).toBe(409);
      expect(znowu.body).toContain('Zgłoszenie jest już rozliczone.');
      expect(znowu.body).not.toContain('Dalej — sprawdź sumę');

      // Drugi zapis z innymi danymi (druga karta otwarta przed pierwszym zapisem).
      const inne = cialoKroku1(krok2.body);
      inne.set('data', '2026-12-01');
      const drugi = await wyslij(`/zamowienia/${id}/zwrot`, inne);
      expect(drugi.statusCode).toBe(400);
      expect(drugi.body).toContain('Zgłoszenie jest już rozliczone.');
      expect(stan().zwroty).toHaveLength(1);
      expect(stan().powiazania).toEqual([{ id: zg, zwrot_id: s.zwroty[0].id }]);
      expect(stan().log.at(-1).wynik).toContain('BŁĄD: Zgłoszenie jest już rozliczone.');
    });
  });

  it('zapis ze zgłoszeniem innego zamówienia nie zapisuje zwrotu', async () => {
    await przypadek(async ({ id, obce, lampa, zgloszenie, pobierz, wyslij, stan }) => {
      const zg = zgloszenie(obce, [
        { offerId: '9001', nazwa: 'Lampa Bursztyn', ilosc: 1, cenaGr: 15000, klucz: lampa },
      ]);
      const krok1 = await pobierz(`/zamowienia/${id}/zwrot`);
      const krok2 = await wyslij(`/zamowienia/${id}/zwrot/podglad`, cialoKroku1(krok1.body));
      const body = cialoKroku1(krok2.body);
      body.set('zgloszenie', String(zg));
      const r = await wyslij(`/zamowienia/${id}/zwrot`, body);
      expect(r.statusCode).toBe(400);
      expect(r.body).toContain('Nie ma takiego zgłoszenia zwrotu przy tym zamówieniu.');
      expect(stan().zwroty).toEqual([]);
      expect(stan().powiazania).toEqual([{ id: zg, zwrot_id: null }]);
    });
  });
});
