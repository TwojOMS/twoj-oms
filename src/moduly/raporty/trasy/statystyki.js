import { zakresZZapytania, nazwaOkresu, nazwaSkrotu } from '../../../domena/okresy-raportu.js';
import { statystykiWOkresie, pierwszyDzienZamowien } from '../../../domena/statystyki-okresu.js';
import { dzienWarszawa } from '../../../domena/format-daty.js';

// Zakladka STATYSTYKI — wysylka i platnosci. Trasa jest CIENKA: parsuje zakres, wola domene,
// renderuje. Wzorzec: `trasy/raporty.js`.
//
// ⚠️ TEN MODUL NICZEGO NIE LICZY. Mianownik sklada `zamowieniaOkresu`, rozklad uslug
// i terminowosc `statystyki-wysylki.js`, metody platnosci `statystyki-platnosci.js`,
// zakresy `okresy-raportu.js`. Druga sciezka liczaca to samo rozjechalaby sie przy
// pierwszej zmianie reguly.

// ⚠️ PIERWSZY DZIEN OMS-U. Zamowienia z przewoznikiem, metoda platnosci i data wyslania
// zaczynaja sie w dniu uruchomienia OMS-u; historia (`sprzedaz_historyczna`, rzad dziesiatek
// tysiecy wierszy) niesie wylacznie dzien, kwote, status i flage faktury. Zakres wychodzacy
// przed te date dostaje pasek zastrzezenia — inaczej „Ten rok" pokazywalby garstke
// zamowien i wygladalo to jak awaria.
// Początek pokrycia danych otrzymujemy z konfiguracji, a bez niej — z pierwszego zamówienia w bazie.

const SKROTY = [
  'dzisiaj',
  'ten-miesiac',
  'poprzedni-miesiac',
  'ten-kwartal',
  'poprzedni-kwartal',
  'ten-rok',
  'poprzedni-rok',
  'ostatnie-30',
];

// ⚠️ CZAS WARSZAWSKI, nie UTC — ta sama funkcja, co przy /raporty. Pierwszego dnia miesiaca
// o 01:30 czasu polskiego `new Date().toISOString()` pokazuje jeszcze miesiac POPRZEDNI.
export function zarejestrujTrasyStatystyk(app, { db, config, statystykiRozmow, teraz }) {
  app.get('/statystyki', async (req, reply) => {
    const chwila = teraz();
    const dzien = dzienWarszawa(chwila.toISOString());
    const { zakres, blad } = zakresZZapytania(req.query ?? {}, dzien);
    const skroty = SKROTY.map((klucz) => ({ klucz, etykieta: nazwaSkrotu(klucz, dzien) }));
    if (blad) {
      return reply.view('statystyki.ejs', {
        blad,
        zakres: null,
        skroty,
        uslugi: null,
        termin: null,
        platnosci: null,
        przedOmsem: false,
      });
    }
    const statystyki = await statystykiWOkresie(db, zakres, config.regulySprzedazy);
    // Bez OMS_STATYSTYKI_PIERWSZY_DZIEN początkiem danych jest dzień pierwszego
    // zamówienia w bazie (env wygrywa). Liczony przy każdym wejściu — zamówienia przybywają.
    const pierwszyZBazy = config.pierwszyDzienOms ? null : pierwszyDzienZamowien(db);
    const pierwszyDzien = config.pierwszyDzienOms ?? pierwszyZBazy;
    return reply.view('statystyki.ejs', {
      blad: null,
      zakres,
      nazwa: nazwaOkresu(zakres),
      skroty,
      ...statystyki,
      wiadomosci: statystykiRozmow({ teraz: chwila, od: zakres.od, do: zakres.do }),
      // Pasek zastrzezenia zalezy WYLACZNIE od zakresu, nie od tego, czy cos znaleziono:
      // pusty styczen ma ten sam powod pustki, co styczen z jednym zamowieniem.
      przedOmsem: !pierwszyDzien || zakres.od < pierwszyDzien,
      pierwszyDzien,
      pierwszyDzienZBazy: pierwszyZBazy !== null,
    });
  });
}
