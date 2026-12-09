// Poprawki blokad Allegro z podglądu ofert: pole dla odmowy domeny, wspólne braki kilku kart i zapis całościowy
// tymi samymi funkcjami co karta. Baza testowa SQLite, przykłady zmyślone (lampy, abażury).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { modulyDla } from '../../../src/moduly/lista.ts';
import { ENV_DEMO } from '../../../scripts/demo-dane.mjs';
import { createPomocnikiMagazynu } from '../../../src/moduly/magazyn/pomocniki.js';
import { wyjatekCennika, zapiszWyjatekCennika } from '../../../src/oms/db/cenniki-kart.ts';
import {
  grupyWspolnychBrakow,
  kontekstPoprawki,
  nazwaPolaWiersza,
  nazwaPolaWspolnego,
  polePoprawki,
  zapiszPoprawkiZPodgladu,
} from '../../../src/moduly/magazyn/poprawki-podgladu-allegro.js';

const T0 = '2026-11-14T08:00:00.000Z';
const KONTO = 'allegro_polcien';
const SRODOWISKO = 'produkcja';
let db;
let pomoc;

const KOLOR = {
  id: '201',
  nazwa: 'Kolor kloszu',
  typ: 'dictionary',
  slownik: [
    { id: '201_1', wartosc: 'Biały' },
    { id: '201_2', wartosc: 'Czarny' },
  ],
  wymagany: true,
};
const MOC = { id: '202', nazwa: 'Moc żarówki', typ: 'float', jednostka: 'W', slownik: null, wymagany: true };
const MATERIAL = { id: '203', nazwa: 'Materiał abażuru', typ: 'string', slownik: null, wymagany: true };
const GWINT = { id: '204', nazwa: 'Gwint', typ: 'dictionary', slownik: null, slownikWyciety: true, wymagany: true };
const KOLOR_KINKIETU = { ...KOLOR, slownik: [{ id: '201_9', wartosc: 'Mosiądz' }] };

const opisKategorii = (parametry, lisc = true) =>
  JSON.stringify({ wersja: 2, lisc, tworzenieProduktu: true, parametry });

beforeEach(() => {
  db = openOmsDb(':memory:', { moduly: modulyDla(ENV_DEMO) });
  pomoc = createPomocnikiMagazynu({ kanalySklepow: [], kanalyAllegro: [], definicje: [] });
  const karta = db.prepare(
    `INSERT INTO karty_produktow (id, nazwa, kategoria_glowna, utworzony_at, zmieniony_at) VALUES (?, ?, ?, ?, ?)`,
  );
  karta.run(1, 'Lampa stołowa Gliwka', 'Lampy stołowe', T0, T0);
  karta.run(2, 'Lampa stołowa Półcień', 'Lampy stołowe', T0, T0);
  karta.run(3, 'Kinkiet Półcień', 'Kinkiety', T0, T0);
  karta.run(4, 'Abażur lniany', 'Lampy stołowe', T0, T0);
  const mapa = db.prepare(
    `INSERT INTO allegro_mapa_kategorii (kategoria_karty, srodowisko, kategoria_allegro_id) VALUES (?, 'produkcja', ?)`,
  );
  mapa.run('Lampy stołowe', '257');
  mapa.run('Kinkiety', '258');
  const kat = db.prepare(
    `INSERT INTO kanaly_kategorie (polaczenie, kategoria_id, sciezka_json, parametry_json, pobrano_at) VALUES (?, ?, ?, ?, ?)`,
  );
  kat.run(
    KONTO,
    '257',
    JSON.stringify([{ id: '257', nazwa: 'Lampy stołowe' }]),
    opisKategorii([KOLOR, MOC, MATERIAL, GWINT]),
    T0,
  );
  kat.run(KONTO, '258', JSON.stringify([{ id: '258', nazwa: 'Kinkiety' }]), opisKategorii([KOLOR_KINKIETU]), T0);
});
afterEach(() => db?.close());

const kontekst = (kartaId) => kontekstPoprawki(db, kartaId, SRODOWISKO);
const odmowa = (kod, dodatki = {}) => ({ kod, tekst: `Odmowa ${kod} (${JSON.stringify(dodatki)})`, ...dodatki });
const parametr = (parametrId, kategoriaId = '257') => odmowa('parametr', { parametrId, kategoriaId });
/** Wiersz podglądu tak, jak go zbuduje trasa: odmowy domeny z deskryptorem pola. */
const wiersz = (id, odmowy) => ({ id, bledy: odmowy.map((b) => ({ ...b, pole: polePoprawki(b, kontekst(id)) })) });
const zapisz = (body, wiersze, opcje = {}) =>
  zapiszPoprawkiZPodgladu({
    db,
    pomoc,
    body,
    wiersze,
    grupy: grupyWspolnychBrakow(wiersze),
    srodowisko: SRODOWISKO,
    konto: KONTO,
    kontoCennikow: null,
    aktor: 'operator',
    ...opcje,
  });
const allegro = (id) => db.prepare('SELECT * FROM karty_allegro WHERE karta_id = ?').get(id) ?? null;
const parametry = (id) => JSON.parse(allegro(id)?.parametry_json ?? '[]');
const kartaZBazy = (id) => db.prepare('SELECT * FROM karty_produktow WHERE id = ?').get(id);
/** Wszystko, co zapis poprawek może zmienić — do porównania „baza bez zmian”. */
const stanBazy = () =>
  JSON.stringify([
    db.prepare('SELECT * FROM karty_produktow ORDER BY id').all(),
    db.prepare('SELECT * FROM karty_allegro ORDER BY karta_id').all(),
    db.prepare('SELECT * FROM karty_zrodla_pol ORDER BY karta_id, pole').all(),
    [1, 2, 3, 4].map((kartaId) => wyjatekCennika(db, { kartaId, konto: KONTO })),
  ]);

describe('nazwy pól', () => {
  it('pole wiersza i pole wspólne', () => {
    expect(nazwaPolaWiersza(12, 'parametr:201')).toBe('poprawka_12__parametr:201');
    expect(nazwaPolaWiersza(12, 'szerokosc_cm')).toBe('poprawka_12__szerokosc_cm');
    expect(nazwaPolaWspolnego('parametr:257:201')).toBe('wspolne__parametr:257:201');
  });
});

describe('polePoprawki — pole dla odmowy domeny', () => {
  it('parametr słownikowy → lista wartości ze słownika kategorii', () => {
    expect(polePoprawki(parametr('201'), kontekst(1))).toEqual({
      pole: 'parametr:201',
      rodzaj: 'lista',
      etykieta: 'Kolor kloszu',
      opcje: [
        { wartosc: '201_1', nazwa: 'Biały' },
        { wartosc: '201_2', nazwa: 'Czarny' },
      ],
    });
  });

  it('parametr liczbowy → liczba z jednostką; tekstowy → tekst', () => {
    expect(polePoprawki(parametr('202'), kontekst(1))).toEqual({
      pole: 'parametr:202',
      rodzaj: 'liczba',
      etykieta: 'Moc żarówki',
      jednostka: 'W',
    });
    expect(polePoprawki(parametr('203'), kontekst(1))).toEqual({
      pole: 'parametr:203',
      rodzaj: 'tekst',
      etykieta: 'Materiał abażuru',
    });
  });

  it('parametr bez opisu kategorii, spoza opisu albo ze słownikiem wyciętym z pamięci → bez pola', () => {
    expect(polePoprawki(parametr('201', '999'), kontekst(1))).toBeNull();
    expect(polePoprawki(parametr('777'), kontekst(1))).toBeNull();
    expect(polePoprawki(parametr('204'), kontekst(1))).toBeNull();
    expect(polePoprawki(odmowa('parametr'), kontekst(1))).toBeNull();
  });

  it('kategoria i kategoria-nie-liść → wyszukiwarka kategorii', () => {
    const pole = { pole: 'kategoria', rodzaj: 'kategoria', etykieta: 'Kategoria Allegro' };
    expect(polePoprawki(odmowa('kategoria'), kontekst(1))).toEqual(pole);
    expect(polePoprawki(odmowa('kategoria-nie-lisc', { kategoriaId: '5' }), kontekst(1))).toEqual(pole);
  });

  it('nazwa za długa → pole z limitem i obecną nazwą Allegro (nadpisanie karty wygrywa z nazwą karty)', () => {
    expect(polePoprawki(odmowa('nazwa'), kontekst(1))).toEqual({
      pole: 'nazwa',
      rodzaj: 'nazwa',
      etykieta: 'Nazwa dla Allegro',
      limit: 75,
      obecna: 'Lampa stołowa Gliwka',
    });
    db.prepare(`INSERT INTO karty_allegro (karta_id, nazwa, zmieniono_at) VALUES (1, 'Gliwka — lampa', ?)`).run(T0);
    expect(polePoprawki(odmowa('nazwa'), kontekst(1))).toMatchObject({ obecna: 'Gliwka — lampa' });
  });

  it('gtin i kategoria bez produktów → EAN karty', () => {
    const pole = { pole: 'ean', rodzaj: 'tekst', etykieta: 'EAN' };
    expect(polePoprawki(odmowa('gtin', { parametrId: '225693', kategoriaId: '257' }), kontekst(1))).toEqual(pole);
    expect(polePoprawki(odmowa('kategoria-bez-produktow', { kategoriaId: '257' }), kontekst(1))).toEqual(pole);
  });

  it('cennik bez wymiarów → wymiary w cm i waga w kg; cennik konta → bez pola (cennik wiersza jest osobno)', () => {
    expect(polePoprawki(odmowa('cennik', { powod: 'brak-wymiarow' }), kontekst(1))).toEqual({
      pole: 'wymiary',
      rodzaj: 'wymiary',
      etykieta: 'Wymiary i waga',
      pola: [
        { pole: 'szerokosc_cm', etykieta: 'Szerokość', jednostka: 'cm' },
        { pole: 'wysokosc_cm', etykieta: 'Wysokość', jednostka: 'cm' },
        { pole: 'glebokosc_cm', etykieta: 'Głębokość', jednostka: 'cm' },
        { pole: 'waga_kg', etykieta: 'Waga', jednostka: 'kg' },
      ],
    });
    expect(polePoprawki(odmowa('cennik', { powod: 'cennik-konta' }), kontekst(1))).toBeNull();
    expect(polePoprawki(odmowa('cennik'), kontekst(1))).toBeNull();
  });

  it('VAT → lista stawek karty', () => {
    expect(polePoprawki(odmowa('vat'), kontekst(1))).toEqual({
      pole: 'stawka_vat',
      rodzaj: 'lista',
      etykieta: 'Stawka VAT',
      opcje: [
        { wartosc: '23', nazwa: '23%' },
        { wartosc: '8', nazwa: '8%' },
        { wartosc: '5', nazwa: '5%' },
        { wartosc: '0', nazwa: '0%' },
      ],
    });
  });

  it('cena karty → cena w zł; ręczna cena konta i zakres → bez pola', () => {
    expect(polePoprawki(odmowa('cena', { powod: 'cena-karty' }), kontekst(1))).toEqual({
      pole: 'cena_zl',
      rodzaj: 'cena',
      etykieta: 'Cena brutto karty (zł)',
    });
    expect(polePoprawki(odmowa('cena', { powod: 'cena-konta' }), kontekst(1))).toBeNull();
    expect(polePoprawki(odmowa('cena', { powod: 'zakres' }), kontekst(1))).toBeNull();
    expect(polePoprawki(odmowa('cena'), kontekst(1))).toBeNull();
  });

  it('zdjęcia, opis, GPSR, marka, ustawienia konta, opis kategorii, narzut → bez pola', () => {
    for (const kod of [
      'zdjecia',
      'zdjecie-ai',
      'opis',
      'producent',
      'bezpieczenstwo',
      'marka',
      'marka-kategoria',
      'ustawienia',
      'opis-kategorii',
      'narzut',
      'ilosc',
      'czas-wysylki',
    ])
      expect(polePoprawki(odmowa(kod, { kategoriaId: '257' }), kontekst(1)), kod).toBeNull();
  });
});

describe('grupyWspolnychBrakow', () => {
  it('dwie karty z tym samym parametrem tej samej kategorii → jedna grupa; karta z innej kategorii poza nią', () => {
    const wiersze = [
      wiersz(1, [parametr('201'), odmowa('gtin', { parametrId: '225693', kategoriaId: '257' })]),
      wiersz(2, [parametr('201')]),
      wiersz(3, [parametr('201', '258')]),
    ];
    const grupy = grupyWspolnychBrakow(wiersze);
    expect(grupy).toEqual([
      {
        klucz: 'parametr:257:201',
        etykieta: 'Kolor kloszu',
        tekst: 'brak parametru „Kolor kloszu”.',
        pole: wiersze[0].bledy[0].pole,
        kartaIds: [1, 2],
      },
    ]);
  });

  it('jedna karta z brakiem → brak grupy; EAN, nazwa, wymiary i cena nigdy wspólne', () => {
    expect(grupyWspolnychBrakow([wiersz(1, [parametr('201')]), wiersz(2, [parametr('202')])])).toEqual([]);
    const takieSame = [
      odmowa('gtin', { parametrId: '225693', kategoriaId: '257' }),
      odmowa('nazwa'),
      odmowa('cennik', { powod: 'brak-wymiarow' }),
      odmowa('cena', { powod: 'cena-karty' }),
    ];
    expect(grupyWspolnychBrakow([wiersz(1, takieSame), wiersz(2, takieSame)])).toEqual([]);
  });

  it('kategoria, kategoria-nie-liść (ta sama kategoria) i VAT → grupy; tekst i etykieta z pierwszej odmowy', () => {
    const wiersze = [
      wiersz(1, [odmowa('kategoria'), odmowa('vat', { tekst: 'Stawka VAT „7” nie jest obsługiwana' })]),
      wiersz(2, [odmowa('kategoria-nie-lisc', { kategoriaId: '5' }), odmowa('vat')]),
      wiersz(3, [odmowa('kategoria'), odmowa('kategoria-nie-lisc', { kategoriaId: '6' })]),
      wiersz(4, [odmowa('kategoria-nie-lisc', { kategoriaId: '5' }), odmowa('vat')]),
    ];
    const grupy = grupyWspolnychBrakow(wiersze);
    expect(grupy.map((g) => [g.klucz, g.kartaIds])).toEqual([
      ['kategoria', [1, 3]],
      ['vat', [1, 2, 4]],
      ['kategoria-nie-lisc:5', [2, 4]],
    ]);
    expect(grupy[1]).toMatchObject({ etykieta: 'Stawka VAT', tekst: 'brak stawki VAT obsługiwanej przez Allegro.' });
  });

  it('odmowa bez pola (np. dla nie-admina) nie tworzy grupy', () => {
    const bezPola = (id) => ({ id, bledy: [{ ...parametr('201'), pole: null }] });
    expect(grupyWspolnychBrakow([bezPola(1), bezPola(2)])).toEqual([]);
  });
});

describe('zapiszPoprawkiZPodgladu', () => {
  it('parametr słownikowy i liczbowy z przecinkiem trafiają do nadpisań karty, tym samym dziennikiem co karta', () => {
    const wiersze = [wiersz(1, [parametr('201'), parametr('202')])];
    const wynik = zapisz(
      { [nazwaPolaWiersza(1, 'parametr:201')]: '201_2', [nazwaPolaWiersza(1, 'parametr:202')]: ' 12,5 ' },
      wiersze,
    );
    expect(wynik).toEqual({
      poprawki: true,
      bledy: {},
      wpisane: { 'poprawka_1__parametr:201': '201_2', 'poprawka_1__parametr:202': '12,5' },
      zmienione: [1],
    });
    expect(parametry(1)).toEqual([
      { id: '201', valuesIds: ['201_2'] },
      { id: '202', values: ['12.5'] },
    ]);
    expect(
      db
        .prepare("SELECT pole, zrodlo, reczne FROM karty_zrodla_pol WHERE karta_id = 1 AND pole LIKE 'allegro:%'")
        .all(),
    ).toEqual([{ pole: 'allegro:parametry', zrodlo: 'reczne', reczne: 1 }]);
  });

  it('pole wspólne trafia na obie karty grupy i nie na trzecią kartę spoza grupy', () => {
    const wiersze = [wiersz(1, [parametr('201')]), wiersz(2, [parametr('201')]), wiersz(4, [parametr('202')])];
    const wynik = zapisz({ [nazwaPolaWspolnego('parametr:257:201')]: '201_1' }, wiersze);
    expect(wynik).toMatchObject({ poprawki: true, bledy: {}, zmienione: [1, 2] });
    expect(wynik.wpisane).toEqual({ 'wspolne__parametr:257:201': '201_1' });
    expect(parametry(1)).toEqual([{ id: '201', valuesIds: ['201_1'] }]);
    expect(parametry(2)).toEqual([{ id: '201', valuesIds: ['201_1'] }]);
    expect(allegro(4)).toBeNull();
  });

  it('członkowie grupy z serwera: karta spoza grupy i spoza wierszy nie dostaje wspólnej wartości', () => {
    const wiersze = [wiersz(1, [parametr('201')]), wiersz(2, [parametr('201')]), wiersz(4, [parametr('201')])];
    const grupy = [{ ...grupyWspolnychBrakow(wiersze)[0], kartaIds: [1, 2, 99] }];
    const wynik = zapisz({ [nazwaPolaWspolnego('parametr:257:201')]: '201_1' }, wiersze, { grupy });
    expect(wynik.zmienione).toEqual([1, 2]);
    expect(allegro(4)).toBeNull();
  });

  it('pole własne wiersza wygrywa ze wspólnym', () => {
    const wiersze = [wiersz(1, [parametr('201')]), wiersz(2, [parametr('201')])];
    const wynik = zapisz(
      { [nazwaPolaWspolnego('parametr:257:201')]: '201_1', [nazwaPolaWiersza(2, 'parametr:201')]: '201_2' },
      wiersze,
    );
    expect(wynik.bledy).toEqual({});
    expect(parametry(1)).toEqual([{ id: '201', valuesIds: ['201_1'] }]);
    expect(parametry(2)).toEqual([{ id: '201', valuesIds: ['201_2'] }]);
  });

  it('kategoria i nazwa Allegro karty', () => {
    const wiersze = [wiersz(1, [odmowa('kategoria'), odmowa('nazwa')])];
    const wynik = zapisz(
      { [nazwaPolaWiersza(1, 'kategoria')]: '258', [nazwaPolaWiersza(1, 'nazwa')]: 'Gliwka — lampa na biurko' },
      wiersze,
    );
    expect(wynik).toMatchObject({ poprawki: true, bledy: {}, zmienione: [1] });
    expect(allegro(1)).toMatchObject({ kategoria_id: '258', nazwa: 'Gliwka — lampa na biurko' });
  });

  it('nazwa za długa → błąd przy polu nazwy, nic nie zapisane', () => {
    const wiersze = [wiersz(1, [odmowa('nazwa'), parametr('201')])];
    const przed = stanBazy();
    const wynik = zapisz(
      { [nazwaPolaWiersza(1, 'nazwa')]: 'L'.repeat(76), [nazwaPolaWiersza(1, 'parametr:201')]: '201_1' },
      wiersze,
    );
    expect(wynik.poprawki).toBe(true);
    expect(Object.keys(wynik.bledy)).toEqual(['poprawka_1__nazwa']);
    expect(wynik.bledy['poprawka_1__nazwa']).toContain('76 znaków');
    expect(wynik.zmienione).toEqual([]);
    expect(wynik.wpisane).toEqual({ poprawka_1__nazwa: 'L'.repeat(76), 'poprawka_1__parametr:201': '201_1' });
    expect(stanBazy()).toBe(przed);
  });

  it('EAN, wymiary cm → mm, stawka VAT i cena w zł na karcie', () => {
    const wiersze = [
      wiersz(1, [
        odmowa('gtin', { parametrId: '225693', kategoriaId: '257' }),
        odmowa('cennik', { powod: 'brak-wymiarow' }),
        odmowa('vat'),
        odmowa('cena', { powod: 'cena-karty' }),
      ]),
    ];
    const wynik = zapisz(
      {
        [nazwaPolaWiersza(1, 'ean')]: '5901234123457',
        [nazwaPolaWiersza(1, 'szerokosc_cm')]: '10,5',
        [nazwaPolaWiersza(1, 'wysokosc_cm')]: '20',
        [nazwaPolaWiersza(1, 'glebokosc_cm')]: '3',
        [nazwaPolaWiersza(1, 'stawka_vat')]: '8',
        [nazwaPolaWiersza(1, 'cena_zl')]: '49,90',
      },
      wiersze,
    );
    expect(wynik).toMatchObject({ poprawki: true, bledy: {}, zmienione: [1] });
    expect(kartaZBazy(1)).toMatchObject({
      ean: '5901234123457',
      szerokosc_mm: 105,
      wysokosc_mm: 200,
      glebokosc_mm: 30,
      stawka_vat: '8',
      cena_gr: 4990,
    });
    expect(
      db
        .prepare("SELECT pole FROM karty_zrodla_pol WHERE karta_id = 1 AND pole NOT LIKE 'allegro:%' ORDER BY pole")
        .all()
        .map((w) => w.pole),
    ).toEqual(expect.arrayContaining(['ean', 'szerokosc_mm', 'cena_gr', 'stawka_vat']));
  });

  it('połowiczny wymiar → błąd przy polu wymiaru, nic nie zapisane', () => {
    const wiersze = [wiersz(1, [odmowa('cennik', { powod: 'brak-wymiarow' }), odmowa('vat')])];
    const przed = stanBazy();
    const wynik = zapisz(
      { [nazwaPolaWiersza(1, 'szerokosc_cm')]: '30', [nazwaPolaWiersza(1, 'stawka_vat')]: '23' },
      wiersze,
    );
    expect(Object.keys(wynik.bledy)).toEqual(['poprawka_1__szerokosc_cm']);
    expect(wynik.bledy['poprawka_1__szerokosc_cm']).toBe('Brakuje wysokości.');
    expect(stanBazy()).toBe(przed);
  });

  it('jedno złe pole (wartość spoza słownika) przy dwóch dobrych → błąd przy tym polu, baza bez zmian', () => {
    const wiersze = [
      wiersz(1, [odmowa('gtin', { parametrId: '225693', kategoriaId: '257' }), odmowa('nazwa')]),
      wiersz(2, [parametr('201')]),
    ];
    const przed = stanBazy();
    const body = {
      [nazwaPolaWiersza(1, 'ean')]: '5901234123457',
      [nazwaPolaWiersza(1, 'nazwa')]: 'Gliwka — lampa',
      [nazwaPolaWiersza(2, 'parametr:201')]: '201_9',
    };
    const wynik = zapisz(body, wiersze);
    expect(wynik).toEqual({
      poprawki: true,
      bledy: { 'poprawka_2__parametr:201': 'Wartość spoza listy Allegro dla parametru „Kolor kloszu”.' },
      wpisane: body,
      zmienione: [],
    });
    expect(stanBazy()).toBe(przed);
  });

  it('zła wartość pola wspólnego → błąd przy nazwie wspólnej, żadna karta grupy nie zapisana', () => {
    const wiersze = [wiersz(1, [parametr('201'), odmowa('nazwa')]), wiersz(2, [parametr('201')])];
    const przed = stanBazy();
    const wynik = zapisz(
      { [nazwaPolaWspolnego('parametr:257:201')]: 'zielony', [nazwaPolaWiersza(1, 'nazwa')]: 'Gliwka' },
      wiersze,
    );
    expect(Object.keys(wynik.bledy)).toEqual(['wspolne__parametr:257:201']);
    expect(wynik.zmienione).toEqual([]);
    expect(stanBazy()).toBe(przed);
  });

  it('puste i same spacje → brak poprawek; pola spoza oferowanych w wierszu i karty spoza wierszy → ignorowane', () => {
    const wiersze = [wiersz(1, [parametr('201'), odmowa('nazwa')]), wiersz(2, [parametr('201')])];
    const przed = stanBazy();
    const brak = { poprawki: false, bledy: {}, wpisane: {}, zmienione: [] };
    expect(
      zapisz(
        {
          [nazwaPolaWiersza(1, 'parametr:201')]: '',
          [nazwaPolaWiersza(1, 'nazwa')]: '   ',
          [nazwaPolaWspolnego('parametr:257:201')]: '',
        },
        wiersze,
      ),
    ).toEqual(brak);
    expect(
      zapisz(
        {
          [nazwaPolaWiersza(1, 'ean')]: '5901234123457',
          [nazwaPolaWiersza(2, 'nazwa')]: 'Inna nazwa',
          [nazwaPolaWiersza(3, 'parametr:201')]: '201_1',
          [nazwaPolaWspolnego('vat')]: '23',
          parametr_201: '201_1',
        },
        wiersze,
      ),
    ).toEqual(brak);
    expect(stanBazy()).toBe(przed);
  });

  describe('cennik wiersza', () => {
    const kontoCennikow = {
      klucz: KONTO,
      etykieta: 'Allegro · Pracownia Półcień',
      cenniki: [
        { wartosc: 'cen-a', nazwa: 'Paczkomat A' },
        { wartosc: 'cen-b', nazwa: 'Kurier' },
      ],
    };
    const wiersze = () => [wiersz(1, []), wiersz(2, [odmowa('cennik', { powod: 'cennik-konta' })])];

    it('cennik niezmieniony → brak poprawek', () => {
      zapiszWyjatekCennika(db, { kartaId: 2, konto: KONTO, cennik: 'cen-a' }, { teraz: T0 });
      const przed = stanBazy();
      expect(zapisz({ cennik_1: '', cennik_2: 'cen-a' }, wiersze(), { kontoCennikow })).toEqual({
        poprawki: false,
        bledy: {},
        wpisane: {},
        zmienione: [],
      });
      expect(stanBazy()).toBe(przed);
    });

    it('zmieniony → zapis wyboru konta; pusty przy zapisanym → usunięcie', () => {
      zapiszWyjatekCennika(db, { kartaId: 2, konto: KONTO, cennik: 'cen-a' }, { teraz: T0 });
      const wynik = zapisz({ cennik_1: 'cen-b', cennik_2: '' }, wiersze(), { kontoCennikow });
      expect(wynik).toMatchObject({ poprawki: true, bledy: {}, zmienione: [1, 2] });
      expect(wyjatekCennika(db, { kartaId: 1, konto: KONTO })).toBe('cen-b');
      expect(wyjatekCennika(db, { kartaId: 2, konto: KONTO })).toBeNull();
    });

    it('cennik spoza listy konta → błąd przy cenniku wiersza, nic nie zapisane', () => {
      const przed = stanBazy();
      const wynik = zapisz({ cennik_1: 'cen-b', cennik_2: 'cen-zly' }, wiersze(), { kontoCennikow });
      expect(wynik.bledy).toEqual({ cennik_2: 'Wybierz cennik z listy konta Allegro · Pracownia Półcień.' });
      expect(wynik.wpisane).toEqual({ cennik_1: 'cen-b', cennik_2: 'cen-zly' });
      expect(stanBazy()).toBe(przed);
    });
  });
});
