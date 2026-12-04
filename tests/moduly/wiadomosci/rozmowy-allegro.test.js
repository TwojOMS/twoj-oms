import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { wykonajMigracje } from '../../../src/core/baza.ts';
import { liczbaWatkowCzekajacych } from '../../../src/domena/czyj-ruch-watku.js';
import { modulWiadomosci } from '../../../src/moduly/wiadomosci/modul.ts';
import { rozmowyAllegro } from '../../../src/moduly/wiadomosci/services/rozmowy-allegro.js';
import { KANALY_WKROTCE, zrodlaRozmow } from '../../../src/moduly/wiadomosci/services/zrodla-rozmow.js';
import {
  oznaczWyslane,
  zamknijWatek,
  zamowienieWatku,
  zapiszDowod,
  zapiszWatek,
  zapiszWiadomosci,
} from '../../../src/oms/db/allegro-watki.js';
import { openOmsDb } from '../../../src/oms/db/db.ts';

const kanal = 'test-alfa';
const threadId = 'watek-abazur';
const login = 'lampa-cma-fan';
const poczatek = '2026-02-01T10:00:00Z';
const pozniej = '2026-02-01T11:00:00Z';
const zamkniete = '2026-02-01T12:00:00Z';
const teraz = new Date('2026-02-01T13:00:00Z');

let db;
beforeEach(() => {
  db = openOmsDb(':memory:');
  wykonajMigracje(db, [modulWiadomosci]);
});
afterEach(() => db.close());

function watek(pola = {}) {
  zapiszWatek(db, {
    kanal,
    threadId,
    interlocutorLogin: login,
    lastMessageDateTime: pozniej,
    ostatniaOdKupujacego: true,
    ostatniaTresc: 'Czy abażur ma ż&oacute;łty odcień?',
    typ: 'MESSAGE_CENTER',
    ...pola,
  });
}

function wiadomosc(id, createdAt, odKupujacego = true, pola = {}) {
  return { id, createdAt, author: { isInterlocutor: odKupujacego }, ...pola };
}

function zamowienie(sklep, numer, at, klient, surowe) {
  return String(
    db
      .prepare(
        `INSERT INTO zamowienia (sklep, zrodlo_id, numer, kwota_brutto, utworzone_at, klient_json, surowe_json)
         VALUES (?, ?, ?, '0', ?, ?, ?)`,
      )
      .run(sklep, numer, `TEST-${numer}`, at, klient, surowe).lastInsertRowid,
  );
}

const rozmowa = () => rozmowyAllegro(db, { teraz })[0];

it('pokazuje wątek kupującego w Do odpowiedzi i liczy czas od pierwszej wiadomości po odpowiedzi', () => {
  const czeka = '2026-02-01T10:30:00Z';
  watek();
  zapiszWiadomosci(db, kanal, threadId, [
    wiadomosc('najnowsza', pozniej),
    wiadomosc('stare-pytanie', '2026-02-01T09:00:00Z'),
    wiadomosc('odpowiedz', poczatek, false),
    wiadomosc('nastepne-pytanie', czeka),
  ]);
  expect(rozmowa()).toEqual({
    kanal,
    konto: kanal,
    id: threadId,
    rozmowca: login,
    rodzaj: 'wiadomosc',
    zakladka: 'do-odpowiedzi',
    czekaOd: czeka,
    termin: null,
    ostatniaTresc: 'Czy abażur ma żółty odcień?',
    ostatniaAt: pozniej,
    maZalaczniki: false,
    nieprzeczytana: true,
    zamknietaAt: null,
    mozeOdpisac: true,
    mozeZamknac: true,
    zamowienieId: null,
    adresZewnetrzny: null,
    przypisanie: null,
  });
});

it('po wysłanej formule pokazuje wątek w Po autoresponderze mimo nowszego niewysłanego dowodu', () => {
  watek({ ostatniaOdKupujacego: false, przeczytany: true });
  zapiszWiadomosci(db, kanal, threadId, [wiadomosc('pytanie', poczatek), wiadomosc('formulka', pozniej, false)]);
  const { id } = zapiszDowod(db, { kanal, threadId, rodzaj: 'formulka', tresc: 'Dziękuję za wiadomość.' });
  oznaczWyslane(db, id, pozniej);
  zapiszDowod(db, { kanal, threadId, rodzaj: 'reczna', tresc: 'Tak, jest dostępny.' });
  expect(rozmowa()).toMatchObject({
    zakladka: 'po-autoresponderze',
    zamknietaAt: null,
    czekaOd: null,
    nieprzeczytana: false,
  });
});

it('pokazuje ręczne zamknięcie do chwili, gdy kupujący napisze ponownie', () => {
  watek({ lastMessageDateTime: poczatek });
  zapiszWiadomosci(db, kanal, threadId, [wiadomosc('pytanie', poczatek)]);
  zamknijWatek(db, kanal, threadId, poczatek, zamkniete);
  expect(rozmowa()).toMatchObject({ zakladka: 'zalatwione', zamknietaAt: zamkniete });

  watek();
  zapiszWiadomosci(db, kanal, threadId, [wiadomosc('nowe-pytanie', pozniej)]);
  expect(rozmowa()).toMatchObject({ zakladka: 'do-odpowiedzi', zamknietaAt: null });
});

it('po nowszej odpowiedzi sprzedawcy nie pokazuje daty wcześniejszego zamknięcia', () => {
  watek({ ostatniaOdKupujacego: false });
  zamknijWatek(db, kanal, threadId, poczatek, zamkniete);
  expect(rozmowa()).toMatchObject({ zakladka: 'zalatwione', zamknietaAt: null });
});

it('bierze rodzaj z ostatniej wiadomości kupującego mimo innego typu wątku i odpowiedzi', () => {
  watek({ ostatniaOdKupujacego: false });
  zapiszWiadomosci(db, kanal, threadId, [
    wiadomosc('pytanie', poczatek, true, { type: 'ASK_QUESTION' }),
    wiadomosc('odpowiedz', pozniej, false, { type: 'MESSAGE_CENTER' }),
    wiadomosc('starsza', '2026-02-01T09:00:00Z', true, { type: 'MESSAGE_CENTER' }),
  ]);
  expect(rozmowa().rodzaj).toBe('pytanie');
});

it('wybiera najnowsze niepuste zamówienie z wiadomości przed dopasowaniem po loginie', () => {
  watek();
  zamowienie(kanal, 1, pozniej, JSON.stringify({ login }), null);
  zapiszWiadomosci(db, kanal, threadId, [
    wiadomosc('nowsze-zamowienie', poczatek, false, { relatesTo: { order: { id: 'zamowienie-abazur' } } }),
    wiadomosc('bez-zamowienia', pozniej, true, { relatesTo: { order: { id: '' } } }),
    wiadomosc('starsze-zamowienie', '2026-02-01T09:00:00Z', true, { relatesTo: { order: { id: 'zamowienie-lampa' } } }),
  ]);
  expect(rozmowa().zamowienieId).toBe('zamowienie-abazur');
});

it('bez zamówienia z wiadomości zachowuje dopasowanie po koncie i loginie, także dla starszych danych', () => {
  const drugieKonto = 'test-beta';
  watek();
  watek({ kanal: drugieKonto });
  const klient = JSON.stringify({ login });
  const surowe = JSON.stringify({ buyer: { login } });
  zamowienie(kanal, 1, poczatek, klient, '{');
  const nowsze = zamowienie(kanal, 2, poczatek, klient, null);
  zamowienie(kanal, 3, pozniej, null, surowe);
  const starszyZapis = zamowienie(drugieKonto, 1, pozniej, '{', surowe);
  expect(rozmowyAllegro(db, { teraz })).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kanal, zamowienieId: nowsze }),
      expect.objectContaining({ kanal: drugieKonto, zamowienieId: starszyZapis }),
    ]),
  );
  expect(zamowienieWatku(db, kanal, login)).toBe(Number(nowsze));
  expect(zamowienieWatku(db, drugieKonto, login)).toBe(Number(starszyZapis));
});

it('wykrywa załącznik tylko w rozmowie z właściwego konta i zwraca oba konta z rejestru źródeł', () => {
  const drugieKonto = 'test-beta';
  watek();
  watek({ kanal: drugieKonto });
  zapiszWiadomosci(db, kanal, threadId, [
    wiadomosc('zdjecie', pozniej, true, {
      attachments: [{ url: 'https://example.test/zalaczniki/zdjecie', fileName: 'abażur.jpg' }],
    }),
  ]);
  const rozmowy = zrodlaRozmow(db, { teraz });
  expect(rozmowy).toHaveLength(2);
  expect(rozmowy).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kanal, konto: kanal, id: threadId, maZalaczniki: true }),
      expect.objectContaining({ kanal: drugieKonto, konto: drugieKonto, id: threadId, maZalaczniki: false }),
    ]),
  );
  expect(KANALY_WKROTCE).toEqual([
    ['email', 'E-mail sklepu'],
    ['erli', 'ERLI'],
  ]);
});

it('daje tyle rozmów do odpowiedzi co licznik wątków na tych samych danych', () => {
  watek();
  watek({ kanal: 'test-beta', typ: 'POST_PURCHASE_ISSUE' });
  watek({ threadId: 'odpowiedziany', ostatniaOdKupujacego: false });
  watek({ threadId: 'zamkniety' });
  zamknijWatek(db, kanal, 'zamkniety', pozniej, zamkniete);
  const czekajace = rozmowyAllegro(db, { teraz }).filter(({ zakladka }) => zakladka === 'do-odpowiedzi');
  expect(czekajace).toHaveLength(2);
  expect(czekajace).toHaveLength(liczbaWatkowCzekajacych(db));
});

it('czyta wiadomości i zamówienia zbiorczo również dla wielu rozmów bez zamówienia w wiadomości', () => {
  for (let i = 0; i < 10; i++) watek({ threadId: `watek-${i}`, interlocutorLogin: `kupujacy-${i}` });
  const prepare = vi.spyOn(db, 'prepare');
  try {
    expect(rozmowyAllegro(db, { teraz })).toHaveLength(10);
    expect(prepare.mock.calls.length).toBeLessThanOrEqual(4);
    expect(prepare.mock.calls.filter(([sql]) => /\bFROM allegro_wiadomosci\b/i.test(sql))).toHaveLength(1);
  } finally {
    prepare.mockRestore();
  }
});
