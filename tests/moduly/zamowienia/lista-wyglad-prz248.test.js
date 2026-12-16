// Wygląd listy zamówień: belka akcji masowych, podtytuł z liczbą i stanem synchronizacji,
// tokeny filtrów (bez „Filtruj” i bez rzędu chipów) oraz skróty tokenu Data.
// Zegar zamrożony na 15 grudnia 2026, 21:00 w Warszawie — od niego liczą się „dziś” i skróty dat.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { zbudujOms } from '../../../src/oms/bootstrap.ts';
import { zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { KANALY_TESTOWE } from './lista/testowe-dane-listy.js';

let a;
let cookie;
let katalog;
const bezEncji = (s) => s.replaceAll('&amp;', '&');
const tekst = (html) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-15T20:00:00Z'));
  katalog = mkdtempSync(join(tmpdir(), 'oms-lista-wyglad-'));
  a = await zbudujOms({
    env: {
      OMS_DB_PATH: join(katalog, 'oms.sqlite'),
      OMS_SPRZEDAWCA_NIP: '1234563218',
      OMS_RACHUNEK: '34109010140000000000000000',
      OMS_USER: 'bootstrap',
      OMS_PASS: 'syntetyczne',
      OMS_PROFORMY_KATALOG: tmpdir(),
      OMS_ETYKIETY_KATALOG: tmpdir(),
      OMS_KANALY: JSON.stringify(KANALY_TESTOWE),
    },
  });
  zalozKonto(a.db, { login: 'tester', imie: 'Test', haslo: 'syntetyczne-haslo-wyglad', rola: 'admin', admin: true });
  const login = await a.app.inject({
    method: 'POST',
    url: '/login',
    headers: { origin: 'http://localhost', 'content-type': 'application/x-www-form-urlencoded' },
    payload: 'uzytkownik=tester&haslo=syntetyczne-haslo-wyglad&powrot=%2F',
  });
  cookie = String(login.headers['set-cookie']).match(/sesja_oms=[^;]+/)[0];
});
afterEach(async () => {
  await a.app.close();
  a.db.close();
  rmSync(katalog, { recursive: true, force: true });
  vi.useRealTimers();
});

/** Zamówienia „Pracowni Półcień” — lampy i abażury, dane zmyślone. */
function wstawZamowienia(n) {
  const ins = a.db.prepare(`INSERT INTO zamowienia (sklep, zrodlo_id, numer, kwota_brutto, metoda_wysylki,
    metoda_platnosci, utworzone_at) VALUES ('kanal_a', ?, ?, '189.00', 'dpd', 'BLIK', '2026-12-14T10:00:00')`);
  for (let i = 1; i <= n; i++) ins.run(i, `PP-${i}`);
}

/**
 * Panel z podstawionym stanem pollera — kanały z `OMS_KANALY` bez poświadczeń nie mają pollera,
 * więc stan synchronizacji podajemy wprost (jak w teście plakietek listy).
 */
async function listaZPollerem(stan) {
  const db = openOmsDb(':memory:');
  db.prepare(
    `INSERT INTO zamowienia (sklep, zrodlo_id, numer, kwota_brutto, metoda_wysylki, utworzone_at)
     VALUES ('kanal_a', 1, 'PP-1', '189.00', 'dpd', '2026-12-14T10:00:00')`,
  ).run();
  const app = buildOmsServer({
    db,
    config: { auth: { user: 'tester', pass: 'x' }, definicje: KANALY_TESTOWE },
    poller: { stan: () => ({ sklep: 'kanal_a', ...stan }) },
  });
  try {
    await app.ready();
    const r = await app.inject({
      url: '/?wszystkie=1',
      headers: { authorization: 'Basic ' + Buffer.from('tester:x').toString('base64') },
    });
    expect(r.statusCode, r.body.slice(0, 300)).toBe(200);
    return r.body;
  } finally {
    await app.close();
    db.close();
  }
}

async function lista(url = '/?wszystkie=1') {
  const r = await a.app.inject({ url, headers: { cookie } });
  expect(r.statusCode, r.body.slice(0, 300)).toBe(200);
  return r.body;
}

const formularzMasowy = (html) => html.match(/<form class="masowe"[\s\S]*?<\/form>/)?.[0] ?? '';
const belka = (html) => html.match(/<div class="belka-masowa">[\s\S]*?<div class="przewijak-tabeli">/)?.[0] ?? '';
const podtytul = (html) => html.match(/<p class="lista-podtytul">[\s\S]*?<\/p>/)?.[0] ?? '';

describe('lista zamówień — belka akcji masowych', () => {
  it('przyciski w kolejności Scal → Przygotuj przesyłki → Wystaw faktury → Wydruki, bez „Scal zaznaczone”', async () => {
    wstawZamowienia(2);
    const html = await lista();
    const napisy = tekst(belka(html));
    const pozycje = ['Scal', 'Przygotuj przesyłki', 'Wystaw faktury', 'Wydruki'].map((n) =>
      napisy.search(new RegExp(`(^| )${n}( |$)`)),
    );
    expect(
      pozycje.every((p) => p >= 0),
      napisy,
    ).toBe(true);
    expect([...pozycje].sort((x, y) => x - y)).toEqual(pozycje);
    expect(html).not.toContain('Scal zaznaczone');
  });

  it('żadna etykieta w formularzu akcji masowych nie kończy się wielokropkiem', async () => {
    wstawZamowienia(2);
    const form = formularzMasowy(await lista());
    expect(form).toContain('formaction="/zamowienia/masowe/scal-podglad"');
    expect(form).not.toContain('…');
    expect(form).not.toContain('&hellip;');
  });

  it('lista statusu zaczyna się od „Zmień status na”', async () => {
    wstawZamowienia(1);
    const select = (await lista()).match(/<select id="masowy-status"[\s\S]*?<\/select>/)?.[0] ?? '';
    expect(select.match(/<option[^>]*>([^<]*)<\/option>/)?.[1]).toBe('Zmień status na');
    expect(select).not.toContain('— wybierz —');
  });

  it('skrypt zaznaczeń, licznik i pole „zaznacz wszystkie” są ukryte do startu skryptu; odnośnik zostaje', async () => {
    wstawZamowienia(2);
    const html = await lista();
    expect(html).toMatch(/<script type="module" src="[^"]*lista-zaznaczenia\.js[^"]*"><\/script>/);
    expect(html).toMatch(/<span class="belka-licznik" hidden><\/span>/);
    expect(html).toMatch(/<input type="checkbox" class="zaznacz-wszystkie-pole"[^>]*\shidden>/);
    expect(html).toMatch(/<a class="zaznacz-wszystkie" href="[^"]*zaznacz=1/);
  });
});

describe('lista zamówień — filtry jako tokeny', () => {
  it('bez przycisku „Filtruj” i bez rzędu chipów', async () => {
    wstawZamowienia(1);
    const html = await lista('/?wszystkie=1&wysylka=dpd&wysylka=inpost_paczkomat');
    expect(html).not.toMatch(/>\s*Filtruj\s*</);
    expect(html).not.toContain('class="chipy"');
  });

  it('krzyżyk tokenu zdejmuje cały filtr — wszystkie wartości tej listy', async () => {
    wstawZamowienia(1);
    const html = bezEncji(await lista('/?wszystkie=1&wysylka=dpd&wysylka=inpost_paczkomat&kanal=kanal_b'));
    expect(html).toContain(
      '<a class="token-filtra__zdejmij" href="/?wszystkie=1&kanal=kanal_b" aria-label="Usuń filtr Wysyłka">',
    );
  });

  it('skróty Daty liczone od dzisiejszego dnia w Warszawie', async () => {
    wstawZamowienia(1);
    const html = bezEncji(await lista());
    const skroty = html.match(/<div class="skroty-dat">([\s\S]*?)<\/div>/)?.[1] ?? '';
    const pary = [...skroty.matchAll(/<a href="([^"]*)">([^<]*)<\/a>/g)].map((m) => [m[2], m[1]]);
    expect(pary).toEqual([
      ['Dziś', '/?wszystkie=1&od=2026-12-15&do=2026-12-15'],
      ['Ostatnie 7 dni', '/?wszystkie=1&od=2026-12-09&do=2026-12-15'],
      ['Ten miesiąc', '/?wszystkie=1&od=2026-12-01&do=2026-12-15'],
    ]);
  });

  it('token Data z zakresem „Ten miesiąc” — krzyżyk zdejmuje obie daty i zostawia inne filtry', async () => {
    wstawZamowienia(1);
    const html = bezEncji(await lista('/?wszystkie=1&od=2026-12-01&do=2026-12-15&kanal=kanal_b'));
    expect(html).toContain(
      'Data <b>Ten miesiąc</b><a class="token-filtra__zdejmij" href="/?wszystkie=1&kanal=kanal_b" aria-label="Usuń filtr Data">',
    );
  });
});

describe('lista zamówień — podtytuł', () => {
  it('liczba zamówień z odmianą stoi w podtytule', async () => {
    wstawZamowienia(5);
    expect(tekst(podtytul(await lista()))).toMatch(/^5 zamówień/);
    a.db.prepare('DELETE FROM zamowienia WHERE id > 2').run();
    expect(tekst(podtytul(await lista()))).toMatch(/^2 zamówienia/);
  });

  it('przebieg bez błędu: ptaszek i „zsynchronizowano dziś HH:MM”', async () => {
    const html = await listaZPollerem({ ostatni_przebieg_at: '2026-12-15T19:30:00.000Z', ostatni_blad: null });
    const p = podtytul(html);
    expect(p).toContain('class="lista-podtytul__ptaszek"');
    expect(tekst(p)).toBe('1 zamówienie · zsynchronizowano dziś 20:30');
    expect(html).not.toMatch(/<p class="uwaga">Błąd/);
  });

  it('przebieg z błędem: bez ptaszka „ostatnia synchronizacja …” i osobny akapit błędu', async () => {
    const html = await listaZPollerem({
      ostatni_przebieg_at: '2026-12-14T07:10:00.000Z',
      ostatni_blad: 'Sklep odrzucił zamówienie lampy Półcień',
      ostatni_blad_rodzaj: 'pominiecie',
      ostatni_blad_prob: 5,
    });
    const p = podtytul(html);
    expect(p).not.toContain('lista-podtytul__ptaszek');
    expect(tekst(p)).toBe('1 zamówienie · ostatnia synchronizacja wczoraj 08:10');
    expect(html).toMatch(/<p class="uwaga">Błąd \(Sklep syntetyczny A\): [^<]*lampy Półcień/);
  });
});
