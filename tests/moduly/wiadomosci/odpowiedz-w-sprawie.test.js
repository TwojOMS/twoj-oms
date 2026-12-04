import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { dowody, zapiszWatek } from '../../../src/oms/db/allegro-watki.js';
import { zapiszUstawienia } from '../../../src/oms/db/ustawienia.js';
import { KLUCZE, MAKS_ZNAKOW_WIADOMOSCI } from '../../../src/domena/ustawienia-formulki.js';
import { createCzuwaczFormulki } from '../../../src/moduly/wiadomosci/services/czuwacz-formulki.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { issues } from '../../fixtures/allegro-issues/issues-lista.json';

const kanal = 'allegro_polcien';
const issueId = issues[0].id;
const threadId = 'sprawa:' + issueId;
const url = '/wiadomosci/' + kanal + '/' + encodeURIComponent(threadId);
const tresc = 'Doślemy element montażowy.';
const teraz = () => new Date('2026-12-03T22:00:00Z');

let db;
let app;
let wyslijWiadomoscWSprawie;
let wyslijWiadomosc;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  db = openOmsDb(':memory:');
  wyslijWiadomoscWSprawie = vi.fn(async () => {
    expect(dowody(db, kanal, threadId)[0]).toMatchObject({ rodzaj: 'reczna', tresc, wyslany_at: null });
    return { id: 'm1' };
  });
  wyslijWiadomosc = vi.fn();
  app = buildOmsServer({
    db,
    config: { auth: { user: 'operator', pass: 'test' }, klienciZbiorczy: [] },
    klienciWiadomosci: { [kanal]: { wyslijWiadomoscWSprawie, wyslijWiadomosc } },
  });
  const wpis = db.prepare(
    'INSERT INTO allegro_sprawy(kanal, issue_id, status, pobrany_at, czat_aktywny) VALUES(?,?,?,?,?)',
  );
  for (const s of issues)
    wpis.run(kanal, s.id, s.currentState.status, teraz().toISOString(), Number(s.currentState.chatActive));
});

afterEach(async () => {
  await app.close();
  db.close();
  vi.useRealTimers();
});

const headers = {
  authorization: 'Basic ' + Buffer.from('operator:test').toString('base64'),
  origin: 'http://localhost',
};
const post = (sciezka, payload = { tresc }) =>
  app.inject({
    method: 'POST',
    url: sciezka,
    headers,
    payload,
  });
async function poTerminie() {
  vi.setSystemTime(new Date(Date.now() + 3_000));
  await (await app.usluga('wiadomosci', 'wysylkaOdroczona')).przebieg();
}

it('po terminie wysyła przez klienta spraw i oznacza dowód jako wysłany', async () => {
  const r = await post(url + '/odpowiedz');
  expect(r.statusCode).toBe(302);
  expect(wyslijWiadomoscWSprawie).not.toHaveBeenCalled();
  expect(r.headers.location).toBe(url + '?wysylka=' + dowody(db, kanal, threadId)[0].id);
  await poTerminie();
  expect(wyslijWiadomoscWSprawie).toHaveBeenCalledExactlyOnceWith(issueId, tresc, []);
  expect(wyslijWiadomosc).not.toHaveBeenCalled();
  const [dowod] = dowody(db, kanal, threadId);
  expect(dowod.wyslany_at).toBeTruthy();
});

it('odmawia odpowiedzi na zamkniętym czacie sprawy', async () => {
  const zamknieta = '/wiadomosci/' + kanal + '/sprawa:' + issues[1].id;
  const odmowa = await post(zamknieta + '/odpowiedz');
  expect(odmowa.statusCode).toBe(409);
  expect(odmowa.body).toContain('Allegro zamknęło czat tej sprawy');
  expect(wyslijWiadomoscWSprawie).not.toHaveBeenCalled();
  expect(db.prepare('SELECT count(*) AS n FROM allegro_odpowiedzi').get().n).toBe(0);
});

it('odmawia ręcznego zamknięcia sprawy nawet wtedy, gdy jest też w lustrze jako wątek', async () => {
  zapiszWatek(db, {
    kanal,
    threadId,
    interlocutorLogin: 'mola-lniana',
    lastMessageDateTime: teraz().toISOString(),
    typ: 'COMMON',
    pobranyAt: teraz().toISOString(),
  });
  const odmowa = await post(url + '/zamknij', {});
  expect.soft(odmowa.statusCode).toBe(409);
  expect.soft(odmowa.body).toContain('Stan sprawy zmienia się w Allegro.');
  expect(wyslijWiadomoscWSprawie).not.toHaveBeenCalled();
  expect(db.prepare('SELECT * FROM allegro_zamkniecia').all()).toEqual([]);
});

it('przy aktywnej sprawie odmawia pustej i zbyt długiej treści', async () => {
  for (const payload of [{ tresc: '   ' }, { tresc: 'a'.repeat(MAKS_ZNAKOW_WIADOMOSCI + 1) }]) {
    expect((await post(url + '/odpowiedz', payload)).statusCode).toBe(400);
  }
  expect(wyslijWiadomoscWSprawie).not.toHaveBeenCalled();
  expect(dowody(db, kanal, threadId)).toHaveLength(0);
});

it('odmowę Allegro po zmianie stanu czatu zapisuje w dowodzie i zwraca 409', async () => {
  wyslijWiadomoscWSprawie.mockRejectedValueOnce(Object.assign(new Error('HTTP 409'), { status: 409 }));
  const przekierowanie = await post(url + '/odpowiedz');
  expect(przekierowanie.statusCode).toBe(302);
  await poTerminie();
  const r = await app.inject({ url: przekierowanie.headers.location, headers });
  expect(r.statusCode).toBe(409);
  expect(r.body).toContain('Allegro zamknęło czat tej sprawy');
  expect(dowody(db, kanal, threadId)).toMatchObject([{ wyslany_at: null, blad: expect.stringContaining('HTTP 409') }]);
});

it.each(['Allegro: HTTP 409 przy /sale/issues/attachments', 'Allegro: HTTP 503 przy wgrywaniu załącznika sprawy.'])(
  'pokazuje pewną odmowę wysyłki, gdy zapisano błąd załącznika sprawy: %s',
  async (blad) => {
    wyslijWiadomoscWSprawie.mockRejectedValueOnce(new Error(blad));
    const przekierowanie = await post(url + '/odpowiedz');
    expect(przekierowanie.statusCode).toBe(302);
    await poTerminie();
    const r = await app.inject({ url: przekierowanie.headers.location, headers });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('<strong>Nie wysłano:</strong> ' + blad);
    expect(r.body).toContain(tresc + '</textarea>');
    expect(r.body).not.toContain('Brak potwierdzenia wysłania');
  },
);

it('zachowuje niepewny wynik, gdy błąd POST wiadomości wspomina załącznik', async () => {
  wyslijWiadomoscWSprawie.mockRejectedValueOnce(
    new Error(`Allegro: HTTP 503 przy /sale/issues/${issueId}/message: Błąd załącznika sprawy.`),
  );
  const przekierowanie = await post(url + '/odpowiedz');
  expect(przekierowanie.statusCode).toBe(302);
  await poTerminie();
  const r = await app.inject({ url: przekierowanie.headers.location, headers });
  expect(r.statusCode).toBe(502);
  expect(r.body).toContain('Brak potwierdzenia wysłania');
  expect(r.body).not.toContain('Nie wysłano:');
});

it('czuwacz pomija sprawę także wtedy, gdy jest w lustrze jako wątek COMMON', async () => {
  zapiszUstawienia(
    db,
    {
      [KLUCZE.wlaczony]: '1',
      [KLUCZE.tresc]: 'Dziękujemy, odpiszemy rano.',
      [KLUCZE.od]: '18',
      [KLUCZE.do]: '8',
      [KLUCZE.dni]: '0,1,2,3,4,5,6',
      [KLUCZE.karencja]: '10',
    },
    teraz().toISOString(),
  );
  for (const id of [threadId, 'zwykly'])
    zapiszWatek(db, {
      kanal,
      threadId: id,
      interlocutorLogin: 'kup',
      lastMessageDateTime: '2026-12-03T21:30:00Z',
      typ: 'COMMON',
      przeczytany: 0,
      ostatniaOdKupujacego: 1,
      ostatniaTresc: 'Pytanie',
      pobranyAt: teraz().toISOString(),
    });
  await createCzuwaczFormulki({ db, klienci: { [kanal]: { wyslijWiadomosc } }, teraz }).przebieg();
  expect(wyslijWiadomosc).toHaveBeenCalledExactlyOnceWith('zwykly', 'Dziękujemy, odpiszemy rano.');
  expect(dowody(db, kanal, threadId)).toHaveLength(0);
});
