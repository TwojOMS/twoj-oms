// `szkic` oferty Allegro: to, co domena już policzyła (nazwa, zdjęcia, opis, cena, parametry), także gdy
// oferty nie da się wystawić. Dane zmyślone: lampy „Pracownia Półcień”, kategoria demo 257 „Lampy”.
import { describe, expect, it } from 'vitest';
import { ZNACZNIK_WGRANIA, ofertaAllegroZKarty } from '../../src/domena/allegro-oferta-z-karty.js';

const KAT = '257';

const OPIS_KATEGORII = {
  wersja: 2,
  lisc: true,
  tworzenieProduktu: true,
  sciezka: [
    { id: '5', nazwa: 'Dom' },
    { id: KAT, nazwa: 'Lampy' },
  ],
  parametry: [
    {
      id: '11323',
      nazwa: 'Stan',
      typ: 'dictionary',
      opisujeProdukt: false,
      wymagany: true,
      slownik: [
        { id: '11323_1', wartosc: 'Nowy' },
        { id: '11323_2', wartosc: 'Używany' },
      ],
    },
    // Słownik marek jest wycięty z opisu (setki wartości) — nazwę daje mapa marek.
    { id: '248811', nazwa: 'Marka', typ: 'dictionary', opisujeProdukt: true, wymaganyDlaProduktu: true, slownik: null },
    { id: '4100', nazwa: 'Szerokość', typ: 'float', jednostka: 'cm', opisujeProdukt: true, wymaganyDlaProduktu: true },
    { id: '5100', nazwa: 'Kolor klosza', typ: 'string', opisujeProdukt: false },
    { id: '6100', nazwa: 'Moc żarówki', typ: 'float', jednostka: 'W', opisujeProdukt: false },
  ],
};

function zdjecie(n, zmiany = {}) {
  return {
    id: 100 + n,
    kolejnosc: n,
    adres_zrodlowy: `https://polcien.example.invalid/gliwka-${n}.jpg`,
    sha256: String(n).repeat(64),
    typ: 'image/jpeg',
    ai: 0,
    ai_reczne: 1,
    ...zmiany,
  };
}

/** Karta bez EAN w zmapowanej kategorii (droga `nowy`), bez blokad. Zmiany nadpisują poziom pierwszy i kartę. */
function wejscie(zmiany = {}) {
  return {
    konto: { klucz: 'allegro-polcien', nazwa: 'Półcień Allegro' },
    znakInstalacji: 'OMS7',
    zdjecia: [zdjecie(1), zdjecie(2)],
    wgraneZdjecia: [],
    kartaAllegro: {
      nazwa: null,
      kategoria_id: null,
      produkt_id: null,
      parametry: [
        { id: '5100', values: ['mleczny'] },
        { id: '6100', rangeValue: { from: '5', to: '40' } },
      ],
    },
    mapaKategorii: [{ kategoriaKarty: 'Lampy stołowe', kategoriaAllegroId: KAT }],
    reguly: [
      { kategoriaAllegroId: KAT, parametrId: '11323', rodzaj: 'stala', wartosc: { valuesIds: ['11323_1'] } },
      { kategoriaAllegroId: KAT, parametrId: '248811', rodzaj: 'pole', pole: 'marka' },
      { kategoriaAllegroId: KAT, parametrId: '4100', rodzaj: 'pole', pole: 'szerokosc_mm' },
    ],
    opisyKategorii: { [KAT]: OPIS_KATEGORII },
    marki: [{ marka: 'Pracownia Półcień', wartoscId: '248811_9001', wartoscTekst: null, kategorieSprawdzone: [KAT] }],
    producenciMarek: [{ marka: 'Pracownia Półcień', zrodlo: 'konto' }],
    ofertyKarty: [],
    teraz: '2026-11-14T12:00:00.000Z',
    ...zmiany,
    karta: {
      id: 42,
      nazwa: 'Lampa stołowa Gliwka z kloszem',
      ean: null,
      marka: 'Pracownia Półcień',
      cena_gr: 5900,
      stawka_vat: '23',
      szerokosc_mm: 255,
      kategoria_glowna: 'Lampy stołowe',
      opis: {
        sekcje: [
          {
            elementy: [
              { typ: 'tekst', html: '<p>Lampa z mlecznym kloszem.</p>' },
              { typ: 'zdjecie', adres: 'https://polcien.example.invalid/gliwka-2.jpg' },
            ],
          },
        ],
      },
      informacja_bezpieczenstwa: JSON.stringify({ typ: 'TEXT', tekst: 'Nie zostawiaj włączonej lampy bez nadzoru.' }),
      ...zmiany.karta,
    },
    ustawienia: {
      klucz: 'allegro-polcien',
      narzutBp: 1000,
      stalaIlosc: 5,
      czasWysylkiDni: 2,
      cennikDostaw: 'cennik-1',
      stawkaVat: '23',
      zwrotyId: 'zwrot-1',
      reklamacjeId: 'rekl-1',
      producentId: 'prod-konta',
      ...zmiany.ustawienia,
    },
  };
}

const kody = (lista) => lista.map((b) => b.kod);
const ZDJECIA = [`${ZNACZNIK_WGRANIA}101`, `${ZNACZNIK_WGRANIA}102`];

describe('szkic oferty Allegro', () => {
  it('karta poprawna: szkic ma nazwę, zdjęcia i opis jak zadanie, cenę z narzutem i czytelne parametry', () => {
    const w = ofertaAllegroZKarty(wejscie());
    expect(w.bledy).toEqual([]);
    expect(w.zadanie).not.toBeNull();
    expect(w.szkic).toEqual({
      name: 'Lampa stołowa Gliwka z kloszem',
      images: ZDJECIA,
      description: {
        sections: [
          {
            items: [
              { type: 'TEXT', content: '<p>Lampa z mlecznym kloszem.</p>' },
              { type: 'IMAGE', url: `${ZNACZNIK_WGRANIA}102` },
            ],
          },
        ],
      },
      cenaGrosze: 6490,
      // Kolejność z opisu kategorii; nazwa wartości słownika, marka z mapy marek, liczba i zakres z jednostką.
      parametry: [
        { id: '11323', nazwa: 'Stan', wartosc: 'Nowy' },
        { id: '248811', nazwa: 'Marka', wartosc: 'Pracownia Półcień' },
        { id: '4100', nazwa: 'Szerokość', wartosc: '25.50 cm' },
        { id: '5100', nazwa: 'Kolor klosza', wartosc: 'mleczny' },
        { id: '6100', nazwa: 'Moc żarówki', wartosc: '5–40 W' },
      ],
    });
    expect(w.szkic.images).toEqual(w.zadanie.images);
    expect(w.szkic.description).toEqual(w.zadanie.description);
    expect(w.zadanie.sellingMode.price.amount).toBe('64.90');
  });

  it('zdjęcie już wgrane na konto: szkic ma adres z Allegro, jak zadanie', () => {
    const adres = 'https://a.allegroimg.com/original/aa/gliwka-1';
    const w = ofertaAllegroZKarty(wejscie({ wgraneZdjecia: [{ zdjecie_id: 101, adres, ai: 0, wygasa_at: null }] }));
    expect(w.szkic.images).toEqual([adres, `${ZNACZNIK_WGRANIA}102`]);
    expect(w.szkic.images).toEqual(w.zadanie.images);
  });

  it('szkic nie dzieli tablic z zadaniem — zmiana szkicu nie rusza żądania', () => {
    const w = ofertaAllegroZKarty(wejscie());
    w.szkic.images.push('x');
    w.szkic.description.sections[0].items[0].content = 'x';
    expect(w.zadanie.images).toEqual(ZDJECIA);
    expect(w.zadanie.description.sections[0].items[0].content).toBe('<p>Lampa z mlecznym kloszem.</p>');
  });

  it('karta bez kategorii Allegro: zadania nie ma, szkic jest z nazwą, zdjęciami i ceną, bez parametrów', () => {
    const w = ofertaAllegroZKarty(wejscie({ mapaKategorii: [] }));
    expect(kody(w.bledy)).toContain('kategoria');
    expect(w.zadanie).toBeNull();
    expect(w.szkic).toMatchObject({
      name: 'Lampa stołowa Gliwka z kloszem',
      images: ZDJECIA,
      cenaGrosze: 6490,
      parametry: [],
    });
    expect(w.szkic.description.sections[0].items[0]).toEqual({
      type: 'TEXT',
      content: '<p>Lampa z mlecznym kloszem.</p>',
    });
  });

  it('karta bez ceny: zadania nie ma, szkic jest z nazwą i zdjęciami, cena null', () => {
    const w = ofertaAllegroZKarty(wejscie({ karta: { cena_gr: null } }));
    expect(kody(w.bledy)).toEqual(['cena']);
    expect(w.zadanie).toBeNull();
    expect(w.szkic.name).toBe('Lampa stołowa Gliwka z kloszem');
    expect(w.szkic.images).toEqual(ZDJECIA);
    expect(w.szkic.cenaGrosze).toBeNull();
    expect(w.szkic.parametry.map((p) => p.nazwa)).toEqual([
      'Stan',
      'Marka',
      'Szerokość',
      'Kolor klosza',
      'Moc żarówki',
    ]);
  });

  it('opis niepoprawny (trzy elementy w sekcji) → description null, reszta szkicu jest', () => {
    const tekst = { typ: 'tekst', html: '<p>Klosz.</p>' };
    const w = ofertaAllegroZKarty(wejscie({ karta: { opis: { sekcje: [{ elementy: [tekst, tekst, tekst] }] } } }));
    expect(kody(w.bledy)).toEqual(['opis']);
    expect(w.zadanie).toBeNull();
    expect(w.szkic.description).toBeNull();
    expect(w.szkic.name).toBe('Lampa stołowa Gliwka z kloszem');
    expect(w.szkic.images).toEqual(ZDJECIA);
  });

  it('zdjęcie opisu spoza galerii → description null (opis z błędem nie udaje gotowego)', () => {
    const obce = { typ: 'zdjecie', adres: 'https://polcien.example.invalid/obce.jpg' };
    const w = ofertaAllegroZKarty(wejscie({ karta: { opis: { sekcje: [{ elementy: [obce] }] } } }));
    expect(kody(w.bledy)).toEqual(['opis']);
    expect(w.szkic.description).toBeNull();
  });

  it('karta bez opisu → description null, bez nowego błędu', () => {
    const w = ofertaAllegroZKarty(wejscie({ karta: { opis: null } }));
    expect(w.bledy).toEqual([]);
    expect(w.szkic.description).toBeNull();
  });

  it('parametr produktu z Katalogu: wartość z produktu Katalogu, Stan bez opisu w kategorii → nazwa null', () => {
    const opis = { ...OPIS_KATEGORII, parametry: OPIS_KATEGORII.parametry.filter((p) => p.id !== '11323') };
    const w = ofertaAllegroZKarty(
      wejscie({
        opisyKategorii: { [KAT]: opis },
        kartaAllegro: { nazwa: null, kategoria_id: null, produkt_id: 'prod-gliwka', parametry: [] },
      }),
    );
    expect(w.droga).toBe('katalog-id');
    expect(w.szkic.parametry).toEqual([
      { id: '248811', nazwa: 'Marka', wartosc: 'z produktu w Katalogu Allegro' },
      { id: '4100', nazwa: 'Szerokość', wartosc: 'z produktu w Katalogu Allegro' },
      { id: '11323', nazwa: null, wartosc: 'Nowy' },
    ]);
  });
});
