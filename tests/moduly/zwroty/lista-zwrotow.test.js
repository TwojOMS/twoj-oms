import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { modulyDla } from '../../../src/moduly/lista.ts';
import { ENV_DEMO } from '../../../scripts/demo-dane.mjs';
import { zapiszZamowienie, pobierzZamowienie } from '../../../src/oms/db/zamowienia.js';
import { zwrotyBezKorekty } from '../../../src/oms/db/ostrzezenia.js';
import { zwrotRozliczony } from '../../../src/domena/zwrot.js';
import {
  KOLEJKI_ZWROTOW,
  NA_STRONE,
  licznikiKolejek,
  stronaKolejki,
  liczbaDoDecyzji,
  opisTerminu,
} from '../../../src/moduly/zwroty/services/lista-zwrotow.js';

// Lista zwrotów: wiersz = zgłoszenie z kanału albo zwrot w OMS bez zgłoszenia; osiem kolejek z licznikami.

const TERAZ = new Date('2026-12-03T10:00:00.000Z');
const KANAL = 'allegro_polcien';

let db;
beforeEach(() => {
  db = openOmsDb(':memory:', { moduly: modulyDla(ENV_DEMO) });
});
afterEach(() => {
  if (db.isOpen) db.close();
});

let kolejnyNumer = 0;
function zamowienie({ faktura = false, kanal = KANAL } = {}) {
  kolejnyNumer += 1;
  const id = zapiszZamowienie(
    db,
    kanal,
    {
      zrodlo_id: `ord-${kolejnyNumer}`,
      numer: `PC-${kolejnyNumer}`,
      klient: null,
      dostawa: null,
      metoda_wysylki: 'dpd',
      kwota_pobrania: null,
      chce_fakture: 0,
      nip: null,
      kwota_brutto: '180.00',
      koszt_dostawy_brutto: '15.00',
      status_woo: 'processing',
      oplacone_at: '2026-10-10T08:00:00.000Z',
      anulowane: 0,
      utworzone_at: '2026-10-10T08:00:00.000Z',
      pozycje: [
        {
          zrodlo_id: `poz-${kolejnyNumer}`,
          nazwa: 'Lampa Mleczna',
          sku: null,
          ilosc: 1,
          cena_brutto: '165.00',
          vat: '23',
        },
      ],
    },
    {},
  );
  if (faktura) {
    db.prepare('INSERT INTO faktury (zamowienie_id, infakt_uuid, numer, utworzona_at) VALUES (?,?,?,?)').run(
      id,
      `uuid-${id}`,
      `FV ${id}/2026`,
      '2026-10-11T08:00:00.000Z',
    );
  }
  return id;
}

let kolejneZgloszenie = 0;
function zgloszenie(
  zamowienieId,
  {
    status,
    statusKanalu = 'DELIVERED',
    utworzono = '2026-11-25T09:00:00.000Z',
    zmieniono = null,
    doreczono = null,
    zwrotId = null,
    kanal = KANAL,
    pozycje = [{ offerId: '7001', nazwa: 'Abażur lniany', ilosc: 2, cenaGr: 4500, klucz: null }],
    powod = 'Nie podoba się',
  },
) {
  kolejneZgloszenie += 1;
  return Number(
    db
      .prepare(
        `INSERT INTO zwroty_kanalu (kanal, zewnetrzne_id, zamowienie_id, zewnetrzne_zamowienie_id, status_kanalu,
           status, utworzono_w_kanale_at, zmieniono_w_kanale_at, doreczono_at, przewoznik, numer_nadania, powod,
           pozycje_json, zwrot_id, pobrano_at, aktualizacja_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        kanal,
        `zgl-${kolejneZgloszenie}`,
        zamowienieId,
        `zam-kanal-${kolejneZgloszenie}`,
        statusKanalu,
        status,
        utworzono,
        zmieniono,
        doreczono,
        'DPD',
        `NAD${kolejneZgloszenie}`,
        powod,
        JSON.stringify(pozycje),
        zwrotId,
        utworzono,
        utworzono,
      ).lastInsertRowid,
  );
}

function zwrot(zamowienieId, { oddane = null, korekta = null, pieniadze = [] } = {}) {
  const id = Number(
    db
      .prepare(
        `INSERT INTO zwroty (zamowienie_id, data, kwota, powod, pieniadze_oddane_at, korekta_numer, utworzony_at)
         VALUES (?, '2026-11-20', '45.00', 'Pomyłka przy zakupie', ?, ?, '2026-11-20T12:00:00.000Z')`,
      )
      .run(zamowienieId, oddane, korekta).lastInsertRowid,
  );
  db.prepare(
    "INSERT INTO zwroty_pozycje (zwrot_id, klucz_pozycji, nazwa, ilosc, kwota) VALUES (?, 'k', ?, 1, '45.00')",
  ).run(id, 'Klosz szklany');
  pieniadze.forEach((status, i) => {
    db.prepare(
      `INSERT INTO zwroty_pieniedzy (zwrot_id, kanal, payment_id, order_id, command_id, ladunek_json, kwota_gr, powod,
         status, zlecono_at, kto) VALUES (?, ?, ?, ?, ?, '{}', 4500, 'REFUND', ?, ?, 'operator')`,
    ).run(id, KANAL, `pay-${id}`, `ord-${id}`, `cmd-${id}-${i}`, status, `2026-11-2${i}T10:00:00.000Z`);
  });
  return id;
}

/** Zestaw z każdym przypadkiem kolejek; nazwy → klucze wierszy listy. */
function zestaw() {
  const bez = () => zamowienie();
  const w1 = zwrot(bez());
  const n = {
    zgA: `zg-${zgloszenie(bez(), { status: 'doreczony', doreczono: '2026-12-01T10:00:00.000Z', zmieniono: '2026-12-01T10:00:00.000Z' })}`,
    zgB: `zg-${zgloszenie(bez(), { status: 'nieznany', statusKanalu: 'SOME_NEW_STATUS' })}`,
    zgC: `zg-${zgloszenie(bez(), { status: 'doreczony', utworzono: '2026-08-20T09:00:00.000Z', doreczono: '2026-09-01T09:00:00.000Z', zmieniono: '2026-09-01T09:00:00.000Z' })}`,
    zgD: `zg-${zgloszenie(bez(), { status: 'w_drodze', statusKanalu: 'IN_TRANSIT', zmieniono: '2026-11-30T09:00:00.000Z' })}`,
    zgE: `zg-${zgloszenie(bez(), { status: 'zgloszony', statusKanalu: 'CREATED', utworzono: '2026-08-01T09:00:00.000Z' })}`,
    zgF: `zg-${zgloszenie(bez(), { status: 'pieniadze_oddane', statusKanalu: 'FINISHED' })}`,
    zgG: `zg-${zgloszenie(bez(), { status: 'odrzucony', statusKanalu: 'REJECTED' })}`,
    zgH: `zg-${zgloszenie(null, { status: 'doreczony', doreczono: '2026-12-01T10:00:00.000Z' })}`,
    zgI: `zg-${zgloszenie(db.prepare('SELECT zamowienie_id FROM zwroty WHERE id = ?').get(w1).zamowienie_id, { status: 'doreczony', doreczono: '2026-11-29T10:00:00.000Z', zwrotId: w1 })}`,
    w2: `zw-${zwrot(bez(), { pieniadze: ['CANCELED'] })}`,
    w3: `zw-${zwrot(bez(), { pieniadze: ['IN_PROGRESS'] })}`,
    w4: `zw-${zwrot(zamowienie({ faktura: true }), { oddane: '2026-11-21T10:00:00.000Z' })}`,
    w5: `zw-${zwrot(zamowienie({ faktura: true }), { oddane: '2026-11-21T10:00:00.000Z', korekta: 'KOR 1/2026' })}`,
    w6: `zw-${zwrot(bez(), { oddane: '2026-11-21T10:00:00.000Z' })}`,
    w7: `zw-${zwrot(bez())}`,
    w8: `zw-${zwrot(bez(), { pieniadze: ['PARTIAL', 'IN_PROGRESS'] })}`,
  };
  const nazwa = Object.fromEntries(Object.entries(n).map(([k, v]) => [v, k]));
  const kolejka = (k, teraz = TERAZ) =>
    stronaKolejki(db, { kolejka: k, strona: 1, teraz })
      .wiersze.map((w) => nazwa[w.klucz])
      .toSorted();
  return { n, kolejka };
}

describe('kolejki listy zwrotów', () => {
  it('osiem kolejek w stałej kolejności', () => {
    expect(KOLEJKI_ZWROTOW.map((k) => [k.klucz, k.etykieta])).toEqual([
      ['do-decyzji', 'Do decyzji'],
      ['w-drodze', 'W drodze'],
      ['do-rozliczenia', 'Do rozliczenia'],
      ['do-korekty', 'Do korekty'],
      ['zamkniete', 'Zamknięte'],
      ['archiwalne', 'Archiwalne'],
      ['bez-zamowienia', 'Bez zamówienia'],
      ['wszystkie', 'Wszystkie'],
    ]);
    expect(NA_STRONE).toBe(50);
  });

  it('każdy przypadek trafia do swojej kolejki, a liczniki zgadzają się z wierszami', () => {
    const { kolejka } = zestaw();
    expect(kolejka('do-decyzji')).toEqual(['w2', 'zgA', 'zgB']);
    expect(kolejka('w-drodze')).toEqual(['zgD']);
    expect(kolejka('do-rozliczenia')).toEqual(['w7', 'zgF', 'zgI']);
    expect(kolejka('do-korekty')).toEqual(['w4']);
    expect(kolejka('zamkniete')).toEqual(['w5', 'w6', 'zgG']);
    expect(kolejka('archiwalne')).toEqual(['zgC', 'zgE']);
    expect(kolejka('bez-zamowienia')).toEqual(['zgH']);
    expect(kolejka('wszystkie')).toHaveLength(16);
    expect(licznikiKolejek(db, { teraz: TERAZ })).toEqual({
      'do-decyzji': 3,
      'w-drodze': 1,
      'do-rozliczenia': 3,
      'do-korekty': 1,
      zamkniete: 3,
      archiwalne: 2,
      'bez-zamowienia': 1,
      wszystkie: 16,
    });
    expect(liczbaDoDecyzji(db, TERAZ)).toBe(3);
  });

  it('archiwalne nie liczą się do decyzji ani do drogi; po 60 dniach bez zmiany zgłoszenie przechodzi do archiwum', () => {
    const id = zamowienie();
    const doreczone = zgloszenie(id, {
      status: 'doreczony',
      utworzono: '2026-09-20T09:00:00.000Z',
      doreczono: '2026-10-05T09:00:00.000Z',
      zmieniono: '2026-10-05T09:00:00.000Z',
    });
    const wDrodze = zgloszenie(id, {
      status: 'w_drodze',
      statusKanalu: 'DISPATCHED',
      utworzono: '2026-10-05T09:00:00.000Z',
    });
    const przed = new Date('2026-12-04T08:00:00.000Z');
    const po = new Date('2026-12-04T10:00:00.000Z');
    expect(liczbaDoDecyzji(db, przed)).toBe(1);
    expect(licznikiKolejek(db, { teraz: przed })).toMatchObject({ 'do-decyzji': 1, 'w-drodze': 1, archiwalne: 0 });
    expect(liczbaDoDecyzji(db, po)).toBe(0);
    expect(licznikiKolejek(db, { teraz: po })).toMatchObject({ 'do-decyzji': 0, 'w-drodze': 0, archiwalne: 2 });
    expect(
      stronaKolejki(db, { kolejka: 'archiwalne', strona: 1, teraz: po })
        .wiersze.map((w) => w.klucz)
        .toSorted(),
    ).toEqual([`zg-${doreczone}`, `zg-${wDrodze}`].toSorted());
  });

  it('„Do korekty” to te same zwroty, co ostrzeżenie o korekcie', () => {
    zestaw();
    const zOstrzezen = zwrotyBezKorekty(db).map((w) => w.id);
    const zListy = stronaKolejki(db, { kolejka: 'do-korekty', strona: 1, teraz: TERAZ }).wiersze.map((w) => w.zwrotId);
    expect(zListy.toSorted()).toEqual(zOstrzezen.toSorted());
  });

  it('„Zamknięte” w SQL zgadza się z zwrotRozliczony na tych samych danych', () => {
    zestaw();
    // Dodatkowo: zwrot rozliczony powiązany ze zgłoszeniem i zwrot z korektą bez oddanych pieniędzy.
    const zf = zamowienie({ faktura: true });
    const rozliczony = zwrot(zf, { oddane: '2026-11-22T10:00:00.000Z', korekta: 'KOR 2/2026' });
    zgloszenie(zf, { status: 'pieniadze_oddane', statusKanalu: 'COMMISSION_REFUNDED', zwrotId: rozliczony });
    zwrot(zamowienie({ faktura: true }), { korekta: 'KOR 3/2026' });
    const wszystkie = db.prepare('SELECT * FROM zwroty').all();
    const rozliczone = wszystkie
      .filter((w) => {
        const z = pobierzZamowienie(db, w.zamowienie_id);
        return zwrotRozliczony(
          z,
          z.zwroty.find((x) => x.id === w.id),
        );
      })
      .map((w) => w.id)
      .toSorted((a, b) => a - b);
    expect(rozliczone.length).toBeGreaterThan(1);
    const zamkniete = stronaKolejki(db, { kolejka: 'zamkniete', strona: 1, teraz: TERAZ })
      .wiersze.map((w) => w.zwrotId)
      .filter((x) => x != null)
      .toSorted((a, b) => a - b);
    expect(zamkniete).toEqual(rozliczone);
  });

  it('zwrot z ostatnim zleceniem w toku nie jest ani do decyzji, ani do rozliczenia', () => {
    const { kolejka } = zestaw();
    for (const k of ['do-decyzji', 'do-rozliczenia', 'zamkniete', 'do-korekty']) {
      expect(kolejka(k)).not.toContain('w3');
      expect(kolejka(k)).not.toContain('w8');
    }
    expect(kolejka('wszystkie')).toEqual(expect.arrayContaining(['w3', 'w8']));
  });

  it('każdy z niezaliczonych statusów zlecenia daje „Do decyzji”', () => {
    for (const status of ['CANCELED', 'PARTIAL', 'VALIDATE_FAILED', 'odrzucony', 'wynik_nieznany']) {
      zwrot(zamowienie(), { pieniadze: [status] });
    }
    zwrot(zamowienie(), { pieniadze: ['SUCCESS'], oddane: '2026-11-25T10:00:00.000Z' });
    expect(licznikiKolejek(db, { teraz: TERAZ })).toMatchObject({ 'do-decyzji': 5, zamkniete: 1 });
  });
});

describe('wiersz listy', () => {
  it('zgłoszenie: zamówienie, pozycje, powód, status, doręczenie, termin decyzji i automatyczny zwrot, przesyłka, „Rozlicz”', () => {
    const id = zamowienie();
    const zg = zgloszenie(id, {
      status: 'doreczony',
      utworzono: '2026-11-28T09:00:00.000Z',
      doreczono: '2026-12-01T10:00:00.000Z',
      pozycje: [
        { offerId: '7001', nazwa: 'Abażur lniany', ilosc: 2, cenaGr: 4500, klucz: null },
        { offerId: '7002', nazwa: 'Klosz szklany', ilosc: 1, cenaGr: 3900, klucz: null },
      ],
    });
    const [w] = stronaKolejki(db, { kolejka: 'do-decyzji', strona: 1, teraz: TERAZ }).wiersze;
    expect(w).toMatchObject({
      klucz: `zg-${zg}`,
      zamowienieId: id,
      numer: `PC-${kolejnyNumer}`,
      kanal: KANAL,
      data: '2026-11-28T09:00:00.000Z',
      pozycje: [
        { nazwa: 'Abażur lniany', ilosc: 2 },
        { nazwa: 'Klosz szklany', ilosc: 1 },
      ],
      powod: 'Nie podoba się',
      status: 'Doręczony',
      doreczono: '2026-12-01T10:00:00.000Z',
      termin: '2026-12-08',
      terminOpis: 'za 5 dni',
      zwrotAutomatyczny: '2026-12-09',
      przesylka: `DPD NAD${kolejneZgloszenie}`,
      akcja: { etykieta: 'Rozlicz', href: `/zamowienia/${id}/zwrot?zgloszenie=${zg}` },
    });
  });

  it('zwrot bez zgłoszenia: kolumny zgłoszenia puste, pozycje ze zwrotu, akcja „Zwrot”', () => {
    const id = zamowienie();
    const zw = zwrot(id);
    const [w] = stronaKolejki(db, { kolejka: 'do-rozliczenia', strona: 1, teraz: TERAZ }).wiersze;
    expect(w).toMatchObject({
      klucz: `zw-${zw}`,
      zwrotId: zw,
      zamowienieId: id,
      pozycje: [{ nazwa: 'Klosz szklany', ilosc: 1 }],
      powod: 'Pomyłka przy zakupie',
      doreczono: null,
      termin: null,
      zwrotAutomatyczny: null,
      przesylka: '',
      akcja: { etykieta: 'Zwrot', href: `/zamowienia/${id}/zwrot` },
    });
  });

  it('prowizja zwrócona: suma rabatów GRANTED zamówienia; inne statusy i inne zamówienia się nie liczą', () => {
    let n = 0;
    const rabatZamowienia = (zamowienieId, kwotaGr, status = 'GRANTED') => {
      n += 1;
      db.prepare(
        `INSERT INTO zwroty_rabaty (kanal, zewnetrzne_id, zamowienie_id, line_item_id, offer_id, ilosc, kwota_gr,
           status, typ, utworzono_w_kanale_at) VALUES (?, ?, ?, ?, '7001', 1, ?, ?, 'AUTOMATIC', '2026-11-26T10:00:00Z')`,
      ).run(KANAL, `rabat-${n}`, zamowienieId, `linia-${n}`, kwotaGr, status);
    };
    const id = zamowienie();
    const inne = zamowienie();
    const bez = zamowienie();
    zgloszenie(id, { status: 'w_drodze', statusKanalu: 'IN_TRANSIT' });
    zgloszenie(inne, { status: 'w_drodze', statusKanalu: 'IN_TRANSIT' });
    zgloszenie(bez, { status: 'w_drodze', statusKanalu: 'IN_TRANSIT' });
    zgloszenie(null, { status: 'w_drodze', statusKanalu: 'IN_TRANSIT' });
    rabatZamowienia(id, 624);
    rabatZamowienia(id, 2117);
    rabatZamowienia(id, 5000, 'REJECTED');
    rabatZamowienia(inne, 300);
    rabatZamowienia(bez, 900, 'PENDING');
    rabatZamowienia(null, 777);
    const prowizja = Object.fromEntries(
      stronaKolejki(db, { kolejka: 'wszystkie', strona: 1, teraz: TERAZ }).wiersze.map((w) => [
        String(w.zamowienieId),
        w.prowizjaZwroconaGr,
      ]),
    );
    expect(prowizja).toEqual({ [id]: 2741, [inne]: 300, [bez]: null, null: null });
  });

  it('zgłoszenie bez zamówienia pokazuje numer zamówienia z kanału i nie ma akcji', () => {
    zgloszenie(null, { status: 'w_drodze', statusKanalu: 'IN_TRANSIT' });
    const [w] = stronaKolejki(db, { kolejka: 'bez-zamowienia', strona: 1, teraz: TERAZ }).wiersze;
    expect(w).toMatchObject({ zamowienieId: null, numer: `zam-kanal-${kolejneZgloszenie}`, akcja: null });
  });

  it('kanał bez zwrotów z API nie ma daty automatycznego zwrotu', () => {
    const id = zamowienie({ kanal: 'sklep_polcien' });
    zgloszenie(id, { status: 'doreczony', doreczono: '2026-12-01T10:00:00.000Z', kanal: 'sklep_polcien' });
    const [w] = stronaKolejki(db, { kolejka: 'do-decyzji', strona: 1, teraz: TERAZ }).wiersze;
    expect(w).toMatchObject({ termin: '2026-12-08', zwrotAutomatyczny: null });
  });

  it('opis terminu: za N dni, dziś, po terminie', () => {
    expect(opisTerminu('2026-12-08', new Date('2026-12-03T10:00:00.000Z'))).toBe('za 5 dni');
    expect(opisTerminu('2026-12-08', new Date('2026-12-07T10:00:00.000Z'))).toBe('za 1 dzień');
    // 23:30 UTC 7.12 to już 8.12 w Warszawie.
    expect(opisTerminu('2026-12-08', new Date('2026-12-07T23:30:00.000Z'))).toBe('dziś');
    expect(opisTerminu('2026-12-08', new Date('2026-12-08T22:59:00.000Z'))).toBe('dziś');
    expect(opisTerminu('2026-12-08', new Date('2026-12-08T23:00:00.000Z'))).toBe('po terminie');
    expect(opisTerminu(null, new Date())).toBeNull();
  });
});

describe('stronicowanie', () => {
  it('50 wierszy na stronę, strona spoza zakresu = ostatnia', () => {
    const id = zamowienie();
    for (let i = 0; i < 51; i += 1) {
      zgloszenie(id, {
        status: 'w_drodze',
        statusKanalu: 'IN_TRANSIT',
        utworzono: `2026-11-${String(1 + (i % 28)).padStart(2, '0')}T09:00:00.000Z`,
      });
    }
    const s1 = stronaKolejki(db, { kolejka: 'w-drodze', strona: 1, teraz: TERAZ });
    expect(s1).toMatchObject({ strona: 1, stron: 2, lacznie: 51 });
    expect(s1.wiersze).toHaveLength(50);
    const s2 = stronaKolejki(db, { kolejka: 'w-drodze', strona: 9, teraz: TERAZ });
    expect(s2).toMatchObject({ strona: 2, stron: 2, lacznie: 51 });
    expect(s2.wiersze).toHaveLength(1);
    const klucze = new Set([...s1.wiersze, ...s2.wiersze].map((w) => w.klucz));
    expect(klucze.size).toBe(51);
  });

  it('nieznana kolejka nie jest przyjmowana', () => {
    expect(() => stronaKolejki(db, { kolejka: 'cokolwiek', strona: 1, teraz: TERAZ })).toThrow();
  });
});
