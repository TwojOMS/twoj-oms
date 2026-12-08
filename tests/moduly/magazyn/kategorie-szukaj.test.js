// Wyszukiwarka kategorii Allegro po nazwie i numerze: czyste dopasowanie (normalizacja PL, rdzeń, sortowanie,
// łączenie po id), zbieranie z bazy i trasa GET /magazyn/allegro/kategorie-szukaj.
// Klienci Allegro to atrapy (żadnego połączenia z Allegro); kategorie i numery zmyślone.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { definicjeKanalowHistoryczne } from '../../pomoc/przykladowe-definicje-kanalow.js';
import { szyfrTestowy } from '../../pomoc/sejf-testowy.ts';
import { zalozKonto, ustawUprawnienia } from '../../../src/core/bezpieczenstwo/konta.js';
import { podpisz, NAZWA_CIASTECZKA_OMS } from '../../../src/core/bezpieczenstwo/sesja.js';
import { wczytajSekret } from '../../../src/core/bezpieczenstwo/sekret-sesji.js';
import {
  normalizujFraze,
  rdzen,
  dopasujIPosortuj,
  kategorieZBazy,
  kategorieZDopasowania,
} from '../../../src/moduly/magazyn/services/kategorie-szukaj.js';

const kat = (id, nazwa, sciezka = `Oświetlenie › ${nazwa}`, zrodlo = 'baza') => ({ id, nazwa, sciezka, zrodlo });
const KATALOG = [
  kat('311701', 'Lampy stołowe'),
  kat('311702', 'Lampki nocne'),
  kat('311705', 'Kinkiety'),
  kat('311732', 'Abażury', 'Oświetlenie › Akcesoria › Abażury'),
  kat('311740', 'Abażury do lamp', 'Oświetlenie › Akcesoria › Abażury do lamp'),
  kat('311750', 'Świeczniki', 'Dekoracje › Świeczniki'),
  kat('311760', 'Łódki dekoracyjne', 'Dekoracje › Łódki dekoracyjne'),
];
const nazwy = (wyniki) => wyniki.map((w) => w.nazwa);

describe('dopasowanie i sortowanie (czyste funkcje)', () => {
  it('normalizacja PL: małe litery, bez diakrytyków, ł → l', () => {
    expect(normalizujFraze('ŁÓDKA')).toBe('lodka');
    expect(normalizujFraze('  Abażury  Świeczniki ')).toBe('abazury swieczniki');
    expect(normalizujFraze(null)).toBe('');
    expect(nazwy(dopasujIPosortuj(KATALOG, 'ŁÓDKA'))).toEqual(['Łódki dekoracyjne']);
    expect(nazwy(dopasujIPosortuj(KATALOG, 'lodka'))).toEqual(['Łódki dekoracyjne']);
  });

  it('rdzeń ucina końcowe samogłoski tylko w słowach od 5 znaków', () => {
    expect(rdzen('lampa')).toBe('lamp');
    expect(rdzen('abazur')).toBe('abazur');
    expect(rdzen('lodka')).toBe('lodk');
    expect(rdzen('lupa')).toBe('lupa');
    // Słowo z samych samogłosek nie staje się pustym (pusty rdzeń pasowałby do wszystkiego).
    expect(rdzen('aeiou')).toBe('aeiou');
  });

  it('abazur → Abażury (najpierw początek nazwy, potem alfabetycznie)', () => {
    expect(nazwy(dopasujIPosortuj(KATALOG, 'abazur'))).toEqual(['Abażury', 'Abażury do lamp']);
  });

  it('lampa → Lampki nocne i Lampy stołowe przed „Abażury do lamp” (początek nazwy wygrywa z alfabetem)', () => {
    expect(nazwy(dopasujIPosortuj(KATALOG, 'lampa'))).toEqual(['Lampki nocne', 'Lampy stołowe', 'Abażury do lamp']);
  });

  it('numer trafia po ID; dokładne ID pierwsze, przed alfabetem', () => {
    const lista = [kat('3117321', 'Abażury szklane'), kat('311732', 'Klosze'), kat('400000', 'Kinkiety')];
    expect(dopasujIPosortuj(lista, '311732').map((w) => w.id)).toEqual(['311732', '3117321']);
    expect(dopasujIPosortuj(KATALOG, ' 311732 ')).toEqual([KATALOG[3]]);
  });

  it('każde słowo zapytania musi pasować (do nazwy, ścieżki albo ID)', () => {
    expect(nazwy(dopasujIPosortuj(KATALOG, 'lampa nocna'))).toEqual(['Lampki nocne']);
    expect(nazwy(dopasujIPosortuj(KATALOG, 'akcesoria abażur'))).toEqual(['Abażury', 'Abażury do lamp']);
    expect(nazwy(dopasujIPosortuj(KATALOG, 'kinkiet 311705'))).toEqual(['Kinkiety']);
    expect(dopasujIPosortuj(KATALOG, 'lampa świecznik')).toEqual([]);
    expect(dopasujIPosortuj(KATALOG, '   ')).toEqual([]);
  });

  it('łączy po id bez duplikatów; wpis z nazwą ulepsza wcześniejszy wpis bez nazwy; bez nazwy nie wychodzi', () => {
    const wyniki = dopasujIPosortuj(
      [
        { id: '311732', nazwa: '', sciezka: '', zrodlo: 'baza' },
        { id: '311733', nazwa: '311733', sciezka: '311733 / 311733', zrodlo: 'baza' },
        kat('311701', 'Lampy stołowe'),
        kat('311732', 'Abażury', 'Oświetlenie › Abażury', 'allegro'),
        kat('311701', 'Lampy stołowe (inna)', 'X', 'allegro'),
        { id: '311799', nazwa: null, sciezka: null, zrodlo: 'allegro' },
      ],
      '3117',
    );
    expect(wyniki).toEqual([
      { id: '311732', nazwa: 'Abażury', sciezka: 'Oświetlenie › Abażury', zrodlo: 'allegro' },
      { id: '311701', nazwa: 'Lampy stołowe', sciezka: 'Oświetlenie › Lampy stołowe', zrodlo: 'baza' },
    ]);
  });

  it('najwyżej 12 wyników (albo podany limit)', () => {
    const duzo = Array.from({ length: 20 }, (_, i) => kat(String(500000 + i), `Lampy ${String(i).padStart(2, '0')}`));
    expect(dopasujIPosortuj(duzo, 'lampy')).toHaveLength(12);
    expect(dopasujIPosortuj(duzo, 'lampy', 3).map((w) => w.nazwa)).toEqual(['Lampy 00', 'Lampy 01', 'Lampy 02']);
  });

  it('odpowiedź matching-categories → ścieżka z rodziców, nie-liście pominięte', () => {
    expect(
      kategorieZDopasowania([
        {
          id: '311701',
          name: 'Lampy stołowe',
          leaf: true,
          parentCategory: { id: '256', name: 'Oświetlenie', parentCategory: { id: '5', name: 'Dom i Ogród' } },
        },
        { id: '256', name: 'Oświetlenie', leaf: false },
        { id: 311702, name: 'Lampki nocne' },
        { name: 'Bez numeru' },
      ]),
    ).toEqual([
      { id: '311701', nazwa: 'Lampy stołowe', sciezka: 'Dom i Ogród › Oświetlenie › Lampy stołowe', zrodlo: 'allegro' },
      { id: '311702', nazwa: 'Lampki nocne', sciezka: 'Lampki nocne', zrodlo: 'allegro' },
    ]);
    expect(kategorieZDopasowania(null)).toEqual([]);
  });
});

// ---- baza i trasa ----
const ODCZYT = 'allegro:api:sale:offers:read';
const auth = {
  authorization: `Basic ${Buffer.from('operator:atrapa').toString('base64')}`,
  origin: 'http://localhost',
};
const jwt = (scope) => ['e30', Buffer.from(JSON.stringify({ scope })).toString('base64url'), 'podpis'].join('.');
const PROD = 'allegro-polcien';
const SB = 'allegro-polcien-sb';
const ADRES = '/magazyn/allegro/kategorie-szukaj';

let db, app, klienci, konta;
const get = (url, headers = auth) => app.inject({ method: 'GET', url, headers });
const wyniki = async (zapytanie) => {
  const r = await get(`${ADRES}?${new URLSearchParams(zapytanie)}`);
  expect(r.statusCode).toBe(200);
  return r.json().wyniki;
};
const tokeny = (kanal, scope) =>
  db
    .prepare(
      `INSERT OR REPLACE INTO tokeny_kanalu (kanal, access_token, refresh_token, wygasa_at, refresh_wygasa_at, zaktualizowane_at)
  VALUES (?, ?, ?, '2026-11-14T11:00:00Z', '2027-01-01T00:00:00Z', '2026-11-14T10:00:00Z')`,
    )
    .run(
      kanal,
      szyfrTestowy(db, 'tokeny_kanalu', 'access_token', kanal, jwt(scope)),
      szyfrTestowy(db, 'tokeny_kanalu', 'refresh_token', kanal, 'REFRESH-ATRAPA'),
    );
const sciezka = (...nazwyKategorii) =>
  JSON.stringify(nazwyKategorii.map(([id, nazwa]) => (nazwa === undefined ? { id } : { id, nazwa })));
const opis = (polaczenie, id, sc, parametry = { wersja: 2, lisc: true, tworzenieProduktu: true, parametry: [] }) =>
  db
    .prepare(
      'INSERT INTO kanaly_kategorie (polaczenie, kategoria_id, sciezka_json, parametry_json, pobrano_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(polaczenie, id, sc, parametry === null ? null : JSON.stringify(parametry), '2026-11-14T10:00:00Z');
const mapa = (karta, srodowisko, id, sc) =>
  db
    .prepare(
      'INSERT INTO allegro_mapa_kategorii (kategoria_karty, srodowisko, kategoria_allegro_id, sciezka_json) VALUES (?, ?, ?, ?)',
    )
    .run(karta, srodowisko, id, sc);
const kanal = (klucz, typ, srodowisko) =>
  db
    .prepare(
      `INSERT INTO kanaly_sprzedazy (klucz, nazwa, srodowisko, zrodlo, raport, autoryzacja, pobieranie, od_utc, wersja,
        generacja, generacja_importu, utworzono_at, zmieniono_at, aktor_id, aktor_login, typ)
      VALUES (?, ?, ?, 'panel', '{}', 'odlaczone', 'wylaczone', '2026-11-01T00:00:00Z', 1, 1, 1,
        '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z', 1, 'admin', ?)`,
    )
    .run(klucz, klucz, srodowisko, typ);
const atrapaKlienta = () => ({ dopasujKategorie: vi.fn(async () => []) });

beforeEach(async () => {
  db = openOmsDb(':memory:');
  klienci = { [PROD]: atrapaKlienta(), [SB]: atrapaKlienta() };
  konta = [
    { klucz: PROD, nazwa: 'Półcień', autoryzacja: 'polaczone', srodowisko: 'produkcja' },
    { klucz: SB, nazwa: 'Półcień test', autoryzacja: 'polaczone', srodowisko: 'sandbox' },
  ];
  app = buildOmsServer({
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
  await app.ready();
  tokeny(PROD, [ODCZYT]);
  tokeny(SB, [ODCZYT]);
});
afterEach(async () => {
  await app.close();
  db.close();
});

describe('zbieranie z bazy', () => {
  it('kanaly_kategorie: pomija nie-liść i wiersz bez nazwy (nigdy „257 / 257”); stary zapis bez `lisc` zostaje', () => {
    opis(PROD, '311701', sciezka(['256', 'Oświetlenie'], ['311701', 'Lampy stołowe']));
    opis(PROD, '256', sciezka(['5', 'Dom i Ogród'], ['256', 'Oświetlenie']), { wersja: 2, lisc: false });
    opis(PROD, '257', sciezka(['257']));
    opis(PROD, '258', sciezka(['256', 'Oświetlenie'], ['258', null]));
    opis(PROD, '311702', sciezka(['311702', 'Lampki nocne']), []);
    opis(PROD, '311703', sciezka(['311703', 'Kinkiety']), null);
    const lista = kategorieZBazy(db, 'produkcja', konta);
    expect(lista).toEqual([
      { id: '311701', nazwa: 'Lampy stołowe', sciezka: 'Oświetlenie › Lampy stołowe', zrodlo: 'baza' },
      { id: '311702', nazwa: 'Lampki nocne', sciezka: 'Lampki nocne', zrodlo: 'baza' },
      { id: '311703', nazwa: 'Kinkiety', sciezka: 'Kinkiety', zrodlo: 'baza' },
    ]);
  });

  it('kanaly_kategorie: konto innego środowiska odpada, nieznane połączenie zostaje; mapa tylko z wybranego środowiska', () => {
    opis(PROD, '311701', sciezka(['311701', 'Lampy stołowe']));
    opis(SB, '411701', sciezka(['411701', 'Lampy stołowe (test)']));
    opis('stare-konto', '311705', sciezka(['311705', 'Kinkiety']));
    // Połączenie innego kanału (zapisane w kanaly_sprzedazy) nie jest kategorią Allegro żadnego środowiska.
    kanal('sklep-polcien', 'woo', 'produkcja');
    kanal('allegro-stare', 'allegro', 'sandbox');
    opis('sklep-polcien', '15', sciezka(['15', 'Lampy sklepowe']));
    opis('allegro-stare', '411702', sciezka(['411702', 'Lampki (stare konto)']));
    mapa('Lampy stołowe', 'produkcja', '311701', sciezka(['311701', 'Lampy stołowe']));
    mapa('Kinkiety', 'produkcja', '311706', sciezka(['311706', 'Kinkiety ścienne']));
    mapa('Kinkiety', 'sandbox', '411706', sciezka(['411706', 'Kinkiety (test)']));
    mapa('Abażury i klosze', 'produkcja', '311799', sciezka(['311799']));
    mapa('Lampy wiszące', 'produkcja', '257', JSON.stringify(['Dom i Ogród', 'Oświetlenie', 'Lampy']));
    const id = (srodowisko) =>
      kategorieZBazy(db, srodowisko, konta)
        .map((k) => `${k.zrodlo}:${k.id}`)
        .sort();
    expect(id('produkcja')).toEqual(['baza:311701', 'baza:311705', 'mapa:257', 'mapa:311701', 'mapa:311706']);
    expect(kategorieZBazy(db, 'produkcja', konta).find((k) => k.id === '257')).toEqual({
      id: '257',
      nazwa: 'Lampy',
      sciezka: 'Dom i Ogród › Oświetlenie › Lampy',
      zrodlo: 'mapa',
    });
    expect(id('sandbox')).toEqual(['baza:311705', 'baza:411701', 'baza:411702', 'mapa:411706']);
  });
});

describe('GET /magazyn/allegro/kategorie-szukaj', () => {
  it('łączy bazę i dopasujKategorie bez duplikatów; pyta konto wybranego środowiska; no-store', async () => {
    opis(PROD, '311732', sciezka(['311790', 'Akcesoria'], ['311732', 'Abażury']));
    klienci[PROD].dopasujKategorie.mockResolvedValue([
      { id: '311732', name: 'Abażury', leaf: true, parentCategory: { id: '311790', name: 'Akcesoria' } },
      { id: '311733', name: 'Abażury szklane', leaf: true, parentCategory: { id: '311790', name: 'Akcesoria' } },
      { id: '311734', name: 'Klosze', leaf: true },
    ]);
    const r = await get(`${ADRES}?q=abazur&srodowisko=produkcja`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['content-type']).toContain('application/json');
    expect(r.json()).toEqual({
      wyniki: [
        { id: '311732', nazwa: 'Abażury', sciezka: 'Akcesoria › Abażury', zrodlo: 'baza' },
        { id: '311733', nazwa: 'Abażury szklane', sciezka: 'Akcesoria › Abażury szklane', zrodlo: 'allegro' },
      ],
    });
    expect(klienci[PROD].dopasujKategorie).toHaveBeenCalledWith('abazur');
    expect(klienci[SB].dopasujKategorie).not.toHaveBeenCalled();
  });

  it('dopasujKategorie rzuca → 200 z wynikami z bazy', async () => {
    opis(PROD, '311701', sciezka(['311701', 'Lampy stołowe']));
    klienci[PROD].dopasujKategorie.mockRejectedValue(Object.assign(new Error('sieć token=SEKRET'), { status: 503 }));
    const r = await get(`${ADRES}?q=lampa`);
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain('SEKRET');
    expect(r.json().wyniki.map((w) => w.id)).toEqual(['311701']);
    expect(klienci[PROD].dopasujKategorie).toHaveBeenCalledTimes(1);
  });

  it('brak konta ze zgodą odczytu → wyniki z bazy, bez wołania Allegro', async () => {
    tokeny(PROD, []);
    mapa('Lampy stołowe', 'produkcja', '311701', sciezka(['311701', 'Lampy stołowe']));
    expect((await wyniki({ q: 'lampy', srodowisko: 'produkcja' })).map((w) => w.id)).toEqual(['311701']);
    expect(klienci[PROD].dopasujKategorie).not.toHaveBeenCalled();
  });

  it('srodowisko=sandbox nie zwraca mapy produkcji (i odwrotnie); nieznana wartość → domyślne środowisko', async () => {
    mapa('Kinkiety', 'produkcja', '311706', sciezka(['311706', 'Kinkiety ścienne']));
    mapa('Kinkiety', 'sandbox', '411706', sciezka(['411706', 'Kinkiety (test)']));
    expect((await wyniki({ q: 'kinkiety', srodowisko: 'sandbox' })).map((w) => w.id)).toEqual(['411706']);
    expect(klienci[SB].dopasujKategorie).toHaveBeenCalledWith('kinkiety');
    expect(klienci[PROD].dopasujKategorie).not.toHaveBeenCalled();
    expect((await wyniki({ q: 'kinkiety', srodowisko: 'produkcja' })).map((w) => w.id)).toEqual(['311706']);
    expect((await wyniki({ q: 'kinkiety', srodowisko: 'obce' })).map((w) => w.id)).toEqual(['311706']);
    expect((await wyniki({ q: 'kinkiety' })).map((w) => w.id)).toEqual(['311706']);
    // Same konta sandbox → domyślnie sandbox.
    konta = konta.filter((k) => k.srodowisko === 'sandbox');
    expect((await wyniki({ q: 'kinkiety' })).map((w) => w.id)).toEqual(['411706']);
  });

  it('puste q → pusta lista bez Allegro; jeden znak tekstu bez Allegro; q przycięte do 120 znaków', async () => {
    mapa('Abażury i klosze', 'produkcja', '311732', sciezka(['311732', 'Abażury']));
    expect(await wyniki({ q: '   ' })).toEqual([]);
    expect(await wyniki({})).toEqual([]);
    expect((await wyniki({ q: 'a' })).map((w) => w.id)).toEqual(['311732']);
    expect(klienci[PROD].dopasujKategorie).not.toHaveBeenCalled();
    await wyniki({ q: `  ${'x'.repeat(200)}` });
    expect(klienci[PROD].dopasujKategorie).toHaveBeenCalledWith('x'.repeat(120));
  });

  it('numer: dokładne ID w bazie → bez Allegro; numer bez trafienia lokalnie (nawet jedna cyfra) → pyta Allegro', async () => {
    mapa('Abażury i klosze', 'produkcja', '311732', sciezka(['311732', 'Abażury']));
    expect((await wyniki({ q: '311732' })).map((w) => w.nazwa)).toEqual(['Abażury']);
    expect(klienci[PROD].dopasujKategorie).not.toHaveBeenCalled();
    await wyniki({ q: '3117' });
    expect(klienci[PROD].dopasujKategorie).toHaveBeenLastCalledWith('3117');
    await wyniki({ q: '9' });
    expect(klienci[PROD].dopasujKategorie).toHaveBeenLastCalledWith('9');
    expect(klienci[PROD].dopasujKategorie).toHaveBeenCalledTimes(2);
  });

  it('konto bez uprawnienia magazyn → 403 jak sąsiednie trasy, bez wołania Allegro', async () => {
    zalozKonto(db, { login: 'admin', imie: 'Admin', haslo: 'test', rola: 'admin', admin: true });
    const user = zalozKonto(db, { login: 'fakturzystka', imie: 'Fakturzystka', haslo: 'test', rola: 'operator' });
    ustawUprawnienia(db, user, ['faktury']);
    const headers = {
      origin: 'http://localhost',
      cookie: `${NAZWA_CIASTECZKA_OMS}=${podpisz('fakturzystka', wczytajSekret(db), Date.now(), 0)}`,
    };
    expect((await get(`${ADRES}?q=lampa`, headers)).statusCode).toBe(403);
    expect((await get(`/magazyn/kategorie/${encodeURIComponent('Lampy')}/allegro`, headers)).statusCode).toBe(403);
    expect(klienci[PROD].dopasujKategorie).not.toHaveBeenCalled();
    expect((await get(`${ADRES}?q=lampa`, { origin: 'http://localhost' })).statusCode).toBe(401);
  });
});
