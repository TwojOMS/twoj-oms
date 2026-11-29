import { grosze } from '../../../domena/kwoty.js';
import { dopasujRozmiar, opakujWynikMcp } from './przycinanie.js';
import {
  pozycjaProduktu,
  pozycjaSprzedazy,
  pozycjaStanu,
  pozycjaStatusu,
  pozycjaZamowienia,
  szczegolyProduktu,
  szczegolyZamowienia,
} from './wyniki.js';

export class NieznaneNarzedzie extends Error {}
export class ZleArgumenty extends Error {}

const tekst = { type: 'string' };
const calkowita = { type: 'integer' };
const bool = { type: 'boolean' };
const brak = { type: 'null' };
const nullable = ({ type, ...reszta }) => ({ type: [type, 'null'], ...reszta });
const tablica = (items) => ({ type: 'array', items });
const obiekt = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const opisStrony = (klucz, pozycja) => obiekt({ [klucz]: tablica(pozycja), nastepny: nullable(calkowita) });
const opisSzczegolow = (klucz, pola) => ({ type: 'object', oneOf: [obiekt(pola), obiekt({ [klucz]: brak })] });

const zamowienie = {
  id: calkowita,
  numer: tekst,
  kanal: tekst,
  status: tekst,
  utworzone_at: nullable({ ...tekst, format: 'date-time' }),
  suma_gr: calkowita,
  waluta: tekst,
};
const produkt = {
  id: calkowita,
  sku: nullable(tekst),
  nazwa: tekst,
  ean: nullable(tekst),
  cena_gr: nullable(calkowita),
  stawka_vat: nullable(tekst),
  kategoria: nullable(tekst),
  wycofana: bool,
};
const dzien = { ...tekst, pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$', maxLength: 10 };
const niepustyTekst = { ...tekst, pattern: '\\S' };
const id = { ...calkowita, minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const DOMYSLNE_ILE = 20;
const stronicowanie = {
  ile: { ...calkowita, minimum: 1, maximum: 50, default: DOMYSLNE_ILE },
  po: { ...id, minimum: 0 },
};
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const definicje = [
  {
    name: 'zamowienia_lista',
    title: 'Lista zamówień',
    description:
      'Użyj, aby znaleźć zamówienia według statusu, kanału, numeru, opłacenia lub daty. Przykład „Które zamówienia nadal czekają na zapłatę?”',
    zakres: 'zamowienia:odczyt',
    inputSchema: obiekt(
      {
        status: niepustyTekst,
        kanal: niepustyTekst,
        numer: niepustyTekst,
        oplacone: { ...tekst, enum: ['tak', 'nie'] },
        od: dzien,
        do: dzien,
        ...stronicowanie,
      },
      [],
    ),
    outputSchema: opisStrony('zamowienia', obiekt({ ...zamowienie, oplacone: bool })),
    lista: 'zamowienia',
    pobierz: pobierzStrone('/zamowienia', 'zamowienia', pozycjaZamowienia),
  },
  {
    name: 'zamowienie',
    title: 'Szczegóły zamówienia',
    description:
      'Użyj, aby sprawdzić pozycje, płatność lub wysyłkę jednego zamówienia. Podaj ID albo numer i kanał. Przykład „Czy wysłano zamówienie Z-7 ze sklepu demo?”',
    zakres: 'zamowienia:odczyt',
    inputSchema: {
      ...obiekt({ id, numer: niepustyTekst, kanal: niepustyTekst }, []),
      oneOf: [
        { required: ['id'], maxProperties: 1 },
        { required: ['numer', 'kanal'], maxProperties: 2 },
      ],
    },
    outputSchema: opisSzczegolow('zamowienie', {
      ...zamowienie,
      pozycje: tablica(
        obiekt({
          nazwa: tekst,
          sku: nullable(tekst),
          ilosc: { type: 'number' },
          cena_brutto_gr: calkowita,
          stawka_vat: nullable(tekst),
        }),
      ),
      dostawa: nullable(obiekt({ metoda: nullable(tekst) })),
      platnosc: nullable(obiekt({ metoda: nullable(tekst), oplacone: bool })),
      faktura_chce: bool,
      wysylka: obiekt({ wyslane: bool, wyslane_at: nullable(tekst), anulowane: bool }),
    }),
    pobierz: pobierzZamowienie,
  },
  {
    name: 'statusy',
    title: 'Statusy zamówień',
    description: 'Użyj, aby poznać nazwy i klucze statusów zamówień. Przykład „Jakie statusy zamówień są dostępne?”',
    zakres: 'zamowienia:odczyt',
    inputSchema: obiekt({}),
    outputSchema: obiekt({ statusy: tablica(obiekt({ klucz: tekst, nazwa: tekst, wlasny: bool })) }),
    lista: 'statusy',
    pobierz: async (get) => ({ statusy: (await get('/statusy')).statusy.map(pozycjaStatusu) }),
  },
  {
    name: 'produkty',
    title: 'Lista produktów',
    description:
      'Użyj, aby wyszukać produkty po nazwie, SKU lub EAN albo przefiltrować katalog. Przykład „Jakie lampy z mosiądzu mamy w katalogu?”',
    zakres: 'produkty:odczyt',
    inputSchema: obiekt(
      {
        szukaj: { ...tekst, minLength: 2, maxLength: 100 },
        sku: tekst,
        kategoria: tekst,
        wycofane: { ...tekst, enum: ['tak', 'nie', 'wszystkie'] },
        zmienione_od: {
          ...tekst,
          pattern:
            '^[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt][0-9]{2}:[0-9]{2}:[0-9]{2}(?:\\.[0-9]+)?(?:[Zz]|[+-][0-9]{2}:[0-9]{2})$',
        },
        ...stronicowanie,
      },
      [],
    ),
    outputSchema: opisStrony('produkty', obiekt(produkt)),
    lista: 'produkty',
    pobierz: pobierzStrone('/produkty', 'produkty', pozycjaProduktu),
  },
  {
    name: 'produkt',
    title: 'Szczegóły produktu',
    description:
      'Użyj, aby sprawdzić opis, wymiary, cenę lub oferty sklepowe produktu o podanym ID. Przykład „Jakie wymiary ma produkt o ID 7?”',
    zakres: 'produkty:odczyt',
    inputSchema: obiekt({ id }),
    outputSchema: opisSzczegolow('produkt', {
      ...produkt,
      opis: nullable(tekst),
      wymiary: obiekt({
        szerokosc_mm: nullable(calkowita),
        wysokosc_mm: nullable(calkowita),
        glebokosc_mm: nullable(calkowita),
      }),
      waga_g: nullable(calkowita),
      utworzony_at: nullable({ ...tekst, format: 'date-time' }),
      zmieniony_at: nullable({ ...tekst, format: 'date-time' }),
      w_sklepach: tablica(
        obiekt({
          kanal: tekst,
          id_w_sklepie: tekst,
          nazwa: tekst,
          cena_gr: nullable(calkowita),
          dostepna_w_sklepie: bool,
          zdjecia: tablica({ ...tekst, format: 'uri' }),
        }),
      ),
    }),
    pobierz: async (get, { id }) => szczegolyProduktu(await get(`/produkty/${encodeURIComponent(id)}`)),
  },
  {
    name: 'stany',
    title: 'Stany magazynowe',
    description:
      'Użyj, aby sprawdzić stan jednego SKU lub znaleźć produkty poniżej podanego progu. Przykład „Których produktów mamy w magazynie mniej niż 5 sztuk?”',
    zakres: 'stany:odczyt',
    inputSchema: obiekt(
      {
        sku: tekst,
        ponizej: { ...calkowita, minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER },
        ...stronicowanie,
      },
      [],
    ),
    outputSchema: opisStrony(
      'pozycje',
      obiekt({ karta_id: calkowita, sku: nullable(tekst), stan: calkowita, od: tekst }),
    ),
    lista: 'pozycje',
    pobierz: pobierzStrone('/stany', 'pozycje', pozycjaStanu),
  },
  {
    name: 'sprzedaz',
    title: 'Sprzedaż w okresie',
    description:
      'Użyj, aby sprawdzić sumy brutto i liczbę zamówień osobno dla każdej waluty w okresie do 92 dni włącznie. Przykład „Ile wyniosła sprzedaż w zeszłym tygodniu?”',
    zakres: 'sprzedaz:odczyt',
    inputSchema: obiekt({ od: dzien, do: dzien }),
    outputSchema: obiekt({
      zamowienia: tablica(
        obiekt({ numer: tekst, kanal: tekst, kwotaBrutto: tekst, waluta: tekst, dataZlozenia: tekst, dzien: tekst }),
      ),
      sumy: tablica(
        obiekt({
          waluta: tekst,
          suma_gr: { ...calkowita, description: 'Suma brutto w setnych częściach wskazanej waluty.' },
          liczba: { ...calkowita, description: 'Liczba zamówień w tej walucie.' },
        }),
      ),
      liczba: { ...calkowita, description: 'Łączna liczba zamówień we wszystkich walutach.' },
    }),
    lista: 'zamowienia',
    pobierz: pobierzSprzedaz,
  },
];

export const NARZEDZIA = definicje.map(({ pobierz, lista, ...opis }) => ({ ...opis, annotations }));

export function narzedziaDlaZakresow(zakresy) {
  return NARZEDZIA.filter(({ zakres }) => zakresy.has(zakres)).map(({ zakres, ...opis }) => opis);
}

function opisDozwolonejWartosci({ enum: dozwolone, format, pattern, minimum, maximum, minLength, maxLength }) {
  if (dozwolone) return ` — dozwolone: ${dozwolone.join(', ')}`;
  if (format === 'date' || pattern === dzien.pattern) return ' — oczekiwany format RRRR-MM-DD';

  const maMinimum = minimum !== undefined && minimum !== Number.MIN_SAFE_INTEGER;
  const maMaksimum = maximum !== undefined && maximum !== Number.MAX_SAFE_INTEGER;
  if (maMinimum && maMaksimum) return ` — dozwolone ${minimum}–${maximum}`;
  if (maMinimum) return ` — dozwolona liczba od ${minimum}`;
  if (maMaksimum) return ` — dozwolona liczba do ${maximum}`;

  if (minLength !== undefined && maxLength !== undefined) return ` — dozwolone ${minLength}–${maxLength} znaków`;
  if (minLength !== undefined) return ` — minimalna długość to ${minLength}`;
  if (maxLength !== undefined) return ` — maksymalna długość to ${maxLength}`;
  return '';
}

function walidujArgumenty(argumenty, schemat) {
  if (!argumenty || typeof argumenty !== 'object' || Array.isArray(argumenty)) {
    throw new ZleArgumenty('Pole argumenty musi być obiektem.');
  }
  for (const pole of schemat.required) {
    if (!Object.hasOwn(argumenty, pole)) throw new ZleArgumenty(`Brakuje pola „${pole}”.`);
  }
  for (const [pole, wartosc] of Object.entries(argumenty)) {
    if (schemat.additionalProperties === false && !Object.hasOwn(schemat.properties, pole)) {
      throw new ZleArgumenty(`Nieznane pole „${pole}”.`);
    }
    const opisPola = schemat.properties[pole];
    const { type, enum: dozwolone, pattern, minimum, maximum, minLength, maxLength } = opisPola;
    const poprawnyTyp = type === 'integer' ? Number.isSafeInteger(wartosc) : typeof wartosc === type;
    if (!poprawnyTyp) throw new ZleArgumenty(`Nieprawidłowy typ pola „${pole}”.`);
    const dlugosc = type === 'string' ? [...wartosc].length : undefined;
    if (
      (dozwolone && !dozwolone.includes(wartosc)) ||
      (pattern && !new RegExp(pattern, 'u').test(wartosc)) ||
      wartosc < minimum ||
      wartosc > maximum ||
      dlugosc < minLength ||
      dlugosc > maxLength
    ) {
      throw new ZleArgumenty(`Nieprawidłowa wartość pola „${pole}”${opisDozwolonejWartosci(opisPola)}.`);
    }
  }
}

function walidujWyborZamowienia(argumenty) {
  if (Object.hasOwn(argumenty, 'id')) {
    if (Object.keys(argumenty).length === 1) return;
    throw new ZleArgumenty('Podaj pole „id” albo pola „numer” i „kanal”.');
  }
  for (const pole of ['numer', 'kanal']) {
    if (!Object.hasOwn(argumenty, pole)) throw new ZleArgumenty(`Brakuje pola „${pole}”, wymaganego bez pola „id”.`);
  }
}

function czasDnia(argumenty, pole) {
  const dzien = argumenty[pole];
  const data = new Date(`${dzien}T00:00:00Z`);
  if (!Number.isFinite(data.getTime()) || data.toISOString().slice(0, 10) !== dzien) {
    throw new ZleArgumenty(`Pole „${pole}” musi wskazywać istniejący dzień.`);
  }
  return data.getTime();
}

function walidujOkresSprzedazy(argumenty) {
  const roznicaDni = (czasDnia(argumenty, 'do') - czasDnia(argumenty, 'od')) / 86_400_000;
  if (roznicaDni < 0) throw new ZleArgumenty('Pole „do” musi wskazywać dzień od pola „od” wzwyż.');
  if (roznicaDni >= 92) throw new ZleArgumenty('Pola „od” i „do” mogą obejmować najwyżej 92 dni.');
}

class BladOdpowiedziApi extends Error {
  constructor(status, powod) {
    super(powod);
    this.status = status;
  }
}

function odczytApi(app, req) {
  return async (sciezka, query = {}) => {
    const pary = Object.entries(query).map(
      ([pole, wartosc]) => `${encodeURIComponent(pole)}=${encodeURIComponent(wartosc)}`,
    );
    const odpowiedz = await app.inject({
      method: 'GET',
      url: `/api/v1${sciezka}${pary.length ? `?${pary.join('&')}` : ''}`,
      headers: { authorization: req.headers.authorization },
      remoteAddress: req.ip,
    });
    const status = odpowiedz.statusCode;
    if (status >= 200 && status < 300) return odpowiedz.json();
    if (status >= 400 && status < 500) {
      const { powod, blad } = odpowiedz.json();
      throw new BladOdpowiedziApi(status, powod ?? blad ?? 'Żądanie zostało odrzucone przez OMS.');
    }
    throw new Error();
  };
}

function pobierzStrone(sciezka, lista, mapuj) {
  return async (get, argumenty, ile) => {
    const { pozycje, nastepny } = await get(sciezka, { ...argumenty, ile });
    return { [lista]: pozycje.map(mapuj), nastepny };
  };
}

async function pobierzZamowienie(get, { id, numer, kanal }) {
  if (id === undefined) {
    const trafienie = await get(`/zamowienia/po-numerze/${encodeURIComponent(numer)}`, { sklep: kanal });
    id = trafienie.id;
  }
  const sciezka = `/zamowienia/${encodeURIComponent(id)}`;
  const zamowienie = await get(sciezka);
  const wysylka = await get(`${sciezka}/stan-wysylki`);
  return szczegolyZamowienia(zamowienie, wysylka);
}

async function pobierzSprzedaz(get, argumenty) {
  const zamowienia = (await get('/sprzedaz', argumenty)).zamowienia.map(pozycjaSprzedazy);
  const wedlugWaluty = new Map();
  for (const { kwotaBrutto, waluta } of zamowienia) {
    const suma = wedlugWaluty.get(waluta) ?? { waluta, suma_gr: 0, liczba: 0 };
    const kwota = grosze(kwotaBrutto, 'sprzedaż');
    const suma_gr = suma.suma_gr + kwota;
    if (!Number.isSafeInteger(kwota) || !Number.isSafeInteger(suma_gr)) throw new RangeError();
    wedlugWaluty.set(waluta, { waluta, suma_gr, liczba: suma.liczba + 1 });
  }
  const sumy = [...wedlugWaluty.values()].sort((a, b) => a.waluta.localeCompare(b.waluta));
  return { zamowienia, sumy, liczba: zamowienia.length };
}

function sukces(structuredContent, pozycji) {
  return {
    wynik: opakujWynikMcp(structuredContent),
    rodzaj: 'OK',
    pozycji,
  };
}

function bladNarzedzia(text, rodzaj = 'BLAD') {
  return { wynik: { isError: true, content: [{ type: 'text', text }] }, rodzaj, pozycji: 0 };
}

export async function wywolajNarzedzie({ app, req, nazwa, argumenty = {} }) {
  const definicja = definicje.find(({ name }) => name === nazwa);
  if (!definicja || !req.kluczApi.zakresy.has(definicja.zakres)) {
    throw new NieznaneNarzedzie(`Nieznane narzędzie: ${nazwa}`);
  }
  const { inputSchema, lista, pobierz } = definicja;
  walidujArgumenty(argumenty, inputSchema);
  if (nazwa === 'zamowienie') walidujWyborZamowienia(argumenty);
  if (nazwa === 'sprzedaz') walidujOkresSprzedazy(argumenty);

  const get = odczytApi(app, req);
  const ile = inputSchema.properties.ile ? (argumenty.ile ?? DOMYSLNE_ILE) : undefined;
  try {
    const pobierzWynik = (limit) => pobierz(get, argumenty, limit);
    const { wynik, zaDuzy } = await dopasujRozmiar({ ile, pobierz: pobierzWynik });
    if (zaDuzy) {
      const { od, do: doDnia } = inputSchema.properties;
      const komunikat =
        od && doDnia
          ? 'Wynik za duży — zawęź zapytanie, podając krótszy okres.'
          : 'Wynik przekracza limit odpowiedzi. Sprawdź dane w panelu OMS.';
      return bladNarzedzia(komunikat, 'ZA_DUZY');
    }
    return sukces(wynik, lista ? wynik[lista].length : 1);
  } catch (error) {
    if (error instanceof BladOdpowiedziApi) {
      if (error.status === 404 && (nazwa === 'zamowienie' || nazwa === 'produkt')) return sukces({ [nazwa]: null }, 0);
      return bladNarzedzia(error.message);
    }
    app.log.warn(error?.constructor?.name ?? 'Error');
    return bladNarzedzia('Błąd serwera OMS.');
  }
}
