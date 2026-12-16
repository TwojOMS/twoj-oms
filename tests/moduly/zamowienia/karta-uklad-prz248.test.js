// Układ karty zamówienia: szerokość do 1680 px, okna w dwóch rzędach (Przesyłka obok Faktury, Wiadomości obok
// Płatności), skrócony numer w tytule, pastylka statusu, jeden wiersz „Płatność”, kanał nazwą, podgląd pozycji bez
// wiersza „Razem”, przecinki w sumach, „Nadaj paczkę · metoda”, przyciski bez wyróżnienia, krótkie zdanie faktury,
// termin wysyłki w nagłówku i reguły arkusza. Zegar zamrożony na środę 16 grudnia 2026, 10:00 w Warszawie.
// Dane zmyślone — „Pracownia Półcień”, lampy i abażury.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zapiszZamowienie, zapiszTerminWysylkiRecznego } from '../../../src/oms/db/zamowienia.js';
import { createFaktura } from '../../../src/moduly/faktury/services/faktura.js';
import { createWiadomosci } from '../../../src/moduly/wiadomosci/services/wiadomosci.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { nowyPanel, jako, get } from '../../pomoc/panel-konta-testowe.js';
import { zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { mapujZamowienieErli } from '../../../src/domena/erli-mapowanie.js';
import { createFabrykaErli } from '../../../src/moduly/kanaly/services/kanal-erli.ts';
import { zapiszKonfiguracjeIntegracji } from '../../../src/oms/db/konfiguracja-integracji.js';
import { createAtrapaErli } from '../../../deploy/proba/atrapy/erli.mjs';

const UUID = '0d5c2e1a-7b3f-11f1-9e2a-5a1f0c8d4b27';
const config = {
  auth: { user: 'adam', pass: 'x' },
  sprzedawca: { nazwa: 'Pracownia Półcień Anna Wzorcowa' },
  proforma: { rachunek: '07 1090 1014 0000 0000 0000 0001' },
  nadawca: { nazwa: 'Pracownia Półcień Anna Wzorcowa' },
};
const naglowek = { authorization: 'Basic ' + Buffer.from('adam:x').toString('base64'), origin: 'http://localhost' };
const poller = { stan: () => ({ ostatni_przebieg_at: null, ostatni_blad: null }) };
const atrapaPoczty = () => ({ sendMail: async () => ({ messageId: 't' }) });
const infakt = () => ({
  znajdzKlientaPoNip: vi.fn().mockResolvedValue(null),
  zalozKlienta: vi.fn().mockResolvedValue(555),
  wystaw: vi.fn().mockResolvedValue({ uuid: 'atrapa-1', numer: 'FV/1', ksefStatus: null }),
});

const zamowienie = (nad = {}) => ({
  zrodlo_id: UUID,
  numer: UUID,
  klient: { first_name: 'Ala', last_name: 'Lampowa', email: 'ala@polcien.example', address_1: 'Świetlna 2' },
  dostawa: {
    first_name: 'Ala',
    last_name: 'Lampowa',
    address_1: 'Świetlna 2',
    postcode: '00-001',
    city: 'Lampowo',
    country: 'PL',
  },
  metoda_wysylki: 'dpd',
  metoda_platnosci: 'Przelewy24',
  kwota_pobrania: null,
  chce_fakture: 0,
  nip: null,
  kwota_brutto: '212.90',
  koszt_dostawy_brutto: '0.00',
  status_woo: 'processing',
  oplacone_at: '2026-12-15T09:00:00Z',
  anulowane: 0,
  utworzone_at: '2026-12-15T08:00:00Z',
  pozycje: [
    { nazwa: 'Abażur lniany Półcień', sku: 'ABZ-1', ilosc: 2, cena_brutto: '61.50', brutto_linii: '123.00', vat: null },
    { nazwa: 'Lampa stołowa Zmierzch', sku: 'LMP-2', ilosc: 1, cena_brutto: '89.90', brutto_linii: '89.90', vat: null },
  ],
  ...nad,
});

let db;
let serwery;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-16T09:00:00Z'));
  db = openOmsDb(':memory:');
  serwery = [];
});
afterEach(async () => {
  for (const s of serwery) await s.close();
  db.close();
  vi.useRealTimers();
});

/** Karta zamówienia `id`; `poczta` = usługa wiadomości włączona, `nadpisania` jak w serwerze testowym. */
async function karta(id, { poczta = true, nadpisania } = {}) {
  const app = buildOmsServer({
    db,
    config,
    poller,
    faktura: createFaktura({ db, infakt: infakt() }),
    proforma: {},
    ...(poczta
      ? {
          wiadomosci: createWiadomosci({
            db,
            mailer: atrapaPoczty(),
            config,
            teraz: () => '2026-12-16T09:00:00.000Z',
          }),
        }
      : {}),
    ...(nadpisania ? { nadpisania } : {}),
  });
  serwery.push(app);
  await app.ready();
  const r = await app.inject({ method: 'GET', url: `/zamowienia/${id}`, headers: naglowek });
  expect(r.statusCode).toBe(200);
  return r.body;
}
const glowna = (html) => html.slice(html.indexOf('<main'), html.indexOf('</main>'));
const naglowekEkranu = (html) => {
  const od = html.indexOf('naglowek-ekranu');
  return html.slice(od, html.indexOf('id="wysylka"', od));
};
const ile = (html, fragment) => html.split(fragment).length - 1;

describe('karta zamówienia: szerokość i rzędy okien', () => {
  it('main z własną szerokością karty, bez „dwie-kolumny”, okna w kolejności Przesyłka, Faktura, Wiadomości, Płatności, Historia', async () => {
    const html = await karta(zapiszZamowienie(db, 'pro', zamowienie(), {}));
    expect(html).toContain('<main class="kolumna-glowna szer-karta-zamowienia"');
    const main = glowna(html);
    expect(main).not.toContain('dwie-kolumny');
    const pozycje = ['id="przesylka"', 'id="faktura"', 'id="wiadomosci"', 'id="platnosci"', 'id="historia"'].map((f) =>
      main.indexOf(f),
    );
    expect(pozycje.every((p) => p > -1)).toBe(true);
    expect(pozycje).toEqual([...pozycje].sort((a, b) => a - b));
    expect(ile(main, 'class="rzad-karty"')).toBe(2);
    // Rząd pierwszy: Przesyłka i Faktura; drugi: Wiadomości i Płatności.
    const rzedy = main.split('class="rzad-karty"');
    expect(rzedy[1]).toContain('id="przesylka"');
    expect(rzedy[1]).toContain('id="faktura"');
    expect(rzedy[1]).not.toContain('id="platnosci"');
    expect(rzedy[2]).toContain('id="wiadomosci"');
    expect(rzedy[2]).toContain('id="platnosci"');
  });

  it('bez poczty: Płatności są, Wiadomości nie ma', async () => {
    const main = glowna(await karta(zapiszZamowienie(db, 'pro', zamowienie(), {}), { poczta: false }));
    expect(main).toContain('id="platnosci"');
    expect(main).not.toContain('id="wiadomosci"');
    expect(main).not.toContain('dwie-kolumny');
    expect(ile(main, 'class="rzad-karty"')).toBe(2);
  });
});

describe('karta zamówienia: nagłówek', () => {
  it('długi numer: skrócony tytuł i przycisk z pełnym numerem do skopiowania, bez „Numer w sklepie”', async () => {
    const html = await karta(zapiszZamowienie(db, 'pro', zamowienie(), {}));
    expect(html).toContain('<h1>Zamówienie 0d5c2e1a…</h1>');
    expect(html).toContain('<title>Zamówienie 0d5c2e1a…</title>');
    expect(html).toMatch(new RegExp(`<button type="button" class="btn btn--maly" data-kopiuj-numer="${UUID}" hidden>`));
    expect(html).not.toContain('Numer w sklepie');
  });

  it('krótki numer różny od numeru w sklepie: pełny tytuł, bez przycisku, wiersz „Numer w sklepie” jest', async () => {
    const html = await karta(zapiszZamowienie(db, 'pro', zamowienie({ zrodlo_id: 101, numer: 'PC-101' }), {}));
    expect(html).toContain('<h1>Zamówienie PC-101</h1>');
    expect(naglowekEkranu(html)).not.toContain('data-kopiuj-numer');
    expect(html).toContain('<div><span>Numer w sklepie</span><span>101</span></div>');
  });

  it('status z listy wyboru (nowe) bez pastylki; zwrot spoza listy — pastylka „Zwrot”', async () => {
    const id = zapiszZamowienie(db, 'pro', zamowienie(), {});
    expect(naglowekEkranu(await karta(id))).not.toContain('znacznik-statusu');
    db.prepare("UPDATE zamowienia SET zwrot_at = '2026-12-16T08:00:00Z' WHERE id = ?").run(id);
    expect(naglowekEkranu(await karta(id))).toMatch(/<span class="[^"]*znacznik-statusu">Zwrot<\/span>/);
  });

  it('termin na dziś: „Wysłać dziś” w nagłówku', async () => {
    const id = zapiszZamowienie(db, 'pro', zamowienie(), {});
    expect(zapiszTerminWysylkiRecznego(db, id, '2026-12-16')).toBe(true);
    expect(naglowekEkranu(await karta(id))).toContain(
      '<span class="termin-naglowek termin-naglowek--dzis">Wysłać dziś</span>',
    );
  });
});

describe('karta zamówienia: Szczegóły i pozycje', () => {
  it('jeden wiersz „Płatność” z plakietką i metodą; kanał nazwą z katalogu kanałów', async () => {
    const html = await karta(zapiszZamowienie(db, 'pro', zamowienie(), {}));
    expect(ile(html, '<div><span>Płatność</span>')).toBe(1);
    expect(html).toMatch(
      /<div><span>Płatność<\/span><span><span class="znacznik [^"]*"[^>]*>Opłacone<\/span> Przelewy24<\/span><\/div>/,
    );
    expect(html).not.toContain('Status płatności');
    expect(html).toContain('<div><span>Kanał</span><span>pro.swietlik.example.test</span></div>');
  });

  it('podgląd pozycji bez wiersza „Razem”; sumy pod tabelą z przecinkiem', async () => {
    const html = await karta(zapiszZamowienie(db, 'pro', zamowienie(), {}));
    const pozycje = html.slice(html.indexOf('id="pozycje"'), html.indexOf('id="przesylka"'));
    expect(pozycje).not.toContain('wiersz-razem');
    for (const pole of ['netto', 'vat', 'brutto']) {
      expect(pozycje).toMatch(new RegExp(`data-pv-${pole}>\\d+,\\d{2}</`));
      expect(pozycje).not.toMatch(new RegExp(`data-pv-${pole}>\\d+\\.\\d{2}</`));
    }
    expect(pozycje).toMatch(/data-pv-brutto>212,90</);
  });

  it('błąd podsumowania pod tabelą: wiersz „Razem” zostaje', async () => {
    const id = zapiszZamowienie(db, 'pro', zamowienie(), {});
    const html = await karta(id, { nadpisania: { 'faktury.infakt': { opis: { regulaVat: 'odSumy' } } } });
    const pozycje = html.slice(html.indexOf('id="pozycje"'), html.indexOf('id="przesylka"'));
    expect(pozycje).toContain('<tr class="wiersz-razem">');
  });
});

describe('karta zamówienia: przyciski i faktura', () => {
  it('„Nadaj paczkę · metoda” przy znanej metodzie (Allegro Paczkomat, Kurier DPD za pobraniem)', async () => {
    const allegro = await karta(
      zapiszZamowienie(db, 'allegro_swietlik', zamowienie({ metoda_wysylki: 'allegro_paczkomat' }), {}),
    );
    expect(allegro).toMatch(/>Nadaj paczkę · Allegro Paczkomat InPost\s*<\/a>/);
    const dpd = await karta(
      zapiszZamowienie(
        db,
        'pro',
        zamowienie({ zrodlo_id: 102, numer: 'PC-102', pobranie: true, kwota_pobrania: '212.90' }),
        {},
      ),
    );
    expect(dpd).toMatch(/>Nadaj paczkę · Kurier DPD \(za pobraniem\)<\/a>/);
  });

  it('„Zarejestruj zwrot” ostrożny, „Wyślij nową wiadomość” bez wyróżnienia', async () => {
    const html = await karta(zapiszZamowienie(db, 'pro', zamowienie(), {}));
    expect(html).toMatch(/<a class="btn btn--ostrozny" href="[^"]*">Zarejestruj zwrot<\/a>/);
    const wiadomosc = html.match(/<a class="([^"]*)" href="[^"]*">Wyślij nową wiadomość<\/a>/);
    expect(wiadomosc?.[1]).toBe('btn');
  });

  it('klient nie prosił o fakturę: krótkie zdanie z odnośnikiem dla administratora, opis proformy pod rozwinięciem', async () => {
    const html = await karta(zapiszZamowienie(db, 'pro', zamowienie(), {}));
    const faktura = html.slice(html.indexOf('id="faktura"'), html.indexOf('id="wiadomosci"'));
    expect(faktura).toContain(
      'Klient nie prosił o fakturę · <a href="/ustawienia/faktury/zasady">zasady wystawiania</a></p>',
    );
    expect(faktura).not.toContain('faktura także bez prośby klienta');
    expect(faktura).toMatch(
      /<details class="co-to">\s*<summary>Co robi proforma\?<\/summary>\s*<p class="wyjasnienie">Proforma: data dzisiejsza/,
    );
  });
});

// Kanał ERLI na atrapie (wzór: tests/moduly/wysylka/nadanie-erli-07c.test.js) — metoda zamówienia `nieznana`,
// nadanie idzie drogą ERLI, a przycisk nie ma nazwy metody.
it('ERLI (metoda „nieznana”): przycisk „Nadaj paczkę” bez nazwy metody', async () => {
  vi.useRealTimers();
  const p = nowyPanel({ nadpisania: { 'wysylka.nadanie': { gotowe: () => true } } });
  try {
    zalozKonto(p.db, { login: 'operator', imie: 'Operator', haslo: 'h', rola: 'administrator', admin: true });
    p.db
      .prepare(
        `INSERT INTO kanaly_sprzedazy
      (klucz,typ,nazwa,srodowisko,zrodlo,raport,autoryzacja,pobieranie,od_utc,wersja,generacja,generacja_importu,utworzono_at,zmieniono_at,aktor_id,aktor_login)
      VALUES ('polcien_erli','erli','Półcień ERLI','produkcja','panel','TEST','polaczone','wlaczone','2026-11-01',1,1,1,'2026-11-11','2026-11-11',0,'test')`,
      )
      .run();
    zapiszKonfiguracjeIntegracji(p.db, 'erli:polcien_erli', {
      ustawienia: { adresApi: 'https://sklep.polcien.example' },
      sekrety: { kluczApi: 'atrapa' },
    });
    const atrapa = createAtrapaErli({
      db: p.db,
      kanal: 'polcien_erli',
      env: { OMS_TRYB: 'proba' },
      teraz: () => new Date('2026-11-11T12:00:00Z'),
    });
    const uslugi = createFabrykaErli({ db: p.db })({
      polaczenie: { klucz: 'polcien_erli', odUtc: null },
      http: atrapa.fetchImpl,
      sprawdzZapis() {},
    });
    const dane = await uslugi.klient.szukajZamowien({ pagination: { limit: 200 } });
    const surowe = dane.find((z) => z.delivery.typeId === 'erliPaczkomat');
    const id = zapiszZamowienie(p.db, 'polcien_erli', mapujZamowienieErli(surowe), surowe);
    expect(p.db.prepare('SELECT metoda_wysylki FROM zamowienia WHERE id = ?').get(id).metoda_wysylki).toBe('nieznana');
    await uslugi.poller.przebieg();
    const r = await get(p.app, `/zamowienia/${id}`, jako(p.db, 'operator'));
    expect(r.statusCode).toBe(200);
    expect(r.body).toMatch(/>Nadaj paczkę\s*<\/a>/);
    expect(r.body).not.toContain('Nadaj paczkę ·');
  } finally {
    await p.app.close();
    p.db.close();
  }
});

describe('arkusz karty zamówienia', () => {
  const css = readFileSync(new URL('../../../src/public/oms-uklad.css', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const reguly = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) reguly.push({ selektor: m[1].trim(), tresc: m[2] });
  const tresc = (selektor) =>
    reguly
      .filter((r) => r.selektor.split(',').some((s) => s.trim() === selektor))
      .map((r) => r.tresc)
      .join(';');

  it('szerokość do 1680 px, rzędy i metryczka rozciągnięte, wariant ostrożnego przycisku', () => {
    expect(tresc('.szer-karta-zamowienia > :not(style)')).toMatch(/max-width:\s*1680px/);
    const rzad = tresc('.szer-karta-zamowienia .rzad-karty');
    expect(rzad).toMatch(/display:\s*grid/);
    expect(rzad).toMatch(/align-items:\s*stretch/);
    expect(rzad).not.toMatch(/align-items:\s*start/);
    expect(tresc('.szer-karta-zamowienia .metryczka')).toMatch(/align-items:\s*stretch/);
    expect(tresc('.btn--ostrozny')).toMatch(/color:\s*var\(--blad-tekst\)/);
  });
});
