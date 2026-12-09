import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zbudujOms } from '../../../src/oms/bootstrap.ts';
import { zapiszZamowienie } from '../../../src/oms/db/zamowienia.js';
import { zapiszTokeny } from '../../../src/oms/db/tokeny.js';
import { dzienWarszawa } from '../../../src/domena/format-daty.js';

// Zwrot pieniędzy przez Allegro na ekranie: przycisk na kroku 2 według warunków kanału, konta i płatności,
// ekran potwierdzenia bez zapisu, zlecenie z ponownym sprawdzeniem warunków, „Sprawdź", „Zleć ponownie",
// statusy po polsku na ekranie zwrotu, w zakładce Zwroty i na karcie, rachunek kupującego przy pobraniu.
// Klient kanału to atrapa — zero sieci.

const KANAL = 'allegro_polcien';
const ORDER_ID = '11111111-aaaa-4000-8000-000000000007';
const PAYMENT_ID = '22222222-bbbb-4000-8000-000000000007';
const LINIA = '44444444-dddd-4000-8000-000000000007';
const KLUCZ = `s${LINIA}`;
const RACHUNEK = { owner: 'Jan Przykładowy', iban: 'PL61109010140000071219812874' };
const PRZYCISK = 'Zapisz i zwróć pieniądze przez Allegro';
const UUID_RE = /name="command_id" value="([0-9a-f-]{36})"/;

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
const jwt = (scope) => ['naglowek', Buffer.from(JSON.stringify({ scope })).toString('base64url'), 'podpis'].join('.');
const ZAKRESY = ['allegro:api:orders:read', 'allegro:api:payments:read', 'allegro:api:payments:write'];

const surowe = (platnosc = {}) => ({
  id: ORDER_ID,
  buyer: { login: 'kupujacy_polcien' },
  payment: { id: PAYMENT_ID, type: 'ONLINE', paidAmount: { amount: '69.69', currency: 'PLN' }, ...platnosc },
  delivery: { cost: { amount: '12.99', currency: 'PLN' } },
  lineItems: [
    {
      id: LINIA,
      offer: { id: '9000000007', name: 'Oprawka E27 ceramiczna' },
      quantity: 3,
      price: { amount: '18.90', currency: 'PLN' },
    },
  ],
});

const zamowienie = (zrodloId) => ({
  zrodlo_id: zrodloId,
  numer: 'PC-7007',
  klient: null,
  dostawa: null,
  metoda_wysylki: 'dpd',
  kwota_pobrania: null,
  chce_fakture: 0,
  nip: null,
  kwota_brutto: '69.69',
  koszt_dostawy_brutto: '12.99',
  koszt_dostawy_netto: '10.56',
  status_woo: 'processing',
  oplacone_at: '2026-11-17T12:57:01.000Z',
  anulowane: 0,
  utworzone_at: '2026-11-17T12:56:42.000Z',
  pozycje: [
    {
      zrodlo_id: LINIA,
      nazwa: 'Oprawka E27 ceramiczna',
      sku: 'PP-E27',
      ilosc: 3,
      cena_brutto: '18.90',
      cena_netto: null,
      brutto_linii: '56.70',
      netto_linii: null,
      vat: '23',
    },
  ],
});

/** Atrapa klienta kanału: zapamiętuje zlecenia i odczyty; zachowanie każdej metody do podmiany. */
function atrapaKlienta() {
  const k = {
    zlecenia: [],
    odczytyListy: 0,
    odczytyZwrotu: [],
    zlec: async (l) => ({ id: `refund-${k.zlecenia.length}`, status: 'NEW', commandId: l.commandId }),
    lista: async () => [],
    zwrotKupujacego: async (id) => ({ id, status: 'DELIVERED', refund: { bankAccount: RACHUNEK } }),
    async zlecZwrotPieniedzy(ladunek) {
      k.zlecenia.push(structuredClone(ladunek));
      return k.zlec(ladunek);
    },
    async pobierzZwrotyPieniedzyZamowienia() {
      k.odczytyListy += 1;
      return k.lista();
    },
    async pobierzZwrotPieniedzy(id) {
      return { id, status: 'NEW' };
    },
    async pobierzZwrotKupujacego(id) {
      k.odczytyZwrotu.push(id);
      return k.zwrotKupujacego(id);
    },
  };
  return k;
}

async function przypadek(praca, { platnosc = {} } = {}) {
  const katalog = mkdtempSync(join(tmpdir(), 'oms-zwrot-allegro-'));
  const db = openOmsDb(join(katalog, 'oms.sqlite'));
  const klient = atrapaKlienta();
  let aplikacja;
  try {
    aplikacja = await zbudujOms({ db, env, nadpisania: { 'kanaly.klienciKanalow': { [KANAL]: klient } } });
    const token = (zakresy) =>
      zapiszTokeny(db, KANAL, {
        accessToken: jwt(zakresy),
        refreshToken: 'odswiezenie-testowe',
        wygasaAt: '2099-01-01T00:00:00.000Z',
        refreshWygasaAt: '2099-01-01T00:00:00.000Z',
      });
    token(ZAKRESY);
    const id = zapiszZamowienie(db, KANAL, zamowienie(ORDER_ID), surowe(platnosc));
    const pobierz = (url) => aplikacja.app.inject({ method: 'GET', url, headers: { authorization: basic } });
    const wyslij = (url, body) =>
      aplikacja.app.inject({ method: 'POST', url, headers: naglowki, payload: new URLSearchParams(body).toString() });
    const zgloszenie = (status = 'doreczony') =>
      Number(
        db
          .prepare(
            `INSERT INTO zwroty_kanalu (kanal, zewnetrzne_id, zamowienie_id, zewnetrzne_zamowienie_id, status_kanalu,
               status, utworzono_w_kanale_at, pozycje_json, pobrano_at, aktualizacja_at)
             VALUES (?, 'zw-allegro-7', ?, ?, 'DELIVERED', ?, '2026-12-01T09:00:00Z', ?, '2026-12-01T09:15:00Z',
               '2026-12-01T09:15:00Z')`,
          )
          .run(KANAL, id, ORDER_ID, status, JSON.stringify([{ klucz: KLUCZ, nazwa: 'Oprawka', ilosc: 1 }]))
          .lastInsertRowid,
      );
    const zlecenia = () => db.prepare('SELECT * FROM zwroty_pieniedzy ORDER BY id').all();
    const zwroty = () => db.prepare('SELECT * FROM zwroty WHERE zamowienie_id = ? ORDER BY id').all(id);
    await praca({ db, id, klient, token, pobierz, wyslij, zgloszenie, zlecenia, zwroty });
  } finally {
    await aplikacja?.app.close();
    db.close();
    rmSync(katalog, { recursive: true, force: true });
  }
}

// Ciało kroku 1 dla jednej sztuki z dostawą (18,90 + 12,99 zł).
const krok1 = (dodatki = {}) => ({
  klucz: KLUCZ,
  nazwa: 'Oprawka E27 ceramiczna',
  ilosc: '1',
  pozycja_kwota: '18.90',
  kwota: '18.90',
  zwroc_dostawe: '1',
  kwota_dostawy: '12.99',
  data: '2026-11-30',
  powod: 'Nie pasuje',
  ...dodatki,
});

// Pola formularza z HTML (także ukryte), w kolejności dokumentu, jak wysłałaby je przeglądarka.
function polaFormularza(html, akcja) {
  const od = html.indexOf(`action="${akcja}"`);
  expect(od).toBeGreaterThan(-1);
  const formularz = html.slice(od, html.indexOf('</form>', od));
  const body = new URLSearchParams();
  for (const m of formularz.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) body.append(m[1], m[2]);
  const wybrane = formularz.match(/<select[^>]*name="([^"]+)"[\s\S]*?<option value="([^"]*)" selected/);
  if (wybrane) body.append(wybrane[1], wybrane[2]);
  return body;
}

const krok2 = (wyslij, id, dodatki) => wyslij(`/zamowienia/${id}/zwrot/podglad`, krok1(dodatki));
const maPrzycisk = (html) => html.includes(PRZYCISK);

describe('krok 2: przycisk zwrotu pieniędzy przez Allegro', () => {
  it('płatność online, konto ze zgodą, odczyt zwrotów udany → przycisk i wybór powodu', () =>
    przypadek(async ({ id, klient, wyslij }) => {
      const r = await krok2(wyslij, id);
      expect(r.statusCode).toBe(200);
      expect(maPrzycisk(r.body)).toBe(true);
      expect(r.body).toContain(`formaction="/zamowienia/${id}/zwrot/allegro"`);
      expect(r.body).toContain('<option value="REFUND" selected>Odstąpienie od umowy</option>');
      expect(r.body).toContain('<option value="COMPLAINT">Reklamacja</option>');
      expect(r.body).toContain('Zarejestruj zwrot');
      expect(klient.odczytyListy).toBe(1);
    }));

  it('płatność przy odbiorze → bez przycisku, sam zapis zwrotu', () =>
    przypadek(
      async ({ id, wyslij }) => {
        const r = await krok2(wyslij, id);
        expect(r.statusCode).toBe(200);
        expect(maPrzycisk(r.body)).toBe(false);
        expect(r.body).toContain('Zarejestruj zwrot');
      },
      { platnosc: { type: 'CASH_ON_DELIVERY' } },
    ));

  it('konto bez zakresów zwrotów pieniędzy → bez przycisku', () =>
    przypadek(async ({ id, token, wyslij }) => {
      token(['allegro:api:orders:read']);
      expect(maPrzycisk((await krok2(wyslij, id)).body)).toBe(false);
    }));

  it('błąd odczytu zwrotów zamówienia z Allegro → bez przycisku', () =>
    przypadek(async ({ id, klient, wyslij }) => {
      klient.lista = async () => {
        throw Object.assign(new Error('Allegro: 503'), { status: 503 });
      };
      const r = await krok2(wyslij, id);
      expect(r.statusCode).toBe(200);
      expect(maPrzycisk(r.body)).toBe(false);
    }));

  it('zgłoszenie z oddanymi pieniędzmi → bez przycisku', () =>
    przypadek(async ({ id, wyslij, zgloszenie }) => {
      const zg = zgloszenie('pieniadze_oddane');
      const r = await krok2(wyslij, id, { zgloszenie: String(zg) });
      expect(r.statusCode).toBe(200);
      expect(maPrzycisk(r.body)).toBe(false);
    }));

  it('zgłoszenie doręczone → przycisk jest', () =>
    przypadek(async ({ id, wyslij, zgloszenie }) => {
      const zg = zgloszenie('doreczony');
      expect(maPrzycisk((await krok2(wyslij, id, { zgloszenie: String(zg) })).body)).toBe(true);
    }));

  it('zlecenie tej płatności w toku → bez przycisku', () =>
    przypadek(async ({ id, wyslij, db }) => {
      const zw = db
        .prepare(
          "INSERT INTO zwroty (zamowienie_id, data, kwota, utworzony_at) VALUES (?, '2026-12-01', '18.90', '2026-12-01T10:00:00Z')",
        )
        .run(id).lastInsertRowid;
      db.prepare(
        `INSERT INTO zwroty_pieniedzy (zwrot_id, kanal, payment_id, order_id, command_id, ladunek_json, kwota_gr, powod,
           status, zlecono_at, kto)
         VALUES (?, ?, ?, ?, '33333333-cccc-4000-8000-000000000099', '{}', 1890, 'REFUND', 'NEW', ?, 'anna')`,
      ).run(zw, KANAL, PAYMENT_ID, ORDER_ID, new Date().toISOString());
      expect(maPrzycisk((await krok2(wyslij, id, { ilosc: '1' })).body)).toBe(false);
    }));
});

describe('krok 2: rachunek do zwrotu przy pobraniu', () => {
  it('zgłoszenie Allegro przy pobraniu → właściciel i numer rachunku z Allegro, nic w bazie ani w logu', () =>
    przypadek(
      async ({ id, db, klient, wyslij, zgloszenie }) => {
        const zg = zgloszenie('doreczony');
        const r = await krok2(wyslij, id, { zgloszenie: String(zg) });
        expect(r.statusCode).toBe(200);
        expect(r.body).toContain('Rachunek do zwrotu');
        expect(r.body).toContain(RACHUNEK.owner);
        expect(r.body).toContain(RACHUNEK.iban);
        expect(klient.odczytyZwrotu).toEqual(['zw-allegro-7']);
        // Żadna tabela nie trzyma rachunku ani właściciela.
        for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
          const wiersze = JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all());
          expect(wiersze, name).not.toContain(RACHUNEK.iban);
          expect(wiersze, name).not.toContain(RACHUNEK.owner);
        }
      },
      { platnosc: { type: 'CASH_ON_DELIVERY' } },
    ));

  it('błąd odczytu zgłoszenia → zdanie o błędzie zamiast rachunku', () =>
    przypadek(
      async ({ id, klient, wyslij, zgloszenie }) => {
        klient.zwrotKupujacego = async () => {
          throw new Error('Allegro: 500');
        };
        const r = await krok2(wyslij, id, { zgloszenie: String(zgloszenie('doreczony')) });
        expect(r.statusCode).toBe(200);
        expect(r.body).toContain('Nie udało się pobrać rachunku z Allegro');
      },
      { platnosc: { type: 'CASH_ON_DELIVERY' } },
    ));

  it('płatność online → bez sekcji rachunku i bez odczytu zgłoszenia', () =>
    przypadek(async ({ id, klient, wyslij, zgloszenie }) => {
      const r = await krok2(wyslij, id, { zgloszenie: String(zgloszenie('doreczony')) });
      expect(r.body).not.toContain('Rachunek do zwrotu');
      expect(klient.odczytyZwrotu).toEqual([]);
    }));
});

/** Krok 2 → ekran potwierdzenia; oddaje odpowiedź i ciało formularza potwierdzenia. */
async function potwierdzenie(wyslij, id, dodatki = {}, powod = null) {
  const r2 = await krok2(wyslij, id, dodatki);
  const body = polaFormularza(r2.body, `/zamowienia/${id}/zwrot`);
  const wybor = r2.body.match(/<select[^>]*name="powod_allegro"/) ? (powod ?? 'REFUND') : null;
  if (wybor) body.set('powod_allegro', wybor);
  const r = await wyslij(`/zamowienia/${id}/zwrot/allegro`, body);
  return { r, body: r.statusCode === 200 ? polaFormularza(r.body, `/zamowienia/${id}/zwrot/allegro/zlec`) : null };
}

describe('ekran potwierdzenia i zlecenie', () => {
  it('potwierdzenie pokazuje kwoty, konto, zamówienie i kupującego; niczego nie zapisuje ani nie wysyła', () =>
    przypadek(async ({ id, klient, wyslij, zlecenia, zwroty }) => {
      const { r, body } = await potwierdzenie(wyslij, id, {}, 'COMPLAINT');
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain('Zwróć 31,89 zł');
      expect(r.body).toContain('18,90 zł');
      expect(r.body).toContain('12,99 zł');
      expect(r.body).toContain('PC-7007');
      expect(r.body).toContain('kupujacy_polcien');
      expect(r.body).toContain('Reklamacja');
      expect(body.get('command_id')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(body.get('powod_allegro')).toBe('COMPLAINT');
      expect(zlecenia()).toEqual([]);
      expect(zwroty()).toEqual([]);
      expect(klient.zlecenia).toEqual([]);
    }));

  it('każde wejście na potwierdzenie daje nowy identyfikator zlecenia', () =>
    przypadek(async ({ id, wyslij }) => {
      const a = await potwierdzenie(wyslij, id);
      const b = await potwierdzenie(wyslij, id);
      expect(a.body.get('command_id')).not.toBe(b.body.get('command_id'));
    }));

  it('potwierdzenie przy płatności przy odbiorze → odmowa, bez identyfikatora zlecenia', () =>
    przypadek(
      async ({ id, wyslij }) => {
        const body = new URLSearchParams({ ...krok1(), powod_allegro: 'REFUND' });
        const r = await wyslij(`/zamowienia/${id}/zwrot/allegro`, body);
        expect(r.statusCode).toBe(400);
        expect(r.body).not.toMatch(UUID_RE);
        expect(r.body).not.toContain('Zwróć ');
      },
      { platnosc: { type: 'CASH_ON_DELIVERY' } },
    ));

  it('potwierdzenie ponad pozostałą wpłatę → odmowa', () =>
    przypadek(async ({ id, klient, wyslij }) => {
      klient.lista = async () => [
        { id: 'obcy-1', status: 'SUCCESS', totalValue: { amount: '60.00', currency: 'PLN' } },
      ];
      const body = new URLSearchParams({ ...krok1(), powod_allegro: 'REFUND' });
      const r = await wyslij(`/zamowienia/${id}/zwrot/allegro`, body);
      expect(r.statusCode).toBe(400);
      expect(r.body).toContain('Kwota większa niż pozostała wpłata');
      expect(r.body).not.toMatch(UUID_RE);
    }));

  it('„Zwróć" zapisuje zwrot z dzisiejszą datą i wysyła jedno zlecenie z identyfikatorem z ekranu', () =>
    przypadek(async ({ id, klient, wyslij, zlecenia, zwroty }) => {
      const { body } = await potwierdzenie(wyslij, id);
      const r = await wyslij(`/zamowienia/${id}/zwrot/allegro/zlec`, body);
      expect(r.statusCode).toBe(302);
      expect(r.headers.location).toMatch(new RegExp(`^/zamowienia/${id}/zwrot`));
      expect(klient.zlecenia).toHaveLength(1);
      expect(klient.zlecenia[0].commandId).toBe(body.get('command_id'));
      expect(klient.zlecenia[0].reason).toBe('REFUND');
      expect(zlecenia()).toMatchObject([{ status: 'NEW', command_id: body.get('command_id'), kwota_gr: 3189 }]);
      expect(zwroty()).toMatchObject([{ data: dzienWarszawa(new Date().toISOString()), kwota: '18.90' }]);
    }));

  it('drugie „Zwróć" z tym samym identyfikatorem niczego nie wysyła', () =>
    przypadek(async ({ id, klient, wyslij, zlecenia, zwroty }) => {
      const { body } = await potwierdzenie(wyslij, id);
      await wyslij(`/zamowienia/${id}/zwrot/allegro/zlec`, body);
      const r = await wyslij(`/zamowienia/${id}/zwrot/allegro/zlec`, body);
      expect(r.statusCode).toBe(302);
      expect(klient.zlecenia).toHaveLength(1);
      expect(zlecenia()).toHaveLength(1);
      expect(zwroty()).toHaveLength(1);
    }));

  it('„Zwróć" sprawdza warunki ponownie: zgoda cofnięta po potwierdzeniu → odmowa, nic nie wysłane', () =>
    przypadek(async ({ id, klient, token, wyslij, zlecenia, zwroty }) => {
      const { body } = await potwierdzenie(wyslij, id);
      token(['allegro:api:orders:read']);
      const r = await wyslij(`/zamowienia/${id}/zwrot/allegro/zlec`, body);
      expect(r.statusCode).toBe(400);
      expect(r.body).toContain('Konto Allegro nie ma zgody na zwroty pieniędzy');
      expect(klient.zlecenia).toEqual([]);
      expect(zlecenia()).toEqual([]);
      expect(zwroty()).toEqual([]);
    }));

  it('„Zwróć" sprawdza warunki ponownie: zgłoszenie z oddanymi pieniędzmi po potwierdzeniu → odmowa', () =>
    przypadek(async ({ id, db, klient, wyslij, zgloszenie, zlecenia }) => {
      const zg = zgloszenie('doreczony');
      const { body } = await potwierdzenie(wyslij, id, { zgloszenie: String(zg) });
      db.prepare("UPDATE zwroty_kanalu SET status = 'pieniadze_oddane' WHERE id = ?").run(zg);
      const r = await wyslij(`/zamowienia/${id}/zwrot/allegro/zlec`, body);
      expect(r.statusCode).toBe(400);
      expect(klient.zlecenia).toEqual([]);
      expect(zlecenia()).toEqual([]);
    }));

  it('„Zwróć" sprawdza warunki ponownie: odczyt zwrotów z Allegro nieudany → odmowa', () =>
    przypadek(async ({ id, klient, wyslij, zlecenia }) => {
      const { body } = await potwierdzenie(wyslij, id);
      klient.lista = async () => {
        throw new Error('Allegro: 503');
      };
      const r = await wyslij(`/zamowienia/${id}/zwrot/allegro/zlec`, body);
      expect(r.statusCode).toBe(400);
      expect(klient.zlecenia).toEqual([]);
      expect(zlecenia()).toEqual([]);
    }));

  it('„Zwróć" bez poprawnego identyfikatora zlecenia → odmowa, nic nie wysłane', () =>
    przypadek(async ({ id, klient, wyslij, zlecenia }) => {
      const { body } = await potwierdzenie(wyslij, id);
      body.set('command_id', 'nie-uuid');
      const r = await wyslij(`/zamowienia/${id}/zwrot/allegro/zlec`, body);
      expect(r.statusCode).toBe(400);
      expect(klient.zlecenia).toEqual([]);
      expect(zlecenia()).toEqual([]);
    }));
});

/** Zwrot zlecony przez ekran; oddaje identyfikator zwrotu w OMS. */
async function zlecony(wyslij, id, zwroty) {
  const { body } = await potwierdzenie(wyslij, id);
  const r = await wyslij(`/zamowienia/${id}/zwrot/allegro/zlec`, body);
  expect(r.statusCode).toBe(302);
  return zwroty()[0].id;
}

describe('ekran zwrotu: statusy, „Sprawdź", „Zleć ponownie"', () => {
  it('zlecenie przyjęte → „Zlecony", bez ręcznego „Pieniądze oddane" i bez „Usuń zwrot"', () =>
    przypadek(async ({ id, wyslij, pobierz, zwroty }) => {
      const zw = await zlecony(wyslij, id, zwroty);
      const r = await pobierz(`/zamowienia/${id}/zwrot`);
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain('Zwrot pieniędzy przez Allegro');
      expect(r.body).toContain('Zlecony');
      expect(r.body).toContain('31,89 zł');
      expect(r.body).not.toContain(`action="/zamowienia/${id}/zwroty/${zw}/pieniadze"`);
      expect(r.body).not.toContain(`action="/zamowienia/${id}/zwroty/${zw}/usun"`);
      expect(r.body).not.toContain('Sprawdź');
      expect(r.body).not.toContain('Zleć ponownie');
    }));

  it('wynik nieznany → „Sprawdź" wysyła ponownie ten sam identyfikator i ładunek', () =>
    przypadek(async ({ id, klient, wyslij, pobierz, zwroty, zlecenia }) => {
      klient.zlec = async () => {
        throw new Error('zerwane połączenie');
      };
      const zw = await zlecony(wyslij, id, zwroty);
      const [w] = zlecenia();
      expect(w.status).toBe('wynik_nieznany');
      const ekran = await pobierz(`/zamowienia/${id}/zwrot`);
      expect(ekran.body).toContain('Wynik nieznany');
      const akcja = `/zamowienia/${id}/zwroty/${zw}/allegro/${w.id}/sprawdz`;
      expect(ekran.body).toContain(`action="${akcja}"`);
      klient.zlec = async (l) => ({ id: 'refund-z-proby', status: 'NEW', commandId: l.commandId });
      const r = await wyslij(akcja, { powrot: '/' });
      expect(r.statusCode).toBe(302);
      expect(klient.zlecenia).toHaveLength(2);
      expect(klient.zlecenia[1]).toEqual(klient.zlecenia[0]);
      expect(zlecenia()).toMatchObject([{ id: w.id, status: 'NEW', command_id: w.command_id }]);
    }));

  it('zlecenie odrzucone → „Odrzucony przez Allegro", „Zleć ponownie" z nowym identyfikatorem i tym samym ładunkiem', () =>
    przypadek(async ({ id, klient, wyslij, pobierz, zwroty, zlecenia }) => {
      klient.zlec = async () => {
        throw Object.assign(new Error('Allegro: 422 kwota'), { status: 422 });
      };
      const zw = await zlecony(wyslij, id, zwroty);
      const ekran = await pobierz(`/zamowienia/${id}/zwrot`);
      expect(ekran.body).toContain('Odrzucony przez Allegro');
      const akcja = `/zamowienia/${id}/zwroty/${zw}/allegro/ponownie`;
      expect(ekran.body).toContain(`action="${akcja}"`);
      // Ekran potwierdzenia ponownego zlecenia niczego nie wysyła.
      const p = await wyslij(akcja, { powrot: '/' });
      expect(p.statusCode).toBe(200);
      expect(p.body).toContain('Zwróć 31,89 zł');
      expect(klient.zlecenia).toHaveLength(1);
      const body = polaFormularza(p.body, `${akcja}/zlec`);
      klient.zlec = async (l) => ({ id: 'refund-2', status: 'NEW', commandId: l.commandId });
      const r = await wyslij(`${akcja}/zlec`, body);
      expect(r.statusCode).toBe(302);
      expect(klient.zlecenia).toHaveLength(2);
      expect(klient.zlecenia[1].commandId).toBe(body.get('command_id'));
      expect(klient.zlecenia[1].commandId).not.toBe(klient.zlecenia[0].commandId);
      expect({ ...klient.zlecenia[1], commandId: null }).toEqual({ ...klient.zlecenia[0], commandId: null });
      expect(zlecenia().map((w) => w.status)).toEqual(['odrzucony', 'NEW']);
      expect(zwroty()).toHaveLength(1);
    }));

  it('„Zleć ponownie" sprawdza warunki ponownie: zgoda cofnięta → odmowa, nic nie wysłane', () =>
    przypadek(async ({ id, klient, token, wyslij, zwroty, zlecenia }) => {
      klient.zlec = async () => {
        throw Object.assign(new Error('Allegro: 422'), { status: 422 });
      };
      const zw = await zlecony(wyslij, id, zwroty);
      const akcja = `/zamowienia/${id}/zwroty/${zw}/allegro/ponownie`;
      const body = polaFormularza((await wyslij(akcja, { powrot: '/' })).body, `${akcja}/zlec`);
      token(['allegro:api:orders:read']);
      const r = await wyslij(`${akcja}/zlec`, body);
      expect(r.statusCode).toBe(400);
      expect(klient.zlecenia).toHaveLength(1);
      expect(zlecenia()).toHaveLength(1);
    }));

  it('zlecenie zwrócone → „Zwrócony", bez „Zleć ponownie" (odmowa także po stronie trasy)', () =>
    przypadek(async ({ id, db, klient, wyslij, pobierz, zwroty }) => {
      const zw = await zlecony(wyslij, id, zwroty);
      db.prepare("UPDATE zwroty_pieniedzy SET status = 'SUCCESS'").run();
      const ekran = await pobierz(`/zamowienia/${id}/zwrot`);
      expect(ekran.body).toContain('Zwrócony');
      expect(ekran.body).not.toContain('Zleć ponownie');
      const r = await wyslij(`/zamowienia/${id}/zwroty/${zw}/allegro/ponownie`, { powrot: '/' });
      expect(r.statusCode).toBe(400);
      expect(r.body).not.toMatch(UUID_RE);
      expect(klient.zlecenia).toHaveLength(1);
    }));
});

describe('statusy w zakładce Zwroty i na karcie', () => {
  it('zakładka i karta pokazują status zlecenia po polsku', () =>
    przypadek(async ({ id, db, wyslij, pobierz, zwroty }) => {
      await zlecony(wyslij, id, zwroty);
      const lista = await pobierz('/zwroty?kolejka=wszystkie');
      expect(lista.statusCode).toBe(200);
      expect(lista.body).toContain('Zwrot pieniędzy: Zlecony');
      db.prepare("UPDATE zwroty_pieniedzy SET status = 'IN_PROGRESS'").run();
      const karta = await pobierz(`/zamowienia/${id}`);
      expect(karta.statusCode).toBe(200);
      expect(karta.body).toMatch(/Zwrot pieniędzy<\/span><span>31,89 zł · W realizacji/);
    }));
});
