// Karta w kategorii bez tworzenia produktów i z wymaganym „EAN (GTIN)” dostaje dwie odmowy (`gtin`
// i `kategoria-bez-produktow`) z tym samym polem EAN. Wiersz rysuje jedno pole EAN, a wpisany EAN trafia do bazy.
// Klient Allegro to atrapa; dane zmyślone („Pracownia Półcień”, lampy, szablony).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { definicjeKanalowHistoryczne } from '../../pomoc/przykladowe-definicje-kanalow.js';
import { szyfrTestowy } from '../../pomoc/sejf-testowy.ts';
import { utworzKarte } from '../../../src/oms/db/magazyn.js';
import { zapiszUstawieniaOfertKonta } from '../../../src/oms/db/oferty-kanalow.ts';
import { opisKategorii } from '../../../src/domena/tresc-oferty-allegro.js';
import { kategoriaAllegroDemo, parametryKategoriiAllegroDemo } from '../../../scripts/demo-dane-katalog.mjs';
import slowniki from '../../fixtures/allegro/e3-dok-slowniki.json' with { type: 'json' };

const KONTO = 'allegro_polcien';
const T0 = '2026-11-14T08:00:00.000Z';
const OFERTY = ['allegro:api:sale:offers:write', 'allegro:api:sale:settings:read'];
const KOMUNIKAT = 'Zapisano poprawki.';
const EAN = '5901234123457';
const MOC = {
  id: '202',
  name: 'Moc żarówki',
  type: 'float',
  required: true,
  unit: 'W',
  requiredForProduct: false,
  options: { describesProduct: false, variantsAllowed: false, customValuesEnabled: false },
  restrictions: { min: 0, max: 200, precision: 1 },
};
// Wymagany parametr produktu „EAN (GTIN)” — bez EAN na karcie domena daje odmowę `gtin`.
const GTIN = {
  id: '225693',
  name: 'EAN (GTIN)',
  type: 'string',
  required: true,
  unit: null,
  requiredForProduct: true,
  options: { describesProduct: true, variantsAllowed: false, customValuesEnabled: false },
  restrictions: { minLength: 8, maxLength: 14 },
};
// Kategoria liść bez tworzenia produktów — karta bez EAN dostaje odmowy `gtin` i `kategoria-bez-produktow`.
const SZABLONY = { id: '259', name: 'Szablony', parent: { id: '5' }, leaf: true, options: {} };
const jwt = (scope) => ['e30', Buffer.from(JSON.stringify({ scope })).toString('base64url'), 'podpis'].join('.');
const auth = {
  authorization: `Basic ${Buffer.from('operator:atrapa').toString('base64')}`,
  origin: 'http://localhost',
};

let db, app;

const wyslij = (url, pary) =>
  app.inject({
    method: 'POST',
    url,
    payload: new URLSearchParams(pary).toString(),
    headers: { ...auth, 'content-type': 'application/x-www-form-urlencoded' },
  });
const podglad = (ids) =>
  wyslij('/magazyn/oferty/podglad', [['konto', KONTO], ...ids.map((id) => ['zaznaczone', String(id)])]);

const atrybut = (znacznik, nazwa) => new RegExp(`\\s${nazwa}="([^"]*)"`).exec(znacznik)?.[1];
const odEncji = (s) =>
  s
    .replaceAll('&#34;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');

/** Formularz zatwierdzenia z HTML: pary (nazwa, wartość) tak, jak wysłałaby je przeglądarka. */
function formularz(html) {
  const form = /<form method="post" action="\/magazyn\/oferty\/zatwierdz"[\s\S]*?<\/form>/.exec(html)?.[0];
  expect(form, 'formularz zatwierdzenia').toBeTruthy();
  const pary = [];
  for (const m of form.matchAll(/<input\b[^>]*>|<select\b[^>]*>[\s\S]*?<\/select>/g)) {
    const znacznik = m[0];
    const nazwa = atrybut(znacznik.split('>')[0] + '>', 'name');
    if (!nazwa) continue;
    if (znacznik.startsWith('<select')) {
      const wybrana = /<option value="([^"]*)" selected>/.exec(znacznik) ?? /<option value="([^"]*)"/.exec(znacznik);
      pary.push([odEncji(nazwa), odEncji(wybrana?.[1] ?? '')]);
    } else pary.push([odEncji(nazwa), odEncji(atrybut(znacznik, 'value') ?? '')]);
  }
  return pary;
}
/** Formularz z HTML z podmienionymi wartościami pól (każde wystąpienie nazwy dostaje tę samą wartość). */
const zPolami = (html, wartosci) => formularz(html).map(([n, v]) => [n, Object.hasOwn(wartosci, n) ? wartosci[n] : v]);
/** Jak przeglądarka po wpisaniu w OSTATNIE pole o danej nazwie: wcześniejsze pola o tej nazwie zostają puste. */
const zOstatnimPolem = (html, nazwa, wartosc) => {
  const pary = formularz(html);
  const i = pary.findLastIndex(([n]) => n === nazwa);
  expect(i, `pole ${nazwa}`).toBeGreaterThanOrEqual(0);
  return pary.map(([n, v], j) => [n, j === i ? wartosc : v]);
};
const ids = (html) => [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
const poleEan = (id) => `poprawka_${id}__ean`;
const ileKontrolek = (html, nazwa) =>
  [...html.matchAll(/<(?:input|select)\b[^>]*>/g)].filter((m) => atrybut(m[0], 'name') === nazwa).length;
const eanKarty = (id) => db.prepare('SELECT ean FROM karty_produktow WHERE id = ?').get(id)?.ean ?? null;
const ileOfert = () => db.prepare('SELECT COUNT(*) AS n FROM oferty_kanalow').get().n;
/** Linie „Prowizja: …” w wierszach podglądu (nie objaśnienie nad listą). */
const prowizje = (html) => [...html.matchAll(/<p>Prowizja: ([^<]+)<\/p>/g)].map((m) => m[1]);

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

/** Karta gotowa do wystawienia poza tym, co dokłada test (marka, GPSR konta, zdjęcia, wymiary, waga). */
function karta(n, dodatki = {}) {
  const id = utworzKarte(
    db,
    {
      nazwa: `Szablon ścienny Gliwka ${n}`,
      sku: `SZB-${n}`,
      cena_gr: 5900,
      stawka_vat: '23',
      marka: 'Pracownia Półcień',
      kategoria_glowna: 'Szablony',
      szerokosc_mm: 255,
      wysokosc_mm: 300,
      glebokosc_mm: 255,
      waga_g: 1200,
      opis_sekcje_json: JSON.stringify({
        sekcje: [{ elementy: [{ typ: 'tekst', html: '<p>Szablon do malowania ścian.</p>' }] }],
      }),
      ...dodatki,
    },
    { at: T0 },
  );
  db.prepare('UPDATE karty_produktow SET informacja_bezpieczenstwa = ? WHERE id = ?').run(
    JSON.stringify({ typ: 'TEXT', tekst: 'Chronić przed dziećmi.' }),
    id,
  );
  const zdj =
    db.prepare(`INSERT INTO zdjecia_kart (karta_id, kolejnosc, zrodlo, adres_zrodlowy, sha256, typ, ai, ai_reczne, utworzono_at)
    VALUES (?, ?, 'reczne', ?, NULL, 'image/jpeg', 0, 1, ?)`);
  for (let i = 0; i < 3; i++) zdj.run(id, i, `https://polcien.example.invalid/szablon-${id}-${i + 1}.jpg`, T0);
  return id;
}

function zapamietajOpis(kategoriaId, sciezka, parametry) {
  const opis = opisKategorii(sciezka, { parameters: parametry });
  db.prepare(
    `INSERT INTO kanaly_kategorie (polaczenie, kategoria_id, sciezka_json, parametry_json, pobrano_at) VALUES (?, ?, ?, ?, ?)`,
  ).run(
    KONTO,
    kategoriaId,
    JSON.stringify(opis.sciezka),
    JSON.stringify({
      wersja: opis.wersja,
      lisc: opis.lisc,
      tworzenieProduktu: opis.tworzenieProduktu,
      parametry: opis.parametry,
    }),
    new Date().toISOString(),
  );
}

beforeEach(async () => {
  db = openOmsDb(':memory:');
  const klienci = { [KONTO]: atrapa() };
  app = buildOmsServer({
    db,
    config: { auth: { user: 'operator', pass: 'atrapa' }, definicje: definicjeKanalowHistoryczne },
    magazyn: { stan: () => ({ trwa: false, kanaly: [] }) },
    nadpisania: {
      'kanaly.klienciKanalow': klienci,
      'kanaly.repozytoriumKanalow': {
        listaTypu: (typ) =>
          typ === 'allegro'
            ? [{ klucz: KONTO, nazwa: 'Półcień', autoryzacja: 'polaczone', srodowisko: 'produkcja' }]
            : [],
        zapisyZablokowane: () => false,
        konfliktKlucza: () => false,
      },
    },
  });
  await app.ready();
  db.prepare(
    `INSERT OR REPLACE INTO tokeny_kanalu (kanal, access_token, refresh_token, wygasa_at, refresh_wygasa_at, zaktualizowane_at)
    VALUES (?, ?, ?, '2026-11-14T11:00:00Z', '2027-01-01T00:00:00Z', '2026-11-14T10:00:00Z')`,
  ).run(
    KONTO,
    szyfrTestowy(db, 'tokeny_kanalu', 'access_token', KONTO, jwt(['allegro:api:orders:read', ...OFERTY])),
    szyfrTestowy(db, 'tokeny_kanalu', 'refresh_token', KONTO, 'REFRESH-ATRAPA'),
  );
  const mapa = db.prepare(
    `INSERT INTO allegro_mapa_kategorii (kategoria_karty, srodowisko, kategoria_allegro_id) VALUES (?, 'produkcja', ?)`,
  );
  mapa.run('Szablony', '259');
  mapa.run('Lampy stołowe', '257');
  const regula =
    db.prepare(`INSERT INTO allegro_reguly_parametrow (srodowisko, kategoria_allegro_id, parametr_id, rodzaj,
    wartosc_json, pole, zmieniono_at) VALUES ('produkcja', ?, ?, ?, ?, ?, ?)`);
  for (const kat of ['257', '259']) {
    regula.run(kat, '11323', 'stala', JSON.stringify({ valuesIds: ['11323_1'] }), null, T0);
    regula.run(kat, '248811', 'pole', null, 'marka', T0);
  }
  db.prepare(
    `INSERT INTO allegro_marki (marka, srodowisko, parametr_id, wartosc_id, kategorie_sprawdzone_json, zmieniono_at)
    VALUES ('Pracownia Półcień', 'produkcja', '248811', '248811_9001', '["257","259"]', ?)`,
  ).run(T0);
  db.prepare(
    `INSERT INTO allegro_marki_gpsr (marka, konto, zrodlo, zmieniono_at) VALUES ('Pracownia Półcień', ?, 'konto', ?)`,
  ).run(KONTO, T0);
  const lampy = parametryKategoriiAllegroDemo('257').parameters;
  zapamietajOpis('259', [kategoriaAllegroDemo('5'), SZABLONY], [...lampy.filter((p) => p.id !== GTIN.id), GTIN]);
  zapamietajOpis('257', ['5', '256', '257'].map(kategoriaAllegroDemo), [...lampy, MOC]);
  zapiszUstawieniaOfertKonta(
    db,
    KONTO,
    {
      narzutProcent: 0,
      stalaIlosc: 5,
      czasWysylkiDni: 2,
      cenniki: [{ cennik: 'cennik-1' }],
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
});
afterEach(async () => {
  await app.close();
  db.close();
});

describe('dwie odmowy z polem EAN w jednym wierszu', () => {
  it('wiersz ma obie odmowy, ale jedno pole EAN i unikalne id na stronie', async () => {
    const a = karta(1, { ean: '' });
    const r = await podglad([a]);
    expect(r.statusCode).toBe(200);
    // Pierwsza odmowa ma pole EAN, więc sam powód; druga (bez pola) zostaje z tekstem domeny.
    expect(r.body).toContain('Odmowa: brak EAN.');
    expect(r.body).not.toContain('nie pozwala tworzyć produktów');
    expect(r.body).toContain('wymaga parametru „EAN (GTIN)”');
    expect(ileKontrolek(r.body, poleEan(a))).toBe(1);
    const wszystkie = ids(r.body);
    expect(wszystkie.filter((id, i) => wszystkie.indexOf(id) !== i)).toEqual([]);
  });

  it('„Zapisz poprawki” z EAN wpisanym w pole wiersza zapisuje EAN na karcie', async () => {
    const a = karta(1, { ean: '' });
    const r = await podglad([a]);
    const z = await wyslij('/magazyn/oferty/podglad', zOstatnimPolem(r.body, poleEan(a), EAN));
    expect(z.statusCode).toBe(200);
    expect(z.body).toContain(KOMUNIKAT);
    expect(eanKarty(a)).toBe(EAN);
  });

  it('„Wystaw oferty” z wpisanym EAN nie wystawia: zapis i podgląd z komunikatem', async () => {
    const a = karta(1, { ean: '' });
    const r = await podglad([a]);
    const z = await wyslij('/magazyn/oferty/zatwierdz', zOstatnimPolem(r.body, poleEan(a), EAN));
    expect(z.statusCode).toBe(200);
    expect(z.body).toContain(KOMUNIKAT);
    expect(ileOfert()).toBe(0);
    expect(eanKarty(a)).toBe(EAN);
  });
});

describe('pole przysłane kilka razy', () => {
  it('zapis bierze ostatnią niepustą wartość, a nie pierwszą', async () => {
    const a = karta(1, { ean: '' });
    const r = await podglad([a]);
    const pary = formularz(r.body).filter(([n]) => n !== poleEan(a));
    const z = await wyslij('/magazyn/oferty/podglad', [
      ...pary,
      [poleEan(a), ''],
      [poleEan(a), EAN],
      [poleEan(a), ' '],
    ]);
    expect(z.statusCode).toBe(200);
    expect(z.body).toContain(KOMUNIKAT);
    expect(eanKarty(a)).toBe(EAN);
  });
});

describe('odrzucony zapis poprawek', () => {
  it('400 przez złe inne pole: wiersze gotowe mają „Prowizja” jak w zwykłym podglądzie', async () => {
    const gotowa = karta(1, { ean: EAN });
    const lampa = karta(2, { kategoria_glowna: 'Lampy stołowe', ean: EAN });
    const r = await podglad([gotowa, lampa]);
    expect(r.statusCode).toBe(200);
    const wzor = prowizje(r.body);
    expect(wzor).toEqual(['19,00 zł']);
    const z = await wyslij(
      '/magazyn/oferty/podglad',
      zPolami(r.body, { [`poprawka_${lampa}__parametr:202`]: 'jasna' }),
    );
    expect(z.statusCode).toBe(400);
    expect(prowizje(z.body)).toEqual(wzor);
  });
});
