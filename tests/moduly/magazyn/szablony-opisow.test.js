import { describe, it, expect, afterEach } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { modulyDla } from '../../../src/moduly/lista.ts';
import { ENV_DEMO } from '../../../scripts/demo-dane.mjs';
import {
  listaSzablonowOpisow,
  szablonOpisuPoId,
  zapiszSzablonOpisu,
  usunSzablonOpisu,
  zastosujSzablonDoZdjecKarty,
  walidujSekcjeSzablonu,
} from '../../../src/moduly/magazyn/services/szablony-opisow.js';

// Serwis szablonów opisów Allegro: walidacja, sanitacja tekstu, sloty zdjęć `karta:N`.
// Dane zmyślone: „Pracownia Półcień”, lampy i abażury.

const T0 = '2026-12-01T10:00:00.000Z';
const T1 = '2026-12-02T08:30:00.000Z';

const bazy = [];
afterEach(() => {
  for (const db of bazy.splice(0)) if (db.isOpen) db.close();
});
function baza() {
  const db = openOmsDb(':memory:', { moduly: modulyDla(ENV_DEMO), teraz: () => new Date(T0) });
  bazy.push(db);
  return db;
}

const tekst = (html) => ({ typ: 'tekst', html });
const zdjecie = (adres) => ({ typ: 'zdjecie', adres });
const sekcja = (...elementy) => ({ elementy });
const SEKCJE = [
  sekcja(tekst('<h1>Lampa Półcień</h1><p>Ręcznie szyty abażur.</p>')),
  sekcja(zdjecie('karta:1'), tekst('<p>Ciepłe światło</p>')),
  sekcja(zdjecie('karta:2'), zdjecie('')),
];
const nowy = (db, zmiany = {}) =>
  zapiszSzablonOpisu(db, {
    nazwa: 'Lampa stołowa',
    opisKrotki: 'Opis z dwoma zdjęciami',
    sekcje: SEKCJE,
    aktor: 'administrator',
    teraz: T0,
    ...zmiany,
  });
const blad = (wynik) => {
  expect(wynik.szablon).toBeUndefined();
  expect(typeof wynik.blad).toBe('string');
  return wynik.blad;
};

describe('zapis, edycja, usunięcie i lista szablonów', () => {
  it('zapis nowego szablonu: wiersz z autorem, datami i sekcjami w formacie opisu karty', () => {
    const db = baza();
    const { szablon } = nowy(db);
    expect(szablon).toMatchObject({
      nazwa: 'Lampa stołowa',
      opisKrotki: 'Opis z dwoma zdjęciami',
      sekcje: SEKCJE,
      liczbaSekcji: 3,
      utworzyl: 'administrator',
      utworzonoAt: T0,
      zmienil: 'administrator',
      zmienionoAt: T0,
    });
    const wiersz = db.prepare('SELECT * FROM szablony_opisow WHERE id = ?').get(szablon.id);
    expect(JSON.parse(wiersz.sekcje_json)).toEqual({ sekcje: SEKCJE });
    expect(szablonOpisuPoId(db, szablon.id)).toEqual(szablon);
  });

  it('edycja zmienia treść, `zmienil` i `zmieniono_at`, autor i data utworzenia zostają', () => {
    const db = baza();
    const { szablon } = nowy(db);
    const wynik = zapiszSzablonOpisu(db, {
      id: szablon.id,
      nazwa: '  Abażur wiszący  ',
      opisKrotki: '',
      sekcje: [sekcja(tekst('<p>Nowy tekst</p>'))],
      aktor: 'magazynier',
      teraz: T1,
    });
    expect(wynik.szablon).toMatchObject({
      id: szablon.id,
      nazwa: 'Abażur wiszący',
      opisKrotki: '',
      sekcje: [sekcja(tekst('<p>Nowy tekst</p>'))],
      liczbaSekcji: 1,
      utworzyl: 'administrator',
      utworzonoAt: T0,
      zmienil: 'magazynier',
      zmienionoAt: T1,
    });
    expect(db.prepare('SELECT COUNT(*) AS n FROM szablony_opisow').get().n).toBe(1);
  });

  it('edycja nieistniejącego szablonu to błąd domenowy, nie nowy wiersz', () => {
    const db = baza();
    expect(blad(nowy(db, { id: 999 }))).toMatch(/szablon/i);
    expect(db.prepare('SELECT COUNT(*) AS n FROM szablony_opisow').get().n).toBe(0);
  });

  it('usunięcie zwraca true, ponowne i nieznane id — false', () => {
    const db = baza();
    const { szablon } = nowy(db);
    expect(usunSzablonOpisu(db, szablon.id)).toBe(true);
    expect(usunSzablonOpisu(db, szablon.id)).toBe(false);
    expect(usunSzablonOpisu(db, 12345)).toBe(false);
    expect(szablonOpisuPoId(db, szablon.id)).toBeNull();
  });

  it('szablonOpisuPoId: brak i śmieciowe id → null', () => {
    const db = baza();
    expect(szablonOpisuPoId(db, 1)).toBeNull();
    expect(szablonOpisuPoId(db, 'abc')).toBeNull();
    expect(szablonOpisuPoId(db, -1)).toBeNull();
  });

  it('lista posortowana po nazwie po polsku, z liczbą sekcji i datą zmiany', () => {
    const db = baza();
    for (const nazwa of ['Żyrandol', 'abażur', 'Świecznik', 'Lampa', 'Ćma nocna'])
      expect(nowy(db, { nazwa }).blad).toBeUndefined();
    const lista = listaSzablonowOpisow(db);
    const oczekiwane = ['Żyrandol', 'abażur', 'Świecznik', 'Lampa', 'Ćma nocna'].sort((a, b) =>
      a.localeCompare(b, 'pl'),
    );
    expect(lista.map((s) => s.nazwa)).toEqual(oczekiwane);
    expect(lista.map((s) => s.nazwa)).toEqual(['abażur', 'Ćma nocna', 'Lampa', 'Świecznik', 'Żyrandol']);
    expect(lista[0]).toEqual({
      id: expect.any(Number),
      nazwa: 'abażur',
      opisKrotki: 'Opis z dwoma zdjęciami',
      sekcje: SEKCJE,
      liczbaSekcji: 3,
      zmienionoAt: T0,
    });
  });
});

describe('walidacja szablonu', () => {
  it('odrzuca pustą nazwę (także same spacje) i nazwę 121 znaków; 120 znaków przechodzi', () => {
    const db = baza();
    expect(blad(nowy(db, { nazwa: '' }))).toMatch(/nazw/i);
    expect(blad(nowy(db, { nazwa: '   ' }))).toMatch(/nazw/i);
    expect(blad(nowy(db, { nazwa: 'L'.repeat(121) }))).toMatch(/nazw/i);
    expect(nowy(db, { nazwa: 'Ł'.repeat(120) }).szablon.nazwa).toBe('Ł'.repeat(120));
  });

  it('odrzuca krótki opis ponad 200 znaków', () => {
    const db = baza();
    expect(blad(nowy(db, { opisKrotki: 'x'.repeat(201) }))).toMatch(/opis/i);
    expect(nowy(db, { opisKrotki: 'x'.repeat(200) }).szablon.opisKrotki).toHaveLength(200);
  });

  it('odrzuca puste sekcje, brak tablicy i 31 sekcji; 30 przechodzi', () => {
    const db = baza();
    expect(blad(nowy(db, { sekcje: [] }))).toMatch(/sekcj/i);
    expect(blad(nowy(db, { sekcje: null }))).toMatch(/sekcj/i);
    expect(blad(nowy(db, { sekcje: { sekcje: SEKCJE } }))).toMatch(/sekcj/i);
    const jedna = sekcja(tekst('<p>Abażur</p>'));
    expect(blad(nowy(db, { sekcje: Array.from({ length: 31 }, () => jedna) }))).toMatch(/30/);
    expect(nowy(db, { sekcje: Array.from({ length: 30 }, () => jedna) }).szablon.liczbaSekcji).toBe(30);
  });

  it('sekcje z samym pustym tekstem odpadają przy zapisie; gdy nic nie zostaje — błąd', () => {
    const db = baza();
    const { szablon } = nowy(db, {
      sekcje: [sekcja(tekst('  ')), sekcja(tekst('<p>Klosz</p>'), tekst('')), sekcja(zdjecie(''))],
    });
    expect(szablon.sekcje).toEqual([sekcja(tekst('<p>Klosz</p>')), sekcja(zdjecie(''))]);
    expect(blad(nowy(db, { sekcje: [sekcja(tekst('')), sekcja(tekst('<p> </p>'))] }))).toMatch(/sekcj/i);
  });

  it('sekcja musi mieć 1–2 elementy znanego typu', () => {
    const db = baza();
    expect(blad(nowy(db, { sekcje: [sekcja()] }))).toMatch(/1–2/);
    expect(blad(nowy(db, { sekcje: [sekcja(tekst('<p>a</p>'), tekst('<p>b</p>'), tekst('<p>c</p>'))] }))).toMatch(
      /1–2/,
    );
    expect(blad(nowy(db, { sekcje: [sekcja({ typ: 'wideo', adres: 'karta:1' })] }))).toMatch(/typ/i);
  });

  it.each([
    ['zewnętrzny adres https', 'https://przyklad.test/lampa.jpg'],
    ['adres http', 'http://przyklad.test/lampa.jpg'],
    ['plik zdjęcia karty', '/magazyn/zdjecia/x.jpg'],
    ['ścieżka pliku', 'C:/zdjecia/lampa.jpg'],
    ['karta:0', 'karta:0'],
    ['karta:21', 'karta:21'],
    ['karta:01', 'karta:01'],
    ['karta:1 ze spacją', ' karta:1'],
    ['javascript:', 'javascript:alert(1)'],
  ])('odrzuca w slocie zdjęcia: %s', (_, adres) => {
    const db = baza();
    expect(blad(nowy(db, { sekcje: [sekcja(zdjecie(adres))] }))).toMatch(/zdjęci/i);
    expect(db.prepare('SELECT COUNT(*) AS n FROM szablony_opisow').get().n).toBe(0);
  });

  it('przyjmuje sloty karta:1…karta:20 i pusty slot', () => {
    const sloty = ['', 'karta:1', 'karta:9', 'karta:10', 'karta:20'];
    const wynik = walidujSekcjeSzablonu(sloty.map((a) => sekcja(zdjecie(a))));
    expect(wynik.blad).toBeUndefined();
    expect(wynik.sekcje.map((s) => s.elementy[0].adres)).toEqual(sloty);
  });

  it('walidujSekcjeSzablonu zwraca oczyszczone sekcje albo błąd i nie mutuje wejścia', () => {
    const wejscie = [sekcja(tekst('<p onclick="x()">Abażur</p>'), zdjecie('karta:3'))];
    const kopia = structuredClone(wejscie);
    expect(walidujSekcjeSzablonu(wejscie)).toEqual({
      sekcje: [sekcja(tekst('<p>Abażur</p>'), zdjecie('karta:3'))],
    });
    expect(wejscie).toEqual(kopia);
    expect(Object.keys(walidujSekcjeSzablonu([sekcja(zdjecie('https://przyklad.test/a.jpg'))]))).toEqual(['blad']);
  });

  it('element zdjęcia zapisuje się bez obcych pól', () => {
    const db = baza();
    const { szablon } = nowy(db, {
      sekcje: [sekcja({ typ: 'zdjecie', adres: 'karta:2', html: '<script>x</script>', podglad: 'https://x.test' })],
    });
    expect(szablon.sekcje).toEqual([sekcja(zdjecie('karta:2'))]);
  });
});

describe('sanitacja HTML tekstu', () => {
  const zapiszTekst = (html) => {
    const db = baza();
    const wynik = nowy(db, { sekcje: [sekcja(tekst(html))] });
    expect(wynik.blad).toBeUndefined();
    return wynik.szablon.sekcje[0].elementy[0].html;
  };

  it('<script> znika razem z treścią', () => {
    const html = zapiszTekst('<p>Abażur</p><script>alert(1)</script>');
    expect(html).toBe('<p>Abażur</p>');
    expect(html).not.toMatch(/script|alert/);
  });

  it('onclick= i style= znikają, tag zostaje', () => {
    expect(zapiszTekst('<p onclick="alert(1)" style="color:red">Klosz <b style="x">lniany</b></p>')).toBe(
      '<p>Klosz <b>lniany</b></p>',
    );
  });

  it('<img> znika (zdjęcia tylko ze slotów)', () => {
    const html = zapiszTekst('<p>Lampa</p><img src="https://przyklad.test/a.jpg" onerror="alert(1)">');
    expect(html).toBe('<p>Lampa</p>');
    expect(html).not.toMatch(/img|onerror|przyklad/);
  });

  it('h1, h2, p, b, ul, ol, li zostają', () => {
    const html =
      '<h1>Lampa</h1><h2>Wymiary</h2><p>Abażur <b>lniany</b></p><ul><li>E27</li></ul><ol><li>Klosz</li></ol>';
    expect(zapiszTekst(html)).toBe(html);
  });
});

describe('zastosujSzablonDoZdjecKarty', () => {
  const ZDJECIA = [
    { adres: '/magazyn/zdjecia/lampa-1.jpg', podglad: '/magazyn/zdjecia/lampa-1.jpg' },
    { adres: 'https://sklep.przyklad.test/lampa-2.jpg', podglad: 'https://sklep.przyklad.test/lampa-2.jpg' },
  ];

  it('karta:1 i karta:2 → adresy kolejnych zdjęć galerii', () => {
    const wynik = zastosujSzablonDoZdjecKarty(
      [sekcja(zdjecie('karta:1'), tekst('<p>Lampa</p>')), sekcja(zdjecie('karta:2'))],
      ZDJECIA,
    );
    expect(wynik).toEqual([
      sekcja(zdjecie('/magazyn/zdjecia/lampa-1.jpg'), tekst('<p>Lampa</p>')),
      sekcja(zdjecie('https://sklep.przyklad.test/lampa-2.jpg')),
    ]);
  });

  it('karta:5 przy dwóch zdjęciach i pusty slot → "" bez błędu', () => {
    expect(
      zastosujSzablonDoZdjecKarty([sekcja(zdjecie('karta:5'), zdjecie('')), sekcja(zdjecie('karta:1'))], ZDJECIA),
    ).toEqual([sekcja(zdjecie(''), zdjecie('')), sekcja(zdjecie('/magazyn/zdjecia/lampa-1.jpg'))]);
    expect(zastosujSzablonDoZdjecKarty([sekcja(zdjecie('karta:1'))], [])).toEqual([sekcja(zdjecie(''))]);
  });

  it('adres spoza wzorca slotu nie przechodzi do karty', () => {
    expect(zastosujSzablonDoZdjecKarty([sekcja(zdjecie('https://obcy.test/x.jpg'))], ZDJECIA)).toEqual([
      sekcja(zdjecie('')),
    ]);
  });

  it('nie mutuje sekcji szablonu ani zdjęć', () => {
    const sekcje = [sekcja(zdjecie('karta:2'), tekst('<p>Abażur</p>'))];
    const kopiaSekcji = structuredClone(sekcje);
    const kopiaZdjec = structuredClone(ZDJECIA);
    const wynik = zastosujSzablonDoZdjecKarty(sekcje, ZDJECIA);
    expect(sekcje).toEqual(kopiaSekcji);
    expect(ZDJECIA).toEqual(kopiaZdjec);
    expect(wynik[0]).not.toBe(sekcje[0]);
    expect(wynik[0].elementy[1]).not.toBe(sekcje[0].elementy[1]);
  });
});
