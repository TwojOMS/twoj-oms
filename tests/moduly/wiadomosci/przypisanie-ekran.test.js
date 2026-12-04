import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ustawCzynne, zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { zapiszWatek, zapiszWiadomosci } from '../../../src/oms/db/allegro-watki.js';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { jako, ORIGIN } from '../../pomoc/panel-konta-testowe.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';

const kanal = 'allegro_polcien';
const lista = '/wiadomosci';
const watek = `${lista}/${kanal}/cma`;
const poczatek = '2026-03-06T09:00:00.000Z';
const pozniej = '2026-03-06T10:00:00.000Z';
let db, app, ewa, iga, leon;

function zaloz(login, imie) {
  return zalozKonto(db, { login, imie, hashHasla: '', rola: 'sprzedaz' });
}

function wpis(rozmowaId, kontoId, przypisal = ewa) {
  db.prepare('INSERT INTO rozmowy_przypisania VALUES (?, ?, ?, ?, ?)').run(
    kanal,
    rozmowaId,
    kontoId,
    przypisal,
    poczatek,
  );
}

function nowaWiadomosc(id, at = poczatek) {
  zapiszWatek(db, {
    kanal,
    threadId: id,
    interlocutorLogin: id,
    lastMessageDateTime: at,
    ostatniaOdKupujacego: true,
    pobranyAt: at,
  });
  zapiszWiadomosci(db, kanal, id, [
    { id: `${id}-${at}`, createdAt: at, text: `Pytanie od ${id}`, author: { isInterlocutor: true } },
  ]);
}

function uruchomPanel() {
  ewa = zaloz('ewa-demo', 'Ewa');
  iga = zaloz('iga-demo', 'Iga Brzoza');
  leon = zaloz('leon-demo', 'Leon');
  ustawCzynne(db, leon, false);
  app = buildOmsServer({ db, config: { auth: { user: 'operator', pass: 'atrapa' } } });
  nowaWiadomosc('cma');
  nowaWiadomosc('wolna');
  db.prepare(
    `INSERT INTO allegro_sprawy(kanal, issue_id, typ, buyer_login, status, pobrany_at, czat_aktywny)
    VALUES (?, 'abazur', 'DISPUTE', 'cma-w-sprawie', 'DISPUTE_ONGOING', ?, 1)`,
  ).run(kanal, poczatek);
}

const get = (url, login = 'ewa-demo') => app.inject({ url, headers: { cookie: jako(db, login).cookie } });
const post = (url, payload, login = 'ewa-demo') =>
  app.inject({ method: 'POST', url, headers: { ...jako(db, login), ...ORIGIN }, payload });
const wiersz = (html, id) =>
  html.split('<li class="watek').find((w) => w.includes(`/wiadomosci/${kanal}/${encodeURIComponent(id)}`)) ?? '';
const menu = (html) => html.match(/<div id="m-przypisz"[\s\S]*?<\/div>/)?.[0] ?? '';
const filtrKto = (html) => html.match(/<nav class="kto-filtr"[\s\S]*?<\/nav>/)?.[0] ?? '';
const zdarzenia = (html) => [...html.matchAll(/<div class="zdarzenie"><span>([^<]*)<\/span>/g)].map(([, t]) => t);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(poczatek));
  db = openOmsDb(':memory:');
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  db.close();
  vi.useRealTimers();
});

it('lista pokazuje kółko z inicjałami osoby prowadzącej: moje, cudze, wyłączone i nic przy wolnej', async () => {
  uruchomPanel();
  nowaWiadomosc('obca');
  wpis('cma', ewa, iga);
  wpis('obca', iga);
  wpis('sprawa:abazur', leon);
  const { body } = await get(lista);
  expect(wiersz(body, 'cma')).toContain('<span class="mini-awatar ja" aria-hidden="true">E</span>');
  expect(wiersz(body, 'cma')).toContain('<span class="sr">Prowadzi: Ewa (ty)</span>');
  expect(wiersz(body, 'obca')).toContain('<span class="mini-awatar" aria-hidden="true">IB</span>');
  expect(wiersz(body, 'obca')).toContain('title="Prowadzi: Iga Brzoza"');
  expect(wiersz(body, 'sprawa:abazur')).toContain('<span class="mini-awatar wyl" aria-hidden="true">L</span>');
  expect(wiersz(body, 'sprawa:abazur')).toContain('Prowadzi: Leon — konto wyłączone');
  expect(wiersz(body, 'wolna')).not.toBe('');
  expect(wiersz(body, 'wolna')).not.toContain('class="przyp"');
});

it('przełącznik nad wyszukiwarką to odnośniki ?kto= z liczbą rozmów czekających na odpowiedź', async () => {
  uruchomPanel();
  nowaWiadomosc('obca');
  wpis('cma', ewa, iga);
  wpis('obca', iga);
  wpis('sprawa:abazur', leon);
  const wszystkie = filtrKto((await get(lista)).body);
  expect(wszystkie).toMatch(
    /<a href="\/wiadomosci\?zakladka=do-odpowiedzi&amp;kto="[^>]*aria-current="true">\s*Wszystkie\s*<\/a>/,
  );
  expect(wszystkie).toMatch(
    /<a href="\/wiadomosci\?zakladka=do-odpowiedzi&amp;kto=moje"[^>]*>\s*Moje <span class="n">1<\/span>/,
  );
  // Wyłączone konto nikogo nie prowadzi, więc sprawa Leona liczy się do nieprzypisanych.
  expect(wszystkie).toMatch(/kto=nieprzypisane"[^>]*>\s*Nieprzypisane <span class="n">2<\/span>/);
  const moje = await get(`${lista}?kto=moje&zakladka=zalatwione`);
  expect(filtrKto(moje.body)).toMatch(/kto=moje"[^>]*aria-current="true"/);
  expect(filtrKto(moje.body)).toContain('href="/wiadomosci?zakladka=zalatwione&amp;kto=nieprzypisane"');
  expect(moje.body).toContain('Nie prowadzisz żadnej rozmowy w tej zakładce.');
  const zadnej = await get(`${lista}?kto=nieprzypisane&zakladka=zalatwione`);
  expect(zadnej.body).toContain('Każda rozmowa w tej zakładce ma osobę.');
});

it('niedozwolona wartość kto w adresie nie trafia do ciasteczka i nie filtruje listy', async () => {
  uruchomPanel();
  wpis('cma', iga);
  for (const kto of ['moje;Domain=zle', 'xyz']) {
    const r = await get(`${lista}?kto=${encodeURIComponent(kto)}`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['set-cookie'] ?? '').not.toContain('oms_wiadomosci_kto');
    expect(r.body).toContain(`${watek}"`);
    expect(r.body).toContain(`${lista}/${kanal}/wolna"`);
  }
});

it('menu w nagłówku daje Biorę, czynne konta z bieżącym i zdjęcie przypisania', async () => {
  uruchomPanel();
  wpis('cma', iga);
  const r = await get(watek);
  expect(r.statusCode).toBe(200);
  expect(r.body).toMatch(/<button class="btn btn--maly przypisz" type="button" popovertarget="m-przypisz"[^>]*>/);
  expect(r.body).toContain('title="Prowadzi: Iga Brzoza. Kliknij, aby zmienić."');
  const m = menu(r.body);
  expect(m).toContain(`action="${watek}/przypisz"`);
  expect(m).toContain(`data-poprzednie="${iga}"`);
  expect(m).toMatch(/name="konto" value="ja" data-biore[^>]*>Biorę/);
  expect(m).toMatch(new RegExp(`value="${ewa}"[^>]*>.*Ewa \\(ty\\)`));
  expect(m).toMatch(new RegExp(`value="${iga}" aria-current="true"[^>]*>.*Iga Brzoza`));
  expect(m).not.toContain('Leon');
  expect(m).toMatch(/name="konto" value=""[^>]*>Zdejmij przypisanie/);
  expect(m).not.toContain('menu-uwaga');
  expect(r.body).toContain('<dt><kbd>A</kbd></dt>');
  expect(r.body).toContain('data-toast-przypisania');

  const moja = menu((await get(watek, 'iga-demo')).body);
  expect(moja).not.toContain('Biorę');
  expect(moja).toContain('Iga Brzoza (ty)');
});

it('wolna rozmowa ma przerywany przycisk bez zdjęcia, a wyłączone konto dostaje uwagę w menu', async () => {
  uruchomPanel();
  const wolna = await get(watek);
  expect(wolna.body).toMatch(/class="btn btn--maly przypisz wolna"[^>]*>[\s\S]*?Nieprzypisana/);
  expect(menu(wolna.body)).not.toContain('Zdejmij przypisanie');
  expect(menu(wolna.body)).toContain('data-poprzednie=""');

  wpis('cma', leon);
  const wylaczona = await get(watek);
  expect(wylaczona.body).toMatch(/class="btn btn--maly przypisz wyl"/);
  const m = menu(wylaczona.body);
  expect(m).toContain('<p class="menu-uwaga">Leon ma wyłączone konto — wybierz kogoś innego.</p>');
  expect(m).toContain('Zdejmij przypisanie');
  expect(m).not.toContain('Leon (');
  // Do wyłączonego konta nie da się wrócić, więc Cofnij nie dostaje poprzedniej wartości.
  expect(m).not.toContain('data-poprzednie');
});

it('pasek nad odpowiedzią ostrzega tylko w cudzej rozmowie', async () => {
  uruchomPanel();
  const ostrzezenie = 'Możesz odpowiedzieć — przypisanie się nie zmieni.';
  expect((await get(watek)).body).not.toContain(ostrzezenie);
  wpis('cma', iga);
  const cudza = await get(watek);
  expect(cudza.body).toContain(`Rozmowę prowadzi <b>Iga Brzoza</b>. ${ostrzezenie}`);
  expect(cudza.body).toMatch(
    /<form class="cudza"[^>]*action="[^"]*\/cma\/przypisz"[\s\S]*?value="ja"[^>]*>Biorę<\/button>/,
  );
  expect((await get(watek, 'iga-demo')).body).not.toContain(ostrzezenie);
  db.prepare('UPDATE rozmowy_przypisania SET konto_id = ?').run(leon);
  expect((await get(watek)).body).not.toContain(ostrzezenie);
});

it('historia pokazuje jeden wiersz ostatniej zmiany przypisania w chwili zmiany', async () => {
  uruchomPanel();
  expect(zdarzenia((await get(watek)).body)).toEqual([]);
  wpis('cma', iga, ewa);
  expect(zdarzenia((await get(watek)).body)).toEqual(['Prowadzi: Iga Brzoza · zmiana: Ewa · 10:00']);

  vi.setSystemTime(new Date(pozniej));
  nowaWiadomosc('cma', '2026-03-06T10:30:00.000Z');
  expect((await post(`${watek}/przypisz`, { konto: '' }, 'iga-demo')).statusCode).toBe(302);
  const { body } = await get(watek);
  expect(zdarzenia(body)).toEqual(['Bez przypisania · zmiana: Iga Brzoza · 11:00']);
  // Wiersz stoi w chwili zmiany: przed wiadomością, która przyszła później.
  expect(body.indexOf('Bez przypisania')).toBeLessThan(body.lastIndexOf('Pytanie od cma'));
  expect(body.indexOf('Bez przypisania')).toBeGreaterThan(body.indexOf('Pytanie od cma'));
});

it('podpowiedź licznika w menu mówi, ile z czekających jest twoich', async () => {
  uruchomPanel();
  wpis('cma', ewa);
  const { body } = await get('/przesylki');
  expect(body).toContain('aria-label="Czeka na odpowiedź: 2, w tym twoich 1 do odpowiedzi"');
  expect(body).toContain('title="Czeka na odpowiedź: 2, w tym twoich 1 do odpowiedzi"');
});
