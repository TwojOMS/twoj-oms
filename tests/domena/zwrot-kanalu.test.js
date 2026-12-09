import { expect, it } from 'vitest';
import {
  STATUSY_ZGLOSZENIA,
  DNI_NA_DECYZJE,
  DNI_DO_ZWROTU_AUTOMATYCZNEGO,
  statusZgloszenia,
  opisPowoduZwrotu,
  doreczonoPoObserwacji,
  terminDecyzji,
  terminZwrotuAutomatycznego,
} from '../../src/domena/zwrot-kanalu.js';

// Wspólny status zgłoszenia zwrotu z kanału, polski opis powodu i terminy liczone od doręczenia.

it.each([
  ['CREATED', 'zgloszony'],
  ['DISPATCHED', 'w_drodze'],
  ['IN_TRANSIT', 'w_drodze'],
  ['DELIVERED', 'doreczony'],
  ['WAREHOUSE_DELIVERED', 'doreczony'],
  ['WAREHOUSE_VERIFICATION', 'doreczony'],
  ['FINISHED', 'pieniadze_oddane'],
  ['FINISHED_APT', 'pieniadze_oddane'],
  ['COMMISSION_REFUND_CLAIMED', 'pieniadze_oddane'],
  ['COMMISSION_REFUNDED', 'pieniadze_oddane'],
  ['REJECTED', 'odrzucony'],
])('status kanału %s → %s', (statusKanalu, status) => {
  expect(statusZgloszenia(statusKanalu)).toBe(status);
});

it.each([['SOME_NEW_STATUS'], ['created'], [''], [null], [undefined], ['toString'], ['__proto__'], [42]])(
  'status spoza listy (%s) → nieznany, nigdy zgłoszony',
  (statusKanalu) => {
    expect(statusZgloszenia(statusKanalu)).toBe('nieznany');
  },
);

it('lista statusów zgłoszenia jest zamknięta i obejmuje każdy wynik mapy', () => {
  expect(STATUSY_ZGLOSZENIA).toEqual([
    'zgloszony',
    'w_drodze',
    'doreczony',
    'pieniadze_oddane',
    'odrzucony',
    'nieznany',
  ]);
  expect(Object.isFrozen(STATUSY_ZGLOSZENIA)).toBe(true);
});

it.each([
  ['DONT_LIKE_IT', 'Nie podoba się'],
  ['MISTAKE', 'Pomyłka przy zakupie'],
  ['TRANSPORT', 'Uszkodzenie w transporcie'],
  ['DAMAGED', 'Uszkodzony'],
  ['HIDDEN_FLAW', 'Wada ukryta'],
  ['NOT_AS_DESCRIBED', 'Niezgodny z opisem'],
  ['OTHER_FLAW', 'Inna wada'],
  ['SOME_NEW_REASON', 'SOME_NEW_REASON'],
  ['toString', 'toString'],
])('powód %s → %s', (typ, opis) => {
  expect(opisPowoduZwrotu(typ)).toBe(opis);
});

it.each([['NONE'], [null], [undefined], ['']])('powód %s → brak opisu', (typ) => {
  expect(opisPowoduZwrotu(typ)).toBeNull();
});

const T = '2026-12-09T10:15:00.000Z';

it('doręczenie zapisuje pierwsza obserwacja statusu doręczony i później już się nie zmienia', () => {
  expect(doreczonoPoObserwacji(null, 'zgloszony', T)).toBeNull();
  expect(doreczonoPoObserwacji(null, 'w_drodze', T)).toBeNull();
  expect(doreczonoPoObserwacji(null, 'doreczony', T)).toBe(T);
  expect(doreczonoPoObserwacji('2026-12-01T08:00:00.000Z', 'doreczony', T)).toBe('2026-12-01T08:00:00.000Z');
  expect(doreczonoPoObserwacji('2026-12-01T08:00:00.000Z', 'pieniadze_oddane', T)).toBe('2026-12-01T08:00:00.000Z');
});

it.each([['pieniadze_oddane'], ['odrzucony'], ['nieznany']])(
  'pierwsza obserwacja %s bez wcześniejszego doręczenia → brak daty doręczenia',
  (status) => {
    expect(doreczonoPoObserwacji(null, status, T)).toBeNull();
  },
);

it('decyzja 7 dni, zwrot automatyczny 8 dni', () => {
  expect(DNI_NA_DECYZJE).toBe(7);
  expect(DNI_DO_ZWROTU_AUTOMATYCZNEGO).toBe(8);
});

it.each([
  // zima (UTC+1): 23:59 i 00:00 w Warszawie to dwa różne dni
  ['2026-12-09T22:59:59.000Z', '2026-12-16', '2026-12-17'],
  ['2026-12-09T23:00:00.000Z', '2026-12-17', '2026-12-18'],
  // lato (UTC+2)
  ['2026-07-01T21:59:59.000Z', '2026-07-08', '2026-07-09'],
  ['2026-07-01T22:00:00.000Z', '2026-07-09', '2026-07-10'],
  // przejście na czas letni (29.03.2026) wewnątrz okna i tuż po północy w dniu zmiany
  ['2026-03-28T22:59:59.000Z', '2026-04-04', '2026-04-05'],
  ['2026-03-28T23:30:00.000Z', '2026-04-05', '2026-04-06'],
  // przejście na czas zimowy (25.10.2026)
  ['2026-10-24T21:59:59.000Z', '2026-10-31', '2026-11-01'],
  ['2026-10-24T22:30:00.000Z', '2026-11-01', '2026-11-02'],
  // koniec roku
  ['2026-12-28T12:00:00.000Z', '2027-01-04', '2027-01-05'],
])('doręczono %s → decyzja do %s, zwrot automatyczny %s', (doreczono, decyzja, automatyczny) => {
  expect(terminDecyzji(doreczono)).toBe(decyzja);
  expect(terminZwrotuAutomatycznego(doreczono)).toBe(automatyczny);
});

it.each([[null], [undefined], [''], ['nie-data']])('bez daty doręczenia (%s) nie ma terminów', (doreczono) => {
  expect(terminDecyzji(doreczono)).toBeNull();
  expect(terminZwrotuAutomatycznego(doreczono)).toBeNull();
});
