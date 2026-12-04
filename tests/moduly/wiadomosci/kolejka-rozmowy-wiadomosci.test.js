import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zapiszWatek, zapiszWiadomosci, zapiszDowod, oznaczBlad } from '../../../src/oms/db/allegro-watki.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
const headers = { authorization: `Basic ${Buffer.from('tester:x').toString('base64')}`, origin: 'http://localhost' };
let db, app, send;
const record = (threadId, extra = {}) => ({
  kanal: 'test',
  threadId,
  interlocutorLogin: 'klient_' + threadId,
  lastMessageDateTime: '2026-10-13T08:00:00Z',
  typ: 'COMMON',
  ostatniaOdKupujacego: 1,
  ostatniaTresc: 'Treść ' + threadId,
  pobranyAt: '2026-10-13T08:01:00Z',
  ...extra,
});
beforeEach(() => {
  db = openOmsDb(':memory:');
  send = vi.fn(async () => ({ id: 'sent' }));
  app = buildOmsServer({
    db,
    config: { auth: { user: 'tester', pass: 'x' }, klienciZbiorczy: [] },
    klienciWiadomosci: { test: { wyslijWiadomosc: send } },
  });
  zapiszWatek(db, record('normal', { ostatniaTresc: 'Odebrane <script>' }));
  zapiszWiadomosci(db, 'test', 'normal', [
    { id: 'in', text: 'Odebrane <script>', createdAt: '2026-10-13T08:00:00Z', author: { isInterlocutor: true } },
    { id: 'out', text: 'Wysłane', createdAt: '2026-10-13T08:01:00Z', author: { isInterlocutor: false } },
  ]);
});
afterEach(async () => {
  await app.close();
  db.close();
});
describe('prawdziwa kolejka i rozmowa', () => {
  it('łączy kolejkę z rozmową z lustra i rozróżnia kierunki', async () => {
    const r = await app.inject({ url: '/wiadomosci', headers });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('/public/wiadomosci.css');
    const wiersz = r.body.match(/<a class="watek-link" href="\/wiadomosci\/test\/normal"[^>]*>([\s\S]*?)<\/a>/)?.[1];
    expect(wiersz).toContain('<strong class="kto">klient_normal</strong>');
    expect(wiersz).toContain('<span class="zajawka">Odebrane &lt;script&gt;</span>');

    const rozmowa = await app.inject({ url: '/wiadomosci/test/normal', headers });
    expect(rozmowa.statusCode).toBe(200);
    expect(rozmowa.body).toMatch(/<article class="msg k">\s*<div class="dymek">Odebrane &lt;script&gt;<\/div>/);
    expect(rozmowa.body).toMatch(/<article class="msg my">\s*<div class="dymek">Wysłane<\/div>/);
    expect(send).not.toHaveBeenCalled();
  });
  it('bezpośredni adres zachowuje kolejkę i formularz odpowiedzi', async () => {
    zapiszWatek(db, record('other'));
    const r = await app.inject({ url: '/wiadomosci/test/normal', headers });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('<a class="watek-link" href="/wiadomosci/test/other">');
    expect(r.body).toContain('<strong class="kto">klient_other</strong>');
    expect(r.body).toContain('<section class="rozmowa" aria-label="Wybrana rozmowa">');
    const formularz = r.body.match(/<form class="pisz"[\s\S]*?<\/form>/)?.[0];
    expect(formularz).not.toContain('name="potwierdzam"');
    expect(formularz).toContain('action="/wiadomosci/test/normal/odpowiedz"');
    expect(formularz).toContain('enctype="multipart/form-data"');
  });
  it('przypina problem z zakupem przed zwykłą rozmową', async () => {
    zapiszWatek(db, record('issue', { typ: 'POST_PURCHASE_ISSUE' }));
    const r = await app.inject({ url: '/wiadomosci/test/issue', headers });
    expect(r.statusCode).toBe(200);
    const adresy = Array.from(r.body.matchAll(/<a class="watek-link" href="([^"]+)"/g), ([, href]) => href);
    expect(adresy).toEqual(['/wiadomosci/test/issue', '/wiadomosci/test/normal']);
  });
  it('nie pokazuje pola odpowiedzi i odmawia wysłania w sporze', async () => {
    zapiszWatek(db, record('issue', { typ: 'POST_PURCHASE_ISSUE' }));
    const r = await app.inject({ url: '/wiadomosci/test/issue', headers });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain('name="tresc"');
    expect(r.body).not.toContain('data-message-compose');
    expect(r.body).toContain('To problem z zakupem — odpowiedz w Allegro.');
    const blocked = await app.inject({
      method: 'POST',
      url: '/wiadomosci/test/issue/odpowiedz',
      headers,
      payload: { tresc: 'Nie wysyłaj' },
    });
    expect(blocked.statusCode).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });
  it('dowód błędnej wysyłki pozostaje jawnie niewysłany', async () => {
    const d = zapiszDowod(db, { kanal: 'test', threadId: 'normal', rodzaj: 'reczna', tresc: 'Próba odpowiedzi' });
    oznaczBlad(db, d.id, 'Brak połączenia');
    const r = await app.inject({ url: '/wiadomosci/test/normal', headers });
    const historiaProb = r.body.match(/<details class="m-proofs"\s+open\s*>[\s\S]*?<\/details>/)?.[0];
    expect(historiaProb).toMatch(/<strong>Nie wysłano:<\/strong> Brak połączenia<\/p>\s*<p>Próba odpowiedzi<\/p>/);
  });
  it('niepewny wynik wysyłki zachowuje treść w historii prób oraz kolejkę', async () => {
    const r = await app.inject({
      method: 'POST',
      url: '/wiadomosci/test/normal/odpowiedz',
      headers,
      payload: { tresc: 'Treść do poprawienia' },
    });
    expect(r.statusCode).toBe(302);
    const [dowod] = db.prepare('SELECT id FROM allegro_odpowiedzi').all();
    oznaczBlad(db, dowod.id, 'Awaria atrapy');
    const wynik = await app.inject({ url: r.headers.location, headers });
    expect(wynik.statusCode).toBe(502);
    expect(wynik.body).toContain('<p>Treść do poprawienia</p>');
    expect(wynik.body).toContain('<a class="watek-link" href="/wiadomosci/test/normal" aria-current="page">');
    expect(wynik.body).toMatch(/role="alert">Brak potwierdzenia wysłania\./);
  });
  it('pusta kolejka i nieznany adres mają uczciwe stany', async () => {
    db.prepare('DELETE FROM allegro_watki').run();
    const r = await app.inject({ url: '/wiadomosci', headers });
    expect(r.body).toContain('Wszystko odpisane. Nowe wiadomości pojawią się tu same.');
    expect(r.body).not.toContain('name="tresc"');
    const missing = await app.inject({ url: '/wiadomosci/test/missing', headers });
    expect(missing.statusCode).toBe(404);
    expect(missing.body).toContain('Nie ma takiego wątku');
  });
});
