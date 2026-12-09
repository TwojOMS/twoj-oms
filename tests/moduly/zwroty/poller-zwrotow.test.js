import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { modulyDla } from '../../../src/moduly/lista.ts';
import { ENV_DEMO } from '../../../scripts/demo-dane.mjs';
import { zapiszZamowienie } from '../../../src/oms/db/zamowienia.js';
import { MODUL_ALLEGRO } from '../../../src/domena/modul-allegro.ts';
import { MODUL_ERLI } from '../../../src/domena/modul-erli.ts';
import { MODUL_WOO } from '../../../src/domena/modul-woo.ts';
import { createPollerZwrotow, MAKS_ZWROTOW_ODCZYTU } from '../../../src/moduly/zwroty/services/poller-zwrotow.js';
import { zegarPolleraZwrotow, ODSTEP_POLLERA_ZWROTOW_MS } from '../../../src/moduly/zwroty/zegary.ts';
import { modulZwroty } from '../../../src/moduly/zwroty/modul.ts';

// Poller zgłoszeń zwrotu: odczyt z kanału z kursorem (Allegro) albo z zapisanych zamówień (ERLI),
// zapis do `zwroty_kanalu` bez danych osobowych, historia statusów i dopasowanie do zamówień w OMS.

const FIXTURA = JSON.parse(
  readFileSync(new URL('../../fixtures/allegro-zwroty/customer-returns.json', import.meta.url), 'utf8'),
);
const zgloszenia = () => structuredClone(FIXTURA.customerReturns);

const ALLEGRO = 'allegro_polcien';
const ALLEGRO_2 = 'allegro_outlet';
const ERLI = 'erli_polcien';
const WOO = 'sklep_polcien';
const MODULY = { [ALLEGRO]: MODUL_ALLEGRO, [ALLEGRO_2]: MODUL_ALLEGRO, [ERLI]: MODUL_ERLI, [WOO]: MODUL_WOO };
const modulKanalu = (k) => MODULY[k];

const TERAZ = new Date('2026-12-01T10:00:00.000Z');

const pozycja = (zrodloId, nazwa, cena = '10.00', ilosc = 1) => ({
  zrodlo_id: zrodloId,
  nazwa,
  sku: null,
  ilosc,
  cena_brutto: cena,
  vat: '23',
});

const zamowienie = (zrodloId, { utworzone = '2026-10-01T08:00:00.000Z', pozycje = [] } = {}) => ({
  zrodlo_id: zrodloId,
  numer: String(zrodloId).slice(0, 8),
  klient: { email: 'kupujacy@example.test' },
  dostawa: { city: 'Lublin' },
  metoda_wysylki: 'dpd',
  kwota_pobrania: null,
  chce_fakture: 0,
  nip: null,
  kwota_brutto: '320.00',
  koszt_dostawy_brutto: '20.00',
  status_woo: 'processing',
  oplacone_at: '2026-10-01T08:05:00.000Z',
  anulowane: 0,
  utworzone_at: utworzone,
  pozycje,
});

/** Zamówienie Allegro: linie formularza zakupowego w `surowe_json`, pozycje OMS z `zrodlo_id` = id linii. */
function zamowienieAllegro(db, kanal, orderId, linie, opcje = {}) {
  const pozycje = linie.map((l) => pozycja(l.id, l.offer?.name ?? 'Lampa'));
  return zapiszZamowienie(db, kanal, zamowienie(orderId, { ...opcje, pozycje }), {
    id: orderId,
    lineItems: linie,
  });
}

/**
 * Atrapa klienta kanału: stronicuje podane listy zgłoszeń i rabatów transakcyjnych (strona rabatów do 100)
 * i zapamiętuje argumenty wywołań.
 */
function atrapaKlienta(
  lista,
  { strona = 1000, count = null, rabaty = [], stronaRabatow = 100, countRabatow = null } = {},
) {
  const wywolania = [];
  const wywolaniaRabatow = [];
  return {
    wywolania,
    wywolaniaRabatow,
    async pobierzZwrotyKupujacych(arg) {
      wywolania.push(structuredClone(arg));
      const offset = arg.offset ?? 0;
      return { customerReturns: structuredClone(lista.slice(offset, offset + strona)), count: count ?? lista.length };
    },
    async pobierzRabatyTransakcyjne(arg = {}) {
      wywolaniaRabatow.push(structuredClone(arg));
      const offset = arg.offset ?? 0;
      return {
        refundClaims: structuredClone(rabaty.slice(offset, offset + stronaRabatow)),
        count: countRabatow ?? rabaty.length,
      };
    },
  };
}

/** Rabat transakcyjny (zwrot prowizji) w kształcie odczytu kanału; prowizja liczbą. */
const rabat = (n, { linia = `44444444-dddd-4000-8000-0000000000${n}`, ...reszta } = {}) => ({
  id: `66666666-ffff-4000-8000-0000000000${n}`,
  status: 'GRANTED',
  quantity: 1,
  commission: { amount: 6.24, currency: 'PLN' },
  buyer: { id: '70000005' },
  createdAt: '2026-11-26T11:52:32.450Z',
  lineItem: { id: linia, quantity: 1, boughtAt: '2026-11-17T12:56:42.282Z', offer: { id: '9000000005' } },
  type: 'AUTOMATIC',
  ...reszta,
});

let db;
let log;
beforeEach(() => {
  db = openOmsDb(':memory:', { moduly: modulyDla(ENV_DEMO) });
  log = vi.fn();
});
afterEach(() => {
  if (db.isOpen) db.close();
});

const poller = (klienci, o = {}) => createPollerZwrotow({ db, klienci, modulKanalu, teraz: () => TERAZ, log, ...o });
const wiersze = (kanal = ALLEGRO) => db.prepare('SELECT * FROM zwroty_kanalu WHERE kanal = ? ORDER BY id').all(kanal);
const wiersz = (zewnetrzneId) => db.prepare('SELECT * FROM zwroty_kanalu WHERE zewnetrzne_id = ?').get(zewnetrzneId);
const kursor = (kanal = ALLEGRO) => db.prepare('SELECT * FROM zwroty_kursory WHERE kanal = ?').get(kanal);
const zdarzenia = (id) =>
  db.prepare('SELECT status_kanalu FROM zwroty_kanalu_zdarzenia WHERE zwrot_kanalu_id = ? ORDER BY id').all(id);
const id = (n) => `0a1b2c3d-0000-4000-8000-00000000000${n}`;
const orderId = (n) => `11111111-aaaa-4000-8000-00000000000${n}`;

describe('Allegro — kursor i stronicowanie', () => {
  it('pierwszy przebieg pyta od najstarszego zamówienia kanału po dacie utworzenia, potem kursor = najpóźniejsza zmiana', async () => {
    zamowienieAllegro(db, ALLEGRO, orderId(1), [], { utworzone: '2026-10-05T07:00:00.000Z' });
    zamowienieAllegro(db, ALLEGRO, orderId(2), [], { utworzone: '2026-10-02T06:30:00.000Z' });
    // Zamówienie innego kanału nie przesuwa podłogi.
    zamowienieAllegro(db, ALLEGRO_2, orderId(3), [], { utworzone: '2025-01-01T00:00:00.000Z' });
    const klient = atrapaKlienta(zgloszenia());
    const wynik = await poller({ [ALLEGRO]: klient }).przebieg();
    expect(wynik.bledy).toEqual([]);
    expect(klient.wywolania).toEqual([{ utworzoneOd: '2026-10-02T06:30:00.000Z', offset: 0 }]);
    expect(wiersze()).toHaveLength(7);
    expect(kursor()).toMatchObject({
      zmienione_od: '2026-11-28T09:00:00.000Z',
      ostatni_przebieg_at: TERAZ.toISOString(),
      ostatni_blad: null,
    });
  });

  it('następny przebieg pyta po dacie zmiany: kursor minus 5 minut', async () => {
    db.prepare("INSERT INTO zwroty_kursory (kanal, zmienione_od) VALUES (?, '2026-11-28T09:00:00.000Z')").run(ALLEGRO);
    const klient = atrapaKlienta([]);
    await poller({ [ALLEGRO]: klient }).przebieg();
    expect(klient.wywolania).toEqual([{ zmienioneOd: '2026-11-28T08:55:00.000Z', offset: 0 }]);
    // Pusty odczyt nie cofa i nie przesuwa kursora.
    expect(kursor().zmienione_od).toBe('2026-11-28T09:00:00.000Z');
  });

  it('kanał bez zamówień w OMS jest pomijany bez pytania kanału i bez kursora', async () => {
    const klient = atrapaKlienta(zgloszenia());
    const wynik = await poller({ [ALLEGRO]: klient }).przebieg();
    expect(wynik.bledy).toEqual([]);
    expect(klient.wywolania).toEqual([]);
    expect(klient.wywolaniaRabatow).toEqual([]);
    expect(kursor()?.zmienione_od ?? null).toBeNull();
    expect(wiersze()).toEqual([]);
  });

  it('stronicuje do offset + liczba ≥ count', async () => {
    zamowienieAllegro(db, ALLEGRO, orderId(1), []);
    const klient = atrapaKlienta(zgloszenia(), { strona: 3 });
    await poller({ [ALLEGRO]: klient }).przebieg();
    expect(klient.wywolania.map((w) => w.offset)).toEqual([0, 3, 6]);
    expect(wiersze()).toHaveLength(7);
  });

  it(`więcej niż ${2000} zgłoszeń w jednym odczycie = błąd kanału, nic nie zapisane, kursor bez zmian`, async () => {
    expect(MAKS_ZWROTOW_ODCZYTU).toBe(2000);
    db.prepare("INSERT INTO zwroty_kursory (kanal, zmienione_od) VALUES (?, '2026-11-01T00:00:00.000Z')").run(ALLEGRO);
    const klient = atrapaKlienta(zgloszenia(), { count: 2001 });
    const wynik = await poller({ [ALLEGRO]: klient }).przebieg();
    expect(wynik.bledy).toEqual([`${ALLEGRO}: za dużo zwrotów w jednym odczycie`]);
    expect(wiersze()).toEqual([]);
    expect(kursor()).toMatchObject({
      zmienione_od: '2026-11-01T00:00:00.000Z',
      ostatni_blad: 'za dużo zwrotów w jednym odczycie',
    });
    // Dokładnie 2000 mieści się w odczycie (tu kanał oddał mniej, niż zapowiedział — inny błąd, zapis jest).
    const wGranicy = atrapaKlienta(zgloszenia(), { count: 2000, strona: 1000 });
    const drugi = await poller({ [ALLEGRO]: wGranicy }).przebieg();
    expect(drugi.bledy).not.toContain(`${ALLEGRO}: za dużo zwrotów w jednym odczycie`);
    expect(wiersze()).toHaveLength(7);
  });

  it('odczyt krótszy niż zapowiedziany zapisuje zgłoszenia, ale nie przesuwa kursora', async () => {
    db.prepare("INSERT INTO zwroty_kursory (kanal, zmienione_od) VALUES (?, '2026-11-01T00:00:00.000Z')").run(ALLEGRO);
    const klient = atrapaKlienta(zgloszenia(), { count: 9 });
    const wynik = await poller({ [ALLEGRO]: klient }).przebieg();
    expect(wynik.bledy).toHaveLength(1);
    expect(wiersze()).toHaveLength(7);
    expect(kursor().zmienione_od).toBe('2026-11-01T00:00:00.000Z');
  });

  it('konto bez odczytu zamówień jest pomijane; awaria jednego konta nie zatrzymuje drugiego', async () => {
    zamowienieAllegro(db, ALLEGRO, orderId(1), []);
    zamowienieAllegro(db, ALLEGRO_2, orderId(2), []);
    const bezZgody = atrapaKlienta(zgloszenia());
    const zepsuty = {
      async pobierzZwrotyKupujacych() {
        throw new Error('HTTP 500 /order/customer-returns');
      },
    };
    const braki = (k) => (k === ALLEGRO ? ['allegro:api:orders:read'] : []);
    const wynik = await poller({ [ALLEGRO]: bezZgody, [ALLEGRO_2]: zepsuty }, { brakiKanalu: braki }).przebieg();
    expect(bezZgody.wywolania).toEqual([]);
    expect(bezZgody.wywolaniaRabatow).toEqual([]);
    expect(wynik.bledy).toEqual([`${ALLEGRO_2}: HTTP 500 /order/customer-returns`]);
    expect(kursor(ALLEGRO_2)).toMatchObject({ zmienione_od: null, ostatni_blad: 'HTTP 500 /order/customer-returns' });

    const dobry = atrapaKlienta(zgloszenia());
    const drugi = await poller({ [ALLEGRO_2]: zepsuty, [ALLEGRO]: dobry }).przebieg();
    expect(drugi.bledy).toHaveLength(1);
    expect(wiersze(ALLEGRO)).toHaveLength(7);
  });

  it('przebieg w toku: drugi zwraca { pominiety: true }', async () => {
    zamowienieAllegro(db, ALLEGRO, orderId(1), []);
    let pusc;
    const klient = {
      pobierzZwrotyKupujacych: () =>
        new Promise((r) => {
          pusc = () => r({ customerReturns: [], count: 0 });
        }),
      pobierzRabatyTransakcyjne: async () => ({ refundClaims: [], count: 0 }),
    };
    const p = poller({ [ALLEGRO]: klient });
    const pierwszy = p.przebieg();
    await Promise.resolve();
    expect(await p.przebieg()).toEqual({ pominiety: true });
    pusc();
    expect((await pierwszy).bledy).toEqual([]);
  });
});

describe('Allegro — zapis zgłoszenia', () => {
  it('kolumny zgłoszenia z odczytu: status, powód, komentarz, przewoźnik, pozycje', async () => {
    zamowienieAllegro(db, ALLEGRO, orderId(3), [
      { id: '44444444-dddd-4000-8000-000000000031', offer: { id: '9000000003', name: 'Abażur' } },
      { id: '44444444-dddd-4000-8000-000000000032', offer: { id: '9000000004', name: 'Żarówka' } },
    ]);
    await poller({ [ALLEGRO]: atrapaKlienta(zgloszenia()) }).przebieg();
    const w = wiersz(id(3));
    expect(w).toMatchObject({
      kanal: ALLEGRO,
      zewnetrzne_zamowienie_id: orderId(3),
      numer_referencyjny: 'E5F6/2026',
      status_kanalu: 'DELIVERED',
      status: 'doreczony',
      utworzono_w_kanale_at: '2026-11-15T10:00:00.000Z',
      zmieniono_w_kanale_at: '2026-11-19T13:31:00.000Z',
      doreczono_at: TERAZ.toISOString(),
      przewoznik: 'DPD',
      numer_nadania: '1050000000001',
      powod: null,
      komentarz_kupujacego: null,
      zwrot_id: null,
      pobrano_at: TERAZ.toISOString(),
      aktualizacja_at: TERAZ.toISOString(),
    });
    expect(JSON.parse(w.pozycje_json)).toEqual([
      {
        offerId: '9000000003',
        nazwa: 'Abażur stożek 30 cm biały',
        ilosc: 1,
        cenaGr: 6450,
        klucz: 's44444444-dddd-4000-8000-000000000031',
      },
      {
        offerId: '9000000004',
        nazwa: 'Żarówka LED E27 filament',
        ilosc: 1,
        cenaGr: 1900,
        klucz: 's44444444-dddd-4000-8000-000000000032',
      },
    ]);
    // Powód po polsku z pierwszej pozycji; komentarz — pierwszy niepusty.
    expect(wiersz(id(4))).toMatchObject({ powod: 'Uszkodzenie w transporcie', komentarz_kupujacego: 'Pęknięty klosz' });
    expect(wiersz(id(2))).toMatchObject({
      powod: 'Pomyłka przy zakupie',
      komentarz_kupujacego: null,
      przewoznik: 'INPOST',
      numer_nadania: '620000000000000001',
    });
    // Pierwsza obserwacja już po doręczeniu: dnia doręczenia nie znamy.
    expect(wiersz(id(4)).doreczono_at).toBeNull();
    // Kod powodu spoza mapy zostaje sobą; status spoza mapy — `nieznany`.
    expect(wiersz(id(7))).toMatchObject({ status: 'nieznany', powod: 'SOME_NEW_REASON', przewoznik: null });
    expect(JSON.parse(wiersz(id(5)).pozycje_json)[0].cenaGr).toBe(1890);
  });

  it('przewoźnik i numer nadania z paczki o najpóźniejszym createdAt', async () => {
    zamowienieAllegro(db, ALLEGRO, orderId(2), []);
    const lista = zgloszenia().slice(1, 2);
    lista[0].parcels = [
      { createdAt: '2026-11-12T08:00:00.000Z', waybill: 'NOWSZY-1', carrierId: 'DPD', transportingCarrierId: null },
      { createdAt: '2026-11-11T07:00:00.000Z', waybill: 'STARSZY-1', carrierId: 'INPOST' },
      { createdAt: '2026-11-11T09:00:00.000Z', waybill: 'SRODEK-1', carrierId: 'POCZTA_POLSKA' },
    ];
    await poller({ [ALLEGRO]: atrapaKlienta(lista) }).przebieg();
    expect(wiersz(id(2))).toMatchObject({ przewoznik: 'DPD', numer_nadania: 'NOWSZY-1' });
  });

  it('do bazy nie trafia e-mail kupującego, rachunek do zwrotu ani nadawca paczki', async () => {
    zamowienieAllegro(db, ALLEGRO, orderId(3), []);
    await poller({ [ALLEGRO]: atrapaKlienta(zgloszenia()) }).przebieg();
    expect(wiersze()).toHaveLength(7);
    expect(db.prepare("SELECT COUNT(*) AS n FROM log WHERE akcja = 'zwrot.zgloszenie'").get().n).toBe(1);
    const zrzut = JSON.stringify([
      db.prepare('SELECT * FROM zwroty_kanalu').all(),
      db.prepare('SELECT * FROM zwroty_kanalu_zdarzenia').all(),
      db.prepare('SELECT * FROM zwroty_kursory').all(),
      db.prepare('SELECT * FROM log').all(),
    ]);
    for (const zakazane of [
      'example.invalid',
      'kupujacy_demo_',
      'bankAccount',
      'Jan Przykładowy',
      '00000000000000000000000000',
      'PL00000000000000000000000000',
      'Testowa 1',
      '500000001',
      'sender',
      'phoneNumber',
    ])
      expect(zrzut).not.toContain(zakazane);
  });

  it('drugi przebieg z tymi samymi danymi nie dubluje zgłoszeń ani zdarzeń', async () => {
    zamowienieAllegro(db, ALLEGRO, orderId(1), []);
    await poller({ [ALLEGRO]: atrapaKlienta(zgloszenia()) }).przebieg();
    const pierwszy = wiersze();
    const wynik = await poller({ [ALLEGRO]: atrapaKlienta(zgloszenia()) }).przebieg();
    expect(wynik.bledy).toEqual([]);
    expect(wiersze()).toHaveLength(7);
    expect(wiersze().map((w) => w.id)).toEqual(pierwszy.map((w) => w.id));
    expect(db.prepare('SELECT COUNT(*) AS n FROM zwroty_kanalu_zdarzenia').get().n).toBe(7);
  });

  it('zmiana statusu: wiersz zdarzenia i wpis w logu zamówienia; doręczenie zapamiętane przy pierwszej obserwacji', async () => {
    const zid = zamowienieAllegro(db, ALLEGRO, orderId(1), []);
    const lista = zgloszenia().slice(0, 1);
    await poller({ [ALLEGRO]: atrapaKlienta(lista) }).przebieg();
    const w = wiersz(id(1));
    expect(zdarzenia(w.id)).toEqual([{ status_kanalu: 'CREATED' }]);

    lista[0].status = 'IN_TRANSIT';
    lista[0].updatedAt = '2026-12-02T08:00:00.000Z';
    const pozniej = new Date('2026-12-02T09:00:00.000Z');
    await poller({ [ALLEGRO]: atrapaKlienta(lista) }, { teraz: () => pozniej }).przebieg();
    lista[0].status = 'DELIVERED';
    const doreczenie = new Date('2026-12-03T09:00:00.000Z');
    await poller({ [ALLEGRO]: atrapaKlienta(lista) }, { teraz: () => doreczenie }).przebieg();
    lista[0].status = 'COMMISSION_REFUNDED';
    await poller({ [ALLEGRO]: atrapaKlienta(lista) }, { teraz: () => new Date('2026-12-09T09:00:00.000Z') }).przebieg();
    // Bez zmiany statusu — bez nowego zdarzenia.
    await poller({ [ALLEGRO]: atrapaKlienta(lista) }, { teraz: () => new Date('2026-12-09T10:00:00.000Z') }).przebieg();

    expect(zdarzenia(w.id)).toEqual([
      { status_kanalu: 'CREATED' },
      { status_kanalu: 'IN_TRANSIT' },
      { status_kanalu: 'DELIVERED' },
      { status_kanalu: 'COMMISSION_REFUNDED' },
    ]);
    expect(wiersz(id(1))).toMatchObject({
      id: w.id,
      status: 'pieniadze_oddane',
      doreczono_at: doreczenie.toISOString(),
      pobrano_at: TERAZ.toISOString(),
      aktualizacja_at: '2026-12-09T10:00:00.000Z',
    });
    const logi = db
      .prepare("SELECT wynik, kto FROM log WHERE zamowienie_id = ? AND akcja = 'zwrot.zgloszenie' ORDER BY id")
      .all(zid);
    expect(logi.map((l) => l.wynik)).toEqual([
      'Allegro: zgłoszono',
      'Allegro: w drodze',
      'Allegro: doręczono',
      'Allegro: pieniądze oddane',
    ]);
    expect(logi.every((l) => l.kto === 'automat')).toBe(true);
  });

  it('nieznany status kanału trafia do logu procesu', async () => {
    zamowienieAllegro(db, ALLEGRO, orderId(7), []);
    await poller({ [ALLEGRO]: atrapaKlienta(zgloszenia()) }).przebieg();
    expect(log).toHaveBeenCalledWith('poller zwrotów: nieznany status SOME_NEW_STATUS');
  });

  it('zgłoszenie nie tworzy zwrotu i nie zmienia zamówienia', async () => {
    for (let n = 1; n <= 7; n += 1) zamowienieAllegro(db, ALLEGRO, orderId(n), []);
    const przed = db.prepare('SELECT * FROM zamowienia ORDER BY id').all();
    await poller({ [ALLEGRO]: atrapaKlienta(zgloszenia()) }).przebieg();
    expect(wiersze()).toHaveLength(7);
    expect(wiersze().every((w) => w.zamowienie_id != null)).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM zwroty').get().n).toBe(0);
    expect(db.prepare('SELECT * FROM zamowienia ORDER BY id').all()).toEqual(przed);
  });
});

describe('Allegro — dopasowanie zamówienia i pozycji', () => {
  it('zamówienie po kanale i identyfikatorze UUID; brak → NULL, kolejny przebieg dopasowuje', async () => {
    const z1 = zamowienieAllegro(db, ALLEGRO, orderId(1), []);
    // To samo zamówienie w innym kanale nie jest dopasowaniem.
    zamowienieAllegro(db, ALLEGRO_2, orderId(2), []);
    await poller({ [ALLEGRO]: atrapaKlienta(zgloszenia()) }).przebieg();
    expect(wiersz(id(1)).zamowienie_id).toBe(z1);
    expect(wiersz(id(2)).zamowienie_id).toBeNull();

    const z2 = zamowienieAllegro(db, ALLEGRO, orderId(2), [
      { id: '44444444-dddd-4000-8000-000000000021', offer: { id: '9000000002', name: 'Kinkiet' } },
    ]);
    // Odczyt bez zmian w kanale — dopasowanie i tak ponawiane.
    await poller({ [ALLEGRO]: atrapaKlienta([]) }).przebieg();
    expect(wiersz(id(2)).zamowienie_id).toBe(z2);
    expect(JSON.parse(wiersz(id(2)).pozycje_json)[0].klucz).toBe('s44444444-dddd-4000-8000-000000000021');
  });

  it('dwie linie z tą samą ofertą albo brak linii → klucz null', async () => {
    zamowienieAllegro(db, ALLEGRO, orderId(3), [
      { id: 'linia-a', offer: { id: '9000000003' } },
      { id: 'linia-b', offer: { id: '9000000003' } },
    ]);
    await poller({ [ALLEGRO]: atrapaKlienta(zgloszenia()) }).przebieg();
    expect(JSON.parse(wiersz(id(3)).pozycje_json).map((p) => p.klucz)).toEqual([null, null]);
  });
});

describe('Allegro — rabaty transakcyjne (zwrot prowizji)', () => {
  const rabaty = () => db.prepare('SELECT * FROM zwroty_rabaty ORDER BY zewnetrzne_id').all();

  it('cała lista stronami po 100; zapis kolumn i zamówienia przez linię formularza zakupowego', async () => {
    const zid = zamowienieAllegro(db, ALLEGRO, orderId(1), [
      { id: '44444444-dddd-4000-8000-000000000010', offer: { id: '9000000005', name: 'Abażur lniany' } },
    ]);
    // Ta sama linia w zamówieniu innego konta nie jest dopasowaniem.
    zamowienieAllegro(db, ALLEGRO_2, orderId(2), [{ id: '44444444-dddd-4000-8000-000000000011', offer: { id: '1' } }]);
    const lista = [
      rabat(10, { quantity: 3, commission: { amount: 21.17, currency: 'PLN' }, type: 'MANUAL' }),
      rabat(11),
      ...Array.from({ length: 99 }, (_, i) => rabat(20 + i, { linia: `linia-spoza-oms-${i}` })),
    ];
    const klient = atrapaKlienta([], { rabaty: lista });
    const wynik = await poller({ [ALLEGRO]: klient }).przebieg();
    expect(wynik.bledy).toEqual([]);
    expect(klient.wywolaniaRabatow).toEqual([{ offset: 0 }, { offset: 100 }]);
    expect(rabaty()).toHaveLength(101);
    expect(rabaty()[0]).toMatchObject({
      kanal: ALLEGRO,
      zewnetrzne_id: '66666666-ffff-4000-8000-000000000010',
      zamowienie_id: zid,
      line_item_id: '44444444-dddd-4000-8000-000000000010',
      offer_id: '9000000005',
      ilosc: 3,
      kwota_gr: 2117,
      status: 'GRANTED',
      typ: 'MANUAL',
      utworzono_w_kanale_at: '2026-11-26T11:52:32.450Z',
    });
    const obcy = rabaty().find((r) => r.zewnetrzne_id === '66666666-ffff-4000-8000-000000000011');
    expect(obcy).toMatchObject({ zamowienie_id: null, kwota_gr: 624, ilosc: 1, typ: 'AUTOMATIC' });
  });

  it('drugi przebieg nie dubluje rabatów, aktualizuje status, a zamówienie dodane później zostaje dopasowane', async () => {
    zamowienieAllegro(db, ALLEGRO, orderId(1), []);
    await poller({ [ALLEGRO]: atrapaKlienta([], { rabaty: [rabat(10), rabat(11)] }) }).przebieg();
    const pierwszy = rabaty();
    expect(pierwszy.map((r) => r.zamowienie_id)).toEqual([null, null]);

    const zid = zamowienieAllegro(db, ALLEGRO, orderId(2), [
      { id: '44444444-dddd-4000-8000-000000000011', offer: { id: '9000000005' } },
    ]);
    const wynik = await poller({
      [ALLEGRO]: atrapaKlienta([], { rabaty: [rabat(10, { status: 'REJECTED' }), rabat(11)] }),
    }).przebieg();
    expect(wynik.bledy).toEqual([]);
    expect(rabaty().map((r) => r.id)).toEqual(pierwszy.map((r) => r.id));
    expect(rabaty().map((r) => [r.status, r.zamowienie_id])).toEqual([
      ['REJECTED', null],
      ['GRANTED', zid],
    ]);
    // Wpis, który zniknął z odczytu, nie kasuje dopasowania zapisanego wcześniej.
    await poller({ [ALLEGRO]: atrapaKlienta([], { rabaty: [rabat(11)] }) }).przebieg();
    expect(rabaty()[1].zamowienie_id).toBe(zid);
  });

  it('wpis bez identyfikatora, linii, liczby sztuk, prowizji albo w obcej walucie jest pomijany', async () => {
    zamowienieAllegro(db, ALLEGRO, orderId(1), []);
    const lista = [
      rabat(10, { id: null }),
      rabat(11, { lineItem: {} }),
      rabat(12, { quantity: 1.5 }),
      rabat(13, { commission: { amount: 'dużo', currency: 'PLN' } }),
      rabat(14, { commission: { amount: 6.24, currency: 'CZK' } }),
      rabat(15, { createdAt: null }),
      rabat(16),
    ];
    const wynik = await poller({ [ALLEGRO]: atrapaKlienta([], { rabaty: lista }) }).przebieg();
    expect(wynik.bledy).toEqual([]);
    expect(rabaty().map((r) => r.zewnetrzne_id)).toEqual(['66666666-ffff-4000-8000-000000000016']);
  });

  it('kanał oddał mniej rabatów, niż zapowiedział: zapisane, co przyszło, i błąd kanału', async () => {
    zamowienieAllegro(db, ALLEGRO, orderId(1), []);
    const wynik = await poller({
      [ALLEGRO]: atrapaKlienta([], { rabaty: [rabat(10)], countRabatow: 5 }),
    }).przebieg();
    expect(wynik.bledy).toEqual([`${ALLEGRO}: kanał oddał mniej rabatów transakcyjnych, niż zapowiedział`]);
    expect(rabaty()).toHaveLength(1);
  });

  it('kanał bez rabatów z API (ERLI) nie jest pytany o rabaty', async () => {
    const erli = atrapaKlienta([], { rabaty: [rabat(10)] });
    await poller({ [ERLI]: erli }).przebieg();
    expect(erli.wywolaniaRabatow).toEqual([]);
    expect(rabaty()).toEqual([]);
  });
});

describe('ERLI — zgłoszenia z zapisanych zamówień', () => {
  const RETURNS = [
    {
      items: [
        { index: 1, quantity: 1 },
        { index: 5, quantity: 2 },
      ],
      reason: 'resign',
      comment: 'Wybieram inny wzór',
      created: '2026-11-12T08:00:00.000Z',
    },
    { items: [{ index: 0, quantity: 1 }], reason: 'doesNotFit' },
  ];
  function zamowienieErli(zrodloId = 'erli-zam-1', returns = RETURNS) {
    return zapiszZamowienie(
      db,
      ERLI,
      zamowienie(zrodloId, {
        utworzone: '2026-11-10T07:00:00.000Z',
        pozycje: [pozycja('it-1', 'Klosz lniany'), pozycja('it-2', 'Kinkiet mosiądz')],
      }),
      {
        id: zrodloId,
        items: [
          { id: 'it-1', name: 'Klosz lniany', unitPrice: 4500, quantity: 1 },
          { id: 'it-2', name: 'Kinkiet mosiądz', unitPrice: 12900, quantity: 1 },
        ],
        returns,
      },
    );
  }
  const bezSieci = {
    pobierzZwrotyKupujacych: vi.fn(async () => {
      throw new Error('sieć zabroniona');
    }),
  };

  it('zgłoszenia z returns zamówienia, bez zapytań do kanału', async () => {
    const zid = zamowienieErli();
    const wynik = await poller({ [ERLI]: bezSieci }).przebieg();
    expect(wynik.bledy).toEqual([]);
    expect(bezSieci.pobierzZwrotyKupujacych).not.toHaveBeenCalled();
    const [pierwsze, drugie] = wiersze(ERLI);
    expect(pierwsze).toMatchObject({
      zewnetrzne_id: 'erli-zam-1:2026-11-12T08:00:00.000Z:0',
      zamowienie_id: zid,
      zewnetrzne_zamowienie_id: 'erli-zam-1',
      status: 'zgloszony',
      utworzono_w_kanale_at: '2026-11-12T08:00:00.000Z',
      powod: 'Kupujący zrezygnował z zakupu',
      komentarz_kupujacego: 'Wybieram inny wzór',
      doreczono_at: null,
      przewoznik: null,
      zwrot_id: null,
    });
    expect(JSON.parse(pierwsze.pozycje_json)).toEqual([
      { offerId: null, nazwa: 'Kinkiet mosiądz', ilosc: 1, cenaGr: 12900, klucz: 'sit-2' },
      { offerId: null, nazwa: 'pozycja nr 5', ilosc: 2, cenaGr: null, klucz: null },
    ]);
    // Bez daty zgłoszenia: data zamówienia i stały znak w identyfikatorze.
    expect(drugie).toMatchObject({
      zewnetrzne_id: 'erli-zam-1:-:1',
      utworzono_w_kanale_at: '2026-11-10T07:00:00.000Z',
      powod: 'Nie pasuje kupującemu',
      komentarz_kupujacego: null,
    });
    expect(JSON.parse(drugie.pozycje_json)[0].klucz).toBe('sit-1');
    const logi = db.prepare("SELECT wynik FROM log WHERE zamowienie_id = ? AND akcja = 'zwrot.zgloszenie'").all(zid);
    expect(logi.map((l) => l.wynik)).toEqual(['ERLI: zgłoszono', 'ERLI: zgłoszono']);
  });

  it('identyfikator stały między przebiegami: kolejne przebiegi nie dublują zgłoszeń', async () => {
    zamowienieErli();
    const p = poller({ [ERLI]: bezSieci });
    await p.przebieg();
    const pierwszy = wiersze(ERLI);
    await p.przebieg();
    await poller({ [ERLI]: bezSieci }, { teraz: () => new Date('2026-12-05T10:00:00.000Z') }).przebieg();
    expect(wiersze(ERLI).map((w) => [w.id, w.zewnetrzne_id])).toEqual(pierwszy.map((w) => [w.id, w.zewnetrzne_id]));
    expect(db.prepare('SELECT COUNT(*) AS n FROM zwroty_kanalu_zdarzenia').get().n).toBe(2);
    expect(db.prepare("SELECT COUNT(*) AS n FROM log WHERE akcja = 'zwrot.zgloszenie'").get().n).toBe(2);
  });

  it('zamówienie bez zgłoszeń i z uszkodzonym zapisem nie przerywa przebiegu; Woo pominięte', async () => {
    zamowienieErli('erli-zam-2', []);
    const zepsute = zamowienieErli('erli-zam-3');
    db.prepare("UPDATE zamowienia SET surowe_json = '{nie json' WHERE id = ?").run(zepsute);
    zamowienieErli('erli-zam-4');
    zapiszZamowienie(db, WOO, zamowienie('501'), { id: 501, returns: RETURNS });
    const woo = { pobierzZwrotyKupujacych: vi.fn() };
    const wynik = await poller({ [ERLI]: bezSieci, [WOO]: woo }).przebieg();
    expect(wynik.bledy).toEqual([]);
    expect(wiersze(ERLI).map((w) => w.zewnetrzne_zamowienie_id)).toEqual(['erli-zam-4', 'erli-zam-4']);
    expect(wiersze(WOO)).toEqual([]);
    expect(woo.pobierzZwrotyKupujacych).not.toHaveBeenCalled();
  });
});

describe('Woo — zwroty pieniędzy z zapisanego zamówienia sklepu', () => {
  const ZAMOWIENIE_WOO = JSON.parse(
    readFileSync(new URL('../../fixtures/woo/zamowienie-z-refundami.json', import.meta.url), 'utf8'),
  );
  const bezSieci = {
    pobierzZwrotyKupujacych: vi.fn(async () => {
      throw new Error('sieć zabroniona');
    }),
  };
  const zamowienieWoo = (surowe = ZAMOWIENIE_WOO) =>
    zapiszZamowienie(
      db,
      WOO,
      zamowienie(String(surowe.id), {
        utworzone: '2026-11-03T09:15:00.000Z',
        pozycje: [pozycja('901', 'Lampa stołowa Gliwka', '249.00'), pozycja('902', 'Abażur lniany 30 cm', '60.00', 2)],
      }),
      surowe,
    );

  it('sklep z klientów sklepów: każdy refund to zgłoszenie „pieniądze oddane” z kwotą dodatnią, bez zapytań do sklepu', async () => {
    const zid = zamowienieWoo();
    const wynik = await poller({}, { sklepy: { [WOO]: bezSieci } }).przebieg();
    expect(wynik.bledy).toEqual([]);
    expect(bezSieci.pobierzZwrotyKupujacych).not.toHaveBeenCalled();
    const [pierwszy, drugi] = wiersze(WOO);
    expect(wiersze(WOO)).toHaveLength(2);
    expect(pierwszy).toMatchObject({
      zewnetrzne_id: '5120',
      zamowienie_id: zid,
      zewnetrzne_zamowienie_id: '4711',
      status: 'pieniadze_oddane',
      utworzono_w_kanale_at: '2026-11-03T09:15:00.000Z',
      powod: 'Pęknięty klosz w dostawie',
      przewoznik: null,
      zwrot_id: null,
    });
    expect(JSON.parse(pierwszy.pozycje_json)).toEqual([
      { offerId: null, nazwa: 'Zwrot w sklepie', ilosc: 1, cenaGr: 6000, klucz: null },
    ]);
    expect(drugi).toMatchObject({ zewnetrzne_id: '5134', status: 'pieniadze_oddane', powod: null });
    expect(JSON.parse(drugi.pozycje_json)).toEqual([
      { offerId: null, nazwa: 'Zwrot w sklepie', ilosc: 1, cenaGr: 24950, klucz: null },
    ]);
    const logi = db.prepare("SELECT wynik FROM log WHERE zamowienie_id = ? AND akcja = 'zwrot.zgloszenie'").all(zid);
    expect(logi.map((l) => l.wynik)).toEqual(['WooCommerce: pieniądze oddane', 'WooCommerce: pieniądze oddane']);
  });

  it('kolejny przebieg nie dubluje refundów; zamówienie bez refundów albo z uszkodzonym zapisem jest pomijane', async () => {
    zamowienieWoo({ ...ZAMOWIENIE_WOO, id: 4712, refunds: [] });
    const zepsute = zamowienieWoo({ ...ZAMOWIENIE_WOO, id: 4713 });
    db.prepare("UPDATE zamowienia SET surowe_json = '{nie json' WHERE id = ?").run(zepsute);
    zamowienieWoo();
    const p = poller({}, { sklepy: { [WOO]: bezSieci } });
    await p.przebieg();
    await p.przebieg();
    expect(wiersze(WOO).map((w) => [w.zewnetrzne_id, w.zewnetrzne_zamowienie_id])).toEqual([
      ['5120', '4711'],
      ['5134', '4711'],
    ]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM zwroty_kanalu_zdarzenia').get().n).toBe(2);
  });
});

describe('historia sprzed pierwszego przebiegu — powiązanie z istniejącym zwrotem OMS', () => {
  // Zwroty zapisane w OMS ręcznie przed włączeniem pollera nie mogą trafić drugi raz do „Do rozliczenia”:
  // „Rozlicz” założyłby drugi zwrot tych samych pieniędzy, a raport policzyłby go podwójnie.
  const ZAMOWIENIE_WOO = JSON.parse(
    readFileSync(new URL('../../fixtures/woo/zamowienie-z-refundami.json', import.meta.url), 'utf8'),
  );
  const PRZED = '2026-11-20T08:00:00.000Z';
  const zwrotOms = (zamowienieId, utworzony = PRZED) =>
    Number(
      db
        .prepare("INSERT INTO zwroty (zamowienie_id, data, kwota, utworzony_at) VALUES (?, '2026-11-20', '60.00', ?)")
        .run(zamowienieId, utworzony).lastInsertRowid,
    );
  const zamowienieWoo = (zrodloId, refundy, utworzone = '2026-11-03T09:15:00.000Z') =>
    zapiszZamowienie(db, WOO, zamowienie(String(zrodloId), { utworzone }), {
      ...ZAMOWIENIE_WOO,
      id: zrodloId,
      refunds: refundy,
    });
  const jedenRefund = (rid = 5120) => [{ ...ZAMOWIENIE_WOO.refunds[0], id: rid }];
  const woo = (teraz = TERAZ) => poller({}, { sklepy: { [WOO]: {} }, teraz: () => teraz });

  it('jedno zgłoszenie i jeden wcześniejszy zwrot OMS przy zamówieniu → powiązane; zgłoszenie znika z „Do rozliczenia”', async () => {
    const zid = zamowienieWoo(4711, jedenRefund());
    const wid = zwrotOms(zid);
    const wynik = await woo().przebieg();
    expect(wynik.bledy).toEqual([]);
    expect(wiersze(WOO)).toHaveLength(1);
    expect(wiersze(WOO)[0]).toMatchObject({ zamowienie_id: zid, zwrot_id: wid });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('powiązane z istniejącym zwrotem'));
  });

  it('Allegro: zgłoszenie z pierwszego odczytu też wiąże się ze zwrotem zapisanym wcześniej', async () => {
    const zid = zamowienieAllegro(db, ALLEGRO, orderId(5), []);
    const wid = zwrotOms(zid);
    await poller({ [ALLEGRO]: atrapaKlienta(zgloszenia()) }).przebieg();
    expect(wiersz(id(5))).toMatchObject({ zamowienie_id: zid, zwrot_id: wid });
    expect(wiersze().filter((w) => w.zwrot_id != null)).toHaveLength(1);
  });

  it('dwa zgłoszenia albo dwa zwroty przy jednym zamówieniu → bez powiązania (decyduje człowiek)', async () => {
    const zDwomaZgloszeniami = zamowienieWoo(4711, [...jedenRefund(5120), ...jedenRefund(5134)]);
    zwrotOms(zDwomaZgloszeniami);
    const zDwomaZwrotami = zamowienieWoo(4712, jedenRefund(5140));
    zwrotOms(zDwomaZwrotami);
    zwrotOms(zDwomaZwrotami);
    await woo().przebieg();
    expect(wiersze(WOO)).toHaveLength(3);
    expect(wiersze(WOO).every((w) => w.zwrot_id == null)).toBe(true);
  });

  it('zwrot OMS założony po pobraniu zgłoszenia nie jest wiązany automatycznie', async () => {
    const zid = zamowienieWoo(4711, jedenRefund());
    await woo().przebieg();
    zwrotOms(zid, '2026-12-01T11:00:00.000Z');
    await woo(new Date('2026-12-01T12:00:00.000Z')).przebieg();
    expect(wiersze(WOO)[0].zwrot_id).toBeNull();
  });

  it('zgłoszenie powstałe w kanale po pierwszym przebiegu nie wiąże się ze starym zwrotem zamówienia', async () => {
    zamowienieWoo(4700, jedenRefund(5100));
    await woo().przebieg();
    // Nowe zamówienie po starcie pollera, z ręcznym zwrotem sprzed odczytu i refundem w sklepie.
    const zid = zamowienieWoo(4711, jedenRefund(5120), '2026-12-02T09:00:00.000Z');
    zwrotOms(zid, '2026-12-02T10:00:00.000Z');
    await woo(new Date('2026-12-02T12:00:00.000Z')).przebieg();
    expect(wiersz('5120')).toMatchObject({ zamowienie_id: zid, zwrot_id: null });
  });

  it('ERLI: zgłoszenie z zapisanego zamówienia też wiąże się ze zwrotem zapisanym wcześniej', async () => {
    const zid = zapiszZamowienie(db, ERLI, zamowienie('erli-zam-9', { utworzone: '2026-11-10T07:00:00.000Z' }), {
      id: 'erli-zam-9',
      items: [],
      returns: [{ items: [], reason: 'resign', created: '2026-11-12T08:00:00.000Z' }],
    });
    const wid = zwrotOms(zid);
    await poller({ [ERLI]: {} }).przebieg();
    expect(wiersze(ERLI)).toHaveLength(1);
    expect(wiersze(ERLI)[0]).toMatchObject({ zamowienie_id: zid, zwrot_id: wid });
  });

  it('zwrot OMS powiązany już z innym zgłoszeniem nie jest brany drugi raz', async () => {
    const zid = zamowienieWoo(4711, jedenRefund(5120));
    const wid = zwrotOms(zid);
    await woo().przebieg();
    expect(wiersz('5120').zwrot_id).toBe(wid);
    await woo().przebieg();
    expect(db.prepare('SELECT COUNT(*) AS n FROM zwroty_kanalu WHERE zwrot_id = ?').get(wid).n).toBe(1);
  });

  it('zwrot rozliczony z jednym zgłoszeniem nie wiąże się z drugim zgłoszeniem tego zamówienia', async () => {
    const zid = zamowienieWoo(4711, [...jedenRefund(5120), ...jedenRefund(5134)]);
    const wid = zwrotOms(zid);
    await woo().przebieg();
    expect(wiersze(WOO).every((w) => w.zwrot_id == null)).toBe(true);
    // „Rozlicz” przy pierwszym zgłoszeniu: zwrot przypięty do niego, drugie zostaje wolne.
    db.prepare("UPDATE zwroty_kanalu SET zwrot_id = ? WHERE zewnetrzne_id = '5120'").run(wid);
    await woo().przebieg();
    expect(wiersz('5134').zwrot_id).toBeNull();
  });
});

describe('zegar i moduł', () => {
  it('zegar co 15 minut, także zaraz po starcie; awaria przebiegu ląduje w logu', async () => {
    const przebieg = vi
      .fn()
      .mockRejectedValueOnce(new Error('awaria'))
      .mockResolvedValue({ bledy: ['allegro_x: HTTP 503'] });
    const zapis = vi.fn();
    const zegar = zegarPolleraZwrotow({ pollerZwrotow: { przebieg }, log: zapis });
    expect(ODSTEP_POLLERA_ZWROTOW_MS).toBe(900000);
    expect(zegar).toMatchObject({ nazwa: 'pollerZwrotow', odstepMs: 900000, naStarcie: true });
    await expect(zegar.przebieg()).resolves.toBeUndefined();
    expect(zapis).toHaveBeenCalledWith('poller zwrotów:', 'awaria');
    await zegar.przebieg();
    expect(zapis).toHaveBeenCalledWith('poller zwrotów:', 'allegro_x: HTTP 503');
  });

  it('moduł zwrotów wymaga kanałów', () => {
    expect(modulZwroty.wymaga).toContain('kanaly');
  });
});
