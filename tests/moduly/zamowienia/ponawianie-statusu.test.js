// Status, który nie dojechał do Allegro albo do sklepu przez chwilową awarię (np. żądanie anulowane po
// LIMIT_ZAPYTANIA_STATUSU_MS). Do tej poprawki ślad czekał na „Wyślij ponownie”; teraz zegar ponawia sam — ale wyłącznie błędy
// PRZEJŚCIOWE (limit czasu, sieć, 5xx). Odmowa (4xx, brak konfiguracji) za kwadrans się nie zmieni.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zapiszZamowienie, pobierzZamowienie } from '../../../src/oms/db/zamowienia.js';
import { zlecOdeslania, odlozOdeslanie, odeslanieZamowienia } from '../../../src/oms/db/odeslania-statusow.js';
import {
  createSyncSklep,
  bladPrzejsciowy,
  OKNO_PONAWIANIA_STATUSU_DNI,
} from '../../../src/moduly/zamowienia/services/sync-sklep.js';
import { createWysylkaStatusow } from '../../../src/moduly/zamowienia/services/wysylka-statusow.js';
import { zegarPonawianiaStatusow, zegarWysylkiStatusow } from '../../../src/moduly/zamowienia/zegary.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { modulRdzen } from '../../../src/moduly/rdzen/modul.ts';
import { createModulZamowienia } from '../../../src/moduly/zamowienia/modul.ts';

const TERAZ = new Date('2026-10-26T12:30:00Z');
const zmapowane = (id, nad = {}) => ({
  zrodlo_id: id,
  numer: String(id),
  klient: { email: 'j@k.pl' },
  dostawa: {},
  metoda_wysylki: 'dpd',
  kwota_pobrania: null,
  chce_fakture: 0,
  nip: null,
  kwota_brutto: '36.85',
  koszt_dostawy_brutto: '0.00',
  status_woo: 'processing',
  oplacone_at: null,
  anulowane: 0,
  utworzone_at: '2026-10-26T11:10:09Z',
  pozycje: [],
  ...nad,
});

let db;
beforeEach(() => {
  // Z migracjami modułu zamówień — kolejka odesłań ma własną tabelę.
  db = openOmsDb(':memory:', {
    moduly: [modulRdzen, { nazwa: 'zamowienia', migracje: createModulZamowienia().migracje }],
  });
});

const zAllegro = (zrodlo = 'afd93fe0-0000-0000-0000-000000000001', nad = {}) => {
  const id = zapiszZamowienie(
    db,
    'allegro_swietlik',
    zmapowane(zrodlo, {
      zrodlo_id: zrodlo,
      metoda_wysylki: 'allegro_paczkomat',
      status_woo: 'READY_FOR_PROCESSING',
      ...nad,
    }),
    {},
  );
  db.prepare('UPDATE zamowienia SET wyslane_at = ? WHERE id = ?').run('2026-10-26T12:12:40Z', id);
  return id;
};
const anulowane = () => Object.assign(new Error('api.allegro.pl: żądanie anulowane'), { name: 'AbortError' });

// Zegar ponawiania nie wysyła sam — wkłada kandydatów do kolejki odesłań (tylko nowe wiersze), a wysyła
// usługa wysyłki statusów z jej limitami na kanał. `zKolejka` składa obie usługi tak jak moduł zamówień:
// `zlec` podane funkcją, bo kolejka powstaje po usłudze odesłania.
const zKolejka = (opcje) => {
  let wysylka;
  const sync = createSyncSklep({ db, ...opcje, zlec: (...a) => wysylka.zlec(...a) });
  wysylka = createWysylkaStatusow({ db, syncSklep: sync, teraz: () => TERAZ, log: vi.fn() });
  return { sync, wysylka };
};

describe('zegar ponawia status po błędzie przejściowym', () => {
  it('PUT ucięty po 5 s → ślad; zegar zleca, kolejka wysyła i zdejmuje ślad', async () => {
    const klient = {
      pobierzStanRealizacji: vi.fn().mockResolvedValue('PROCESSING'),
      ustawStatusRealizacji: vi.fn().mockRejectedValueOnce(anulowane()).mockResolvedValue({}),
    };
    const { sync, wysylka } = zKolejka({ klienciKanalow: { allegro_swietlik: klient } });
    const id = zAllegro();
    await sync.odeslijStatus(id);
    expect(pobierzZamowienie(db, id).sync_woo_blad).toMatch(/żądanie anulowane/);

    expect(await sync.ponowPrzejsciowe({ teraz: TERAZ })).toEqual({ kandydatow: 1, zlecone: 1 });
    expect(odeslanieZamowienia(db, id)).toMatchObject({ stan: 'czeka', kto: 'automat', partia: null });
    await wysylka.przebieg();
    expect(klient.ustawStatusRealizacji).toHaveBeenLastCalledWith(expect.any(String), 'SENT');
    expect(pobierzZamowienie(db, id).sync_woo_blad).toBeNull();
    expect(odeslanieZamowienia(db, id)).toMatchObject({ stan: 'wyslane', wynik: 'SENT' });
  });

  it('odmowa (4xx) nie jest ponawiana — klient nie dostaje drugiego strzału', async () => {
    const klient = {
      pobierzStanRealizacji: vi.fn().mockResolvedValue('PROCESSING'),
      ustawStatusRealizacji: vi
        .fn()
        .mockRejectedValue(new Error('Allegro: HTTP 422 przy /order/checkout-forms/{id}/fulfillment')),
    };
    const { sync, wysylka } = zKolejka({ klienciKanalow: { allegro_swietlik: klient } });
    const id = zAllegro();
    await sync.odeslijStatus(id);
    expect(await sync.ponowPrzejsciowe({ teraz: TERAZ })).toEqual({ kandydatow: 0, zlecone: 0 });
    await wysylka.przebieg();
    expect(klient.ustawStatusRealizacji).toHaveBeenCalledTimes(1);
    expect(pobierzZamowienie(db, id).sync_woo_blad).toMatch(/422/);
    expect(odeslanieZamowienia(db, id)).toBeNull();
  });

  it(`zamówienie starsze niż ${OKNO_PONAWIANIA_STATUSU_DNI} dni zegar zostawia człowiekowi`, async () => {
    const klient = { pobierzStanRealizacji: vi.fn().mockResolvedValue('PROCESSING'), ustawStatusRealizacji: vi.fn() };
    const { sync, wysylka } = zKolejka({ klienciKanalow: { allegro_swietlik: klient } });
    const id = zAllegro('stare-1', { utworzone_at: '2026-09-01T10:00:00Z' });
    db.prepare(
      "UPDATE zamowienia SET sync_woo_blad = 'status „SENT\" nie dojechał do Allegro: api.allegro.pl: żądanie anulowane' WHERE id = ?",
    ).run(id);
    expect(await sync.ponowPrzejsciowe({ teraz: TERAZ })).toEqual({ kandydatow: 0, zlecone: 0 });
    await wysylka.przebieg();
    expect(klient.pobierzStanRealizacji).not.toHaveBeenCalled();
  });

  it('sklep Woo: „Sklep nieosiągalny … błąd sieci” też jest przejściowy i wraca', async () => {
    const sklep = {
      ustawStatus: vi
        .fn()
        .mockRejectedValueOnce(new Error('Sklep nieosiągalny: sklep.invalid: błąd sieci'))
        .mockResolvedValue({}),
    };
    const { sync, wysylka } = zKolejka({ klienci: { pro: sklep } });
    const id = zapiszZamowienie(db, 'pro', zmapowane(90453), {});
    db.prepare('UPDATE zamowienia SET wyslane_at = ? WHERE id = ?').run('2026-10-26T12:00:00Z', id);
    await sync.odeslijStatus(id);
    expect(await sync.ponowPrzejsciowe({ teraz: TERAZ })).toEqual({ kandydatow: 1, zlecone: 1 });
    await wysylka.przebieg();
    expect(sklep.ustawStatus).toHaveBeenLastCalledWith(90453, 'completed');
    expect(pobierzZamowienie(db, id).sync_woo_blad).toBeNull();
  });

  it('zleca wszystkich kandydatów naraz jako automat, tylko nowe wiersze, i sam niczego nie wysyła', async () => {
    const klient = { pobierzStanRealizacji: vi.fn(), ustawStatusRealizacji: vi.fn() };
    const zlec = vi.fn(() => ({ partia: null, zlecone: 1 }));
    const sync = createSyncSklep({ db, klienciKanalow: { allegro_swietlik: klient }, zlec });
    const przejsciowy =
      'status „SENT" nie dojechał do Allegro: Allegro: HTTP 429 przy /order/checkout-forms/{id}/fulfillment';
    const a = zAllegro('afd93fe0-0000-0000-0000-00000000000a');
    const b = zAllegro('afd93fe0-0000-0000-0000-00000000000b');
    const odmowa = zAllegro('afd93fe0-0000-0000-0000-00000000000c');
    db.prepare('UPDATE zamowienia SET sync_woo_blad = ? WHERE id IN (?, ?)').run(przejsciowy, a, b);
    db.prepare("UPDATE zamowienia SET sync_woo_blad = 'Allegro: HTTP 422 przy /order' WHERE id = ?").run(odmowa);

    expect(await sync.ponowPrzejsciowe({ teraz: TERAZ })).toEqual({ kandydatow: 2, zlecone: 1 });
    expect(zlec).toHaveBeenCalledTimes(1);
    expect(zlec).toHaveBeenCalledWith([a, b], { kto: 'automat', tylkoNowe: true });
    expect(klient.pobierzStanRealizacji).not.toHaveBeenCalled();
    expect(klient.ustawStatusRealizacji).not.toHaveBeenCalled();
  });

  it('wiersz czekający po przerwie kanału zostaje nietknięty — termin, próby i licznik zleceń', async () => {
    const klient = { pobierzStanRealizacji: vi.fn().mockResolvedValue('PROCESSING'), ustawStatusRealizacji: vi.fn() };
    const { sync, wysylka } = zKolejka({ klienciKanalow: { allegro_swietlik: klient } });
    const id = zAllegro();
    db.prepare(
      "UPDATE zamowienia SET sync_woo_blad = 'status „SENT\" nie dojechał do Allegro: Allegro: HTTP 429 przy /order' WHERE id = ?",
    ).run(id);
    zlecOdeslania(db, [id], { kto: 'operator', partia: 'partia-1', teraz: TERAZ });
    const w = odeslanieZamowienia(db, id);
    const potem = new Date(TERAZ.getTime() + 60_000);
    odlozOdeslanie(db, { id: w.id, zlecen: w.zlecen, nastepna: potem });

    expect(await sync.ponowPrzejsciowe({ teraz: TERAZ })).toEqual({ kandydatow: 1, zlecone: 0 });
    expect(odeslanieZamowienia(db, id)).toMatchObject({
      id: w.id,
      stan: 'czeka',
      kto: 'operator',
      partia: 'partia-1',
      proby: 1,
      zlecen: 1,
      nastepna_proba_at: potem.toISOString(),
    });
    await wysylka.przebieg();
    expect(klient.pobierzStanRealizacji).not.toHaveBeenCalled();
  });

  it('bez kolejki (brak `zlec`) zegar liczy kandydatów i nie wysyła niczego', async () => {
    const klient = { pobierzStanRealizacji: vi.fn().mockResolvedValue('PROCESSING'), ustawStatusRealizacji: vi.fn() };
    const sync = createSyncSklep({ db, klienciKanalow: { allegro_swietlik: klient } });
    const id = zAllegro();
    db.prepare(
      "UPDATE zamowienia SET sync_woo_blad = 'status „SENT\" nie dojechał do Allegro: api.allegro.pl: żądanie anulowane' WHERE id = ?",
    ).run(id);
    expect(await sync.ponowPrzejsciowe({ teraz: TERAZ })).toEqual({ kandydatow: 1, zlecone: 0 });
    expect(klient.pobierzStanRealizacji).not.toHaveBeenCalled();
  });

  it('kompozycja bez źródeł: zero kandydatów, a usługa odesłania mówi, że jest nieczynna', async () => {
    const zlec = vi.fn();
    const sync = createSyncSklep({ db, czynny: () => false, zlec });
    const id = zAllegro();
    db.prepare("UPDATE zamowienia SET sync_woo_blad = 'api.allegro.pl: żądanie anulowane' WHERE id = ?").run(id);
    expect(await sync.ponowPrzejsciowe({ teraz: TERAZ })).toEqual({ kandydatow: 0, zlecone: 0 });
    expect(zlec).not.toHaveBeenCalled();
    expect(sync.czynny()).toBe(false);
    expect(createSyncSklep({ db }).czynny()).toBe(true);
  });
});

describe('co jest błędem przejściowym', () => {
  it.each([
    ['status „SENT" nie dojechał do Allegro: api.allegro.pl: żądanie anulowane', true],
    ['nie udało się sprawdzić stanu w Allegro: api.allegro.pl: limit czasu', true],
    ['status „completed" nie dojechał do sklepu: Sklep nieosiągalny: swietlik.example.test: błąd sieci', true],
    ['status „completed" nie dojechał do sklepu: Sklep odpowiedział 503: brak powodu', true],
    ['status „completed" nie dojechał do sklepu: Sklep odpowiedział 429: za dużo żądań', true],
    ['status „SENT" nie dojechał do Allegro: Allegro: HTTP 429 przy /order/checkout-forms/{id}/fulfillment', true],
    ['status „completed" nie dojechał do sklepu: ERLI: limit żądań (429).', true],
    ['status „completed" nie dojechał do sklepu: Sklep odpowiedział 400: zły status', false],
    ['panel nie ma połączenia z „allegro_x" (brak konfiguracji)', false],
    ['status „SENT" nie dojechał do Allegro: Allegro: HTTP 422 przy /order/checkout-forms/{id}/fulfillment', false],
  ])('%s → %s', (opis, oczekiwane) => {
    expect(bladPrzejsciowy(opis)).toBe(oczekiwane);
  });
});

describe('zegary kolejki odesłań', () => {
  it('ponawianie loguje liczbę zleconych, a przy zerze milczy', async () => {
    const log = vi.fn();
    const ponowPrzejsciowe = vi
      .fn()
      .mockResolvedValueOnce({ kandydatow: 3, zlecone: 2 })
      .mockResolvedValueOnce({ kandydatow: 1, zlecone: 0 });
    const z = zegarPonawianiaStatusow({ sync: { ponowPrzejsciowe }, teraz: () => TERAZ, log });
    expect([z.nazwa, z.odstepMs]).toEqual(['ponawianieStatusow', 900000]);
    await z.przebieg();
    expect(ponowPrzejsciowe).toHaveBeenCalledWith({ teraz: TERAZ });
    expect(log.mock.calls).toEqual([['ponawianie statusów: 2 zamówień w kolejce do kanałów.']]);
    await z.przebieg();
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('wysyłka statusów co 2 s i zaraz po starcie: budzi kolejkę, nie czeka na jej pętlę', async () => {
    const wysylka = { budz: vi.fn(), przebieg: vi.fn(() => new Promise(() => {})) };
    const z = zegarWysylkiStatusow({ wysylka, sprzatnij: vi.fn(), teraz: () => TERAZ });
    expect({ nazwa: z.nazwa, odstepMs: z.odstepMs, naStarcie: z.naStarcie }).toEqual({
      nazwa: 'wysylkaStatusow',
      odstepMs: 2000,
      naStarcie: true,
    });
    await z.przebieg();
    expect(wysylka.budz).toHaveBeenCalledTimes(1);
    expect(wysylka.przebieg).not.toHaveBeenCalled();
  });

  it('sprząta zakończone odesłania starsze niż 7 dni, raz na godzinę', async () => {
    let t = TERAZ;
    const sprzatnij = vi.fn();
    const wysylka = { budz: vi.fn() };
    const z = zegarWysylkiStatusow({ wysylka, sprzatnij, teraz: () => t });
    await z.przebieg();
    expect(sprzatnij).toHaveBeenCalledWith({ przed: new Date(TERAZ.getTime() - 7 * 864e5) });
    t = new Date(TERAZ.getTime() + 3_599_999);
    await z.przebieg();
    expect(sprzatnij).toHaveBeenCalledTimes(1);
    t = new Date(TERAZ.getTime() + 3_600_000);
    await z.przebieg();
    expect(sprzatnij).toHaveBeenCalledTimes(2);
    expect(sprzatnij).toHaveBeenLastCalledWith({ przed: new Date(t.getTime() - 7 * 864e5) });
    expect(wysylka.budz).toHaveBeenCalledTimes(3);
  });
});

describe('moduł zamówień składa kolejkę odesłań', () => {
  const config = { auth: { user: 'operator', pass: 'atrapa' } };
  const poller = { stan: () => ({ ostatni_przebieg_at: null, ostatni_blad: null }) };
  let app;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('ponawianie modułu zleca do kolejki modułu, a kolejka wysyła przez usługę odesłania', async () => {
    const woo = { ustawStatus: vi.fn().mockResolvedValue({}) };
    app = buildOmsServer({ db, config, poller, sklepy: { pro: woo } });
    await app.ready();
    const id = zapiszZamowienie(db, 'pro', zmapowane(90460), {});
    db.prepare('UPDATE zamowienia SET wyslane_at = ?, sync_woo_blad = ? WHERE id = ?').run(
      '2026-10-26T12:00:00Z',
      'status „completed" nie dojechał do sklepu: Sklep odpowiedział 503: brak powodu',
      id,
    );
    const sync = await app.usluga('zamowienia', 'syncSklep');
    expect(sync.czynny()).toBe(true);
    expect(await sync.ponowPrzejsciowe({ teraz: TERAZ })).toEqual({ kandydatow: 1, zlecone: 1 });
    await (await app.usluga('zamowienia', 'wysylkaStatusow')).przebieg();
    expect(woo.ustawStatus).toHaveBeenCalledWith(90460, 'completed');
    expect(odeslanieZamowienia(db, id)).toMatchObject({ stan: 'wyslane', kto: 'automat', wynik: 'completed' });
    expect(pobierzZamowienie(db, id).sync_woo_blad).toBeNull();
  });

  it('kolejka sięga po odesłanie z rejestru usług; zamknięcie czeka na wysyłkę w locie i zatrzymuje kolejkę', async () => {
    let zwolnij;
    const odeslijStatus = vi.fn(
      () =>
        new Promise((r) => {
          zwolnij = () => r({ wyslany: 'completed' });
        }),
    );
    app = buildOmsServer({ db, config, poller, syncSklep: { odeslijStatus } });
    await app.ready();
    const wysylka = await app.usluga('zamowienia', 'wysylkaStatusow');
    const id = zapiszZamowienie(db, 'pro', zmapowane(90461), {});
    const drugie = zapiszZamowienie(db, 'pro', zmapowane(90462), {});
    expect(wysylka.zlec([id], { kto: 'operator' })).toEqual({ partia: null, zlecone: 1 });
    expect(odeslijStatus).toHaveBeenCalledWith(id);

    let zamknieta = false;
    const zamkniecie = app.close().then(() => {
      zamknieta = true;
    });
    app = undefined;
    await new Promise((r) => setTimeout(r, 30));
    expect(zamknieta).toBe(false);
    zwolnij();
    await zamkniecie;
    expect(odeslanieZamowienia(db, id)).toMatchObject({ stan: 'wyslane', wynik: 'completed' });

    wysylka.zlec([drugie], { kto: 'operator' });
    await wysylka.przebieg();
    expect(odeslijStatus).toHaveBeenCalledTimes(1);
    expect(odeslanieZamowienia(db, drugie)).toMatchObject({ stan: 'czeka' });
  });

  it('podmieniona usługa odesłania bez źródeł (`czynny` = false) — kolejka nic nie wstawia', async () => {
    const odeslijStatus = vi.fn();
    app = buildOmsServer({ db, config, poller, syncSklep: { odeslijStatus, czynny: () => false } });
    await app.ready();
    const id = zapiszZamowienie(db, 'pro', zmapowane(90463), {});
    expect((await app.usluga('zamowienia', 'wysylkaStatusow')).zlec([id], { kto: 'operator' })).toBeNull();
    expect(odeslanieZamowienia(db, id)).toBeNull();
    expect(odeslijStatus).not.toHaveBeenCalled();
  });
});
