import { zl } from './kwoty.js';
import { szewHistorii } from './szew-historii.js';

// Pas ostrzezen ekranu raportow.
//
// ⚠️ LISTA JEST ZAMKNIETA I MA TAKA ZOSTAC. Ostrzezenie wyjace przy dobrych danych przestaje
// znaczyc cokolwiek — regula „podejrzany brak tagu" wypisywala alarmy
// o POPRAWNIE otagowanym hurcie i przez to nikt nie czytal calego pasa.

const odmiana = (n, jeden, kilka, wiele) => {
  if (n === 1) return jeden;
  const r = n % 10;
  const d = n % 100;
  return r >= 2 && r <= 4 && !(d >= 12 && d <= 14) ? kilka : wiele;
};

export function ostrzezenia(wiersze, { od, do: doDnia, granice, kanalGddWHistorii, historia = szewHistorii }) {
  const wynik = [];

  // 1. Okres przecina granice historii — liczby z dwoch epok, warto o tym wiedziec.
  const przeciete = granice.filter((g) => g.do_dnia >= od && g.do_dnia < doDnia);
  if (przeciete.length) {
    wynik.push({
      kod: 'granica',
      tresc:
        `Okres przecina granicę historii: ${przeciete.map((g) => `${g.kanal} (do ${g.do_dnia})`).join(', ')}.` +
        ` Do tej daty liczby pochodzą z ${historia?.nazwaZrodla ?? 'historii'}, po niej — z panelu.`,
    });
  }

  // 2. Ostrzeżenie modułu historii o wierszach historii bez tagu (szew modułu historii sprzedaży).
  const bezTagu = historia?.ostrzezenieBezTagu(wiersze);
  if (bezTagu) wynik.push(bezTagu);

  // 3. Zamowienia bez potwierdzonej platnosci — 67 sztuk na 9 425,65 zl netto w I polroczu
  //    2026 i do dzis nie wiadomo, czy to porzucone koszyki. Raport ma dac material.
  const bezPlatnosci = wiersze.filter((w) => !w.oplacone);
  if (bezPlatnosci.length) {
    const suma = bezPlatnosci.reduce((s, w) => s + w.nettoGrosze, 0);
    wynik.push({
      kod: 'bez-platnosci',
      tresc:
        `${bezPlatnosci.length} ${odmiana(bezPlatnosci.length, 'zamówienie', 'zamówienia', 'zamówień')}` +
        ` bez potwierdzonej płatności, na ${zl(suma).replace('.', ',')} zł netto.` +
        ' Porzucone, ale nieanulowane zamówienie liczy się tutaj jako sprzedaż.',
    });
  }

  // 4. Kanal z tagu historii (`tagGdd`) znika po granicy — OMS nie ma dzis dla niego znacznika.
  //    Granice ma kazdy kanal algorytmiczny (demo zaklada ja wszystkim), wiec o samym
  //    kanale mowi wylacznie instancja, ktorej klasyfikacja ten tag ma.
  const granicaGdd = kanalGddWHistorii === true ? granice.find((g) => g.kanal === 'GDD') : undefined;
  if (granicaGdd && doDnia > granicaGdd.do_dnia) {
    wynik.push({
      kod: 'gdd',
      tresc:
        `Po granicy historii kanał ${granicaGdd.kanal} nie istnieje —` +
        ' panel nie ma dziś znacznika, który odróżniałby go od zamówień indywidualnych.' +
        ' Te zamówienia wchodzą po granicy do kanału Indywidualne.',
    });
  }

  return wynik;
}
