// Podgląd opisu „jak na Allegro” z edytora (szablon i karta): fragment HTML z sekcji z żądania, zdjęcia lokalne,
// blokady z domeny i puste miejsca na zdjęcia; trasa tylko czyta. Klienci Allegro to atrapy bez żadnego wywołania;
// dane zmyślone („Pracownia Półcień”, lampy, abażury).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { definicjeKanalowHistoryczne } from '../../pomoc/przykladowe-definicje-kanalow.js';
import { utworzKarte } from '../../../src/oms/db/magazyn.js';
import { zapiszUstawieniaOfertKonta } from '../../../src/oms/db/oferty-kanalow.ts';
import { znakInstalacji } from '../../../src/moduly/magazyn/services/oferty-wspolne.js';
import { zapiszSzablonOpisu } from '../../../src/moduly/magazyn/services/szablony-opisow.js';
import { opisKategorii } from '../../../src/domena/tresc-oferty-allegro.js';
import { kategoriaAllegroDemo, parametryKategoriiAllegroDemo } from '../../../scripts/demo-dane-katalog.mjs';
import { zalozKonto, ustawUprawnienia } from '../../../src/core/bezpieczenstwo/konta.js';
import { podpisz, NAZWA_CIASTECZKA_OMS } from '../../../src/core/bezpieczenstwo/sesja.js';
import { wczytajSekret } from '../../../src/core/bezpieczenstwo/sekret-sesji.js';

const KONTO = 'allegro_polcien';
const T0 = '2026-11-14T08:00:00.000Z';
const ADRES = '/magazyn/oferty/podglad-opisu';
const SHA = ['a', 'b', 'c', 'd'].map((z) => z.repeat(64));
const auth = {
  authorization: `Basic ${Buffer.from('operator:atrapa').toString('base64')}`,
  origin: 'http://localhost',
};

let db, app, klienci, konta;
const podglad = (cialo, headers = auth) => app.inject({ method: 'POST', url: ADRES, payload: cialo, headers });
const tekst = (html) => ({ typ: 'tekst', html });
const zdjecie = (adres) => ({ typ: 'zdjecie', adres });

const atrapa = () => {
  const brakWywolan = () =>
    vi.fn(async () => {
      throw new Error('podgląd nie woła Allegro');
    });
  return {
    podgladOplat: brakWywolan(),
    pobierzKategorie: brakWywolan(),
    pobierzParametryKategorii: brakWywolan(),
    utworzOferte: brakWywolan(),
    zmienOferte: brakWywolan(),
    zmienStatusOferty: brakWywolan(),
    komendaIlosci: brakWywolan(),
    komendaCeny: brakWywolan(),
    pobierzOferte: brakWywolan(),
    wgrajZdjecie: brakWywolan(),
  };
};

/**
 * Karta lampy z zapisanym opisem i `zdjecia` zdjęciami: adres źródłowy poza Allegro i kopia w magazynie OMS
 * (plik `<sha>.jpg`), tak jak po pobraniu treści.
 */
function karta({ zdjecia = 2, kategoria = 'Lampy stołowe', nazwa = 'Lampa stołowa Gliwka' } = {}) {
  const id = utworzKarte(
    db,
    {
      nazwa,
      sku: `GLW-${Math.random().toString(36).slice(2, 8)}`,
      cena_gr: 12900,
      stawka_vat: '23',
      marka: 'Pracownia Półcień',
      kategoria_glowna: kategoria,
      szerokosc_mm: 255,
      opis_sekcje_json: JSON.stringify({ sekcje: [{ elementy: [tekst('<p>Opis zapisany w bazie.</p>')] }] }),
    },
    { at: T0 },
  );
  db.prepare('UPDATE karty_produktow SET informacja_bezpieczenstwa = ? WHERE id = ?').run(
    JSON.stringify({ typ: 'TEXT', tekst: 'Nie zostawiaj włączonej lampy bez nadzoru.' }),
    id,
  );
  const zdj = db.prepare(`INSERT INTO zdjecia_kart (karta_id, kolejnosc, zrodlo, adres_zrodlowy, plik, sha256, typ,
    rozmiar, ai, ai_reczne, utworzono_at) VALUES (?, ?, 'reczne', ?, ?, ?, 'image/jpeg', 100, 0, 1, ?)`);
  for (let i = 0; i < zdjecia; i++)
    zdj.run(id, i, `https://polcien.example.invalid/gliwka-${id}-${i + 1}.jpg`, `${SHA[i]}.jpg`, SHA[i], T0);
  return id;
}
const zrodlo = (id, n) => `https://polcien.example.invalid/gliwka-${id}-${n}.jpg`;

const serwer = () =>
  buildOmsServer({
    db,
    config: { auth: { user: 'operator', pass: 'atrapa' }, definicje: definicjeKanalowHistoryczne },
    magazyn: { stan: () => ({ trwa: false, kanaly: [] }) },
    nadpisania: {
      'kanaly.klienciKanalow': klienci,
      'kanaly.repozytoriumKanalow': {
        listaTypu: (typ) => (typ === 'allegro' ? konta : []),
        zapisyZablokowane: () => false,
        konfliktKlucza: () => false,
      },
    },
  });

/** Zalogowane konto bez administratora z podanymi ekranami. */
async function zalogowany(login, ekrany) {
  const id = zalozKonto(db, { login, imie: 'Jan', haslo: 'test', rola: 'sprzedaz' });
  ustawUprawnienia(db, id, ekrany);
  return {
    origin: 'http://localhost',
    cookie: `${NAZWA_CIASTECZKA_OMS}=${podpisz(login, wczytajSekret(db), Date.now(), 0)}`,
  };
}

/** Wszystko, co podgląd mógłby zapisać: licznik zmian połączenia i liczby wierszy. */
const stanBazy = () => ({
  zmiany: db.prepare('SELECT total_changes() AS n').get().n,
  ...Object.fromEntries(
    ['karty_produktow', 'szablony_opisow', 'oferty_kanalow', 'zdjecia_kart', 'zdjecia_kart_allegro'].map((t) => [
      t,
      db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n,
    ]),
  ),
  opisy: db.prepare('SELECT id, opis_sekcje_json FROM karty_produktow ORDER BY id').all(),
});

beforeEach(async () => {
  db = openOmsDb(':memory:');
  klienci = { [KONTO]: atrapa() };
  konta = [{ klucz: KONTO, nazwa: 'Półcień', autoryzacja: 'polaczone', srodowisko: 'produkcja' }];
  app = serwer();
  await app.ready();
  db.prepare(
    `INSERT INTO allegro_mapa_kategorii (kategoria_karty, srodowisko, kategoria_allegro_id) VALUES (?, 'produkcja', ?)`,
  ).run('Lampy stołowe', '257');
  const regula =
    db.prepare(`INSERT INTO allegro_reguly_parametrow (srodowisko, kategoria_allegro_id, parametr_id, rodzaj,
    wartosc_json, pole, zmieniono_at) VALUES ('produkcja', '257', ?, ?, ?, ?, ?)`);
  regula.run('11323', 'stala', JSON.stringify({ valuesIds: ['11323_1'] }), null, T0);
  regula.run('248811', 'pole', null, 'marka', T0);
  db.prepare(
    `INSERT INTO allegro_marki (marka, srodowisko, parametr_id, wartosc_id, kategorie_sprawdzone_json, zmieniono_at)
    VALUES ('Pracownia Półcień', 'produkcja', '248811', '248811_9001', '["257"]', ?)`,
  ).run(T0);
  db.prepare(
    `INSERT INTO allegro_marki_gpsr (marka, konto, zrodlo, zmieniono_at) VALUES ('Pracownia Półcień', ?, 'konto', ?)`,
  ).run(KONTO, T0);
  const opis = opisKategorii(['5', '256', '257'].map(kategoriaAllegroDemo), parametryKategoriiAllegroDemo('257'));
  db.prepare(
    `INSERT INTO kanaly_kategorie (polaczenie, kategoria_id, sciezka_json, parametry_json, pobrano_at) VALUES (?, '257', ?, ?, ?)`,
  ).run(
    KONTO,
    JSON.stringify(opis.sciezka),
    JSON.stringify({
      wersja: opis.wersja,
      lisc: opis.lisc,
      tworzenieProduktu: opis.tworzenieProduktu,
      parametry: opis.parametry,
    }),
    new Date().toISOString(),
  );
  zapiszUstawieniaOfertKonta(
    db,
    KONTO,
    {
      narzutProcent: 0,
      stalaIlosc: 5,
      czasWysylkiDni: 2,
      cennikDostaw: 'cennik-1',
      stawkaVat: '23',
      zwrotyId: 'zwrot-1',
      reklamacjeId: 'rekl-1',
      producentId: 'prod-konta',
      slowniki: {
        pobranoAt: T0,
        cenniki: [{ id: 'cennik-1', nazwa: 'Pracownia Półcień — standard' }],
        zwroty: [],
        reklamacje: [],
        gwarancje: [],
        producenci: [],
        osoby: [],
      },
    },
    { teraz: T0 },
  );
});
afterEach(async () => {
  await app.close();
  db.close();
});

describe('podgląd opisu jak na Allegro', () => {
  it('szablon z produktem: nazwa, cena, lokalne zdjęcia i tekst sekcji z żądania', async () => {
    const id = karta();
    const r = await podglad({
      rodzaj: 'szablon',
      kartaId: id,
      konto: KONTO,
      sekcje: [{ elementy: [tekst('<h2>Klosz z mlecznego szkła</h2>'), zdjecie('karta:2')] }],
    });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('data-podglad-opisu');
    expect(r.body).toContain('Lampa stołowa Gliwka');
    expect(r.body).toContain('129,00 zł');
    expect(r.body).toContain('<h2>Klosz z mlecznego szkła</h2>');
    expect(r.body).not.toContain('Opis zapisany w bazie');
    // Galeria i zdjęcie sekcji z magazynu OMS — nic z Allegro ani znaczników wgrania.
    expect(r.body).toContain(`class="opa-galeria-duze" src="/magazyn/zdjecia/${SHA[0]}.jpg"`);
    expect(r.body).toContain(`src="/magazyn/zdjecia/${SHA[1]}.jpg" alt="Zdjęcie w sekcji 1"`);
    expect(r.body).not.toContain('oms-zdjecie:');
    expect(r.body).not.toContain('polcien.example.invalid');
    expect(r.body).toContain(`<option value="${KONTO}" selected>Półcień</option>`);
    for (const f of Object.values(klienci[KONTO])) expect(f).not.toHaveBeenCalled();
  });

  it('karta z opisem w bazie i innymi sekcjami w żądaniu → widać sekcje z żądania', async () => {
    const id = karta();
    const r = await podglad({
      rodzaj: 'karta',
      kartaId: id,
      konto: KONTO,
      sekcje: [{ elementy: [tekst('<p>Abażur lniany, niezapisany.</p>'), zdjecie(zrodlo(id, 1))] }],
    });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('<p>Abażur lniany, niezapisany.</p>');
    expect(r.body).not.toContain('Opis zapisany w bazie');
    expect(r.body).toContain(`src="/magazyn/zdjecia/${SHA[0]}.jpg" alt="Zdjęcie w sekcji 1"`);
  });

  it('zdjęcie z Allegro z plikiem w magazynie OMS pokazuje plik, bez pliku zostaje adres Allegro', async () => {
    const id = karta({ zdjecia: 0 });
    const allegro = [
      'https://a.allegroimg.com/original/abazur-1.jpg',
      'https://a.allegroimg.com/original/abazur-2.jpg',
    ];
    db.prepare(
      `INSERT INTO zdjecia_kart (karta_id, kolejnosc, zrodlo, adres_zrodlowy, plik, sha256, typ, rozmiar, ai,
      ai_reczne, utworzono_at) VALUES (?, 0, 'allegro', ?, ?, ?, 'image/jpeg', 100, 0, 0, ?)`,
    ).run(id, allegro[0], `${SHA[2]}.jpg`, SHA[2], T0);
    db.prepare(
      `INSERT INTO zdjecia_kart (karta_id, kolejnosc, zrodlo, adres_zrodlowy, ai, ai_reczne, utworzono_at)
      VALUES (?, 1, 'allegro', ?, 0, 0, ?)`,
    ).run(id, allegro[1], T0);
    const r = await podglad({
      rodzaj: 'karta',
      kartaId: id,
      konto: KONTO,
      sekcje: [{ elementy: [tekst('<p>A</p>')] }],
    });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain(`class="opa-galeria-duze" src="/magazyn/zdjecia/${SHA[2]}.jpg"`);
    expect(r.body).toContain(`src="${allegro[1]}" alt="Zdjęcie 2"`);
    expect(r.body).not.toContain(allegro[0]);
  });

  it('karta bez kategorii → 200, lista blokad i podgląd', async () => {
    const id = karta({ kategoria: 'Kinkiety bez mapy', nazwa: 'Kinkiet Półcień' });
    const r = await podglad({
      rodzaj: 'karta',
      kartaId: id,
      konto: KONTO,
      sekcje: [{ elementy: [tekst('<p>Kinkiet.</p>')] }],
    });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('Tej oferty nie da się jeszcze wystawić:');
    expect(r.body).toMatch(/kategori/i);
    expect(r.body).toContain('class="opa-oferta"');
    expect(r.body).toContain('Kinkiet Półcień');
    expect(r.body).toContain('<p>Kinkiet.</p>');
  });

  it('karta:3 przy dwóch zdjęciach → szara ramka i blokada „Sekcja 1: produkt nie ma 3. zdjęcia”', async () => {
    const id = karta({ zdjecia: 2 });
    const r = await podglad({
      rodzaj: 'szablon',
      kartaId: id,
      konto: KONTO,
      sekcje: [{ elementy: [tekst('<p>Ramka.</p>'), zdjecie('karta:3')] }],
    });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('Brak zdjęcia w tym miejscu');
    expect(r.body).toContain('Sekcja 1: produkt nie ma 3. zdjęcia');
    expect(r.body).toContain('Tej oferty nie da się jeszcze wystawić:');
  });

  it('pusty slot szablonu też daje szarą ramkę i blokadę', async () => {
    const id = karta({ zdjecia: 1 });
    const r = await podglad({
      rodzaj: 'szablon',
      kartaId: id,
      konto: KONTO,
      sekcje: [{ elementy: [tekst('<p>Jeden.</p>')] }, { elementy: [zdjecie('')] }],
    });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('Brak zdjęcia w tym miejscu');
    expect(r.body).toContain('Sekcja 2: nie wybrano zdjęcia');
  });

  it('bez konta Allegro → „Podłącz konto Allegro…” z odnośnikiem do ustawień', async () => {
    konta = [];
    const id = karta();
    const r = await podglad({ rodzaj: 'karta', kartaId: id, konto: null, sekcje: [{ elementy: [tekst('<p>A</p>')] }] });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('Podłącz konto Allegro, żeby zobaczyć podgląd');
    expect(r.body).toContain('href="/ustawienia/integracje/allegro"');
    expect(r.body).not.toContain('data-opa-konto');
    expect(r.body).not.toContain('class="opa-oferta"');
  });

  it('szablon bez kartaId → „Wybierz produkt…”', async () => {
    const r = await podglad({
      rodzaj: 'szablon',
      kartaId: null,
      konto: null,
      sekcje: [{ elementy: [tekst('<p>A</p>')] }],
    });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('Wybierz produkt, żeby zobaczyć podgląd');
    expect(r.body).toContain('data-opa-konto');
    expect(r.body).not.toContain('class="opa-oferta"');
  });

  it('zły JSON, złe ciało i złe sekcje → 400', async () => {
    const id = karta();
    const zly = await app.inject({
      method: 'POST',
      url: ADRES,
      payload: '{"rodzaj": "karta",',
      headers: { ...auth, 'content-type': 'application/json' },
    });
    expect(zly.statusCode).toBe(400);
    expect((await podglad({ rodzaj: 'karta', kartaId: id, sekcje: 'nie tablica' })).statusCode).toBe(400);
    expect((await podglad({ rodzaj: 'inny', kartaId: id, sekcje: [] })).statusCode).toBe(400);
    const zleSekcje = await podglad({
      rodzaj: 'karta',
      kartaId: id,
      sekcje: [{ elementy: [zdjecie('https://obcy.example.invalid/x.jpg')] }],
    });
    expect(zleSekcje.statusCode).toBe(400);
    expect(zleSekcje.body).toContain('opa-blad');
    const zlySlot = await podglad({ rodzaj: 'szablon', kartaId: id, sekcje: [{ elementy: [zdjecie('karta:99')] }] });
    expect(zlySlot.statusCode).toBe(400);
  });

  it('dostęp: szablon jak ekran szablonów, karta jak odczyt karty', async () => {
    const id = karta();
    const cialo = (rodzaj) => ({ rodzaj, kartaId: id, konto: KONTO, sekcje: [{ elementy: [tekst('<p>A</p>')] }] });
    const sprzedawca = await zalogowany('sprzedawca', ['magazyn']);
    expect((await podglad(cialo('szablon'), sprzedawca)).statusCode).toBe(403);
    const karty = await podglad(cialo('karta'), sprzedawca);
    expect(karty.statusCode).toBe(200);
    expect(karty.body).toContain('Lampa stołowa Gliwka');
    const zUstawieniami = await zalogowany('kierownik', ['magazyn', 'ustawienia']);
    expect((await podglad(cialo('szablon'), zUstawieniami)).statusCode).toBe(200);
    const bezMagazynu = await zalogowany('pakowacz', ['zamowienia']);
    expect((await podglad(cialo('karta'), bezMagazynu)).statusCode).toBe(403);
    expect((await podglad(cialo('szablon'), bezMagazynu)).statusCode).toBe(403);
  });

  it('konto z samymi Ustawieniami: ekran szablonów i podgląd szablonu tak, karta nie', async () => {
    const id = karta();
    const ksiegowa = await zalogowany('ksiegowa', ['ustawienia']);
    const ekran = await app.inject({ method: 'GET', url: '/magazyn/ustawienia/szablony-opisow', headers: ksiegowa });
    expect(ekran.statusCode).toBe(200);
    const sekcje = [{ elementy: [tekst('<p>Szablon lampy.</p>'), zdjecie('karta:1')] }];
    const bezProduktu = await podglad({ rodzaj: 'szablon', kartaId: null, konto: null, sekcje }, ksiegowa);
    expect(bezProduktu.statusCode).toBe(200);
    expect(bezProduktu.body).toContain('Wybierz produkt, żeby zobaczyć podgląd');
    const zProduktem = await podglad({ rodzaj: 'szablon', kartaId: id, konto: KONTO, sekcje }, ksiegowa);
    expect(zProduktem.statusCode).toBe(200);
    expect(zProduktem.body).toContain('<p>Szablon lampy.</p>');
    expect(zProduktem.body).toContain(`src="/magazyn/zdjecia/${SHA[0]}.jpg" alt="Zdjęcie w sekcji 1"`);
    const naKarcie = await podglad(
      { rodzaj: 'karta', kartaId: id, konto: KONTO, sekcje: [{ elementy: [tekst('<p>A</p>')] }] },
      ksiegowa,
    );
    expect(naKarcie.statusCode).toBe(403);
    expect(naKarcie.body).not.toContain('Lampa stołowa Gliwka');
  });

  it('odnośniki blokad tylko tam, dokąd konto ma dostęp: bez Magazynu sam tekst, admin z odnośnikiem do karty', async () => {
    const id = karta({ zdjecia: 0 });
    const cialo = { rodzaj: 'szablon', kartaId: id, konto: KONTO, sekcje: [{ elementy: [tekst('<p>Klosz.</p>')] }] };
    const ksiegowa = await zalogowany('ksiegowa', ['ustawienia']);
    const bezMagazynu = await podglad(cialo, ksiegowa);
    expect(bezMagazynu.statusCode).toBe(200);
    expect(bezMagazynu.body).toContain('Tej oferty nie da się jeszcze wystawić:');
    expect(bezMagazynu.body).toMatch(/zdję/i);
    expect(bezMagazynu.body).not.toContain(`href="/magazyn/${id}`);
    expect(bezMagazynu.body).not.toContain('Uzupełnij na karcie');
    const admin = await podglad(cialo);
    expect(admin.statusCode).toBe(200);
    expect(admin.body).toContain(`href="/magazyn/${id}#zdjecia-karty"`);
    const zMagazynem = await podglad(cialo, await zalogowany('kierownik', ['magazyn', 'ustawienia']));
    expect(zMagazynem.body).toContain(`href="/magazyn/${id}#zdjecia-karty"`);
  });

  it('konto inne niż admin dostaje odmowę bez dopisku i bez odnośnika do ustawień', async () => {
    const id = karta();
    db.prepare('UPDATE karty_produktow SET informacja_bezpieczenstwa = NULL WHERE id = ?').run(id);
    const cialo = { rodzaj: 'szablon', kartaId: id, konto: KONTO, sekcje: [{ elementy: [tekst('<p>Klosz.</p>')] }] };
    for (const [login, ekrany] of [
      ['ksiegowa', ['ustawienia']],
      ['kierownik', ['magazyn', 'ustawienia']],
    ]) {
      const r = await podglad(cialo, await zalogowany(login, ekrany));
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain('Wpisz informację o bezpieczeństwie');
      expect(r.body).not.toContain('ustawia administrator');
      expect(r.body).not.toContain('href="/ustawienia/integracje/allegro/');
    }
    const admin = await podglad(cialo);
    expect(admin.body).not.toContain('ustawia administrator');
    expect(admin.body).toContain('href="/ustawienia/integracje/allegro/');
  });

  it('CSRF: bez Origin i Referer odmawia 403', async () => {
    const id = karta();
    const r = await podglad(
      { rodzaj: 'karta', kartaId: id, konto: KONTO, sekcje: [{ elementy: [tekst('<p>A</p>')] }] },
      { authorization: auth.authorization },
    );
    expect(r.statusCode).toBe(403);
  });

  it('niczego nie zapisuje: licznik zmian i liczby wierszy przed i po są równe', async () => {
    const id = karta();
    const pusta = karta({ zdjecia: 0, kategoria: 'Kinkiety bez mapy' });
    expect(
      zapiszSzablonOpisu(db, {
        nazwa: 'Lampa — zdjęcie z tekstem',
        sekcje: [{ elementy: [tekst('<p>S</p>')] }],
        teraz: T0,
      }).blad,
    ).toBeUndefined();
    // Znak instalacji powstaje raz na instalację przy pierwszym liczeniu jakiejkolwiek oferty — to nie zapis podglądu.
    znakInstalacji(db);
    const przed = stanBazy();
    const zadania = [
      { rodzaj: 'szablon', kartaId: id, sekcje: [{ elementy: [tekst('<p>S</p>'), zdjecie('karta:3')] }] },
      { rodzaj: 'karta', kartaId: id, sekcje: [{ elementy: [tekst('<p>Nowy</p>'), zdjecie(zrodlo(id, 2))] }] },
      { rodzaj: 'karta', kartaId: pusta, sekcje: [{ elementy: [tekst('<p>Bez</p>')] }] },
    ];
    for (const z of zadania) expect((await podglad({ konto: KONTO, ...z })).statusCode).toBe(200);
    expect(stanBazy()).toEqual(przed);
  });
});
