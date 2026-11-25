import { createServer } from 'node:http';
import { USTAWIENIA_WOO_DEMO } from '../../../scripts/demo-dane-firma.mjs';
import { katalogWoo } from '../../../scripts/demo-dane-katalog.mjs';
import { bladOperatora } from '../../../src/domena/bledy.js';

const auth = 'Basic ' + Buffer.from('ck_test_polcien:cs_test_polcien').toString('base64');
const strefy = [
  { id: 1, name: 'Kraj' },
  { id: 2, name: 'Europa' },
  { id: 0, name: 'Pozostałe lokalizacje' },
];
const metody = {
  1: [{ instance_id: 3, title: 'Przesyłka', method_id: 'flat_rate', enabled: true }],
  2: [{ instance_id: 5, title: 'Odbiór osobisty', method_id: 'local_pickup', enabled: true }],
  0: [{ instance_id: 7, title: 'Dostawa pozostała', method_id: 'flexible_shipping', enabled: true }],
};
const bramki = [
  { id: 'cod', title: 'Płatność przy odbiorze', method_title: 'Pobranie', enabled: true },
  { id: 'bacs', title: 'Przelew bankowy', method_title: 'Przelew', enabled: true },
  { id: 'polcien_raty', title: 'Raty Półcień', method_title: 'Raty', enabled: false },
].map((b) => ({ ...b, settings: { api_key: { value: 'sekret_bramki_polcien' } } }));
const zamowienia = [1, 2, 3].map((id) => ({
  id,
  status: 'processing',
  billing: { company: 'Pracownia Półcień' },
  total: '100.00',
  payment_method: ['cod', 'bacs', ''][id - 1],
  shipping_lines: [{ instance_id: [3, 3, 5][id - 1] }],
}));

const marki = [
  { id: 1, name: 'Lumenka', slug: 'lumenka' },
  { id: 2, name: 'Półcień', slug: 'polcien' },
];
const jednostki = ['woocommerce_weight_unit', 'woocommerce_dimension_unit'].map((id) => ({
  id,
  value: USTAWIENIA_WOO_DEMO[id],
}));

export function markiWooDemo() {
  return structuredClone(marki);
}

export function produktWooDemo(produkt, { wariant = false } = {}) {
  const wynik = { weight: '', dimensions: { length: '', width: '', height: '' }, ...produkt };
  if (wariant) return wynik;
  wynik.brands = [];
  // Porównanie czyta sklep na żywo. Karty demo zachowują wartości z chwili importu.
  switch (produkt.sku) {
    case 'LMP-STO-001':
      wynik.brands = [{ ...marki[1] }];
      break;
    case 'LMP-STO-002':
      wynik.weight = '1.5';
      break;
    case 'LMP-STO-003':
      wynik.dimensions = { ...wynik.dimensions, length: '40' };
      break;
    case 'LMP-STO-004':
      wynik.brands = [{ ...marki[0] }];
      break;
    case 'LMP-STO-005':
      wynik.sku = '';
      break;
  }
  return wynik;
}

export function polaZapisuWoo({ brands, ...pola }, { wariant = false } = {}) {
  if (brands === undefined) return pola;
  const wybrane = Array.isArray(brands) ? brands.map((marka) => marki.find((m) => m.id === marka?.id)) : [undefined];
  if (wybrane.some((m) => !m)) {
    throw bladOperatora('Wybrana marka nie istnieje w sklepie.', {
      status: 400,
      code: 'woocommerce_rest_invalid_term',
    });
  }
  // Woo trzyma marki na rodzicu. Wariant może zmieniać własny SKU i pomiary.
  return wariant ? pola : { ...pola, brands: structuredClone(wybrane) };
}

export function createAtrapaWooHttp({ tryb, przekierowanie } = {}) {
  const { produkty, warianty } = katalogWoo();
  const zasoby = new Map(produkty.map((p) => [`/products/${p.id}`, produktWooDemo(p)]));
  for (const [rodzic, lista] of warianty) {
    for (const w of lista) zasoby.set(`/products/${rodzic}/variations/${w.id}`, produktWooDemo(w, { wariant: true }));
  }
  return createServer(async (req, res) => {
    const odpowiedz = (status, dane, headers) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(dane));
    };
    if (Number(tryb) === 301) {
      res.writeHead(301, { Location: przekierowanie || 'http://127.0.0.1:1/' });
      res.end();
      return;
    }
    if (Number(tryb) === 401 || req.headers.authorization !== auth)
      return odpowiedz(401, { message: 'Niepoprawne klucze' });
    if (Number(tryb) === 404) return odpowiedz(404, { message: 'Brak API' });
    const url = new URL(req.url, 'http://127.0.0.1');
    const prefix = '/wp-json/wc/v3';
    const sciezka = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : '';
    if (req.method === 'PUT' && /^\/products\/\d+(\/variations\/\d+)?$/.test(sciezka)) {
      if (!zasoby.has(sciezka)) return odpowiedz(404, { message: 'Brak zasobu' });
      try {
        const fragmenty = [];
        for await (const fragment of req) fragmenty.push(fragment);
        const dane = JSON.parse(Buffer.concat(fragmenty).toString('utf8'));
        if (!dane || typeof dane !== 'object' || Array.isArray(dane)) {
          return odpowiedz(400, { message: 'Oczekiwano obiektu JSON' });
        }
        const pola = Object.fromEntries(
          Object.entries(dane).filter(([klucz]) => ['sku', 'weight', 'dimensions', 'brands'].includes(klucz)),
        );
        const wynik = {
          ...zasoby.get(sciezka),
          ...polaZapisuWoo(pola, { wariant: sciezka.includes('/variations/') }),
        };
        zasoby.set(sciezka, wynik);
        return odpowiedz(200, wynik);
      } catch (e) {
        if (e.code === 'woocommerce_rest_invalid_term') {
          return odpowiedz(e.status, { code: e.code, message: e.message, data: { status: e.status } });
        }
        return odpowiedz(400, { message: 'Niepoprawne dane produktu' });
      }
    }
    if (req.method !== 'GET') return odpowiedz(405, { message: 'Niedozwolona metoda' });
    if (zasoby.has(sciezka)) return odpowiedz(200, zasoby.get(sciezka));
    if (sciezka === '/products/brands') {
      const page = Math.max(1, Number.parseInt(url.searchParams.get('page'), 10) || 1);
      const perPage = Math.max(1, Number.parseInt(url.searchParams.get('per_page'), 10) || 10);
      const od = (page - 1) * perPage;
      return odpowiedz(200, marki.slice(od, od + perPage), { 'X-WP-TotalPages': Math.ceil(marki.length / perPage) });
    }
    if (sciezka === '/settings/products') return odpowiedz(200, jednostki);
    const jednostka = jednostki.find(({ id }) => sciezka === `/settings/products/${id}`);
    if (jednostka) return odpowiedz(200, jednostka);
    if (url.pathname === `${prefix}/settings/general/woocommerce_calc_taxes`) {
      return odpowiedz(200, { id: 'woocommerce_calc_taxes', value: 'no' });
    }
    if (url.pathname === `${prefix}/settings/tax/woocommerce_prices_include_tax`) {
      return odpowiedz(200, { id: 'woocommerce_prices_include_tax', value: 'no' });
    }
    if (url.pathname === `${prefix}/payment_gateways`) {
      return tryb === 'bramki403' ? odpowiedz(403, { message: 'Brak dostępu' }) : odpowiedz(200, bramki);
    }
    if (url.pathname === `${prefix}/orders`) {
      const limit = Number(url.searchParams.get('per_page')) || zamowienia.length;
      return odpowiedz(200, zamowienia.slice(0, Math.max(0, limit)));
    }
    if (url.pathname === `${prefix}/shipping/zones`) return odpowiedz(200, strefy);
    const dopasowanie = /^\/wp-json\/wc\/v3\/shipping\/zones\/(\d+)\/methods$/.exec(url.pathname);
    if (dopasowanie && metody[dopasowanie[1]]) return odpowiedz(200, metody[dopasowanie[1]]);
    return odpowiedz(404, { message: 'Brak zasobu' });
  });
}
