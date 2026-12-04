import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { wykonajMigracje } from '../../../src/core/baza.ts';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { pilnosc } from '../../../src/domena/rozmowy.js';
import { modulWiadomosci } from '../../../src/moduly/wiadomosci/modul.ts';
import { createOdswiezanieSpraw } from '../../../src/moduly/wiadomosci/services/dyskusje.js';
import * as rozmowy from '../../../src/moduly/wiadomosci/services/rozmowy-spraw.js';
import { issues } from '../../fixtures/allegro-issues/issues-lista.json';
import { chat } from '../../fixtures/allegro-issues/issues-czat.json';

const kanal = 'allegro_polcien';
const [reklamacja, zamknieta] = issues;
const teraz = new Date('2026-12-16T13:59:59Z');
let db;
let pobierzCzatSprawy;
let pobierzSprawy;
let odswiez;

beforeEach(() => {
  db = openOmsDb(':memory:');
  wykonajMigracje(db, [modulWiadomosci]);
  pobierzCzatSprawy = vi.fn().mockResolvedValue(chat);
  pobierzSprawy = vi.fn().mockResolvedValue({ sprawy: issues });
  odswiez = createOdswiezanieSpraw({ db, klienci: { [kanal]: { pobierzSprawy, pobierzCzatSprawy } } }).przebieg;
});

afterEach(() => db.close());

it('zapisuje stan i termin sprawy oraz czat tylko dla otwartej', async () => {
  expect(await odswiez()).toEqual({ zapisane: 2, bledy: [] });
  expect(pobierzCzatSprawy).toHaveBeenCalledExactlyOnceWith(reklamacja.id);
  expect(
    db
      .prepare('SELECT status, termin, czat_aktywny, aktualizacja_at FROM allegro_sprawy WHERE issue_id=?')
      .get(reklamacja.id),
  ).toEqual({
    status: 'CLAIM_SUBMITTED',
    termin: '2026-12-17T22:59:59Z',
    czat_aktywny: 1,
    aktualizacja_at: reklamacja.chat.lastMessage.createdAt,
  });
  const lista = rozmowy.rozmowySpraw(db, { teraz });
  const rozmowa = lista.find((r) => r.id === 'sprawa:' + reklamacja.id);
  expect(rozmowa).toMatchObject({
    kanal,
    konto: kanal,
    rodzaj: 'reklamacja',
    zakladka: 'do-odpowiedzi',
    termin: '2026-12-17T22:59:59Z',
    zamowienieId: reklamacja.checkoutForm.id,
    mozeOdpisac: true,
    mozeZamknac: false,
    maZalaczniki: true,
    czekaOd: chat.at(-1).createdAt,
  });
  expect(pilnosc(null, rozmowa.termin, teraz)).toBe('pilna');
  expect(pilnosc(null, rozmowa.termin, new Date('2026-12-16T10:59:59Z'))).toBe('zwykla');
  expect(lista.find((r) => r.id === 'sprawa:' + zamknieta.id)).toMatchObject({
    rodzaj: 'dyskusja',
    zakladka: 'zalatwione',
    mozeOdpisac: false,
    mozeZamknac: false,
  });
});

it('zwraca czat chronologicznie z dymkiem doradcy, zdarzeniem i załącznikami', async () => {
  await odswiez();
  const czat = rozmowy.czatSprawy(db, kanal, reklamacja.id);
  expect(czat.map((m) => [m.rola, m.rodzaj])).toEqual([
    ['BUYER', 'dymek'],
    ['SYSTEM', 'zdarzenie'],
    ['ADMIN', 'dymek'],
    ['BUYER', 'dymek'],
  ]);
  expect(czat.map((m) => m.utworzona_at)).toEqual(chat.toReversed().map((m) => m.createdAt));
  expect(czat.at(-1).zalaczniki).toEqual(chat[0].attachments);
  expect(rozmowy.czatSprawy(db, 'allegro_polcien2', reklamacja.id)).toEqual([]);
});

it('gdy ADMIN napisał po SELLER, czekanie liczy od doradcy i pomija SYSTEM', async () => {
  const [kupujacy, admin, system, pierwszy] = chat;
  const sprzedawca = { ...system, author: { role: 'SELLER' } };
  const zdarzenie = { ...system, id: 'zdarzenie', createdAt: '2026-12-03T08:00:00Z' };
  pobierzCzatSprawy.mockResolvedValueOnce([admin, zdarzenie, sprzedawca, pierwszy]);
  await odswiez();
  const odDoradcy = () => rozmowy.rozmowySpraw(db, { teraz }).find((r) => r.id === 'sprawa:' + reklamacja.id);
  expect(odDoradcy()).toMatchObject({ zakladka: 'do-odpowiedzi', czekaOd: admin.createdAt });

  pobierzCzatSprawy.mockResolvedValueOnce([kupujacy, admin, zdarzenie, sprzedawca, pierwszy]);
  await odswiez();
  expect(odDoradcy().czekaOd).toBe(admin.createdAt);
});

it('nie odczytuje czatu ponownie przy równej lub starszej dacie i aktualizuje wiadomość po ID', async () => {
  await odswiez();
  for (const createdAt of [chat[0].createdAt, chat[1].createdAt]) {
    pobierzSprawy.mockResolvedValueOnce({
      sprawy: [{ ...reklamacja, chat: { lastMessage: { createdAt } } }],
    });
    await odswiez();
  }
  expect(pobierzCzatSprawy).toHaveBeenCalledTimes(1);
  pobierzSprawy.mockResolvedValueOnce({
    sprawy: [{ ...reklamacja, chat: { lastMessage: { createdAt: '2026-12-03T11:49:45Z' } } }],
  });
  pobierzCzatSprawy.mockResolvedValueOnce([{ ...chat[0], text: 'Treść po aktualizacji' }]);
  await odswiez();
  expect(pobierzCzatSprawy).toHaveBeenCalledTimes(2);
  const czat = rozmowy.czatSprawy(db, kanal, reklamacja.id);
  expect(czat).toHaveLength(4);
  expect(czat.at(-1).tresc).toBe('Treść po aktualizacji');
});

it('porównuje daty z listy spraw, także gdy czat ma inny znacznik czasu', async () => {
  for (let i = 0; i < 3; i++) expect((await odswiez()).bledy).toEqual([]);
  expect(pobierzCzatSprawy).toHaveBeenCalledExactlyOnceWith(reklamacja.id);

  const lastMessage = { ...reklamacja.chat.lastMessage, createdAt: '2026-12-03T11:49:45Z' };
  pobierzSprawy.mockResolvedValue({ sprawy: [{ ...reklamacja, chat: { lastMessage } }] });
  await odswiez();
  expect(pobierzCzatSprawy).toHaveBeenCalledTimes(2);
});

it.each([
  [null, 'do-odpowiedzi'],
  [reklamacja.chat.lastMessage, 'do-odpowiedzi'],
  [{ status: 'SELLER_REPLIED' }, 'zalatwione'],
  [{ status: 'ALLEGRO_ADVISOR_REPLIED' }, 'do-odpowiedzi'],
  [{ author: { role: 'SELLER' } }, 'zalatwione'],
])('przypisuje reklamację bez historii według ostatniej wiadomości %j', async (lastMessage, zakladka) => {
  pobierzSprawy.mockResolvedValue({ sprawy: [{ ...reklamacja, chat: { lastMessage } }] });
  pobierzCzatSprawy.mockResolvedValue([]);
  await odswiez();
  expect(rozmowy.czatSprawy(db, kanal, reklamacja.id)).toEqual([]);
  expect(rozmowy.rozmowySpraw(db, { teraz })[0]).toMatchObject({ zakladka, mozeOdpisac: true });
});

it('ponawia nieudane pobranie czatu przy tej samej dacie sprawy', async () => {
  pobierzCzatSprawy.mockRejectedValueOnce(new Error('HTTP 503'));
  expect((await odswiez()).bledy).toHaveLength(1);
  expect((await odswiez()).bledy).toEqual([]);
  expect(pobierzCzatSprawy).toHaveBeenCalledTimes(2);
  expect(rozmowy.czatSprawy(db, kanal, reklamacja.id)).toHaveLength(chat.length);
});

it('zamyka oczekiwanie po wysłaniu odpowiedzi z panelu i otwiera je po nowej wiadomości kupującego', async () => {
  await odswiez();
  const rozmowa = () => rozmowy.rozmowySpraw(db, { teraz }).find((r) => r.id === 'sprawa:' + reklamacja.id);
  const zapisz = db.prepare(`
    INSERT INTO allegro_odpowiedzi (kanal, thread_id, rodzaj, tresc, zapisany_at, wyslany_at)
    VALUES (?, ?, 'reczna', 'Doślemy rozetę.', ?, ?)
  `);
  const odpowiedzAt = '2026-12-03T12:00:00Z';
  zapisz.run('allegro_polcien2', rozmowa().id, odpowiedzAt, odpowiedzAt);
  zapisz.run(kanal, rozmowa().id, odpowiedzAt, null);
  zapisz.run(kanal, rozmowa().id, chat[0].createdAt, chat[0].createdAt);
  expect(rozmowa().zakladka).toBe('do-odpowiedzi');
  zapisz.run(kanal, rozmowa().id, odpowiedzAt, odpowiedzAt);
  expect(rozmowa()).toMatchObject({ zakladka: 'zalatwione', czekaOd: null });

  const nowa = { ...chat[0], id: 'nowa', createdAt: '2026-12-03T12:05:00Z' };
  pobierzSprawy.mockResolvedValue({
    sprawy: [{ ...reklamacja, chat: { lastMessage: { createdAt: nowa.createdAt, status: 'BUYER_REPLIED' } } }],
  });
  pobierzCzatSprawy.mockResolvedValue([nowa, ...chat]);
  await odswiez();
  expect(rozmowa()).toMatchObject({ zakladka: 'do-odpowiedzi', czekaOd: nowa.createdAt });
});

it('po błędzie czatu zapisuje pozostałe sprawy z tego konta', async () => {
  pobierzCzatSprawy.mockRejectedValueOnce(new Error('HTTP 503'));
  const druga = { ...reklamacja, id: zamknieta.id };
  pobierzSprawy.mockResolvedValueOnce({ sprawy: [reklamacja, druga] });
  expect(await odswiez()).toEqual({ zapisane: 2, bledy: [expect.stringContaining('HTTP 503')] });
  expect(pobierzCzatSprawy).toHaveBeenNthCalledWith(2, druga.id);
  expect(rozmowy.czatSprawy(db, kanal, druga.id)).toHaveLength(4);
});
