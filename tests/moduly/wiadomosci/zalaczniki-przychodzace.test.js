import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zalacznikiWatku, zapiszWiadomosci } from '../../../src/oms/db/allegro-watki.js';
import { createAtrapaAllegro } from '../../../deploy/proba/atrapy/kanaly.mjs';
import { createAllegroClient } from '../../../src/oms/allegro/client.js';
import { modulRdzen } from '../../../src/moduly/rdzen/modul.ts';
import { modulWiadomosci } from '../../../src/moduly/wiadomosci/modul.ts';
import { registerWiadomosciRoutes } from '../../../src/moduly/wiadomosci/trasy/wiadomosci.js';
import {
  createPobieranieZalacznikow,
  katalogZalacznikow,
} from '../../../src/moduly/wiadomosci/services/pobieranie-zalacznikow.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';

const kanal = 'allegro_fikcja';
const threadId = 'lampa-cma';
const teraz = () => new Date('2026-10-12T12:00:00Z');
const auth = { user: 'operator', pass: 'atrapa' };
const headers = { authorization: `Basic ${Buffer.from('operator:atrapa').toString('base64')}` };
const jpeg = Buffer.from([255, 216, 255, 0, 255, 217]);
let db, katalog, app;

beforeEach(async () => {
  db = openOmsDb(':memory:', { moduly: [modulRdzen, modulWiadomosci] });
  katalog = await mkdtemp(join(tmpdir(), 'zalaczniki-wiadomosci-'));
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  db.close();
  await rm(katalog, { recursive: true, force: true });
});

function dodaj({ id = 'plik', nazwa = 'zdjecie.jpg', status = 'SAFE', stan = 'czeka' } = {}) {
  return Number(
    db
      .prepare(
        `INSERT INTO allegro_wiadomosci_zalaczniki
        (kanal, thread_id, message_id, allegro_id, nazwa, status_allegro, stan) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(kanal, threadId, 'wiadomosc', id, nazwa, status, stan).lastInsertRowid,
  );
}
const zapisane = () => zalacznikiWatku(db, kanal, threadId);
const pobieranie = (pobierzZalacznikWiadomosci) =>
  createPobieranieZalacznikow({ db, klienci: { [kanal]: { pobierzZalacznikWiadomosci } }, katalog, teraz });
const get = (id, suffix = '', konto = kanal, watek = threadId) =>
  app.inject({ url: `/wiadomosci/${konto}/${watek}/zalacznik/${id}${suffix}`, headers });
const obraz = async () => ({ bajty: jpeg, mime: 'text/html' });

it('wybiera skonfigurowany katalog albo katalog obok bazy', () => {
  expect(katalogZalacznikow({ OMS_KATALOG_ZALACZNIKOW: katalog })).toBe(katalog);
  expect(katalogZalacznikow({ OMS_KATALOG_ZALACZNIKOW: '', OMS_DB_PATH: '/test/oms.sqlite' })).toBe(
    '/test/zalaczniki-wiadomosci',
  );
  expect(katalogZalacznikow({})).toBe('/data-oms/zalaczniki-wiadomosci');
});

it('zapisuje JPEG z atrapy pod SHA-256, z metadanymi wyznaczonymi z treści', async () => {
  const atrapa = createAtrapaAllegro({ db, kanal, env: { OMS_TRYB: 'proba' } });
  expect(atrapa.pobierzZalacznikWiadomosci).toBeTypeOf('function');
  dodaj();
  const { bajty } = await atrapa.pobierzZalacznikWiadomosci('plik');
  const sha256 = createHash('sha256').update(bajty).digest('hex');
  expect(await pobieranie(atrapa.pobierzZalacznikWiadomosci).przebieg()).toEqual({ pobrane: 1, bledy: [] });
  expect(zapisane()[0]).toMatchObject({
    stan: 'pobrany',
    sha256,
    mime: 'image/jpeg',
    rozmiar: bajty.length,
    pobranyAt: teraz().toISOString(),
  });
  expect(await readFile(join(katalog, sha256))).toEqual(bajty);
  expect(await readdir(katalog)).toEqual([sha256]);
});

it.each([404, 503])('po trzech HTTP %s kończy próby i pozwala pobrać następny plik', async (status) => {
  const id = dodaj({ nazwa: 'prywatna-nazwa.jpg' });
  dodaj({ id: 'drugi' });
  const klient = vi.fn(async (id) => {
    if (id === 'plik') throw Object.assign(new Error('prywatna-nazwa.jpg'), { status });
    return obraz();
  });
  const p = pobieranie(klient);
  expect(await p.przebieg()).toEqual({ pobrane: 1, bledy: [`${id}: HTTP_${status}`] });
  for (const proby of [1, 2, 3]) {
    expect(zapisane()[0]).toMatchObject({ stan: proby === 3 ? 'blad' : 'czeka', proby });
    if (proby < 3) await p.przebieg();
  }
  expect(zapisane()[1]).toMatchObject({ stan: 'pobrany', mime: 'image/jpeg' });
  expect(await p.przebieg()).toEqual({ pobrane: 0, bledy: [] });
  expect(klient.mock.calls.flat()).toEqual(['plik', 'drugi', 'plik', 'plik']);
});

it.each(['UNSAFE', 'EXPIRED'])('odrzuca status %j bez wysyłania żądania', async (status) => {
  dodaj({ status });
  const klient = vi.fn(obraz);
  await pobieranie(klient).przebieg();
  expect(klient).not.toHaveBeenCalled();
  expect(zapisane()[0]).toMatchObject({ stan: 'odrzucony', proby: 0, blad: 'STATUS_ALLEGRO' });
});

function zapiszStatus(status) {
  zapiszWiadomosci(db, kanal, threadId, [
    { id: 'wiadomosc', attachments: [{ url: 'https://upload.allegro.pl/plik', fileName: 'zdjecie.jpg', status }] },
  ]);
}

it.each(['NEW', 'NIEZNANY', null])('czeka bez próby na SAFE po statusie %j', async (status) => {
  zapiszStatus(status);
  const klient = vi.fn(obraz);
  const p = pobieranie(klient);
  await p.przebieg();
  expect(klient).not.toHaveBeenCalled();
  expect(zapisane()[0]).toMatchObject({ stan: 'czeka', proby: 0, blad: null });
  zapiszStatus('SAFE');
  await p.przebieg();
  expect(klient).toHaveBeenCalledExactlyOnceWith('plik');
  expect(zapisane()[0]).toMatchObject({ stan: 'pobrany', proby: 1 });
});

it('przywraca odrzucony przez status plik po zmianie na SAFE i zachowuje pobrany plik', async () => {
  zapiszStatus('NEW');
  db.prepare("UPDATE allegro_wiadomosci_zalaczniki SET stan = 'odrzucony', blad = 'STATUS_ALLEGRO'").run();
  zapiszStatus('SAFE');
  expect(zapisane()[0]).toMatchObject({ stan: 'czeka', blad: null });
  const klient = vi.fn(obraz);
  const p = pobieranie(klient);
  await p.przebieg();
  zapiszStatus('NEW');
  zapiszStatus('SAFE');
  await p.przebieg();
  expect(klient).toHaveBeenCalledOnce();
  expect(zapisane()[0]).toMatchObject({ stan: 'pobrany', proby: 1 });
});

it('pliki czekające na zmianę statusu nie zajmują limitu pobrań', async () => {
  for (let i = 0; i < 20; i++) dodaj({ id: `nowy-${i}`, status: 'NEW' });
  dodaj({ id: 'gotowy' });
  const klient = vi.fn(obraz);
  expect(await pobieranie(klient).przebieg()).toEqual({ pobrane: 1, bledy: [] });
  expect(klient).toHaveBeenCalledExactlyOnceWith('gotowy');
});

it.each(['<html>strona</html>', '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'nieznany format'])(
  'odrzuca treść %s pomimo nazwy i nagłówka JPEG',
  async (tresc) => {
    dodaj();
    await pobieranie(async () => ({ bajty: Buffer.from(tresc), mime: 'image/jpeg' })).przebieg();
    expect(zapisane()[0]).toMatchObject({ stan: 'odrzucony' });
    expect(await readdir(katalog)).toEqual([]);
  },
);

it('odrzuca strumień 21 MiB bez Content-Length po jednej próbie', async () => {
  dodaj();
  const porcja = new Uint8Array(1024 * 1024);
  let pozostalo = 21;
  const stream = new ReadableStream({
    pull(controller) {
      if (pozostalo-- > 0) controller.enqueue(porcja);
      else controller.close();
    },
  });
  const fetchImpl = vi.fn(async () => new Response(stream));
  const klient = createAllegroClient({
    ustawienia: { api: 'https://api.przyklad.invalid', userAgent: 'PrzykladowyPanel/1.0' },
    tokeny: { waznyToken: async () => 'atrapa' },
    fetchImpl,
  });
  const p = pobieranie(klient.pobierzZalacznikWiadomosci);
  await p.przebieg();
  await p.przebieg();
  expect(zapisane()[0]).toMatchObject({ stan: 'odrzucony', blad: 'ZA_DUZY', proby: 1 });
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(await readdir(katalog)).toEqual([]);
});

it('pobiera najwyżej 20 plików w jednym przebiegu', async () => {
  for (let i = 1; i <= 21; i += 1) dodaj({ id: `plik-${i}` });
  const klient = vi.fn(obraz);
  expect(await pobieranie(klient).przebieg()).toEqual({ pobrane: 20, bledy: [] });
  expect(klient).toHaveBeenCalledTimes(20);
  expect(zapisane().at(-1).stan).toBe('czeka');
});

it('udostępnia tylko pobrany plik z danego konta i wątku, z prywatną pamięcią podręczną', async () => {
  app = buildOmsServer({ db, config: { auth }, env: { OMS_KATALOG_ZALACZNIKOW: katalog } });
  const id = dodaj({ nazwa: '../obca\r\nnazwa.jpg' });
  const idBledu = dodaj({ id: 'blad', stan: 'blad' });
  expect((await get(id)).statusCode).toBe(404);
  await pobieranie(obraz).przebieg();
  expect((await get(id, '', kanal, 'inny-watek')).statusCode).toBe(404);
  expect((await get(id, '', 'inne-konto')).statusCode).toBe(404);
  expect((await get(idBledu)).statusCode).toBe(404);
  expect((await app.inject({ url: `/wiadomosci/${kanal}/${threadId}/zalacznik/${id}` })).statusCode).toBe(401);

  const r = await get(id);
  expect(r.statusCode).toBe(200);
  expect(r.rawPayload).toEqual(jpeg);
  expect(r.headers).toMatchObject({
    'content-type': 'image/jpeg',
    'x-content-type-options': 'nosniff',
    'content-disposition': 'inline; filename="zalacznik"',
    'cache-control': 'private',
  });
  db.prepare('UPDATE allegro_wiadomosci_zalaczniki SET nazwa = ? WHERE id = ?').run('Żółty "abażur".jpg', id);
  const pobrany = await get(id, '?pobierz=1');
  expect(pobrany.statusCode).toBe(200);
  expect(pobrany.headers['content-disposition']).toMatch(
    /^attachment; .*filename\*=UTF-8''%C5%BB%C3%B3%C5%82ty%20%22aba%C5%BCur%22\.jpg$/,
  );
  await unlink(join(katalog, zapisane()[0].sha256));
  expect((await get(id)).statusCode).toBe(404);
});

it('trasa załącznika sama wysyła nosniff bez globalnych nagłówków panelu', async () => {
  app = Fastify();
  registerWiadomosciRoutes(app, { db, katalog });
  const id = dodaj();
  await pobieranie(obraz).przebieg();
  const r = await get(id);
  expect(r.statusCode).toBe(200);
  expect(r.headers['x-content-type-options']).toBe('nosniff');
  expect(r.headers['content-security-policy']).toBe('sandbox');
});

it('w przebiegu pollera zapisuje świeżą wiadomość, pobiera plik i podaje go lokalną trasą', async () => {
  const klient = {
    pobierzWatki: async () => ({ watki: [{ id: threadId, lastMessageDateTime: teraz().toISOString() }], razem: 1 }),
    pobierzWiadomosci: async () => ({
      wiadomosci: [
        {
          id: 'pytanie',
          createdAt: teraz().toISOString(),
          author: { isInterlocutor: true },
          attachments: [
            { url: 'https://upload.przyklad.invalid/zalaczniki/foto', status: 'SAFE', fileName: 'foto.jpg' },
          ],
        },
      ],
    }),
    pobierzZalacznikWiadomosci: vi.fn(obraz),
  };
  app = buildOmsServer({
    db,
    config: { auth },
    env: { OMS_KATALOG_ZALACZNIKOW: katalog },
    klienciWiadomosci: { [kanal]: klient },
  });
  const poller = await app.usluga('wiadomosci', 'pollerWiadomosci');
  await poller.przebieg();
  expect(zapisane()[0]).toMatchObject({ stan: 'pobrany', mime: 'image/jpeg' });
  expect((await get(zapisane()[0].id)).rawPayload).toEqual(jpeg);
  expect(klient.pobierzZalacznikWiadomosci).toHaveBeenCalledExactlyOnceWith('foto');
});
