import { fileURLToPath } from 'node:url';
import ejs from 'ejs';
import { describe, expect, it } from 'vitest';

// Widok podglądu ofert renderowany z danymi w kształcie, jaki trasa podaje dla Allegro (pola poprawek przy odmowach,
// wspólne braki, cennik w wierszu). Bez bazy i trasy — sam szablon.
const widok = fileURLToPath(new URL('../../../src/moduly/magazyn/widoki/magazyn-oferty-podglad.ejs', import.meta.url));

const NAZWA_DLUGA = 'Abażur lniany & kremowy do lampy wiszącej w pracowni Półcień, ręcznie szyty, średnica 40 cm';

function deskryptory(id) {
  const n = (pole) => `poprawka_${id}__${pole}`;
  return {
    lista: {
      pole: 'parametr:201',
      rodzaj: 'lista',
      etykieta: 'Kolor abażuru',
      opcje: [
        { wartosc: '201_1', nazwa: 'kremowy' },
        { wartosc: '201_2', nazwa: 'grafitowy' },
      ],
      nazwa: n('parametr:201'),
    },
    liczba: {
      pole: 'parametr:202',
      rodzaj: 'liczba',
      etykieta: 'Moc żarówki',
      jednostka: 'W',
      nazwa: n('parametr:202'),
    },
    tekst: { pole: 'parametr:203', rodzaj: 'tekst', etykieta: 'Materiał', nazwa: n('parametr:203') },
    kategoria: { pole: 'kategoria', rodzaj: 'kategoria', etykieta: 'Kategoria Allegro', nazwa: n('kategoria') },
    nazwa: {
      pole: 'nazwa',
      rodzaj: 'nazwa',
      etykieta: 'Nazwa dla Allegro',
      limit: 75,
      obecna: NAZWA_DLUGA,
      nazwa: n('nazwa'),
    },
    ean: { pole: 'ean', rodzaj: 'tekst', etykieta: 'EAN', nazwa: n('ean') },
    wymiary: {
      pole: 'wymiary',
      rodzaj: 'wymiary',
      etykieta: 'Wymiary paczki',
      pola: [
        { pole: 'szerokosc_cm', etykieta: 'Szerokość', jednostka: 'cm', nazwa: n('szerokosc_cm') },
        { pole: 'wysokosc_cm', etykieta: 'Wysokość', jednostka: 'cm', nazwa: n('wysokosc_cm') },
        { pole: 'glebokosc_cm', etykieta: 'Głębokość', jednostka: 'cm', nazwa: n('glebokosc_cm') },
        { pole: 'waga_kg', etykieta: 'Waga', jednostka: 'kg', nazwa: n('waga_kg') },
      ],
    },
    vat: {
      pole: 'stawka_vat',
      rodzaj: 'lista',
      etykieta: 'Stawka VAT',
      opcje: [
        { wartosc: '23', nazwa: '23%' },
        { wartosc: '8', nazwa: '8%' },
      ],
      nazwa: n('stawka_vat'),
    },
    cena: { pole: 'cena_zl', rodzaj: 'cena', etykieta: 'Cena brutto', nazwa: n('cena_zl') },
  };
}

const odmowa = (kod, tekst, pole) => ({ kod, tekst, odnosniki: [], pole });

function wiersz(id, nazwa, bledy, dodatki = {}) {
  return {
    id,
    nazwa,
    bledy,
    ostrzezenia: [],
    zadanie: null,
    dostawa: null,
    allegro: { droga: null, kategoria: null, cena: null, ilosc: '1 szt.', prowizja: null },
    ...dodatki,
  };
}

function wierszeAdmina() {
  const a = deskryptory(12);
  const b = deskryptory(13);
  return [
    wiersz(12, 'Abażur lniany', [
      odmowa('parametr', 'Brak wymaganego parametru „Kolor abażuru”.', a.lista),
      odmowa('parametr', 'Brak wymaganego parametru „Moc żarówki”.', a.liczba),
      odmowa('parametr', 'Brak wymaganego parametru „Materiał”.', a.tekst),
      odmowa('kategoria', 'Karta nie ma kategorii Allegro.', a.kategoria),
      odmowa('nazwa', 'Nazwa ma 92 znaki — dozwolone 75.', a.nazwa),
      odmowa('zdjecia', 'Karta nie ma zdjęć.', null),
    ]),
    wiersz(13, 'Lampa stołowa', [
      odmowa('kategoria', 'Karta nie ma kategorii Allegro.', b.kategoria),
      odmowa('gtin', 'Kategoria wymaga EAN.', b.ean),
      odmowa('cennik', 'Brak wymiarów paczki.', b.wymiary),
      odmowa('vat', 'Brak stawki VAT.', b.vat),
      odmowa('cena', 'Karta nie ma ceny.', b.cena),
    ]),
  ];
}

function dane({ wiersze = wierszeAdmina(), poprawki = {}, rodzaj = 'allegro', ...reszta } = {}) {
  return {
    rodzaj,
    aktywacja: null,
    etykieta: 'Allegro · Pracownia Półcień',
    konto: 'allegro-polcien',
    ustawienia: { czynne: true },
    wskazowkaCennika: null,
    mozeAdres: () => true,
    ids: wiersze.map((w) => w.id),
    braki: [],
    uzupelnianie: null,
    zrodloIlosci: null,
    bledyCennikow: {},
    wpisaneCenniki: {},
    konfigurator: '/ustawienia/integracje/allegro',
    token: '1.podpis',
    zlotowki: (k) => `${k} zł`,
    zasob: (nazwa) => `/public/${nazwa}?v=1`,
    wiersze,
    poprawki:
      poprawki === null
        ? null
        : {
            mozeZapisac: true,
            srodowisko: 'sandbox',
            grupy: [],
            bledy: {},
            wpisane: {},
            komunikat: null,
            ...poprawki,
          },
    ...reszta,
  };
}

const renderuj = (d) => ejs.renderFile(widok, d);
const id = (html, nazwa) => html.match(new RegExp(`id="([^"]+)"[^>]*name="${nazwa}"`))?.[1];

/** Każdy `for` wskazuje istniejący element, a każde `id` jest jedno na stronie. */
function sprawdzIdIEtykiety(html) {
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  const powtorzone = ids.filter((x, i) => ids.indexOf(x) !== i);
  expect(powtorzone).toEqual([]);
  for (const [, cel] of html.matchAll(/\sfor="([^"]+)"/g)) expect(ids).toContain(cel);
  for (const [, opis] of html.matchAll(/aria-describedby="([^"]+)"/g))
    for (const cel of opis.split(/\s+/)) expect(ids).toContain(cel);
}

describe('podgląd Allegro — pola poprawek (administrator)', () => {
  it('rysuje pole właściwe dla każdego rodzaju odmowy, z etykietą i unikalnym id', async () => {
    const html = await renderuj(dane());
    sprawdzIdIEtykiety(html);

    // parametr słownikowy → lista z opcjami
    expect(html).toMatch(/<select id="[^"]+" name="poprawka_12__parametr:201"/);
    expect(html).toContain('<option value="201_1">kremowy</option>');
    expect(html).toContain('<option value="201_2">grafitowy</option>');
    // parametr liczbowy → pole z jednostką
    const idMocy = id(html, 'poprawka_12__parametr:202');
    expect(idMocy).toBeTruthy();
    expect(html).toMatch(new RegExp(`<label for="${idMocy}">Moc żarówki \\(W\\)</label>`));
    expect(html).toMatch(/name="poprawka_12__parametr:202"[^>]*inputmode="decimal"/);
    // parametr tekstowy
    expect(html).toMatch(/<input id="[^"]+" name="poprawka_12__parametr:203" type="text"/);
    // EAN — klawiatura cyfrowa
    expect(html).toMatch(/name="poprawka_13__ean"[^>]*inputmode="numeric"/);
    // wymiary i waga — zgrupowane, jednostka przy każdym polu, nie w legendzie
    expect(html).toContain('<legend>Wymiary paczki</legend>');
    expect(html).toMatch(
      new RegExp(`<label for="${id(html, 'poprawka_13__szerokosc_cm')}">Szerokość \\(cm\\)</label>`),
    );
    expect(html).toMatch(new RegExp(`<label for="${id(html, 'poprawka_13__waga_kg')}">Waga \\(kg\\)</label>`));
    for (const p of ['szerokosc_cm', 'wysokosc_cm', 'glebokosc_cm', 'waga_kg'])
      expect(html).toMatch(new RegExp(`name="poprawka_13__${p}"[^>]*inputmode="decimal"`));
    // VAT — lista stawek
    expect(html).toMatch(/<select id="[^"]+" name="poprawka_13__stawka_vat"/);
    expect(html).toContain('<option value="23">23%</option>');
    // cena w zł
    const idCeny = id(html, 'poprawka_13__cena_zl');
    expect(html).toMatch(new RegExp(`<label for="${idCeny}">Cena brutto \\(zł\\)</label>`));
    // odmowa bez pola — sam tekst, bez pola
    expect(html).toContain('Odmowa: Karta nie ma zdjęć.');
    expect(html).not.toContain('Poproś administratora');
  });

  it('nazwa: pole puste (puste = brak poprawki), obecna nazwa w podpowiedzi, licznik z obecnej (& liczy się jak 5), bez maxlength', async () => {
    const html = await renderuj(dane());
    const pole = html.match(/<input[^>]*name="poprawka_12__nazwa"[^>]*>/)[0];
    expect(pole).not.toContain('maxlength');
    // Nietknięte pole nie może wysłać obecnej, za długiej nazwy — zapis całościowy odrzuciłby wtedy wszystkie poprawki.
    expect(pole).toContain('value=""');
    expect(pole).not.toContain('Abażur lniany');
    const licznik = pole.match(/data-licznik-znakow="([^"]+)"/)[1];
    expect(pole).toMatch(new RegExp(`aria-describedby="[^"]*${licznik}`));
    const obecna = html.match(/<p class="podpowiedz" id="([^"]+)">Obecna: Abażur lniany &amp; kremowy[^<]*<\/p>/);
    expect(obecna).toBeTruthy();
    expect(pole).toMatch(new RegExp(`aria-describedby="[^"]*${obecna[1]}`));
    const dlugosc = [...NAZWA_DLUGA].length + 4;
    expect(html).toContain(
      `<span id="${licznik}" class="podpowiedz" aria-live="polite">${dlugosc} / 75 znaków (znak &amp; liczy się jak 5)</span>`,
    );
  });

  it('nazwa po odrzuceniu (400): wpisana nazwa w polu, licznik liczy wpisaną', async () => {
    const html = await renderuj(
      dane({
        poprawki: {
          bledy: { poprawka_12__nazwa: 'Nazwa za długa.' },
          wpisane: { poprawka_12__nazwa: 'Abażur & lampa' },
        },
      }),
    );
    const pole = html.match(/<input[^>]*name="poprawka_12__nazwa"[^>]*>/)[0];
    expect(pole).toContain('value="Abażur &amp; lampa"');
    expect(pole).toContain('aria-invalid="true"');
    expect(html).toMatch(/aria-live="polite">18 \/ 75 znaków/);
  });

  it('wyszukiwarka kategorii w każdym wierszu ma własne id, ukryte pole z nazwą poprawki i środowisko konta', async () => {
    const html = await renderuj(dane());
    const korzenie = [...html.matchAll(/<div class="[^"]*kat-szukaj-pole[^"]*" data-kat-allegro[^>]*>/g)].map(
      (m) => m[0],
    );
    expect(korzenie).toHaveLength(2);
    for (const k of korzenie) expect(k).toContain('data-srodowisko="sandbox"');
    expect(html).toMatch(/<input type="hidden" name="poprawka_12__kategoria" value="" data-kat-wartosc>/);
    expect(html).toMatch(/<input type="hidden" name="poprawka_13__kategoria" value="" data-kat-wartosc>/);
    const szukaj = [...html.matchAll(/<input id="([^"]+)" type="search" data-kat-szukaj/g)].map((m) => m[1]);
    expect(szukaj).toHaveLength(2);
    expect(new Set(szukaj).size).toBe(2);
    const listy = [...html.matchAll(/<ul id="([^"]+)" class="kat-lista"/g)].map((m) => m[1]);
    expect(new Set(listy).size).toBe(2);
    expect(html).toMatch(/role="combobox"[^>]*aria-controls="[^"]+"/);
    sprawdzIdIEtykiety(html);
    // komponent działa dzięki skryptowi modułu
    expect(html).toContain('<script type="module" src="/public/magazyn-karta.js?v=1"></script>');
  });

  it('jeden formularz: przycisk zapisu poprawek kieruje do podglądu, obok „Wystaw oferty”', async () => {
    const html = await renderuj(dane());
    expect(html.match(/<form /g)).toHaveLength(1);
    expect(html).toMatch(
      /<button class="btn" type="submit" formaction="\/magazyn\/oferty\/podglad">Zapisz poprawki i odśwież podgląd<\/button>/,
    );
    expect(html).toContain('Wystaw oferty (0)');
    expect(html).not.toContain('Zapisz cenniki i odśwież podgląd');
  });

  it('wspólne braki: blok nad listą w tym samym formularzu, jedno pole i lista kart', async () => {
    const d = deskryptory(0);
    const wspolne = { ...d.lista, nazwa: undefined };
    const grupy = [
      {
        klucz: 'parametr:77:201',
        etykieta: 'Kolor abażuru',
        tekst: 'Brak wymaganego parametru „Kolor abażuru”.',
        pole: wspolne,
        kartaIds: [12, 13],
        nazwa: 'wspolne__parametr:77:201',
        karty: [
          { id: 12, nazwa: 'Abażur lniany' },
          { id: 13, nazwa: 'Lampa stołowa' },
        ],
      },
    ];
    const html = await renderuj(dane({ poprawki: { grupy } }));
    sprawdzIdIEtykiety(html);
    const blok = html.indexOf('Wspólne braki');
    expect(blok).toBeGreaterThan(html.indexOf('<form '));
    expect(blok).toBeLessThan(html.indexOf('href="/magazyn/12"'));
    expect(html.match(/name="wspolne__parametr:77:201"/g)).toHaveLength(1);
    expect(html).toMatch(/<select id="[^"]+" name="wspolne__parametr:77:201"/);
    expect(html).toContain('Wpisze wartość na każdą z tych kart (2); pole w wierszu karty wygrywa');
    const czesc = html.slice(blok, html.indexOf('href="/magazyn/12"'));
    expect(czesc).toContain('Abażur lniany');
    expect(czesc).toContain('Lampa stołowa');
    expect(czesc).toContain('Brak wymaganego parametru „Kolor abażuru”.');
  });

  it('po odrzuceniu (400): błąd przy polu, aria-invalid, opis i wpisana wartość zostaje', async () => {
    const html = await renderuj(
      dane({
        poprawki: {
          bledy: {
            'poprawka_13__ean': 'EAN musi mieć 8 albo 13 cyfr.',
            'poprawka_12__parametr:201': 'Wybierz wartość z listy.',
            'poprawka_12__kategoria': 'Nie ma takiej kategorii.',
          },
          wpisane: {
            'poprawka_13__ean': '12345',
            'poprawka_12__parametr:201': '201_2',
            'poprawka_12__kategoria': '999',
            'poprawka_13__cena_zl': '49,90',
          },
        },
      }),
    );
    sprawdzIdIEtykiety(html);
    const ean = html.match(/<input[^>]*name="poprawka_13__ean"[^>]*>/)[0];
    expect(ean).toContain('value="12345"');
    expect(ean).toContain('aria-invalid="true"');
    const idBledu = ean
      .match(/aria-describedby="([^"]*)"/)[1]
      .split(' ')
      .find((x) => x.startsWith('blad-'));
    expect(html).toContain(`<p class="blad-pola pasek-blokada" id="${idBledu}">EAN musi mieć 8 albo 13 cyfr.</p>`);
    expect(html).toMatch(/name="poprawka_12__parametr:201"[^>]*aria-invalid="true"/);
    expect(html).toContain('<option value="201_2" selected>grafitowy</option>');
    expect(html).toMatch(/<input type="hidden" name="poprawka_12__kategoria" value="999" data-kat-wartosc>/);
    expect(html).toMatch(/type="search" data-kat-szukaj[^>]*value="999"/);
    expect(html).toContain('Nie ma takiej kategorii.');
    expect(html).toMatch(/name="poprawka_13__cena_zl"[^>]*value="49,90"/);
    // pole bez błędu nie jest oznaczone
    expect(html).not.toMatch(/name="poprawka_13__cena_zl"[^>]*aria-invalid/);
  });

  it('komunikat po zapisie jako status na górze', async () => {
    const html = await renderuj(dane({ poprawki: { komunikat: 'Zapisano poprawki — sprawdź podgląd i wystaw' } }));
    const status = html.indexOf(
      '<p class="pas-potwierdzenie" role="status">Zapisano poprawki — sprawdź podgląd i wystaw</p>',
    );
    expect(status).toBeGreaterThan(-1);
    expect(status).toBeLessThan(html.indexOf('<form '));
  });

  it('cennik w wierszu Allegro: lista cenników konta z nazwą cennik_<id> i przycisk zapisu bez pól poprawek', async () => {
    const cennikWiersza = {
      wybor: '',
      zKonta: 'Paczki małe',
      opcje: [
        { wartosc: 'c-1', nazwa: 'Paczki małe' },
        { wartosc: 'c-2', nazwa: 'Gabaryty' },
      ],
    };
    const html = await renderuj(
      dane({
        wiersze: [wiersz(12, 'Abażur lniany', [], { cennikWiersza })],
        poprawki: { bledy: { cennik_12: 'Nie ma takiego cennika na koncie.' }, wpisane: { cennik_12: 'c-9' } },
      }),
    );
    sprawdzIdIEtykiety(html);
    expect(html).toMatch(/<select id="cennik-12" name="cennik_12" class="oferta-cennik" aria-invalid="true"/);
    expect(html).toContain('<option value="c-2">Gabaryty</option>');
    expect(html).toContain('Nie ma takiego cennika na koncie.');
    expect(html).toContain('formaction="/magazyn/oferty/podglad">Zapisz poprawki i odśwież podgląd</button>');
    expect(html).toContain('Wystaw oferty (1)');
    // bez pól poprawek nie ma wyszukiwarki ani skryptu
    expect(html).not.toContain('data-kat-allegro');
    expect(html).not.toContain('magazyn-karta.js');
  });

  it('bez pól poprawek i cennika — brak przycisku zapisu', async () => {
    const html = await renderuj(dane({ wiersze: [wiersz(12, 'Abażur lniany', [])] }));
    expect(html).not.toContain('Zapisz poprawki');
    expect(html).toContain('Wystaw oferty (1)');
  });
});

describe('podgląd Allegro — użytkownik bez prawa zapisu', () => {
  it('nie dostaje pól ani przycisku zapisu poprawek, przy odmowie poprawialnej — prośba do administratora', async () => {
    // Trasa daje deskryptory tylko administratorowi; widok i tak nie może narysować pól, gdy zapis jest zabroniony.
    const wiersze = wierszeAdmina();
    wiersze[0].cennikWiersza = { wybor: '', zKonta: 'Paczki małe', opcje: [{ wartosc: 'c-1', nazwa: 'Paczki małe' }] };
    const d = deskryptory(0);
    const grupy = [
      {
        klucz: 'vat',
        etykieta: 'Stawka VAT',
        tekst: 'Brak stawki VAT.',
        pole: d.vat,
        kartaIds: [12, 13],
        nazwa: 'wspolne__vat',
        karty: [
          { id: 12, nazwa: 'Abażur lniany' },
          { id: 13, nazwa: 'Lampa stołowa' },
        ],
      },
    ];
    const html = await renderuj(dane({ wiersze, poprawki: { mozeZapisac: false, grupy } }));
    expect(html).not.toMatch(/name="(poprawka_|wspolne__|cennik_)/);
    expect(html).not.toContain('data-kat-allegro');
    expect(html).not.toContain('data-licznik-znakow');
    expect(html).not.toContain('Zapisz poprawki');
    expect(html).not.toContain('Wspólne braki');
    expect(html).not.toContain('magazyn-karta.js');
    expect(html).toContain('Odmowa: Brak stawki VAT. Poproś administratora o uzupełnienie.');
    // odmowa, której nie poprawi nikt na podglądzie — bez prośby
    expect(html).toContain('Odmowa: Karta nie ma zdjęć.</p>');
  });

  it('pole od trasy z odmową dla nie-admina (null) — prośba według kodu odmowy', async () => {
    const wiersze = [
      wiersz(12, 'Abażur lniany', [
        odmowa('gtin', 'Kategoria wymaga EAN.', null),
        { ...odmowa('cena', 'Cena konta poza zakresem.', null), powod: 'zakres' },
        { ...odmowa('cena', 'Karta nie ma ceny.', null), powod: 'cena-karty' },
      ]),
    ];
    const html = await renderuj(dane({ wiersze, poprawki: { mozeZapisac: false } }));
    expect(html).toContain('Odmowa: Kategoria wymaga EAN. Poproś administratora o uzupełnienie.');
    expect(html).toContain('Odmowa: Karta nie ma ceny. Poproś administratora o uzupełnienie.');
    expect(html).toContain('Odmowa: Cena konta poza zakresem.</p>');
  });

  it('cennik: „cennik-konta” nie prosi administratora (nie do poprawy na podglądzie), „brak-wymiarow” prosi', async () => {
    const wiersze = [
      wiersz(12, 'Abażur lniany', [
        { ...odmowa('cennik', 'Cennik z karty nie istnieje już na koncie.', null), powod: 'cennik-konta' },
        { ...odmowa('cennik', 'Brak wymiarów paczki.', null), powod: 'brak-wymiarow' },
      ]),
    ];
    const html = await renderuj(dane({ wiersze, poprawki: { mozeZapisac: false } }));
    expect(html).toContain('Odmowa: Cennik z karty nie istnieje już na koncie.</p>');
    expect(html).toContain('Odmowa: Brak wymiarów paczki. Poproś administratora o uzupełnienie.');
  });
});

describe('podgląd bez danych poprawek (ERLI i stare wywołania)', () => {
  for (const poprawki of [undefined, null]) {
    it(`renderuje się przy poprawki = ${poprawki}`, async () => {
      const d = dane({
        rodzaj: 'erli',
        wiersze: [
          wiersz(12, 'Abażur lniany', [], {
            cennikWiersza: { wybor: '', zKonta: 'brak', opcje: [{ wartosc: 'c-1', nazwa: 'Paczki małe' }] },
          }),
        ],
        poprawki: null,
      });
      if (poprawki === undefined) delete d.poprawki;
      const html = await renderuj(d);
      expect(html).toContain('name="cennik_12"');
      expect(html).toContain('Zapisz cenniki i odśwież podgląd');
      expect(html).not.toContain('Zapisz poprawki');
      expect(html).not.toContain('Wspólne braki');
    });
  }

  it('Allegro bez danych poprawek — bez pól i bez cennika w wierszu', async () => {
    const d = dane({
      wiersze: [wiersz(12, 'Abażur lniany', [odmowa('vat', 'Brak stawki VAT.', null)], { cennikWiersza: null })],
      poprawki: null,
    });
    delete d.poprawki;
    const html = await renderuj(d);
    expect(html).toContain('Odmowa: Brak stawki VAT.');
    expect(html).not.toContain('Zapisz poprawki');
  });
});
