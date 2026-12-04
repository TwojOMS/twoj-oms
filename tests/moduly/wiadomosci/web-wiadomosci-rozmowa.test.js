import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { kontoPoLoginie, ustawUprawnienia, zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { jako } from '../../pomoc/panel-konta-testowe.js';
import { oznaczWyslane, zapiszDowod, zapiszWatek, zapiszWiadomosci } from '../../../src/oms/db/allegro-watki.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';

const kanal = 'allegro_polcien';
const lista = '/wiadomosci';
const rozmowa = lista + '/' + kanal + '/cma';
const sprawa = lista + '/' + kanal + '/sprawa%3Aabazur';
const headers = {
  authorization: 'Basic ' + Buffer.from('operator:test').toString('base64'),
  origin: 'http://localhost',
};
let db;
let app;
let wyslijWiadomosc;
let katalog;

const get = (url) => app.inject({ url, headers });
const post = (url, payload) => app.inject({ method: 'POST', url, headers, payload });

function watek(threadId, at, konto = kanal) {
  zapiszWatek(db, {
    kanal: konto,
    threadId,
    interlocutorLogin: 'lampa-cma-fan',
    lastMessageDateTime: at,
    ostatniaOdKupujacego: 1,
    pobranyAt: at,
  });
}

function czat(aktywny = 1, status = 'DISPUTE_ONGOING') {
  db.prepare(
    'INSERT INTO allegro_sprawy(kanal, issue_id, typ, buyer_login, status, pobrany_at, termin, czat_aktywny) VALUES(?,?,?,?,?,?,?,?)',
  ).run(kanal, 'abazur', 'DISPUTE', 'lampa-cma-fan', status, '2026-08-29T08:00:00Z', '2026-08-30T08:00:00Z', aktywny);
  db.prepare(
    'INSERT INTO allegro_sprawy_czat(kanal, issue_id, message_id, rola, tresc, utworzona_at) VALUES(?,?,?,?,?,?)',
  ).run(kanal, 'abazur', 'doradca', 'ADMIN', 'Proszę podać wymiary.', '2026-08-29T08:30:00Z');
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  katalog = await mkdtemp(join(tmpdir(), 'rozmowa-'));
  db = openOmsDb(':memory:');
  wyslijWiadomosc = vi.fn(async () => ({ id: 'm-odp' }));
  app = buildOmsServer({
    db,
    config: { auth: { user: 'operator', pass: 'test' } },
    env: { OMS_KATALOG_ZALACZNIKOW: katalog },
    klienciWiadomosci: {
      [kanal]: {
        wyslijWiadomosc,
        deklarujZalacznikWiadomosci: async (nazwa) => ({ id: nazwa }),
        wgrajZalacznikWiadomosci: async () => {},
      },
    },
  });
  watek('cma', '2026-08-29T08:00:00Z');
});

afterEach(async () => {
  await app.close();
  db.close();
  vi.useRealTimers();
  await rm(katalog, { recursive: true, force: true });
});

it('pokazuje trzy kolumny z wybraną rozmową, filtrami i kontekstem kupującego', async () => {
  watek('inne-konto', '2026-08-29T08:00:00Z', 'konto_b');
  const r = await get(rozmowa + '?kanal=' + kanal + '&sort=najnowsze');
  expect(r.statusCode).toBe(200);
  expect(r.body).toMatch(/class="uklad czytam"[\s\S]*class="lista"[\s\S]*class="rozmowa"[\s\S]*class="kontekst"/);
  expect(r.body).toMatch(/class="watek-link" href="[^"]+\/cma\?[^"]+" aria-current="page"/);
  expect(r.body).not.toContain('/konto_b/inne-konto');
  expect(r.body).toContain('Brak zamówień tego kupującego');
  expect(wyslijWiadomosc).not.toHaveBeenCalled();
});

it('renderuje ikonę telefonu w nagłówku i osobną belkę paska z listwą', async () => {
  const numer = 'OMS-LAMPA';
  db.prepare(
    'INSERT INTO zamowienia (sklep, zrodlo_id, numer, kwota_brutto, utworzone_at, klient_json) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(kanal, 'zakup-cmy', numer, '79.80', '2026-08-29T08:00:00Z', '{"login":"lampa-cma-fan"}');
  watek('druga-cma', '2026-08-29T08:10:00Z');
  const { body } = await get(rozmowa);
  const naglowek = body.match(/<header class="rozmowa-glowa">[\s\S]*?<\/header>/)?.[0];
  expect(naglowek).not.toContain('data-kontekst');
  expect(naglowek).not.toContain('Zamówienie ' + numer);
  expect(naglowek).toMatch(/aria-label="Klient i zamówienie"[^>]*>\s*<svg/);
  const listwa = body.match(/<nav class="kontekst-listwa"[\s\S]*?<\/nav>/)?.[0];
  expect(listwa).toContain('aria-label="Pokaż pasek"');
  for (const sekcja of ['klient', 'zamowienie', 'dostawa', 'inne']) {
    expect(listwa).toContain(`data-sekcja="kontekst-${sekcja}"`);
    expect(body).toContain(`id="kontekst-${sekcja}"`);
  }
  expect(listwa).toContain('kontekst-kropka nowe');
  expect(listwa).toMatch(/class="kontekst-licznik"[^>]*>1</);
  expect(body).toMatch(
    /class="kontekst-belka">\s*<span[^>]*>Klient i zamówienie<\/span>[\s\S]*?aria-expanded="true"[^>]*>Schowaj »/,
  );
  expect(body).toContain('<kbd>]</kbd>');
});

it('od razu renderuje schowany pasek z ciasteczka w rozmowie i na liście', async () => {
  for (const url of [rozmowa, lista]) {
    const r = await app.inject({ url, headers: { ...headers, cookie: 'oms_pasek_rozmowy=schowany' } });
    expect(r.statusCode).toBe(200);
    expect(r.body).toMatch(/class="uklad(?: czytam)? bez-kontekstu"/);
  }
});

it('zapisuje żądany stan paska w ciasteczku', async () => {
  for (const stan of ['schowany', 'otwarty']) {
    const r = await post(lista + '/pasek', { stan });
    expect(r.statusCode).toBe(204);
    expect(r.headers['set-cookie']).toBe(`oms_pasek_rozmowy=${stan}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`);
  }
  expect((await post(lista + '/pasek', { stan: 'inny' })).statusCode).toBe(400);
});

it('grupuje dymki kupującego, nasze i autorespondera według dni z czasem wiadomości', async () => {
  zapiszWiadomosci(db, kanal, 'cma', [
    {
      id: 'm1',
      text: 'Czy pasuje? &Oacute;semka?',
      createdAt: '2026-08-28T08:00:00Z',
      author: { isInterlocutor: true },
    },
    { id: 'm2', text: 'Sprawdzimy.', createdAt: '2026-08-28T08:01:00Z' },
    { id: 'm3', text: 'Pasuje.', createdAt: '2026-08-29T08:00:00Z' },
  ]);
  const d = zapiszDowod(
    db,
    { kanal, threadId: 'cma', rodzaj: 'formulka', tresc: 'Sprawdzimy.' },
    '2026-08-28T08:01:00Z',
  );
  oznaczWyslane(db, d.id, '2026-08-28T08:01:00Z');
  const { body } = await get(rozmowa);
  expect(body.match(/class="dzien"/g)).toHaveLength(2);
  expect(body).toMatch(/class="msg k"[\s\S]*Czy pasuje\? Ósemka\?/);
  expect(body).toMatch(/class="msg my auto"[\s\S]*Sprawdzimy\.[\s\S]*Autoresponder/);
  expect(body).toMatch(/class="msg my"[\s\S]*Pasuje\.[\s\S]*<b>My<\/b>/);
  expect(body).toMatch(/10:00 · \d+ d.* temu/);
});

it('pokazuje miniaturę tylko dla pobranego pliku i odsyła do Allegro po pozostałe załączniki', async () => {
  zapiszWiadomosci(db, kanal, 'cma', [
    { id: 'm1', text: 'Wymiary', hasAdditionalAttachments: true, author: { isInterlocutor: true } },
  ]);
  const wpis = db.prepare(
    'INSERT INTO allegro_wiadomosci_zalaczniki(kanal, thread_id, message_id, allegro_id, nazwa, mime, stan) VALUES(?,?,?,?,?,?,?)',
  );
  for (const stan of ['pobrany', 'blad', 'odrzucony', 'czeka'])
    wpis.run(kanal, 'cma', 'm1', stan, stan + '.png', 'image/png', stan);
  const { body } = await get(rozmowa);
  expect(body).toContain('Załączniki w rozmowie (4)');
  expect(body).toContain('<dialog id="podglad"');
  expect(body).toMatch(/<img src="[^"]+\/zalacznik\/1"/);
  expect(body.match(/<img src="[^"]+\/zalacznik\//g)).toHaveLength(1);
  expect(body).not.toMatch(/\/zalacznik\/[234](?:["?])/);
  expect(body.match(/Nie udało się pobrać — otwórz w Allegro/g)).toHaveLength(2);
  expect(body).toContain('Więcej załączników w Allegro');
});

it('pokazuje narzędzia odpowiedzi i pozwala zamknąć zwykłą rozmowę', async () => {
  const { body } = await get(rozmowa);
  for (const napis of [
    'Szablony',
    'Załącz',
    '0 / 2000',
    'Po wysłaniu otwórz następną',
    'Wyślij (Ctrl+Enter)',
    'Zamknij bez odpowiedzi',
  ])
    expect(body).toContain(napis);
  expect.soft(body).not.toContain('Wstaw dane');
  expect.soft(body).not.toContain('wstaw-dane');
  expect(body).toMatch(/type="file" name="zalaczniki"/);
  expect(body).toContain(rozmowa + '/zamknij');
});

it('pokazuje dołączenie PDF faktury kontu z prawami do wiadomości i zamówień bez osobnego prawa do faktur', async () => {
  const { lastInsertRowid: id } = db
    .prepare(
      "INSERT INTO zamowienia (sklep, zrodlo_id, numer, kwota_brutto, utworzone_at, klient_json) VALUES (?, 'zakup-cmy', 'OMS-CMA', '79.80', '2026-08-29T08:00:00Z', ?)",
    )
    .run(kanal, '{"login":"lampa-cma-fan"}');
  db.prepare(
    "INSERT INTO faktury (zamowienie_id, infakt_uuid, numer, ksef_numer, utworzona_at) VALUES (?, 'cma', 'FV-CMA', 'KSEF-CMA', '2026-08-29T08:30:00Z')",
  ).run(id);
  zalozKonto(db, { login: 'pracownik', imie: 'Pola', haslo: 'test', rola: 'sprzedaz' });
  const konto = kontoPoLoginie(db, 'pracownik');
  ustawUprawnienia(db, konto.id, ['wiadomosci', 'zamowienia']);
  const sesja = jako(db, 'pracownik');
  const r = await app.inject({ url: rozmowa, headers: sesja });
  expect(r.statusCode).toBe(200);
  expect.soft(r.body.includes('Dołącz PDF faktury')).toBe(true);
  const pdf = await app.inject({ url: rozmowa + '/faktura.pdf', headers: sesja });
  expect(pdf.statusCode).toBe(409);
  expect(pdf.body).toBe('Brak programu fakturowego do pobrania PDF.');
});

it('zostawia odpowiedź, ale bez przycisku zamykania, gdy sprzedawca już odpisał', async () => {
  db.prepare('UPDATE allegro_watki SET ostatnia_od_kupujacego = 0').run();
  const { body } = await get(rozmowa);
  expect(body).toContain('name="tresc"');
  expect(body).not.toContain(rozmowa + '/zamknij');
});

it('odsyła do Allegro dla wątku spornego i zwraca 404 dla obcego identyfikatora', async () => {
  db.prepare("UPDATE allegro_watki SET typ = 'POST_PURCHASE_ISSUE'").run();
  const { body } = await get(rozmowa);
  expect(body).toContain('To problem z zakupem — odpowiedz w Allegro.');
  expect(body).not.toContain('name="tresc"');
  expect(body).not.toContain(rozmowa + '/zamknij');
  expect((await get(rozmowa + '-nieznana')).statusCode).toBe(404);
});

it('pokazuje dymek doradcy, termin i odpowiedź w sprawie bez ręcznego zamykania', async () => {
  czat();
  const r = await get(sprawa);
  expect(r.statusCode).toBe(200);
  expect(r.body).toMatch(/class="msg allegro"[\s\S]*Proszę podać wymiary\.[\s\S]*Doradca Allegro/);
  expect(r.body).toMatch(/class="pas-terminu"[\s\S]*2026-08-30T08:00:00Z/);
  expect(r.body).toContain('name="tresc"');
  expect(r.body).not.toContain('Zamknij bez odpowiedzi');
  expect((await post(sprawa + '/zamknij')).statusCode).toBe(409);
});

it('pokazuje odliczanie, pasek postępu i skutek braku odpowiedzi w dyskusji', async () => {
  vi.setSystemTime(new Date('2026-08-29T12:00:00Z'));
  czat();
  db.prepare('UPDATE allegro_sprawy SET opened_date = ?').run('2026-08-29T08:00:00Z');

  const { body } = await get(sprawa);
  const pas = body.match(/<div class="pas-terminu">([\s\S]*?)<\/div>/)?.[1];
  expect(pas).toContain('<time datetime="2026-08-30T08:00:00Z">30.08, 10:00</time>');
  expect(pas).toContain('zostało <b>20 godz.</b>');
  expect(pas).toContain('class="pasek"');
  expect(pas).toContain('Allegro rozstrzygnie dyskusję, jeśli nie odpowiesz');
});

it('pokazuje Cofnij w osobnym pasie zamknięcia rozmowy', async () => {
  expect((await post(rozmowa + '/zamknij')).statusCode).toBe(302);
  const { body } = await get(rozmowa);
  const pas = body.match(/<div class="pas-zamknieta">([\s\S]*?)<\/div>/)?.[1];
  expect(pas).toContain('Rozmowa zamknięta bez odpowiedzi');
  expect(pas).toMatch(/<form method="post" action="[^"]+\/otworz[\s\S]*<button[^>]*>Cofnij<\/button>/);
  expect(body).not.toMatch(/<div class="pas-zal">\s*<span>Rozmowa zamknięta bez odpowiedzi/);
});

it.each([
  [0, 'DISPUTE_ONGOING'],
  [1, 'DISPUTE_CLOSED'],
])('ukrywa odpowiedź w sprawie bez czynnego czatu (%s, %s)', async (aktywny, status) => {
  czat(aktywny, status);
  const r = await get(sprawa);
  expect(r.statusCode).toBe(200);
  expect(r.body).toContain('Allegro zamknęło czat tej sprawy');
  expect(r.body).not.toContain('name="tresc"');
  expect((await post(sprawa + '/odpowiedz', { tresc: 'test' })).statusCode).toBe(409);
});

it('kieruje stary POST na zamknij kodem 308', async () => {
  const r = await post(rozmowa + '/zalatwione');
  expect(r.statusCode).toBe(308);
  expect(r.headers.location).toBe(rozmowa + '/zamknij');
});

it('przenosi rozmowę po zamknięciu do załatwionych, a po Cofnij z powrotem do odpowiedzi', async () => {
  const doOdpowiedzi = await get(lista);
  expect(doOdpowiedzi.body).toContain('href="' + rozmowa + '"');
  expect((await post(rozmowa + '/zamknij')).statusCode).toBe(302);
  expect(db.prepare('SELECT zamkniete_do FROM allegro_zamkniecia').get().zamkniete_do).toBe('2026-08-29T08:00:00Z');
  expect((await get(lista)).body).not.toContain('href="' + rozmowa + '"');
  expect((await get(lista + '?zakladka=zalatwione')).body).toContain('href="' + rozmowa + '?');
  expect((await get(rozmowa)).body).toMatch(/\/otworz[\s\S]*Cofnij/);
  expect((await post(rozmowa + '/otworz')).statusCode).toBe(302);
  expect((await get(lista)).body).toContain('href="' + rozmowa + '"');
  expect(wyslijWiadomosc).not.toHaveBeenCalled();
});

it('po zmianie stanu pokazuje rozmowę w nowej zakładce z zachowanym filtrem konta', async () => {
  const zamknieta = await post(rozmowa + '/zamknij?zakladka=do-odpowiedzi&kanal=' + kanal);
  const { body: przed } = await get(zamknieta.headers.location);
  expect(przed).toMatch(/class="watek-link" href="[^"]+zakladka=zalatwione[^"]*" aria-current="page"/);
  const otwarta = await post(rozmowa + '/otworz?zakladka=zalatwione&kanal=' + kanal);
  const { body: po } = await get(otwarta.headers.location);
  expect(po).toMatch(/class="watek-link" href="[^"]+\?kanal=allegro_polcien" aria-current="page"/);
});

it.each([false, true])('przechodzi na następną według filtrów tylko po zaznaczeniu pola (%s)', async (zaznaczone) => {
  watek('cma-nastepna', '2026-08-29T07:00:00Z');
  watek('inne-konto', '2026-08-29T07:30:00Z', 'konto_b');
  const query = '?kanal=' + kanal + '&sort=najnowsze';
  const r = await post(rozmowa + '/odpowiedz' + query, {
    tresc: 'Doślemy element.',
    ...(zaznaczone ? { nastepna: '1' } : {}),
  });
  expect(r.statusCode).toBe(302);
  expect(r.headers.location).toBe((zaznaczone ? rozmowa + '-nastepna' : rozmowa) + query + '&wysylka=1');
  expect(wyslijWiadomosc).not.toHaveBeenCalled();
});

it('odczytuje zaznaczenie multipart i pokazuje pierwotnego odbiorcę na następnej rozmowie', async () => {
  watek('cma-nastepna', '2026-08-29T07:00:00Z');
  db.prepare('UPDATE allegro_watki SET interlocutor_login = ? WHERE thread_id = ?').run('mola-lniana', 'cma-nastepna');
  const payload = new FormData();
  payload.set('tresc', 'Doślemy element.');
  payload.set('nastepna', '1');
  const nazwy = ['rysunek.pdf', 'oprawka.pdf', 'wymiary.pdf', 'opis.pdf', 'kolor.pdf'];
  for (const nazwa of nazwy) payload.append('zalaczniki', new Blob(['%PDF-1.7'], { type: 'application/pdf' }), nazwa);
  const formularz = new Request('http://localhost', { method: 'POST', body: payload });
  const r = await app.inject({
    method: 'POST',
    url: rozmowa + '/odpowiedz?sort=najnowsze',
    headers: { ...headers, 'content-type': formularz.headers.get('content-type') },
    payload: Buffer.from(await formularz.arrayBuffer()),
  });
  expect(r.statusCode).toBe(302);
  expect(r.headers.location).toMatch(/\/cma-nastepna\?sort=najnowsze&wysylka=\d+$/);
  expect((await get(r.headers.location)).body).toContain('Wysyłka do lampa-cma-fan');
  expect(wyslijWiadomosc).not.toHaveBeenCalled();
  vi.setSystemTime(new Date(Date.now() + 3_000));
  await (await app.usluga('wiadomosci', 'wysylkaOdroczona')).przebieg();
  expect(wyslijWiadomosc).toHaveBeenCalledExactlyOnceWith('cma', 'Doślemy element.', nazwy);
  expect((await get(r.headers.location)).body).not.toContain('data-wyslij-po');
});
