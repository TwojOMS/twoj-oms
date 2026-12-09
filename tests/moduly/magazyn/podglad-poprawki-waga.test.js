// Odmowa „Brak wymiarów/wagi” (cennik rozmiaru) zależy od wymiarów i od wagi karty, więc pole poprawki ma oba:
// trzy wymiary w cm i wagę w kg. Bez pola wagi blokady nie dałoby się zdjąć na podglądzie.
// Klient Allegro to atrapa; dane zmyślone („Pracownia Półcień”, lampy).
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
// Odmowa z polem poprawki: sam powód z pól odmowy, bez tekstu domeny i jego instrukcji.
const ODMOWA = 'Odmowa: brak wymiarów i wagi.';
const TEKST_DOMENY = 'Brak wymiarów/wagi';
const EAN = '5901234123457';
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
/** Formularz z HTML z podmienionymi wartościami pól; pole, którego nie ma w formularzu, test oblewa. */
const zPolami = (html, wartosci) => {
  const pary = formularz(html);
  for (const n of Object.keys(wartosci))
    expect(
      pary.some(([x]) => x === n),
      `pole ${n}`,
    ).toBe(true);
  return pary.map(([n, v]) => [n, Object.hasOwn(wartosci, n) ? wartosci[n] : v]);
};
const pole = (id, klucz) => `poprawka_${id}__${klucz}`;
/** Znacznik kontrolki o danej nazwie (pierwszy) albo `undefined`. */
const kontrolka = (html, nazwa) =>
  [...html.matchAll(/<(?:input|select)\b[^>]*>/g)].map((m) => m[0]).find((z) => atrybut(z, 'name') === nazwa);
/** Tekst etykiety kontrolki o danej nazwie. */
const etykieta = (html, nazwa) => {
  const id = atrybut(kontrolka(html, nazwa) ?? '', 'id');
  return id ? new RegExp(`<label for="${id}">([^<]*)</label>`).exec(html)?.[1] : undefined;
};
const kartaZBazy = (id) =>
  db.prepare('SELECT szerokosc_mm, wysokosc_mm, glebokosc_mm, waga_g FROM karty_produktow WHERE id = ?').get(id);
const wystaw = (html) => /Wystaw oferty \((\d+)\)/.exec(html)?.[1];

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

/** Lampa gotowa do wystawienia poza wymiarami i wagą (marka, GPSR konta, zdjęcia, EAN są). */
function lampaBezWymiarow(n, dodatki = {}) {
  const id = utworzKarte(
    db,
    {
      nazwa: `Lampa podłogowa Latarnik ${n}`,
      sku: `LMP-${n}`,
      ean: EAN,
      cena_gr: 25900,
      stawka_vat: '23',
      marka: 'Pracownia Półcień',
      kategoria_glowna: 'Szablony',
      szerokosc_mm: null,
      wysokosc_mm: null,
      glebokosc_mm: null,
      waga_g: null,
      opis_sekcje_json: JSON.stringify({
        sekcje: [{ elementy: [{ typ: 'tekst', html: '<p>Lampa z abażurem z lnu.</p>' }] }],
      }),
      ...dodatki,
    },
    { at: T0 },
  );
  db.prepare('UPDATE karty_produktow SET informacja_bezpieczenstwa = ? WHERE id = ?').run(
    JSON.stringify({ typ: 'TEXT', tekst: 'Nie dotykać nagrzanej żarówki.' }),
    id,
  );
  const zdj =
    db.prepare(`INSERT INTO zdjecia_kart (karta_id, kolejnosc, zrodlo, adres_zrodlowy, sha256, typ, ai, ai_reczne, utworzono_at)
    VALUES (?, ?, 'reczne', ?, NULL, 'image/jpeg', 0, 1, ?)`);
  for (let i = 0; i < 3; i++) zdj.run(id, i, `https://polcien.example.invalid/lampa-${id}-${i + 1}.jpg`, T0);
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
  db.prepare(
    `INSERT INTO allegro_mapa_kategorii (kategoria_karty, srodowisko, kategoria_allegro_id) VALUES (?, 'produkcja', ?)`,
  ).run('Szablony', '259');
  const regula =
    db.prepare(`INSERT INTO allegro_reguly_parametrow (srodowisko, kategoria_allegro_id, parametr_id, rodzaj,
    wartosc_json, pole, zmieniono_at) VALUES ('produkcja', ?, ?, ?, ?, ?, ?)`);
  regula.run('259', '11323', 'stala', JSON.stringify({ valuesIds: ['11323_1'] }), null, T0);
  regula.run('259', '248811', 'pole', null, 'marka', T0);
  db.prepare(
    `INSERT INTO allegro_marki (marka, srodowisko, parametr_id, wartosc_id, kategorie_sprawdzone_json, zmieniono_at)
    VALUES ('Pracownia Półcień', 'produkcja', '248811', '248811_9001', '["259"]', ?)`,
  ).run(T0);
  db.prepare(
    `INSERT INTO allegro_marki_gpsr (marka, konto, zrodlo, zmieniono_at) VALUES ('Pracownia Półcień', ?, 'konto', ?)`,
  ).run(KONTO, T0);
  zapamietajOpis('259', [kategoriaAllegroDemo('5'), SZABLONY], parametryKategoriiAllegroDemo('257').parameters);
  zapiszUstawieniaOfertKonta(
    db,
    KONTO,
    {
      narzutProcent: 0,
      stalaIlosc: 5,
      czasWysylkiDni: 2,
      // Cennik rozmiaru i domyślny — karta bez wymiarów albo bez wagi dostaje odmowę „Brak wymiarów/wagi”.
      cenniki: [{ doMm: [2000, 2000, 2000], doG: 25000, cennik: 'cennik-1' }, { cennik: 'cen-gabaryt' }],
      stawkaVat: '23',
      zwrotyId: 'zwrot-1',
      reklamacjeId: 'rekl-1',
      producentId: 'prod-konta',
      slowniki: {
        pobranoAt: T0,
        cenniki: [
          { id: 'cennik-1', nazwa: 'Pracownia Półcień — standard' },
          { id: 'cen-gabaryt', nazwa: 'Pracownia Półcień — gabaryt' },
        ],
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

describe('odmowa „Brak wymiarów/wagi” na podglądzie Allegro', () => {
  it('karta bez wymiarów i wagi: pola trzech wymiarów i wagi, jedna jednostka przy każdym polu', async () => {
    const a = lampaBezWymiarow(1);
    const r = await podglad([a]);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain(ODMOWA);
    expect(wystaw(r.body)).toBe('0');
    expect(kontrolka(r.body, pole(a, 'waga_kg'))).toMatch(/inputmode="decimal"/);
    expect(etykieta(r.body, pole(a, 'waga_kg'))).toBe('Waga (kg)');
    expect(etykieta(r.body, pole(a, 'szerokosc_cm'))).toBe('Szerokość (cm)');
    expect(etykieta(r.body, pole(a, 'wysokosc_cm'))).toBe('Wysokość (cm)');
    expect(etykieta(r.body, pole(a, 'glebokosc_cm'))).toBe('Głębokość (cm)');
    expect(r.body).toContain('<legend>Wymiary i waga</legend>');
    expect(r.body).not.toContain('(cm) (cm)');
    expect(r.body).not.toMatch(/<legend>[^<]*\(cm\)/);
  });

  it('karta z wymiarami, bez wagi: odmowa ma też pole wagi', async () => {
    const a = lampaBezWymiarow(1, { szerokosc_mm: 300, wysokosc_mm: 1500, glebokosc_mm: 300 });
    const r = await podglad([a]);
    expect(r.body).toContain(ODMOWA);
    expect(kontrolka(r.body, pole(a, 'waga_kg'))).toBeTruthy();
  });

  it('trzy wymiary i waga: odmowa znika z wiersza, w bazie mm i gramy', async () => {
    const a = lampaBezWymiarow(1);
    const r = await podglad([a]);
    const z = await wyslij(
      '/magazyn/oferty/podglad',
      zPolami(r.body, {
        [pole(a, 'szerokosc_cm')]: '30',
        [pole(a, 'wysokosc_cm')]: '150',
        [pole(a, 'glebokosc_cm')]: '30',
        [pole(a, 'waga_kg')]: '4,25',
      }),
    );
    expect(z.statusCode).toBe(200);
    // Komunikat w istniejącym pasie potwierdzenia panelu.
    expect(z.body).toContain(`<p class="pas-potwierdzenie" role="status">${KOMUNIKAT}</p>`);
    expect(kartaZBazy(a)).toEqual({ szerokosc_mm: 300, wysokosc_mm: 1500, glebokosc_mm: 300, waga_g: 4250 });
    expect(z.body).not.toContain(ODMOWA);
    expect(kontrolka(z.body, pole(a, 'waga_kg'))).toBeUndefined();
    expect(wystaw(z.body)).toBe('1');
    // Zapis przez ten sam dziennik zmian co karta.
    const pola = db
      .prepare('SELECT pole FROM karty_zrodla_pol WHERE karta_id = ?')
      .all(a)
      .map((w) => w.pole);
    expect(pola).toEqual(expect.arrayContaining(['szerokosc_mm', 'waga_g']));
  });

  it('sama waga przy brakujących wymiarach: waga zapisana, odmowa zostaje', async () => {
    const a = lampaBezWymiarow(1);
    const r = await podglad([a]);
    const z = await wyslij('/magazyn/oferty/podglad', zPolami(r.body, { [pole(a, 'waga_kg')]: '2' }));
    expect(z.statusCode).toBe(200);
    expect(z.body).toContain(KOMUNIKAT);
    expect(kartaZBazy(a)).toEqual({ szerokosc_mm: null, wysokosc_mm: null, glebokosc_mm: null, waga_g: 2000 });
    expect(z.body).toContain(ODMOWA);
    expect(wystaw(z.body)).toBe('0');
  });

  it('zła waga („abc”) przy dobrych wymiarach: 400, nic nie zapisane, wpisane wartości zostają', async () => {
    const a = lampaBezWymiarow(1);
    const r = await podglad([a]);
    const z = await wyslij(
      '/magazyn/oferty/podglad',
      zPolami(r.body, {
        [pole(a, 'szerokosc_cm')]: '30',
        [pole(a, 'wysokosc_cm')]: '150',
        [pole(a, 'glebokosc_cm')]: '30',
        [pole(a, 'waga_kg')]: 'abc',
      }),
    );
    expect(z.statusCode).toBe(400);
    expect(z.body).not.toContain(KOMUNIKAT);
    expect(kartaZBazy(a)).toEqual({ szerokosc_mm: null, wysokosc_mm: null, glebokosc_mm: null, waga_g: null });
    const waga = kontrolka(z.body, pole(a, 'waga_kg'));
    expect(atrybut(waga, 'value')).toBe('abc');
    expect(waga).toMatch(/aria-invalid="true"/);
    expect(z.body).toContain('to nie jest waga w kilogramach');
    expect(atrybut(kontrolka(z.body, pole(a, 'wysokosc_cm')), 'value')).toBe('150');
  });

  it('zapis tej samej wagi, którą karta już ma: bez komunikatu, ekran jak po zwykłym wejściu', async () => {
    const a = lampaBezWymiarow(1, { waga_g: 2000 });
    const r = await podglad([a]);
    expect(r.body).toContain(ODMOWA);
    expect(r.body).not.toContain(TEKST_DOMENY);
    const z = await wyslij('/magazyn/oferty/podglad', zPolami(r.body, { [pole(a, 'waga_kg')]: '2' }));
    expect(z.statusCode).toBe(200);
    expect(z.body).not.toContain('Zapisano poprawki');
    expect(z.body).not.toContain('pas-potwierdzenie');
    expect(kartaZBazy(a).waga_g).toBe(2000);
  });

  it('formularz bez wpisów: bez komunikatu', async () => {
    const a = lampaBezWymiarow(1);
    const r = await podglad([a]);
    const z = await wyslij('/magazyn/oferty/podglad', formularz(r.body));
    expect(z.statusCode).toBe(200);
    expect(z.body).not.toContain('Zapisano poprawki');
  });

  it('błąd wagi i wymiaru na podglądzie bez dopisku o kasowaniu pustym polem', async () => {
    const a = lampaBezWymiarow(1);
    const r = await podglad([a]);
    const waga = await wyslij('/magazyn/oferty/podglad', zPolami(r.body, { [pole(a, 'waga_kg')]: 'abc' }));
    expect(waga.statusCode).toBe(400);
    expect(waga.body).toContain('to nie jest waga w kilogramach. Wpisz samą liczbę (np. 1,25).');
    const wymiar = await wyslij('/magazyn/oferty/podglad', zPolami(r.body, { [pole(a, 'glebokosc_cm')]: 'x' }));
    expect(wymiar.statusCode).toBe(400);
    expect(wymiar.body).toContain('to nie jest wymiar w centymetrach. Wpisz samą liczbę (np. 70 albo 10,5).');
    for (const html of [waga.body, wymiar.body]) {
      expect(html).not.toContain('zostaw pole puste');
      expect(html).not.toContain('żeby skasować');
    }
  });

  it('jedna liczba wymiaru na podglądzie: „Brakuje wysokości.” / „Brakuje szerokości.”', async () => {
    const a = lampaBezWymiarow(1);
    const r = await podglad([a]);
    const sama = (klucz) => wyslij('/magazyn/oferty/podglad', zPolami(r.body, { [pole(a, klucz)]: '30' }));
    const bezWysokosci = await sama('szerokosc_cm');
    expect(bezWysokosci.statusCode).toBe(400);
    expect(bezWysokosci.body).toMatch(/<p class="blad-pola[^"]*"[^>]*>Brakuje wysokości\.<\/p>/);
    const bezSzerokosci = await sama('wysokosc_cm');
    expect(bezSzerokosci.body).toMatch(/<p class="blad-pola[^"]*"[^>]*>Brakuje szerokości\.<\/p>/);
    for (const html of [bezWysokosci.body, bezSzerokosci.body]) {
      expect(html).not.toContain('Do paczki i do sklepu');
      expect(html).not.toContain('obie liczby');
    }
    expect(kartaZBazy(a).szerokosc_mm).toBeNull();
  });
});
