import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { kontekstRozmowy } from '../../../src/moduly/wiadomosci/services/kontekst-rozmowy.js';
import { zrodlaRozmow } from '../../../src/moduly/wiadomosci/services/zrodla-rozmow.js';
import { zapiszWatek } from '../../../src/oms/db/allegro-watki.js';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';

const konto = 'allegro_polcien';
const idRozmowy = 'pytanie-o-fakture';
const login = 'lampa-cma-fan';
const data = '2026-02-01T10:00:00Z';
const numer = 'FV/AB/7';
const ksef = 'KSEF-ABAZUR';
const pdf = Buffer.from('%PDF-1.7\natrapa faktury');
const headers = { authorization: `Basic ${Buffer.from('tester:atrapa').toString('base64')}` };

let db, app, pobierzPdf;

beforeEach(() => {
  db = openOmsDb(':memory:');
  pobierzPdf = vi.fn(async () => pdf);
});

afterEach(async () => {
  await app?.close();
  app = null;
  db.close();
});

async function uruchom(infakt = { pobierzPdf }) {
  app = buildOmsServer({ db, infakt, config: { auth: { user: 'tester', pass: 'atrapa' } } });
  await app.ready();
}

function watek(kanal = konto) {
  zapiszWatek(db, {
    kanal,
    threadId: idRozmowy,
    interlocutorLogin: login,
    lastMessageDateTime: data,
    ostatniaOdKupujacego: true,
  });
  return zrodlaRozmow(db, { teraz: new Date(data) }).find((r) => r.kanal === kanal && r.id === idRozmowy);
}

function zamowienie({ sklep = konto, kupujacy = login, chce = 1, recznie = null } = {}) {
  return Number(
    db
      .prepare(
        `INSERT INTO zamowienia (sklep, zrodlo_id, numer, kwota_brutto, utworzone_at, klient_json, chce_fakture, chce_fakture_reczne)
       VALUES (?, ?, 'OMS-ABAZUR', '79.80', ?, ?, ?, ?)`,
      )
      .run(sklep, `zakup-${kupujacy}`, data, JSON.stringify({ login: kupujacy }), chce, recznie).lastInsertRowid,
  );
}

function faktura(id, { numerKsef = ksef, stan = null, dokument = 'dokument-abazur' } = {}) {
  db.prepare(
    `INSERT INTO faktury (zamowienie_id, program, dokument_id, numer, ksef_numer, allegro_wyslana_at,
                         allegro_weryfikacja, utworzona_at)
     VALUES (?, 'infakt', ?, ?, ?, ?, ?, ?)`,
  ).run(id, dokument, numer, numerKsef, stan ? data : null, stan, data);
}

const fakturaRozmowy = (rozmowa) => kontekstRozmowy(db, rozmowa).zamowienie.faktura;
const urlPdf = (kanal = konto) => `/wiadomosci/${kanal}/${idRozmowy}/faktura.pdf`;
const get = (url) => app.inject({ url, headers });

it('uwzględnia ręczną prośbę z karty mimo wyłączonej prośby źródłowej', async () => {
  await uruchom();
  zamowienie({ chce: 0, recznie: 1 });
  expect(fakturaRozmowy(watek())).toMatchObject({ chce: true, numer: null, ksef: null, maPdf: false });
});

it('zwraca pustą fakturę przy braku prośby i wystawionego dokumentu', async () => {
  await uruchom();
  zamowienie({ chce: 0 });
  expect(fakturaRozmowy(watek())).toBeNull();
});

it('przy fakturze bez numeru KSeF ukrywa dostępność PDF i odmawia pobrania', async () => {
  await uruchom();
  faktura(zamowienie(), { numerKsef: null });
  expect.soft(fakturaRozmowy(watek())).toMatchObject({ numer, ksef: null, maPdf: false });
  const odpowiedz = await get(urlPdf());
  expect(odpowiedz.statusCode).toBe(409);
  expect(odpowiedz.body).toContain('numeru KSeF');
  expect(pobierzPdf).not.toHaveBeenCalled();
});

it.each(['ACCEPTED', 'REJECTED', 'WAITING', null])('używa stanu z plakietki karty dla %s', async (stan) => {
  await uruchom();
  const id = zamowienie();
  faktura(id, { stan });
  const karta = await get(`/zamowienia/${id}`);
  expect(karta.statusCode).toBe(200);
  const plakietka = karta.body.match(
    /<span class="waga waga--(?:ok|blokada)"[^>]*>(Wysłana do Allegro[^<]*|Allegro odrzuciło plik)<\/span>/,
  )?.[1];
  if (stan) expect(plakietka).toBeTruthy();
  expect(fakturaRozmowy(watek()).allegro).toBe(plakietka ?? null);
  expect(pobierzPdf).not.toHaveBeenCalled();
});

it('pomija stan Allegro przy zamówieniu sklepowym', async () => {
  await uruchom();
  const sklep = 'sklep-polcien';
  faktura(zamowienie({ sklep }), { stan: 'ACCEPTED' });
  expect(fakturaRozmowy(watek(sklep))).toEqual({ chce: true, numer, allegro: null, ksef, maPdf: true });
});

it('zwraca PDF i nazwę pliku z faktury rozmowy mimo podanego obcego zamówienia', async () => {
  await uruchom();
  const id = zamowienie();
  faktura(id);
  const obce = zamowienie({ kupujacy: 'inny-kupujacy' });
  faktura(obce, { dokument: 'obcy-dokument' });
  watek();
  const odpowiedz = await get(`${urlPdf()}?zamowienieId=${obce}`);
  expect(odpowiedz.statusCode).toBe(200);
  expect(odpowiedz.headers['content-type']).toBe('application/pdf');
  expect(odpowiedz.headers['content-disposition']).toBe('attachment; filename="Faktura_FV_AB_7.pdf"');
  expect(odpowiedz.rawPayload).toEqual(pdf);
  expect(pobierzPdf).toHaveBeenCalledExactlyOnceWith('dokument-abazur');
});

it('nie pobiera PDF na żądanie HEAD', async () => {
  await uruchom();
  faktura(zamowienie());
  watek();

  expect((await app.inject({ method: 'HEAD', url: urlPdf(), headers })).statusCode).toBe(404);
  expect(pobierzPdf).not.toHaveBeenCalled();
});

it('odmawia bez zamówienia na koncie rozmowy', async () => {
  await uruchom();
  faktura(zamowienie({ sklep: 'allegro_inne' }));
  watek();
  const odpowiedz = await get(urlPdf());
  expect(odpowiedz.statusCode).toBe(404);
  expect(odpowiedz.body).toContain('zamówienia');
  expect(pobierzPdf).not.toHaveBeenCalled();
});

it('odmawia przy braku faktury', async () => {
  await uruchom();
  zamowienie();
  watek();
  const odpowiedz = await get(urlPdf());
  expect(odpowiedz.statusCode).toBe(404);
  expect(odpowiedz.body).toContain('faktury');
  expect(pobierzPdf).not.toHaveBeenCalled();
});

it('odmawia przy braku programu fakturowego', async () => {
  await uruchom(null);
  faktura(zamowienie());
  watek();
  const odpowiedz = await get(urlPdf());
  expect(odpowiedz.statusCode).toBe(409);
  expect(odpowiedz.body).toContain('programu fakturowego');
});

it('wymaga logowania jak pozostałe trasy Wiadomości', async () => {
  await uruchom();
  faktura(zamowienie());
  watek();
  expect((await app.inject({ url: urlPdf() })).statusCode).toBe(401);
  expect(pobierzPdf).not.toHaveBeenCalled();
});
