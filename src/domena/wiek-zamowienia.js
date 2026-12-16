// Zegar wieku zamówienia na liście.
//
// Jedna formuła spóźnienia dla wszystkich typów: po terminie ⇔ dniRoboczeMiedzy(start, teraz)
// > limit. Kolor pojawia się DOPIERO po przekroczeniu — faza ostrzegawcza odrzucona wprost.
//
// ⚠️⚠️ SAMA FORMUŁA (typ → limit, start zegara, odcięcie 12:00) NIE MIESZKA JUŻ W TYM PLIKU
// — stoi w `domena/termin-wysylki.js`, bo zakładka STATYSTYKI zadaje jej to
// samo pytanie o INNY moment („czy paczka, która wyszła, wyszła w terminie"). Druga kopia
// limitów i odcięcia rozjechałaby się przy pierwszej zmianie reguły, i to cicho: obie liczby
// wyglądałyby sensownie, a mówiłyby co innego. Uzasadnienia każdej z tych reguł — razem
// z tym, dlaczego godzinę wolno czytać WYŁĄCZNIE przez `fmtDataCzasKrotko` — siedzą przy
// nich, w tamtym pliku.
//
// ⚠️ TEN PLIK ZOSTAJE PRZY DWÓCH ROBOTACH, których tamten nie zna: GAŚNIĘCIU zegara
// (wysłane albo anulowane → `null`) i SKŁADANIU NAPISÓW dla listy. Gaśnięcie jest tutaj
// właśnie dlatego, że statystyki potrzebują dokładnie odwrotnie — wyłącznie zamówień
// wysłanych.
import { dniRoboczeMiedzy } from './etap-przesylki.js';
import { dzienWarszawa } from './format-daty.js';
import { anulowaneEfektywnie } from './status-reczny.js';
import {
  typZamowienia,
  startZegara,
  terminZamowienia,
  dzienTerminu,
  dniPoTerminie,
  zakresDatyWysylki,
} from './termin-wysylki.js';

// Ta sama zasada, co w panelu indywidualnym: ekspres poznaje się po NAZWIE pozycji („ekspres”,
// „priorytetowa”), bo dodatek z formularza proformy wchodzi do zamówienia pozycją „Realizacja
// ekspresowa”.
const FRAGMENTY_EKSPRESU = ['ekspres', 'priorytetowa'];

export function czyEkspres(pozycje) {
  return (pozycje ?? []).some((p) => {
    const nazwa = String(p?.nazwa ?? '').toLowerCase();
    return FRAGMENTY_EKSPRESU.some((f) => nazwa.includes(f));
  });
}

const DZIEN_MS = 24 * 3600 * 1000;
const DNI_TYG = ['nd', 'pn', 'wt', 'śr', 'czw', 'pt', 'sob'];

const odmianaDniRob = (n) => (n === 1 ? '1 dzień rob.' : `${n} dni rob.`);
const odmianaDni = (n) => (n === 0 ? 'dziś' : n === 1 ? '1 dzień' : `${n} dni`);

function etykietaDnia(dzienIso, dzisIso) {
  const roznica = (Date.parse(`${dzienIso}T00:00:00Z`) - Date.parse(`${dzisIso}T00:00:00Z`)) / DZIEN_MS;
  // „dziś" obejmuje też weekend po piątkowym terminie — o kolorze i tak decyduje wyłącznie poTerminie.
  if (roznica <= 0) return 'dziś';
  if (roznica === 1) return 'jutro';
  const d = new Date(Date.parse(`${dzienIso}T00:00:00Z`));
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${DNI_TYG[d.getUTCDay()]} ${dd}.${mm}`;
}

/**
 * `null` = zegar nie dotyczy (wysłane, anulowane). Poza tym ZAWSZE oddaje gotowe napisy —
 * widok niczego nie skleja i nie tłumaczy (ta sama zasada, co ikony listy).
 */
export function wiekZamowienia(z, teraz = new Date()) {
  if (z?.wyslane_at || anulowaneEfektywnie(z)) return null;
  const terazIso = teraz instanceof Date ? teraz.toISOString() : String(teraz);
  const dzis = dzienWarszawa(terazIso);

  // Wiek liczony DNIAMI WARSZAWSKIMI, nie surową różnicą chwil — daty sklepu i nasze
  // znaczniki UTC muszą wpadać w ten sam dzień, w którym pokazuje je kolumna (format-daty).
  const dzienZlozenia = dzienWarszawa(z?.utworzone_at ?? '');
  const wiekDni =
    dzienZlozenia && dzis
      ? Math.max(0, Math.round((Date.parse(`${dzis}T00:00:00Z`) - Date.parse(`${dzienZlozenia}T00:00:00Z`)) / DZIEN_MS))
      : 0;
  const wiek = odmianaDni(wiekDni);

  // ⚠️ JEDNA FORMUŁA TERMINU NA PANEL — typ, start, limit i odcięcie 12:00 liczy
  // domena/termin-wysylki.js, ten sam moduł, z którego liczy zakładka STATYSTYKI.
  // Żadna z tych czterech reguł nie ma prawa stać w tym pliku drugi raz.
  const typ = typZamowienia(z);
  // `null` znaczy „zegar nie ma od czego ruszyć": nieopłacona przedpłata albo śmieciowa data.
  const termin = terminZamowienia(z);
  if (!termin) {
    // Rozróżnienie, którego `terminZamowienia` nie robi, bo nie musi: BRAK wpłaty dostaje
    // napis do człowieka, a ŚMIECIOWA data — pusty opis i zegar bez koloru.
    if (!startZegara(z)) return { wiek, opis: 'czeka na wpłatę', poTerminie: false, typ };
    return { wiek, opis: '', poTerminie: false, typ };
  }
  const { start, limit, cutoffAllegro } = termin;
  // Potrzebne niżej, przy wyborze słowa „złożone" vs „opłacone".
  const odZlozenia = Boolean(z?.pobranie) || Boolean(z?.b2b);

  // ⚠️ SPÓŹNIENIE MIERZY `dniPoTerminie` — ta sama miara, co statystyki i karta.
  const spoznienie = dniPoTerminie(termin, terazIso);
  if (spoznienie > 0) return { wiek, opis: `po terminie o ${odmianaDniRob(spoznienie)}`, poTerminie: true, typ };
  // Ręczna data: sam dzień, bez „x/7 dni rob.” — licznik od wpłaty nie ma tu nic do rzeczy.
  // Bez wpłaty ręczna data i tak prowadzi zegar — dopisek mówi, czego brakuje.
  if (termin.reczny) {
    const brakWplaty = termin.start ? '' : ' · czeka na wpłatę';
    return {
      wiek,
      opis: `wysyłka: ${etykietaDnia(termin.reczny, dzis)} · data ręczna${brakWplaty}`,
      poTerminie: false,
      typ,
    };
  }

  const prefiks = odZlozenia && !z?.oplacone_at ? 'złożone' : 'opłacone';
  if (limit >= 2) {
    const zuzyte = dniRoboczeMiedzy(start, terazIso);
    return {
      wiek,
      opis: `od ${prefiks === 'złożone' ? 'złożenia' : 'wpłaty'} ${zuzyte}/${limit} dni rob.`,
      poTerminie: false,
      typ,
    };
  }
  const deadline = dzienTerminu(termin);
  let opis = `wysyłka: ${etykietaDnia(deadline, dzis)}`;
  // ⚠️ Dopisek 12:00 WYŁĄCZNIE przy starcie PRZED odcięciem. Tam niesie
  // powód, dla którego paczka ma wyjechać jeszcze DZIŚ — czyli jedyne miejsce, gdzie odcięcie
  // zmienia czyjeś działanie. Przy „jutro" mówiłby to, co termin już powiedział, a przy
  // sobotnim zamówieniu byłby wręcz zmyśleniem (odcięcie nie brało udziału w decyzji).
  // `cutoffAllegro` niesie już oba warunki: kanał Allegro I dzień roboczy przed 12:00.
  if (cutoffAllegro) opis += ` · ${prefiks} przed 12:00`;
  return { wiek, opis, poTerminie: false, typ };
}

const dzienNaKarcie = (dzienIso, zRokiem = true) => {
  const [r, m, d] = dzienIso.split('-');
  const dzien = `${DNI_TYG[new Date(Date.parse(`${dzienIso}T00:00:00Z`)).getUTCDay()]} ${d}.${m}`;
  return zRokiem ? `${dzien}.${r}` : dzien;
};

// Termin w nagłówku karty: tylko dla zamówienia, które jeszcze czeka na wysyłkę.
function naglowekTerminu(termin, z, terazIso) {
  if (!termin || z?.wyslane_at || anulowaneEfektywnie(z)) return null;
  const po = dniPoTerminie(termin, terazIso);
  if (po > 0) return { napis: `Po terminie o ${odmianaDniRob(po)}`, stan: 'po' };
  const dzien = dzienTerminu(termin);
  if (dzien <= dzienWarszawa(terazIso)) return { napis: 'Wysłać dziś', stan: 'dzis' };
  return { napis: `Wysłać do ${dzienNaKarcie(dzien, false)}`, stan: 'zwykly' };
}

function objasnienieStandardu(termin, z) {
  if (termin.cutoffAllegro) return 'standard: Allegro przed 12:00 — wysyłka tego dnia';
  const od = Boolean(z?.pobranie) || Boolean(z?.b2b) ? 'złożenia' : 'wpłaty';
  if (termin.typ === 'ekspres') return `standard: ekspres — ${odmianaDniRob(termin.limit)} od ${od}`;
  if (termin.typ === 'indywidualne') return `standard: indywidualne — ${odmianaDniRob(termin.limit)} od ${od}`;
  return `standard: ${odmianaDniRob(termin.limit)} od ${od}`;
}

/**
 * Wiersz „Termin wysyłki” na karcie zamówienia — gotowe napisy, widok niczego nie
 * skleja. `ocena` mówi, jak poszło: po wysyłce „w terminie / po terminie”, przed — tylko
 * spóźnienie. `moznaZmienic` = false po wysyłce (inaczej da się po
 * fakcie „poprawić” spóźnioną wysyłkę i statystyka przestaje mówić prawdę).
 */
export function terminNaKarcie(z, teraz = new Date()) {
  const terazIso = teraz instanceof Date ? teraz.toISOString() : String(teraz);
  const termin = terminZamowienia(z);
  // Granice pola daty w przeglądarce — te same, które sprawdza `parsujDateWysylki` przy zapisie.
  // ⚠️ MINIONA RĘCZNA DATA OBNIŻA `min` do siebie: przy `min = dziś` przeglądarka
  // nie wysłałaby formularza z obecną wartością — ani „Zapisz”, ani „Przywróć standardowy termin”.
  const zakres = zakresDatyWysylki(dzienWarszawa(terazIso));
  const wynik = {
    reczny: Boolean(termin?.reczny),
    wartoscPola: termin?.reczny ?? '',
    poleOd: termin?.reczny && termin.reczny < zakres.od ? termin.reczny : zakres.od,
    poleDo: zakres.do,
    moznaZmienic: !z?.wyslane_at,
    napis: '',
    objasnienie: '',
    ocena: '',
    ocenaZla: false,
    naglowek: naglowekTerminu(termin, z, terazIso),
  };
  if (!termin) {
    wynik.napis = startZegara(z) ? 'nie da się policzyć (błędna data startu)' : 'zegar ruszy po wpłacie';
    return wynik;
  }
  wynik.napis = `do ${dzienNaKarcie(dzienTerminu(termin))}`;
  if (!termin.reczny) wynik.objasnienie = objasnienieStandardu(termin, z);
  if (z?.wyslane_at) {
    const po = dniPoTerminie(termin, z.wyslane_at);
    wynik.ocena = po > 0 ? `wysłane po terminie o ${odmianaDniRob(po)}` : 'wysłane w terminie';
    wynik.ocenaZla = po > 0;
  } else if (!anulowaneEfektywnie(z)) {
    const po = dniPoTerminie(termin, terazIso);
    if (po > 0) wynik.ocena = `po terminie o ${odmianaDniRob(po)}`;
    wynik.ocenaZla = po > 0;
  }
  return wynik;
}
