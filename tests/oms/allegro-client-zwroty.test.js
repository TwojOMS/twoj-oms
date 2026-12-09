// Klient Allegro — zgłoszenia zwrotów kupujących, rabaty transakcyjne i zwrot pieniędzy.
//
// Allegro PO CICHU IGNORUJE nieznany parametr zapytania: literówka w nazwie filtra nie daje 400,
// tylko całą listę. Dlatego testy porównują DOKŁADNY zbiór nazw parametrów, a nie „zawiera”.
import { describe, it, expect } from 'vitest';
import {
  createAllegroClient,
  LIMIT_ZAPYTANIA_ZWROTOW_MS,
  LIMIT_ZAPYTANIA_ZWROTU_MS,
  LIMIT_ZWROTU_PIENIEDZY_MS,
} from '../../src/oms/allegro/client.js';

const ustawienia = { api: 'https://api.przyklad', userAgent: 'Panel/0.0.0 (+https://przyklad.invalid)' };
const tokeny = { waznyToken: async () => 'TOKEN-ZWROTOW' };
const BETA = 'application/vnd.allegro.beta.v1+json';
const PUBLIC = 'application/vnd.allegro.public.v1+json';
const KOMENDA = '33333333-cccc-4000-8000-000000000001';

function szpieg(cialo, { status = 200 } = {}) {
  const wywolania = [];
  const fetchImpl = async (url, opcje = {}) => {
    wywolania.push({ url, opcje });
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      json: async () => structuredClone(cialo),
    };
  };
  return { wywolania, k: createAllegroClient({ ustawienia, tokeny, fetchImpl }) };
}

const parametry = (url) => [...new URL(url).searchParams.entries()];
const sciezka = (url) => new URL(url).pathname;

function ladunek(zmiany = {}) {
  return {
    payment: { id: '22222222-bbbb-4000-8000-000000000005' },
    order: { id: '11111111-aaaa-4000-8000-000000000005' },
    commandId: KOMENDA,
    reason: 'REFUND',
    lineItems: [{ id: '44444444-dddd-4000-8000-000000000005', type: 'QUANTITY', quantity: 1 }],
    delivery: { value: { amount: '12.99', currency: 'PLN' } },
    ...zmiany,
  };
}

describe('zgłoszenia zwrotów kupujących — GET /order/customer-returns', () => {
  it('kursor idzie jako updatedAt.gte, limit 1000 i offset; nic więcej', async () => {
    const { wywolania, k } = szpieg({ customerReturns: [{ id: 'z1' }], count: 1 });
    const wynik = await k.pobierzZwrotyKupujacych({ zmienioneOd: '2026-11-20T10:00:00.000Z', offset: 1000 });
    expect(sciezka(wywolania[0].url)).toBe('/order/customer-returns');
    expect(parametry(wywolania[0].url).sort()).toEqual(
      [
        ['limit', '1000'],
        ['offset', '1000'],
        ['updatedAt.gte', '2026-11-20T10:00:00.000Z'],
      ].sort(),
    );
    expect(wywolania[0].url).toContain('updatedAt.gte=');
    expect(wywolania[0].url).toContain('limit=1000');
    expect(wywolania[0].opcje.method).toBe('GET');
    expect(wywolania[0].opcje.headers.Accept).toBe(BETA);
    expect(wywolania[0].opcje.headers['User-Agent']).toBe(ustawienia.userAgent);
    expect(wynik).toEqual({ customerReturns: [{ id: 'z1' }], count: 1 });
  });

  it('bez kursora pierwszy przebieg idzie po createdAt.gte (data bez strefy dostaje Z)', async () => {
    const { wywolania, k } = szpieg({ customerReturns: [], count: 0 });
    await k.pobierzZwrotyKupujacych({ utworzoneOd: '2026-10-11T18:33:00' });
    expect(parametry(wywolania[0].url).sort()).toEqual(
      [
        ['createdAt.gte', '2026-10-11T18:33:00Z'],
        ['limit', '1000'],
        ['offset', '0'],
      ].sort(),
    );
  });

  it('kursor ma pierwszeństwo: nigdy oba filtry naraz', async () => {
    const { wywolania, k } = szpieg({ customerReturns: [], count: 0 });
    await k.pobierzZwrotyKupujacych({ zmienioneOd: '2026-11-20T10:00:00Z', utworzoneOd: '2026-10-01T00:00:00Z' });
    const nazwy = parametry(wywolania[0].url).map(([n]) => n);
    expect(nazwy).toContain('updatedAt.gte');
    expect(nazwy).not.toContain('createdAt.gte');
  });

  it('bez żadnej daty, ze złą datą albo złym offsetem — odmowa przed siecią', async () => {
    const { wywolania, k } = szpieg({ customerReturns: [], count: 0 });
    await expect(k.pobierzZwrotyKupujacych({})).rejects.toThrow(/Allegro/);
    await expect(k.pobierzZwrotyKupujacych({ zmienioneOd: 'wczoraj' })).rejects.toThrow(/datą/);
    await expect(k.pobierzZwrotyKupujacych({ zmienioneOd: '2026-11-20T10:00:00Z', offset: -1 })).rejects.toThrow(
      /offset/,
    );
    await expect(k.pobierzZwrotyKupujacych({ zmienioneOd: '2026-11-20T10:00:00Z', offset: 1.5 })).rejects.toThrow(
      /offset/,
    );
    expect(wywolania).toEqual([]);
  });

  it('200 bez listy albo bez liczby to błąd, nie „brak zwrotów”', async () => {
    for (const cialo of [
      {},
      { customerReturns: [] },
      { customerReturns: {}, count: 0 },
      { customerReturns: [], count: -1 },
    ]) {
      const { k } = szpieg(cialo);
      await expect(
        k.pobierzZwrotyKupujacych({ zmienioneOd: '2026-11-20T10:00:00Z' }),
        JSON.stringify(cialo),
      ).rejects.toThrow(/Allegro/);
    }
  });

  it('jeden zwrot: ścieżka z zakodowanym id, typ beta, krótki limit', async () => {
    const { wywolania, k } = szpieg({ id: 'a/b', status: 'CREATED' });
    expect(await k.pobierzZwrotKupujacego('a/b')).toEqual({ id: 'a/b', status: 'CREATED' });
    expect(sciezka(wywolania[0].url)).toBe('/order/customer-returns/a%2Fb');
    expect(wywolania[0].opcje.headers.Accept).toBe(BETA);
    await expect(k.pobierzZwrotKupujacego('')).rejects.toThrow(/Allegro/);
    expect(wywolania).toHaveLength(1);
  });

  it('błąd HTTP niesie status i opis, bez tokenu', async () => {
    const { k } = szpieg(
      { errors: [{ code: 'AccessDenied', userMessage: 'Brak dostępu do danego zasobu. TOKEN-ZWROTOW' }] },
      { status: 403 },
    );
    const blad = await k.pobierzZwrotyKupujacych({ zmienioneOd: '2026-11-20T10:00:00Z' }).catch((e) => e);
    expect(blad.status).toBe(403);
    expect(blad.message).toMatch(/HTTP 403 przy \/order\/customer-returns: Brak dostępu/);
    expect(blad.message).not.toContain('TOKEN-ZWROTOW');
  });
});

describe('rabaty transakcyjne — GET /order/refund-claims', () => {
  it('limit 100, offset, typ public v1; oddaje listę i liczbę', async () => {
    const { wywolania, k } = szpieg({ refundClaims: [{ id: 'r1' }], count: 1 });
    expect(await k.pobierzRabatyTransakcyjne({ offset: 100 })).toEqual({ refundClaims: [{ id: 'r1' }], count: 1 });
    expect(sciezka(wywolania[0].url)).toBe('/order/refund-claims');
    expect(parametry(wywolania[0].url).sort()).toEqual(
      [
        ['limit', '100'],
        ['offset', '100'],
      ].sort(),
    );
    expect(wywolania[0].opcje.headers.Accept).toBe(PUBLIC);
    expect(wywolania[0].opcje.method).toBe('GET');
  });

  it('domyślnie offset 0; 200 bez listy to błąd', async () => {
    const { wywolania, k } = szpieg({ refundClaims: [], count: 0 });
    await k.pobierzRabatyTransakcyjne();
    expect(new URL(wywolania[0].url).searchParams.get('offset')).toBe('0');
    await expect(szpieg({ count: 0 }).k.pobierzRabatyTransakcyjne()).rejects.toThrow(/Allegro/);
  });
});

describe('zwrot pieniędzy — POST /payments/refunds', () => {
  it('jedno wywołanie POST z ciałem z białej listy pól; sellerComment nie wychodzi', async () => {
    const odpowiedz = { id: '55555555-eeee-4000-8000-000000000001', status: 'NEW' };
    const { wywolania, k } = szpieg(odpowiedz);
    const wynik = await k.zlecZwrotPieniedzy(ladunek({ sellerComment: 'Zwrot 1 szt.', inne: 1 }));
    expect(wynik).toEqual(odpowiedz);
    expect(wywolania).toHaveLength(1);
    expect(sciezka(wywolania[0].url)).toBe('/payments/refunds');
    expect(new URL(wywolania[0].url).search).toBe('');
    expect(wywolania[0].opcje.method).toBe('POST');
    expect(wywolania[0].opcje.headers['Content-Type']).toBe(PUBLIC);
    expect(wywolania[0].opcje.headers.Accept).toBe(PUBLIC);
    expect(JSON.parse(wywolania[0].opcje.body)).toEqual({
      payment: { id: '22222222-bbbb-4000-8000-000000000005' },
      order: { id: '11111111-aaaa-4000-8000-000000000005' },
      commandId: KOMENDA,
      reason: 'REFUND',
      lineItems: [{ id: '44444444-dddd-4000-8000-000000000005', type: 'QUANTITY', quantity: 1 }],
      delivery: { value: { amount: '12.99', currency: 'PLN' } },
    });
  });

  it('kwota pozycji (AMOUNT) i sama dostawa przechodzą', async () => {
    const { wywolania, k } = szpieg({ id: 'r', status: 'NEW' });
    await k.zlecZwrotPieniedzy(
      ladunek({
        reason: 'COMPLAINT',
        lineItems: [{ id: 'li-1', type: 'AMOUNT', value: { amount: '20.00', currency: 'PLN' } }],
        delivery: undefined,
      }),
    );
    await k.zlecZwrotPieniedzy(ladunek({ lineItems: [] }));
    expect(JSON.parse(wywolania[0].opcje.body).lineItems).toEqual([
      { id: 'li-1', type: 'AMOUNT', value: { amount: '20.00', currency: 'PLN' } },
    ]);
    expect(JSON.parse(wywolania[0].opcje.body)).not.toHaveProperty('delivery');
    expect(JSON.parse(wywolania[1].opcje.body).lineItems).toEqual([]);
  });

  it('zły ładunek — odmowa przed siecią', async () => {
    const { wywolania, k } = szpieg({ id: 'r', status: 'NEW' });
    const zle = [
      null,
      ladunek({ commandId: undefined }),
      ladunek({ commandId: 'nie-uuid' }),
      ladunek({ payment: {} }),
      ladunek({ order: { id: ' ' } }),
      ladunek({ reason: 'PAID_VALUE_TOO_LOW' }),
      ladunek({ lineItems: [], delivery: undefined }),
      ladunek({ lineItems: [{ id: 'li', type: 'QUANTITY', quantity: 0 }] }),
      ladunek({ lineItems: [{ id: 'li', type: 'QUANTITY', quantity: 1.5 }] }),
      ladunek({ lineItems: [{ id: '', type: 'QUANTITY', quantity: 1 }] }),
      ladunek({ lineItems: [{ id: 'li', type: 'AMOUNT', value: { amount: '20', currency: 'PLN' } }] }),
      ladunek({ lineItems: [{ id: 'li', type: 'AMOUNT', value: { amount: '0.00', currency: 'PLN' } }] }),
      ladunek({ lineItems: [{ id: 'li', type: 'INNY', quantity: 1 }] }),
      ladunek({ delivery: { value: { amount: '-1.00', currency: 'PLN' } } }),
      ladunek({ delivery: { value: { amount: '1.00' } } }),
    ];
    for (const l of zle) await expect(k.zlecZwrotPieniedzy(l), JSON.stringify(l)).rejects.toThrow(/Allegro/);
    expect(wywolania).toEqual([]);
  });

  it('4xx: błąd ze statusem i opisem z Allegro; bez ponowienia', async () => {
    const { wywolania, k } = szpieg(
      { errors: [{ code: 'VALIDATION_ERROR', userMessage: 'Nie można zwrócić więcej sztuk niż zakupiono.' }] },
      { status: 422 },
    );
    const blad = await k.zlecZwrotPieniedzy(ladunek()).catch((e) => e);
    expect(blad.status).toBe(422);
    expect(blad.message).toContain('Nie można zwrócić więcej sztuk niż zakupiono.');
    expect(wywolania).toHaveLength(1);
  });

  it('5xx i 200 bez id/statusu: błąd, jedno wywołanie (wynik rozstrzyga odczyt, nie drugi POST)', async () => {
    const pięćset = szpieg({}, { status: 503 });
    expect((await pięćset.k.zlecZwrotPieniedzy(ladunek()).catch((e) => e)).status).toBe(503);
    expect(pięćset.wywolania).toHaveLength(1);
    const puste = szpieg({ id: 'r' });
    const blad = await puste.k.zlecZwrotPieniedzy(ladunek()).catch((e) => e);
    expect(blad).toBeInstanceOf(Error);
    expect(blad.status).toBeUndefined();
    expect(puste.wywolania).toHaveLength(1);
  });
});

describe('wynik zwrotu pieniędzy — GET /payments/refunds', () => {
  const zwrot = (id, orderId = 'zam-1', status = 'SUCCESS') => ({ id, order: { id: orderId }, status });

  it('po id: dokładnie parametr id; oddaje ten zwrot albo null', async () => {
    const { wywolania, k } = szpieg({ refunds: [zwrot('r-1')], count: 1, totalCount: 1 });
    expect(await k.pobierzZwrotPieniedzy('r-1')).toEqual(zwrot('r-1'));
    expect(await k.pobierzZwrotPieniedzy('r-2')).toBeNull();
    expect(sciezka(wywolania[0].url)).toBe('/payments/refunds');
    expect(parametry(wywolania[0].url)).toEqual([['id', 'r-1']]);
    expect(wywolania[0].opcje.method).toBe('GET');
    expect(wywolania[0].opcje.headers.Accept).toBe(PUBLIC);
    await expect(k.pobierzZwrotPieniedzy('')).rejects.toThrow(/Allegro/);
    await expect(szpieg({}).k.pobierzZwrotPieniedzy('r-1')).rejects.toThrow(/Allegro/);
  });

  it('zamówienia: dokładnie order.id, limit i offset; cała lista', async () => {
    const { wywolania, k } = szpieg({ refunds: [zwrot('r-1'), zwrot('r-2')], count: 2, totalCount: 2 });
    expect(await k.pobierzZwrotyPieniedzyZamowienia('zam-1')).toEqual([zwrot('r-1'), zwrot('r-2')]);
    expect(parametry(wywolania[0].url).sort()).toEqual(
      [
        ['limit', '100'],
        ['offset', '0'],
        ['order.id', 'zam-1'],
      ].sort(),
    );
    await expect(k.pobierzZwrotyPieniedzyZamowienia(' ')).rejects.toThrow(/Allegro/);
  });

  it('lista niepełna albo z cudzym zamówieniem to błąd (sufit kwoty nie może liczyć się z połowy danych)', async () => {
    await expect(
      szpieg({ refunds: [zwrot('r-1')], count: 1, totalCount: 2 }).k.pobierzZwrotyPieniedzyZamowienia('zam-1'),
    ).rejects.toThrow(/Allegro/);
    await expect(
      szpieg({ refunds: [zwrot('r-1', 'zam-2')], count: 1, totalCount: 1 }).k.pobierzZwrotyPieniedzyZamowienia('zam-1'),
    ).rejects.toThrow(/Allegro/);
    await expect(szpieg({ count: 0 }).k.pobierzZwrotyPieniedzyZamowienia('zam-1')).rejects.toThrow(/Allegro/);
  });
});

describe('limity czasu zwrotów', () => {
  it('odczyt w tle 30 s, odczyt przy ekranie 5 s, zlecenie zwrotu 30 s', () => {
    expect(LIMIT_ZAPYTANIA_ZWROTOW_MS).toBe(30 * 1000);
    expect(LIMIT_ZAPYTANIA_ZWROTU_MS).toBe(5000);
    expect(LIMIT_ZWROTU_PIENIEDZY_MS).toBe(30 * 1000);
  });

  it('każde wywołanie ma własny sygnał przerwania', async () => {
    const { wywolania, k } = szpieg({
      customerReturns: [],
      count: 0,
      refundClaims: [],
      refunds: [],
      id: 'r',
      status: 'NEW',
    });
    await k.pobierzZwrotyKupujacych({ zmienioneOd: '2026-11-20T10:00:00Z' });
    await k.pobierzRabatyTransakcyjne();
    await k.zlecZwrotPieniedzy(ladunek());
    for (const w of wywolania) expect(w.opcje.signal).toBeInstanceOf(AbortSignal);
  });
});
