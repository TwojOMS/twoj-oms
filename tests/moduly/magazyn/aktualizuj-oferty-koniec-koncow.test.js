import fastifyFormbody from '@fastify/formbody';
import fastifyView from '@fastify/view';
import ejs from 'ejs';
import Fastify from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ENV_DEMO } from '../../../scripts/demo-dane.mjs';
import { zarejestrujOchroneCsrf } from '../../../src/core/bezpieczenstwo/csrf.js';
import { sciezkaWidoku } from '../../../src/core/web/widoki.js';
import { modulyDla } from '../../../src/moduly/lista.ts';
import { registerAktualizujOfertyKanalow } from '../../../src/moduly/magazyn/aktualizuj-oferty.js';
import { createPomocnikiMagazynu } from '../../../src/moduly/magazyn/pomocniki.js';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { powiazProdukt, produktyKarty, utworzKarte, zapiszProduktSklepowy } from '../../../src/oms/db/magazyn.js';
import { zapiszUstawieniaOfertKonta } from '../../../src/oms/db/oferty-kanalow.ts';

const POROWNAJ = '/magazyn/aktualizuj-oferty';
const WYSLIJ = `${POROWNAJ}/wyslij`;
const KANAL = 'lampy';
const definicje = [{ klucz: KANAL, typ: 'woo', etykieta: 'Sklep Półcień' }];
const PRODUKT_ID = '42';
const SKU_KARTY = 'POLCIEN-40';
const CENA_SKLEPU = '95.00';
const CENY_ADMINA = 'ceny wysyła administrator';

let app, db, kartaId, klient, produkt, zapiszZmianePola;

beforeEach(() => {
  db = openOmsDb(':memory:', { moduly: modulyDla(ENV_DEMO) });
  kartaId = utworzKarte(db, {
    nazwa: 'Lampa Półcień 40',
    sku: SKU_KARTY,
    cena_gr: 10000,
    marka: 'Lumenka',
    wysokosc_mm: 400,
    szerokosc_mm: 200,
    waga_g: 1250,
  });
  const lustroId = zapiszProduktSklepowy(db, {
    kanal: KANAL,
    produkt_id: PRODUKT_ID,
    nazwa: 'Lampa Półcień w sklepie',
    odczytane_at: new Date().toISOString(),
  });
  powiazProdukt(db, lustroId, kartaId);
  zapiszUstawieniaOfertKonta(db, KANAL, { czynne: true });

  produkt = {
    id: Number(PRODUKT_ID),
    type: 'simple',
    status: 'publish',
    sku: '',
    regular_price: CENA_SKLEPU,
    dimensions: { length: '30', width: '20' },
    weight: '1',
    brands: [],
  };
  const ustawienia = {
    woocommerce_dimension_unit: 'cm',
    woocommerce_weight_unit: 'kg',
    woocommerce_calc_taxes: 'no',
  };
  klient = {
    tylkoOdczyt: false,
    ustawienieSklepu: async (id) => ustawienia[id],
    pobierzProdukt: async () => structuredClone(produkt),
    pobierzMarki: async () => [{ id: 7, name: 'Lumenka' }],
    pobierzStany: async () => [structuredClone(produkt)],
    zapiszProdukt: vi.fn(async (_sciezka, pola) => Object.assign(produkt, pola)),
    zapiszCenyHurtem: vi.fn(async (_rodzic, zmiany) =>
      zmiany.map(({ id, regular_price }) => {
        produkt.regular_price = regular_price;
        return { id, ok: true, cena: regular_price };
      }),
    ),
  };
  zapiszZmianePola = vi.fn();

  app = Fastify();
  app.register(fastifyFormbody);
  app.register(fastifyView, { engine: { ejs }, root: 'src' });
  app.addHook('onRequest', async (req) => {
    req.konto = { login: 'opiekun', admin: req.headers['x-admin'] === 'tak' };
  });
  zarejestrujOchroneCsrf(app);
  app.addHook('preHandler', async (_req, reply) => {
    const view = reply.view.bind(reply);
    reply.view = (widok, dane) => view(sciezkaWidoku(widok), dane);
  });
  const pomoc = createPomocnikiMagazynu({ kanalySklepow: [KANAL], kanalyAllegro: [], definicje });
  registerAktualizujOfertyKanalow(app, {
    db,
    definicje,
    pomoc,
    sklepy: { [KANAL]: klient },
    kontaAllegro: () => [],
    kontaErli: () => [],
    zapiszZmianePola,
  });
});

afterEach(async () => {
  await app?.close();
  db?.close();
});

function post(url, pola, admin) {
  return app.inject({
    method: 'POST',
    url,
    headers: {
      host: 'localhost',
      origin: 'http://localhost',
      'content-type': 'application/x-www-form-urlencoded',
      'x-admin': admin ? 'tak' : 'nie',
    },
    payload: new URLSearchParams(pola).toString(),
  });
}

const klucz = (pole) => `${kartaId}|${KANAL}|produkt:${PRODUKT_ID}|${pole}`;

async function podglad(admin = false) {
  const r = await post(POROWNAJ, { zaznaczone: kartaId }, admin);
  expect(r.statusCode).toBe(200);
  const podpis = r.body.match(/name="podpis" value="([^"]+)"/u)?.[1];
  expect(podpis).toBeTruthy();
  return { podpis, html: r.body };
}

function wyslij(podpis, pola, admin = false) {
  return post(WYSLIJ, [['podpis', podpis], ...pola.map((pole) => ['w', klucz(pole)])], admin);
}

function pominiete(html) {
  return html.match(/<h2>Pominięte \(1\)<\/h2>[\s\S]*?<\/section>/u)?.[0];
}

it.each([
  ['na podglądzie operatora', false],
  ['po utracie uprawnień od podglądu administratora', true],
])('operator zapisuje SKU, a cena pozostaje pominięta (%s)', async (_opis, podgladAdmina) => {
  const { html, podpis } = await podglad(podgladAdmina);
  const wierszCeny = [...html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gu)].find(([wiersz]) =>
    /\bCena\b/u.test(wiersz),
  )?.[0];
  if (!podgladAdmina) {
    expect(wierszCeny).toContain(CENY_ADMINA);
    expect(wierszCeny).toContain('color: var(--tekst-przygaszony)');
    expect(wierszCeny).not.toContain('type="checkbox"');
  }
  expect(html).toContain(`name="w" value="${klucz('sku')}"`);

  const r = await wyslij(podpis, ['cena', 'sku']);
  expect(r.statusCode).toBe(200);
  expect(klient.zapiszProdukt).toHaveBeenCalledExactlyOnceWith(`products/${PRODUKT_ID}`, { sku: SKU_KARTY });
  expect(klient.zapiszCenyHurtem).not.toHaveBeenCalled();
  expect(produkt.regular_price).toBe(CENA_SKLEPU);
  expect(produktyKarty(db, kartaId)[0].sku_sklepu).toBe(SKU_KARTY);
  expect(pominiete(r.body)).toContain('<span>Cena</span>');
  expect(pominiete(r.body)).toContain(CENY_ADMINA);
});

it('administrator wysyła wyłącznie wybraną cenę i wagę, a zmiana wagi trafia do dziennika', async () => {
  const { podpis, html } = await podglad(true);
  for (const pole of ['cena', 'waga', 'sku']) expect(html).toContain(`name="w" value="${klucz(pole)}"`);

  const r = await wyslij(podpis, ['cena', 'waga'], true);
  expect(r.statusCode).toBe(200);
  expect(r.body).toContain('Zapisane (2)');
  expect(klient.zapiszCenyHurtem).toHaveBeenCalledExactlyOnceWith(null, [{ id: PRODUKT_ID, regular_price: '100.00' }]);
  expect(klient.zapiszProdukt).toHaveBeenCalledExactlyOnceWith(`products/${PRODUKT_ID}`, { weight: '1.25' });
  expect(produkt).toMatchObject({ regular_price: '100.00', weight: '1.25' });
  expect(zapiszZmianePola).toHaveBeenCalledExactlyOnceWith(
    db,
    expect.objectContaining({ kartaId, kanal: KANAL, pole: 'waga', wynik: 'ok' }),
  );
});

it('pomija zapis na koncie Woo przełączonym na odczyt po porównaniu', async () => {
  const { podpis } = await podglad(true);
  klient.tylkoOdczyt = true;

  const r = await wyslij(podpis, ['waga'], true);
  expect(r.statusCode).toBe(200);
  expect(pominiete(r.body)).toContain('<span>Waga</span>');
  expect(pominiete(r.body)).toContain('sklep podłączony tylko do odczytu');
  expect(klient.zapiszProdukt).not.toHaveBeenCalled();
  expect(klient.zapiszCenyHurtem).not.toHaveBeenCalled();
  expect(zapiszZmianePola).not.toHaveBeenCalled();
});

it('odrzuca zmieniony podpis bez zapisu w Woo', async () => {
  const { podpis } = await podglad(true);
  const zmieniony = podpis.slice(0, -1) + (podpis.endsWith('0') ? '1' : '0');

  const r = await wyslij(zmieniony, ['cena', 'waga'], true);
  expect(r.statusCode).toBe(400);
  expect(r.body).toContain('Niepoprawny podpis podglądu');
  expect(klient.zapiszProdukt).not.toHaveBeenCalled();
  expect(klient.zapiszCenyHurtem).not.toHaveBeenCalled();
  expect(zapiszZmianePola).not.toHaveBeenCalled();
});
