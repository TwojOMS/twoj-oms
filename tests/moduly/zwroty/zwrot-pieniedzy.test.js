import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { modulyDla } from '../../../src/moduly/lista.ts';
import { ENV_DEMO } from '../../../scripts/demo-dane.mjs';
import { zapiszZamowienie } from '../../../src/oms/db/zamowienia.js';
import { dodajZwrot, usunZwrot, zwrot as zwrotZBazy, zapiszRecznyNumerKorekty } from '../../../src/oms/db/zwroty.js';
import { MODUL_ALLEGRO } from '../../../src/domena/modul-allegro.ts';
import {
  createZwrotyPieniedzy,
  wstawZlecenie,
  WIEK_OSIEROCENIA_MS,
} from '../../../src/moduly/zwroty/services/zwrot-pieniedzy.js';
import { createPollerZwrotow } from '../../../src/moduly/zwroty/services/poller-zwrotow.js';

// Zwrot pieniędzy przez Allegro: rezerwacja i zwrot w jednej transakcji, jedna próba wysyłki z limitem czasu,
// wynik nieznany zamiast zgadywania, „Sprawdź" z tym samym identyfikatorem zlecenia, ponowne zlecenie tylko po
// zleceniu zamkniętym bez pieniędzy i odczyt wyniku w pollerze. Klient kanału to atrapa — zero sieci.

const KANAL = 'allegro_polcien';
const ORDER_ID = '11111111-aaaa-4000-8000-000000000005';
const PAYMENT_ID = '22222222-bbbb-4000-8000-000000000005';
const LINIA = '44444444-dddd-4000-8000-000000000005';
const UUID = (n) => `33333333-cccc-4000-8000-00000000000${n}`;
const TERAZ = new Date('2026-12-09T09:30:00.000Z');

const surowe = (zmiany = {}) => ({
  id: ORDER_ID,
  payment: { id: PAYMENT_ID, type: 'ONLINE', paidAmount: { amount: '69.69', currency: 'PLN' } },
  delivery: { cost: { amount: '12.99', currency: 'PLN' } },
  lineItems: [
    {
      id: LINIA,
      offer: { id: '9000000005', name: 'Oprawka E27 ceramiczna' },
      quantity: 3,
      price: { amount: '18.90', currency: 'PLN' },
    },
  ],
  ...zmiany,
});

const zamowienie = (zrodloId) => ({
  zrodlo_id: zrodloId,
  numer: String(zrodloId).slice(0, 8),
  klient: { email: 'kupujacy@example.test' },
  dostawa: { city: 'Lublin' },
  metoda_wysylki: 'dpd',
  kwota_pobrania: null,
  chce_fakture: 0,
  nip: null,
  kwota_brutto: '69.69',
  koszt_dostawy_brutto: '12.99',
  status_woo: 'processing',
  oplacone_at: '2026-11-17T12:57:01.000Z',
  anulowane: 0,
  utworzone_at: '2026-11-17T12:56:42.000Z',
  pozycje: [
    { zrodlo_id: LINIA, nazwa: 'Oprawka E27 ceramiczna', sku: null, ilosc: 3, cena_brutto: '18.90', vat: '23' },
  ],
});

const POZYCJA = { klucz_pozycji: `s${LINIA}`, nazwa: 'Oprawka E27 ceramiczna', ilosc: 1, kwota: '18.90' };
// Data z formularza celowo inna niż dziś: zwrot przez Allegro zapisuje dzień zlecenia.
const DANE = { data: '2026-11-30', kwota: '18.90', kwotaDostawy: '12.99', powod: 'Nie podoba się', pozycje: [POZYCJA] };

/** Atrapa klienta kanału: zapamiętuje ładunki zleceń i odczyty; zachowanie każdej metody do podmiany. */
function atrapaKlienta({
  zlec = async (l) => ({ id: 'refund-1', status: 'NEW', commandId: l.commandId }),
  lista = async () => [],
  jeden = async (id) => ({ id, status: 'SUCCESS' }),
} = {}) {
  const k = {
    zlecenia: [],
    odczytyListy: [],
    odczyty: [],
    async zlecZwrotPieniedzy(ladunek) {
      k.zlecenia.push(structuredClone(ladunek));
      return zlec(ladunek, k.zlecenia.length);
    },
    async pobierzZwrotyPieniedzyZamowienia(orderId) {
      k.odczytyListy.push(orderId);
      return lista(orderId);
    },
    async pobierzZwrotPieniedzy(id) {
      k.odczyty.push(id);
      return jeden(id);
    },
  };
  return k;
}

const blad = (status, message) => Object.assign(new Error(message), status == null ? {} : { status });

let db;
let zamId;
let teraz;
beforeEach(() => {
  db = openOmsDb(':memory:', { moduly: modulyDla(ENV_DEMO) });
  // Kilka zamówień przed właściwym, żeby identyfikatory zamówień, zwrotów i zleceń się nie pokrywały.
  for (let i = 0; i < 3; i += 1) zapiszZamowienie(db, 'pro', zamowienie(`obce-${i}`), {});
  zamId = zapiszZamowienie(db, KANAL, zamowienie(ORDER_ID), surowe());
  teraz = TERAZ;
});
afterEach(() => {
  if (db.isOpen) db.close();
});

const serwis = (o = {}) => createZwrotyPieniedzy({ db, teraz: () => teraz, ...o });
const zlecenia = () => db.prepare('SELECT * FROM zwroty_pieniedzy ORDER BY id').all();
const zwroty = () => db.prepare('SELECT * FROM zwroty WHERE zamowienie_id = ? ORDER BY id').all(zamId);
const wpisy = () =>
  db.prepare("SELECT * FROM log WHERE zamowienie_id = ? AND akcja = 'zwrot.pieniadze.allegro' ORDER BY id").all(zamId);

const zlec = (s, klient, o = {}) =>
  s.zlec({
    zamowienieId: zamId,
    klient,
    zwrotPieniedzy: MODUL_ALLEGRO.umiejetnosci.zwrotPieniedzy,
    zgoda: true,
    dane: DANE,
    commandId: UUID(1),
    kto: 'anna',
    ...o,
  });

function dodajZgloszenie(status = 'doreczony') {
  return Number(
    db
      .prepare(
        `INSERT INTO zwroty_kanalu (kanal, zewnetrzne_id, zamowienie_id, zewnetrzne_zamowienie_id, status_kanalu, status,
           utworzono_w_kanale_at, pozycje_json, pobrano_at, aktualizacja_at)
         VALUES (?, 'zw-1', ?, ?, 'DELIVERED', ?, '2026-12-01T09:00:00Z', '[]', '2026-12-01T09:15:00Z',
           '2026-12-01T09:15:00Z')`,
      )
      .run(KANAL, zamId, ORDER_ID, status).lastInsertRowid,
  );
}

describe('zapis i wysyłka zlecenia', () => {
  it('zapisuje zwrot z dzisiejszą datą, rezerwację i wynik; wysyła ładunek z tym samym commandId', async () => {
    const klient = atrapaKlienta();
    const { zlecenie, nowe } = await zlec(serwis(), klient);
    expect(nowe).toBe(true);
    expect(klient.odczytyListy).toEqual([ORDER_ID]);
    expect(klient.zlecenia).toEqual([
      {
        payment: { id: PAYMENT_ID },
        order: { id: ORDER_ID },
        commandId: UUID(1),
        reason: 'REFUND',
        lineItems: [{ id: LINIA, type: 'QUANTITY', quantity: 1 }],
        delivery: { value: { amount: '12.99', currency: 'PLN' } },
      },
    ]);
    expect(zwroty()).toHaveLength(1);
    expect(zwroty()[0]).toMatchObject({ data: '2026-12-09', kwota: '18.90', kwota_dostawy: '12.99' });
    expect(zlecenie).toMatchObject({
      zwrot_id: zwroty()[0].id,
      kanal: KANAL,
      payment_id: PAYMENT_ID,
      order_id: ORDER_ID,
      command_id: UUID(1),
      kwota_gr: 3189,
      powod: 'REFUND',
      status: 'NEW',
      allegro_id: 'refund-1',
      zlecono_at: TERAZ.toISOString(),
      zakonczono_at: null,
      kto: 'anna',
    });
    expect(JSON.parse(zlecenie.ladunek_json)).toEqual(klient.zlecenia[0]);
    expect(wpisy()).toHaveLength(1);
    expect(wpisy()[0].wynik).toContain('31.89 zł');
    expect(wpisy()[0].wynik).toContain('Zlecony');
    expect(wpisy()[0].wynik).toContain('anna');
  });

  it('od razu SUCCESS → pieniądze oddane z dniem zlecenia', async () => {
    const klient = atrapaKlienta({ zlec: async () => ({ id: 'refund-1', status: 'SUCCESS' }) });
    const { zlecenie } = await zlec(serwis(), klient);
    expect(zlecenie.status).toBe('SUCCESS');
    expect(zlecenie.zakonczono_at).toBe(TERAZ.toISOString());
    expect(zwroty()[0].pieniadze_oddane_at).toBe(TERAZ.toISOString());
  });

  it('zgłoszenie dostaje powiązanie ze zwrotem w tej samej transakcji', async () => {
    const zgloszenieId = dodajZgloszenie();
    await zlec(serwis(), atrapaKlienta(), { zgloszenieId });
    expect(db.prepare('SELECT zwrot_id FROM zwroty_kanalu WHERE id = ?').get(zgloszenieId).zwrot_id).toBe(
      zwroty()[0].id,
    );
  });

  it('limit czasu → wynik nieznany, zwrot zostaje, płatność zablokowana dla nowego zlecenia', async () => {
    const klient = atrapaKlienta({ zlec: () => new Promise(() => {}) });
    const s = serwis({ limitWysylkiMs: 20 });
    const { zlecenie } = await zlec(s, klient);
    expect(zlecenie.status).toBe('wynik_nieznany');
    expect(zlecenie.allegro_id).toBeNull();
    expect(zwroty()).toHaveLength(1);
    await expect(
      zlec(s, klient, { commandId: UUID(2), dane: { ...DANE, kwotaDostawy: null, kwota: '18.90' } }),
    ).rejects.toThrow('Zwrot pieniędzy tej płatności jest w toku');
    expect(klient.zlecenia).toHaveLength(1);
    expect(zwroty()).toHaveLength(1);
  });

  it('nieznany status w odpowiedzi → wynik nieznany z id Allegro; płatność zablokowana, „Sprawdź" z tym samym commandId', async () => {
    const klient = atrapaKlienta({ zlec: async () => ({ id: 'refund-1', status: 'PROCESSING_X' }) });
    const s = serwis();
    const { zlecenie } = await zlec(s, klient);
    expect(zlecenie).toMatchObject({
      status: 'wynik_nieznany',
      allegro_id: 'refund-1',
      komunikat: 'Allegro nie potwierdziło zlecenia',
      zakonczono_at: null,
    });
    await expect(
      zlec(s, klient, { commandId: UUID(2), dane: { ...DANE, kwotaDostawy: null, kwota: '18.90' } }),
    ).rejects.toThrow('Zwrot pieniędzy tej płatności jest w toku');
    expect(klient.zlecenia).toHaveLength(1);
    expect(zwroty()).toHaveLength(1);

    const drugi = atrapaKlienta();
    const po = await s.sprawdz({ zamowienieId: zamId, klient: drugi, zlecenieId: zlecenie.id, kto: 'anna' });
    expect(drugi.zlecenia).toEqual(klient.zlecenia);
    expect(drugi.zlecenia[0].commandId).toBe(UUID(1));
    expect(po).toMatchObject({ id: zlecenie.id, status: 'NEW', allegro_id: 'refund-1', komunikat: null });
  });

  it('limit wysyłki domyślnie 30 s', async () => {
    vi.useFakeTimers();
    try {
      const klient = atrapaKlienta({ zlec: () => new Promise(() => {}) });
      const wynik = zlec(serwis(), klient);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(zlecenia()[0].status).toBe('wyslany');
      await vi.advanceTimersByTimeAsync(1);
      expect((await wynik).zlecenie.status).toBe('wynik_nieznany');
    } finally {
      vi.useRealTimers();
    }
  });

  it('422 → odrzucony z komunikatem kanału, zwrot zostaje', async () => {
    const klient = atrapaKlienta({
      zlec: async () => {
        throw blad(422, 'Allegro 422: Nie można zwrócić więcej sztuk niż zakupiono.');
      },
    });
    const { zlecenie } = await zlec(serwis(), klient);
    expect(zlecenie).toMatchObject({
      status: 'odrzucony',
      komunikat: 'Allegro 422: Nie można zwrócić więcej sztuk niż zakupiono.',
    });
    expect(zwroty()).toHaveLength(1);
    expect(wpisy()[0].wynik).toContain('Odrzucony przez Allegro');
  });

  it.each([
    ['5xx', blad(503, 'Allegro 503')],
    ['bez statusu (zerwane połączenie)', blad(null, 'fetch failed')],
    ['408', blad(408, 'Allegro 408')],
    // 4xx bez oceny zlecenia (token, uprawnienia, konflikt, limit zapytań) nie mówi, czy pieniądze wyszły.
    ['401', blad(401, 'Allegro 401')],
    ['403', blad(403, 'Allegro 403')],
    ['404', blad(404, 'Allegro 404')],
    ['409', blad(409, 'Allegro 409')],
    ['429', blad(429, 'Allegro 429')],
  ])('%s → wynik nieznany', async (_opis, e) => {
    const klient = atrapaKlienta({
      zlec: async () => {
        throw e;
      },
    });
    const { zlecenie } = await zlec(serwis(), klient);
    expect(zlecenie.status).toBe('wynik_nieznany');
  });

  it('podwójne kliknięcie tym samym commandId → jedna wysyłka, jeden zwrot, ten sam wiersz', async () => {
    const klient = atrapaKlienta();
    const s = serwis();
    const [a, b] = await Promise.all([zlec(s, klient), zlec(s, klient)]);
    expect(klient.zlecenia).toHaveLength(1);
    expect(zwroty()).toHaveLength(1);
    expect(zlecenia()).toHaveLength(1);
    expect([a.nowe, b.nowe].sort()).toEqual([false, true]);
    expect(a.zlecenie.id).toBe(b.zlecenie.id);
    // Trzecie kliknięcie po zakończeniu też niczego nie wysyła.
    const c = await zlec(s, klient);
    expect(c.nowe).toBe(false);
    expect(klient.zlecenia).toHaveLength(1);
  });

  it('dwa różne commandId naraz → drugie odrzucone, bez drugiego zwrotu', async () => {
    const klient = atrapaKlienta();
    const s = serwis();
    const wyniki = await Promise.allSettled([zlec(s, klient), zlec(s, klient, { commandId: UUID(2) })]);
    expect(wyniki.map((w) => w.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(wyniki.find((w) => w.status === 'rejected').reason.message).toBe(
      'Zwrot pieniędzy tej płatności jest w toku',
    );
    expect(klient.zlecenia).toHaveLength(1);
    expect(zwroty()).toHaveLength(1);
  });

  it('baza sama nie przyjmie drugiego zlecenia w toku tej płatności', () => {
    const w = dodajZwrot(db, zamId, { data: '2026-12-09', kwota: '18.90', pozycje: [POZYCJA] });
    const wiersz = (commandId) => ({
      zwrot_id: w.id,
      kanal: KANAL,
      payment_id: PAYMENT_ID,
      order_id: ORDER_ID,
      command_id: commandId,
      ladunek_json: '{}',
      kwota_gr: 100,
      powod: 'REFUND',
      zlecono_at: TERAZ.toISOString(),
      kto: 'anna',
    });
    expect(wstawZlecenie(db, wiersz(UUID(1)))).not.toBeNull();
    expect(wstawZlecenie(db, wiersz(UUID(2)))).toBeNull();
    db.prepare("UPDATE zwroty_pieniedzy SET status = 'CANCELED'").run();
    expect(wstawZlecenie(db, wiersz(UUID(3)))).not.toBeNull();
  });

  it('sufit: zwrot z Allegro spoza OMS zmniejsza pozostałą wpłatę → odmowa bez wysyłki i bez zapisu', async () => {
    const klient = atrapaKlienta({
      lista: async () => [{ id: 'refund-obcy', status: 'SUCCESS', totalValue: { amount: '40.00', currency: 'PLN' } }],
    });
    await expect(zlec(serwis(), klient)).rejects.toThrow('Kwota większa niż pozostała wpłata');
    expect(klient.zlecenia).toEqual([]);
    expect(zwroty()).toEqual([]);
    expect(zlecenia()).toEqual([]);
  });

  it('sufit: wcześniejsze zlecenie OMS tej płatności się liczy', async () => {
    const klient = atrapaKlienta({ zlec: async (l, n) => ({ id: `refund-${n}`, status: 'SUCCESS' }) });
    const s = serwis();
    await zlec(s, klient);
    // 69,69 − 31,89 = 37,80: druga sztuka z dostawą (31,89) się mieści, trzecia z dostawą — już nie.
    // Data zwrotu to dzień zlecenia — kolejne zlecenia w kolejnych dniach, żeby nie były bliźniakami.
    teraz = new Date('2026-12-10T09:30:00.000Z');
    await zlec(s, klient, { commandId: UUID(2) });
    teraz = new Date('2026-12-11T09:30:00.000Z');
    await expect(zlec(s, klient, { commandId: UUID(3) })).rejects.toThrow('Kwota większa niż pozostała wpłata');
    expect(klient.zlecenia).toHaveLength(2);
  });

  it('nieudany odczyt zwrotów z Allegro → odmowa bez wysyłki', async () => {
    const klient = atrapaKlienta({
      lista: async () => {
        throw new Error('Allegro 503');
      },
    });
    await expect(zlec(serwis(), klient)).rejects.toThrow('Nie udało się odczytać zwrotów pieniędzy z Allegro');
    expect(klient.zlecenia).toEqual([]);
    expect(zwroty()).toEqual([]);
  });

  it('odczyt zwrotów z Allegro ma limit 5 s', async () => {
    vi.useFakeTimers();
    try {
      const klient = atrapaKlienta({ lista: () => new Promise(() => {}) });
      const wynik = zlec(serwis(), klient).catch((e) => e);
      await vi.advanceTimersByTimeAsync(5000);
      expect((await wynik).message).toBe('Nie udało się odczytać zwrotów pieniędzy z Allegro');
      expect(klient.zlecenia).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['zgłoszenie z oddanymi pieniędzmi', () => ({ zgloszenieId: dodajZgloszenie('pieniadze_oddane') })],
    ['konto bez zgody', () => ({ zgoda: false })],
    ['kanał bez zwrotu pieniędzy', () => ({ zwrotPieniedzy: false })],
    ['zły commandId', () => ({ commandId: 'nie-uuid' })],
  ])('%s → odmowa bez wysyłki i bez zapisu', async (_opis, zmiany) => {
    const klient = atrapaKlienta();
    await expect(zlec(serwis(), klient, zmiany())).rejects.toThrow();
    expect(klient.zlecenia).toEqual([]);
    expect(zwroty()).toEqual([]);
  });

  it('pobranie → odmowa bez wysyłki', async () => {
    db.prepare('UPDATE zamowienia SET surowe_json = ? WHERE id = ?').run(
      JSON.stringify(surowe({ payment: { id: PAYMENT_ID, type: 'CASH_ON_DELIVERY', paidAmount: null } })),
      zamId,
    );
    const klient = atrapaKlienta();
    await expect(zlec(serwis(), klient)).rejects.toThrow('tylko dla płatności online');
    expect(klient.zlecenia).toEqual([]);
  });
});

describe('osierocone rezerwacje', () => {
  async function zawieszone(status) {
    const klient = atrapaKlienta({ zlec: () => new Promise(() => {}) });
    // Wysyłka trwa (proces „padł" przed odpowiedzią) — wiersz zostaje w statusie przejściowym.
    zlec(serwis({ limitWysylkiMs: 10 ** 9 }), klient);
    await vi.waitFor(() => expect(zlecenia()[0]?.status).toBe('wyslany'));
    if (status !== 'wyslany') db.prepare('UPDATE zwroty_pieniedzy SET status = ?, wyslano_at = NULL').run(status);
    return zlecenia()[0];
  }

  it.each([['zarezerwowany'], ['wyslany']])(
    '%s starszy niż 2 min → wynik nieznany przy odczycie ekranu',
    async (status) => {
      const w = await zawieszone(status);
      teraz = new Date(TERAZ.getTime() + WIEK_OSIEROCENIA_MS - 1);
      expect(serwis().zleceniaZwrotu(zamId, w.zwrot_id)[0].status).toBe(status);
      teraz = new Date(TERAZ.getTime() + WIEK_OSIEROCENIA_MS + 1);
      const [po] = serwis().zleceniaZwrotu(zamId, w.zwrot_id);
      expect(po.status).toBe('wynik_nieznany');
      expect(po.opis).toBe('Wynik nieznany');
    },
  );

  it('poller przestawia osierocone niezależnie od kanału', async () => {
    await zawieszone('zarezerwowany');
    teraz = new Date(TERAZ.getTime() + 3 * 60 * 1000);
    await createPollerZwrotow({ db, klienci: {}, teraz: () => teraz }).przebieg();
    expect(zlecenia()[0].status).toBe('wynik_nieznany');
  });

  it('zleceniaZwrotu nie pokazuje zleceń zwrotu innego zamówienia', async () => {
    const w = await zawieszone('wyslany');
    expect(serwis().zleceniaZwrotu(zamId + 1, w.zwrot_id)).toEqual([]);
  });
});

describe('„Sprawdź" przy wyniku nieznanym', () => {
  async function nieznany() {
    const s = serwis({ limitWysylkiMs: 20 });
    const pierwszy = atrapaKlienta({ zlec: () => new Promise(() => {}) });
    const { zlecenie } = await zlec(s, pierwszy);
    expect(zlecenie.status).toBe('wynik_nieznany');
    return { zlecenie, pierwszy };
  }

  it('ponawia POST z tym samym commandId i tym samym ładunkiem', async () => {
    const { zlecenie, pierwszy } = await nieznany();
    const klient = atrapaKlienta();
    teraz = new Date(TERAZ.getTime() + 60 * 60 * 1000);
    const po = await serwis().sprawdz({ zamowienieId: zamId, klient, zlecenieId: zlecenie.id, kto: 'anna' });
    expect(klient.zlecenia).toEqual(pierwszy.zlecenia);
    expect(klient.zlecenia[0].commandId).toBe(UUID(1));
    expect(po).toMatchObject({ id: zlecenie.id, status: 'NEW', allegro_id: 'refund-1', command_id: UUID(1) });
    expect(po.zlecono_at).toBe(TERAZ.toISOString());
    expect(zlecenia()).toHaveLength(1);
    expect(zwroty()).toHaveLength(1);
  });

  it('przy statusie innym niż wynik nieznany nic nie wysyła', async () => {
    const { zlecenie } = await zlec(serwis(), atrapaKlienta());
    const klient = atrapaKlienta();
    const po = await serwis().sprawdz({ zamowienieId: zamId, klient, zlecenieId: zlecenie.id, kto: 'anna' });
    expect(klient.zlecenia).toEqual([]);
    expect(po.status).toBe('NEW');
  });

  it('zlecenie innego zamówienia → odmowa', async () => {
    const { zlecenie } = await nieznany();
    const klient = atrapaKlienta();
    await expect(
      serwis().sprawdz({ zamowienieId: zamId - 1, klient, zlecenieId: zlecenie.id, kto: 'anna' }),
    ).rejects.toThrow();
    expect(klient.zlecenia).toEqual([]);
  });

  it('ponowna niepewność zostawia wynik nieznany', async () => {
    const { zlecenie } = await nieznany();
    const klient = atrapaKlienta({
      zlec: async () => {
        throw blad(502, 'Allegro 502');
      },
    });
    const po = await serwis().sprawdz({ zamowienieId: zamId, klient, zlecenieId: zlecenie.id, kto: 'anna' });
    expect(po.status).toBe('wynik_nieznany');
  });

  it.each([[401], [403], [409], [429]])(
    '%s przy powtórce → nadal wynik nieznany; „Zleć ponownie" odmawia, płatność zablokowana',
    async (kod) => {
      // Pierwszy POST zerwany, choć Allegro przyjęło zlecenie i pokazuje je na liście zwrotów zamówienia.
      const { zlecenie } = await nieznany();
      const odmowa = atrapaKlienta({
        zlec: async () => {
          throw blad(kod, `Allegro ${kod}`);
        },
      });
      const po = await serwis().sprawdz({ zamowienieId: zamId, klient: odmowa, zlecenieId: zlecenie.id, kto: 'anna' });
      expect(po).toMatchObject({ status: 'wynik_nieznany', komunikat: `Allegro ${kod}`, zakonczono_at: null });

      const klient = atrapaKlienta({
        lista: async () => [{ id: 'refund-1', status: 'SUCCESS', totalValue: { amount: '31.89', currency: 'PLN' } }],
      });
      await expect(
        serwis().zlecPonownie({
          zamowienieId: zamId,
          klient,
          zwrotPieniedzy: true,
          zgoda: true,
          zwrotId: zlecenie.zwrot_id,
          commandId: UUID(2),
          kto: 'bartek',
        }),
      ).rejects.toThrow('Tego zlecenia nie da się powtórzyć');
      await expect(zlec(serwis(), klient, { commandId: UUID(3) })).rejects.toThrow(
        'Zwrot pieniędzy tej płatności jest w toku',
      );
      expect(klient.zlecenia).toEqual([]);
      expect(() => usunZwrot(db, zamId, zlecenie.zwrot_id)).toThrow(
        'Do tego zwrotu jest zlecenie zwrotu pieniędzy w Allegro albo przyjęcie towaru.',
      );
    },
  );

  it('422 przy powtórce → odrzucony: ten sam commandId i ładunek, więc kanał ocenił to samo zlecenie', async () => {
    const { zlecenie } = await nieznany();
    const klient = atrapaKlienta({
      zlec: async () => {
        throw blad(422, 'Allegro 422');
      },
    });
    const po = await serwis().sprawdz({ zamowienieId: zamId, klient, zlecenieId: zlecenie.id, kto: 'anna' });
    expect(po.status).toBe('odrzucony');
  });
});

describe('„Zleć ponownie"', () => {
  const DZIEN_POZNIEJ = new Date('2026-12-12T08:00:00.000Z');

  async function zamkniete(status) {
    const klient =
      status === 'odrzucony'
        ? atrapaKlienta({
            zlec: async () => {
              throw blad(422, 'Allegro 422');
            },
          })
        : atrapaKlienta();
    const { zlecenie } = await zlec(serwis(), klient);
    if (status !== 'odrzucony')
      db.prepare('UPDATE zwroty_pieniedzy SET status = ? WHERE id = ?').run(status, zlecenie.id);
    return { zlecenie, pierwszy: klient };
  }

  const ponownie = (klient, o = {}) =>
    serwis().zlecPonownie({
      zamowienieId: zamId,
      klient,
      zwrotPieniedzy: true,
      zgoda: true,
      zwrotId: zwroty()[0].id,
      commandId: UUID(2),
      kto: 'bartek',
      ...o,
    });

  it.each([['CANCELED'], ['odrzucony'], ['VALIDATE_FAILED']])(
    'po %s: nowy wiersz tego samego zwrotu, ten sam ładunek z nowym commandId, data zwrotu = dziś',
    async (status) => {
      const { zlecenie, pierwszy } = await zamkniete(status);
      teraz = DZIEN_POZNIEJ;
      const klient = atrapaKlienta({ zlec: async () => ({ id: 'refund-2', status: 'NEW' }) });
      const { zlecenie: nowe } = await ponownie(klient);
      expect(klient.zlecenia).toEqual([{ ...pierwszy.zlecenia[0], commandId: UUID(2) }]);
      expect(nowe).toMatchObject({
        zwrot_id: zlecenie.zwrot_id,
        command_id: UUID(2),
        status: 'NEW',
        kwota_gr: 3189,
        kto: 'bartek',
      });
      expect(nowe.id).not.toBe(zlecenie.id);
      expect(zwroty()).toHaveLength(1);
      expect(zwroty()[0].data).toBe('2026-12-12');
    },
  );

  it.each([['PARTIAL'], ['SUCCESS'], ['NEW'], ['wynik_nieznany']])('po %s → odmowa bez wysyłki', async (status) => {
    await zamkniete(status);
    const klient = atrapaKlienta();
    await expect(ponownie(klient)).rejects.toThrow();
    expect(klient.zlecenia).toEqual([]);
    expect(zlecenia()).toHaveLength(1);
  });

  it('zwrot z korektą → odmowa, data bez zmian', async () => {
    await zamkniete('CANCELED');
    zapiszRecznyNumerKorekty(db, zamId, zwroty()[0].id, '1/KOR/12/2026');
    teraz = DZIEN_POZNIEJ;
    const klient = atrapaKlienta();
    await expect(ponownie(klient)).rejects.toThrow('Zwrot ma już korektę');
    expect(klient.zlecenia).toEqual([]);
    expect(zwroty()[0].data).toBe('2026-12-09');
  });

  it('sufit liczony ponownie: zwrot spoza OMS w międzyczasie → odmowa', async () => {
    await zamkniete('CANCELED');
    const klient = atrapaKlienta({
      lista: async () => [{ id: 'refund-obcy', status: 'NEW', totalValue: { amount: '50.00', currency: 'PLN' } }],
    });
    await expect(ponownie(klient)).rejects.toThrow('Kwota większa niż pozostała wpłata');
    expect(klient.zlecenia).toEqual([]);
  });

  it('ten sam commandId drugi raz → istniejący wiersz, bez wysyłki', async () => {
    await zamkniete('CANCELED');
    await ponownie(atrapaKlienta());
    const klient = atrapaKlienta();
    const { nowe } = await ponownie(klient);
    expect(nowe).toBe(false);
    expect(klient.zlecenia).toEqual([]);
  });
});

describe('odczyt wyniku w pollerze', () => {
  const poller = (klient, log = () => {}) =>
    createPollerZwrotow({
      db,
      klienci: { [KANAL]: klient },
      modulKanalu: () => MODUL_ALLEGRO,
      teraz: () => teraz,
      log,
    });

  async function zlecone() {
    const { zlecenie } = await zlec(serwis(), atrapaKlienta());
    expect(zlecenie.status).toBe('NEW');
    // Poller czyta dzień później; data oddania pieniędzy ma zostać dniem zlecenia.
    teraz = new Date('2026-12-10T11:00:00.000Z');
    return zlecenie;
  }

  /** Klient pollera: zgłoszenia i rabaty puste, wynik zlecenia z podanym statusem. */
  const klientPollera = (status) => ({
    ...atrapaKlienta({ jeden: async (id) => (status == null ? null : { id, status }) }),
    async pobierzZwrotyKupujacych() {
      return { customerReturns: [], count: 0 };
    },
    async pobierzRabatyTransakcyjne() {
      return { refundClaims: [], count: 0 };
    },
  });

  it('SUCCESS → pieniądze oddane z chwilą zlecenia, zlecenie zakończone', async () => {
    const zlecenie = await zlecone();
    const klient = klientPollera('SUCCESS');
    const wynik = await poller(klient).przebieg();
    expect(wynik.bledy).toEqual([]);
    expect(klient.odczyty).toEqual(['refund-1']);
    const [w] = zlecenia();
    expect(w.status).toBe('SUCCESS');
    expect(w.zakonczono_at).toBe('2026-12-10T11:00:00.000Z');
    expect(zwroty()[0].pieniadze_oddane_at).toBe(zlecenie.zlecono_at);
    expect(wpisy().at(-1).wynik).toContain('Zwrócony');
  });

  it.each([['PARTIAL'], ['CANCELED'], ['VALIDATE_FAILED']])(
    '%s → zakończone bez oddanych pieniędzy',
    async (status) => {
      await zlecone();
      await poller(klientPollera(status)).przebieg();
      const [w] = zlecenia();
      expect(w.status).toBe(status);
      expect(w.zakonczono_at).toBe('2026-12-10T11:00:00.000Z');
      expect(zwroty()[0].pieniadze_oddane_at).toBeNull();
    },
  );

  it('status pośredni → zapisany, bez zakończenia; zlecenie czytane dalej', async () => {
    await zlecone();
    await poller(klientPollera('IN_PROGRESS')).przebieg();
    expect(zlecenia()[0]).toMatchObject({ status: 'IN_PROGRESS', zakonczono_at: null });
    const klient = klientPollera('IN_PROGRESS');
    await poller(klient).przebieg();
    expect(klient.odczyty).toEqual(['refund-1']);
  });

  it('status spoza listy albo brak zlecenia w kanale → bez zmian, wpis w logu', async () => {
    await zlecone();
    const log = vi.fn();
    await poller(klientPollera('SOME_NEW_STATUS'), log).przebieg();
    expect(zlecenia()[0].status).toBe('NEW');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('SOME_NEW_STATUS'));
    await poller(klientPollera(null), log).przebieg();
    expect(zlecenia()[0].status).toBe('NEW');
    await expect(zlec(serwis(), atrapaKlienta(), { commandId: UUID(2) })).rejects.toThrow(
      'Zwrot pieniędzy tej płatności jest w toku',
    );
  });

  it('zakończone i nieznane zlecenia nie są czytane; poller nigdy nie wysyła zlecenia', async () => {
    const zlecenie = await zlecone();
    db.prepare("UPDATE zwroty_pieniedzy SET status = 'wynik_nieznany' WHERE id = ?").run(zlecenie.id);
    const klient = klientPollera('SUCCESS');
    await poller(klient).przebieg();
    expect(klient.odczyty).toEqual([]);
    expect(klient.zlecenia).toEqual([]);
  });

  it('błąd odczytu wyniku nie zatrzymuje zgłoszeń i trafia do błędów przebiegu', async () => {
    await zlecone();
    const klient = klientPollera('SUCCESS');
    klient.pobierzZwrotPieniedzy = async () => {
      throw new Error('Allegro 403');
    };
    const wynik = await poller(klient).przebieg();
    expect(wynik.bledy).toEqual([expect.stringContaining('Allegro 403')]);
    expect(zlecenia()[0].status).toBe('NEW');
  });
});

describe('ręczne „Pieniądze oddane" przy zleceniu w toku', () => {
  it('odmowa, gdy zwrot ma zlecenie w toku; zgoda po zakończeniu bez pieniędzy', async () => {
    const { zlecenie } = await zlec(serwis(), atrapaKlienta());
    const s = serwis();
    expect(s.powodOdmowyRecznegoOddania(zlecenie.zwrot_id)).toBe('Zwrot pieniędzy tego zwrotu jest w toku');
    db.prepare("UPDATE zwroty_pieniedzy SET status = 'CANCELED'").run();
    expect(s.powodOdmowyRecznegoOddania(zlecenie.zwrot_id)).toBeNull();
  });
});

describe('usunięcie zwrotu ze zleceniem zwrotu pieniędzy', () => {
  it.each([['SUCCESS'], ['NEW'], ['wynik_nieznany'], ['PARTIAL']])('zlecenie %s → odmowa', async (status) => {
    const { zlecenie } = await zlec(serwis(), atrapaKlienta());
    db.prepare('UPDATE zwroty_pieniedzy SET status = ?').run(status);
    expect(() => usunZwrot(db, zamId, zlecenie.zwrot_id)).toThrow(
      'Do tego zwrotu jest zlecenie zwrotu pieniędzy w Allegro albo przyjęcie towaru.',
    );
    expect(zwroty()).toHaveLength(1);
    expect(zlecenia()).toHaveLength(1);
  });

  it('same zlecenia zamknięte bez pieniędzy → zwrot i zlecenia skasowane', async () => {
    const { zlecenie } = await zlec(serwis(), atrapaKlienta());
    db.prepare("UPDATE zwroty_pieniedzy SET status = 'CANCELED'").run();
    usunZwrot(db, zamId, zlecenie.zwrot_id);
    expect(zwroty()).toEqual([]);
    expect(zlecenia()).toEqual([]);
  });

  it('przyjęcie towaru → odmowa', () => {
    const w = dodajZwrot(db, zamId, { data: '2026-12-09', kwota: '18.90', pozycje: [POZYCJA] });
    db.prepare(
      `INSERT INTO zwroty_przyjecia (zwrot_id, klucz_pozycji, ilosc, ocena, zdarzenie, kto, at)
       VALUES (?, ?, 1, 'uszkodzone', ?, 'anna', '2026-12-09T10:00:00Z')`,
    ).run(w.id, POZYCJA.klucz_pozycji, `${w.id}:${POZYCJA.klucz_pozycji}:1`);
    expect(() => usunZwrot(db, zamId, w.id)).toThrow('albo przyjęcie towaru');
    expect(zwrotZBazy(db, zamId, w.id)).not.toBeNull();
  });
});
