// Cały ekran podglądu oferty „jak na Allegro”: prawdziwe ekrany (szablon opisu i karta) rysują przycisk i okno,
// a kolejne zapytania powstają z tego, co jest w HTML — adres podpowiedzi z wyszukiwarki, id karty z podpowiedzi,
// sekcje z danych edytora, adres trasy z okna. Do tego szwy: nazwy `data-opa-*` w partialu, skrypcie okna i widoku.
// Klienci Allegro to atrapy bez żadnego wywołania; dane zmyślone („Pracownia Półcień”, lampy, abażury).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { definicjeKanalowHistoryczne } from '../../pomoc/przykladowe-definicje-kanalow.js';
import { utworzKarte } from '../../../src/oms/db/magazyn.js';
import { zapiszUstawieniaOfertKonta } from '../../../src/oms/db/oferty-kanalow.ts';
import { znakInstalacji } from '../../../src/moduly/magazyn/services/oferty-wspolne.js';
import { zapiszSzablonOpisu } from '../../../src/moduly/magazyn/services/szablony-opisow.js';
import { opisKategorii } from '../../../src/domena/tresc-oferty-allegro.js';
import { kategoriaAllegroDemo, parametryKategoriiAllegroDemo } from '../../../scripts/demo-dane-katalog.mjs';
import { zalozKonto, ustawUprawnienia } from '../../../src/core/bezpieczenstwo/konta.js';
import { podpisz, NAZWA_CIASTECZKA_OMS } from '../../../src/core/bezpieczenstwo/sesja.js';
import { wczytajSekret } from '../../../src/core/bezpieczenstwo/sekret-sesji.js';

const KONTO = 'allegro_polcien';
const KONTO_DRUGIE = 'allegro_polcien_outlet';
const T0 = '2026-11-14T08:00:00.000Z';
const SZABLONY = '/magazyn/ustawienia/szablony-opisow';
const SHA = ['a', 'b', 'c'].map((z) => z.repeat(64));
const auth = {
  authorization: `Basic ${Buffer.from('operator:atrapa').toString('base64')}`,
  origin: 'http://localhost',
};
const plik = (sciezka) => readFileSync(new URL(`../../../${sciezka}`, import.meta.url), 'utf8');

let db, app, klienci, konta, szablonId;

const atrapa = () => {
  const brakWywolan = () =>
    vi.fn(async () => {
      throw new Error('podgląd nie woła Allegro');
    });
  return {
    podgladOplat: brakWywolan(),
    pobierzKategorie: brakWywolan(),
    pobierzParametryKategorii: brakWywolan(),
    utworzOferte: brakWywolan(),
    zmienOferte: brakWywolan(),
    zmienStatusOferty: brakWywolan(),
    komendaIlosci: brakWywolan(),
    komendaCeny: brakWywolan(),
    pobierzOferte: brakWywolan(),
    wgrajZdjecie: brakWywolan(),
  };
};

/** Karta lampy z dwoma zdjęciami w magazynie OMS (adres źródłowy poza Allegro i plik `<sha>.jpg`). */
function karta(nazwa, sku) {
  const id = utworzKarte(
    db,
    {
      nazwa,
      sku,
      cena_gr: 12900,
      stawka_vat: '23',
      marka: 'Pracownia Półcień',
      kategoria_glowna: 'Lampy stołowe',
      szerokosc_mm: 255,
      opis_sekcje_json: JSON.stringify({ sekcje: [{ elementy: [{ typ: 'tekst', html: '<p>Opis z bazy.</p>' }] }] }),
    },
    { at: T0 },
  );
  db.prepare('UPDATE karty_produktow SET informacja_bezpieczenstwa = ? WHERE id = ?').run(
    JSON.stringify({ typ: 'TEXT', tekst: 'Nie zostawiaj włączonej lampy bez nadzoru.' }),
    id,
  );
  const zdj = db.prepare(`INSERT INTO zdjecia_kart (karta_id, kolejnosc, zrodlo, adres_zrodlowy, plik, sha256, typ,
    rozmiar, ai, ai_reczne, utworzono_at) VALUES (?, ?, 'reczne', ?, ?, ?, 'image/jpeg', 100, 0, 1, ?)`);
  for (let i = 0; i < 2; i++)
    zdj.run(id, i, `https://polcien.example.invalid/${sku}-${i + 1}.jpg`, `${SHA[i]}.jpg`, SHA[i], T0);
  return id;
}

const serwer = () =>
  buildOmsServer({
    db,
    config: { auth: { user: 'operator', pass: 'atrapa' }, definicje: definicjeKanalowHistoryczne },
    magazyn: { stan: () => ({ trwa: false, kanaly: [] }) },
    nadpisania: {
      'kanaly.klienciKanalow': klienci,
      'kanaly.repozytoriumKanalow': {
        listaTypu: (typ) => (typ === 'allegro' ? konta : []),
        zapisyZablokowane: () => false,
        konfliktKlucza: () => false,
      },
    },
  });

/** Zalogowane konto bez administratora z podanymi ekranami. */
async function zalogowany(login, ekrany) {
  const id = zalozKonto(db, { login, imie: 'Jan', haslo: 'test', rola: 'sprzedaz' });
  ustawUprawnienia(db, id, ekrany);
  return {
    origin: 'http://localhost',
    cookie: `${NAZWA_CIASTECZKA_OMS}=${podpisz(login, wczytajSekret(db), Date.now(), 0)}`,
  };
}

const atrybut = (znacznik, nazwa) => new RegExp(`\\s${nazwa}(?:="([^"]*)")?[\\s>]`).exec(znacznik);
const wartosc = (znacznik, nazwa) => atrybut(znacznik, nazwa)?.[1];
const odEncji = (s) =>
  s
    .replaceAll('&#34;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
/** Wszystkie znaczniki otwierające z danym atrybutem. */
const znaczniki = (html, nazwa) =>
  [...html.matchAll(/<[a-z][^>]*>/g)].map((m) => m[0]).filter((z) => atrybut(z, nazwa));
/** Sekcje stanu edytora: to samo, co `sekcjeOpisu()` wyśle po otwarciu okna bez zmian w edytorze. */
const sekcjeEdytora = (html) => {
  const json = /<script type="application\/json" data-opis-dane>([\s\S]*?)<\/script>/.exec(html)?.[1];
  expect(json, 'dane edytora opisu').toBeTruthy();
  return JSON.parse(json).sekcje;
};

/** Okno podglądu z ekranu: jeden przycisk, jedno okno i adres trasy z okna. */
function oknoPodgladu(html) {
  expect(znaczniki(html, 'data-opa-otworz')).toHaveLength(1);
  expect(znaczniki(html, 'data-opa-otworz')[0]).toMatch(/^<button type="button"[^>]*>$/);
  expect(html).toContain('>Podgląd na Allegro</button>');
  const okna = znaczniki(html, 'data-opa-okno');
  expect(okna).toHaveLength(1);
  expect(okna[0].startsWith('<dialog')).toBe(true);
  expect(znaczniki(html, 'data-opa-ramka')).toHaveLength(1);
  expect(znaczniki(html, 'data-opa-zamknij')).toHaveLength(1);
  expect(znaczniki(html, 'data-opa-przelacz').map((z) => wartosc(z, 'data-opa-przelacz'))).toEqual([
    'komputer',
    'telefon',
  ]);
  expect(html).toContain('opis-podglad.js');
  return { okno: okna[0], adres: odEncji(wartosc(okna[0], 'data-opa-adres') ?? '') };
}

/** POST jak `opis-podglad.js`: JSON pod adres z okna. */
const zapytaj = (adres, cialo, headers = auth) =>
  app.inject({
    method: 'POST',
    url: adres,
    payload: JSON.stringify(cialo),
    headers: { ...headers, 'content-type': 'application/json', accept: 'text/html' },
  });

/** Ścieżka okna szablonu: ekran → wyszukiwarka → podpowiedź → podgląd z sekcjami szablonu. */
async function sciezkaSzablonu(headers, fraza = 'Murawa') {
  const ekran = await app.inject({ method: 'GET', url: `${SZABLONY}?id=${szablonId}`, headers });
  expect(ekran.statusCode).toBe(200);
  const { okno, adres } = oknoPodgladu(ekran.body);
  expect(wartosc(okno, 'data-opa-rodzaj')).toBe('szablon');
  expect(atrybut(okno, 'data-opa-karta')).toBeNull();
  const wyszukiwarki = znaczniki(ekran.body, 'data-wybor-karty');
  expect(wyszukiwarki).toHaveLength(1);
  expect(ekran.body).toContain('wybor-karty.js');
  const podpowiedzi = await app.inject({
    method: 'GET',
    url: `${odEncji(wartosc(wyszukiwarki[0], 'data-wybor-karty'))}?q=${encodeURIComponent(fraza)}`,
    headers,
  });
  expect(podpowiedzi.statusCode).toBe(200);
  const lista = podpowiedzi.json();
  expect(lista.map((p) => p.nazwa)).toEqual(['Abażur lniany Murawa']);
  const sekcje = sekcjeEdytora(ekran.body);
  expect(sekcje).toEqual([
    {
      elementy: [
        { typ: 'tekst', html: '<h2>Lniany klosz, ciepłe światło</h2>' },
        { typ: 'zdjecie', adres: 'karta:2' },
      ],
    },
  ]);
  return { adres, sekcje, kartaId: lista[0].id };
}

beforeEach(async () => {
  db = openOmsDb(':memory:');
  klienci = { [KONTO]: atrapa(), [KONTO_DRUGIE]: atrapa() };
  konta = [
    { klucz: KONTO, nazwa: 'Półcień', autoryzacja: 'polaczone', srodowisko: 'produkcja' },
    { klucz: KONTO_DRUGIE, nazwa: 'Półcień Outlet', autoryzacja: 'polaczone', srodowisko: 'produkcja' },
  ];
  app = serwer();
  await app.ready();
  db.prepare(
    `INSERT INTO allegro_mapa_kategorii (kategoria_karty, srodowisko, kategoria_allegro_id) VALUES (?, 'produkcja', ?)`,
  ).run('Lampy stołowe', '257');
  const opis = opisKategorii(['5', '256', '257'].map(kategoriaAllegroDemo), parametryKategoriiAllegroDemo('257'));
  for (const konto of [KONTO, KONTO_DRUGIE]) {
    db.prepare(
      `INSERT INTO kanaly_kategorie (polaczenie, kategoria_id, sciezka_json, parametry_json, pobrano_at) VALUES (?, '257', ?, ?, ?)`,
    ).run(
      konto,
      JSON.stringify(opis.sciezka),
      JSON.stringify({
        wersja: opis.wersja,
        lisc: opis.lisc,
        tworzenieProduktu: opis.tworzenieProduktu,
        parametry: opis.parametry,
      }),
      T0,
    );
    zapiszUstawieniaOfertKonta(
      db,
      konto,
      {
        narzutProcent: 0,
        stalaIlosc: 5,
        czasWysylkiDni: 2,
        cennikDostaw: 'cennik-1',
        stawkaVat: '23',
        zwrotyId: 'zwrot-1',
        reklamacjeId: 'rekl-1',
        producentId: 'prod-konta',
        slowniki: {
          pobranoAt: T0,
          cenniki: [{ id: 'cennik-1', nazwa: 'Pracownia Półcień — standard' }],
          zwroty: [],
          reklamacje: [],
          gwarancje: [],
          producenci: [],
          osoby: [],
        },
      },
      { teraz: T0 },
    );
  }
  karta('Lampa stołowa Gliwka', 'GLW-1');
  karta('Abażur lniany Murawa', 'MUR-1');
  const zapis = zapiszSzablonOpisu(db, {
    nazwa: 'Lampy — klosz i zdjęcie',
    sekcje: [
      {
        elementy: [
          { typ: 'tekst', html: '<h2>Lniany klosz, ciepłe światło</h2>' },
          { typ: 'zdjecie', adres: 'karta:2' },
        ],
      },
    ],
    teraz: T0,
  });
  expect(zapis.szablon, 'szablon w bazie').toBeTruthy();
  szablonId = zapis.szablon.id;
  // Jednorazowe zapisy spoza podglądu, zanim liczymy zmiany: sekret sesji, znak instalacji (pierwsza treść oferty
  // w życiu bazy) i pierwsze wejście konta serwisowego z Basic Auth.
  wczytajSekret(db);
  znakInstalacji(db);
  expect((await app.inject({ method: 'GET', url: '/magazyn/ustawienia', headers: auth })).statusCode).toBe(200);
});
afterEach(async () => {
  await app.close();
  db.close();
});

describe('ekran podglądu oferty na Allegro', () => {
  it('szablon: ekran → podpowiedź → podgląd tej karty z sekcjami szablonu; drugie konto; baza bez zmian', async () => {
    const przed = db.prepare('SELECT total_changes() AS n').get().n;
    const { adres, sekcje, kartaId } = await sciezkaSzablonu(auth);

    const r = await zapytaj(adres, { rodzaj: 'szablon', kartaId, konto: null, sekcje });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('data-podglad-opisu');
    expect(r.body).toContain('<h2 class="opa-nazwa">Abażur lniany Murawa</h2>');
    expect(r.body).not.toContain('Lampa stołowa Gliwka');
    expect(r.body).toContain('<h2>Lniany klosz, ciepłe światło</h2>');
    expect(r.body).not.toContain('Opis z bazy.');
    expect(r.body).toContain(`src="/magazyn/zdjecia/${SHA[1]}.jpg" alt="Zdjęcie w sekcji 1"`);
    // Bez wybranego konta — pierwsze; zmiana w `[data-opa-konto]` wysyła jego wartość.
    const wybor = znaczniki(r.body, 'data-opa-konto');
    expect(wybor).toHaveLength(1);
    expect(r.body).toContain(`<option value="${KONTO}" selected>Półcień</option>`);

    const drugie = await zapytaj(adres, { rodzaj: 'szablon', kartaId, konto: KONTO_DRUGIE, sekcje });
    expect(drugie.statusCode).toBe(200);
    expect(drugie.body).toContain(`<option value="${KONTO_DRUGIE}" selected>Półcień Outlet</option>`);
    expect(drugie.body).not.toContain(`<option value="${KONTO}" selected>`);
    expect(drugie.body).toContain('<h2 class="opa-nazwa">Abażur lniany Murawa</h2>');

    expect(db.prepare('SELECT total_changes() AS n').get().n).toBe(przed);
    for (const klient of Object.values(klienci))
      for (const f of Object.values(klient)) expect(f).not.toHaveBeenCalled();
  });

  it('karta: ekran karty → okno z id tej karty, bez wyszukiwarki → podgląd z sekcjami edytora', async () => {
    const id = db.prepare("SELECT id FROM karty_produktow WHERE sku = 'GLW-1'").get().id;
    const przed = db.prepare('SELECT total_changes() AS n').get().n;
    const ekran = await app.inject({ method: 'GET', url: `/magazyn/${id}`, headers: auth });
    expect(ekran.statusCode).toBe(200);
    const { okno, adres } = oknoPodgladu(ekran.body);
    expect(wartosc(okno, 'data-opa-rodzaj')).toBe('karta');
    const kartaId = Number(wartosc(okno, 'data-opa-karta'));
    expect(kartaId).toBe(id);
    expect(znaczniki(ekran.body, 'data-wybor-karty')).toHaveLength(0);

    const sekcje = sekcjeEdytora(ekran.body);
    expect(sekcje).toEqual([{ elementy: [{ typ: 'tekst', html: '<p>Opis z bazy.</p>' }] }]);
    const r = await zapytaj(adres, { rodzaj: 'karta', kartaId, konto: null, sekcje });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('<h2 class="opa-nazwa">Lampa stołowa Gliwka</h2>');
    expect(r.body).toContain('<p>Opis z bazy.</p>');
    expect(db.prepare('SELECT total_changes() AS n').get().n).toBe(przed);
  });

  it('konto bez administratora z ekranem szablonów: odczyt i podgląd 200, zapis szablonu 403, karta bez Magazynu 403', async () => {
    for (const [login, ekrany] of [
      ['kierownik', ['magazyn', 'ustawienia']],
      ['ksiegowa', ['ustawienia']],
    ]) {
      const headers = await zalogowany(login, ekrany);
      const przed = db.prepare('SELECT total_changes() AS n').get().n;
      const { adres, sekcje, kartaId } = await sciezkaSzablonu(headers);
      const r = await zapytaj(adres, { rodzaj: 'szablon', kartaId, konto: null, sekcje }, headers);
      expect(r.statusCode, login).toBe(200);
      expect(r.body).toContain('<h2 class="opa-nazwa">Abażur lniany Murawa</h2>');

      const zapis = await app.inject({
        method: 'POST',
        url: SZABLONY,
        payload: new URLSearchParams({
          id: String(szablonId),
          nazwa: 'Przejęty szablon',
          opis_sekcje_json: JSON.stringify({ sekcje }),
          akcja: 'zapisz',
        }).toString(),
        headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
      });
      expect(zapis.statusCode, login).toBe(403);
      expect(db.prepare('SELECT nazwa FROM szablony_opisow WHERE id = ?').get(szablonId).nazwa).toBe(
        'Lampy — klosz i zdjęcie',
      );

      const naKarcie = await zapytaj(adres, { rodzaj: 'karta', kartaId, konto: null, sekcje: [] }, headers);
      expect(naKarcie.statusCode, login).toBe(ekrany.includes('magazyn') ? 200 : 403);
      expect(db.prepare('SELECT total_changes() AS n').get().n, login).toBe(przed);
    }
  });

  it('podpowiedzi kart: sam Magazyn tak, bez Magazynu i bez Ustawień 403', async () => {
    const adres = '/magazyn/karty/podpowiedzi?q=Murawa';
    const sprzedawca = await zalogowany('sprzedawca', ['magazyn']);
    const r = await app.inject({ method: 'GET', url: adres, headers: sprzedawca });
    expect(r.statusCode).toBe(200);
    expect(r.json().map((p) => p.nazwa)).toEqual(['Abażur lniany Murawa']);
    const pakowacz = await zalogowany('pakowacz', ['zamowienia']);
    const odmowa = await app.inject({ method: 'GET', url: adres, headers: pakowacz });
    expect(odmowa.statusCode).toBe(403);
    expect(odmowa.body).not.toContain('Murawa');
  });
});

describe('szwy okna podglądu: partial, skrypt okna i widok fragmentu', () => {
  const partial = plik('src/moduly/magazyn/widoki/_karta-opis-edytor.ejs');
  const widok = plik('src/moduly/magazyn/widoki/_podglad-opisu-allegro.ejs');
  const skrypt = plik('src/public/opis-podglad.js');
  // To samo okno stoi na ekranie wystawiania ofert (przyciski kart i konto wystawiania).
  const ekranOfert = plik('src/moduly/magazyn/widoki/magazyn-oferty-podglad.ejs');
  const nazwy = (tekst) => new Set([...tekst.matchAll(/data-opa-[a-z]+(?:-[a-z]+)*/g)].map((m) => m[0]));

  it('każdy `data-opa-*` czytany przez skrypt jest w partialu albo w widoku, i odwrotnie', () => {
    const wHtml = new Set([...nazwy(partial), ...nazwy(widok), ...nazwy(ekranOfert)]);
    const wSkrypcie = nazwy(skrypt);
    expect(wSkrypcie.size).toBeGreaterThan(5);
    for (const n of wSkrypcie) expect(wHtml, `${n} ze skryptu`).toContain(n);
    for (const n of nazwy(partial)) expect(wSkrypcie, `${n} z partialu`).toContain(n);
    for (const n of nazwy(ekranOfert)) expect(wSkrypcie, `${n} z ekranu ofert`).toContain(n);
    // Widok daje skryptowi wybór konta; tryb telefonu ustawia skrypt na ramce z partialu, a style czytają go w widoku.
    expect(widok).toMatch(/<select data-opa-konto>/);
    expect(skrypt).toContain("ramka.setAttribute('data-opa-widok', widok)");
    expect(plik('src/public/opis-edytor.css')).toContain('[data-opa-widok="telefon"]');
  });

  it('adres trasy w oknie i domyślny adres skryptu są tą samą trasą', () => {
    const zOkna = /data-opa-adres="([^"]+)"/.exec(partial)?.[1];
    expect(zOkna).toBe('/magazyn/oferty/podglad-opisu');
    expect(skrypt).toContain(`?? '${zOkna}'`);
    expect(plik('src/moduly/magazyn/podglad-opisu.js')).toContain(`app.post('${zOkna}'`);
  });
});
