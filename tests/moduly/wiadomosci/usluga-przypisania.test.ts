import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ustawCzynne, zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import type { UslugaPrzypisan } from '../../../src/moduly/wiadomosci/modul.ts';
import { zbudujOms } from '../../../src/oms/bootstrap.ts';

const kanal = 'indywidualne';
const rozmowaId = 'watek-abazur';
const teraz = '2026-03-06T09:00:00.000Z';
let oms: Awaited<ReturnType<typeof zbudujOms>>;
let usluga: UslugaPrzypisan;
let autor: number;
let prowadzacy: number;

beforeEach(async () => {
  oms = await zbudujOms({
    env: {
      OMS_USER: 'operator',
      OMS_PASS: 'atrapa',
      OMS_PROFORMY_KATALOG: tmpdir(),
      OMS_ETYKIETY_KATALOG: tmpdir(),
    },
  });
  usluga = oms.usluga<UslugaPrzypisan>('wiadomosci', 'przypisania');
  autor = zalozKonto(oms.db, { login: 'autor-test', imie: 'Jan Abażur', haslo: 'atrapa', rola: 'sprzedaz' });
  prowadzacy = zalozKonto(oms.db, { login: 'prowadzi-test', imie: 'Lidia Lampa', haslo: 'atrapa', rola: 'sprzedaz' });
});

afterEach(async () => {
  await oms?.app.close();
  oms?.db.close();
});

it('przypisuje, odczytuje i zdejmuje przypisanie rozmowy we wskazanym kanale', () => {
  expect(usluga.odczytaj(kanal, rozmowaId)).toBeNull();
  usluga.przypisz({ kanal, rozmowaId, kontoId: prowadzacy, przypisal: autor, teraz });
  usluga.przypisz({ kanal: 'inny-kanal', rozmowaId, kontoId: autor, przypisal: autor, teraz });
  expect(usluga.odczytaj(kanal, rozmowaId)).toEqual({
    kontoId: prowadzacy,
    imie: 'Lidia Lampa',
    login: 'prowadzi-test',
    czynne: true,
    przypisal: { kontoId: autor, imie: 'Jan Abażur', login: 'autor-test' },
    at: teraz,
  });

  usluga.zdejmij(kanal, rozmowaId);
  expect(usluga.odczytaj(kanal, rozmowaId)).toBeNull();
  expect(usluga.odczytaj('inny-kanal', rozmowaId)?.kontoId).toBe(autor);
});

it('odmawia zastąpienia przypisania nieczynnym kontem', () => {
  usluga.przypisz({ kanal, rozmowaId, kontoId: autor, przypisal: autor, teraz });
  ustawCzynne(oms.db, prowadzacy, false);

  expect(() => usluga.przypisz({ kanal, rozmowaId, kontoId: prowadzacy, przypisal: autor, teraz })).toThrowError(
    'Wybierz istniejące, czynne konto.',
  );
  expect(usluga.odczytaj(kanal, rozmowaId)?.kontoId).toBe(autor);
});
