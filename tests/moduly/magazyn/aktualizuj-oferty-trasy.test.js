import fastifyFormbody from '@fastify/formbody';
import fastifyView from '@fastify/view';
import ejs from 'ejs';
import Fastify from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { zarejestrujOchroneCsrf } from '../../../src/core/bezpieczenstwo/csrf.js';
import { sciezkaWidoku } from '../../../src/core/web/widoki.js';
import { registerAktualizujOferty } from '../../../src/moduly/magazyn/aktualizuj-oferty.js';
import { createPomocnikiMagazynu } from '../../../src/moduly/magazyn/pomocniki.js';
import { OdmowaPodgladu } from '../../../src/moduly/magazyn/services/podglad-podpisany.js';

const POROWNAJ = '/magazyn/aktualizuj-oferty';
const WYSLIJ = `${POROWNAJ}/wyslij`;
const definicje = [{ klucz: 'polcien', etykieta: 'Sklep Półcień' }];
const wiersz = {
  klucz: 'polcien|produkt:10|sku',
  kartaId: 7,
  nazwa: 'Lampa wisząca Orbis',
  kanal: 'polcien',
  etykietaKanalu: 'Sklep Półcień',
  cel: 'produkt:10',
  pole: 'sku',
  wKanale: 'ORBIS-1',
  zKarty: 'ORBIS-2',
  uwagi: [],
  doWyboru: true,
  zaznaczony: true,
};
const cena = { ...wiersz, klucz: 'polcien|produkt:10|cena', pole: 'cena', wKanale: '100 zł', zKarty: '180 zł' };
const przyciskWyslij = 'Wyślij aktualizację — tylko wybrane';
let app, aktualizacja;

beforeEach(() => {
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
  aktualizacja = {
    porownaj: vi.fn(async () => ({ podpis: 'podpis-testowy', wiersze: [], bezZmian: [], wstrzymane: [] })),
    zatwierdz: vi.fn(async () => ({ zapisane: [], bledy: [], pominiete: [] })),
  };
  const pomoc = createPomocnikiMagazynu({ kanalySklepow: ['polcien'], kanalyAllegro: [], definicje });
  registerAktualizujOferty(app, { aktualizacja, definicje, pomoc });
});

afterEach(async () => app.close());

function post(url, pola, { admin = false, origin = 'http://localhost' } = {}) {
  return app.inject({
    method: 'POST',
    url,
    headers: {
      host: 'localhost',
      origin,
      'content-type': 'application/x-www-form-urlencoded',
      'x-admin': admin ? 'tak' : 'nie',
    },
    payload: new URLSearchParams(pola).toString(),
  });
}

it.each([{}, { zakres: 'pasujace' }])('odmawia porównania bez zaznaczenia (%j)', async (pola) => {
  const r = await post(POROWNAJ, pola);
  expect(r.statusCode).toBe(400);
  expect(r.body).toContain('Zaznacz co najmniej jedną kartę.');
  expect(aktualizacja.porownaj).not.toHaveBeenCalled();
});

it('odmawia porównania więcej niż 200 kart', async () => {
  const r = await post(
    POROWNAJ,
    Array.from({ length: 201 }, (_, i) => ['zaznaczone', String(i + 1)]),
  );
  expect(r.statusCode).toBe(400);
  expect(aktualizacja.porownaj).not.toHaveBeenCalled();
});

it('pokazuje różnice, blokady, wstrzymane pozycje i zwinięte pola bez zmian', async () => {
  aktualizacja.porownaj.mockResolvedValue({
    podpis: 'podpis-testowy',
    wiersze: [
      wiersz,
      { ...cena, zaznaczony: false, uwagi: ['duża zmiana'] },
      { ...wiersz, klucz: 'zablokowany', pole: 'marka', doWyboru: false, powod: 'karta nie ma wartości' },
    ],
    wstrzymane: [
      {
        ...wiersz,
        kartaId: 8,
        nazwa: 'Abażur lniany 30 cm',
        klucz: 'wstrzymany',
        pole: 'waga',
        doWyboru: false,
        powod: 'sklep nie odpowiada',
      },
    ],
    bezZmian: [{ ...wiersz, klucz: 'bez-zmiany', pole: 'wymiary', wKanale: '30 cm', zKarty: '30 cm', doWyboru: false }],
  });
  const r = await post(
    POROWNAJ,
    [
      ['zakres', 'pasujace'],
      ['zaznaczone', '7'],
      ['zaznaczone', '8'],
      ['zaznaczone', '7'],
    ],
    { admin: true },
  );
  expect(r.statusCode).toBe(200);
  expect(aktualizacja.porownaj).toHaveBeenCalledWith('opiekun', [7, 8], { admin: true });
  for (const fragment of [
    'Porównanie ofert',
    'Lampa wisząca Orbis',
    'Abażur lniany 30 cm',
    'Kanał/konto',
    'Sklep Półcień',
    'Pole',
    'W kanale',
    'Z karty',
    'Uwagi',
    'ORBIS-1',
    'ORBIS-2',
    'duża zmiana',
    'karta nie ma wartości',
    'Wstrzymane',
    'sklep nie odpowiada',
    'Bez zmian (1)',
    przyciskWyslij,
    `action="${WYSLIJ}"`,
    'name="podpis" value="podpis-testowy"',
    'href="/magazyn"',
  ])
    expect(r.body).toContain(fragment);
  const checkboxy = [...r.body.matchAll(/<input\b[^>]*name="w"[^>]*>/gu)].map(([tag]) => tag);
  expect(checkboxy).toHaveLength(2);
  expect(checkboxy.find((tag) => tag.includes(`value="${wiersz.klucz}"`))).toMatch(/\schecked\b/u);
  expect(checkboxy.find((tag) => tag.includes(`value="${cena.klucz}"`))).toBeDefined();
  expect(checkboxy.find((tag) => tag.includes(`value="${cena.klucz}"`))).not.toMatch(/\schecked\b/u);
  expect(r.body.match(/<details\b[^>]*>[\s\S]*?<\/details>/u)?.[0]).toContain('30 cm');
});

it('przekazuje uprawnienia zwykłego użytkownika i nie pokazuje przycisku przy samych blokadach', async () => {
  aktualizacja.porownaj.mockResolvedValue({
    podpis: 'podpis-testowy',
    wiersze: [{ ...cena, doWyboru: false, powod: 'ceny wysyła administrator' }],
    bezZmian: [],
    wstrzymane: [],
  });
  const r = await post(POROWNAJ, { zaznaczone: '7' });
  expect(r.statusCode).toBe(200);
  expect(aktualizacja.porownaj).toHaveBeenCalledWith('opiekun', [7], { admin: false });
  expect(r.body).toContain('ceny wysyła administrator');
  expect(r.body).not.toContain(przyciskWyslij);
});

it.each([[wiersz.klucz], [wiersz.klucz, cena.klucz]].map((klucze) => ({ klucze })))(
  'przekazuje wybrane klucze i pokazuje wynik (klucze $klucze)',
  async ({ klucze }) => {
    aktualizacja.zatwierdz.mockResolvedValue({
      zapisane: [wiersz],
      bledy: [{ ...wiersz, pole: 'waga', blad: 'kanał odrzucił wagę' }],
      pominiete: [{ ...cena, powod: 'ceny wysyła administrator' }],
    });
    const r = await post(WYSLIJ, [['podpis', 'podpis-testowy'], ...klucze.map((klucz) => ['w', klucz])]);
    expect(r.statusCode).toBe(200);
    expect(aktualizacja.zatwierdz).toHaveBeenCalledWith('opiekun', 'podpis-testowy', klucze, { admin: false });
    for (const fragment of [
      'Zapisane (1)',
      'Błędy (1)',
      'Pominięte (1)',
      'kanał odrzucił wagę',
      'ceny wysyła administrator',
    ]) {
      expect(r.body).toContain(fragment);
    }
  },
);

it.each([
  ['podpis', 400],
  ['wybor', 400],
  ['wygasl', 409],
  ['trwa', 409],
])('pokazuje odmowę %s ze statusem %i i drogą powrotu', async (kod, status) => {
  aktualizacja.zatwierdz.mockRejectedValue(new OdmowaPodgladu(kod, 'Nie można zatwierdzić porównania.'));
  const r = await post(WYSLIJ, { podpis: 'podpis-testowy', w: wiersz.klucz });
  expect(r.statusCode).toBe(status);
  expect(r.body).toContain('Nie można zatwierdzić porównania.');
  expect(r.body).toContain('otwórz porównanie ponownie');
  expect(r.body).toContain('href="/magazyn"');
});

it('wspólny hak CSRF odrzuca wysyłkę z obcego źródła', async () => {
  const r = await post(WYSLIJ, { podpis: 'podpis-testowy', w: wiersz.klucz }, { origin: 'http://obcy.invalid' });
  expect(r.statusCode).toBe(403);
  expect(aktualizacja.zatwierdz).not.toHaveBeenCalled();
});
