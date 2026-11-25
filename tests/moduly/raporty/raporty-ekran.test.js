import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { openOmsDb } from '../../pomoc/testowe-dane-miesieczne.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { ustawGranice } from '../../../src/oms/db/granice.js';
import { KANALY } from '../../pomoc/przykladowe-dane-raportow.js';

// Ekran /raporty bez danych sprzedaży: odmowy, skróty, formularz, arkusz i puste okresy.
const naglowek = { authorization: 'Basic ' + Buffer.from('adam:x').toString('base64') };
const config = { auth: { user: 'adam', pass: 'x' }, klienciZbiorczy: [] };
let db;

beforeEach(() => {
  db = openOmsDb(':memory:');
  // ⚠️ Z KANALY, nie recznie: lista urosla z 9 do 12 po pomiarze i kanal bez granicy
  // PRZERYWA raport, wiec recznie wyliczona lista rozjechalaby sie przy nastepnej zmianie.
  for (const k of KANALY) {
    ustawGranice(db, k, '2026-07-02', 'test', null);
  }
});

const wejdz = async (url) => {
  const app = buildOmsServer({ db, config });
  const odp = await app.inject({ method: 'GET', url, headers: naglowek });
  await app.close();
  return odp;
};

describe('ekran /raporty', () => {
  it('domyslnie pokazuje biezacy miesiac i odpowiada 200', async () => {
    const odp = await wejdz('/raporty');
    expect(odp.statusCode).toBe(200);
  });

  it('skrot ustawia zakres', async () => {
    const odp = await wejdz('/raporty?skrot=poprzedni-rok');
    expect(odp.statusCode).toBe(200);
  });

  // ⚠️ Etykiety skrotow przychodza Z DOMENY (`zakresSkrotu`), a nie z drugiej listy napisow
  // w widoku. Gdyby sie rozjechaly, ZADEN przycisk nie bylby zaznaczony jako biezacy —
  // ekran wygladalby poprawnie i po cichu przestal mowic, ktory okres oglada operator.
  it('bieżący skrót jest na ekranie zaznaczony', async () => {
    const odp = await wejdz('/raporty?skrot=poprzedni-rok');
    // ⚠️ Sama tresc strony, BEZ arkusza stylow — ten niesie wlasne `.btn--glowny`
    // (regula i jej `:hover`) i liczenie po calym dokumencie mierzyloby CSS, nie ekran.
    const tresc = odp.body.slice(odp.body.indexOf('<div class="tresc">')).replace(/\s+/g, ' ');
    expect(tresc).toContain('href="/raporty?skrot=ten-miesiac"');
    const przycisk = tresc.match(/<a class="([^"]*)" href="\/raporty\?skrot=poprzedni-rok">/);
    expect(przycisk?.[1]).toContain('btn--glowny');
    // ...i tylko on jeden spośród ośmiu skrótów (drugie trafienie to „Pokaż zakres")
    expect(tresc.match(/btn--glowny/g)).toHaveLength(2);
  });

  // ——— SKROT „DZISIAJ" ————————————————————————————————
  // ⚠️ ZAKRES SPRAWDZAMY W POLACH FORMULARZA, a nie po nazwie skrotu w adresie: pola
  // niosa daty JUZ ROZWINIETE przez domene, wiec test lapie takze taki blad, po ktorym
  // przycisk odpowiada 200 i pokazuje CALY MIESIAC.
  it('skrót „Dzisiaj" daje zakres jednego dnia', async () => {
    const odp = await wejdz('/raporty?skrot=dzisiaj');
    expect(odp.statusCode).toBe(200);
    const od = /name="od" value="(\d{4}-\d{2}-\d{2})"/.exec(odp.body)?.[1];
    const doDnia = /name="do" value="(\d{4}-\d{2}-\d{2})"/.exec(odp.body)?.[1];
    expect(od).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(doDnia).toBe(od);
    // Naglowek ma nazwac ten dzien RAZ, a nie „dzien – dzien" (nazwaOkresu w domenie).
    expect(odp.body).toContain(`sprzedaż w okresie <strong>${od}</strong>`);
  });

  it('„Dzisiaj" stoi w pasku skrótów jako pierwszy odnośnik', async () => {
    const tresc = (await wejdz('/raporty')).body;
    const pasek = tresc.slice(tresc.indexOf('<div class="pola-w-rzedzie">'));
    expect(pasek.indexOf('skrot=dzisiaj')).toBeGreaterThan(-1);
    expect(pasek.indexOf('skrot=dzisiaj')).toBeLessThan(pasek.indexOf('skrot=ten-miesiac'));
    expect(pasek).toContain('>Dzisiaj</a>');
  });

  it('ZLA DATA ODMAWIA, a nie pokazuje pustego raportu — zera nikt nie kwestionuje', async () => {
    const odp = await wejdz('/raporty?od=2026-13-45&do=2026-06-30');
    expect(odp.statusCode).toBe(400);
  });

  it('ODWROCONY ZAKRES tez odmawia', async () => {
    const odp = await wejdz('/raporty?od=2026-06-30&do=2026-06-01');
    expect(odp.statusCode).toBe(400);
  });

  // ⚠️ DATA KALENDARZOWO NIEPOPRAWNA, ale w dobrym FORMACIE — wzorzec `\d{4}-\d{2}-\d{2}`
  // ja przepuszcza, a `new Date('2026-02-30')` cicho przewinie na 2 marca. Odmowe robi
  // dopiero `kluczOkresu` i wlasnie o to chodzi w tym tescie.
  it('31 LUTEGO ODMAWIA, zamiast po cichu przewinac sie na marzec', async () => {
    const odp = await wejdz('/raporty?od=2026-02-30&do=2026-03-31');
    expect(odp.statusCode).toBe(400);
  });

  it('nieznany skrot odmawia zdaniem, nie piecsetka', async () => {
    const odp = await wejdz('/raporty?skrot=od-swieta');
    expect(odp.statusCode).toBe(400);
    expect(odp.body).toMatch(/skr[oó]t/i);
  });

  // ⚠️ Pola dat stoja w `.zakres-data` (regula z box-sizing w layoucie) — bez niej pole
  // daty (domyslnie content-box) wystaje poza komorke o wysciolke. NIGDY `.rzad`: tamta
  // klasa zweza pola do 6 rem i pole wyglada jak z innej aplikacji.
  it('formularz zakresu stoi na .zakres-formularz, pola dat w .zakres-data', async () => {
    const odp = await wejdz('/raporty?od=2026-06-01&do=2026-06-30');
    expect(odp.body).toContain('class="zakres-formularz"');
    expect(odp.body.match(/class="zakres-data"/g)).toHaveLength(2);
    expect(odp.body).not.toMatch(/<form[^>]*class="[^"]*\brzad\b/);
  });
});

// ——— PASKI UDZIALU FAKTURA / PARAGON (prosba właściciela 17.08.2026, ze zrzutem) ———————————
// Sucha lista („Faktura: 10 zamowien · 782,01 zl") nie pokazywala PROPORCJI — a to jest
// jedyne pytanie, ktore sie tu zadaje. Dwa paski: po liczbie zamowien i po wartosci.
describe('sekcja „Faktura czy paragon" — paski proporcji', () => {
  // ⚠️ WYCINAMY SEKCJE, nie cale cialo: arkusz stylow jedzie w <style> ukladu, wiec
  // `body).toMatch(/udzial/)` lapie regule CSS i przechodzi przy pustym ekranie.
  const sekcja = (body) => {
    const i = body.indexOf('Faktura czy paragon');
    if (i < 0) throw new Error('Ekran nie ma sekcji „Faktura czy paragon”.');
    return body.slice(i, body.indexOf('</section>', i));
  };

  // Maj: okres przed granica (2026-07-02), w ktorym rdzen nie ma zadnego zamowienia.
  // Fikstura musi opisywac okres, w ktorym stoi DOKLADNIE to, co test twierdzi.
  const pokaz = async (od = '2026-05-01', doDnia = '2026-05-31') => {
    const app = buildOmsServer({ db, config });
    await app.ready();
    return (
      await app.inject({
        method: 'GET',
        url: `/raporty?od=${od}&do=${doDnia}`,
        headers: naglowek,
      })
    ).body;
  };

  // ⚠️ PUSTY OKRES: zamiast paska „0% / 0%", ktory wyglada na zmierzony fakt, ekran mowi wprost,
  // ze nie bylo czego mierzyc.
  it('okres bez zamowien nie rysuje paska, tylko mowi ze nie ma danych', async () => {
    const s = sekcja(await pokaz('2026-04-01', '2026-04-30'));

    expect(s).not.toMatch(/style="width:/);
    expect(s).toMatch(/nie ma (jeszcze )?żadnego zamówienia|brak zamówień/i);
  });
});

// ——— PRZEBIEG SPRZEDAZY: „SPRZEDAZ DZIEN PO DNIU" (przebudowa 17.08.2026) ———————————————
describe('wykres „Sprzedaż dzień po dniu"', () => {
  // ⚠️ Prog 62 dni: dluzszy zakres przechodzi na slupki TYGODNIOWE — 90 dziennych kresek
  // na szerokosci karty to szum, nie wykres. Slupki tygodni uzywaja TYCH SAMYCH klas co
  // dzienne (geometria identyczna), wiec rozroznia je naglowek sekcji i LICZBA slupkow.
  it('zakres dluzszy niz 62 dni pokazuje tygodnie, nie dni', async () => {
    const odp = await wejdz('/raporty?od=2026-04-01&do=2026-06-30');
    expect(odp.body).toContain('tydzień po tygodniu');
    // Q2 2026 to 91 dni, ale tylko 14 tygodni — liczba slupkow zdradza, co narysowano.
    expect(odp.body.match(/<div class="dzien"/g).length).toBeLessThan(20);
  });

  it('62 dni to jeszcze slupki dzienne', async () => {
    const odp = await wejdz('/raporty?od=2026-05-01&do=2026-07-01');
    expect(odp.body).toContain('<div class="dzien"');
  });
});

// ——— ARKUSZ, KTORY TE KARTE POKAZUJE ————————————————————————————————————————————————
// ⚠️ PO CO TO TUTAJ: sam znacznik `.kanal-okienko` w HTML-u NIE POKAZUJE NICZEGO. Karta jest
// domyslnie NIEWIDOCZNA (opacity 0, visibility hidden) i o calym jej istnieniu rozstrzyga
// arkusz — gdyby regula `:hover` z niego wypadla, wszystkie testy wyzej dalej swiecilyby
// na zielono, a na ekranie nie byloby nic (ta sama choroba, co przy wysciolce paska filtrow
// na /finanse i przy ukladzie karty zamowienia).
describe('arkusz naprawdę pokazuje kartę kanału', () => {
  const arkusz = async () => readFileSync('src/public/oms-uklad.css', 'utf8');

  it('karta odsłania się na :hover wiersza', async () => {
    const regula = /\.kanal-wiersz:hover \.kanal-okienko\s*\{([^}]*)\}/.exec(await arkusz());
    expect(regula).not.toBeNull();
    expect(regula[1]).toMatch(/opacity:\s*1/);
    expect(regula[1]).toMatch(/visibility:\s*visible/);
  });

  // ⚠️ BEZ `position: relative` NA WIERSZU karta kotwiczy sie do dalekiego przodka i lada
  // gdzie — w HTML-u wyglada identycznie.
  it('wiersz jest kotwicą pozycjonowania karty', async () => {
    // ⚠️ WSZYSTKIE reguly konczace sie na `.kanal-wiersz {`, nie pierwsza z brzegu: wiersz
    // dziedziczy siatke po wspolnym selektorze z naglowkiem kolumn i to on stoi w arkuszu
    // wyzej. Wystarczy, ze pozycjonowanie niesie ktorakolwiek z nich.
    const reguly = [...(await arkusz()).matchAll(/\.kanal-wiersz\s*\{([^}]*)\}/g)];
    expect(reguly.length).toBeGreaterThan(0);
    expect(reguly.some((r) => /position:\s*relative/.test(r[1]))).toBe(true);
  });

  // ⚠️ `.panel` ma `overflow: hidden`, wiec karta OSTATNIEGO wiersza zostalaby scieta dolna
  // krawedzia sekcji — pod nim nie ma juz wiersza, ktory by ja pomiescil. Zdejmuje to
  // dopiero `panel--dymki`, a klasa i regula musza istniec OBIE.
  it('sekcja kanałów pozwala karcie wyjść poza panel', async () => {
    const body = (await wejdz('/raporty?od=2026-06-01&do=2026-06-30')).body;
    const przed = body.slice(0, body.indexOf('Skąd przyszła sprzedaż'));
    // Najblizszy PRZED naglowkiem znacznik sekcji — to on ma nosic klase.
    expect(przed.slice(przed.lastIndexOf('<section'))).toMatch(/^<section class="[^"]*panel--dymki/);
    const regula = /\.panel--dymki\s*\{([^}]*)\}/.exec(await arkusz());
    expect(regula).not.toBeNull();
    expect(regula[1]).toMatch(/overflow:\s*visible/);
  });
});

// ——— KONCENTRACJA TOP 10 ————————————————————————————————————————————————————————————
describe('koncentracja produktow', () => {
  it('pusty okres nie pokazuje koncentracji (null, nie „0%")', async () => {
    const odp = await wejdz('/raporty?od=2026-05-01&do=2026-05-31');
    expect(odp.body).not.toContain('odpowiada za');
  });
});

// ——— OSTRZEZENIA ZWINIETE W <details> ————————————————————————————————————————————————
describe('pas ostrzezen — zwiniety', () => {
  // ⚠️ WYCINAMY TRESC PO </style> — arkusz niesie regule `.ostrzezenia-zwijane`, wiec
  // liczenie po calym dokumencie mierzyloby CSS, nie ekran (ta sama zasada, co przy
  // testach rachunku na /finanse).
  const tresc = (body) => body.split('</style>').pop();

  it('bez ostrzezen nie ma nawet zwinietego paska', async () => {
    const odp = await wejdz('/raporty?od=2026-05-01&do=2026-05-31');
    expect(tresc(odp.body)).not.toContain('ostrzezenia-zwijane');
  });
});

// ——— SZEROKOSC UKLADU (FHD) ——————————————————————————————————————————————————————————
describe('szerokosc ukladu', () => {
  it('nie zawiera dawnej centrowanej ramy, a bloki raportu zachowują limit treści', async () => {
    const odp = await wejdz('/raporty');
    expect(odp.statusCode).toBe(200);
    const css = readFileSync('src/public/oms-uklad.css', 'utf8');
    expect(css).not.toMatch(/\.rama-oms\s*\{/);
    expect(css).toMatch(/\.szer-karta > [^{]*\{[^}]*max-width: 1222px/);
  });
});
