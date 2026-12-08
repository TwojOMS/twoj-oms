// Podgląd ofert Allegro przyjmuje poprawki blokad: zapis całościowy, wspólne braki, „Wystaw” z poprawką bez
// wystawiania, prawo tylko dla administratora, pobranie brakującego opisu kategorii i odnośniki odmów.
// Klienci Allegro to atrapy; dane zmyślone („Pracownia Półcień”, lampy, abażury).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { definicjeKanalowHistoryczne } from '../../pomoc/przykladowe-definicje-kanalow.js';
import { szyfrTestowy } from '../../pomoc/sejf-testowy.ts';
import { utworzKarte } from '../../../src/oms/db/magazyn.js';
import { ofertyKarty, zapiszUstawieniaOfertKonta } from '../../../src/oms/db/oferty-kanalow.ts';
import { wyjatekCennika } from '../../../src/oms/db/cenniki-kart.ts';
import { odnosnikiBledu } from '../../../src/moduly/magazyn/oferty.js';
import { opisKategorii } from '../../../src/domena/tresc-oferty-allegro.js';
import { kategoriaAllegroDemo, parametryKategoriiAllegroDemo } from '../../../scripts/demo-dane-katalog.mjs';
import { zalozKonto, ustawUprawnienia } from '../../../src/core/bezpieczenstwo/konta.js';
import { podpisz, NAZWA_CIASTECZKA_OMS } from '../../../src/core/bezpieczenstwo/sesja.js';
import { wczytajSekret } from '../../../src/core/bezpieczenstwo/sekret-sesji.js';
import slowniki from '../../fixtures/allegro/e3-dok-slowniki.json' with { type: 'json' };

const KONTO = 'allegro_polcien';
const T0 = '2026-11-14T08:00:00.000Z';
const OFERTY = ['allegro:api:sale:offers:write', 'allegro:api:sale:settings:read'];
const KOMUNIKAT = 'Zapisano poprawki — sprawdź podgląd i wystaw';
const CENNIKI_KONTA = [
  { id: 'cennik-1', nazwa: 'Pracownia Półcień — standard' },
  { id: 'cen-gabaryt', nazwa: 'Pracownia Półcień — kurier gabaryt' },
];
// Wymagany parametr oferty bez reguły kategorii — każda karta w kategorii 257 dostaje odmowę „parametr”.
const KOLOR = {
  id: '201',
  name: 'Kolor kloszu',
  type: 'dictionary',
  required: true,
  unit: null,
  requiredForProduct: false,
  options: { describesProduct: false, variantsAllowed: false, customValuesEnabled: false },
  restrictions: {},
  dictionary: [
    { id: '201_1', value: 'Biały', dependsOnValueIds: [] },
    { id: '201_2', value: 'Czarny', dependsOnValueIds: [] },
  ],
};
const jwt = (scope) => ['e30', Buffer.from(JSON.stringify({ scope })).toString('base64url'), 'podpis'].join('.');
const auth = {
  authorization: `Basic ${Buffer.from('operator:atrapa').toString('base64')}`,
  origin: 'http://localhost',
};

let db, app, klienci;
const post = (url, payload, headers = auth) => app.inject({ method: 'POST', url, payload, headers });
const podglad = (zaznaczone, dodatki = {}, headers = auth) =>
  post('/magazyn/oferty/podglad', { konto: KONTO, zaznaczone, ...dodatki }, headers);
const token = (r) => /name="podglad" value="([^"]+)"/.exec(r.body)?.[1];
const zatwierdz = (r, zaznaczone, dodatki = {}) =>
  post('/magazyn/oferty/zatwierdz', { konto: KONTO, zaznaczone, podglad: token(r), ...dodatki });
const pole = (id, nazwa) => `poprawka_${id}__${nazwa}`;
const parametryKarty = (id) =>
  JSON.parse(db.prepare('SELECT parametry_json FROM karty_allegro WHERE karta_id = ?').get(id)?.parametry_json ?? '[]');
const kolorKarty = (id) => parametryKarty(id).find((p) => String(p.id) === '201') ?? null;
/** Wszystko, co zapis poprawek może zmienić — do porównania „baza bez zmian”. */
const stanBazy = (ids) =>
  JSON.stringify([
    db.prepare('SELECT * FROM karty_produktow ORDER BY id').all(),
    db.prepare('SELECT * FROM karty_allegro ORDER BY karta_id').all(),
    ids.map((kartaId) => wyjatekCennika(db, { kartaId, konto: KONTO })),
  ]);
const wystaw = (body) => /Wystaw oferty \((\d+)\)/.exec(body)?.[1];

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

/** Karta gotowa do wystawienia poza brakującym „Kolorem kloszu” (kategoria z mapy, marka, GPSR konta, zdjęcia). */
function karta(n, kategoria = 'Lampy stołowe') {
  const id = utworzKarte(
    db,
    {
      nazwa: `Lampa stołowa Gliwka ${n}`,
      sku: `GLW-${n}`,
      cena_gr: 5900,
      stawka_vat: '23',
      marka: 'Pracownia Półcień',
      kategoria_glowna: kategoria,
      szerokosc_mm: 255,
      opis_sekcje_json: JSON.stringify({
        sekcje: [{ elementy: [{ typ: 'tekst', html: '<p>Lampa z mlecznym kloszem.</p>' }] }],
      }),
    },
    { at: T0 },
  );
  db.prepare('UPDATE karty_produktow SET informacja_bezpieczenstwa = ? WHERE id = ?').run(
    JSON.stringify({ typ: 'TEXT', tekst: 'Nie zostawiaj włączonej lampy bez nadzoru.' }),
    id,
  );
  const zdj =
    db.prepare(`INSERT INTO zdjecia_kart (karta_id, kolejnosc, zrodlo, adres_zrodlowy, sha256, typ, ai, ai_reczne, utworzono_at)
    VALUES (?, ?, 'reczne', ?, NULL, 'image/jpeg', 0, 1, ?)`);
  for (let i = 0; i < 3; i++) zdj.run(id, i, `https://polcien.example.invalid/gliwka-${id}-${i + 1}.jpg`, T0);
  return id;
}

const serwer = (dodatki = {}) =>
  buildOmsServer({
    db,
    config: { auth: { user: 'operator', pass: 'atrapa' }, ...dodatki, definicje: definicjeKanalowHistoryczne },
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

/** Gość demo (`podgladDemo`) — wystawia hurtem, ale nie jest administratorem. */
async function gosc() {
  await app.close();
  app = serwer({ demo: { login: 'gosc' } });
  await app.ready();
  const id = zalozKonto(db, { login: 'gosc', imie: 'Gość', haslo: 'test', rola: 'sprzedaz' });
  ustawUprawnienia(db, id, ['magazyn']);
  return {
    origin: 'http://localhost',
    cookie: `${NAZWA_CIASTECZKA_OMS}=${podpisz('gosc', wczytajSekret(db), Date.now(), 0)}`,
  };
}

beforeEach(async () => {
  db = openOmsDb(':memory:');
  klienci = { [KONTO]: atrapa() };
  app = serwer();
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
  mapa.run('Lampy stołowe', '257');
  mapa.run('Abażury', '258');
  const regula =
    db.prepare(`INSERT INTO allegro_reguly_parametrow (srodowisko, kategoria_allegro_id, parametr_id, rodzaj,
    wartosc_json, pole, zmieniono_at) VALUES ('produkcja', ?, ?, ?, ?, ?, ?)`);
  for (const kat of ['257', '258']) {
    regula.run(kat, '11323', 'stala', JSON.stringify({ valuesIds: ['11323_1'] }), null, T0);
    regula.run(kat, '248811', 'pole', null, 'marka', T0);
  }
  db.prepare(
    `INSERT INTO allegro_marki (marka, srodowisko, parametr_id, wartosc_id, kategorie_sprawdzone_json, zmieniono_at)
    VALUES ('Pracownia Półcień', 'produkcja', '248811', '248811_9001', '["257","258"]', ?)`,
  ).run(T0);
  db.prepare(
    `INSERT INTO allegro_marki_gpsr (marka, konto, zrodlo, zmieniono_at) VALUES ('Pracownia Półcień', ?, 'konto', ?)`,
  ).run(KONTO, T0);
  // Opis kategorii 257 w pamięci; 258 (abażury) celowo bez opisu — podgląd pobiera go z Allegro.
  const parametry = parametryKategoriiAllegroDemo('257');
  const opis = opisKategorii(['5', '256', '257'].map(kategoriaAllegroDemo), {
    parameters: [...parametry.parameters, KOLOR],
  });
  db.prepare(
    `INSERT INTO kanaly_kategorie (polaczenie, kategoria_id, sciezka_json, parametry_json, pobrano_at) VALUES (?, '257', ?, ?, ?)`,
  ).run(
    KONTO,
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
    KONTO,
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
        cenniki: CENNIKI_KONTA,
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

describe('administrator poprawia blokady na podglądzie', () => {
  it('zapis parametru z wiersza zdejmuje odmowę: komunikat, nowy token, „Wystaw oferty (1)” także w kolejnym podglądzie', async () => {
    const id = karta(1);
    const r = await podglad([id]);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('Odmowa: Uzupełnij parametr „Kolor kloszu”');
    expect(r.body).toContain(`name="${pole(id, 'parametr:201')}"`);
    expect(wystaw(r.body)).toBe('0');

    const z = await podglad([id], { [pole(id, 'parametr:201')]: '201_2' });
    expect(z.statusCode).toBe(200);
    expect(z.body).toContain(KOMUNIKAT);
    expect(z.body).not.toContain('Odmowa:');
    expect(wystaw(z.body)).toBe('1');
    expect(token(z)).toMatch(/^\d+\.[a-f0-9]{64}$/);
    expect(kolorKarty(id)).toMatchObject({ valuesIds: ['201_2'] });

    const p = await podglad([id]);
    expect(p.body).not.toContain(KOMUNIKAT);
    expect(wystaw(p.body)).toBe('1');
  });

  it('wspólny brak dwóch kart: jedno pole nad listą zapisuje wartość na obu, trzecia karta nietknięta', async () => {
    const [a, b, c] = [karta(1), karta(2), karta(3)];
    // Trzecia karta ma już swój kolor — nie należy do grupy.
    expect((await podglad([c], { [pole(c, 'parametr:201')]: '201_1' })).body).toContain(KOMUNIKAT);
    const przed = db.prepare('SELECT * FROM karty_allegro WHERE karta_id = ?').get(c);

    const r = await podglad([a, b, c]);
    expect(r.body).toContain('Wspólne braki');
    expect(r.body).toContain('name="wspolne__parametr:257:201"');
    const z = await podglad([a, b, c], { 'wspolne__parametr:257:201': '201_2' });
    expect(z.statusCode).toBe(200);
    expect(z.body).toContain(KOMUNIKAT);
    expect(wystaw(z.body)).toBe('3');
    expect(kolorKarty(a)).toMatchObject({ valuesIds: ['201_2'] });
    expect(kolorKarty(b)).toMatchObject({ valuesIds: ['201_2'] });
    expect(db.prepare('SELECT * FROM karty_allegro WHERE karta_id = ?').get(c)).toEqual(przed);
  });

  it('złe pole → 400 z błędem przy polu, wpisane wartości zostają, baza bez zmian (także cennik wiersza)', async () => {
    const [a, b] = [karta(1), karta(2)];
    const przed = stanBazy([a, b]);
    const z = await podglad([a, b], {
      [pole(a, 'parametr:201')]: '201_1',
      [pole(b, 'parametr:201')]: '999_9',
      [`cennik_${a}`]: 'cen-gabaryt',
    });
    expect(z.statusCode).toBe(400);
    expect(stanBazy([a, b])).toBe(przed);
    expect(z.body).not.toContain(KOMUNIKAT);
    expect(z.body).toContain(`id="blad-pp-poprawka_${b}__parametr-201"`);
    expect(z.body).toMatch(new RegExp(`<option value="201_1" selected>Biały</option>`));
    expect(token(z)).toMatch(/^\d+\.[a-f0-9]{64}$/);
    expect(z.body).toContain(`name="cennik_${a}"`);
  });

  it('cennik wiersza bez odmowy: lista cenników konta w każdym wierszu, wybór zapisany jako wyjątek karty', async () => {
    const id = karta(1);
    await podglad([id], { [pole(id, 'parametr:201')]: '201_1' });
    const r = await podglad([id]);
    expect(r.body).not.toContain('Odmowa:');
    expect(r.body).toContain(`name="cennik_${id}"`);
    expect(r.body).toContain('<option value="cen-gabaryt">Pracownia Półcień — kurier gabaryt</option>');
    const z = await podglad([id], { [`cennik_${id}`]: 'cen-gabaryt' });
    expect(z.statusCode).toBe(200);
    expect(z.body).toContain(KOMUNIKAT);
    expect(wyjatekCennika(db, { kartaId: id, konto: KONTO })).toBe('cen-gabaryt');
  });

  it('„Wystaw oferty” z poprawką zapisuje i wraca do podglądu bez wstawiania; bez poprawek wstawia jak dziś', async () => {
    const id = karta(1);
    const r = await podglad([id]);
    const z = await zatwierdz(r, [id], { [pole(id, 'parametr:201')]: '201_2' });
    expect(z.statusCode).toBe(200);
    expect(z.body).toContain(KOMUNIKAT);
    expect(wystaw(z.body)).toBe('1');
    expect(ofertyKarty(db, id)).toHaveLength(0);
    expect(kolorKarty(id)).toMatchObject({ valuesIds: ['201_2'] });
    expect(token(z)).not.toBe(token(r));

    const w = await zatwierdz(z, [id]);
    expect(w.statusCode).toBe(303);
    expect(ofertyKarty(db, id)).toHaveLength(1);
  });

  it('„Wystaw oferty” z poprawką i starym tokenem innych kart → 409, nic nie zapisane', async () => {
    const [a, b] = [karta(1), karta(2)];
    const cudzy = await podglad([b]);
    const przed = stanBazy([a, b]);
    const w = await zatwierdz(cudzy, [a], { [pole(a, 'parametr:201')]: '201_2' });
    expect(w.statusCode).toBe(409);
    expect(stanBazy([a, b])).toBe(przed);
  });

  it('odmowa z adresem domeny jest odnośnikiem „Magazyn → Kategorie Allegro”', async () => {
    const r = await podglad([karta(1)]);
    expect(r.body).toContain('<a href="/magazyn/kategorie">Magazyn → Kategorie Allegro</a>');
  });
});

describe('nie-administrator', () => {
  it('gość demo bez poprawek widzi podgląd jak dziś: odmowa bez pól i prośba do administratora', async () => {
    const headers = await gosc();
    const id = karta(1);
    const r = await podglad([id], {}, headers);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('Odmowa: Uzupełnij parametr „Kolor kloszu”');
    expect(r.body).toContain('Poproś administratora o uzupełnienie.');
    expect(r.body).not.toContain('name="poprawka_');
    expect(r.body).not.toContain(`name="cennik_${id}"`);
  });

  it('gość demo z poprawką → 403 i zero zmian (podgląd i „Wystaw oferty”)', async () => {
    const headers = await gosc();
    const [a, b] = [karta(1), karta(2)];
    const przed = stanBazy([a, b]);
    const r = await podglad([a, b], {}, headers);
    for (const dodatki of [
      { [pole(a, 'parametr:201')]: '201_1' },
      { 'wspolne__parametr:257:201': '201_1' },
      { [`cennik_${a}`]: 'cen-gabaryt' },
    ]) {
      const p = await podglad([a, b], dodatki, headers);
      expect(p.statusCode).toBe(403);
      expect(p.body).toContain('Tylko administrator może zmieniać dane Allegro karty.');
      const w = await post(
        '/magazyn/oferty/zatwierdz',
        { konto: KONTO, zaznaczone: [a, b], podglad: token(r), ...dodatki },
        headers,
      );
      expect(w.statusCode).toBe(403);
    }
    expect(stanBazy([a, b])).toBe(przed);
    expect(ofertyKarty(db, a)).toHaveLength(0);
  });

  it('zwykłe konto bez prawa wystawiania z poprawką → 403 i zero zmian', async () => {
    const jan = zalozKonto(db, { login: 'jan', imie: 'Jan', haslo: 'test', rola: 'sprzedaz' });
    ustawUprawnienia(db, jan, ['magazyn']);
    const headers = {
      origin: 'http://localhost',
      cookie: `${NAZWA_CIASTECZKA_OMS}=${podpisz('jan', wczytajSekret(db), Date.now(), 0)}`,
    };
    const id = karta(1);
    const przed = stanBazy([id]);
    const p = await podglad([id], { [pole(id, 'parametr:201')]: '201_1' }, headers);
    expect(p.statusCode).toBe(403);
    expect(stanBazy([id])).toBe(przed);
  });
});

describe('brakujący opis kategorii', () => {
  it('podgląd pobiera opis z Allegro (tylko odczyt) i odmowa „opis kategorii” znika', async () => {
    const id = karta(1, 'Abażury');
    const r = await podglad([id]);
    expect(r.statusCode).toBe(200);
    expect(klienci[KONTO].pobierzKategorie).toHaveBeenCalledWith('258');
    expect(r.body).not.toContain('Pobierz opis kategorii Allegro 258');
    expect(db.prepare("SELECT 1 FROM kanaly_kategorie WHERE kategoria_id = '258'").get()).toBeTruthy();
    expect(klienci[KONTO].utworzOferte).not.toHaveBeenCalled();
  });

  it('błąd Allegro przy pobieraniu → odmowa zostaje, wiersz ma ostrzeżenie, podgląd 200', async () => {
    klienci[KONTO].pobierzKategorie.mockRejectedValue(new Error('przekroczony czas'));
    const id = karta(1, 'Abażury');
    const r = await podglad([id]);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('Pobierz opis kategorii Allegro 258');
    expect(r.body).toContain('Nie udało się pobrać opisu kategorii 258 z Allegro');
  });
});

describe('odnosnikiBledu — dokąd prowadzi odmowa', () => {
  const konto = { klucz: KONTO, nazwa: 'Półcień' };
  const odmowa = (kod, adres) => ({ kod, tekst: `Odmowa ${kod}`, ...(adres ? { adres } : {}) });

  it('adres z domeny, sekcja karty z kotwicą', () => {
    expect(odnosnikiBledu(odmowa('marka', '/magazyn/producenci#marki'), 7, konto, false)).toEqual([
      { adres: '/magazyn/producenci#marki', napis: 'Magazyn → Producenci → Marki' },
    ]);
    for (const [kod, kotwica] of [
      ['zdjecia', 'zdjecia-karty'],
      ['zdjecie-ai', 'zdjecia-karty'],
      ['opis', 'opis-karty'],
      ['producent', 'gpsr-karty'],
    ])
      expect(odnosnikiBledu(odmowa(kod), 7, konto, false)).toEqual([
        { adres: `/magazyn/7#${kotwica}`, napis: 'Uzupełnij na karcie' },
      ]);
    expect(odnosnikiBledu(odmowa('znak-instalacji'), 7, konto, true)).toEqual([]);
  });

  it('ustawienia konta: konfigurator dla administratora, zdanie dla innych', () => {
    for (const kod of ['ustawienia', 'narzut', 'czas-wysylki', 'ilosc']) {
      expect(odnosnikiBledu(odmowa(kod), 7, konto, true)).toEqual([
        { adres: `/ustawienia/integracje/allegro/${KONTO}/oferty`, napis: 'Konfigurator konta Półcień — krok Oferty' },
      ]);
      const inni = odnosnikiBledu(odmowa(kod), 7, konto, false);
      expect(inni).toHaveLength(1);
      expect(inni[0].adres).toBeUndefined();
      expect(inni[0].napis).toContain('ustawia administrator');
    }
  });
});
