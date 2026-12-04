import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zapiszWatek, dowody } from '../../../src/oms/db/allegro-watki.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';

// ZAKLADKA /wiadomosci — lista watkow Centrum wiadomosci Allegro z obu kont.
//
// ⚠️ EKRAN CZYTA WYLACZNIE LUSTRO i nigdy nie dzwoni do Allegro (ta sama zasada, co przy
// /kampania). Wiadomość trafia do Allegro dopiero w przebiegu wysyłki.
//
// Wzorzec z tests/moduly/wysylka/web-przesylki.test.js: `buildOmsServer` wprost, KAZDE zadanie
// z naglowkiem Basic Auth.
// ⚠️ `origin` JEST OBOWIAZKOWY przy POST — OMS ma ochrone CSRF sprawdzajaca zgodnosc `Origin`
// z `Host` i odrzuca 403 KAZDE zadanie zapisujace bez tego naglowka. Bez niego test odpowiedzi
// wyglada na „trasa nie dziala", a naprawde nie doszedl nawet do trasy.
const AUTH = {
  authorization: `Basic ${Buffer.from('adam:x').toString('base64')}`,
  origin: 'http://localhost',
};
const CONFIG = { auth: { user: 'adam', pass: 'x' }, klienciZbiorczy: [] };

let db;
let app;
let wyslane;
const wejdz = (opcje) => app.inject({ ...opcje, headers: AUTH });

const watek = (nadpisz = {}) => ({
  kanal: 'allegro_swietlik',
  threadId: 't1',
  interlocutorLogin: 'kupujacy_jan',
  lastMessageDateTime: '2026-08-28T20:00:00Z',
  typ: 'COMMON',
  przeczytany: 0,
  ostatniaOdKupujacego: 1,
  ostatniaTresc: 'Czy jest większy rozmiar?',
  pobranyAt: '2026-08-28T20:01:00Z',
  ...nadpisz,
});

function serwer(wyslijImpl) {
  return buildOmsServer({
    db,
    config: CONFIG,
    klienciWiadomosci: {
      allegro_swietlik: {
        wyslijWiadomosc:
          wyslijImpl ??
          (async (id, tekst) => {
            wyslane.push({ id, tekst });
            return { id: 'm1' };
          }),
      },
    },
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  db = openOmsDb(':memory:');
  wyslane = [];
  app = serwer();
  zapiszWatek(db, watek());
});

afterEach(async () => {
  await app.close();
  db.close();
  vi.useRealTimers();
});

async function poTerminie() {
  vi.setSystemTime(new Date(Date.now() + 3_000));
  await (await app.usluga('wiadomosci', 'wysylkaOdroczona')).przebieg();
}

describe('zakładka /wiadomosci', () => {
  it('odpowiedź z panelu zapisuje dowód „reczna” i wysyła po terminie', async () => {
    const r = await wejdz({
      method: 'POST',
      url: '/wiadomosci/allegro_swietlik/t1/odpowiedz',
      payload: { tresc: 'Dzień dobry, tak — robimy na wymiar.' },
    });
    expect(r.statusCode).toBe(302);
    expect(wyslane).toHaveLength(0);
    await poTerminie();
    expect(wyslane).toHaveLength(1);
    const [d] = dowody(db, 'allegro_swietlik', 't1');
    expect(d.rodzaj).toBe('reczna');
    expect(d.wyslany_at).toBeTruthy();
  });

  it('odmawia odpowiedzi w wątku spornym, nawet gdy ktoś trafi adresem', async () => {
    zapiszWatek(db, watek({ threadId: 'spor', typ: 'POST_PURCHASE_ISSUE' }));
    const r = await wejdz({
      method: 'POST',
      url: '/wiadomosci/allegro_swietlik/spor/odpowiedz',
      payload: { tresc: 'cos' },
    });
    expect(wyslane).toEqual([]);
    expect(r.statusCode).toBe(400);
  });

  it('nieudana wysyłka zostawia błąd i NIE udaje sukcesu', async () => {
    await app.close();
    app = serwer(async () => {
      throw new Error('Allegro: HTTP 500 przy /messaging');
    });
    const r = await wejdz({
      method: 'POST',
      url: '/wiadomosci/allegro_swietlik/t1/odpowiedz',
      payload: { tresc: 'cos' },
    });
    expect(r.statusCode).toBe(302);
    await poTerminie();
    const wynik = await wejdz({ url: r.headers.location });
    expect(wynik.statusCode).toBe(502);
    expect(wynik.body).toContain('Brak potwierdzenia wysłania');
    expect(dowody(db, 'allegro_swietlik', 't1')[0].blad).toContain('HTTP 500');
    expect(dowody(db, 'allegro_swietlik', 't1')[0].wyslany_at).toBe(null);
  });
});

// ⚠️⚠️ RECZNE „ZALATWIONE" — „sa stare wiadomosci gdzie
// klient napisal na koniec «Dziekuje» - temat zamkniety". Panel nie ma jak odroznic
// podziekowania od pytania, wiec te jedna rzecz musi mu powiedziec czlowiek.
//
// ⚠️ TO NIE JEST NADPISANIE WYLICZONEGO STANU, tylko KOLEJNY FAKT z data. Zapisujemy date
// ostatniej wiadomosci Z CHWILI KLIKNIECIA, wiec nowa wiadomosc kupujacego otwiera watek
// z powrotem SAMA. Przelacznik bez daty uciszalby go na zawsze.
describe('POST /wiadomosci/:kanal/:threadId/zamknij', () => {
  it('⚠️ NIE wysyła niczego do Allegro — to zmiana WYLACZNIE u nas', async () => {
    zapiszWatek(db, watek());

    await wejdz({ method: 'POST', url: '/wiadomosci/allegro_swietlik/t1/zamknij' });

    // Kupujacy nie ma prawa dostac wiadomosci dlatego, ze ktos posprzatal sobie kolejke.
    expect(wyslane).toEqual([]);
    expect(dowody(db, 'allegro_swietlik', 't1')).toEqual([]);
  });

  it('nieznany wątek daje 404, a nie ciche przekierowanie', async () => {
    const odp = await wejdz({ method: 'POST', url: '/wiadomosci/allegro_swietlik/nie_ma/zamknij' });
    expect(odp.statusCode).toBe(404);
  });

  it('wątek BEZ daty ostatniej wiadomości nie da się zamknąć — nie ma czego zakotwiczyć', async () => {
    // Bez daty zamkniecie nie mialoby zakresu, wiec albo uciszaloby watek na zawsze,
    // albo nie robiloby nic. Odmowa jest uczciwsza niz jedno i drugie.
    zapiszWatek(db, watek({ lastMessageDateTime: null }));

    const odp = await wejdz({ method: 'POST', url: '/wiadomosci/allegro_swietlik/t1/zamknij' });
    expect(odp.statusCode).toBe(409);
  });
});
