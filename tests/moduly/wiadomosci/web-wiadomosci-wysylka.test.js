import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { dowody, zapiszWatek, zapiszWiadomosci } from '../../../src/oms/db/allegro-watki.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';

const kanal = 'allegro_polcien';
const threadId = 'cma';
const url = '/wiadomosci/' + kanal + '/' + threadId;
const tresc = 'Doślemy element montażowy.';
const poczatek = new Date('2026-08-29T08:30:00Z');
const headers = {
  authorization: 'Basic ' + Buffer.from('operator:test').toString('base64'),
  origin: 'http://localhost',
};

let app, db, wyslijWiadomosc, wyslijWiadomoscWSprawie;
const get = (url) => app.inject({ url, headers });
const post = (url, payload) => app.inject({ method: 'POST', url, headers, payload });
const cofnij = (id) => post('/wiadomosci/odpowiedz/' + id + '/cofnij');
const dowod = () => dowody(db, kanal, threadId)[0];
const ustawCzas = (ms) => vi.setSystemTime(new Date(poczatek.getTime() + ms));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  ustawCzas(0);
  db = openOmsDb(':memory:');
  wyslijWiadomosc = vi.fn(async () => ({ id: 'm1' }));
  wyslijWiadomoscWSprawie = vi.fn();
  app = buildOmsServer({
    db,
    config: { auth: { user: 'operator', pass: 'test' } },
    klienciWiadomosci: { [kanal]: { wyslijWiadomosc, wyslijWiadomoscWSprawie } },
  });
  zapiszWatek(db, {
    kanal,
    threadId,
    interlocutorLogin: 'lampa-cma-fan',
    lastMessageDateTime: poczatek.toISOString(),
    ostatniaOdKupujacego: 1,
  });
});

afterEach(async () => {
  await app.close();
  db.close();
  vi.useRealTimers();
});

it('zapisuje termin i przekierowuje bez wysyłania przez klienta', async () => {
  const usluga = await app.usluga('wiadomosci', 'wysylkaOdroczona');
  const zaplanuj = vi.spyOn(usluga, 'zaplanuj');
  const r = await post(url + '/odpowiedz', { tresc });
  expect(wyslijWiadomosc).not.toHaveBeenCalled();
  expect(r.statusCode).toBe(302);
  expect(dowod()).toMatchObject({ tresc, wyslany_at: null, wyslij_po: '2026-08-29T08:30:03.000Z' });
  expect(zaplanuj).toHaveBeenCalledExactlyOnceWith(dowod().id);
  expect(r.headers.location).toBe(url + '?wysylka=' + dowod().id);
  expect((await get(r.headers.location)).body).not.toContain('name="potwierdzam"');
});

it('odczytuje czas do wysyłki z zapisanego terminu i chowa pasek po nim', async () => {
  const r = await post(url + '/odpowiedz', { tresc });
  expect(r.statusCode).toBe(302);
  ustawCzas(1_200);
  const { body } = await get(r.headers.location);
  expect(body).toMatch(/Wysyłka do lampa-cma-fan za <[^>]+>2<\/[^>]+> s/);
  expect(body).toContain('data-wyslij-po="2026-08-29T08:30:03.000Z"');
  expect(body).toMatch(/<progress[^>]*max="3"[^>]*value="1.8"/);
  expect(body).toContain('action="/wiadomosci/odpowiedz/' + dowod().id + '/cofnij"');
  ustawCzas(3_000);
  expect((await get(r.headers.location)).body).not.toContain('data-wyslij-po');
});

it('cofa przed terminem, odtwarza treść i nie wysyła jej w kolejnym przebiegu', async () => {
  const r = await post(url + '/odpowiedz', { tresc });
  expect(r.statusCode).toBe(302);
  const odwrot = await cofnij(dowod().id);
  expect(odwrot.statusCode).toBe(302);
  expect(odwrot.headers.location).toBe(url + '?szkic=' + dowod().id);
  expect((await get(odwrot.headers.location)).body).toContain(tresc + '</textarea>');
  expect((await get(r.headers.location)).body).not.toContain('data-wyslij-po');
  ustawCzas(5_000);
  await (await app.usluga('wiadomosci', 'wysylkaOdroczona')).przebieg();
  expect(wyslijWiadomosc).not.toHaveBeenCalled();
});

it('odmawia cofnięcia po wysłaniu', async () => {
  const r = await post(url + '/odpowiedz', { tresc });
  expect(r.statusCode).toBe(302);
  ustawCzas(3_000);
  const usluga = await app.usluga('wiadomosci', 'wysylkaOdroczona');
  await usluga.przebieg();
  await usluga.przebieg();
  expect(wyslijWiadomosc).toHaveBeenCalledExactlyOnceWith(threadId, tresc);
  const odmowa = await cofnij(dowod().id);
  expect(odmowa.statusCode).toBe(409);
  expect(odmowa.body).toContain('Już wysłane');
  expect((await get(r.headers.location)).body).not.toContain('data-wyslij-po');
});

it('odmawia odpowiedzi w sprawie z nieaktywnym czatem bez zapisu dowodu', async () => {
  db.prepare('INSERT INTO allegro_sprawy(kanal, issue_id, status, pobrany_at, czat_aktywny) VALUES(?,?,?,?,?)').run(
    kanal,
    'sporna',
    'DISPUTE_ONGOING',
    poczatek.toISOString(),
    0,
  );
  const r = await post('/wiadomosci/' + kanal + '/sprawa:sporna/odpowiedz', { tresc });
  expect(r.statusCode).toBe(409);
  expect(r.body).toContain('Allegro zamknęło czat tej sprawy');
  expect(wyslijWiadomoscWSprawie).not.toHaveBeenCalled();
  expect(db.prepare('SELECT id FROM allegro_odpowiedzi').all()).toEqual([]);
});

it('pokazuje próbę przejętą bez wyniku jako Wysyłanie… i pozwala pisać odpowiedź', async () => {
  const wynik = db
    .prepare(
      `INSERT INTO allegro_odpowiedzi (kanal, thread_id, rodzaj, tresc, zapisany_at, wyslij_po, przejeta_at)
     VALUES (?, ?, 'reczna', ?, ?, ?, ?)`,
    )
    .run(kanal, threadId, tresc, poczatek.toISOString(), poczatek.toISOString(), poczatek.toISOString());
  const r = await get(url + '?wysylka=' + wynik.lastInsertRowid);
  expect(r.statusCode).toBe(200);
  expect(r.body).toContain('Wysyłanie…');
  expect(r.body).not.toContain('niepotwierdzona');
  expect(r.body).not.toContain('/cofnij');
  expect(r.body).toContain('name="tresc"');
});

function zapiszProbe({ idWatku = threadId, przejeta = true, wyslana = false, cofnieta = false, blad = null } = {}) {
  const czas = poczatek.toISOString();
  return db
    .prepare(
      `
    INSERT INTO allegro_odpowiedzi
      (kanal, thread_id, rodzaj, tresc, zapisany_at, wyslij_po, przejeta_at, wyslany_at, cofnieta_at, blad)
    VALUES (?, ?, 'reczna', ?, ?, ?, ?, ?, ?, ?)
  `,
    )
    .run(kanal, idWatku, tresc, czas, czas, przejeta ? czas : null, wyslana ? czas : null, cofnieta ? czas : null, blad)
    .lastInsertRowid;
}

it.each([
  [{}, 'Wysyłka w toku — nie da się już cofnąć'],
  [{ wyslana: true }, 'Już wysłane'],
  [{ blad: 'Allegro: HTTP 422' }, 'Nie wysłano — nie ma czego cofać'],
  [{ przejeta: false, cofnieta: true }, 'Już cofnięta'],
])('odpowiada 409 przy cofnięciu z komunikatem „%s”: %s', async (stan, komunikat) => {
  const odmowa = await cofnij(zapiszProbe(stan));
  expect(odmowa.statusCode).toBe(409);
  expect(odmowa.body).toContain(komunikat);
});

it('pokazuje w bieżącym wątku neutralne Wysyłanie… zamiast ostrzeżenia', async () => {
  const r = await get(url + '?wysylka=' + zapiszProbe());
  expect(r.statusCode).toBe(200);
  const historia = r.body.match(/<details class="m-proofs"[\s\S]*?<\/details>/)?.[0];
  expect(historia).toContain('<strong>Wysyłanie…</strong>');
  expect(historia).not.toContain('role="alert"');
  expect(historia).not.toContain('niepotwierdzona');
  expect(historia).not.toContain('Wyślij ponownie');
});

it('pokazuje neutralne Wysyłanie… po przekierowaniu do innego wątku', async () => {
  zapiszWatek(db, {
    kanal,
    threadId: 'kolejny',
    interlocutorLogin: 'mól-ksiazkowy',
    lastMessageDateTime: poczatek.toISOString(),
    ostatniaOdKupujacego: 1,
  });
  const r = await get('/wiadomosci/' + kanal + '/kolejny?wysylka=' + zapiszProbe());
  expect(r.statusCode).toBe(200);
  expect(r.body).toMatch(/<p class="toast" role="status">\s*Wysyłanie…\s*<\/p>/);
  expect(r.body).not.toContain('niepotwierdzona');
});

it('link ponowienia odtwarza samą treść błędnej próby i przypomina o dodaniu plików', async () => {
  const id = zapiszProbe({ blad: 'Allegro: HTTP 500' });
  db.prepare(
    `INSERT INTO allegro_odpowiedzi_zalaczniki (odpowiedz_id, nazwa, mime, rozmiar, sha256)
    VALUES (?, 'abazur.pdf', 'application/pdf', 8, ?)`,
  ).run(id, 'a'.repeat(64));
  const r = await get(url + '?sort=najnowsze');
  const link = r.body.match(/<a[^>]*href="([^"]+)"[^>]*>Wyślij ponownie<\/a>/)?.[1];
  expect(link).toBe(`${url}?sort=najnowsze&amp;szkic=${id}#m-reply`);
  expect(r.body).toContain('Dodaj załączniki ponownie.');
  const szkic = await get(link.replaceAll('&amp;', '&').split('#')[0]);
  expect(szkic.body).toContain(tresc + '</textarea>');
  expect(wyslijWiadomosc).not.toHaveBeenCalled();
  expect(dowody(db, kanal, threadId)).toHaveLength(1);
});

it.each([
  ['wysłanej', { wyslana: true }],
  ['oczekującej', { przejeta: false }],
  ['cofniętej', { przejeta: false, cofnieta: true }],
])('nie pokazuje ponowienia próby %s', async (_opis, stan) => {
  const id = zapiszProbe(stan);
  const r = await get(url + '?szkic=' + id);
  expect(r.body).not.toContain('Wyślij ponownie');
  if (!stan.cofnieta) expect(r.body).not.toContain(tresc + '</textarea>');
});

it('nie pozwala ponowić próby zakończonej błędem 409 zamkniętego czatu sprawy', async () => {
  db.prepare('INSERT INTO allegro_sprawy(kanal, issue_id, status, pobrany_at, czat_aktywny) VALUES(?,?,?,?,?)').run(
    kanal,
    'sporna',
    'DISPUTE_ONGOING',
    poczatek.toISOString(),
    1,
  );
  const id = zapiszProbe({ idWatku: 'sprawa:sporna', blad: 'Allegro: HTTP 409 przy /sale/issues/sporna/chat' });
  const r = await get(`/wiadomosci/${kanal}/sprawa:sporna?szkic=${id}`);
  expect(r.body).toContain('Allegro zamknęło czat tej sprawy');
  expect(r.body).not.toContain('Wyślij ponownie');
  expect(r.body).not.toContain(tresc + '</textarea>');
});

it('pokazuje jedną wiadomość w rozmowie po potwierdzeniu próby z lustra', async () => {
  const id = zapiszProbe({ wyslana: true });
  const zLustra = new Date(poczatek.getTime() - 60_000).toISOString();
  db.prepare('UPDATE allegro_odpowiedzi SET wyslany_at = ? WHERE id = ?').run(zLustra, id);
  zapiszWiadomosci(db, kanal, threadId, [
    { id: 'm1', text: 'Doślemy element\n montażowy.', createdAt: zLustra, author: { isInterlocutor: false } },
  ]);
  const r = await get(url);
  const rozmowa = r.body.split('<details class="m-proofs"')[0];
  expect(rozmowa.match(/<article class="msg my">/g)).toHaveLength(1);
});
