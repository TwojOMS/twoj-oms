import { regulyHistorii } from '../../src/moduly/kanaly/historia.ts';
import { klasyfikacjaHistorycznaFixture } from './przykladowe-dane-raportow.js';
// Filtry zamówień testowych i klienci WDT fixture (rdzeń; ten sam zestaw dla historii i OMS-u).
export const regulyFiltrowFixture = regulyHistorii({
  OMS_KLIENCI_WDT: 'peter.novak@alfatrend.sk,info@alfatrend.sk',
  OMS_HISTORIA_MAILE_TESTOWE: 'anna.wzorcowa@example.test,jan.wzorcowy@example.test',
  OMS_HISTORIA_DOMENY_TESTOWE: 'example.com',
  OMS_HISTORIA_PREFIKSY_TESTOWE: 'testpsm',
  OMS_HISTORIA_NAZWY_TESTOWE: 'test psm,pracownia półcień',
});
const regulyFixture = { ...regulyFiltrowFixture, klasyfikacja: klasyfikacjaHistorycznaFixture };
export const regulyRaportowFixture = regulyFixture;
import * as sprzedaz from '../../src/domena/sprzedaz-okresu.js';
import { rachunekOkresu as rachunek } from '../../src/domena/rachunek-zarzadczy.js';
import { zamowieniaOkresu as zamowienia } from '../../src/domena/statystyki-okresu.js';

// Jawne wejście frozen. Każdy wynik wylicza produkcyjna domena.
export const PODLOGA = '2026-01';
export const PODLOGA_ZWROTOW = '2026-08-15';
export const KLIENCI_WDT = regulyFixture.klienciWdt;
export const czyTestowe = (email, nazwa) => sprzedaz.czyTestowe(email, nazwa, regulyFixture);
export const sprzedazWOkresie = (db, zakres) => sprzedaz.sprzedazWOkresie(db, zakres, regulyFixture);
export const zwrotyWOkresie = (db, zakres) => sprzedaz.zwrotyWOkresie(db, zakres, regulyFixture);
export const nettoZamowieniaGrosze = (brutto, email) => sprzedaz.nettoZamowieniaGrosze(brutto, email, KLIENCI_WDT);
export const rachunekOkresu = (db, zakres) =>
  rachunek(db, zakres, { regulySprzedazy: regulyFixture, podlogaKosztow: PODLOGA });
export const zamowieniaOkresu = (db, zakres) => zamowienia(db, zakres, regulyFixture);
export const configRaportowFixture = {
  podlogaKosztow: PODLOGA,
  kontoHistorii: 9,
  regulySprzedazy: regulyFixture,
  podlogaZwrotow: PODLOGA_ZWROTOW,
  pierwszyDzienOms: '2026-07-03',
  nazwaSklepuHistorii: 'swietlik.example.test',
  dataImportuHistorii: '2026-08-27',
  nazwyKanalow: {
    ALLEGRO_SWIETLIK: 'Allegro swietlik_pl',
    ALLEGRO_POLCIEN2: 'Allegro Półcień Druga',
    SWIETLIK_PL: 'Swietlik.example.test',
    SWIETLIK_PRO: 'Pracownia Świetlik PRO',
    INDYWIDUALNE: 'Indywidualne',
    RECZNE: 'Ręczne',
    DROPSHIPPING: 'Dropshipping',
    B2B: 'B2B',
    GDD: 'GDD (Fundacja)',
    PRESTASHOP_ARCHIWUM: 'Prestashop (archiwum)',
    WOO_POLCIEN2: 'Woo Półcień Druga (archiwum)',
    ETSY_ARCHIWUM: 'Etsy (archiwum)',
  },
};
