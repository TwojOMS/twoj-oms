import { describe, expect, it } from 'vitest';
import {
  STATUSY_W_TOKU,
  STATUSY_BEZ_PIENIEDZY,
  opisStatusuZwrotuPieniedzy,
  ladunekZwrotuPieniedzy,
  pozostalaWplataGr,
  powodOdmowySufitu,
  powodOdmowyZwrotuPieniedzy,
  powodOdmowyZleceniaPonownie,
} from '../../src/domena/zwrot-pieniedzy.js';

// Zwrot pieniędzy przez kanał: ładunek zlecenia, sufit kwoty, warunki przycisku i statusy po polsku.
// Dane zmyślone: zamówienie z oprawkami i abażurem, płatność online.

const LINIA_OPRAWKI = '44444444-dddd-4000-8000-000000000005';
const LINIA_ABAZURU = '44444444-dddd-4000-8000-000000000006';
const COMMAND_ID = '33333333-cccc-4000-8000-000000000001';

const surowe = (zmiany = {}) => ({
  id: '11111111-aaaa-4000-8000-000000000005',
  payment: {
    id: '22222222-bbbb-4000-8000-000000000005',
    type: 'ONLINE',
    paidAmount: { amount: '134.19', currency: 'PLN' },
  },
  delivery: { cost: { amount: '12.99', currency: 'PLN' } },
  lineItems: [
    {
      id: LINIA_OPRAWKI,
      offer: { id: '9000000005', name: 'Oprawka E27 ceramiczna' },
      quantity: 3,
      originalPrice: { amount: '24.90', currency: 'PLN' },
      price: { amount: '18.90', currency: 'PLN' },
    },
    {
      id: LINIA_ABAZURU,
      offer: { id: '9000000003', name: 'Abażur stożek 30 cm biały' },
      quantity: 1,
      price: { amount: '64.50', currency: 'PLN' },
    },
  ],
  ...zmiany,
});

const pozycja = (klucz, ilosc, kwota, nazwa = 'Oprawka E27 ceramiczna') => ({
  klucz_pozycji: klucz,
  nazwa,
  ilosc,
  kwota,
});

const zwrot = (pozycje, { kwota, kwotaDostawy = null } = {}) => ({
  data: '2026-12-09',
  kwota: kwota ?? pozycje.reduce((s, p) => s + Number(p.kwota), 0).toFixed(2),
  kwotaDostawy,
  powod: 'Nie podoba się',
  pozycje,
});

const ladunek = (z, o = {}) => ladunekZwrotuPieniedzy({ zwrot: z, surowe: surowe(), commandId: COMMAND_ID, ...o });

describe('ładunek zlecenia zwrotu pieniędzy', () => {
  it('pełna kwota sztuk → QUANTITY, dostawa osobno, identyfikatory z zamówienia kanału', () => {
    const w = ladunek(zwrot([pozycja(`s${LINIA_OPRAWKI}`, 1, '18.90')], { kwotaDostawy: '12.99' }));
    expect(w.blad).toBeNull();
    expect(w.kwotaGr).toBe(3189);
    expect(w.ladunek).toEqual({
      payment: { id: '22222222-bbbb-4000-8000-000000000005' },
      order: { id: '11111111-aaaa-4000-8000-000000000005' },
      commandId: COMMAND_ID,
      reason: 'REFUND',
      lineItems: [{ id: LINIA_OPRAWKI, type: 'QUANTITY', quantity: 1 }],
      delivery: { value: { amount: '12.99', currency: 'PLN' } },
    });
  });

  it('kwota niższa niż cena × sztuki → AMOUNT z kwotą w złotych', () => {
    const w = ladunek(zwrot([pozycja(`s${LINIA_OPRAWKI}`, 2, '20.00')]), { powod: 'COMPLAINT' });
    expect(w.blad).toBeNull();
    expect(w.ladunek.reason).toBe('COMPLAINT');
    expect(w.ladunek.lineItems).toEqual([
      { id: LINIA_OPRAWKI, type: 'AMOUNT', value: { amount: '20.00', currency: 'PLN' } },
    ]);
    expect(w.ladunek).not.toHaveProperty('delivery');
    expect(w.kwotaGr).toBe(2000);
  });

  it('cena pozycji to cena po rabatach (price), nigdy originalPrice', () => {
    // 2 × 24,90 (originalPrice) = 49,80 byłoby „mniej niż zapłacone" tylko przy złej cenie; 2 × 18,90 = 37,80.
    const w = ladunek(zwrot([pozycja(`s${LINIA_OPRAWKI}`, 2, '37.80')]));
    expect(w.ladunek.lineItems).toEqual([{ id: LINIA_OPRAWKI, type: 'QUANTITY', quantity: 2 }]);
    expect(ladunek(zwrot([pozycja(`s${LINIA_OPRAWKI}`, 2, '49.80')])).blad).toBe('Kwota pozycji większa niż zapłacona');
  });

  it('kwota pozycji wyższa niż zapłacona → odmowa', () => {
    const w = ladunek(zwrot([pozycja(`s${LINIA_OPRAWKI}`, 1, '18.91')]));
    expect(w).toEqual({ ladunek: null, kwotaGr: null, blad: 'Kwota pozycji większa niż zapłacona' });
  });

  it('więcej sztuk niż w linii zamówienia kanału → odmowa', () => {
    expect(ladunek(zwrot([pozycja(`s${LINIA_ABAZURU}`, 2, '129.00', 'Abażur')])).blad).toBe(
      'Ilość pozycji większa niż kupiona',
    );
  });

  it('pozycja bez linii w zamówieniu kanału → odmowa', () => {
    expect(ladunek(zwrot([pozycja('r17', 1, '10.00', 'Pozycja dopisana')])).blad).toBe(
      'Pozycja „Pozycja dopisana" nie ma linii w zamówieniu Allegro',
    );
  });

  it('pozycja dopłaty → odmowa', () => {
    expect(ladunek(zwrot([pozycja('sdoplata', 1, '5.00', 'Dopłata')])).blad).toBe(
      'Dopłaty nie da się zwrócić przez Allegro',
    );
  });

  it('pozycja z kwotą zero nie wchodzi do ładunku (towar wrócił bez pieniędzy)', () => {
    const w = ladunek(
      zwrot([pozycja(`s${LINIA_OPRAWKI}`, 1, '18.90'), pozycja(`s${LINIA_ABAZURU}`, 1, '0.00', 'Abażur')]),
    );
    expect(w.ladunek.lineItems).toEqual([{ id: LINIA_OPRAWKI, type: 'QUANTITY', quantity: 1 }]);
    expect(w.kwotaGr).toBe(1890);
  });

  it('zwrot samej dostawy', () => {
    const w = ladunek(zwrot([], { kwota: '0.00', kwotaDostawy: '12.99' }));
    expect(w.ladunek.lineItems).toEqual([]);
    expect(w.ladunek.delivery).toEqual({ value: { amount: '12.99', currency: 'PLN' } });
  });

  it('dostawa wyższa niż koszt dostawy → odmowa; brak kosztu dostawy też', () => {
    expect(ladunek(zwrot([], { kwota: '0.00', kwotaDostawy: '13.00' })).blad).toBe(
      'Kwota dostawy większa niż zapłacona',
    );
    const bezDostawy = ladunekZwrotuPieniedzy({
      zwrot: zwrot([], { kwota: '0.00', kwotaDostawy: '1.00' }),
      surowe: surowe({ delivery: {} }),
      commandId: COMMAND_ID,
    });
    expect(bezDostawy.blad).toBe('Kwota dostawy większa niż zapłacona');
  });

  it('kolumna kwota_dostawy wiersza zwrotu jest czytana tak samo', () => {
    const w = ladunek({ kwota: '0.00', kwota_dostawy: '5.00', pozycje: [] });
    expect(w.ladunek.delivery).toEqual({ value: { amount: '5.00', currency: 'PLN' } });
  });

  it('kwota nagłówka zwrotu niezgodna z sumą pozycji → odmowa', () => {
    expect(ladunek(zwrot([pozycja(`s${LINIA_OPRAWKI}`, 1, '18.90')], { kwota: '20.00' })).blad).toBe(
      'Kwota zwrotu nie zgadza się z pozycjami',
    );
  });

  it('powód spoza listy, brak płatności, zły commandId i pusty zwrot → odmowa', () => {
    const z = zwrot([pozycja(`s${LINIA_OPRAWKI}`, 1, '18.90')]);
    expect(ladunek(z, { powod: 'GOODWILL' }).blad).toBe('Nieznany powód zwrotu pieniędzy');
    expect(ladunek(z, { commandId: 'abc' }).blad).toBe('Brak identyfikatora zlecenia');
    expect(
      ladunekZwrotuPieniedzy({ zwrot: z, surowe: surowe({ payment: { type: 'ONLINE' } }), commandId: COMMAND_ID }).blad,
    ).toBe('Brak płatności w zamówieniu Allegro');
    expect(ladunek(zwrot([], { kwota: '0.00' })).blad).toBe('Zwrot bez kwoty');
  });

  it('ta sama linia dwa razy → odmowa', () => {
    expect(
      ladunek(zwrot([pozycja(`s${LINIA_OPRAWKI}`, 1, '18.90'), pozycja(`s${LINIA_OPRAWKI}`, 1, '18.90')])).blad,
    ).toBe('Pozycja „Oprawka E27 ceramiczna" występuje dwa razy');
  });

  it('cena z kanału jako liczba też jest czytana', () => {
    const s = surowe();
    s.lineItems[0].price = { amount: 18.9, currency: 'PLN' };
    const w = ladunekZwrotuPieniedzy({
      zwrot: zwrot([pozycja(`s${LINIA_OPRAWKI}`, 1, '18.90')]),
      surowe: s,
      commandId: COMMAND_ID,
    });
    expect(w.ladunek.lineItems[0].type).toBe('QUANTITY');
  });
});

describe('sufit: kwota ≤ wpłata − wcześniejsze zlecenia', () => {
  const zlecenie = (kwota_gr, status, allegro_id = null) => ({ kwota_gr, status, allegro_id });
  const zwrotAllegro = (id, amount, status = 'SUCCESS') => ({ id, status, totalValue: { amount, currency: 'PLN' } });

  it('bez wcześniejszych zwrotów pozostaje cała wpłata', () => {
    expect(pozostalaWplataGr({ surowe: surowe(), zlecenia: [], zwrotyAllegro: [] })).toBe(13419);
    expect(powodOdmowySufitu(13419, { surowe: surowe(), zlecenia: [], zwrotyAllegro: [] })).toBeNull();
    expect(powodOdmowySufitu(13420, { surowe: surowe(), zlecenia: [], zwrotyAllegro: [] })).toBe(
      'Kwota większa niż pozostała wpłata',
    );
  });

  it('zlecenia OMS liczą się poza zamkniętymi bez pieniędzy', () => {
    const zlecenia = [
      zlecenie(5000, 'SUCCESS', 'r-1'),
      zlecenie(1000, 'wynik_nieznany'),
      zlecenie(2000, 'PARTIAL', 'r-2'),
      zlecenie(9000, 'CANCELED', 'r-3'),
      zlecenie(9000, 'VALIDATE_FAILED', 'r-4'),
      zlecenie(9000, 'odrzucony'),
    ];
    expect(pozostalaWplataGr({ surowe: surowe(), zlecenia, zwrotyAllegro: [] })).toBe(13419 - 8000);
    expect(powodOdmowySufitu(5420, { surowe: surowe(), zlecenia, zwrotyAllegro: [] })).toBe(
      'Kwota większa niż pozostała wpłata',
    );
  });

  it('zwroty Allegro spoza OMS zmniejszają sufit; własne zlecenia i anulowane nie liczą się drugi raz', () => {
    const zlecenia = [zlecenie(5000, 'SUCCESS', 'r-1')];
    const zwrotyAllegro = [
      zwrotAllegro('r-1', '50.00'),
      zwrotAllegro('r-obcy', '30.00'),
      zwrotAllegro('r-anulowany', '40.00', 'CANCELED'),
    ];
    expect(pozostalaWplataGr({ surowe: surowe(), zlecenia, zwrotyAllegro })).toBe(13419 - 5000 - 3000);
    expect(powodOdmowySufitu(5420, { surowe: surowe(), zlecenia, zwrotyAllegro })).toBe(
      'Kwota większa niż pozostała wpłata',
    );
    expect(powodOdmowySufitu(5419, { surowe: surowe(), zlecenia, zwrotyAllegro })).toBeNull();
  });

  it('nieczytelna kwota zwrotu z Allegro albo brak wpłaty → odmowa zamiast zgadywania', () => {
    expect(
      powodOdmowySufitu(100, {
        surowe: surowe(),
        zlecenia: [],
        zwrotyAllegro: [{ id: 'r-9', status: 'SUCCESS', totalValue: null }],
      }),
    ).toBe('Nie udało się policzyć pozostałej wpłaty');
    expect(
      powodOdmowySufitu(100, {
        surowe: surowe({ payment: { id: 'p', type: 'ONLINE' } }),
        zlecenia: [],
        zwrotyAllegro: [],
      }),
    ).toBe('Nie udało się policzyć pozostałej wpłaty');
  });
});

describe('warunki przycisku „Zapisz i zwróć pieniądze przez Allegro"', () => {
  const pelne = (zmiany = {}) => ({
    zwrotPieniedzy: true,
    zgoda: true,
    surowe: surowe(),
    zlecenia: [],
    zgloszenie: { status: 'doreczony' },
    pozycje: [pozycja(`s${LINIA_OPRAWKI}`, 1, '18.90')],
    zwrotyAllegro: [],
    ...zmiany,
  });

  it('wszystkie warunki spełnione → brak powodu odmowy', () => {
    expect(powodOdmowyZwrotuPieniedzy(pelne())).toBeNull();
    expect(powodOdmowyZwrotuPieniedzy(pelne({ zgloszenie: null }))).toBeNull();
  });

  it.each([
    ['kanał bez zwrotu pieniędzy', { zwrotPieniedzy: false }],
    ['konto bez zgody', { zgoda: false }],
    ['pobranie', { surowe: surowe({ payment: { id: 'p', type: 'CASH_ON_DELIVERY', paidAmount: null } }) }],
    ['brak paidAmount', { surowe: surowe({ payment: { id: 'p', type: 'ONLINE' } }) }],
    ['brak surowego zamówienia', { surowe: null }],
    ['zlecenie w toku', { zlecenia: [{ status: 'NEW', kwota_gr: 100 }] }],
    ['zlecenie osierocone (wynik nieznany)', { zlecenia: [{ status: 'wynik_nieznany', kwota_gr: 100 }] }],
    ['zgłoszenie z oddanymi pieniędzmi', { zgloszenie: { status: 'pieniadze_oddane' } }],
    ['pozycja dopłaty', { pozycje: [pozycja('sdoplata', 1, '5.00', 'Dopłata')] }],
    ['nieudany odczyt zwrotów z Allegro', { zwrotyAllegro: null }],
  ])('%s → odmowa', (_opis, zmiany) => {
    expect(powodOdmowyZwrotuPieniedzy(pelne(zmiany))).toEqual(expect.any(String));
  });

  it('zgłoszenie z oddanymi pieniędzmi ma własny powód', () => {
    expect(powodOdmowyZwrotuPieniedzy(pelne({ zgloszenie: { status: 'pieniadze_oddane' } }))).toBe(
      'Allegro oddało już pieniądze za to zgłoszenie',
    );
  });

  it('zlecenie zamknięte bez pieniędzy nie blokuje przycisku', () => {
    const zlecenia = ['CANCELED', 'VALIDATE_FAILED', 'odrzucony', 'SUCCESS', 'PARTIAL'].map((status) => ({
      status,
      kwota_gr: 100,
    }));
    expect(powodOdmowyZwrotuPieniedzy(pelne({ zlecenia }))).toBeNull();
  });
});

describe('„Zleć ponownie"', () => {
  const zw = (zmiany = {}) => ({ korekta_zlecona_at: null, korekta_numer: null, pieniadze_oddane_at: null, ...zmiany });

  it.each([['CANCELED'], ['odrzucony'], ['VALIDATE_FAILED']])('po %s wolno', (status) => {
    expect(powodOdmowyZleceniaPonownie({ status }, zw())).toBeNull();
  });

  it.each([['PARTIAL'], ['SUCCESS'], ['NEW'], ['wynik_nieznany'], ['zarezerwowany'], ['wyslany']])(
    'po %s nie wolno',
    (status) => {
      expect(powodOdmowyZleceniaPonownie({ status }, zw())).toEqual(expect.any(String));
    },
  );

  it('bez zlecenia, przy korekcie albo oddanych pieniądzach nie wolno', () => {
    expect(powodOdmowyZleceniaPonownie(null, zw())).toEqual(expect.any(String));
    expect(powodOdmowyZleceniaPonownie({ status: 'CANCELED' }, zw({ korekta_numer: '1/KOR/12/2026' }))).toEqual(
      expect.any(String),
    );
    expect(
      powodOdmowyZleceniaPonownie({ status: 'CANCELED' }, zw({ korekta_zlecona_at: '2026-12-09T10:00:00Z' })),
    ).toEqual(expect.any(String));
    expect(
      powodOdmowyZleceniaPonownie({ status: 'CANCELED' }, zw({ pieniadze_oddane_at: '2026-12-09T10:00:00Z' })),
    ).toEqual(expect.any(String));
  });
});

describe('statusy zleceń', () => {
  it.each([
    ['zarezerwowany', 'Wysyłanie'],
    ['wyslany', 'Wysyłanie'],
    ['wynik_nieznany', 'Wynik nieznany'],
    ['NEW', 'Zlecony'],
    ['VALIDATED', 'Zlecony'],
    ['IN_PROGRESS', 'W realizacji'],
    ['WAITING', 'W realizacji'],
    ['SUCCESS', 'Zwrócony'],
    ['PARTIAL', 'Zwrócony częściowo'],
    ['CANCELED', 'Niezwrócony'],
    ['VALIDATE_FAILED', 'Odrzucony przez Allegro'],
    ['odrzucony', 'Odrzucony przez Allegro'],
  ])('%s → %s', (status, opis) => {
    expect(opisStatusuZwrotuPieniedzy(status)).toBe(opis);
  });

  it('status spoza listy zostaje kodem; klucze prototypu nie dają opisu', () => {
    expect(opisStatusuZwrotuPieniedzy('SOME_NEW_STATUS')).toBe('SOME_NEW_STATUS');
    expect(opisStatusuZwrotuPieniedzy('toString')).toBe('toString');
  });

  it('w toku i zamknięte bez pieniędzy to rozłączne listy', () => {
    expect(STATUSY_W_TOKU).toEqual([
      'zarezerwowany',
      'wyslany',
      'wynik_nieznany',
      'NEW',
      'VALIDATED',
      'IN_PROGRESS',
      'WAITING',
    ]);
    expect(STATUSY_BEZ_PIENIEDZY).toEqual(['CANCELED', 'VALIDATE_FAILED', 'odrzucony']);
    expect(STATUSY_W_TOKU.some((s) => STATUSY_BEZ_PIENIEDZY.includes(s))).toBe(false);
  });
});
