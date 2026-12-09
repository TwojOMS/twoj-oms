import { fileURLToPath } from 'node:url';
import ejs from 'ejs';
import { describe, expect, it } from 'vitest';
import { odnosnikiBledu } from '../../../src/moduly/magazyn/oferty.js';
import {
  grupyWspolnychBrakow,
  polePoprawki,
  powodOdmowyZPolem,
} from '../../../src/moduly/magazyn/poprawki-podgladu-allegro.js';

// Ekran podglądu ofert niczego nie podpowiada: zostają dane, błędy przy polach i akcje.
// Tablica jest wspólna dla wszystkich zdań usuniętych z podglądu.
const NAPISY_USUNIETE = [
  'Puste pole = bez zmiany kategorii.',
  'Wpisze wartość na każdą z tych kart',
  'pole w wierszu karty wygrywa',
  'Cennik wybrany przy karcie dotyczy tylko tego konta.',
  'Prowizja to wycena Allegro dla kategorii i ceny',
  'informacja, nie warunek zatwierdzenia',
  'Poproś administratora.',
  'ustawia administrator',
  'sprawdź podgląd i wystaw',
  'zostaw pole puste',
  'Do paczki i do sklepu',
];
// Instrukcje z tekstów domeny — przy odmowie z polem poprawki ich nie ma (zostaje sam powód).
const INSTRUKCJE_ODMOW = ['uzupełnij parametr', 'przypisz regułę', 'Przypisz kategorię', 'wybierz najniższą', 'Skróć'];

const widok = fileURLToPath(new URL('../../../src/moduly/magazyn/widoki/magazyn-oferty-podglad.ejs', import.meta.url));
const renderuj = (d) => ejs.renderFile(widok, d);

const nazwaPola = (id, pole) => `poprawka_${id}__${pole}`;
const kategoria = (id) => ({
  pole: 'kategoria',
  rodzaj: 'kategoria',
  etykieta: 'Kategoria Allegro',
  nazwa: nazwaPola(id, 'kategoria'),
});
const wiersz = (id, nazwa, bledy, dodatki = {}) => ({
  id,
  nazwa,
  bledy,
  ostrzezenia: [],
  zadanie: null,
  dostawa: null,
  allegro: { droga: null, kategoria: null, cena: null, ilosc: '1 szt.', prowizja: '12,30 zł' },
  cennikWiersza: { wybor: '', zKonta: 'Paczki małe', opcje: [{ wartosc: 'c-1', nazwa: 'Paczki małe' }] },
  ...dodatki,
});

function dane({ mozeZapisac, mozeAdres = () => true, wskazowkaCennika = null, braki = [], uzupelnianie = null }) {
  const wiersze = [
    wiersz(12, 'Abażur lniany', [
      { kod: 'kategoria', tekst: 'Karta nie ma kategorii Allegro.', odnosniki: [], pole: kategoria(12) },
    ]),
    wiersz(13, 'Lampa stołowa', [
      { kod: 'kategoria', tekst: 'Karta nie ma kategorii Allegro.', odnosniki: [], pole: kategoria(13) },
    ]),
  ];
  return {
    rodzaj: 'allegro',
    aktywacja: null,
    etykieta: 'Allegro · Pracownia Półcień',
    konto: 'allegro-polcien',
    ustawienia: { czynne: true },
    wskazowkaCennika,
    mozeAdres,
    ids: [12, 13],
    braki,
    uzupelnianie,
    zrodloIlosci: null,
    bledyCennikow: {},
    wpisaneCenniki: {},
    konfigurator: '/ustawienia/integracje/allegro',
    token: '1.podpis',
    zlotowki: (k) => `${k} zł`,
    zasob: (nazwa) => `/public/${nazwa}?v=1`,
    wiersze,
    poprawki: {
      mozeZapisac,
      srodowisko: 'sandbox',
      grupy: [
        {
          pole: kategoria(12),
          nazwa: 'wspolne__kategoria',
          kartaIds: [12, 13],
          karty: [
            { id: 12, nazwa: 'Abażur lniany' },
            { id: 13, nazwa: 'Lampa stołowa' },
          ],
        },
      ],
      bledy: {},
      wpisane: {},
      komunikat: null,
    },
  };
}

const bezNapisow = (html) => {
  for (const napis of NAPISY_USUNIETE) expect(html, napis).not.toContain(napis);
};

describe('podgląd ofert bez zdań-podpowiedzi', () => {
  it('administrator z polami poprawek, cennikiem i prowizją: dane zostają, zdań nie ma', async () => {
    const d = dane({ mozeZapisac: true });
    d.wiersze.push(wiersz(14, 'Kinkiet mosiężny', [], { zadanie: {} }));
    d.ids.push(14);
    const html = await renderuj(d);
    bezNapisow(html);
    expect(html).toContain('Karty:');
    expect(html).toContain('Prowizja: 12,30 zł');
    expect(html).toContain('name="cennik_12"');
    expect(html).toContain('name="wspolne__kategoria"');
    for (const [, opis] of html.matchAll(/aria-describedby="([^"]+)"/g))
      for (const cel of opis.split(/\s+/)) expect(html).toContain(`id="${cel}"`);
  });

  it('konto bez prawa do zapisu: odmowy i brak cennika bez dopisków „poproś administratora”', async () => {
    const html = await renderuj(
      dane({
        mozeZapisac: false,
        mozeAdres: () => false,
        wskazowkaCennika: [{ tekst: 'Brak cennika dostaw dla konta Lumenka.', cel: 'cenniki' }],
        braki: ['czas wysyłki'],
        uzupelnianie: { mozeZapisac: false, pola: [] },
      }),
    );
    bezNapisow(html);
    expect(html).toContain('Brak cennika dostaw dla konta Lumenka.');
    expect(html).toMatch(/Uzupełnij ustawienia: czas wysyłki\. <a href="[^"]+">Konfigurator — Oferty<\/a><\/p>/);
    expect(html).not.toContain('href="/magazyn/cenniki"');
  });

  it('odnośniki odmów: administrator dostaje konfigurator, inni (także gość demo) nic dopisanego', () => {
    const konto = { klucz: 'allegro-polcien', nazwa: 'Półcień' };
    for (const [kod, tekst] of [
      ['ustawienia', 'Uzupełnij ustawienia.'],
      ['bezpieczenstwo', 'Wpisz informację o bezpieczeństwie na karcie albo tekst domyślny konta Półcień.'],
    ]) {
      const admin = odnosnikiBledu({ kod, tekst }, 7, konto, true);
      expect(admin.some((o) => o.adres?.startsWith('/ustawienia/integracje/allegro/'))).toBe(true);
      const inni = odnosnikiBledu({ kod, tekst }, 7, konto, false);
      expect(inni.filter((o) => !o.adres)).toEqual([]);
      expect(JSON.stringify(inni)).not.toContain('ustawia administrator');
      expect(inni.some((o) => o.adres?.startsWith('/ustawienia/'))).toBe(false);
    }
  });

  describe('odmowa przy polu poprawki: sam powód z pól odmowy', () => {
    // Tekst domeny celowo inny niż powód: powód nie może powstać z cięcia napisu.
    const TEKST = 'Tekst domeny — uzupełnij parametr albo przypisz regułę.';
    const kontekst = {
      karta: { nazwa: 'Abażur lniany', nazwaAllegro: null },
      opisKategorii: () => ({
        parametry: [{ id: '201', nazwa: 'Szerokość produktu', typ: 'float', jednostka: 'cm' }],
      }),
    };
    const dlugaNazwa = 'Abażur lniany '.repeat(6).trim();
    const przypadki = [
      [{ kod: 'parametr', parametrId: '201', kategoriaId: '259' }, 'brak parametru „Szerokość produktu”.'],
      [{ kod: 'kategoria' }, 'brak kategorii Allegro.'],
      [{ kod: 'kategoria-nie-lisc', kategoriaId: '5' }, 'brak najniższej kategorii Allegro.'],
      [{ kod: 'gtin', parametrId: '225693', kategoriaId: '259' }, 'brak EAN.'],
      [{ kod: 'kategoria-bez-produktow', kategoriaId: '259' }, 'brak EAN.'],
      [{ kod: 'cennik', powod: 'brak-wymiarow' }, 'brak wymiarów i wagi.'],
      [{ kod: 'vat' }, 'brak stawki VAT obsługiwanej przez Allegro.'],
      [{ kod: 'cena', powod: 'cena-karty' }, 'brak ceny brutto karty.'],
    ];
    it.each(przypadki)('%o → %s', (odmowa, powod) => {
      const blad = { ...odmowa, tekst: TEKST };
      const pole = polePoprawki(blad, kontekst);
      expect(pole, 'odmowa ma pole poprawki').toBeTruthy();
      expect(powodOdmowyZPolem(blad, pole)).toBe(powod);
    });

    it('nazwa: pusta → brak nazwy, za długa → liczba znaków i limit', () => {
      const blad = { kod: 'nazwa', tekst: TEKST };
      const pusta = polePoprawki(blad, { ...kontekst, karta: { nazwa: '', nazwaAllegro: null } });
      expect(powodOdmowyZPolem(blad, pusta)).toBe('brak nazwy dla Allegro.');
      const dluga = polePoprawki(blad, { ...kontekst, karta: { nazwa: dlugaNazwa, nazwaAllegro: null } });
      expect(powodOdmowyZPolem(blad, dluga)).toBe(`nazwa dla Allegro ma ${dlugaNazwa.length} znaków (najwyżej 75).`);
    });

    it('wspólny brak bierze powód, nie tekst domeny', () => {
      const blad = { kod: 'kategoria', tekst: 'Przypisz kategorię Allegro w Magazyn → Kategorie.' };
      const pole = polePoprawki(blad, kontekst);
      const [g] = grupyWspolnychBrakow([
        { id: 12, bledy: [{ ...blad, pole }] },
        { id: 13, bledy: [{ ...blad, pole }] },
      ]);
      expect(g.tekst).toBe('brak kategorii Allegro.');
    });

    it('widok: przy polu sam powód (wiersz i grupa), bez pola pełny tekst domeny z odnośnikiem', async () => {
      const d = dane({ mozeZapisac: true });
      const tekstParametru =
        'Kategoria „Abażury” wymaga parametru „Szerokość produktu” dla nowego produktu — uzupełnij parametr ' +
        '„Szerokość produktu” na karcie (sekcja Allegro) albo przypisz regułę w Magazyn → Kategorie Allegro.';
      d.wiersze.push(
        wiersz(14, 'Kinkiet mosiężny', [
          {
            kod: 'parametr',
            parametrId: '201',
            kategoriaId: '259',
            tekst: tekstParametru,
            tekstPola: 'brak parametru „Szerokość produktu”.',
            odnosniki: [{ adres: '/magazyn/kategorie', napis: 'Magazyn → Kategorie Allegro' }],
            pole: {
              pole: 'parametr:201',
              rodzaj: 'tekst',
              etykieta: 'Szerokość produktu',
              nazwa: nazwaPola(14, 'parametr:201'),
            },
          },
          {
            kod: 'zdjecia',
            tekst: 'Dodaj co najmniej jedno zdjęcie na karcie produktu.',
            odnosniki: [{ adres: '/magazyn/14#zdjecia-karty', napis: 'Uzupełnij na karcie' }],
            pole: null,
          },
        ]),
      );
      for (const w of d.wiersze.slice(0, 2)) w.bledy[0].tekstPola = 'brak kategorii Allegro.';
      d.poprawki.grupy[0].tekst = 'brak kategorii Allegro.';
      d.ids.push(14);
      const html = await renderuj(d);
      bezNapisow(html);
      expect(html).toContain('>Odmowa: brak parametru „Szerokość produktu”. <a href="/magazyn/kategorie">');
      expect(html).toContain('>Odmowa: brak kategorii Allegro.</p>');
      expect(html).toContain(
        'Odmowa: Dodaj co najmniej jedno zdjęcie na karcie produktu. <a href="/magazyn/14#zdjecia-karty">Uzupełnij na karcie</a>',
      );
      expect(html).not.toContain(tekstParametru);
      expect(html).not.toContain('Karta nie ma kategorii Allegro.');
      for (const napis of INSTRUKCJE_ODMOW) expect(html, napis).not.toContain(napis);
    });

    it('widok bez prawa do zapisu: pola nie ma, więc tekst domeny zostaje', async () => {
      const d = dane({ mozeZapisac: false });
      d.wiersze[0].bledy[0].tekstPola = 'brak kategorii Allegro.';
      const html = await renderuj(d);
      expect(html).toContain('Odmowa: Karta nie ma kategorii Allegro.');
      expect(html).not.toContain('Odmowa: brak kategorii Allegro.');
    });
  });
});
