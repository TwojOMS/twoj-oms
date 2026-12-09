// Podgląd oferty „jak na Allegro” na ekranie wystawiania (`/magazyn/oferty/podglad`). Karta bez odmów
// dostaje przycisk „Podgląd na Allegro”; okno pyta trasę podglądu (rodzaj `oferta`) o tę kartę na koncie, na które
// się wystawia, a trasa pokazuje treść z tej samej domeny co wystawienie (`ofertaAllegroKarty` → `szkic`): nazwę,
// zdjęcia, cenę, parametry i opis w sekcjach Allegro. Zapytanie powstaje z HTML ekranu (adres i konto z okna, id karty
// z przycisku). Trasa tylko czyta. Klient Allegro to atrapa; dane zmyślone („Pracownia Półcień”, lampy).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { definicjeKanalowHistoryczne } from '../../pomoc/przykladowe-definicje-kanalow.js';
import { szyfrTestowy } from '../../pomoc/sejf-testowy.ts';
import { utworzKarte } from '../../../src/oms/db/magazyn.js';
import { zapiszUstawieniaOfertKonta } from '../../../src/oms/db/oferty-kanalow.ts';
import { migawkaStanow } from '../../../src/oms/db/stany-magazynowe.js';
import { ofertaAllegroKarty } from '../../../src/moduly/magazyn/services/tresc-oferty-allegro.js';
import { znakInstalacji } from '../../../src/moduly/magazyn/services/oferty-wspolne.js';
import { opisKategorii } from '../../../src/domena/tresc-oferty-allegro.js';
import { kategoriaAllegroDemo, parametryKategoriiAllegroDemo } from '../../../scripts/demo-dane-katalog.mjs';
import { zalozKonto, ustawUprawnienia } from '../../../src/core/bezpieczenstwo/konta.js';
import { podpisz, NAZWA_CIASTECZKA_OMS } from '../../../src/core/bezpieczenstwo/sesja.js';
import { wczytajSekret } from '../../../src/core/bezpieczenstwo/sekret-sesji.js';
import slowniki from '../../fixtures/allegro/e3-dok-slowniki.json' with { type: 'json' };

const KONTO = 'allegro_polcien';
const KONTO_DRUGIE = 'allegro_polcien_outlet';
const T0 = '2026-11-14T08:00:00.000Z';
const OFERTY = ['allegro:api:sale:offers:write', 'allegro:api:sale:settings:read'];
const SHA = ['a', 'b', 'c'].map((z) => z.repeat(64));
const jwt = (scope) => ['e30', Buffer.from(JSON.stringify({ scope })).toString('base64url'), 'podpis'].join('.');
const auth = {
  authorization: `Basic ${Buffer.from('operator:atrapa').toString('base64')}`,
  origin: 'http://localhost',
};
const KONTA = [
  { klucz: KONTO, nazwa: 'Półcień', autoryzacja: 'polaczone', srodowisko: 'produkcja' },
  { klucz: KONTO_DRUGIE, nazwa: 'Półcień Outlet', autoryzacja: 'polaczone', srodowisko: 'produkcja' },
];

let db, app, klienci;

const podglad = (ids, headers = auth) =>
  app.inject({
    method: 'POST',
    url: '/magazyn/oferty/podglad',
    payload: new URLSearchParams([['konto', KONTO], ...ids.map((id) => ['zaznaczone', String(id)])]).toString(),
    headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
  });
/** POST jak `opis-podglad.js` w trybie oferty: JSON bez sekcji (opis z karty, nie z edytora). */
const zapytaj = (adres, cialo, headers = auth) =>
  app.inject({
    method: 'POST',
    url: adres,
    payload: JSON.stringify(cialo),
    headers: { ...headers, 'content-type': 'application/json', accept: 'text/html' },
  });

const atrybut = (znacznik, nazwa) => new RegExp(`\\s${nazwa}(?:="([^"]*)")?[\\s>]`).exec(znacznik);
const wartosc = (znacznik, nazwa) => atrybut(znacznik, nazwa)?.[1];
const odEncji = (s) =>
  s
    .replaceAll('&#34;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
const znaczniki = (html, nazwa) =>
  [...html.matchAll(/<[a-z][^>]*>/g)].map((m) => m[0]).filter((z) => atrybut(z, nazwa));
const wystaw = (html) => Number(/Wystaw oferty \((\d+)\)/.exec(html)?.[1]);
/** Sekcja ekranu jednej karty (od jej nagłówka do następnej sekcji). */
const sekcjaKarty = (html, id) => {
  const start = html.indexOf(`<a href="/magazyn/${id}">`);
  expect(start, `sekcja karty ${id}`).toBeGreaterThan(-1);
  const koniec = html.indexOf('</section>', start);
  return html.slice(start, koniec);
};
const stanBazy = () =>
  JSON.stringify([
    db.prepare('SELECT total_changes() AS n').get().n,
    ...['karty_produktow', 'karty_allegro', 'oferty_kanalow', 'zdjecia_kart', 'zdjecia_kart_allegro'].map((t) =>
      db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all(),
    ),
  ]);

const atrapa = () => ({
  podgladOplat: vi.fn(async () => structuredClone(slowniki.podgladOplat)),
  pobierzKategorie: vi.fn(async (id) => kategoriaAllegroDemo(id)),
  pobierzParametryKategorii: vi.fn(async (id) => parametryKategoriiAllegroDemo(id)),
  utworzOferte: vi.fn(),
  zmienOferte: vi.fn(),
  zmienStatusOferty: vi.fn(),
  komendaIlosci: vi.fn(),
  komendaCeny: vi.fn(),
  pobierzOferte: vi.fn(),
  wgrajZdjecie: vi.fn(),
});

/**
 * Karta lampy gotowa do wystawienia: marka, GPSR konta, wymiary, waga, trzy zdjęcia z plikami w magazynie OMS
 * i opis w dwóch sekcjach — tekst ze zdjęciem obok (2. zdjęcie galerii) i sam tekst.
 */
function karta(n, dodatki = {}) {
  const id = utworzKarte(
    db,
    {
      nazwa: `Lampa stołowa Gliwka ${n}`,
      sku: `GLW-${n}`,
      cena_gr: 5900,
      stawka_vat: '23',
      marka: 'Pracownia Półcień',
      kategoria_glowna: 'Lampy stołowe',
      szerokosc_mm: 255,
      wysokosc_mm: 300,
      glebokosc_mm: 255,
      waga_g: 1200,
      ...dodatki,
    },
    { at: T0 },
  );
  db.prepare('UPDATE karty_produktow SET informacja_bezpieczenstwa = ? WHERE id = ?').run(
    JSON.stringify({ typ: 'TEXT', tekst: 'Nie zostawiaj włączonej lampy bez nadzoru.' }),
    id,
  );
  const zdj = db.prepare(`INSERT INTO zdjecia_kart (karta_id, kolejnosc, zrodlo, adres_zrodlowy, plik, sha256, typ,
    rozmiar, ai, ai_reczne, utworzono_at) VALUES (?, ?, 'reczne', ?, ?, ?, 'image/jpeg', 100, 0, 1, ?)`);
  for (let i = 0; i < 3; i++)
    zdj.run(id, i, `https://polcien.example.invalid/gliwka-${id}-${i + 1}.jpg`, `${SHA[i]}.jpg`, SHA[i], T0);
  db.prepare('UPDATE karty_produktow SET opis_sekcje_json = ? WHERE id = ?').run(
    JSON.stringify({
      sekcje: [
        {
          elementy: [
            { typ: 'tekst', html: '<h2>Klosz z mlecznego szkła</h2><p>Rozprasza światło.</p>' },
            { typ: 'zdjecie', adres: `https://polcien.example.invalid/gliwka-${id}-2.jpg` },
          ],
        },
        { elementy: [{ typ: 'tekst', html: '<ul><li>Mosiężna podstawa</li></ul>' }] },
      ],
    }),
    id,
  );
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
        listaTypu: (typ) => (typ === 'allegro' ? KONTA : []),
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

/** Ekran wystawiania → okno i przycisk karty → zapytanie, jakie wyśle skrypt okna. */
async function zEkranu(html, kartaId) {
  const okna = znaczniki(html, 'data-opa-okno');
  expect(okna).toHaveLength(1);
  const okno = okna[0];
  expect(okno.startsWith('<dialog')).toBe(true);
  expect(wartosc(okno, 'data-opa-rodzaj')).toBe('oferta');
  const przycisk = znaczniki(html, 'data-opa-otworz').find((z) => wartosc(z, 'data-opa-karta') === String(kartaId));
  expect(przycisk, `przycisk karty ${kartaId}`).toBeTruthy();
  return zapytaj(odEncji(wartosc(okno, 'data-opa-adres') ?? ''), {
    rodzaj: 'oferta',
    kartaId: Number(wartosc(przycisk, 'data-opa-karta')),
    konto: odEncji(wartosc(okno, 'data-opa-konto-oferty') ?? ''),
  });
}

beforeEach(async () => {
  db = openOmsDb(':memory:');
  klienci = { [KONTO]: atrapa(), [KONTO_DRUGIE]: atrapa() };
  app = serwer();
  await app.ready();
  for (const konto of [KONTO, KONTO_DRUGIE])
    db.prepare(
      `INSERT OR REPLACE INTO tokeny_kanalu (kanal, access_token, refresh_token, wygasa_at, refresh_wygasa_at, zaktualizowane_at)
      VALUES (?, ?, ?, '2026-11-14T11:00:00Z', '2027-01-01T00:00:00Z', '2026-11-14T10:00:00Z')`,
    ).run(
      konto,
      szyfrTestowy(db, 'tokeny_kanalu', 'access_token', konto, jwt(['allegro:api:orders:read', ...OFERTY])),
      szyfrTestowy(db, 'tokeny_kanalu', 'refresh_token', konto, 'REFRESH-ATRAPA'),
    );
  db.prepare(
    `INSERT INTO allegro_mapa_kategorii (kategoria_karty, srodowisko, kategoria_allegro_id) VALUES (?, 'produkcja', ?)`,
  ).run('Lampy stołowe', '257');
  const regula =
    db.prepare(`INSERT INTO allegro_reguly_parametrow (srodowisko, kategoria_allegro_id, parametr_id, rodzaj,
    wartosc_json, pole, zmieniono_at) VALUES ('produkcja', '257', ?, ?, ?, ?, ?)`);
  regula.run('11323', 'stala', JSON.stringify({ valuesIds: ['11323_1'] }), null, T0);
  regula.run('248811', 'pole', null, 'marka', T0);
  db.prepare(
    `INSERT INTO allegro_marki (marka, srodowisko, parametr_id, wartosc_id, kategorie_sprawdzone_json, zmieniono_at)
    VALUES ('Pracownia Półcień', 'produkcja', '248811', '248811_9001', '["257"]', ?)`,
  ).run(T0);
  const opis = opisKategorii(['5', '256', '257'].map(kategoriaAllegroDemo), parametryKategoriiAllegroDemo('257'));
  for (const konto of [KONTO, KONTO_DRUGIE]) {
    db.prepare(
      `INSERT INTO allegro_marki_gpsr (marka, konto, zrodlo, zmieniono_at) VALUES ('Pracownia Półcień', ?, 'konto', ?)`,
    ).run(konto, T0);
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
      new Date().toISOString(),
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
});
afterEach(async () => {
  await app.close();
  db.close();
});

describe('ekran wystawiania Allegro: przycisk „Podgląd na Allegro” przy karcie bez odmów', () => {
  it('karta gotowa ma przycisk, karta z odmową nie; jedno okno z adresem trasy i kontem wystawiania', async () => {
    const gotowa = karta(1);
    const zOdmowa = karta(2, { kategoria_glowna: 'Kategoria bez mapy' });
    const r = await podglad([gotowa, zOdmowa]);
    expect(r.statusCode).toBe(200);
    expect(wystaw(r.body)).toBe(1);

    const przyciski = znaczniki(r.body, 'data-opa-otworz');
    expect(przyciski).toHaveLength(1);
    expect(przyciski[0]).toMatch(/^<button type="button"/);
    expect(wartosc(przyciski[0], 'data-opa-karta')).toBe(String(gotowa));
    expect(sekcjaKarty(r.body, gotowa)).toMatch(/data-opa-otworz[^>]*>Podgląd na Allegro<\/button>/);
    expect(sekcjaKarty(r.body, zOdmowa)).not.toContain('data-opa-otworz');

    const [okno] = znaczniki(r.body, 'data-opa-okno');
    expect(wartosc(okno, 'data-opa-adres')).toBe('/magazyn/oferty/podglad-opisu');
    expect(wartosc(okno, 'data-opa-konto-oferty')).toBe(KONTO);
    // Okno stoi poza formularzem zatwierdzenia: nic z niego nie trafia do „Wystaw oferty”.
    const form = /<form method="post" action="\/magazyn\/oferty\/zatwierdz"[\s\S]*?<\/form>/.exec(r.body)[0];
    expect(form).not.toContain('data-opa-okno');
    expect(znaczniki(r.body, 'data-opa-przelacz').map((z) => wartosc(z, 'data-opa-przelacz'))).toEqual([
      'komputer',
      'telefon',
    ]);
    expect(znaczniki(r.body, 'data-opa-ramka')).toHaveLength(1);
    expect(znaczniki(r.body, 'data-opa-zamknij')).toHaveLength(1);
    expect(r.body).toContain('opis-podglad.js');
    expect(r.body).toContain('opis-podglad.css');
  });

  it('karta z odmową ekranu (oferta w lustrze konta) nie ma przycisku, choć domena złożyła treść', async () => {
    const gotowa = karta(1);
    const zOferta = karta(2);
    // Oferta tylko w lustrze kanału (bez wpisu w rejestrze ofert): domena składa zadanie, odmawia dopiero ekran.
    db.prepare(
      `INSERT INTO produkty_sklepowe (kanal, produkt_id, nazwa, odczytane_at, karta_id) VALUES (?, '7700000002', ?, ?, ?)`,
    ).run(KONTO, 'Lampa stołowa Gliwka 2', T0, zOferta);
    const r = await podglad([gotowa, zOferta]);
    expect(r.statusCode).toBe(200);
    expect(sekcjaKarty(r.body, zOferta)).toContain('Karta ma już ofertę na tym koncie.');
    expect(sekcjaKarty(r.body, zOferta)).not.toContain('data-opa-otworz');
    expect(znaczniki(r.body, 'data-opa-otworz').map((z) => wartosc(z, 'data-opa-karta'))).toEqual([String(gotowa)]);
  });

  it('bez żadnej gotowej karty nie ma przycisku ani okna', async () => {
    const r = await podglad([karta(1, { kategoria_glowna: 'Kategoria bez mapy' })]);
    expect(r.statusCode).toBe(200);
    expect(wystaw(r.body)).toBe(0);
    expect(r.body).not.toContain('data-opa-otworz');
    expect(r.body).not.toContain('data-opa-okno');
    expect(r.body).not.toContain('opis-podglad.js');
  });
});

describe('trasa podglądu, rodzaj „oferta”: treść z domeny wystawienia', () => {
  it('ekran → okno: nazwa, cena, zdjęcia z magazynu OMS, parametry i opis w sekcjach Allegro, konto przypięte', async () => {
    const id = karta(1);
    const r = await zEkranu((await podglad([id])).body, id);
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const html = r.body;
    expect(html).toContain('data-podglad-opisu');
    expect(html).toContain('<h2 class="opa-nazwa">Lampa stołowa Gliwka 1</h2>');
    expect(html).toContain('59,00 zł');
    // Galeria: trzy zdjęcia karty w kolejności, z plików magazynu OMS — nic z Allegro ani znaczników wgrania.
    expect(html).toContain(`class="opa-galeria-duze" src="/magazyn/zdjecia/${SHA[0]}.jpg"`);
    expect([...html.matchAll(/class="opa-miniatura" src="([^"]+)"/g)].map((m) => m[1])).toEqual(
      SHA.map((s) => `/magazyn/zdjecia/${s}.jpg`),
    );
    expect(html).not.toContain('oms-zdjecie:');
    // Parametry wyliczone dla oferty (marka z karty).
    expect(html).toMatch(/<table class="opa-parametry">[\s\S]*<td>Pracownia Półcień<\/td>/);
    // Opis z karty w sekcjach Allegro: tekst + zdjęcie obok siebie, potem sam tekst.
    expect(html).toMatch(
      /<div class="opa-sekcja opa-sekcja--2">\s*<div class="opa-element opa-tekst"><h2>Klosz z mlecznego szkła<\/h2><p>Rozprasza światło.<\/p><\/div>\s*<div class="opa-element"><img src="\/magazyn\/zdjecia\/b{64}\.jpg"/,
    );
    expect(html).toMatch(
      /<div class="opa-sekcja opa-sekcja--1">\s*<div class="opa-element opa-tekst"><ul><li>Mosiężna podstawa<\/li><\/ul><\/div>/,
    );
    // Konto jest to, na które się wystawia — bez wyboru konta w oknie.
    expect(html).not.toContain('data-opa-konto');
    expect(html).toContain('Konto Allegro: Półcień');
    expect(html).not.toContain('opa-blokady');
  });

  it('opis w podglądzie to dokładnie `description` zadania wystawienia (teksty i kolejność sekcji)', async () => {
    const id = karta(1);
    const r = await zapytaj('/magazyn/oferty/podglad-opisu', { rodzaj: 'oferta', kartaId: id, konto: KONTO });
    const { zadanie } = ofertaAllegroKarty(
      db,
      id,
      { klucz: KONTO, nazwa: 'Półcień', srodowisko: 'produkcja' },
      { kontaSrodowiska: [KONTO, KONTO_DRUGIE], migawka: migawkaStanow(db), tworzenie: true },
    );
    expect(zadanie, 'karta wystawialna').toBeTruthy();
    const sekcje = zadanie.description.sections.map((s) => s.items.map((i) => i.type));
    expect(sekcje).toEqual([['TEXT', 'IMAGE'], ['TEXT']]);
    const tekstyZadania = zadanie.description.sections.flatMap((s) =>
      s.items.filter((i) => i.type === 'TEXT').map((i) => i.content),
    );
    const tekstyPodgladu = [...r.body.matchAll(/<div class="opa-element opa-tekst">([\s\S]*?)<\/div>/g)].map(
      (m) => m[1],
    );
    expect(tekstyPodgladu).toEqual(tekstyZadania);
    expect(r.body).toContain(`<h2 class="opa-nazwa">${zadanie.name}</h2>`);
  });

  it('drugie konto: nazwa konta z okna, a nie pierwsze z listy', async () => {
    const id = karta(1);
    const r = await zapytaj('/magazyn/oferty/podglad-opisu', {
      rodzaj: 'oferta',
      kartaId: id,
      konto: KONTO_DRUGIE,
    });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('Konto Allegro: Półcień Outlet');
  });

  it('karta z odmową: lista blokad z domeny (ta sama co na ekranie wystawiania)', async () => {
    const id = karta(1, { kategoria_glowna: 'Kategoria bez mapy' });
    const r = await zapytaj('/magazyn/oferty/podglad-opisu', { rodzaj: 'oferta', kartaId: id, konto: KONTO });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('opa-blokady');
  });

  it('karta bez opisu: ostrzeżenie domeny i „Opis jest pusty.”', async () => {
    const id = karta(1);
    db.prepare('UPDATE karty_produktow SET opis_sekcje_json = NULL WHERE id = ?').run(id);
    const r = await zapytaj('/magazyn/oferty/podglad-opisu', { rodzaj: 'oferta', kartaId: id, konto: KONTO });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('Opis jest pusty.');
  });

  it('złe konto → 400, brak karty → 404, złe id → 400', async () => {
    const id = karta(1);
    const zle = await zapytaj('/magazyn/oferty/podglad-opisu', { rodzaj: 'oferta', kartaId: id, konto: 'nieznane' });
    expect(zle.statusCode).toBe(400);
    expect(zle.body).toContain('Nie ma takiego konta Allegro.');
    const bezKonta = await zapytaj('/magazyn/oferty/podglad-opisu', { rodzaj: 'oferta', kartaId: id });
    expect(bezKonta.statusCode).toBe(400);
    const brak = await zapytaj('/magazyn/oferty/podglad-opisu', { rodzaj: 'oferta', kartaId: id + 100, konto: KONTO });
    expect(brak.statusCode).toBe(404);
    const zleId = await zapytaj('/magazyn/oferty/podglad-opisu', { rodzaj: 'oferta', kartaId: 'x', konto: KONTO });
    expect(zleId.statusCode).toBe(400);
  });

  it('dostęp jak odczyt karty: z Magazynem 200, bez Magazynu 403', async () => {
    const id = karta(1);
    const zMagazynem = await zalogowany('jan', ['magazyn']);
    const bez = await zalogowany('ola', ['zamowienia']);
    const cialo = { rodzaj: 'oferta', kartaId: id, konto: KONTO };
    expect((await zapytaj('/magazyn/oferty/podglad-opisu', cialo, zMagazynem)).statusCode).toBe(200);
    const odmowa = await zapytaj('/magazyn/oferty/podglad-opisu', cialo, bez);
    expect(odmowa.statusCode).toBe(403);
    expect(odmowa.body).not.toContain('Lampa stołowa Gliwka');
  });

  it('niczego nie zapisuje i nie woła Allegro', async () => {
    const id = karta(1);
    // Znak instalacji powstaje raz na instalację przy pierwszym liczeniu jakiejkolwiek oferty — to nie zapis podglądu.
    znakInstalacji(db);
    const przed = stanBazy();
    const r = await zapytaj('/magazyn/oferty/podglad-opisu', { rodzaj: 'oferta', kartaId: id, konto: KONTO });
    expect(r.statusCode).toBe(200);
    expect(stanBazy()).toBe(przed);
    for (const k of Object.values(klienci)) for (const f of Object.values(k)) expect(f).not.toHaveBeenCalled();
  });
});
