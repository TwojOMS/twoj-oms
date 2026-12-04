import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { wykonajMigracje } from '../../../src/core/baza.ts';
import { modulWiadomosci } from '../../../src/moduly/wiadomosci/modul.ts';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { wiadomosciWatku, zalacznikiWatku, zapiszWiadomosci } from '../../../src/oms/db/allegro-watki.js';
import { messages } from '../../fixtures/allegro-messaging/messaging-wiadomosci.json';

const kanal = 'test-alfa';
const threadId = messages[0].thread.id;
const teraz = '2026-11-17T13:00:00Z';
const [wiadomoscZPdf, wiadomoscZeZdjeciem, pytanie] = messages;
const idPdf = '0b7e5d41-2f6a-4c38-8e90-1a2b3c4d5e6f';
const idZdjecia = '9c8b7a65-4d3e-4f21-a0b9-c8d7e6f5a4b3';

let db;
beforeEach(() => {
  db = openOmsDb(':memory:');
});
afterEach(() => db.close());

it('migracja zakłada częściowy indeks używany do odczytu prób wymagających potwierdzenia', () => {
  wykonajMigracje(db, [modulWiadomosci]);
  const indeks = 'allegro_odpowiedzi_przejeta';
  expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?").get(indeks)?.name).toBe(indeks);
  const plan = db
    .prepare(
      `EXPLAIN QUERY PLAN
    SELECT id, kanal, thread_id, tresc FROM allegro_odpowiedzi
    WHERE przejeta_at IS NOT NULL AND wyslany_at IS NULL AND (blad IS NULL OR blad = ?)
      AND julianday(przejeta_at) <= julianday(?)
    ORDER BY julianday(przejeta_at), id
  `,
    )
    .all('Brak potwierdzenia', teraz);
  expect(plan.map(({ detail }) => detail)).toEqual(
    expect.arrayContaining([expect.stringContaining(`SEARCH allegro_odpowiedzi USING INDEX ${indeks}`)]),
  );
});

it('odczyt wszystkich przejętych prób korzysta z istniejącego indeksu wątku', () => {
  wykonajMigracje(db, [modulWiadomosci]);
  const plan = db
    .prepare(
      `
      EXPLAIN QUERY PLAN
      SELECT id, tresc, przejeta_at, wyslany_at, blad FROM allegro_odpowiedzi
      WHERE kanal = ? AND thread_id = ? AND przejeta_at IS NOT NULL
      ORDER BY julianday(przejeta_at), id
    `,
    )
    .all(kanal, threadId);
  expect(plan.map(({ detail }) => detail)).toEqual(
    expect.arrayContaining([expect.stringContaining('SEARCH allegro_odpowiedzi USING INDEX allegro_odpowiedzi_watek')]),
  );
});

it('rozszerza schemat wiadomości, spraw i odpowiedzi, zachowując wcześniejsze wiersze', () => {
  wykonajMigracje(db, [{ ...modulWiadomosci, migracje: modulWiadomosci.migracje.filter((m) => m.numer <= 1) }]);
  db.exec(`
    INSERT INTO allegro_wiadomosci (kanal, thread_id, message_id, od_kupujacego, tresc, utworzona_at)
      VALUES ('test-alfa', 'watek', 'pytanie', 1, 'Czy wysyłka jest jutro?', '${teraz}');
    INSERT INTO allegro_sprawy (kanal, issue_id, typ, status, buyer_login, zamowienie_id, opened_date, pobrany_at)
      VALUES ('test-alfa', 'sprawa', 'DISPUTE', 'DISPUTE_CLOSED', 'lampa-cma-fan', 'zamowienie', '${teraz}', '${teraz}');
    INSERT INTO allegro_odpowiedzi (kanal, thread_id, rodzaj, tresc, zapisany_at, wyslany_at)
      VALUES ('test-alfa', 'watek', 'reczna', 'Tak, wysyłka jest jutro.', '${teraz}', '${teraz}');
    INSERT INTO allegro_zamkniecia (kanal, thread_id, zamkniete_do, zamkniete_at)
      VALUES ('test-alfa', 'watek', '${teraz}', '${teraz}');
  `);
  const tabele = {
    allegro_wiadomosci: { typ: null, zamowienie_id: null, oferta_id: null, wiecej_zalacznikow: 0 },
    allegro_sprawy: { termin: null, czat_aktywny: null, aktualizacja_at: null },
    allegro_odpowiedzi: { wyslij_po: null, cofnieta_at: null, przejeta_at: null },
    allegro_zamkniecia: {},
  };
  const odczyty = Object.entries(tabele).map(([tabela, nowePola]) => {
    const odczytaj = () => db.prepare(`SELECT * FROM ${tabela}`).all();
    return { odczytaj, oczekiwane: odczytaj().map((wiersz) => ({ ...wiersz, ...nowePola })) };
  });

  expect(
    wykonajMigracje(db, [{ ...modulWiadomosci, migracje: modulWiadomosci.migracje.filter((m) => m.numer <= 2) }]),
  ).toContainEqual(expect.objectContaining({ modul: 'wiadomosci', numer: 2, tryb: 'wykonana' }));
  for (const { odczytaj, oczekiwane } of odczyty) expect(odczytaj()).toEqual(oczekiwane);

  const kolumny = (tabela) =>
    db
      .prepare('SELECT name FROM pragma_table_info(?)')
      .all(tabela)
      .map((w) => w.name);
  expect(kolumny('allegro_wiadomosci_zalaczniki')).toEqual([
    'id',
    'kanal',
    'thread_id',
    'message_id',
    'allegro_id',
    'nazwa',
    'mime',
    'status_allegro',
    'rozmiar',
    'sha256',
    'stan',
    'proby',
    'blad',
    'pobrany_at',
  ]);
  expect(kolumny('allegro_sprawy_czat')).toEqual([
    'kanal',
    'issue_id',
    'message_id',
    'rola',
    'login',
    'tresc',
    'utworzona_at',
    'zalaczniki_json',
  ]);
  const plan = db
    .prepare(
      `
    EXPLAIN QUERY PLAN SELECT * FROM allegro_odpowiedzi
    WHERE wyslij_po <= ? AND wyslany_at IS NULL AND cofnieta_at IS NULL
  `,
    )
    .all(teraz);
  expect(plan.map((w) => w.detail).join('\n')).toMatch(/SEARCH allegro_odpowiedzi USING INDEX .*\(wyslij_po<\?\)/);
});

describe('lustro wiadomości Allegro', () => {
  beforeEach(() => wykonajMigracje(db, [modulWiadomosci]));

  it('zapisuje typ, kontekst zamówienia i oferty oraz znacznik dodatkowych załączników', () => {
    zapiszWiadomosci(db, kanal, threadId, messages);
    expect(wiadomosciWatku(db, kanal, threadId)[0]).toMatchObject({
      message_id: pytanie.id,
      od_kupujacego: 1,
      tresc: pytanie.text,
      utworzona_at: pytanie.createdAt,
      typ: 'ASK_QUESTION',
      zamowienie_id: pytanie.relatesTo.order.id,
      oferta_id: null,
      wiecej_zalacznikow: 0,
    });

    zapiszWiadomosci(db, kanal, threadId, [
      {
        ...pytanie,
        type: 'MESSAGE_CENTER',
        relatesTo: { offer: { id: 'oferta-abazur' } },
        hasAdditionalAttachments: true,
      },
    ]);
    const wynik = wiadomosciWatku(db, kanal, threadId);
    expect(wynik).toHaveLength(messages.length);
    expect(wynik[0]).toMatchObject({
      typ: 'MESSAGE_CENTER',
      zamowienie_id: null,
      oferta_id: 'oferta-abazur',
      wiecej_zalacznikow: 1,
    });
  });

  it('zapisuje załączniki według identyfikatora ze ścieżki URL i pomija puste ścieżki', () => {
    const [pdf] = wiadomoscZPdf.attachments;
    zapiszWiadomosci(db, kanal, threadId, [
      {
        ...wiadomoscZPdf,
        attachments: [
          { ...pdf, url: `${pdf.url}?parametr=/inny-segment#fragment` },
          { ...pdf, url: undefined },
          { ...pdf, url: `${pdf.url}/?parametr=wartosc` },
          { ...pdf, url: 'https://upload.allegro.pl' },
        ],
      },
      wiadomoscZeZdjeciem,
      pytanie,
    ]);
    expect(db.prepare('SELECT * FROM allegro_wiadomosci_zalaczniki ORDER BY id').all()).toEqual([
      expect.objectContaining({
        kanal,
        thread_id: threadId,
        message_id: wiadomoscZPdf.id,
        allegro_id: idPdf,
        nazwa: pdf.fileName,
        mime: 'application/pdf',
        status_allegro: 'SAFE',
        stan: 'czeka',
        proby: 0,
      }),
      expect.objectContaining({ message_id: wiadomoscZeZdjeciem.id, allegro_id: idZdjecia, stan: 'czeka' }),
    ]);
  });

  it('ponowny zapis aktualizuje tylko status Allegro i zachowuje wynik pobrania', () => {
    zapiszWiadomosci(db, kanal, threadId, messages);
    db.prepare(
      `UPDATE allegro_wiadomosci_zalaczniki
      SET stan = 'pobrany', proby = 2, sha256 = 'testowy-skrot', rozmiar = 250, pobrany_at = ? WHERE allegro_id = ?`,
    ).run(teraz, idPdf);
    const odczytaj = () => db.prepare('SELECT * FROM allegro_wiadomosci_zalaczniki ORDER BY id').all();
    const przed = odczytaj();
    zapiszWiadomosci(db, kanal, threadId, [
      {
        ...wiadomoscZPdf,
        attachments: [{ ...wiadomoscZPdf.attachments[0], fileName: 'inna.pdf', mimeType: 'image/png', status: 'INNY' }],
      },
      wiadomoscZeZdjeciem,
      pytanie,
    ]);
    expect(odczytaj()).toEqual([{ ...przed[0], status_allegro: 'INNY' }, przed[1]]);
  });

  it('oddaje metadane tylko dla wybranego kanału i wątku, w kolejności id', () => {
    zapiszWiadomosci(db, 'test-beta', threadId, messages);
    zapiszWiadomosci(db, kanal, 'inny-watek', [{ ...wiadomoscZPdf, id: 'inna-wiadomosc' }]);
    zapiszWiadomosci(db, kanal, threadId, messages);
    const wynik = zalacznikiWatku(db, kanal, threadId);
    expect(wynik).toEqual([
      {
        id: expect.any(Number),
        messageId: wiadomoscZPdf.id,
        allegroId: idPdf,
        nazwa: wiadomoscZPdf.attachments[0].fileName,
        mime: 'application/pdf',
        statusAllegro: 'SAFE',
        rozmiar: null,
        sha256: null,
        stan: 'czeka',
        proby: 0,
        blad: null,
        pobranyAt: null,
      },
      {
        id: expect.any(Number),
        messageId: wiadomoscZeZdjeciem.id,
        allegroId: idZdjecia,
        nazwa: wiadomoscZeZdjeciem.attachments[0].fileName,
        mime: 'image/jpeg',
        statusAllegro: 'SAFE',
        rozmiar: null,
        sha256: null,
        stan: 'czeka',
        proby: 0,
        blad: null,
        pobranyAt: null,
      },
    ]);
    expect(wynik[0].id).toBeLessThan(wynik[1].id);
  });

  it('zapisuje załącznik bez nazwy pod nazwą zastępczą i nie gubi wiadomości', () => {
    zapiszWiadomosci(db, kanal, threadId, [
      wiadomoscZPdf,
      { ...wiadomoscZeZdjeciem, attachments: [{ ...wiadomoscZeZdjeciem.attachments[0], fileName: null }] },
    ]);
    expect(wiadomosciWatku(db, kanal, threadId)).toHaveLength(2);
    expect(zalacznikiWatku(db, kanal, threadId).map((z) => z.nazwa)).toEqual([
      wiadomoscZPdf.attachments[0].fileName,
      'zalacznik',
    ]);
  });
});
