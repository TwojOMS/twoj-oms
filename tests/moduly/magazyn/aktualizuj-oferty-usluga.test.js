import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ENV_DEMO } from '../../../scripts/demo-dane.mjs';
import { modulyDla } from '../../../src/moduly/lista.ts';
import { createAktualizacjaOfert } from '../../../src/moduly/magazyn/services/aktualizuj-oferty.js';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { powiazProdukt, produktyKarty, utworzKarte, zapiszProduktSklepowy } from '../../../src/oms/db/magazyn.js';
import { zapiszUstawieniaOfertKonta } from '../../../src/oms/db/oferty-kanalow.ts';

const AT = '2026-01-01T10:00:00.000Z';
const ADMIN = { admin: true };
const MAGAZYN = { admin: false };
const LOGIN = 'operator';
const CENY_ADMINA = 'ceny wysyła administrator';
const ZMIANA_W_KANALE = 'zmieniło się w kanale — porównaj ponownie';
const KONTO_NIECZYNNE =
  'zapis do sklepu wstrzymany w OMS — włącz go w Ustawienia → Integracje → Moje połączenia, przy sklepie → „Zapis z OMS do sklepu”';

let db;
beforeEach(() => {
  db = openOmsDb(':memory:', { moduly: modulyDla(ENV_DEMO) });
});
afterEach(() => db.close());

function lustro(kartaId, kanal, produkt_id = '42', wariant_id = '') {
  const id = zapiszProduktSklepowy(db, { kanal, produkt_id, wariant_id, nazwa: 'Lampa w sklepie', odczytane_at: AT });
  powiazProdukt(db, id, kartaId);
}

function sklep() {
  const produkt = {
    id: 42,
    type: 'simple',
    status: 'publish',
    sku: '',
    regular_price: '95.00',
    dimensions: { length: '30', width: '20' },
    weight: '1',
    brands: [],
  };
  const jednostki = {
    woocommerce_dimension_unit: 'cm',
    woocommerce_weight_unit: 'kg',
    woocommerce_calc_taxes: 'no',
  };
  const klient = {
    tylkoOdczyt: false,
    ustawienieSklepu: vi.fn(async (id) => jednostki[id]),
    pobierzProdukt: vi.fn(async (id) => ({ ...produkt, id: Number(id) })),
    pobierzWariant: vi.fn(async (_rodzic, id) => ({ ...produkt, id: Number(id), parent_id: 42 })),
    pobierzMarki: vi.fn(async () => [{ id: 7, name: 'Lumenka' }]),
    pobierzStany: vi.fn(async (ids) => ids.map((id) => ({ ...produkt, id: Number(id) }))),
    pobierzStanyWariantow: vi.fn(async (_rodzic, ids) => ids.map((id) => ({ ...produkt, id: Number(id) }))),
    zapiszProdukt: vi.fn(async (_sciezka, pola) => Object.assign(produkt, pola)),
    zapiszCenyHurtem: vi.fn(async (_rodzic, zmiany) =>
      zmiany.map(({ id, regular_price }) => ({ id, ok: true, cena: regular_price })),
    ),
  };
  return { produkt, klient };
}

function przygotuj({ drugiSklep = false, wariant = false, pola = {} } = {}) {
  const kartaId = utworzKarte(db, {
    nazwa: 'Lampa wisząca Orbis',
    sku: 'OR-42',
    cena_gr: 10000,
    marka: 'Lumenka',
    wysokosc_mm: 300,
    szerokosc_mm: 200,
    ...pola,
  });
  const { produkt, klient } = sklep();
  const klienci = { lampy: klient };
  lustro(kartaId, 'lampy', '42', wariant ? '43' : '');
  if (wariant) produkt.type = 'variable';
  if (drugiSklep) {
    klienci.abazury = sklep().klient;
    lustro(kartaId, 'abazury');
  }
  const definicje = Object.keys(klienci).map((klucz) => ({ klucz, typ: 'woo', etykieta: `Sklep ${klucz}` }));
  for (const { klucz } of definicje) zapiszUstawieniaOfertKonta(db, klucz, { czynne: true });
  const zapiszZmianePola = vi.fn();
  const usluga = createAktualizacjaOfert({ db, definicje, klienci, teraz: () => new Date(AT), zapiszZmianePola });
  const porownaj = (rola = ADMIN) => usluga.porownaj(LOGIN, [kartaId], rola);
  const zatwierdz = (p, pola, rola = ADMIN) =>
    usluga.zatwierdz(
      LOGIN,
      p.podpis,
      p.wiersze.filter((w) => pola.includes(w.pole)).map((w) => w.klucz),
      rola,
    );
  return { kartaId, klient, klienci, produkt, zapiszZmianePola, porownaj, zatwierdz, usluga };
}

it('porównuje na żywo i zachowuje różnice, zgodne pola oraz powody blokad także przy awarii drugiego sklepu', async () => {
  const { kartaId, klienci, porownaj } = przygotuj({ drugiSklep: true });
  lustro(kartaId, 'lampy', '44');
  klienci.abazury.pobierzProdukt.mockRejectedValue(new Error('sklep nie odpowiada'));
  const p = await porownaj();
  expect(p.wiersze).toContainEqual(
    expect.objectContaining({
      klucz: `${kartaId}|lampy|produkt:42|sku`,
      pole: 'sku',
      kartaId,
      nazwa: 'Lampa wisząca Orbis',
      wKanale: '',
      zKarty: 'OR-42',
      doWyboru: true,
      zaznaczony: true,
      etykietaKanalu: 'Sklep lampy',
    }),
  );
  expect(p.wiersze).toContainEqual(expect.objectContaining({ pole: 'cena', wKanale: '95,00 zł', zKarty: '100,00 zł' }));
  expect(p.bezZmian).toContainEqual(expect.objectContaining({ pole: 'wymiary', wKanale: '30 × 20 cm' }));
  expect(p.wstrzymane).toContainEqual(expect.objectContaining({ pole: 'waga', powod: 'karta nie ma wartości' }));
  expect(p.wstrzymane).toContainEqual(
    expect.objectContaining({ kanal: 'abazury', pole: 'sku', powod: expect.stringContaining('sklep nie odpowiada') }),
  );
  expect(klienci.lampy.pobierzMarki).toHaveBeenCalledTimes(1);
  expect(klienci.lampy.zapiszProdukt).not.toHaveBeenCalled();
});

it('zostawia duże zmiany ceny do ręcznego zaznaczenia', async () => {
  const { produkt, porownaj } = przygotuj();
  produkt.regular_price = '20.00';
  expect((await porownaj()).wiersze).toContainEqual(
    expect.objectContaining({ pole: 'cena', doWyboru: true, zaznaczony: false }),
  );
});

it('pokazuje cenę bez wyboru operatorowi i pomija ją w spreparowanym żądaniu, zapisując wybrane SKU', async () => {
  const { klient, porownaj, zatwierdz } = przygotuj();
  const p = await porownaj(MAGAZYN);
  expect(p.wiersze).toContainEqual(
    expect.objectContaining({ pole: 'cena', doWyboru: false, zaznaczony: false, powod: CENY_ADMINA }),
  );
  const wynik = await zatwierdz(p, ['cena', 'sku'], MAGAZYN);
  expect(wynik.pominiete).toMatchObject([{ pole: 'cena', powod: CENY_ADMINA }]);
  expect(wynik.zapisane).toMatchObject([{ pole: 'sku' }]);
  expect(klient.zapiszCenyHurtem).not.toHaveBeenCalled();
});

it('po utracie uprawnienia administratora pomija cenę wybraną w podglądzie administratora', async () => {
  const { klient, porownaj, zatwierdz } = przygotuj();
  const wynik = await zatwierdz(await porownaj(), ['cena'], MAGAZYN);
  expect(wynik.pominiete).toMatchObject([{ pole: 'cena', powod: CENY_ADMINA }]);
  expect(klient.zapiszCenyHurtem).not.toHaveBeenCalled();
});

it('wysyła dla administratora cenę istniejącym zapisem i zwraca wiersz pasujący do widoku', async () => {
  const { klient, porownaj, zatwierdz } = przygotuj();
  const wynik = await zatwierdz(await porownaj(), ['cena']);
  expect(klient.zapiszCenyHurtem).toHaveBeenCalledWith(null, [{ id: '42', regular_price: '100.00' }]);
  expect(wynik.zapisane).toMatchObject([{ kanal: 'lampy', pole: 'cena', zKarty: '100,00 zł' }]);
  expect(db.prepare('SELECT pole, wynik FROM zmiany_w_kanalach').all()).toEqual([{ pole: 'cena', wynik: 'ok' }]);
});

it('wysyła wybrane pola jednym PUT, dziennik ma wpis na pole, a SKU trafia do lustra', async () => {
  const { kartaId, klient, porownaj, zatwierdz, zapiszZmianePola } = przygotuj({ pola: { waga_g: 1250 } });
  const wynik = await zatwierdz(await porownaj(), ['sku', 'marka']);
  expect(klient.zapiszProdukt).toHaveBeenCalledExactlyOnceWith('products/42', { sku: 'OR-42', brands: [{ id: 7 }] });
  expect(wynik).toMatchObject({ zapisane: [{ pole: 'sku' }, { pole: 'marka' }], bledy: [], pominiete: [] });
  expect(zapiszZmianePola.mock.calls).toMatchObject([
    [
      db,
      {
        kanal: 'lampy',
        kartaId,
        cel: 'produkt:42',
        pole: 'sku',
        stara: '',
        nowa: 'OR-42',
        kto: LOGIN,
        at: AT,
        wynik: 'ok',
        blad: null,
      },
    ],
    [db, { pole: 'marka', nowa: 'Lumenka', wynik: 'ok', blad: null }],
  ]);
  expect(produktyKarty(db, kartaId)[0].sku_sklepu).toBe('OR-42');
});

it('zapisuje markę na rodzicu wariantu, a wagę w jednostce sklepu na wariancie', async () => {
  const { klient, porownaj, zatwierdz } = przygotuj({ wariant: true, pola: { waga_g: 1250 } });
  await zatwierdz(await porownaj(), ['marka', 'waga']);
  expect(klient.pobierzWariant).toHaveBeenCalledWith('42', '43');
  expect(klient.pobierzProdukt).toHaveBeenCalledWith('42');
  expect(klient.zapiszProdukt.mock.calls).toEqual([
    ['products/42', { brands: [{ id: 7 }] }],
    ['products/42/variations/43', { weight: '1.25' }],
  ]);
});

it('po awarii dziennika zachowuje zapisane pola i lustro SKU oraz wysyła następny produkt', async () => {
  const { kartaId, klient, porownaj, usluga, zapiszZmianePola } = przygotuj({ pola: { waga_g: 1250 } });
  lustro(kartaId, 'lampy', '44');
  klient.zapiszProdukt.mockResolvedValue({});
  zapiszZmianePola.mockImplementationOnce(() => {
    throw new Error('dziennik niedostępny');
  });
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});

  try {
    const p = await porownaj();
    const klucze = p.wiersze
      .filter((w) => ['cena', 'waga'].includes(w.pole) || (w.pole === 'sku' && w.cel === 'produkt:42'))
      .map((w) => w.klucz);
    const wynik = await usluga.zatwierdz(LOGIN, p.podpis, klucze, ADMIN);
    const uwaga = 'zapisano w sklepie, ale nie zapisano dziennika: dziennik niedostępny';

    expect(wynik.bledy).toEqual([]);
    expect(wynik.pominiete).toEqual([]);
    expect(wynik.zapisane.filter((w) => w.cel === 'produkt:42')).toMatchObject([
      { pole: 'cena' },
      { pole: 'sku', wynik: 'ok', uwaga },
      { pole: 'waga', wynik: 'ok', uwaga },
    ]);
    expect(wynik.zapisane).toContainEqual(expect.objectContaining({ cel: 'produkt:44', pole: 'waga', wynik: 'ok' }));
    expect(wynik.zapisane.find((w) => w.cel === 'produkt:44' && w.pole === 'waga')).not.toHaveProperty('uwaga');
    expect(klient.zapiszProdukt).toHaveBeenNthCalledWith(2, 'products/44', expect.objectContaining({ weight: '1.25' }));
    expect(produktyKarty(db, kartaId).find((p) => p.produkt_id === '42').sku_sklepu).toBe('OR-42');
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.any(String));
  } finally {
    log.mockRestore();
  }
});

it('odmawia całego zatwierdzenia po zmianie karty, także gdy operator wybrał cenę', async () => {
  const { kartaId, klient, porownaj, zatwierdz } = przygotuj();
  const p = await porownaj();
  db.prepare('UPDATE karty_produktow SET sku = ? WHERE id = ?').run('OR-NOWE', kartaId);
  await expect(zatwierdz(p, ['sku', 'cena'])).rejects.toMatchObject({ kod: 'zmiana' });
  expect(klient.zapiszProdukt).not.toHaveBeenCalled();
  expect(klient.zapiszCenyHurtem).not.toHaveBeenCalled();
});

it('odmawia całości po zmianie narzutu nawet gdy nowa cena docelowa jest już w sklepie', async () => {
  const { klient, produkt, porownaj, zatwierdz } = przygotuj();
  const p = await porownaj();
  produkt.regular_price = '110.00';
  zapiszUstawieniaOfertKonta(db, 'lampy', { narzutProcent: 10 });
  await expect(zatwierdz(p, ['cena', 'sku'])).rejects.toMatchObject({ kod: 'zmiana' });
  expect(klient.zapiszCenyHurtem).not.toHaveBeenCalled();
  expect(klient.zapiszProdukt).not.toHaveBeenCalled();
});

it('pomija tylko pole i cenę zmienione w sklepie po porównaniu', async () => {
  const { klient, produkt, porownaj, zatwierdz } = przygotuj({ pola: { waga_g: 1250 } });
  const p = await porownaj();
  produkt.weight = '3';
  produkt.regular_price = '96.00';
  const wynik = await zatwierdz(p, ['waga', 'marka', 'cena']);
  expect(wynik.pominiete).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ pole: 'waga', powod: ZMIANA_W_KANALE }),
      expect.objectContaining({ pole: 'cena', powod: ZMIANA_W_KANALE }),
    ]),
  );
  expect(klient.zapiszProdukt).toHaveBeenCalledExactlyOnceWith('products/42', { brands: [{ id: 7 }] });
  expect(klient.zapiszCenyHurtem).not.toHaveBeenCalled();
});

it.each(['odczyt', 'nieczynne'])('sprawdza bramkę %s przy zatwierdzeniu i nie robi PUT', async (bramka) => {
  const { klient, porownaj, zatwierdz, zapiszZmianePola } = przygotuj();
  const p = await porownaj();
  if (bramka === 'odczyt') klient.tylkoOdczyt = () => true;
  else zapiszUstawieniaOfertKonta(db, 'lampy', { czynne: false });
  const wynik = await zatwierdz(p, ['sku']);
  expect(klient.zapiszProdukt).not.toHaveBeenCalled();
  expect(wynik.pominiete).toMatchObject([{ pole: 'sku', powod: expect.stringMatching(/odczyt|wstrzymany/) }]);
  expect(zapiszZmianePola).not.toHaveBeenCalled();
});

it.each([
  ['nieczynnego', KONTO_NIECZYNNE],
  ['tylko do odczytu', 'sklep podłączony tylko do odczytu'],
  ['tylko do odczytu (metoda)', 'sklep podłączony tylko do odczytu'],
])('pomija cenę konta %s przy zatwierdzeniu', async (tryb, powod) => {
  const { klient, porownaj, zatwierdz } = przygotuj();
  const p = await porownaj();
  if (tryb === 'nieczynnego') zapiszUstawieniaOfertKonta(db, 'lampy', { czynne: false });
  else klient.tylkoOdczyt = tryb === 'tylko do odczytu' ? true : () => true;

  const wynik = await zatwierdz(p, ['cena']);

  expect(klient.zapiszCenyHurtem).not.toHaveBeenCalled();
  expect(wynik.pominiete).toMatchObject([{ pole: 'cena', powod }]);
});

it.each([{}, { sku: null }, { sku: 42 }])('wstrzymuje PUT dla odpowiedzi Woo z niepoprawnym SKU %j', async (dane) => {
  const { klient, produkt, porownaj, zatwierdz } = przygotuj();
  const p = await porownaj();
  expect(p.wiersze).toContainEqual(expect.objectContaining({ pole: 'sku', wKanale: '' }));
  delete produkt.sku;
  Object.assign(produkt, dane);

  const wynik = await zatwierdz(p, ['sku', 'marka']);

  expect(klient.zapiszProdukt).not.toHaveBeenCalled();
  expect(wynik.pominiete).toMatchObject([
    { pole: 'sku', powod: expect.any(String) },
    { pole: 'marka', powod: expect.any(String) },
  ]);
  expect((await porownaj()).wstrzymane).toContainEqual(
    expect.objectContaining({ pole: 'sku', powod: expect.stringContaining('SKU') }),
  );
});

it('po zapisie ceny pomija PUT pól, gdy produkt dostał obce SKU', async () => {
  const { klient, produkt, porownaj, zatwierdz } = przygotuj();
  const p = await porownaj();
  klient.zapiszCenyHurtem.mockImplementationOnce(async (_rodzic, zmiany) => {
    produkt.sku = 'NUMER-SKLEPU';
    return zmiany.map(({ id, regular_price }) => ({ id, ok: true, cena: regular_price }));
  });

  const wynik = await zatwierdz(p, ['cena', 'sku', 'marka']);

  expect(klient.zapiszProdukt).not.toHaveBeenCalled();
  expect(produkt.sku).toBe('NUMER-SKLEPU');
  expect(wynik.zapisane).toMatchObject([{ pole: 'cena' }]);
  expect(wynik.pominiete).toMatchObject([
    { pole: 'sku', powod: 'zmieniło się w sklepie — porównaj ponownie' },
    { pole: 'marka', powod: 'zmieniło się w sklepie — porównaj ponownie' },
  ]);
});

it('po zapisie ceny zauważa zmianę marki rodzica i zapisuje tylko wybraną wagę wariantu', async () => {
  const { klient, produkt, porownaj, zatwierdz } = przygotuj({ wariant: true, pola: { waga_g: 1250 } });
  const p = await porownaj();
  klient.zapiszCenyHurtem.mockImplementationOnce(async (_rodzic, zmiany) => {
    produkt.brands = [{ id: 8, name: 'Półcień' }];
    return zmiany.map(({ id, regular_price }) => ({ id, ok: true, cena: regular_price }));
  });

  const wynik = await zatwierdz(p, ['cena', 'marka', 'waga']);

  expect(wynik.zapisane).toMatchObject([{ pole: 'cena' }, { pole: 'waga' }]);
  expect(wynik.pominiete).toMatchObject([{ pole: 'marka', powod: 'zmieniło się w sklepie — porównaj ponownie' }]);
  expect(klient.zapiszProdukt).toHaveBeenCalledExactlyOnceWith('products/42/variations/43', { weight: '1.25' });
});

it.each([
  ['wyłączonego', KONTO_NIECZYNNE],
  ['przełączonego na odczyt', 'sklep podłączony tylko do odczytu'],
])('pomija cenę konta %s podczas końcowego odczytu ceny', async (tryb, powod) => {
  const { klient, produkt, porownaj, zatwierdz } = przygotuj();
  const p = await porownaj();
  klient.pobierzStany
    .mockImplementationOnce(async () => [{ ...produkt }])
    .mockImplementationOnce(async () => {
      if (tryb === 'wyłączonego') zapiszUstawieniaOfertKonta(db, 'lampy', { czynne: false });
      else klient.tylkoOdczyt = () => true;
      return [{ ...produkt }];
    });

  const wynik = await zatwierdz(p, ['cena']);

  expect(klient.zapiszCenyHurtem).not.toHaveBeenCalled();
  expect(wynik.pominiete).toMatchObject([{ pole: 'cena', powod }]);
  expect(wynik.bledy).toEqual([]);
});

it('ponawia bramkę cen przed następną paczką Woo po wyłączeniu konta podczas zapisu pierwszej', async () => {
  const { kartaId, klient, produkt, porownaj, zatwierdz } = przygotuj();
  lustro(kartaId, 'lampy', '44', '45');
  klient.pobierzStany.mockImplementation(async (ids) =>
    ids.map((id) => ({ ...produkt, id: Number(id), type: id === '44' ? 'variable' : 'simple' })),
  );
  klient.zapiszCenyHurtem.mockImplementationOnce(async (_rodzic, zmiany) => {
    zapiszUstawieniaOfertKonta(db, 'lampy', { czynne: false });
    return zmiany.map(({ id, regular_price }) => ({ id, ok: true, cena: regular_price }));
  });

  const wynik = await zatwierdz(await porownaj(), ['cena']);

  expect(klient.zapiszCenyHurtem).toHaveBeenCalledExactlyOnceWith(null, [{ id: '42', regular_price: '100.00' }]);
  expect(wynik.zapisane).toMatchObject([{ cel: 'produkt:42', pole: 'cena' }]);
  expect(wynik.pominiete).toMatchObject([{ cel: 'wariant:44/45', pole: 'cena', powod: KONTO_NIECZYNNE }]);
});

it.each([
  ['bez zmian', null],
  ['wyłączone', KONTO_NIECZYNNE],
  ['z nowym klientem', ZMIANA_W_KANALE],
  ['z błędem drugiej paczki', null],
])('wysyła ceny Woo po najwyżej 100 pozycji i sprawdza przed kolejną paczką konto %s', async (stan, powod) => {
  const { kartaId, klient, klienci, porownaj, zatwierdz } = przygotuj();
  const ids = Array.from({ length: 102 }, (_, i) => String(42 + i));
  for (const id of ids.slice(1)) lustro(kartaId, 'lampy', id);
  klient.zapiszCenyHurtem.mockImplementationOnce(async (_rodzic, zmiany) => {
    if (stan === 'wyłączone') zapiszUstawieniaOfertKonta(db, 'lampy', { czynne: false });
    if (stan === 'z nowym klientem') klienci.lampy = sklep().klient;
    return zmiany.map(({ id, regular_price }) => ({ id, ok: true, cena: regular_price }));
  });
  const blad = stan === 'z błędem drugiej paczki' ? 'klient odrzucił paczkę' : null;
  if (blad) klient.zapiszCenyHurtem.mockRejectedValueOnce(new Error(blad));

  const wynik = await zatwierdz(await porownaj(), ['cena']);

  expect(klient.zapiszCenyHurtem.mock.calls.map(([, zmiany]) => zmiany.length)).toEqual(powod ? [100] : [100, 2]);
  if (stan === 'z nowym klientem') expect(klienci.lampy.zapiszCenyHurtem).not.toHaveBeenCalled();
  expect(wynik.zapisane.map((w) => w.cel)).toEqual(
    (powod || blad ? ids.slice(0, 100) : ids).map((id) => `produkt:${id}`),
  );
  expect(wynik.pominiete).toMatchObject(powod ? ids.slice(100).map((id) => ({ cel: `produkt:${id}`, powod })) : []);
  expect(wynik.bledy).toMatchObject(blad ? ids.slice(100).map((id) => ({ cel: `produkt:${id}`, blad })) : []);
});

it('pomija SKU zajęte w lustrze podczas ostatniego odczytu, zapisując pozostałe wybrane pola', async () => {
  const { klient, produkt, porownaj, zatwierdz } = przygotuj();
  const p = await porownaj();
  klient.pobierzProdukt
    .mockImplementationOnce(async () => ({ ...produkt }))
    .mockImplementationOnce(async () => {
      zapiszProduktSklepowy(db, {
        kanal: 'lampy',
        produkt_id: '99',
        sku_sklepu: ' or-42 ',
        nazwa: 'Inny produkt',
        odczytane_at: AT,
      });
      return { ...produkt };
    });

  const wynik = await zatwierdz(p, ['sku', 'marka']);

  expect(klient.zapiszProdukt).toHaveBeenCalledExactlyOnceWith('products/42', { brands: [{ id: 7 }] });
  expect(wynik.zapisane).toMatchObject([{ pole: 'marka' }]);
  expect(wynik.pominiete).toMatchObject([
    { pole: 'sku', powod: 'SKU „OR-42” ma już inny produkt w sklepie (Inny produkt).' },
  ]);
});

it('pomija markę rodzica zmienioną podczas ostatniego odczytu wariantu', async () => {
  const { klient, produkt, porownaj, zatwierdz } = przygotuj({ wariant: true });
  const p = await porownaj();
  klient.pobierzWariant
    .mockImplementationOnce(async () => ({ ...produkt, id: 43, parent_id: 42 }))
    .mockImplementationOnce(async () => {
      produkt.brands = [{ id: 8, name: 'Półcień' }];
      return { ...produkt, id: 43, parent_id: 42 };
    });

  const wynik = await zatwierdz(p, ['marka']);

  expect(klient.zapiszProdukt).not.toHaveBeenCalled();
  expect(wynik.pominiete).toMatchObject([{ pole: 'marka', powod: 'zmieniło się w sklepie — porównaj ponownie' }]);
});

it('po nieudanym PUT wpisuje błąd dla każdego pola i nie aktualizuje SKU w lustrze', async () => {
  const { kartaId, klient, porownaj, zatwierdz, zapiszZmianePola } = przygotuj();
  klient.zapiszProdukt.mockRejectedValue(new Error('sklep odrzucił zmianę'));
  const wynik = await zatwierdz(await porownaj(), ['sku', 'marka']);
  const blad = 'sklep odrzucił zmianę';
  expect(wynik).toMatchObject({
    zapisane: [],
    bledy: [
      { pole: 'sku', blad },
      { pole: 'marka', blad },
    ],
  });
  expect(zapiszZmianePola.mock.calls).toMatchObject([
    [db, { pole: 'sku', wynik: 'blad', blad }],
    [db, { pole: 'marka', wynik: 'blad', blad }],
  ]);
  expect(produktyKarty(db, kartaId)[0].sku_sklepu).toBeNull();
});

it('odrzuca obcy podpis i klucz pola wstrzymanego', async () => {
  const { klient, porownaj, usluga } = przygotuj();
  const p = await porownaj();
  await expect(usluga.zatwierdz('inny', p.podpis, [p.wiersze[0].klucz], ADMIN)).rejects.toMatchObject({
    kod: 'podpis',
  });
  await expect(usluga.zatwierdz(LOGIN, p.podpis, [p.wstrzymane[0].klucz], ADMIN)).rejects.toMatchObject({
    kod: 'wybor',
  });
  expect(klient.zapiszProdukt).not.toHaveBeenCalled();
});

it('po odmowie sklepu i awarii dziennika pokazuje błąd z uwagą i wysyła następny produkt', async () => {
  const { kartaId, klient, porownaj, usluga, zapiszZmianePola } = przygotuj({ pola: { waga_g: 1250 } });
  lustro(kartaId, 'lampy', '44');
  klient.zapiszProdukt.mockRejectedValueOnce(new Error('sklep odrzucił zmianę')).mockResolvedValue({});
  zapiszZmianePola.mockImplementationOnce(() => {
    throw new Error('dziennik niedostępny');
  });
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});

  try {
    const p = await porownaj();
    const klucze = p.wiersze.filter((w) => w.pole === 'waga').map((w) => w.klucz);
    const wynik = await usluga.zatwierdz(LOGIN, p.podpis, klucze, ADMIN);

    expect(wynik.bledy).toMatchObject([
      {
        cel: 'produkt:42',
        pole: 'waga',
        wynik: 'blad',
        blad: 'sklep odrzucił zmianę',
        uwaga: 'nie zapisano dziennika: dziennik niedostępny',
      },
    ]);
    expect(wynik.zapisane).toMatchObject([{ cel: 'produkt:44', pole: 'waga', wynik: 'ok' }]);
    expect(log).toHaveBeenCalledOnce();
  } finally {
    log.mockRestore();
  }
});
