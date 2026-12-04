import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { oznaczWyslane, zapiszDowod, zapiszWatek, zapiszWiadomosci } from '../../../src/oms/db/allegro-watki.js';
import { zapiszUstawienia } from '../../../src/oms/db/ustawienia.js';
import { jako } from '../../pomoc/panel-konta-testowe.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';

const headers = {
  authorization: `Basic ${Buffer.from('tester:x').toString('base64')}`,
  origin: 'http://localhost',
};
const konto = 'allegro_polcien';
const drugieKonto = 'allegro_mgla';
const godzina = 3_600_000;
let db, app, klient, teraz;
const czas = (h) => new Date(teraz - h * godzina).toISOString();

beforeEach(() => {
  teraz = Date.now();
  db = openOmsDb(':memory:');
  klient = vi.fn(() => {
    throw new Error('Ekran listy czyta wyłącznie lustro');
  });
  const atrapa = new Proxy({}, { get: () => klient });
  app = buildOmsServer({
    db,
    config: { auth: { user: 'tester', pass: 'x' }, klienciZbiorczy: [] },
    klienciWiadomosci: { [konto]: atrapa, [drugieKonto]: atrapa },
  });
});

afterEach(async () => {
  await app.close();
  db.close();
});

function watek(id, { kanal = konto, od = 26, tresc = 'Czy abażur jest lniany?', typ, zalaczniki } = {}) {
  zapiszWatek(db, {
    kanal,
    threadId: id,
    interlocutorLogin: id,
    lastMessageDateTime: czas(od),
    typ: 'COMMON',
    ostatniaOdKupujacego: 1,
    ostatniaTresc: tresc,
    pobranyAt: czas(0),
  });
  zapiszWiadomosci(db, kanal, id, [wiadomosc(id, od, true, tresc, { type: typ, attachments: zalaczniki })]);
}

function wiadomosc(id, od, odKupujacego, text, dodatkowe = {}) {
  return { id, createdAt: czas(od), author: { isInterlocutor: odKupujacego }, text, ...dodatkowe };
}

function formulka(id, od, tresc = 'Odpowiemy rano.') {
  const dowod = zapiszDowod(db, { kanal: konto, threadId: id, rodzaj: 'formulka', tresc }, czas(od + 0.01));
  oznaczWyslane(db, dowod.id, czas(od - 0.01));
}

async function lista(query = '') {
  const odpowiedz = await app.inject({ url: '/wiadomosci' + query, headers });
  expect(odpowiedz.statusCode).toBe(200);
  return odpowiedz.body;
}

const zakladki = (html) => html.match(/<nav class="zakladki"[\s\S]*?<\/nav>/)?.[0];
const wiersze = (html) => html.match(/<li class="watek[\s\S]*?<\/li>/g) ?? [];

it('liczy zakładki i pokazuje przełącznik przypisań bez statystyk rozmów', async () => {
  watek('nocna-cma');
  watek('jasna-cma', { od: 4 });
  formulka('jasna-cma', 3);
  zapiszWiadomosci(db, konto, 'jasna-cma', [wiadomosc('auto', 3, false, 'Odpowiemy rano.')]);
  // Po odebraniu formułki poller zapisuje sprzedawcę jako autora ostatniej wiadomości.
  db.prepare(
    'UPDATE allegro_watki SET ostatnia_od_kupujacego = 0, last_message_date_time = ? WHERE kanal = ? AND thread_id = ?',
  ).run(czas(3), konto, 'jasna-cma');
  zalozKonto(db, { login: 'ewa-demo', imie: 'Ewa', hashHasla: '', rola: 'sprzedaz' });
  const odpowiedz = await app.inject({ url: '/wiadomosci', headers: jako(db, 'ewa-demo') });
  expect(odpowiedz.statusCode).toBe(200);
  const html = odpowiedz.body;
  expect(zakladki(html)).toMatch(/Do odpowiedzi\s*<span[^>]*>1<\/span>/);
  expect(zakladki(html)).toMatch(/Po autoresponderze\s*<span[^>]*>1<\/span>/);
  expect(zakladki(html)).toMatch(/Załatwione\s*<\/a>/);
  expect(wiersze(html)).toHaveLength(1);
  expect(wiersze(html)[0]).toContain('nocna-cma');
  const naglowek = html.match(/<header class="naglowek-ekranu ekran-glowa"[\s\S]*?<\/header>/)?.[0];
  expect(naglowek).toContain('<h1>Wiadomości</h1>');
  expect(naglowek).not.toMatch(/Najdłużej czeka|Ponad dobę|Z terminem Allegro/);
  expect(html).not.toContain('Mediana pierwszej odpowiedzi');
  expect(html).toMatch(/<nav class="kto-filtr"[\s\S]*?kto=moje[^>]*>\s*Moje\b/);
});

it('ukrywa pustą zakładkę autorespondera po wyłączeniu, a po włączeniu ukrywa sam licznik', async () => {
  const html = await lista();
  expect(zakladki(html)).not.toContain('Po autoresponderze');
  expect(zakladki(html)).toMatch(/Do odpowiedzi\s*<\/a>/);
  expect(html).toContain('Wybierz rozmowę z listy');
  expect(html).not.toMatch(/Zapisz szkic|Podgląd|Odłóż|Przetłumacz|name="tresc"/);
  zapiszUstawienia(db, { 'formulka.wlaczona': '1' });
  expect(zakladki(await lista())).toMatch(/Po autoresponderze\s*<\/a>/);
});

it('otwiera pustą listę bez skonfigurowanych kont Allegro', async () => {
  await app.close();
  app = buildOmsServer({ db, config: { auth: { user: 'tester', pass: 'x' } } });
  expect(await lista()).toContain('Wybierz rozmowę z listy');
});

it('wyszukuje poza wybraną zakładką, oznacza stan i pokazuje czas zamknięcia', async () => {
  watek('cma-gotowa', { tresc: 'Abażur lniany' });
  const zamkniecie = await app.inject({ method: 'POST', url: `/wiadomosci/${konto}/cma-gotowa/zamknij`, headers });
  expect(zamkniecie.statusCode).toBe(302);
  expect(wiersze(await lista())).toHaveLength(0);
  const wynik = wiersze(await lista('?zakladka=do-odpowiedzi&q=LNiany'));
  expect(wynik).toHaveLength(1);
  expect(wynik[0]).toMatch(/Załatwione[\s\S]*zamknięta przed chwilą/);
  expect(wiersze(await lista('?zakladka=zalatwione'))).toHaveLength(1);
});

it('przekierowuje dawny POST załatwienia na zamknięcie z parametrami listy', async () => {
  const adres = `/wiadomosci/${konto}/cma-gotowa`;
  const filtry = `?zakladka=do-odpowiedzi&kanal=${konto}&rodzaj=wiadomosc&q=aba%C5%BCur+lniany&zal=1&sort=najnowsze`;
  const r = await app.inject({ method: 'POST', url: `${adres}/zalatwione${filtry}`, headers });
  expect(r.statusCode).toBe(308);
  expect(r.headers.location).toBe(`${adres}/zamknij${filtry}`);
});

it('filtruje zgłoszenie GET po koncie, rodzaju i załącznikach oraz rozkodowuje skrót Allegro', async () => {
  const zalaczniki = [{ url: 'https://example.invalid/attachments/plik', fileName: 'rysunek.pdf' }];
  watek('cma-z-plikiem', { typ: 'ASK_QUESTION', zalaczniki, tresc: 'DZI&Oacute;BEK kr&oacute;tki' });
  watek('cma-bez-pliku', { typ: 'ASK_QUESTION' });
  watek('cma-z-innego-konta', { kanal: drugieKonto, typ: 'ASK_QUESTION', zalaczniki });
  watek('cma-bez-pytania', { zalaczniki });
  const html = await lista(`?kanal=${konto}&rodzaj=pytanie&zal=1`);
  expect(html).toMatch(/<form[^>]+method="get"[^>]+action="\/wiadomosci"/);
  expect(html).toContain(`value="${konto}" selected`);
  expect(html).toContain(`value="${drugieKonto}"`);
  expect(html).toMatch(/<option[^>]*disabled[^>]*>E-mail sklepu · Wkrótce<\/option>/);
  expect(html).toMatch(/<option[^>]*disabled[^>]*>ERLI · Wkrótce<\/option>/);
  expect(wiersze(html)).toHaveLength(1);
  expect(wiersze(html)[0]).toContain('DZIÓBEK krótki');
  expect(wiersze(html)[0]).not.toContain('acute;');
  expect(wiersze(html)[0]).toContain('spinacz');
  expect(klient).not.toHaveBeenCalled();
});

it('pokazuje na liście sprawę z terminem Allegro i zakodowanym adresem', async () => {
  db.prepare(
    `INSERT INTO allegro_sprawy(kanal, issue_id, typ, status, buyer_login, pobrany_at, termin, czat_aktywny)
     VALUES (?, ?, 'CLAIM', 'CLAIM_SUBMITTED', 'cma-w-sprawie', ?, ?, 1)`,
  ).run(konto, 'sprawa/lniana', czas(2), czas(-8));
  db.prepare(
    `INSERT INTO allegro_sprawy_czat(kanal, issue_id, message_id, rola, tresc, utworzona_at)
     VALUES (?, ?, 'm', 'BUYER', 'Uszkodzony abażur', ?)`,
  ).run(konto, 'sprawa/lniana', czas(2));
  const html = await lista('?rodzaj=reklamacja&sort=termin');
  expect(wiersze(html)).toHaveLength(1);
  expect(wiersze(html)[0]).toContain(
    `href="/wiadomosci/${konto}/sprawa%3Asprawa%2Flniana?rodzaj=reklamacja&amp;sort=termin"`,
  );
  expect(wiersze(html)[0]).toContain('Reklamacja');
  expect(wiersze(html)[0]).toContain(`data-termin="${czas(-8)}"`);
  expect(wiersze(html)[0]).toContain(`data-czeka-od="${czas(2)}"`);
  expect(wiersze(html)[0]).toMatch(/czas pilna[^>]*>czeka 2 h/);
});

it('domyślnie sortuje od najdłużej czekającej, ogranicza listę do 500 i informuje o limicie', async () => {
  for (let i = 0; i <= 500; i++) watek('cma-' + i, { od: 4 + i });
  const html = await lista();
  const watki = wiersze(html);
  expect(watki).toHaveLength(500);
  expect(watki[0]).toContain('cma-500');
  expect(watki.at(-1)).toContain('cma-1');
  expect(html).toContain('Pokazano 500 najnowszych — starsze znajdziesz wyszukiwaniem');
  expect(wiersze(await lista('?sort=najnowsze'))[0]).toContain('cma-0');
});
