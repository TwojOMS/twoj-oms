// @ts-check
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pobierzZamowienie, dopiszLog } from '../../../oms/db/zamowienia.js';
import {
  rozpocznijPrzesylke,
  zakonczPrzesylke,
  oznaczBlad,
  oznaczDoWyjasnienia,
  zapiszBladSync,
  oznaczTworzonaUKuriera,
  oznaczPlatnoscOdrzucona,
  zapiszProbeOplaty,
  pobierzPrzesylke,
  zapiszIdPrzesylkiKuriera,
} from '../db/przesylki.js';
import { wybierzKuriera } from '../../../oms/kurierzy/index.js';
import { metodaNadaniaErli } from './droga-nadania-erli.js';
import { bladOperatora } from '../../../domena/bledy.js';
import { czyTylkoOdczyt, TYLKO_ODCZYT } from '../../../domena/woo-uprawnienia.js';
import { przekazNumerKanalu } from './numer-kanalu.js';
import { bezpiecznaNazwa } from '../../../domena/pliki.js';
import { adresOdbiorcy } from '../../../domena/adres-odbiorcy.js';
import { powodBrakuGotowosciNadania } from '../../../domena/gotowosc-nadania.js';
// Kurier WSKAZANY przez czlowieka — potrzebny wylacznie zamowieniom z Allegro, ktorych
// metody panel nie umie nadac sam. Patrz domena/kurier-nadania.js.
import {
  metodaNadania,
  wymagaUmowyPobrania,
  powodUmowyPobrania,
  powodOdmowyZamiennika,
} from '../../../domena/kurier-nadania.js';
import { czyPobranie, kwotaPobrania as kwotaPobraniaZamowienia } from '../../../domena/wysylka.js';
import {
  przedplatyPrzedPobraniem,
  niedoplataPobrania,
  bladKwotyPobraniaZamowienia,
} from '../../../domena/platnosci.js';
import { zl } from '../../../domena/kwoty.js';
import { odczytajKwotePobrania } from '../../../domena/pobranie-nadania.js';
import { umowyPobraniaFirmy } from '../db/umowy-pobrania.js';
import { MODULY_KURIEROW, modulKuriera, metodaKuriera, modulKurieraLubNull } from '../../../domena/moduly-kurierow.ts';
import { stanPrzesylki } from '../../../domena/przesylka-stan.js';
// ⚠️ OSOBNY `import` OBOK RE-EKSPORTU NIZEJ I TO NIE JEST DUBLOWANIE. `export { X } from '...'`
// NIE wprowadza `X` do zasiegu modulu, a `createNadanie` uzywa tej stalej jako wartosci
// domyslnej parametru — bez tej linii plik wywalilby sie na `PACZKA_DOMYSLNA is not defined`
// dopiero przy wywolaniu, czyli przy pierwszym nadaniu.
import { PACZKA_DOMYSLNA } from '../../../domena/ustawienia-panelu.js';
import { dodajNotatkeZPowtorka, tekstNotatkiNadania, ponowNotatkeNadania, PREFIKS_NOTATKI } from './notatka-nadania.js';

// ⚠️ STAŁA MIESZKA W DOMENIE (domena/szablony-paczek.js; ustawienia-panelu.js ją re-eksportuje), bo jest FALLBACKIEM ustawienia,
// a nie jedynym źródłem wartości. Re-eksport zostaje, bo stąd czytają ją testy usługi nadania.
//
// ⚠️ TO NADAL NIE SĄ WYMIARY KARTONU — uzasadnienie 110×75×1 stoi przy definicji w domenie.
// Tutaj wartość służy WYŁĄCZNIE jako punkt startowy dla wywołań spoza HTTP: trasy czytają
// paczkę z ustawień (trasy/nadanie.js) i przekazują ją jawnie.
export { PACZKA_DOMYSLNA } from '../../../domena/ustawienia-panelu.js';

// Czy brak ZPL po nadaniu to fakt do logu — z opisu kuriera (WzA: etykieta PDF z wyboru, świadomy brak).
// Kurier spoza rejestru: jak dotąd (zapis „BRAK”). Bez rzucania — tu numer listu jest już przydzielony.
/** @param {unknown} kurier */
export const zplPrzyNadaniu = (kurier) =>
  typeof kurier !== 'string' ||
  !Object.hasOwn(MODULY_KURIEROW, kurier) ||
  modulKuriera(kurier).umiejetnosci.etykieta.zplPrzyNadaniu;

/** @param {import('../nadanie-typy.ts').OpcjeNadania} opcje */
export function createNadanie({
  db,
  kurierzy,
  klienci = {},
  klienciKanalow = {},
  katalogEtykiet,
  paczkaDomyslna = PACZKA_DOMYSLNA,
  czekaj = undefined,
}) {
  // Katalog zakladamy przy BUDOWIE uslugi, czyli zanim ktokolwiek dotknie DPD.
  // Przy pierwszym uruchomieniu panelu tego katalogu po prostu nie ma, a odkrycie tego
  // dopiero po nadaniu paczki oznaczaloby przydzielony numer listu bez miejsca na etykiete.
  mkdirSync(katalogEtykiet, { recursive: true });

  /**
   * OGON UDANEGO NADANIA: pliki etykiet → zapis przesyłki → log → notatka w sklepie.
   *
   * Osobna funkcja, bo prowadzą tu DWIE drogi: zwykłe nadanie
   * i przycisk „Sprawdź ponownie" (sprawdzPonownie niżej), który dobiera numer i etykiety
   * przesyłki JUŻ UTWORZONEJ u kuriera. Dwie kopie tego kodu rozjechałyby się przy
   * pierwszej zmianie — a to jest miejsce, w którym numer listu trafia do bazy.
   */
  /** @param {{z: import('../nadanie-typy.ts').ZamowienieNadania, przesylkaId: number, kurier: string, wynik: import('../../../core/kontrakty.ts').WynikNadania, adresUzytyJson: string | null}} dane */
  async function dokonczNadanie({ z, przesylkaId, kurier, wynik, adresUzytyJson }) {
    // Numer listu jest cenniejszy niz plik etykiety: nie przydzielimy go drugi raz.
    // Awaria zapisu pliku NIE MOZE wiec przerwac zapisu przesylki, bo
    // zostawialaby wiersz 'w_trakcie' bez numeru, na zawsze blokujacy indeks czesciowy
    // (jedynym wyjsciem bylby reczny UPDATE w SQLite).
    let sciezka = null;
    if (wynik.etykietaPdf) {
      try {
        sciezka = join(katalogEtykiet, `${bezpiecznaNazwa(z.numer)}-${bezpiecznaNazwa(wynik.numerListu)}.pdf`);
        writeFileSync(sciezka, wynik.etykietaPdf);
      } catch (przyczyna) {
        const e = /** @type {import('../nadanie-typy.ts').BladNadania} */ (przyczyna);
        sciezka = null;
        dopiszLog(db, z.id, { akcja: 'etykieta', wynik: `BŁĄD zapisu: ${e.message}` });
      }
    }

    // ZPL dla Zebry — dokladnie ten sam wzorzec odpornosci co PDF wyzej i z tego samego
    // powodu: numer listu jest juz przydzielony, wiec ANI awaria pobrania ZPL od DPD
    // (wynik.etykietaZpl === null, patrz kurierzy/dpd.js), ANI awaria zapisu pliku na dysk
    // nie moze zakleszczyc zamowienia. Pobranie ZPL PRZY NADANIU (a nie przy druku) znaczy,
    // ze powtorny wydruk z kolejki druku nie wymaga juz kolejnej rozmowy z DPD.
    let sciezkaZpl = null;
    if (wynik.etykietaZpl) {
      try {
        sciezkaZpl = join(katalogEtykiet, `${bezpiecznaNazwa(z.numer)}-${bezpiecznaNazwa(wynik.numerListu)}.zpl`);
        writeFileSync(sciezkaZpl, wynik.etykietaZpl);
      } catch (przyczyna) {
        const e = /** @type {import('../nadanie-typy.ts').BladNadania} */ (przyczyna);
        sciezkaZpl = null;
        dopiszLog(db, z.id, { akcja: 'etykieta-zpl', wynik: `BŁĄD zapisu: ${e.message}` });
      }
    } else if (zplPrzyNadaniu(kurier)) {
      // DPD nie oddalo ZPL-a (siec, zly status, brak documentData — patrz zplBladOpis
      // w kurierzy/dpd.js). To FAKT do zapisania, nie awaria nadania: operator ma PDF
      // i widzi na karcie, ze druku na Zebrze nie bedzie, zamiast po cichu czekac
      // na przycisk „Drukuj", ktory nigdy sie nie pojawi.
      dopiszLog(db, z.id, {
        akcja: 'etykieta-zpl',
        wynik: `BRAK: ${wynik.zplBladOpis ?? 'DPD nie oddało etykiety ZPL.'}`,
      });
    }

    zakonczPrzesylke(db, przesylkaId, {
      numerListu: wynik.numerListu,
      etykietaSciezka: sciezka,
      etykietaZplSciezka: sciezkaZpl,
      surowa: wynik.surowa,
      // Adres FAKTYCZNIE użyty przy tym nadaniu — nie ten z zamówienia w sklepie, który
      // od tej chwili może być już nieaktualny (operator go poprawił). Bez tego panel
      // przestałby wiedzieć, dokąd paczka NAPRAWDĘ pojechała.
      adresUzyty: adresUzytyJson,
    });
    dopiszLog(db, z.id, { akcja: 'nadanie', wynik: wynik.numerListu });

    // ⚠️ NADANIE NIE ZMIENIA STATUSU — ani w panelu, ani w sklepie: etykieta powstaje przy
    // PAKOWANIU, a paczka wyjeżdża z kurierem dzień później. Statusem rządzi fakt
    // `wyslane_at`, który ustawia człowiek, i DOPIERO ON jedzie do sklepu jako 'completed'
    // (zamowienia/services/sync-sklep.js). Notatka z numerem listu zostaje: to osobna
    // sprawa niż status.
    // ⚠️ ZAMOWIENIE RECZNE NIE ISTNIEJE W SKLEPIE. Jego `zrodlo_id` to WYLACZNIE pozycja
    // we wlasnej serii numeracji (R/RRRR/NNN, patrz oms/db/zamowienia-reczne.js), a NIE
    // identyfikator zadnego zamowienia Woo — ta sama pułapka, którą obsługuje też
    // domena/sync-sklep.js (statusDlaSklepu patrzy na POCHODZENIE, nie na
    // obecnosc `zrodlo_id`). Notatka wyslana pod ten numer trafialaby w przypadkowe cudze
    // zamowienie w Woo (albo w nic) i wracala jako blad synchronizacji, ktory nie opisuje
    // niczego prawdziwego — zamowienie wisialo na liscie „do zalatwienia" na zawsze.
    // Pominiecie MUSI byc widoczne w logu jako SWIADOMA decyzja, nie cichy `if`, zeby
    // odrozniala sie od awarii.
    // Kanał z własnym API numeru kończy tutaj; pozostałe zachowują notatkę.
    if (await przekazNumerKanalu({ db, klienci, klienciKanalow }, przesylkaId)) return;
    if (z.sklep === 'reczne') {
      dopiszLog(db, z.id, {
        akcja: 'sync-woo',
        wynik: 'POMINIĘTO: zamówienie ręczne nie istnieje w sklepie — notatka nie ma dokąd pojechać.',
      });
    } else if (!klienci[z.sklep]) {
      // Sklep bez skonfigurowanych kluczy — notatka nie ma dokad pojechac. To NIE jest
      // awaria nadania: paczka juz jedzie, a brak notatki ma zostac widoczny w logu.
      dopiszLog(db, z.id, {
        akcja: 'sync-woo',
        wynik: `POMINIĘTO: brak konfiguracji sklepu „${z.sklep}" — notatka nie ma dokąd pojechać.`,
      });
    } else if (czyTylkoOdczyt(klienci[z.sklep])) {
      // Sklep podłączony kluczem „Odczyt” — świadome pominięcie, nie awaria. Bez śladu
      // `sync_woo_blad`, bo zegar ponowień i tak nie ma czego wysłać; karta mówi to sama (sklepTylkoOdczyt).
      dopiszLog(db, z.id, { akcja: 'sync-woo', wynik: `POMINIĘTO: ${TYLKO_ODCZYT}` });
    } else {
      // Paczka juz istnieje fizycznie, wiec awaria zapisu notatki NIE moze wycofac nadania —
      // numer listu i etykieta zostaja, notatke odsylamy „best effort".
      try {
        // Jedna powtórka po chwilowym błędzie sieci (services/notatka-nadania.js).
        await dodajNotatkeZPowtorka(klienci[z.sklep], z.zrodlo_id, tekstNotatkiNadania(kurier, wynik.numerListu), {
          czekaj,
        });
        dopiszLog(db, z.id, { akcja: 'sync-woo', wynik: 'OK' });
      } catch (przyczyna) {
        const e = /** @type {import('../nadanie-typy.ts').BladNadania} */ (przyczyna);
        // Nieudana synchronizacja MUSI byc widoczna, nie tylko zalogowana: zaden widok nie
        // renderuje tabeli `log`, wiec bez tego zapisu przy przesylce operator nie ma jak
        // sie dowiedziec, ze notatka z numerem listu nie trafila do klienta.
        zapiszBladSync(db, przesylkaId, `${PREFIKS_NOTATKI}${e.message}`);
        dopiszLog(db, z.id, { akcja: 'sync-woo', wynik: `BŁĄD: notatka: ${e.message}` });
      }
    }
  }

  // `kolejnosc` to numer paczki, ktora wlasnie nadajemy — patrz rozpocznijPrzesylke.
  // Domyslne 1 znaczy „pierwsza paczka" i jest DAWNYM zachowaniem tej funkcji: bez jawnego
  // numeru kazde wywolanie celuje w to samo miejsce w indeksie, wiec drugie odbija sie
  // od bazy. Numeru NIE WOLNO tu wyliczac z bazy — wtedy dwa szybkie klikniecia dostalyby
  // numery 1 i 2 i obie paczki fizycznie by wyjechaly. Kto chce paczke nr 2, musi ja nazwac.
  // ⚠️ `punktOdbioru`: kod paczkomatu POPRAWIONY na ekranie nadania, jak
  // `adres` wyzej. Opcjonalny — wywolania spoza HTTP (testy, DPD) go nie podaja i wtedy
  // klient InPostu sam siega po `zamowienie.punkt_odbioru` (kurierzy/inpost.js). DPD ten
  // argument w ogole nie czyta, wiec przekazanie go zawsze jest bezpieczne.
  // ⚠️ `kwotaPobrania`: kwota pobrania POPRAWIONA na ekranie nadania — TA SAMA rodzina
  // co `adres` i `punktOdbioru`. Nadpisanie jest JEDNORAZOWE: leci do kuriera przy TYM
  // nadaniu i NIE ZAPISUJE SIE do zamowienia (ani do kolumny `kwota_pobrania`, ani do
  // `wysylka_reczna_json`) — trwala korekta ma swoje miejsce na karcie. Opcjonalne:
  // wywolania spoza formularza (nadanie zbiorcze, testy) go nie podaja i wtedy kwota
  // pochodzi z zamowienia, dokladnie jak dotad.
  // ⚠️ `kurierWybrany`: kurier WSKAZANY PRZEZ CZLOWIEKA na ekranie nadania.
  // Ma znaczenie WYLACZNIE dla zamowien z Allegro — tam panel nie zna kuriera, bo paczke
  // z tego kanalu nadaje sie etykieta kupiona w panelu Allegro, a nasza umowa wchodzi
  // dopiero przy dosylce albo zamienniku. Dla wszystkich pozostalych zamowien wartosc jest
  // IGNOROWANA (domena/kurier-nadania.js) i nic sie dla nich nie zmienia.
  //
  // Wybor jest JEDNORAZOWY — dokladnie jak `punktOdbioru` i `kwotaPobrania` wyzej: leci
  // do kuriera przy TYM nadaniu i NIE zapisuje sie do zamowienia. Trwale przestawienie
  // metody ma swoje miejsce na karcie i jest CZYMS INNYM (klamaloby, ze klient wybral
  // nasze DPD, i wypisywalo zamowienie z siatek ochronnych kluczowanych metoda).
  // ⚠️ `pobranieNaTejPaczce`: jawna decyzja operatora, ze pobranie ma pojechac
  // na TEJ paczce, nawet gdy jej numer jest wiekszy od 1. Domyslne `kolejnosc === 1` to
  // DOKLADNIE dawne zachowanie — wolajacy spoza formularza (nadanie zbiorcze, testy) niczego
  // nie zauwaza. Uzasadnienie i granice: komentarz przy warunku <cod> w kurierzy/dpd.js.
  /**
   * @param {number} zamowienieId
   * @param {import('../../../core/kontrakty.ts').PaczkaKuriera} [paczka]
   * @param {import('../nadanie-typy.ts').OpcjePaczkiNadania} [opcje]
   */
  async function nadaj(
    zamowienieId,
    paczka = paczkaDomyslna,
    {
      kolejnosc = 1,
      komentarz = null,
      adres,
      punktOdbioru,
      kwotaPobrania,
      kurierWybrany,
      pobranieNaTejPaczce = kolejnosc === 1,
      drukowac = false,
      potwierdzonaNiedoplata,
      kurieryBezPlatnosci = new Set(),
    } = {},
  ) {
    /** @type {import('../nadanie-typy.ts').ZamowienieNadania | null} */
    const z = pobierzZamowienie(db, zamowienieId);
    if (!z) throw bladOperatora('Nie ma takiego zamówienia.');

    // ⚠️ Adres odbiorcy: TA linia jest cała ochrona przed edycją pozorną (patrz
    // kurierzy/dpd.js i domena/adres-formularza.js). `adres` normalnie przychodzi z
    // formularza ekranu nadania (POST /zamowienia/:id/nadaj — operator mógł go poprawić
    // przed zatwierdzeniem) i idzie do klienta kuriera WPROST, bez ponownego czytania
    // z zamówienia. Fallback na adresOdbiorcy(z) zostaje WYŁĄCZNIE dla wywołań spoza HTTP
    // (testy, przyszłe zadania wsadowe) — trasa POST zawsze przekazuje adres jawnie.
    // ⚠️ PRZY PACZKOMACIE DOCELEM JEST KOD PUNKTU, NIE ULICA ODBIORCY. Kolumna
    // `przesylki.adres_uzyty` istnieje po to, zeby panel umial odpowiedziec „dokad ta paczka
    // NAPRAWDE pojechala" — a przy paczkomacie odpowiedzia jest kod automatu. Operator moze
    // go poprawic na ekranie nadania (`punktOdbioru`), wiec bez dopisania go tutaj paczka
    // jechalaby do automatu X, a panel do konca zycia twierdzilby, ze do Y: adres odbiorcy
    // przy paczkomacie to jego adres DOMOWY, ktory z miejscem odbioru nie ma nic wspolnego.
    const punktUzyty = punktOdbioru ?? z.punkt_odbioru ?? null;
    const adresUzyty = {
      ...(adres ?? adresOdbiorcy(z)),
      ...(punktUzyty ? { punkt_odbioru: punktUzyty } : {}),
    };

    // TWARDA odmowa, nie samo ukrycie przycisku w widoku: karta w przegladarce pokazuje
    // stan sprzed sekund, a klient moze anulowac dokladnie wtedy, gdy operator ma ja otwarta.
    // Bez tej odmowy paczka do anulowanego zamowienia fizycznie by wyjechala, a nikt by sie
    // nie zorientowal: nadanie NIE zmienia statusu zamówienia w sklepie (patrz
    // dokonczNadanie), więc karta zamówienia w Woo nie dostałaby ŻADNEGO sygnału, że coś
    // poszło nie tak.
    //
    // CELOWO blokujemy WYŁĄCZNIE anulowanie. Brak opłaty NIE blokuje nadania: w sprzedaży
    // B2B wysyłka na fakturę z terminem płatności jest normalna, a blokada zmuszałaby
    // operatora do fałszywego oznaczania wpłat. Nieoplacone zamowienie dostaje OSTRZEZENIE w widoku.
    if (z.anulowane) throw bladOperatora('Zamówienie jest anulowane — nie wolno go nadać.');

    // Czego zamowieniu BRAKUJE, zeby dalo sie je nadac (dzis: kod paczkomatu). Odmowa stoi
    // PRZED `rozpocznijPrzesylke`, wiec nieudana proba nie zostawia nawet wiersza w bazie —
    // nie ma czego odblokowywac, a operator dostaje zdanie mowiace, co uzupelnic.
    // TA SAMA funkcja rzadzi przyciskiem na karcie i ekranem nadania: panel ma nie
    // proponowac akcji, ktora sam odrzuci (domena/gotowosc-nadania.js).
    // ⚠️ METODA, KTORA NAPRAWDE OBSLUZY TO NADANIE — liczona PRZED wszystkim innym, bo od
    // niej zalezy i to, czego zamowieniu brakuje (kod paczkomatu), i do kogo zadzwonimy.
    // Dla zamowienia spoza Allegro oddaje po prostu `z.metoda_wysylki`, wiec dla sklepow
    // ta linia niczego nie zmienia. Dla zamowienia z Allegro BEZ wskazanego kuriera oddaje
    // ODMOWE — i to jest ta sama bariera, co dotad („metoda nie jest obslugiwana"), tylko
    // wreszcie mowiaca czlowiekowi, co ma zrobic, zamiast odsylac go z zapakowana paczka.
    const umowyPobrania = umowyPobraniaFirmy(db);
    const {
      metoda: metodaUzyta,
      blad: bladKuriera,
      wskazanyRecznie,
    } = metodaNadaniaErli(db, z, kurierWybrany, { kolejnosc, umowyPobrania }) ??
    metodaNadania(z, kurierWybrany, { kolejnosc, umowyPobrania });
    if (bladKuriera) throw bladOperatora(bladKuriera);

    const braki = powodBrakuGotowosciNadania(z, metodaUzyta);
    if (braki) throw bladOperatora(braki);

    // Odmowa PRZED dotknieciem kuriera: nieznana metoda nie ma prawa wygenerowac listu.
    const { nazwa, klient } = wybierzKuriera(metodaUzyta, kurierzy);
    // Nadanie zbiorcze: ten kurier odrzucił już w tej partii płatność, więc kolejne paczki
    // skończyłyby tak samo — każda jako nieopłacona przesyłka u kuriera. Bez wiersza, bez kuriera.
    if (kurieryBezPlatnosci.has(nazwa)) {
      throw bladOperatora('nie nadano — płatność u kuriera odrzucona wcześniej w tej partii', {
        pominietyPlatnosc: true,
      });
    }
    // ⚠️ ZAMIENNIK ZA POBRANIEM (paczka N > 1, zaznaczone pobranie na tej
    // paczce) — decyduje KURIER, nie formularz: wolno tylko kurierowi z `pobranieNaDosylce`
    // (DPD, InPost) i — przy 'adapter' — z wlaczona umowa firmy. Zamiennik to zawsze pobranie
    // OMS-owe, wiec „pobranie ze sklepu" go nie zwalnia. Odmowa neutralna (bez „nadaj DPD"),
    // PRZED wierszem przesylki i przed kurierem.
    // Paczka nr 1 zamówienia za pobraniem wiezie pobranie ZAWSZE: jawne `false` z wywołania
    // spoza trasy nie robi z niej cichej przedpłaty.
    if (kolejnosc === 1 && czyPobranie(z)) pobranieNaTejPaczce = true;
    if (kolejnosc > 1 && pobranieNaTejPaczce) {
      const odmowa = powodOdmowyZamiennika(z, metodaUzyta, { umowyPobrania });
      if (odmowa) throw bladOperatora(`${odmowa.charAt(0).toUpperCase()}${odmowa.slice(1)}. Panel niczego nie nadał.`);
    }
    // ⚠️ BARIERA UMOWY NA POBRANIE — PRZED `rozpocznijPrzesylke` i przed
    // kurierem, wiec odmowa nie zostawia wiersza i nie wysyla ani jednego zadania. Dotyczy
    // WYLACZNIE pobrania OMS-owego (reczne zamowienie, metoda albo pobranie zmienione na
    // karcie) u kuriera 'adapter' bez wlaczonej umowy firmy. Pobranie sprzedane przez sklep
    // jedzie z kwota jak dotad; DPD ('umowa') — nigdy tu nie staje. Ta sama regula i ten sam
    // tekst co w hurcie (domena/masowe.js), wiec karta i hurt juz sie nie rozjezdzaja.
    // Paczka nr 1 ZAWSZE (surowiej): bariera nie pyta o `pobranieNaTejPaczce`, bo wywolania
    // spoza trasy HTTP potrafia podac `false` przy zamowieniu za pobraniem. Paczka N > 1 —
    // warunek zamiennika wyzej; bez zaznaczenia pobrania nie niesie `cod`, umowa niepotrzebna.
    if (kolejnosc === 1 && wymagaUmowyPobrania(z, metodaUzyta, MODULY_KURIEROW, umowyPobrania)) {
      const powod = powodUmowyPobrania(metodaUzyta);
      throw bladOperatora(`${powod.charAt(0).toUpperCase()}${powod.slice(1)}. Panel niczego nie nadał.`);
    }
    // Przed utworzeniem przesyłki i kurierem; POST ani wywołanie spoza HTTP
    // nie mogą wysłać pełnego pobrania po przedpłacie. Nie zmniejszamy go po cichu.
    // Jedna bariera dla ekranu i wywołań spoza HTTP:
    //  • kwotę pobrania (jawną albo z zamówienia) czyta `odczytajKwotePobrania` — ta sama
    //    funkcja co pole ekranu i hurt; żadna ścieżka nie woła `grosze()` na surowym napisie;
    //  • niedopłata = KWOTA ZAMÓWIENIA minus wpłaty (`niedoplataPobrania`), nie wpisana kwota pobrania;
    //  • kwota poniżej niedopłaty jedzie tylko z potwierdzeniem BIEŻĄCEJ niedopłaty z ekranu.
    // Do kuriera idzie kwota znormalizowana (kropka), nie surowy napis z bazy.
    let kwotaDoKuriera = kwotaPobrania;
    let potwierdzonaNd = null;
    if (czyPobranie(z) && pobranieNaTejPaczce) {
      const jawna = kwotaPobrania != null;
      const surowaK = jawna ? kwotaPobrania : kwotaPobraniaZamowienia(z);
      const odczyt = odczytajKwotePobrania(surowaK);
      const nieczytelna = jawna
        ? `${odczyt.blad} Panel niczego nie nadał.`
        : `${bladKwotyPobraniaZamowienia(surowaK)} Panel niczego nie nadał.`;
      const przedplaty = przedplatyPrzedPobraniem(z);
      if (przedplaty === 0) {
        // WzA bez kwoty z ekranu: kwotę bierze adapter z podpowiedzi Allegro (jak dotąd).
        const wza = metodaKuriera(metodaUzyta)?.formularz === 'wza';
        if (!wza || jawna) {
          if (odczyt.rodzaj === 'pusta' || odczyt.rodzaj === 'zero') {
            throw bladOperatora(
              'Brak kwoty pobrania (0.00 zł) — zamówienie jest za pobraniem, a kurier niczego by nie zainkasował. Uzupełnij kwotę pobrania na karcie zamówienia albo wyłącz pobranie. Panel niczego nie nadał.',
            );
          }
          if (odczyt.blad) throw bladOperatora(nieczytelna);
          kwotaDoKuriera = odczyt.kwota;
        }
      } else {
        const nd = niedoplataPobrania(z);
        if (!nd) {
          throw bladOperatora(
            'Brak kwoty pobrania i kwoty zamówienia — uzupełnij kwotę pobrania na karcie zamówienia. Panel niczego nie nadał.',
          );
        }
        if (nd.blad !== undefined) throw bladOperatora(`${nd.blad} Panel niczego nie nadał.`);
        const N = nd.niedoplataGr;
        const odmowa = `Zamówienie ma wpłaty ${zl(przedplaty)} zł — pobierz najwyżej ${zl(N)} zł albo wyłącz pobranie. Panel niczego nie nadał.`;
        if (N === 0) {
          // Opłacone w całości: paczka jedzie bez pobrania (kwota ≤ 0 albo pusta), jak dotąd.
          if (!odczyt.blad) throw bladOperatora(odmowa);
          if (odczyt.rodzaj === 'ksztalt' && !(Number(String(surowaK).trim().replace(',', '.')) <= 0)) {
            throw bladOperatora(nieczytelna);
          }
        } else {
          if (odczyt.blad !== undefined || odczyt.groszeKwoty > N) throw bladOperatora(odmowa);
          if (odczyt.groszeKwoty < N) {
            // Potwierdzenie ważne tylko dla BIEŻĄCEJ niedopłaty — stara liczba z ekranu
            // (wpłata dopisana w międzyczasie) albo „tak” nie wystarcza.
            if (odczytajKwotePobrania(potwierdzonaNiedoplata).groszeKwoty !== N) {
              throw bladOperatora(
                `Kwota pobrania ${zl(odczyt.groszeKwoty)} zł różni się od niedopłaty ${zl(N)} zł (kwota zamówienia ${zl(nd.podstawaGr)} zł minus wpłaty ${zl(przedplaty)} zł) — pobierz ${zl(N)} zł albo potwierdź inną kwotę na ekranie nadania. Panel niczego nie nadał.`,
              );
            }
            potwierdzonaNd = N;
          }
          kwotaDoKuriera = odczyt.kwota;
        }
      }
    }
    const przesylka = rozpocznijPrzesylke(db, zamowienieId, nazwa, kolejnosc);

    // ⚠️ WSKAZANIE KURIERA DO LOGU — PRZED wywolaniem kuriera, tak jak kwota pobrania nizej
    // i z tego samego powodu: to jest odstepstwo od metody zapisanej na zamowieniu, wiec za
    // miesiac „dlaczego ta allegrowa paczka pojechala naszym DPD" musi dac sie odpowiedziec
    // bez zgadywania. Wiersz przesylki niesie samego kuriera (`kurier`), ale nie niesie
    // DECYZJI — a to ona jest tu nieoczywista. Wpis pada takze wtedy, gdy nadanie zaraz
    // padnie, i takze wtedy, gdy skonczy sie stanem `do_wyjasnienia` (paczka u kuriera JEST).
    if (wskazanyRecznie) {
      dopiszLog(db, zamowienieId, {
        akcja: 'nadanie.kurier',
        wynik: `Ręcznie: zamówienie z kanału sprzedaży (${z.metoda_wysylki}) nadane NASZĄ umową — ${metodaUzyta}.`,
      });
    }

    // Komentarz (dawny „powod dosylki") zapisujemy PO zajeciu miejsca w indeksie, a PRZED
    // wywolaniem kuriera: po pierwsze nie zasmieca logu przy odbitym dwukliku, po drugie
    // zostaje w historii takze wtedy, gdy nadanie zaraz padnie. Wpis w logu wymuszamy
    // TYLKO gdy paczka N > 1 (tam nadal ZAWSZE zostawiamy slad,
    // takze pusty, bo pytanie „po co byla druga paczka" pada najczesciej) albo gdy operator
    // faktycznie cos napisal. Pusty komentarz przy zwyklej pierwszej paczce nie ma czego
    // uzasadniac i NIE MA prawa zasmiecac logu wpisem „nie podano powodu" przy kazdym
    // zwyklym nadaniu.
    //
    // ⚠️ POLA „KOMENTARZ" NIE MA NA EKRANIE NADANIA i to jest ŚWIADOME — nigdy nie jechało
    // do kuriera, trafiało wyłącznie do logu. Parametr zostaje, bo wołają stąd także
    // wywołania spoza formularza; z ekranu przychodzi ZAWSZE `null`, wiec galaz `kolejnosc > 1` wpisuje do logu stale „nie podano powodu".
    // I tak ma byc: slad „byla druga paczka" jest cenniejszy niz jego uzasadnienie, ktorego
    // nikt juz nie ma gdzie wpisac. Kto bedzie tedy szedl szukac pola w `nadaj.ejs` — nie
    // znajdzie go i to nie jest usterka.
    const tresc = String(komentarz ?? '').trim();
    if (kolejnosc > 1) {
      dopiszLog(db, zamowienieId, {
        akcja: 'nadanie.kolejna',
        wynik: `paczka nr ${kolejnosc}: ${tresc || 'nie podano powodu'}`,
      });
    } else if (tresc) {
      // Komentarz idzie WYLACZNIE do logu — to notatka dla ludzi w panelu, NIGDY do DPD
      // (patrz wywolanie klient.nadaj() nizej: nie jest czescia przekazywanego obiektu).
      dopiszLog(db, zamowienieId, { akcja: 'nadanie.komentarz', wynik: tresc });
    }

    // ⚠️ KWOTA POBRANIA DO LOGU — PRZED wywolaniem kuriera, tak jak komentarz wyzej i
    // z tego samego powodu, tylko o większą stawkę. Nadpisanie kwoty NIE MA GÓRNEGO PROGU
    // (świadomie), więc literówka „31033" zamiast „310,33" pojedzie do kuriera taka, jaka
    // jest — a wtedy TEN WPIS jest jedynym miejscem, w którym po miesiącu widać, ile kurier
    // miał zainkasować. Kolumna `kwota_pobrania` odpowiedzi nie da: poller nadpisuje ją
    // danymi ze sklepu przy każdej synchronizacji (reguła: dane ręczne obok danych sklepu),
    // a nadpisanie z tego ekranu i tak się do niej nie zapisuje.
    // Wpis pada PRZED nadaniem, żeby został także wtedy, gdy nadanie padnie z paczką JUŻ
    // UTWORZONĄ u kuriera (stan `do_wyjasnienia` — wtedy pobranie fizycznie istnieje).
    // Kwota poniżej niedopłaty jedzie tylko z potwierdzeniem — wtedy potwierdzona
    // niedopłata stoi w tym samym wpisie.
    if (kwotaPobrania != null || potwierdzonaNd != null) {
      dopiszLog(db, zamowienieId, {
        akcja: 'nadanie.pobranie',
        wynik:
          `kwota do zainkasowania przez kuriera: ${kwotaDoKuriera} zł` +
          (potwierdzonaNd != null ? `; potwierdzona niedopłata: ${zl(potwierdzonaNd)} zł` : ''),
      });
    }

    // ⚠️⚠️ POBRANIE NA PACZCE N > 1 — OSOBNY WPIS, NIE DOPISEK DO POWYZSZEGO.
    // To jest odstepstwo od reguly „pobranie jedzie na paczce nr 1", ktore panel wykonuje
    // WYLACZNIE na wyrazna decyzje czlowieka, i za miesiac pytanie „dlaczego kurier
    // zainkasowal przy drugiej paczce" musi dac sie rozstrzygnac bez zgadywania. Wpis pada
    // PRZED wywolaniem kuriera, wiec zostaje takze wtedy, gdy nadanie padnie z paczka JUZ
    // utworzona u kuriera (stan 'do_wyjasnienia' — wtedy pobranie fizycznie istnieje).
    // Kwota jest w tresci, bo `kwota_pobrania` na zamowieniu odpowiedzi nie da: poller
    // nadpisuje ja ze sklepu przy kazdej synchronizacji, a nadpisanie z ekranu sie do niej nie zapisuje.
    if (pobranieNaTejPaczce && kolejnosc > 1) {
      dopiszLog(db, zamowienieId, {
        akcja: 'nadanie.pobranie',
        wynik:
          `Ręcznie: pobranie jedzie na paczce nr ${kolejnosc}, a nie na pierwszej ` +
          '(paczka nr 1 jest zamiennikiem wyrzuconej etykiety, nie dosyłką obok niej). ' +
          `Kurier zainkasuje ${kwotaDoKuriera ?? z.kwota_pobrania} zł.`,
      });
    }

    let wynik;
    try {
      wynik = await klient.nadaj({
        zamowienie: z,
        paczka,
        kolejnosc,
        adres: adresUzyty,
        punktOdbioru,
        kwotaPobrania: kwotaDoKuriera,
        pobranieNaTejPaczce,
        drukowac,
      });
    } catch (przyczyna) {
      const e = /** @type {import('../nadanie-typy.ts').BladNadania} */ (przyczyna);
      // RÓŻNE AWARIE, każda z własnym wyjściem.
      //
      // ⚠️ PRZYPADEK InPostu: wyjatek niesie `shipmentId`, ale nie niesie
      // numeru listu. Znaczy to, ze `POST /shipments` SIE UDAL — przesylka u kuriera
      // ISTNIEJE — a padlo dopiero odpytywanie o numer. Oznaczenie takiego wiersza jako
      // 'blad' (droga DPD, bo numeru nie ma) zwolniloby indeks czesciowy i pozwolilo nadac
      // DRUGA paczke, ktorej InPost nie odsieje po referencji. Patrz nizej.
      // ⚠️⚠️ POBRANIE NIEPOTWIERDZONE PRZEZ KURIERA — WLASNE WYJSCIE, PRZED POZOSTALYMI.
      // Przesylka u kuriera ISTNIEJE, ale kurier NIE potwierdzil, ze zainkasuje
      // pieniadze (kurierzy/inpost.js). Bez tej galezi sprawa trafialaby — po samym
      // `shipmentId` — na 'w_trakcie' z przyciskiem „Sprawdz ponownie", a to klikniecie
      // dobiera numer i etykiety i KONCZY nadanie z pominieciem straznika. Panel zamknalby
      // wiec jako nadana paczke, za ktora nikt nie zaplaci.
      //
      // 'do_wyjasnienia' jest jedynym stanem bez drogi „dokoncz": wychodzi sie z niego
      // WYLACZNIE decyzja czlowieka. Numer listu bywa juz przyznany, bywa `null` — jedno
      // i drugie jest tu poprawne, bo o stanie rozstrzyga POBRANIE, nie numer.
      if (e.pobranieNiepotwierdzone) {
        oznaczDoWyjasnienia(db, przesylka.id, {
          numerListu: e.numerListu ?? null,
          opis: e.message,
          surowa: e.surowa ?? null,
          adresUzyty: JSON.stringify(adresUzyty),
          idPrzesylkiKuriera: e.shipmentId ?? null,
        });
        dopiszLog(db, zamowienieId, {
          akcja: 'nadanie',
          wynik: `DO WYJAŚNIENIA — POBRANIE NIEPOTWIERDZONE (przesyłka ${e.shipmentId}): ${e.message}`,
        });
      } else if (e.numerListu) {
        // DPD juz przydzielilo numer. Ponowienia byc NIE MOZE: ta sama referencja wroci
        // z DUPLICATED_PARCEL_SEARCH_KEY, a paczka u kuriera fizycznie istnieje — i pojechala
        // pod adres UZYTY W TYM WYWOLANIU. Bez zapisu adresu tutaj panel nigdy by sie juz nie
        // dowiedzial, dokad, bo operator mogl go poprawic na ekranie nadania tuz przed tym
        // klikniciem, a adres w zamowieniu ze sklepu od tej chwili moze byc juz inny.
        oznaczDoWyjasnienia(db, przesylka.id, {
          numerListu: e.numerListu,
          opis: e.message,
          surowa: e.surowa ?? null,
          adresUzyty: JSON.stringify(adresUzyty),
          // Identyfikator przesylki u kuriera jest tu DRUGIM sladem obok numeru listu —
          // po nim czlowiek odnajdzie ta przesylke w Managerze Paczek. Przy DPD go nie ma
          // i kolumna zostaje pusta (COALESCE nie nadpisuje NULL-em).
          idPrzesylkiKuriera: e.shipmentId ?? null,
        });
        dopiszLog(db, zamowienieId, { akcja: 'nadanie', wynik: `DO WYJAŚNIENIA (list ${e.numerListu}): ${e.message}` });
      } else if (e.shipmentId) {
        // ⚠️ PRZESYLKA U KURIERA ISTNIEJE, MIMO ZE NADANIE PADLO. Zapisujemy identyfikator
        // i ZOSTAWIAMY wiersz zywy ('w_trakcie'), bo to jedyny stan, ktory jednoczesnie
        // trzyma indeks (zadnej drugiej paczki) i pozwala sprawe dokonczyc bez tworzenia
        // czegokolwiek nowego — przyciskiem „Sprawdz ponownie" na karcie.
        oznaczTworzonaUKuriera(db, przesylka.id, {
          idPrzesylkiKuriera: e.shipmentId,
          opis: e.message,
          surowa: e.surowa ?? null,
          adresUzyty: JSON.stringify(adresUzyty),
        });
        dopiszLog(db, zamowienieId, {
          akcja: 'nadanie',
          wynik: `PRZESYŁKA UTWORZONA U KURIERA (${e.shipmentId}), ale bez numeru listu: ${e.message}`,
        });
      } else {
        // Numeru nie ma — nic sie u kuriera nie wydarzylo, wiec zwalniamy miejsce w indeksie
        // i pozwalamy ponowic.
        oznaczBlad(db, przesylka.id, e.message);
        dopiszLog(db, zamowienieId, { akcja: 'nadanie', wynik: `BŁĄD: ${e.message}` });
      }
      throw e;
    }

    // ⚠️ IDENTYFIKATOR PRZESYLKI U KURIERA — ZAPIS PRZED CZYMKOLWIEK INNYM.
    // Od udanego `POST` przesylka w ShipX ISTNIEJE. Wszystko, co dzieje sie dalej (pliki
    // etykiet, wpis do bazy, notatka w sklepie), może paść — a wtedy jedyna droga do tej
    // paczki wiedzie przez zapisany identyfikator. Dlatego leci do bazy PIERWSZY, zanim
    // panel dotknie dysku. Klient DPD identyfikatora nie ma i ta linia go nie dotyczy.
    if (wynik.shipmentId) zapiszIdPrzesylkiKuriera(db, przesylka.id, wynik.shipmentId);

    // Przesyłka istnieje u kuriera, ale nieopłacona — wiersz trzyma miejsce (drugiej nie wolno
    // nadać), a wyjściem są „Opłać ponownie” i „Anuluj u kuriera” na karcie.
    if (wynik.platnoscOdrzucona) {
      const { kod, at } = wynik.platnoscOdrzucona;
      oznaczPlatnoscOdrzucona(db, przesylka.id, {
        idPrzesylkiKuriera: wynik.shipmentId,
        kod,
        at,
        surowa: wynik.surowa ?? null,
        adresUzyty: JSON.stringify(adresUzyty),
      });
      dopiszLog(db, zamowienieId, {
        akcja: 'nadanie',
        wynik: `PŁATNOŚĆ ODRZUCONA (przesyłka ${wynik.shipmentId}): ${kod}`,
      });
      return { numerListu: null, kodOdrzuconejPlatnosci: kod, idPrzesylkiKuriera: wynik.shipmentId, kurier: nazwa };
    }

    // ⚠️ PRZESYLKA JEST, NUMERU JESZCZE NIE MA (InPost — tworzenie bywa asynchroniczne).
    // To NIE jest awaria i nie wolno jej tak zglaszac: nadanie sie UDALO, brakuje wylacznie
    // numeru, ktory kurier przyzna sam za chwile. Wiersz zostaje 'w_trakcie' z zapisanym
    // identyfikatorem — karta pokazuje wtedy „przesylka tworzona u kuriera" i przycisk
    // „Sprawdz ponownie", ktory te sama przesylke DOKONCZY (sprawdzPonownie nizej).
    // Ta sama droga, gdy kurier oddał identyfikator bez numeru i bez żadnego znacznika:
    // `dokonczNadanie` zapisałoby wtedy wiersz „nadana” z pustym numerem listu.
    if (wynik.wTrakcieTworzenia || (wynik.shipmentId && !wynik.numerListu)) {
      oznaczTworzonaUKuriera(db, przesylka.id, {
        idPrzesylkiKuriera: wynik.shipmentId,
        surowa: wynik.surowa ?? null,
        adresUzyty: JSON.stringify(adresUzyty),
      });
      dopiszLog(db, zamowienieId, {
        akcja: 'nadanie',
        wynik:
          `TWORZONA U KURIERA (${wynik.shipmentId}) — numeru listu jeszcze nie ma, ` +
          'dokończ przyciskiem „Sprawdź ponownie" na karcie.',
      });
      return { numerListu: null, wTrakcieTworzenia: true, idPrzesylkiKuriera: wynik.shipmentId };
    }

    await dokonczNadanie({
      z,
      przesylkaId: przesylka.id,
      kurier: nazwa,
      wynik,
      adresUzytyJson: JSON.stringify(adresUzyty),
    });
    return { numerListu: wynik.numerListu };
  }

  /**
   * „SPRAWDŹ PONOWNIE" — dokończenie przesyłki, która u kuriera JUŻ ISTNIEJE.
   *
   * ⚠️ TA FUNKCJA NIE MA PRAWA UTWORZYĆ ŻADNEJ PRZESYŁKI. Woła WYŁĄCZNIE
   * `klient.sprawdzPrzesylke(id)`, czyli `GET` po zapisanym identyfikatorze — nigdy
   * `klient.nadaj()`. Dziesięć kliknięć pod rząd ma dać zero nowych paczek, bo InPost nie
   * odsiewa duplikatów po referencji i nikt by tego za nas nie złapał.
   *
   * Argumentem jest ID PRZESYŁKI, nie zamówienia — dokładnie jak przy odblokujPrzesylke
   * i domknijPrzesylke: zamówienie może mieć kilka paczek, a „pierwsza z brzegu"
   * rozstrzygałaby los innej niż ta, przy której operator kliknął.
   */
  /** @param {number} przesylkaId */
  async function sprawdzPonownie(przesylkaId) {
    const p = pobierzPrzesylke(db, przesylkaId);
    if (!p) throw bladOperatora('Nie ma takiej przesyłki.');
    // Stan liczony domeną, nie warunkiem wpisanym tutaj — ten sam, który maluje kartę.
    // Sprawdzenie przesyłki NADANEJ nie miałoby czego dokończyć, a przy 'blad' i przy
    // paczce bez identyfikatora nie ma nawet o co zapytać kuriera.
    if (stanPrzesylki(p) !== 'tworzona_u_kuriera') {
      throw bladOperatora(
        'Ta przesyłka nie czeka na numer u kuriera — nie ma czego sprawdzać. ' +
          'Przycisk „Sprawdź ponownie" dotyczy wyłącznie przesyłki, która u kuriera już powstała, ' +
          'ale nie dostała jeszcze numeru listu.',
      );
    }

    const klient = kurierzy?.[p.kurier];
    // Kurier wyłączony w konfiguracji (albo przesyłka sprzed jego podpięcia) — mówimy to
    // wprost, zamiast wywalić się na `undefined.sprawdzPrzesylke`.
    if (!klient?.sprawdzPrzesylke) {
      throw bladOperatora(`Kurier ${p.kurier} nie jest skonfigurowany — nie ma kogo zapytać o tę przesyłkę.`);
    }

    const z = pobierzZamowienie(db, p.zamowienie_id);
    let wynik;
    try {
      // ⚠️ ZAMOWIENIE IDZIE DRUGIM ARGUMENTEM — DPD i InPost je ignoruja, ale `allegro_wza`
      // bez niego nie wie, KTOREGO KONTA pytac: kanaly Allegro to osobne konta, a przesylka
      // kupiona na jednym nie istnieje dla drugiego.
      wynik = await klient.sprawdzPrzesylke(p.id_przesylki_kuriera, z);
    } catch (przyczyna) {
      const e = /** @type {import('../nadanie-typy.ts').BladNadania} */ (przyczyna);
      if (e.numerListu) {
        // ⚠️ NUMER LISTU JEST CENNIEJSZY NIŻ PDF — także tutaj. Klient rzuca z numerem
        // wtedy, gdy przesyłka numer JUŻ DOSTAŁA, a padło dopiero pobranie etykiety.
        // Zapisanie tego wyjątku jako zwykłej awarii sprawdzenia zgubiłoby numer, który
        // kurier przyznał tylko raz — i zostawiło paczkę bez żadnego identyfikatora
        // przewozowego w panelu.
        oznaczDoWyjasnienia(db, p.id, {
          numerListu: e.numerListu,
          opis: e.message,
          surowa: e.surowa ?? null,
          adresUzyty: p.adres_uzyty ?? null,
          idPrzesylkiKuriera: p.id_przesylki_kuriera,
        });
        dopiszLog(db, p.zamowienie_id, {
          akcja: 'nadanie.sprawdzenie',
          wynik: `DO WYJAŚNIENIA (list ${e.numerListu}): ${e.message}`,
        });
        throw e;
      }
      // Nieudane sprawdzenie NICZEGO nie zmienia w bazie poza opisem: przesyłka nadal
      // istnieje u kuriera, wiersz nadal trzyma indeks, a przycisk zostaje na karcie.
      // ⚠️ Zwłaszcza NIE oznaczamy 'blad' — to zwolniłoby miejsce pod drugą paczkę.
      oznaczTworzonaUKuriera(db, p.id, {
        idPrzesylkiKuriera: p.id_przesylki_kuriera,
        opis: e.message,
        surowa: e.surowa ?? null,
      });
      dopiszLog(db, p.zamowienie_id, { akcja: 'nadanie.sprawdzenie', wynik: `BŁĄD: ${e.message}` });
      throw e;
    }

    // Kurier odrzucił płatność tej przesyłki — dalsze sprawdzanie nic nie da; wyjściem są
    // „Opłać ponownie” i „Anuluj u kuriera”. Adres zostaje ten z wiersza.
    if (wynik.platnoscOdrzucona) {
      const { kod, at } = wynik.platnoscOdrzucona;
      oznaczPlatnoscOdrzucona(db, p.id, {
        idPrzesylkiKuriera: p.id_przesylki_kuriera,
        kod,
        at,
        surowa: wynik.surowa ?? null,
      });
      dopiszLog(db, p.zamowienie_id, {
        akcja: 'nadanie.sprawdzenie',
        wynik: `PŁATNOŚĆ ODRZUCONA (przesyłka ${p.id_przesylki_kuriera}): ${kod}`,
      });
      return { numerListu: null, kodOdrzuconejPlatnosci: kod };
    }

    // Kurier wciąż nie przyznał numeru. Nic się nie stało — zapisujemy tylko świeżą
    // odpowiedź i kasujemy poprzedni opis błędu (jeśli był), żeby karta nie straszyła
    // awarią, której już nie ma. Ta sama droga dla wyniku bez numeru i bez znacznika — jak w `nadaj`:
    // `dokonczNadanie` zapisałoby wiersz „nadana” z pustym numerem listu.
    if (wynik.wTrakcieTworzenia || !wynik.numerListu) {
      oznaczTworzonaUKuriera(db, p.id, {
        idPrzesylkiKuriera: p.id_przesylki_kuriera,
        surowa: wynik.surowa ?? null,
      });
      dopiszLog(db, p.zamowienie_id, {
        akcja: 'nadanie.sprawdzenie',
        wynik: `przesyłka ${p.id_przesylki_kuriera} nadal bez numeru listu — spróbuj za chwilę.`,
      });
      return { numerListu: null, wTrakcieTworzenia: true };
    }

    // Adres bierzemy Z WIERSZA, a nie z zamówienia: paczka pojechała pod adres zapisany
    // w chwili nadania i żadna późniejsza poprawka w sklepie tego nie zmienia. Ponowne
    // liczenie go tutaj podmieniłoby historię paczki, która już istnieje.
    await dokonczNadanie({
      z,
      przesylkaId: p.id,
      kurier: p.kurier,
      wynik,
      adresUzytyJson: p.adres_uzyty ?? null,
    });
    return { numerListu: wynik.numerListu };
  }

  // Przesyłki, na których trwa właśnie opłata albo anulowanie u kuriera. Jeden zbiór dla obu
  // operacji: dwa kliknięcia naraz nie mogą ani zapłacić dwa razy, ani anulować w trakcie zakupu.
  /** @type {Set<number>} */
  const operacjeWToku = new Set();

  /**
   * Wspólny początek „Opłać ponownie” i „Anuluj u kuriera”: przesyłka z odrzuconą płatnością
   * (a przy opłacie — zamówienie nieanulowane).
   * @param {number} przesylkaId
   * @param {{ oplata: boolean }} rodzaj
   */
  function przesylkaZOdrzuconaPlatnoscia(przesylkaId, { oplata }) {
    const p = pobierzPrzesylke(db, przesylkaId);
    if (!p) throw bladOperatora('Nie ma takiej przesyłki.');
    const z = pobierzZamowienie(db, p.zamowienie_id);
    if (oplata && z?.anulowane) throw bladOperatora('Zamówienie jest anulowane — nie wolno go nadać.');
    if (stanPrzesylki(p) !== 'platnosc_odrzucona') throw bladOperatora('Ta przesyłka nie ma odrzuconej płatności.');
    return { p, z };
  }

  /**
   * @param {{ kurier: string }} p
   * @param {string} czynnosc
   */
  const kurierNieObsluguje = (p, czynnosc) =>
    bladOperatora(`Kurier ${modulKurieraLubNull(p.kurier)?.nazwa ?? 'kuriera'} nie obsługuje ${czynnosc}.`);

  /** @param {number} id */
  function zajmijPrzesylke(id) {
    if (operacjeWToku.has(id)) throw bladOperatora('Operacja na tej przesyłce już trwa.');
    operacjeWToku.add(id);
  }

  /**
   * „OPŁAĆ PONOWNIE” — ponowny zakup przesyłki, która u kuriera istnieje z odrzuconą płatnością.
   * Nie tworzy nowej przesyłki: klient działa wyłącznie na zapisanym identyfikatorze.
   */
  /** @param {number} przesylkaId */
  async function oplacPonownie(przesylkaId) {
    const { p, z } = przesylkaZOdrzuconaPlatnoscia(przesylkaId, { oplata: true });
    const klient = kurierzy?.[p.kurier];
    if (!klient || !('oplacPonownie' in klient) || typeof klient.oplacPonownie !== 'function') {
      throw kurierNieObsluguje(p, 'ponownej opłaty');
    }
    zajmijPrzesylke(p.id);
    try {
      dopiszLog(db, p.zamowienie_id, {
        akcja: 'nadanie.oplata',
        wynik: `ponowna opłata przesyłki ${p.id_przesylki_kuriera}`,
      });
      let wynik;
      try {
        wynik = await klient.oplacPonownie(p.id_przesylki_kuriera, z);
      } catch (przyczyna) {
        const e = /** @type {import('../nadanie-typy.ts').BladNadania} */ (przyczyna);
        if (e.numerListu) {
          // Numer listu przyznany, padło coś dalej — jak w sprawdzPonownie: numer jest cenniejszy niż PDF.
          oznaczDoWyjasnienia(db, p.id, {
            numerListu: e.numerListu,
            opis: e.message,
            surowa: e.surowa ?? null,
            adresUzyty: p.adres_uzyty ?? null,
            idPrzesylkiKuriera: p.id_przesylki_kuriera,
          });
        } else if (e.poZakupie) {
          // Zakup mógł przejść — wiersz wraca na „Sprawdź ponownie” zamiast proponować drugą opłatę.
          oznaczTworzonaUKuriera(db, p.id, {
            idPrzesylkiKuriera: p.id_przesylki_kuriera,
            opis: e.message,
            surowa: e.surowa ?? null,
          });
        } else {
          zapiszProbeOplaty(db, p.id, e.message);
        }
        dopiszLog(db, p.zamowienie_id, { akcja: 'nadanie.oplata', wynik: `BŁĄD: ${e.message}` });
        throw e;
      }

      if (wynik.platnoscOdrzucona) {
        const { kod, at } = wynik.platnoscOdrzucona;
        oznaczPlatnoscOdrzucona(db, p.id, {
          idPrzesylkiKuriera: p.id_przesylki_kuriera,
          kod,
          at,
          surowa: wynik.surowa ?? null,
        });
        dopiszLog(db, p.zamowienie_id, { akcja: 'nadanie.oplata', wynik: `PŁATNOŚĆ ODRZUCONA: ${kod}` });
        return { numerListu: null, kodOdrzuconejPlatnosci: kod };
      }
      if (wynik.wTrakcieTworzenia || !wynik.numerListu) {
        oznaczTworzonaUKuriera(db, p.id, {
          idPrzesylkiKuriera: p.id_przesylki_kuriera,
          surowa: wynik.surowa ?? null,
        });
        dopiszLog(db, p.zamowienie_id, { akcja: 'nadanie.oplata', wynik: 'OPŁACONA, czeka na numer' });
        return { numerListu: null, wTrakcieTworzenia: true };
      }
      dopiszLog(db, p.zamowienie_id, { akcja: 'nadanie.oplata', wynik: `OK (list ${wynik.numerListu})` });
      // Adres z wiersza — paczka jedzie tam, dokąd ją nadano, jak w sprawdzPonownie.
      await dokonczNadanie({
        z: /** @type {import('../nadanie-typy.ts').ZamowienieNadania} */ (z),
        przesylkaId: p.id,
        kurier: p.kurier,
        wynik,
        adresUzytyJson: p.adres_uzyty ?? null,
      });
      return { numerListu: wynik.numerListu };
    } finally {
      operacjeWToku.delete(p.id);
    }
  }

  /**
   * „ANULUJ U KURIERA” — usunięcie nieopłaconej przesyłki u kuriera. Po sukcesie wiersz
   * przechodzi w 'blad', co zwalnia miejsce pod nowe nadanie. Anulowane zamówienie wolno anulować.
   */
  /** @param {number} przesylkaId */
  async function anulujUKuriera(przesylkaId) {
    const { p } = przesylkaZOdrzuconaPlatnoscia(przesylkaId, { oplata: false });
    const klient = kurierzy?.[p.kurier];
    if (!klient || !('anulujNieoplacona' in klient) || typeof klient.anulujNieoplacona !== 'function') {
      throw kurierNieObsluguje(p, 'anulowania nieopłaconej przesyłki');
    }
    zajmijPrzesylke(p.id);
    try {
      let wynik;
      try {
        wynik = await klient.anulujNieoplacona(p.id_przesylki_kuriera);
      } catch (przyczyna) {
        const e = /** @type {import('../nadanie-typy.ts').BladNadania} */ (przyczyna);
        zapiszProbeOplaty(db, p.id, e.message);
        dopiszLog(db, p.zamowienie_id, { akcja: 'nadanie.anulowanie', wynik: `BŁĄD: ${e.message}` });
        throw e;
      }
      const opis = `anulowana u kuriera (przesyłka ${p.id_przesylki_kuriera}, status ${wynik.status})`;
      oznaczBlad(db, p.id, opis);
      dopiszLog(db, p.zamowienie_id, { akcja: 'nadanie.anulowanie', wynik: opis });
      return wynik;
    } finally {
      operacjeWToku.delete(p.id);
    }
  }

  // paczkaDomyslna wystawiona na zewnatrz, zeby ekran nadania (GET /zamowienia/:id/nadaj)
  // mogl nia wypelnic formularz — TA SAMA stala, nie druga kopia w widoku.
  // Przycisk „Spróbuj ponownie” przy nieudanej notatce — tu, bo tylko nadanie ma klientów sklepów.
  const ponowNotatke = (/** @type {number} */ przesylkaId) =>
    ponowNotatkeNadania({ db, klienci, klienciKanalow }, przesylkaId);

  const anulujNumerKanalu = (/** @type {number} */ id) => przekazNumerKanalu({ db, klienci, klienciKanalow }, id, true);
  return {
    nadaj,
    sprawdzPonownie,
    oplacPonownie,
    anulujUKuriera,
    ponowNotatke,
    anulujNumerKanalu,
    paczkaDomyslna,
    gotowe: () => true,
  };
}
