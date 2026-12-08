// Cały ekran poprawek podglądu Allegro: prawdziwa trasa rysuje prawdziwy widok, a kolejny POST powstaje z formularza
// wyciętego z HTML (jak wysyła go przeglądarka) — nazwy pól w widoku muszą być tymi, które czyta trasa.
// Klient Allegro to atrapa; dane zmyślone („Pracownia Półcień”, lampy, abażury, szablony).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { definicjeKanalowHistoryczne } from '../../pomoc/przykladowe-definicje-kanalow.js';
import { szyfrTestowy } from '../../pomoc/sejf-testowy.ts';
import { utworzKarte } from '../../../src/oms/db/magazyn.js';
import { ofertyKarty, zapiszUstawieniaOfertKonta } from '../../../src/oms/db/oferty-kanalow.ts';
import { wyjatekCennika } from '../../../src/oms/db/cenniki-kart.ts';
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
const NAZWA_DLUGA = 'Lampa stołowa Gliwka z mlecznym kloszem & mosiężną podstawą, ręcznie składana w pracowni';
// Wymagane parametry oferty bez reguły kategorii: słownikowy i liczbowy.
const parametr = (id, name, type, dodatki) => ({
  id,
  name,
  type,
  required: true,
  unit: null,
  requiredForProduct: false,
  options: { describesProduct: false, variantsAllowed: false, customValuesEnabled: false },
  restrictions: {},
  ...dodatki,
});
const KOLOR = parametr('201', 'Kolor kloszu', 'dictionary', {
  dictionary: [
    { id: '201_1', value: 'Biały', dependsOnValueIds: [] },
    { id: '201_2', value: 'Czarny', dependsOnValueIds: [] },
  ],
});
const MOC = parametr('202', 'Moc żarówki', 'float', { unit: 'W', restrictions: { min: 0, max: 200, precision: 1 } });
// Kategoria liść bez tworzenia produktów — karta bez EAN dostaje odmowę z polem EAN.
const SZABLONY = { id: '259', name: 'Szablony', parent: { id: '5' }, leaf: true, options: {} };
const jwt = (scope) => ['e30', Buffer.from(JSON.stringify({ scope })).toString('base64url'), 'podpis'].join('.');
const auth = {
  authorization: `Basic ${Buffer.from('operator:atrapa').toString('base64')}`,
  origin: 'http://localhost',
};

let db, app, klienci;

/** POST jak z przeglądarki: `application/x-www-form-urlencoded`, pola powtarzalne jako kolejne pary. */
const wyslij = (url, pary, headers = auth) =>
  app.inject({
    method: 'POST',
    url,
    payload: new URLSearchParams(pary).toString(),
    headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
  });
const podglad = (ids, headers = auth) =>
  wyslij('/magazyn/oferty/podglad', [['konto', KONTO], ...ids.map((id) => ['zaznaczone', String(id)])], headers);

const atrybut = (znacznik, nazwa) => new RegExp(`\\s${nazwa}="([^"]*)"`).exec(znacznik)?.[1];
const odEncji = (s) =>
  s
    .replaceAll('&#34;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');

/** Formularz zatwierdzenia z HTML: pary (nazwa, wartość) tak, jak wysłałaby je przeglądarka bez zmian w polach. */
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
/** Nazwa pola (`name`) kontrolki opisanej etykietą zaczynającą się od `etykieta`; `ktora` — kolejna na stronie. */
function nazwaPola(html, etykieta, ktora = 0) {
  const etykiety = [...html.matchAll(/<label for="([^"]+)">([^<]*)<\/label>/g)].filter((m) =>
    odEncji(m[2]).startsWith(etykieta),
  );
  const id = etykiety[ktora]?.[1];
  expect(id, `etykieta „${etykieta}” nr ${ktora}`).toBeTruthy();
  const kontrolka = new RegExp(`<(?:input|select)\\b[^>]*\\sid="${id}"[^>]*>`).exec(html)?.[0];
  expect(kontrolka, `kontrolka #${id}`).toBeTruthy();
  return odEncji(atrybut(kontrolka, 'name'));
}
/** Formularz z HTML z podmienionymi wartościami pól. */
const zPolami = (html, wartosci) => formularz(html).map(([n, v]) => [n, Object.hasOwn(wartosci, n) ? wartosci[n] : v]);
const token = (html) => /name="podglad" value="([^"]+)"/.exec(html)?.[1];
const wystaw = (html) => Number(/Wystaw oferty \((\d+)\)/.exec(html)?.[1]);
const ids = (html) => [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
const parametryKarty = (id) =>
  JSON.parse(db.prepare('SELECT parametry_json FROM karty_allegro WHERE karta_id = ?').get(id)?.parametry_json ?? '[]');
const stanBazy = (karty) =>
  JSON.stringify([
    db.prepare('SELECT * FROM karty_produktow ORDER BY id').all(),
    db.prepare('SELECT * FROM karty_allegro ORDER BY karta_id').all(),
    karty.map((kartaId) => wyjatekCennika(db, { kartaId, konto: KONTO })),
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

/** Karta gotowa do wystawienia poza wymaganymi parametrami kategorii (marka, GPSR konta, zdjęcia, wymiary, waga). */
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
      opis_sekcje_json: JSON.stringify({
        sekcje: [{ elementy: [{ typ: 'tekst', html: '<p>Lampa z mlecznym kloszem.</p>' }] }],
      }),
      ...dodatki,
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

/** Gość demo — wystawia hurtem, ale nie jest administratorem. */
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
  mapa.run('Oświetlenie', '256');
  mapa.run('Szablony', '259');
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
  zapamietajOpis('257', ['5', '256', '257'].map(kategoriaAllegroDemo), [...lampy, KOLOR, MOC]);
  zapamietajOpis('256', ['5', '256'].map(kategoriaAllegroDemo), []);
  zapamietajOpis('259', [kategoriaAllegroDemo('5'), SZABLONY], lampy);
  zapiszUstawieniaOfertKonta(
    db,
    KONTO,
    {
      narzutProcent: 0,
      stalaIlosc: 5,
      czasWysylkiDni: 2,
      // Cennik rozmiaru i domyślny — karta bez wymiarów dostaje odmowę z polami wymiarów.
      cenniki: [{ doMm: [400, 400, 400], doG: 25000, cennik: 'cennik-1' }, { cennik: 'cen-gabaryt' }],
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

describe('administrator: ekran poprawek', () => {
  it('rysuje pola z tabeli planu, wspólne braki przy dwóch kartach i unikalne id na stronie', async () => {
    const a = karta(1, { nazwa: NAZWA_DLUGA, cena_gr: 0, stawka_vat: '7', ean: '' });
    const b = karta(2, { szerokosc_mm: null, wysokosc_mm: null, glebokosc_mm: null });
    const c = karta(3, { kategoria_glowna: 'Klosze' });
    const d = karta(4, { kategoria_glowna: 'Oświetlenie' });
    const e = karta(5, { kategoria_glowna: 'Szablony' });
    const r = await podglad([a, b, c, d, e]);
    expect(r.statusCode).toBe(200);
    const html = r.body;

    // Wspólne braki: słownikowy i liczbowy parametr dwóch lamp — jedno pole nad listą.
    expect(html).toContain('<h3 id="wspolne-braki-tytul">Wspólne braki</h3>');
    expect(nazwaPola(html, 'Kolor kloszu', 0)).toBe('wspolne__parametr:257:201');
    expect(nazwaPola(html, 'Moc żarówki (W)', 0)).toBe('wspolne__parametr:257:202');
    // W wierszach: te same parametry (pole wiersza wygrywa) i pola odmów karty.
    expect(nazwaPola(html, 'Kolor kloszu', 1)).toBe(`poprawka_${a}__parametr:201`);
    expect(html).toMatch(/<option value="201_2">Czarny<\/option>/);
    expect(nazwaPola(html, 'Moc żarówki (W)', 1)).toBe(`poprawka_${a}__parametr:202`);
    expect(nazwaPola(html, 'Nazwa dla Allegro')).toBe(`poprawka_${a}__nazwa`);
    expect(html).toMatch(/data-licznik-znakow="[^"]+-licznik"/);
    expect(html).toMatch(/\d+ \/ 75 znaków/);
    expect(nazwaPola(html, 'Stawka VAT')).toBe(`poprawka_${a}__stawka_vat`);
    expect(nazwaPola(html, 'Cena brutto karty')).toBe(`poprawka_${a}__cena_zl`);
    expect(html).toContain(`name="poprawka_${b}__szerokosc_cm"`);
    expect(html).toContain(`name="poprawka_${b}__wysokosc_cm"`);
    expect(html).toContain(`name="poprawka_${b}__glebokosc_cm"`);
    expect(html).toContain(`name="poprawka_${e}__ean"`);
    // Kategoria: brak (c) i nie-liść (d) — dwie wyszukiwarki z własnymi id.
    expect(html).toContain(`type="hidden" name="poprawka_${c}__kategoria"`);
    expect(html).toContain(`type="hidden" name="poprawka_${d}__kategoria"`);
    expect(html.match(/data-kat-allegro\b/g)?.length).toBeGreaterThanOrEqual(2);
    // Cennik konta w każdym wierszu.
    for (const id of [a, b, c, d, e]) expect(html).toContain(`name="cennik_${id}"`);

    const wszystkie = ids(html);
    expect(wszystkie.filter((id, i) => wszystkie.indexOf(id) !== i)).toEqual([]);
    for (const m of html.matchAll(/aria-(?:describedby|controls)="([^"]+)"/g))
      for (const id of m[1].split(' ')) expect(wszystkie, `odwołanie do #${id}`).toContain(id);
    expect(html).toContain('Zapisz poprawki i odśwież podgląd');
  });

  it('zapis z formularza strony: komunikat, odmowa znika, więcej ofert do wystawienia, nowy token wystawia', async () => {
    const [a, b] = [karta(1), karta(2)];
    const r = await podglad([a, b]);
    expect(wystaw(r.body)).toBe(0);
    // Kolor w wierszu każdej karty, moc wspólnym polem nad listą.
    const wartosci = {
      [nazwaPola(r.body, 'Kolor kloszu', 1)]: '201_2',
      [nazwaPola(r.body, 'Kolor kloszu', 2)]: '201_2',
      [nazwaPola(r.body, 'Moc żarówki (W)', 0)]: '40',
    };
    const z = await wyslij('/magazyn/oferty/podglad', zPolami(r.body, wartosci));
    expect(z.statusCode).toBe(200);
    expect(z.body).toContain(`<p class="pas-potwierdzenie" role="status">${KOMUNIKAT}</p>`);
    expect(z.body).not.toContain('Odmowa:');
    expect(wystaw(z.body)).toBe(2);
    for (const id of [a, b])
      expect(parametryKarty(id)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: '201', valuesIds: ['201_2'] }),
          expect.objectContaining({ id: '202', values: ['40'] }),
        ]),
      );
    expect(token(z.body)).not.toBe(token(r.body));

    const w = await wyslij('/magazyn/oferty/zatwierdz', formularz(z.body));
    expect(w.statusCode).toBe(303);
    expect(ofertyKarty(db, a)).toHaveLength(1);
    expect(ofertyKarty(db, b)).toHaveLength(1);
  });

  it('złe pole → 400: błąd przy polu (aria-invalid, aria-describedby na istniejący element), wpisy zostają, baza bez zmian', async () => {
    const [a, b] = [karta(1), karta(2, { szerokosc_mm: null, wysokosc_mm: null, glebokosc_mm: null })];
    const r = await podglad([a, b]);
    const przed = stanBazy([a, b]);
    const kolor = nazwaPola(r.body, 'Kolor kloszu', 1);
    const moc = nazwaPola(r.body, 'Moc żarówki (W)', 1);
    const z = await wyslij(
      '/magazyn/oferty/podglad',
      zPolami(r.body, { [kolor]: '201_1', [moc]: 'jasna', [`poprawka_${b}__szerokosc_cm`]: '12,5' }),
    );
    expect(z.statusCode).toBe(400);
    expect(stanBazy([a, b])).toBe(przed);
    expect(z.body).not.toContain(KOMUNIKAT);

    const idMocy = new RegExp(`<label for="([^"]+)">Moc żarówki \\(W\\)</label>`);
    const wiersz = z.body.slice(z.body.indexOf('<h3><a href="/magazyn/'));
    const id = idMocy.exec(wiersz)?.[1];
    const pole = new RegExp(`<input\\b[^>]*\\sid="${id}"[^>]*>`).exec(z.body)?.[0] ?? '';
    expect(pole).toContain('aria-invalid="true"');
    expect(atrybut(pole, 'value')).toBe('jasna');
    const opisy = atrybut(pole, 'aria-describedby')?.split(' ') ?? [];
    expect(opisy[0]).toBe(`blad-${id}`);
    for (const o of opisy) expect(ids(z.body)).toContain(o);
    expect(new RegExp(`<p class="blad-pola pasek-blokada" id="blad-${id}">[^<]+</p>`).test(z.body)).toBe(true);
    // Pozostałe wpisy zostają w polach.
    expect(z.body).toMatch(/<option value="201_1" selected>Biały<\/option>/);
    expect(z.body).toMatch(new RegExp(`name="poprawka_${b}__szerokosc_cm"[^>]*value="12,5"`));
    expect(token(z.body)).toMatch(/^\d+\.[a-f0-9]{64}$/);
  });

  it('„Wystaw oferty” z wpisaną poprawką nie wystawia: zapis i podgląd z komunikatem', async () => {
    const [a, b] = [karta(1), karta(2)];
    const r = await podglad([a, b]);
    const z = await wyslij(
      '/magazyn/oferty/zatwierdz',
      zPolami(r.body, {
        [nazwaPola(r.body, 'Kolor kloszu', 0)]: '201_1',
        [nazwaPola(r.body, 'Moc żarówki (W)', 0)]: '25',
      }),
    );
    expect(z.statusCode).toBe(200);
    expect(z.body).toContain(KOMUNIKAT);
    expect(ofertyKarty(db, a)).toHaveLength(0);
    expect(ofertyKarty(db, b)).toHaveLength(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM oferty_kanalow').get().n).toBe(0);
  });

  it('odmowa z adresem domeny jest odnośnikiem „Magazyn → Kategorie Allegro”', async () => {
    const r = await podglad([karta(1, { kategoria_glowna: 'Klosze' })]);
    expect(r.body).toContain('<a href="/magazyn/kategorie">Magazyn → Kategorie Allegro</a>');
  });
});

describe('nie-administrator', () => {
  it('bez pól, z prośbą do administratora; POST z polem z ekranu administratora → 403 i baza bez zmian', async () => {
    const [a, b] = [karta(1), karta(2)];
    const adm = await podglad([a, b]);
    const wartosci = { [nazwaPola(adm.body, 'Kolor kloszu', 0)]: '201_1' };
    const headers = await gosc();
    const r = await podglad([a, b], headers);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('Poproś administratora o uzupełnienie.');
    expect(r.body).not.toMatch(/name="(?:poprawka_|wspolne__|cennik_)/);
    expect(r.body).not.toContain('Zapisz poprawki');
    const przed = stanBazy([a, b]);
    const p = await wyslij('/magazyn/oferty/podglad', [...formularz(r.body), ...Object.entries(wartosci)], headers);
    expect(p.statusCode).toBe(403);
    expect(stanBazy([a, b])).toBe(przed);
  });
});
