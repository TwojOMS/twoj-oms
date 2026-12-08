// `ofertaAllegroKarty(db, kartaId, konto, { opis })`: sekcje podane w opcji zastępują opis z bazy (podgląd
// niezapisanego opisu), a bez opcji wynik jest dokładnie taki, jak liczyła go pętla ofert i podgląd ofert.
// Dane zmyślone: lampy „Pracownia Półcień”, kategoria demo 257 „Lampy”.
import { afterEach, describe, expect, it } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { modulyDla } from '../../../src/moduly/lista.ts';
import { ENV_DEMO } from '../../../scripts/demo-dane.mjs';
import { utworzKarte } from '../../../src/oms/db/magazyn.js';
import { ustawieniaOfertKonta, zapiszUstawieniaOfertKonta } from '../../../src/oms/db/oferty-kanalow.ts';
import { ofertaAllegroKarty } from '../../../src/moduly/magazyn/services/tresc-oferty-allegro.js';
import { znakInstalacji } from '../../../src/moduly/magazyn/services/petla-ofert.js';
import { ofertaAllegroZKarty, ZNACZNIK_WGRANIA } from '../../../src/domena/allegro-oferta-z-karty.js';

const KANAL = 'allegro';
const KONTO = { klucz: KANAL, nazwa: 'Półcień Allegro', srodowisko: 'produkcja' };
const T0 = '2026-11-14T08:00:00.000Z';
const TERAZ = '2026-11-14T12:30:00.000Z';
const KAT = '257';
const BEZPIECZENSTWO = JSON.stringify({ typ: 'TEXT', tekst: 'Nie zostawiaj włączonej lampy bez nadzoru.' });
const OPIS_Z_BAZY = { sekcje: [{ elementy: [{ typ: 'tekst', html: '<p>Lampa z mlecznym kloszem.</p>' }] }] };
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
      slownik: [{ id: '11323_1', wartosc: 'Nowy' }],
    },
  ],
};

const bazy = [];
afterEach(() => {
  for (const db of bazy.splice(0)) if (db.isOpen) db.close();
});

/** Karta wpisana ręcznie: kategoria z mapy, opis kategorii w pamięci konta, reguła „Stan”, dwa zdjęcia, opis. */
function baza() {
  const db = openOmsDb(':memory:', { moduly: modulyDla(ENV_DEMO) });
  bazy.push(db);
  const id = utworzKarte(
    db,
    {
      nazwa: 'Lampa stołowa Gliwka z kloszem',
      cena_gr: 5900,
      stawka_vat: '23',
      kategoria_glowna: 'Lampy stołowe',
      opis_sekcje_json: JSON.stringify(OPIS_Z_BAZY),
    },
    { at: T0 },
  );
  db.prepare('UPDATE karty_produktow SET informacja_bezpieczenstwa = ? WHERE id = ?').run(BEZPIECZENSTWO, id);
  const zdj =
    db.prepare(`INSERT INTO zdjecia_kart (karta_id, kolejnosc, zrodlo, adres_zrodlowy, sha256, typ, ai, ai_reczne, utworzono_at)
    VALUES (?, ?, 'reczne', ?, NULL, 'image/jpeg', 0, 1, ?)`);
  for (let i = 0; i < 2; i++) zdj.run(id, i, `https://polcien.example.invalid/gliwka-${i + 1}.jpg`, T0);
  db.prepare(
    `INSERT INTO allegro_mapa_kategorii (kategoria_karty, srodowisko, kategoria_allegro_id) VALUES ('Lampy stołowe', 'produkcja', ?)`,
  ).run(KAT);
  db.prepare(
    `INSERT INTO allegro_reguly_parametrow (srodowisko, kategoria_allegro_id, parametr_id, rodzaj, wartosc_json, pole,
    zmieniono_at) VALUES ('produkcja', ?, '11323', 'stala', ?, NULL, ?)`,
  ).run(KAT, JSON.stringify({ valuesIds: ['11323_1'] }), T0);
  const { sciezka, ...parametry } = OPIS_KATEGORII;
  db.prepare(
    `INSERT INTO kanaly_kategorie (polaczenie, kategoria_id, sciezka_json, parametry_json, pobrano_at) VALUES (?, ?, ?, ?, ?)`,
  ).run(KANAL, KAT, JSON.stringify(sciezka), JSON.stringify(parametry), T0);
  zapiszUstawieniaOfertKonta(
    db,
    KANAL,
    {
      narzutProcent: 0,
      stalaIlosc: 5,
      czasWysylkiDni: 2,
      cennikDostaw: 'cennik-1',
      stawkaVat: '23',
      zwrotyId: 'zwrot-1',
      reklamacjeId: 'rekl-1',
      producentId: 'prod-konta',
    },
    { teraz: T0 },
  );
  return { db, id };
}

const zdjeciaKarty = (db, id) =>
  db
    .prepare(
      'SELECT id, kolejnosc, adres_zrodlowy, sha256, typ, ai, ai_reczne FROM zdjecia_kart WHERE karta_id = ? ORDER BY kolejnosc, id',
    )
    .all(id);

/** Wynik „sprzed zmiany”: to samo wejście domeny złożone ręcznie z opisem z bazy. */
function oczekiwanyWynik(db, id) {
  const wiersz = db.prepare('SELECT * FROM karty_produktow WHERE id = ?').get(id);
  const karta = { ...wiersz, opis: JSON.parse(wiersz.opis_sekcje_json) };
  const wynik = ofertaAllegroZKarty({
    karta,
    kategorieKarty: ['Lampy stołowe'],
    zdjecia: zdjeciaKarty(db, id),
    daneImportu: null,
    kartaAllegro: null,
    mapaKategorii: [{ kategoriaKarty: 'Lampy stołowe', kategoriaAllegroId: KAT }],
    reguly: [
      {
        kategoriaAllegroId: KAT,
        parametrId: '11323',
        rodzaj: 'stala',
        wartosc: JSON.stringify({ valuesIds: ['11323_1'] }),
        pole: null,
        przelicznik: null,
      },
    ],
    opisyKategorii: { [KAT]: OPIS_KATEGORII },
    marki: [],
    ofertyKarty: [],
    katalog: null,
    teraz: TERAZ,
    konto: KONTO,
    znakInstalacji: znakInstalacji(db),
    ustawienia: ustawieniaOfertKonta(db, KANAL),
    wgraneZdjecia: [],
    producenciMarek: [],
    ilosc: undefined,
    wyjatekCennika: null,
    recznaGr: null,
    tworzenie: false,
  });
  return { karta, ...wynik, bezKonta: false, ilosc: null };
}

const bezSzkicu = ({ szkic, ...reszta }) => reszta;

const SEKCJE_Z_OPCJI = [
  {
    elementy: [
      { typ: 'tekst', html: '<p>Abażur lniany, niezapisany szkic.</p>' },
      { typ: 'zdjecie', adres: 'https://polcien.example.invalid/gliwka-2.jpg' },
    ],
  },
];

describe('ofertaAllegroKarty — opis z opcji', () => {
  it('bez opcji wynik jest identyczny jak przed zmianą (opis z bazy)', () => {
    const { db, id } = baza();
    const oczekiwane = oczekiwanyWynik(db, id);
    expect(oczekiwane.bledy).toEqual([]);
    expect(oczekiwane.zadanie).not.toBeNull();
    for (const w of [
      ofertaAllegroKarty(db, id, KONTO, { teraz: TERAZ }),
      ofertaAllegroKarty(db, id, KONTO, { teraz: TERAZ, opis: undefined }),
    ]) {
      expect(bezSzkicu(w)).toEqual(bezSzkicu(oczekiwane));
      expect(w.szkic).toEqual(oczekiwane.szkic);
    }
  });

  it('opis z poprzedniego wywołania nie przecieka do następnego bez opcji', () => {
    const { db, id } = baza();
    const opcje = { teraz: TERAZ, opis: SEKCJE_Z_OPCJI };
    const zOpcja = ofertaAllegroKarty(db, id, KONTO, opcje);
    expect(zOpcja.zadanie.description.sections[0].items[0].content).toBe('<p>Abażur lniany, niezapisany szkic.</p>');
    expect(opcje.opis).toBe(SEKCJE_Z_OPCJI);
    const potem = ofertaAllegroKarty(db, id, KONTO, { teraz: TERAZ });
    expect(bezSzkicu(potem)).toEqual(bezSzkicu(oczekiwanyWynik(db, id)));
    expect(potem.szkic.description.sections[0].items[0].content).toBe('<p>Lampa z mlecznym kloszem.</p>');
  });

  it('z opcją opis w zadaniu i szkicu pochodzi z opcji, zdjęcie opisu zamienione jak dla opisu z bazy', () => {
    const { db, id } = baza();
    const [, z2] = zdjeciaKarty(db, id);
    const w = ofertaAllegroKarty(db, id, KONTO, { teraz: TERAZ, opis: SEKCJE_Z_OPCJI });
    const opis = {
      sections: [
        {
          items: [
            { type: 'TEXT', content: '<p>Abażur lniany, niezapisany szkic.</p>' },
            { type: 'IMAGE', url: `${ZNACZNIK_WGRANIA}${z2.id}` },
          ],
        },
      ],
    };
    expect(w.bledy).toEqual([]);
    expect(w.zadanie.description).toEqual(opis);
    expect(w.szkic.description).toEqual(opis);
    // Baza bez zmian — opis z opcji niczego nie zapisuje.
    expect(
      JSON.parse(db.prepare('SELECT opis_sekcje_json FROM karty_produktow WHERE id = ?').get(id).opis_sekcje_json),
    ).toEqual(OPIS_Z_BAZY);
  });

  it('opis z opcji przechodzi tę samą walidację co opis z bazy: zła sekcja → błąd opisu i description null', () => {
    const { db, id } = baza();
    const tekst = { typ: 'tekst', html: '<p>Klosz.</p>' };
    const w = ofertaAllegroKarty(db, id, KONTO, { teraz: TERAZ, opis: [{ elementy: [tekst, tekst, tekst] }] });
    expect(w.bledy.map((b) => b.kod)).toEqual(['opis']);
    expect(w.zadanie).toBeNull();
    expect(w.szkic.description).toBeNull();
  });

  it('bez konta opis z opcji też trafia do szkicu', () => {
    const { db, id } = baza();
    const w = ofertaAllegroKarty(db, id, null, { teraz: TERAZ, opis: SEKCJE_Z_OPCJI });
    expect(w.bezKonta).toBe(true);
    expect(w.zadanie).toBeNull();
    expect(w.szkic.description.sections[0].items[0].content).toBe('<p>Abażur lniany, niezapisany szkic.</p>');
  });
});
