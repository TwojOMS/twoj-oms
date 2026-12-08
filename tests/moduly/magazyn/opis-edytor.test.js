// Wizualny edytor opisu oferty: zapis sekcji obok siebie, sanitacja, podgląd 2-kolumnowy na karcie,
// wstawianie szablonów (JSON ze zdjęciami karty zamiast slotów) oraz czyste funkcje skryptu przeglądarki.
// Dane zmyślone: lampy i abażury „Pracowni Półcień”.
import { afterEach, describe, expect, it } from 'vitest';
import { zalozKonto, kontoPoLoginie, ustawUprawnienia } from '../../../src/core/bezpieczenstwo/konta.js';
import { utworzKarte } from '../../../src/oms/db/magazyn.js';
import { zapiszSzablonOpisu } from '../../../src/moduly/magazyn/services/szablony-opisow.js';
import { nowyPanel, jako, get, post } from '../../pomoc/panel-konta-testowe.js';
import {
  celFokusu,
  cofnij,
  nowaHistoria,
  oczyscHtml,
  ponow,
  serializujOpis,
  tekstNaHtml,
  ukladSekcji,
  wstawSekcjeSzablonu,
  zapamietaj,
  zmienUklad,
} from '../../../src/public/opis-edytor.js';

const ZDJ1 = 'https://obrazy.example/abazur-1.jpg';
const ZDJ2 = 'https://obrazy.example/abazur-2.jpg';
const T0 = '2026-12-01T10:00:00.000Z';
const tekst = (html) => ({ typ: 'tekst', html });
const zdjecie = (adres) => ({ typ: 'zdjecie', adres });

let p;
afterEach(async () => {
  await p?.app.close();
  p?.db.close();
  p = undefined;
});

function panel({ zdjecia = [ZDJ1, ZDJ2] } = {}) {
  p = nowyPanel({ magazyn: { stan: () => ({ trwa: false, kanaly: [] }) } });
  zalozKonto(p.db, { login: 'adam', imie: 'Adam', haslo: 'h', rola: 'administrator', admin: true });
  zalozKonto(p.db, { login: 'ewa', imie: 'Ewa', haslo: 'h', rola: 'sprzedaz' });
  ustawUprawnienia(p.db, kontoPoLoginie(p.db, 'ewa').id, ['magazyn']);
  const id = utworzKarte(p.db, { nazwa: 'Abażur lniany Półcień' });
  zdjecia.forEach((adres, i) =>
    p.db
      .prepare(
        `INSERT INTO zdjecia_kart (karta_id,kolejnosc,zrodlo,adres_zrodlowy,utworzono_at) VALUES (?,?,'api',?,?)`,
      )
      .run(id, i, adres, T0),
  );
  return { ...p, id, admin: jako(p.db, 'adam'), ewa: jako(p.db, 'ewa') };
}

const zapiszOpis = (q, dane, kto = q.admin) =>
  post(q.app, `/magazyn/${q.id}/opis`, kto, { opis_sekcje_json: JSON.stringify(dane), akcja: 'zapisz' });
const zapisany = (q) =>
  JSON.parse(q.db.prepare('SELECT opis_sekcje_json FROM karty_produktow WHERE id=?').get(q.id).opis_sekcje_json);
/** Widok odczytu opisu na karcie (podgląd sekcji, bez edytora). */
const odczyt = (body) => body.match(/<div class="oe-podglad"[^>]*>([\s\S]*?)<!-- koniec odczytu opisu -->/)?.[1] ?? '';
const daneEdytora = (body) => {
  const m = body.match(/<script type="application\/json" data-opis-dane>([\s\S]*?)<\/script>/);
  return m ? JSON.parse(m[1]) : null;
};
const szablon = (db, nazwa, sekcje) =>
  zapiszSzablonOpisu(db, { nazwa, opisKrotki: 'abażury', sekcje, aktor: 'adam', teraz: T0 }).szablon;

describe('POST /magazyn/:id/opis — sekcje obok siebie', () => {
  it.each([
    ['tekst+zdjecie', [tekst('<p>Len i mosiądz</p>'), zdjecie(ZDJ1)]],
    ['zdjecie+tekst', [zdjecie(ZDJ2), tekst('<h2>Ciepłe światło</h2>')]],
    ['zdjecie+zdjecie', [zdjecie(ZDJ1), zdjecie(ZDJ2)]],
  ])('%s zapisuje się w formacie opisu i karta pokazuje go w 2 kolumnach', async (_uklad, elementy) => {
    const q = panel();
    const r = await zapiszOpis(q, { sekcje: [{ elementy }, { elementy: [tekst('<p>Pielęgnacja</p>')] }] });
    expect(r.statusCode).toBe(303);
    expect(zapisany(q)).toEqual({ sekcje: [{ elementy }, { elementy: [tekst('<p>Pielęgnacja</p>')] }] });
    const karta = await get(q.app, `/magazyn/${q.id}`, q.admin);
    expect(karta.statusCode).toBe(200);
    const widok = odczyt(karta.body);
    const sekcje = [...widok.matchAll(/<div class="oe-podglad-sekcja oe-podglad-sekcja--(\d)">/g)].map((m) => m[1]);
    expect(sekcje).toEqual(['2', '1']);
    for (const e of elementy) expect(widok).toContain(e.typ === 'tekst' ? e.html : `src="${e.adres}"`);
    // Kolejność kolumn jak w zapisie: pierwszy element po lewej.
    const [a, b] = elementy.map((e) => widok.indexOf(e.typ === 'tekst' ? e.html : `src="${e.adres}"`));
    expect(a).toBeLessThan(b);
  });

  it('usuwa script, style= i onclick=, zostawia h1, h2, p, b, ul, ol, li', async () => {
    const q = panel();
    const html =
      '<h1 style="color:red">Abażur</h1><script>alert(1)</script><h2 class="x">Wymiary</h2>' +
      '<p onclick="alert(2)">Klosz <b>lniany</b></p><ul><li>30 cm</li></ul><ol><li>Wkręć żarówkę</li></ol>';
    expect((await zapiszOpis(q, { sekcje: [{ elementy: [tekst(html), zdjecie(ZDJ1)] }] })).statusCode).toBe(303);
    const [zapis] = zapisany(q).sekcje[0].elementy;
    expect(zapis.html).toBe(
      '<h1>Abażur</h1><h2>Wymiary</h2><p>Klosz <b>lniany</b></p><ul><li>30 cm</li></ul><ol><li>Wkręć żarówkę</li></ol>',
    );
    const widok = odczyt((await get(q.app, `/magazyn/${q.id}`, q.admin)).body);
    expect(widok).toContain('<p>Klosz <b>lniany</b></p>');
    expect(widok).not.toMatch(/script|style=|onclick|alert/);
  });

  it('zdjęcie spoza galerii karty — odmowa bez zapisu', async () => {
    const q = panel();
    const r = await zapiszOpis(q, {
      sekcje: [{ elementy: [tekst('<p>Opis</p>'), zdjecie('https://obce.example/lampa.jpg')] }],
    });
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain('Zdjęcie nie należy do tej karty');
    expect(q.db.prepare('SELECT opis_sekcje_json FROM karty_produktow WHERE id=?').get(q.id).opis_sekcje_json).toBe(
      null,
    );
  });

  it('karta bez opisu: odczyt z informacją, edytor ukryty do „Edytuj opis”; ?edytuj=opis otwiera go bez JS', async () => {
    const q = panel();
    const karta = (await get(q.app, `/magazyn/${q.id}`, q.admin)).body;
    expect(karta).toContain('Edytuj opis');
    expect(karta).toMatch(/<div data-kp-odczyt-cialo="opis">/);
    expect(karta).toMatch(/<div data-kp-edycja-cialo="opis" hidden>/);
    const edycja = (await get(q.app, `/magazyn/${q.id}?edytuj=opis`, q.admin)).body;
    expect(edycja).toMatch(/<div data-kp-edycja-cialo="opis">/);
    expect(edycja).toMatch(/<div data-kp-odczyt-cialo="opis" hidden>/);
    expect(edycja).toContain('class="panel panel--edycja"');
  });

  it('wpisany HTML w danych edytora nie wychodzi ze znacznika <script>', async () => {
    const q = panel();
    const r = await post(q.app, `/magazyn/${q.id}/opis`, q.admin, {
      opis_sekcje_json: JSON.stringify({ sekcje: [{ elementy: [tekst('</script><script>alert(1)</script>')] }] }),
      akcja: 'podglad',
    });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain('</script><script>alert(1)');
    expect(daneEdytora(r.body).sekcje[0].elementy[0].html).toBe('</script><script>alert(1)</script>');
  });
});

describe('Szablony na karcie produktu', () => {
  it('2 szablony: <select> z 2 pozycjami, JSON z adresami zdjęć karty zamiast karta:N', async () => {
    const q = panel();
    szablon(q.db, 'Abażur — opis pełny', [
      { elementy: [tekst('<h2>Abażur</h2>'), zdjecie('karta:1')] },
      { elementy: [zdjecie('karta:2'), zdjecie('karta:3')] },
    ]);
    szablon(q.db, 'Pielęgnacja', [{ elementy: [tekst('<p>Czyść na sucho.</p>')] }]);
    const body = (await get(q.app, `/magazyn/${q.id}`, q.admin)).body;
    const select = body.match(/<select[^>]*data-oe-szablon-wybor[^>]*>([\s\S]*?)<\/select>/)?.[1] ?? '';
    expect([...select.matchAll(/<option value="\d+">/g)]).toHaveLength(2);
    expect(select).toContain('Abażur — opis pełny');
    expect(body).toContain('Dodaj na końcu');
    expect(body).toContain('Zastąp opis');
    const dane = daneEdytora(body);
    expect(dane.trybSzablonu).toBe(false);
    expect(dane.zdjecia.map((z) => z.adres)).toEqual([ZDJ1, ZDJ2]);
    const pelny = dane.szablony.find((s) => s.nazwa === 'Abażur — opis pełny');
    expect(pelny.sekcje).toEqual([
      { elementy: [tekst('<h2>Abażur</h2>'), zdjecie(ZDJ1)] },
      { elementy: [zdjecie(ZDJ2), zdjecie('')] },
    ]);
    expect(JSON.stringify(dane.szablony)).not.toContain('karta:');
  });

  it('0 szablonów: informacja i link do Ustawień dla administratora, bez linku dla nie-administratora', async () => {
    const q = panel();
    const admin = (await get(q.app, `/magazyn/${q.id}`, q.admin)).body;
    expect(admin).toContain('Brak zapisanych szablonów opisu');
    expect(admin).toContain('href="/magazyn/ustawienia/szablony-opisow?nowy=1"');
    expect(admin).not.toMatch(/<select[^>]*data-oe-szablon-wybor/);
    const zwykly = await get(q.app, `/magazyn/${q.id}`, q.ewa);
    expect(zwykly.statusCode).toBe(200);
    expect(zwykly.body).toContain('Brak zapisanych szablonów opisu');
    expect(zwykly.body).not.toContain('/magazyn/ustawienia/szablony-opisow');
  });

  it('z szablonami: „Zarządzaj szablonami →” tylko dla administratora', async () => {
    const q = panel();
    szablon(q.db, 'Pielęgnacja', [{ elementy: [tekst('<p>Czyść na sucho.</p>')] }]);
    expect((await get(q.app, `/magazyn/${q.id}`, q.admin)).body).toContain('Zarządzaj szablonami →');
    const zwykly = (await get(q.app, `/magazyn/${q.id}`, q.ewa)).body;
    expect(zwykly).not.toContain('Zarządzaj szablonami');
    expect(zwykly).toMatch(/<select[^>]*data-oe-szablon-wybor/);
  });

  it('ekran szablonu podaje edytorowi sloty karty bez galerii', async () => {
    const q = panel();
    const body = (await get(q.app, '/magazyn/ustawienia/szablony-opisow?nowy=1', q.admin)).body;
    const dane = daneEdytora(body);
    expect(dane.trybSzablonu).toBe(true);
    expect(dane.zdjecia.map((z) => z.adres)).toEqual(['', ...[1, 2, 3, 4, 5, 6].map((n) => `karta:${n}`)]);
    expect(dane.zdjecia[1].etykieta).toBe('Zdjęcie 1 z karty (główne)');
    expect(dane.zdjecia.some((z) => z.podglad)).toBe(false);
    expect(dane.szablony).toEqual([]);
    expect(body).toContain('opis-edytor.js');
  });
});

describe('opis-edytor.js — czyste funkcje', () => {
  const sekcja = (...elementy) => ({ elementy });

  it('zmiana układu zachowuje tekst i zdjęcia, także przez układ bez miejsca na nie', () => {
    const start = sekcja(tekst('<p>Len</p>'), zdjecie(ZDJ1));
    expect(ukladSekcji(start)).toBe('tekst+zdjecie');
    const odwrocona = zmienUklad(start, 'zdjecie+tekst');
    expect(odwrocona.elementy).toEqual([zdjecie(ZDJ1), tekst('<p>Len</p>')]);
    const sameZdjecie = zmienUklad(odwrocona, 'zdjecie');
    expect(sameZdjecie.elementy).toEqual([zdjecie(ZDJ1)]);
    const dwaZdjecia = zmienUklad(sameZdjecie, 'zdjecie+zdjecie');
    expect(dwaZdjecia.elementy).toEqual([zdjecie(ZDJ1), zdjecie('')]);
    const tylkoTekst = zmienUklad(dwaZdjecia, 'tekst');
    expect(tylkoTekst.elementy).toEqual([tekst('<p>Len</p>')]);
    expect(zmienUklad(tylkoTekst, 'tekst+zdjecie').elementy).toEqual([tekst('<p>Len</p>'), zdjecie(ZDJ1)]);
    // Wejście nietknięte.
    expect(start.elementy).toEqual([tekst('<p>Len</p>'), zdjecie(ZDJ1)]);
  });

  it('dwa teksty w układzie jednotekstowym łączą się, a nie znikają', () => {
    const s = zmienUklad(sekcja(tekst('<p>A</p>'), tekst('<p>B</p>')), 'tekst+zdjecie');
    expect(s.elementy).toEqual([tekst('<p>A</p><p>B</p>'), zdjecie('')]);
  });

  it('sanitacja wklejania: tylko h1, h2, p, b, ul, ol, li bez atrybutów', () => {
    const word =
      '<!--[if gte mso 9]><xml><o:x/></xml><![endif]--><div class="MsoNormal" style="color:red">' +
      '<span style="font-weight:700">Abażur</span> <strong>lniany</strong> <i>ręcznie</i></div>' +
      '<h3 style="x">Wymiary</h3><p onclick="alert(1)">Średnica&nbsp;30&nbsp;cm &amp; więcej</p>' +
      '<ul class="l"><li><p>Klosz</p></li><li>Oprawa<br>E27</li></ul><img src="x" onerror="alert(1)">' +
      '<script>alert(2)</script><style>p{color:red}</style><ol><li>Raz</li></ol><a href="javascript:x">link</a>';
    const wynik = oczyscHtml(word);
    expect(wynik).toBe(
      '<p>Abażur <b>lniany</b> ręcznie</p><h2>Wymiary</h2><p>Średnica 30 cm &amp; więcej</p>' +
        '<ul><li>Klosz</li><li>Oprawa E27</li></ul><ol><li>Raz</li></ol><p>link</p>',
    );
    expect(wynik).not.toMatch(/style|class|span|div|img|script|onclick|onerror|javascript/);
  });

  it('sanitacja: luźny tekst w akapicie, nagłówki h1/h2, puste bloki znikają, < w tekście zakodowane', () => {
    expect(oczyscHtml('Zwykły <b>tekst</b>')).toBe('<p>Zwykły <b>tekst</b></p>');
    expect(oczyscHtml('<h1>Lampa</h1><h2>Kinkiet</h2><p><br></p><p> </p>')).toBe('<h1>Lampa</h1><h2>Kinkiet</h2>');
    expect(oczyscHtml('<p>a &lt;script&gt; b</p>')).toBe('<p>a &lt;script&gt; b</p>');
    expect(oczyscHtml('<p><b>A</b><strong>B</strong> C</p>')).toBe('<p><b>AB</b> C</p>');
    expect(oczyscHtml('<p>X<p>Y</p>Z</p>')).toBe('<p>X</p><p>Y</p><p>Z</p>');
  });

  it('czysty tekst ze schowka dzieli się na akapity i jest kodowany', () => {
    expect(tekstNaHtml('Abażur <lniany>\n\nDruga linia\r\ntrzecia')).toBe(
      '<p>Abażur &lt;lniany&gt;</p><p>Druga linia</p><p>trzecia</p>',
    );
  });

  it('serializacja: format opisu karty; na karcie puste sloty zdjęć odpadają, w szablonie zostają', () => {
    const sekcje = [
      { elementy: [tekst('<p style="x">Len</p>'), zdjecie('')], schowek: { teksty: ['<p>X</p>'], zdjecia: [] } },
      { elementy: [zdjecie('')] },
      { elementy: [zdjecie(ZDJ1), zdjecie(ZDJ2)] },
    ];
    expect(JSON.parse(serializujOpis(sekcje))).toEqual({
      sekcje: [{ elementy: [tekst('<p>Len</p>')] }, { elementy: [zdjecie(ZDJ1), zdjecie(ZDJ2)] }],
    });
    expect(JSON.parse(serializujOpis(sekcje, { trybSzablonu: true }))).toEqual({
      sekcje: [
        { elementy: [tekst('<p>Len</p>'), zdjecie('')] },
        { elementy: [zdjecie('')] },
        { elementy: [zdjecie(ZDJ1), zdjecie(ZDJ2)] },
      ],
    });
  });

  it('wstawianie szablonu: dodaj na końcu albo zastąp, kopie bez wspólnych obiektów', () => {
    const obecne = [sekcja(tekst('<p>Mój opis</p>'))];
    const szablonowe = [sekcja(tekst('<h2>Pielęgnacja</h2>'), zdjecie(ZDJ1))];
    const dodane = wstawSekcjeSzablonu(obecne, szablonowe, 'dodaj');
    expect(dodane).toEqual([...obecne, ...szablonowe]);
    expect(dodane[1]).not.toBe(szablonowe[0]);
    expect(wstawSekcjeSzablonu(obecne, szablonowe, 'zastap')).toEqual(szablonowe);
    expect(obecne).toHaveLength(1);
  });

  it('historia Cofnij/Ponów: zapamiętuje, cofa, ponawia, nowy stan kasuje ponawianie', () => {
    let h = nowaHistoria('<p>A</p>');
    h = zapamietaj(h, '<p>AB</p>');
    h = zapamietaj(h, '<p>AB</p>');
    h = zapamietaj(h, '<p>ABC</p>');
    let wynik = cofnij(h);
    expect(wynik.stan).toBe('<p>AB</p>');
    wynik = cofnij(wynik.historia);
    expect(wynik.stan).toBe('<p>A</p>');
    expect(cofnij(wynik.historia).stan).toBe(null);
    wynik = ponow(wynik.historia);
    expect(wynik.stan).toBe('<p>AB</p>');
    h = zapamietaj(wynik.historia, '<p>X</p>');
    expect(ponow(h).stan).toBe(null);
    expect(cofnij(h).stan).toBe('<p>AB</p>');
  });

  it('fokus po akcji na sekcji trafia w odpowiednik przycisku w nowym miejscu, nie na początek strony', () => {
    // celFokusu(akcja, indeks sekcji przed akcją, liczba sekcji po akcji)
    expect(celFokusu('uklad:tekst+zdjecie', 1, 3)).toEqual({ sekcja: 1, cel: 'uklad:tekst+zdjecie' });
    expect(celFokusu('dol', 0, 3)).toEqual({ sekcja: 1, cel: 'dol' });
    expect(celFokusu('dol', 1, 3)).toEqual({ sekcja: 2, cel: 'gora' }); // na końcu „w dół” jest wyłączone
    expect(celFokusu('gora', 2, 3)).toEqual({ sekcja: 1, cel: 'gora' });
    expect(celFokusu('gora', 1, 3)).toEqual({ sekcja: 0, cel: 'dol' }); // na górze „w górę” jest wyłączone
    expect(celFokusu('duplikuj', 0, 2)).toEqual({ sekcja: 1, cel: 'duplikuj' });
    expect(celFokusu('usun', 1, 2)).toEqual({ sekcja: 1, cel: 'usun' }); // następna sekcja wchodzi na to miejsce
    expect(celFokusu('usun', 2, 2)).toEqual({ sekcja: 1, cel: 'usun' }); // usunięta ostatnia — poprzednia
    expect(celFokusu('usun', 0, 0)).toEqual({ cel: 'dodaj' }); // nie ma sekcji — „+ Dodaj sekcję”
    expect(celFokusu('zdjecie:1', 0, 2)).toEqual({ sekcja: 0, cel: 'zdjecie:1' });
  });
});
