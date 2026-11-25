import { describe, it, expect, afterEach } from 'vitest';
import { createAtrapaWooHttp } from '../../deploy/proba/atrapy/woo-http.mjs';
import { createWooClient } from '../../src/oms/woo/client.js';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { katalogWoo } from '../../scripts/demo-dane-katalog.mjs';

let serwer;
afterEach(async () => {
  if (serwer) await new Promise((resolve) => serwer.close(resolve));
  serwer = null;
});
const auth = 'Basic ' + Buffer.from('ck_test_polcien:cs_test_polcien').toString('base64');
async function start(opcje = {}) {
  serwer = createAtrapaWooHttp(opcje);
  await new Promise((resolve, reject) => {
    serwer.once('error', reject);
    serwer.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${serwer.address().port}/wp-json/wc/v3`;
}

function zapytaj(serwer, sciezka, metoda = 'GET', cialo) {
  const req = Readable.from(cialo === undefined ? [] : [Buffer.from(JSON.stringify(cialo))]);
  Object.assign(req, { method: metoda, url: '/wp-json/wc/v3' + sciezka, headers: { authorization: auth } });
  return new Promise((resolve) => {
    const res = {
      writeHead(status, headers) {
        this.status = status;
        this.headers = headers;
      },
      end(body) {
        resolve({ status: this.status, headers: new Headers(this.headers), dane: JSON.parse(body) });
      },
    };
    serwer.emit('request', req, res);
  });
}

describe('katalog atrapy HTTP Woo', () => {
  const katalog = katalogWoo('polcien');
  const produkt = katalog.produkty.find((p) => p.sku === 'LMP-STO-001');
  const [[rodzic, [wariant]]] = katalog.warianty;
  const produktUrl = `/products/${produkt.id}`;
  const wariantUrl = `/products/${rodzic}/variations/${wariant.id}`;
  const lumenka = { id: 1, name: 'Lumenka', slug: 'lumenka' };
  const polcien = { id: 2, name: 'Półcień', slug: 'polcien' };

  it('oddaje produkt z marką i wariant z wagą i wymiarami', async () => {
    const atrapa = createAtrapaWooHttp();
    expect(await zapytaj(atrapa, produktUrl)).toMatchObject({
      status: 200,
      dane: {
        id: produkt.id,
        sku: produkt.sku,
        weight: produkt.weight,
        dimensions: produkt.dimensions,
        brands: [polcien],
      },
    });
    const w = await zapytaj(atrapa, wariantUrl);
    expect(w).toMatchObject({
      status: 200,
      dane: { id: wariant.id, sku: wariant.sku, weight: wariant.weight, dimensions: wariant.dimensions },
    });
    expect(w.dane).not.toHaveProperty('brands');
    expect((await zapytaj(atrapa, `/products/${produkt.id}/variations/${wariant.id}`)).status).toBe(404);
  });

  it('stronuje słownik dwóch marek', async () => {
    const atrapa = createAtrapaWooHttp();
    for (const [page, marki] of [
      [1, [lumenka]],
      [2, [polcien]],
      [3, []],
    ]) {
      const odp = await zapytaj(atrapa, `/products/brands?page=${page}&per_page=1`);
      expect(odp).toMatchObject({ status: 200, dane: marki });
      expect(odp.headers.get('X-WP-TotalPages')).toBe('2');
    }
    expect(await zapytaj(atrapa, '/products/brands')).toMatchObject({ status: 200, dane: [lumenka, polcien] });
  });

  it('udostępnia jednostki na liście i przez odczyt pojedynczego ustawienia', async () => {
    const atrapa = createAtrapaWooHttp();
    const ustawienia = [
      { id: 'woocommerce_weight_unit', value: 'kg' },
      { id: 'woocommerce_dimension_unit', value: 'cm' },
    ];
    expect(await zapytaj(atrapa, '/settings/products')).toMatchObject({
      status: 200,
      dane: expect.arrayContaining(ustawienia),
    });
    for (const ustawienie of ustawienia) {
      expect(await zapytaj(atrapa, `/settings/products/${ustawienie.id}`)).toMatchObject({
        status: 200,
        dane: ustawienie,
      });
    }
  });

  it('zapamiętuje częściowy PUT produktu i PUT wariantu w instancji sklepu', async () => {
    const atrapa = createAtrapaWooHttp();
    const pola = { sku: 'LMP-ORBI-01', weight: '3.5', dimensions: { length: '30', width: '20', height: '10' } };
    expect(await zapytaj(atrapa, produktUrl, 'PUT', { ...pola, brands: [{ id: lumenka.id }] })).toMatchObject({
      status: 200,
      dane: { ...pola, brands: [lumenka] },
    });
    expect(await zapytaj(atrapa, produktUrl, 'PUT', { weight: '4.2' })).toMatchObject({ status: 200 });
    expect(await zapytaj(atrapa, produktUrl)).toMatchObject({
      status: 200,
      dane: { ...pola, weight: '4.2', brands: [lumenka] },
    });
    const zapisWariantu = await zapytaj(atrapa, wariantUrl, 'PUT', { ...pola, brands: [{ id: polcien.id }] });
    expect(zapisWariantu).toMatchObject({ status: 200, dane: pola });
    expect(zapisWariantu.dane).not.toHaveProperty('brands');
    expect((await zapytaj(atrapa, wariantUrl)).dane).toEqual(zapisWariantu.dane);
    expect((await zapytaj(atrapa, produktUrl)).dane.brands).toEqual([lumenka]);
    expect((await zapytaj(createAtrapaWooHttp(), produktUrl)).dane.sku).toBe(produkt.sku);
  });

  it('odrzuca nieznaną markę przed zmianą któregokolwiek pola', async () => {
    const atrapa = createAtrapaWooHttp();
    const przed = await zapytaj(atrapa, produktUrl);
    const pola = { weight: '2.3', brands: [{ id: lumenka.id }, { id: 999 }] };
    expect(await zapytaj(atrapa, produktUrl, 'PUT', pola)).toMatchObject({
      status: 400,
      dane: { code: 'woocommerce_rest_invalid_term', message: expect.any(String), data: { status: 400 } },
    });
    expect(await zapytaj(atrapa, produktUrl)).toEqual(przed);
  });
});

describe('atrapa HTTP Woo', () => {
  it('Półcień udostępnia ustawienia sklepu bez naliczania podatków', async () => {
    const url = await start();
    const client = createWooClient({
      baseUrl: url.replace('/wp-json/wc/v3', ''),
      ck: 'ck_test_polcien',
      cs: 'cs_test_polcien',
    });
    expect(await client.ustawienieSklepu('woocommerce_calc_taxes', 'general')).toBe('no');
    expect(await client.ustawienieSklepu('woocommerce_prices_include_tax', 'tax')).toBe('no');
  });
  it('wymaga kluczy i udostępnia zamówienia oraz strefy i metody', async () => {
    const url = await start();
    expect((await fetch(`${url}/orders`)).status).toBe(401);
    const get = async (path) => (await fetch(url + path, { headers: { Authorization: auth } })).json();
    expect(await get('/orders?per_page=1')).toHaveLength(1);
    expect(await get('/orders')).toHaveLength(3);
    expect((await get('/shipping/zones')).map((x) => x.id)).toEqual([1, 2, 0]);
    for (const [id, instance] of [
      [1, 3],
      [2, 5],
      [0, 7],
    ])
      expect((await get(`/shipping/zones/${id}/methods`))[0].instance_id).toBe(instance);
  });
  it('udostępnia bramki mimo _fields i zamówienia z płatnością oraz wysyłką', async () => {
    const url = await start();
    const get = async (path) => (await fetch(url + path, { headers: { Authorization: auth } })).json();
    const bramki = await get('/payment_gateways?_fields=id');
    expect(bramki.map(({ id, title, enabled }) => ({ id, title, enabled }))).toEqual([
      { id: 'cod', title: 'Płatność przy odbiorze', enabled: true },
      { id: 'bacs', title: 'Przelew bankowy', enabled: true },
      { id: 'polcien_raty', title: 'Raty Półcień', enabled: false },
    ]);
    expect(bramki.every((b) => b.settings.api_key.value === 'sekret_bramki_polcien')).toBe(true);
    const client = createWooClient({
      baseUrl: url.replace('/wp-json/wc/v3', ''),
      ck: 'ck_test_polcien',
      cs: 'cs_test_polcien',
    });
    const wynik = await client.pobierzBramkiPlatnosci();
    expect(wynik.map((b) => b.id)).toEqual(['cod', 'bacs', 'polcien_raty']);
    expect(JSON.stringify(wynik)).not.toContain('sekret_bramki_polcien');
    const zamowienia = await get('/orders');
    expect(zamowienia.map((z) => z.payment_method)).toEqual(['cod', 'bacs', '']);
    expect(zamowienia.map((z) => z.shipping_lines[0].instance_id)).toEqual([3, 3, 5]);
    expect(zamowienia.every((z) => typeof z.total === 'string')).toBe(true);
  });
  it('tryb bramki403 odmawia tylko bramek', async () => {
    const url = await start({ tryb: 'bramki403' });
    const get = (path) => fetch(url + path, { headers: { Authorization: auth } });
    expect((await get('/payment_gateways')).status).toBe(403);
    expect((await get('/orders')).status).toBe(200);
  });
  it.each([401, 404, 301])('obsługuje tryb %i', async (tryb) => {
    const url = await start({ tryb, przekierowanie: 'http://127.0.0.1:1234/' });
    const r = await fetch(`${url}/orders`, { headers: { Authorization: auth }, redirect: 'manual' });
    expect(r.status).toBe(tryb);
  });
  it('klient nie przekazuje kluczy do serwera przekierowania na innym porcie', async () => {
    let naglowek;
    const cel = createServer((req, res) => {
      naglowek = req.headers.authorization;
      res.writeHead(200);
      res.end('[]');
    });
    await new Promise((resolve, reject) => {
      cel.once('error', reject);
      cel.listen(0, '127.0.0.1', resolve);
    });
    try {
      const url = await start({ tryb: 301, przekierowanie: `http://127.0.0.1:${cel.address().port}/` });
      const client = createWooClient({
        baseUrl: url.replace('/wp-json/wc/v3', ''),
        ck: 'ck_test_polcien',
        cs: 'cs_test_polcien',
      });
      expect(await client.sprawdzPolaczenie()).toEqual({ ok: false, powod: 'przekierowanie', status: 200 });
      expect(naglowek).toBeUndefined();
    } finally {
      await new Promise((resolve) => cel.close(resolve));
    }
  });
});
