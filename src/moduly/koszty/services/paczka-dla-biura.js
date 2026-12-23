import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from '@cantoo/pdf-lib';
import { zakresMiesiaca } from '../../../domena/lista-faktur.js';
import { bladOperatora } from '../../../domena/bledy.js';
import { odciskDokumentu } from '../../../domena/archiwum-sprzedazy.js';
import { zlozPaczke } from '../../../domena/paczka-dla-biura.js';
import { wierszArchiwum } from '../../faktury/db/archiwum-sprzedazy.js';
import { doNazwyPliku } from '../../../domena/nazwa-pliku-archiwum.js';
import { kosztyOtrzymaneWMiesiacu, odrzuconeWMiesiacu } from '../../../oms/db/koszty.js';
import { zbudujZestawieniePdf } from '../pdf/zestawienie-dla-biura-pdf.js';
import { zCzekaniemNa429 } from '../../../oms/ksef/limit.js';
import { uslugaKsefDostepna, powodNiedostepnosciKsef } from '../../../domena/konfiguracja-ksef-kosztow.js';
import { zProgramu } from '../../../integracje/program-fakturowy.ts';

// Paczka dla biura rachunkowego: scalony PDF miesiąca — zestawienie
// czesci i jej dokumenty. Ten modul jest wylacznie SPINACZEM: skad wziac bajty, w jakiej
// kolejnosci je poskladac i kiedy odmowic. Co ma stanac w zestawieniu, liczy domena
// (`zlozPaczke`), a jak to wyglada — `pdf/`.
//
// ⚠️⚠️ DWA PLIKI, NIE JEDEN — DECYZJA PRODUKTOWA: dwa pliki do pobrania, jeden kosztowy,
// drugi przychodowy. `zbuduj(miesiac, czesc)` sklada
// ZA KAZDYM RAZEM JEDEN plik: `sprzedaz` (zestawienie sprzedazy + faktury + korekty) albo
// `koszty` (zestawienie kosztow + faktury kosztowe). Powod jest po stronie biura: sprzedaz
// i koszty idą do dwóch różnych rejestrów VAT i wędrują w biurze osobno, więc jeden wspólny
// plik trzeba by najpierw rozciąć.
//
// ⚠️ KAŻDA CZĘŚĆ SIĘGA WYŁĄCZNIE PO SWOJE ŹRÓDŁO: plik sprzedażowy pyta program fakturowy i NIE
// dotyka KSeF, plik kosztowy czyta bazę i archiwum/KSeF, a programu fakturowego nie pyta o nic. Pobranie „na
// wszelki wypadek" kosztowaloby minute czekania czlowieka i sztucznie zblizalo do limitu
// KSeF (kilkanaście żądań na minutę) — za dane, które i tak nie weszłyby do składanego pliku.
//
// ⚠️⚠️ WSZYSTKO ALBO NIC — DECYZJA PRODUKTOWA, NIE OSTROŻNOŚĆ. Jedno niepowodzenie
// (nieodebrany PDF z programu fakturowego, koszt bez pliku i bez KSeF, plik, którego nie da się wczytać)
// przerywa CALOSC odmowa z NUMEREM dokumentu i nie zostawia zadnego pliku. Paczka „prawie
// kompletna" jest gorsza niz brak paczki: ksiegowa nie ma jak zauwazyc, ze brakuje w niej
// jednej faktury — zestawienie i tak ja wymienia, a strony sie zgadzaja z numeracja stopki.
// Numer dokumentu w komunikacie jest po to, zeby czlowiek wiedzial, CO poprawic, zanim
// nacisnie „Pobierz" drugi raz.

/**
 * Bajty z archiwum na dysku albo `null`, gdy katalogu/ścieżki nie ma lub plik zniknął.
 *
 * ⚠️ BRAK PLIKU NIE JEST TU BLEDEM — jest odpowiedzia „nie mam, wez z sieci". Archiwum jest
 * DODATKIEM (kopia na dysku), a źródłem prawdy zostaje program fakturowy/KSeF; odmowa w tym miejscu
 * kladlaby paczke za kazdym razem, gdy ktos przeniesie katalog albo gdy archiwum jest jeszcze
 * wylaczone.
 */
// ⚠️ BRAK PLIKU (`existsSync` = false) i BLAD ODCZYTU ISTNIEJACEGO PLIKU to DWA ROZNE
// zdarzenia, mimo ze oba moga wygladac na „nie da sie wziac z dysku". Brak pliku jest
// odpowiedzia „nie mam, wez z sieci" (patrz komentarz przy `bajtySprzedazy`). Blad odczytu
// (SMB odcieta w polowie, `EBUSY`, `EACCES`) NIE JEST tym samym: plik jest, wiec to NIE jest
// sygnał „weź z sieci" — to jest awaria wspólnego zasobu (dysku archiwum), o której operator MUSI
// wiedziec, bo inaczej dostanie pozornie dzialajaca paczke zbudowana z sieci akurat wtedy,
// gdy dysk archiwum jest w zlym stanie. Dlatego blad z `czytajPlik` NIE jest tu chwytany —
// leci dalej do wywolujacego, ktory zna numer dokumentu i zamienia go na `bladOperatora`.
const czytaj = (katalog, sciezka, czytajPlik) => {
  if (!katalog || !sciezka) return null;
  const pelna = join(katalog, sciezka);
  return existsSync(pelna) ? czytajPlik(pelna) : null;
};

/**
 * Czesci paczki — jednoczesnie nazwy plikow do pobrania i klucze w domenie/`pdf/`.
 *
 * ⚠️ NAZWY BEZ POLSKICH ZNAKOW, bo ida do NAZWY PLIKU (`paczka-dla-biura-2026-08-sprzedaz.pdf`)
 * i do adresu (`?czesc=sprzedaz`). Ta sama para kluczy siedzi w `KOLUMNY`/`TYTUL`
 * w pdf/zestawienie-dla-biura-pdf.js i w `zlozPaczke` — zmiana tutaj wymaga zmiany tam.
 */
import { gdzieDokument } from '../../../domena/nazwa-programu.js';

export const CZESCI = ['sprzedaz', 'koszty'];

// Zestawienie ZAZNACZONYCH faktur (z listy FAKTURY). Limit, bo trasa jest synchroniczna, a program
// fakturowy oddaje PDF-y po `rownolegle` naraz — większy wybór to zestawienie za cały miesiąc.
// Napisy w jednym miejscu, żeby dało się je zmienić bez szukania po kodzie.
export const MAX_ZAZNACZONYCH = 100;
const POLA_ZAZNACZONYCH = ['invoice_date', 'sale_date'];
export const ZAZNACZONE = {
  tytul: 'Zestawienie zaznaczonych faktur',
  kryterium: 'faktury zaznaczone na liście FAKTURY',
  nazwaPliku: (miesiac) => `zestawienie-faktur-${miesiac}-zaznaczone.pdf`,
};

// Pobieranie porcjami po `ile` naraz. Program fakturowy znosi kilka równoległych żądań, ale cały miesiąc
// naraz (setki faktur) to zaproszenie do 429 i do wyczerpania gniazd — a przy okazji do
// kolejnosci wynikow zaleznej od sieci. `Promise.all` na porcji zachowuje kolejnosc wejscia,
// wiec strony paczki ida dokladnie tak, jak wiersze zestawienia.
async function porcjami(elementy, ile, fn) {
  const wyniki = [];
  for (let i = 0; i < elementy.length; i += ile) {
    // eslint-disable-next-line no-await-in-loop
    wyniki.push(...(await Promise.all(elementy.slice(i, i + ile).map(fn))));
  }
  return wyniki;
}

// Listy i PDF-y sprzedaży daje PROGRAM FAKTUROWY (`{ program }` albo stary `{ infakt }` przez `zProgramu`).
// `plikiKsef(uuid)` → { xml, upo } | null — pliki KSeF programu wbudowanego z parametru (moduł faktur;
// w testach paczka-dla-biura-twojefaktury.js). Ten plik nie importuje kodu TwojeFaktury; bez funkcji — paczka jak u inFaktu.
export function createPaczkaDlaBiura({
  db,
  program: programPodany = null,
  infakt = null,
  wizualizacjaKosztu = null,
  katalogSprzedazy = null,
  katalogKosztow = null,
  teraz = () => new Date(),
  rownolegle = 4,
  spij = undefined,
  log = console.error,
  czytajPlik = readFileSync,
  zbudujZestawienie = zbudujZestawieniePdf,
  plikiKsef = null,
}) {
  // ⚠️ ZERO (albo cokolwiek nie-dodatniego) w `rownolegle` wywracaloby `porcjami` w
  // NIESKONCZONA PETLE: krok `i += ile` z `ile === 0` nigdy nie przesuwa `i` dalej niz
  // dlugosc listy, wiec pierwsza porcja (pusta) powtarzalaby sie w kolko. Klamrowanie do
  // minimum 1 tutaj, RAZ, jest tansze niz pilnowanie tego w kazdym miejscu wywolania.
  const rownoleglePaczki = Math.max(1, Number(rownolegle) || 1);
  const program = zProgramu({ program: programPodany, infakt });
  // „Wygenerowano … w panelu OMS (<źródło>)” na zestawieniu sprzedaży — mianownik nazwy programu.
  const zrodloSprzedazy = program?.opis?.nazwa?.mianownik ?? null;
  /**
   * ⚠️ Z DYSKU TYLKO WTEDY, GDY PLIK NA PEWNO JEST TYM DOKUMENTEM. Trzy warunki naraz:
   * wiersz archiwum istnieje, NIE jest oznaczony jako skasowany w programie fakturowym i jego
   * `odcisk` zgadza się z odciskiem dokumentu, który program oddał przed chwilą. Zabraknie
   * któregokolwiek — bierzemy bajty z sieci. Powód: program (np. inFakt) pozwala poprawiać
   * fakturę, dopóki nie poszła do KSeF, a `updated_at` w jego API NIE ISTNIEJE — bez
   * porownania odcisku biuro dostaloby wersje sprzed poprawki, wygladajaca na aktualna.
   */
  async function bajtySprzedazy(dok, podglady) {
    const wiersz = wierszArchiwum(db, dok.uuid);
    if (wiersz && !wiersz.skasowana_at && wiersz.odcisk === odciskDokumentu(dok)) {
      let z;
      try {
        z = czytaj(katalogSprzedazy, wiersz.sciezka_pdf, czytajPlik);
      } catch (e) {
        // Plik ISTNIEJE (inaczej `czytaj` oddalaby `null` bez wolania `czytajPlik`), ale nie
        // da się go przeczytać — awaria wspólnego zasobu (dysku archiwum), a nie „nie mam, weź z sieci".
        throw bladOperatora(
          `Nie udało się przygotować zestawienia faktur: nie da się odczytać pliku dokumentu ${dok.number} z archiwum (${e.message}).`,
        );
      }
      if (z) return z;
    }
    try {
      return dok.rodzaj === 'korekta' ? await program.pobierzPdfKorekty(dok.uuid) : await program.pobierzPdf(dok.uuid);
    } catch (e) {
      // Brak numeru KSeF niczego nie blokuje, tylko jest opisany na wydruku: dokument bez numeru KSeF
      // (faktura VAT B2B/B2C, korekta) wchodzi PODGLĄDEM programu — napis „PODGLĄD — nie jest fakturą”, bez zdarzenia
      // `wydano_nabywcy` (biuro nie jest nabywcą) — a wiersz zestawienia dostaje uwagę (znacznik `bezNumeruKsef`).
      if (e?.czekaNaKsef && typeof program.podgladPdf === 'function') {
        podglady.add(dok.uuid);
        return program.podgladPdf(dok.uuid);
      }
      // Program bez podglądu (inFakt) — paczka czeka (409) z tym samym zdaniem, a nie „brak dokumentu”.
      if (e?.czekaNaKsef) {
        throw bladOperatora(`Nie udało się przygotować zestawienia faktur: ${e.message}`, {
          status: 409,
          czekaNaKsef: true,
        });
      }
      throw bladOperatora(`Nie udało się przygotować zestawienia faktur: brak dokumentu ${dok.number} (${e.message}).`);
    }
  }

  /**
   * Koszt: najpierw plik z archiwum (`sciezka_pdf`), potem wizualizacja z KSeF.
   *
   * ⚠️⚠️ POBRANIE Z KSeF IDZIE PRZEZ `zCzekaniemNa429` (ksef/limit.js). KSeF przepuszcza
   * kilkanaście żądań na minutę, a paczka miesiąca potrafi mieć kilkadziesiąt
   * kosztów — bez tej obwolutki pierwszy dokument ponad limit wywracałby CAŁĄ paczkę zdaniem „KSeF odmówił",
   * czyli regula „wszystko albo nic" zamienialaby prosbe o chwile przerwy w utrate calego wydruku.
   * `doKiedy: Infinity`, bo tutaj czeka CZLOWIEK przy przegladarce (trasa ma `requestTimeout: 0`),
   * a nie nocny przebieg z budzetem; sufit na pojedyncze czekanie siedzi w `limit.js`.
   *
   * ⚠️ ZNANA CENA: `wizualizacjaKosztu.pdf` bierze token z sesji KSeF W SRODKU, wiec ponowienie
   * po 429 powtarza takze `sesja.accessToken()`. Sesja token trzyma (pelne logowanie najwyzej
   * raz w zyciu procesu), wiec w praktyce jest to jedno dodatkowe siegniecie do pamieci —
   * ale gdyby 429 przyszedl z samej sekwencji logowania, ponowienie odbije sie od zuzytego
   * `redeem`. Rozdzielenie wymaga wystawienia tokenu z `wizualizacja-kosztu.js`; do tego czasu
   * granica jest tutaj i jest swiadoma.
   */
  async function bajtyKosztu(k) {
    let z;
    try {
      z = czytaj(katalogKosztow, k.sciezka_pdf, czytajPlik);
    } catch (e) {
      throw bladOperatora(
        `Nie udało się przygotować zestawienia faktur: nie da się odczytać pliku dokumentu ${k.numer_dokumentu} z archiwum (${e.message}).`,
      );
    }
    if (z) return z;
    if (!uslugaKsefDostepna(wizualizacjaKosztu)) {
      throw bladOperatora(
        `Nie udało się przygotować zestawienia faktur: dokument ${k.numer_dokumentu} nie jest zarchiwizowany, ` +
          // Przy zapisanym tokenie bez NIP-u firmy — ta przyczyna, wprost.
          (powodNiedostepnosciKsef(wizualizacjaKosztu)
            ? `a KSeF nie działa. ${powodNiedostepnosciKsef(wizualizacjaKosztu)}`
            : 'a panel nie ma podpiętego KSeF, żeby go pobrać.'),
      );
    }
    try {
      const wynik = await zCzekaniemNa429(() => wizualizacjaKosztu.pdf(k.ksef_number), {
        spij,
        teraz,
        doKiedy: Infinity,
        log,
      });
      return wynik.bajty;
    } catch (e) {
      throw bladOperatora(
        `Nie udało się przygotować zestawienia faktur: brak dokumentu ${k.numer_dokumentu} (${e.message}).`,
      );
    }
  }

  /**
   * ⚠️ ZEPSUTE BAJTY TO ODMOWA Z NUMEREM, A NIE 500 NA EKRANIE. Bez tlumaczenia blad
   * techniczny pdf-lib trafialby do operatora jako „błąd techniczny panelu" — czyli bez
   * jednej informacji, ktora jest tu potrzebna: KTORY dokument trzeba pobrac recznie.
   *
   * ⚠️⚠️ `PDFDocument.load` NIE WYSTARCZA JAKO SPRAWDZENIE — I TO JEST ZMIERZONE, NIE
   * DOMYSLONE (test „bajty, ktorych pdf-lib nie wczyta"). Bufor `'%PDF-1.4 zepsute'` przechodzi
   * przez `load` BEZ BLEDU (parser widzi naglowek i oddaje dokument bez katalogu) i wywraca sie
   * dopiero przy scalaniu — `TypeError: Cannot read properties of undefined (reading 'Pages')`,
   * czyli daleko od dokumentu, ktory to spowodowal, i bez jego numeru. Dlatego drzewo stron
   * dotykamy TUTAJ, w tej samej klamrze `try`, w ktorej znamy numer.
   *
   * ⚠️ SPRAWDZENIA „ZERO STRON" TU NIE MA CELOWO: pdf-lib dla dokumentu bez stron oddaje
   * `getPageIndices() === [0]` (zmierzone na 1.17 i na forku 2.11), wiec takiego warunku nie da sie ani
   * wywolac, ani przetestowac — byloby to martwe `if` udajace zabezpieczenie.
   */
  async function wczytaj(bajty, numer) {
    try {
      // Program fakturowy potrafi oddac PDF zaszyfrowany samym haslem wlasciciela (sam zakaz edycji, puste haslo
      // otwarcia), ktory kazda przegladarka otwiera bez pytania.
      // `password: ''`: odszyfrowuje taki dokument pustym haslem otwarcia (RC4 i AES). Bez tego tresc stron zostaje
      // szyfrogramem i strona w paczce wychodzi pusta. PDF z haslem otwarcia rzuca tu blad -> odmowa z numerem.
      // `ignoreEncryption: true`: wylacza odmowe wczytania zaszyfrowanego dokumentu, ale sama NIE odszyfrowuje
      // (tresc zostaje szyfrogramem). Przy podanym `password` jest nadmiarowa (zmierzone na forku 2.11) i zostaje
      // tylko jako jawna deklaracja, ze zaszyfrowane PDF-y sa tu oczekiwane.
      const doc = await PDFDocument.load(bajty, { ignoreEncryption: true, password: '' });
      doc.getPageIndices();
      return doc;
    } catch (e) {
      throw bladOperatora(
        `Nie udało się przygotować zestawienia faktur: plik dokumentu ${numer} nie daje się wczytać jako PDF (${e.message}).`,
      );
    }
  }

  /**
   * Korekty okresu: po dacie WYSTAWIENIA (art. 29a ust. 13), z jednym wyjątkiem — KOR do zera z zamiany
   * faktury przy zlym NIP-ie (`zastepujaca`, tylko program wbudowany) nalezy do okresu SPRZEDAZY starej, razem ze stara
   * i nowa. Inaczej przychod wychodzi podwojnie w miesiacu starej, a KOR w miesiacu zamiany. Kazda KOR trafia do
   * dokladnie jednego miesiaca: z listy po wystawieniu odpada KOR z zamiany, z listy po sprzedazy zostaje tylko ona.
   * Program zewnetrzny (inFakt) takich korekt nie ma — bez drugiego zapytania.
   */
  async function korektyOkresu(zakres) {
    const poWystawieniu = await program.listaKorekt({ ...zakres, pole: 'invoice_date' });
    if (program.opis?.wbudowany !== true) return poWystawieniu;
    const poSprzedazy = await program.listaKorekt({ ...zakres, pole: 'sale_date' });
    return [...poWystawieniu.filter((d) => !d.zastepujaca), ...poSprzedazy.filter((d) => d.zastepujaca)];
  }

  /**
   * Strony czesci SPRZEDAZOWEJ: faktury i korekty w kolejnosci wierszy zestawienia.
   */
  async function stronySprzedazy(paczka, faktury, korekty, podglady) {
    // Wiersze zestawienia (z domeny) niosa tylko `uuid`/`klucz` — surowe dokumenty trzymamy
    // w mapach, zeby strony szly DOKLADNIE w kolejnosci wierszy zestawienia. Odwrotnie
    // (iteracja po surowych listach) rozjechalaby wydruk z numeracja „lp." przy pierwszej
    // korekcie, bo domena sortuje po numerze i dokleja korekty na koniec.
    const dokSprzedazy = [
      ...faktury.map((d) => ({ ...d, rodzaj: 'vat' })),
      ...korekty.map((d) => ({ ...d, rodzaj: 'korekta' })),
    ];
    // ⚠️ MAPA BUDOWANA Z WARTOWNIKIEM NA DUPLIKAT KLUCZA. `new Map(...)` po cichu zostawilaby
    // TYLKO OSTATNI wpis pod danym `uuid` — gdyby program fakturowy kiedyś oddał fakturę i korektę
    // o tym samym `uuid` (bug po ich stronie, ale niewykluczony), obie pozycje zestawienia
    // pobralyby bajty TEGO SAMEGO dokumentu: jedna z nich dostalaby cudzy PDF pod swoim
    // numerem, a nic by o tym nie powiedzialo. Lepsza odmowa z numerem niz papier, ktory
    // wyglada poprawnie i nim nie jest.
    const poUuid = new Map();
    for (const d of dokSprzedazy) {
      if (poUuid.has(d.uuid)) {
        throw bladOperatora(
          `Nie udało się przygotować zestawienia faktur: dokument ${d.number} ma zduplikowany identyfikator (uuid) z innym dokumentem tego miesiąca — sprawdź ${gdzieDokument(program)}.`,
        );
      }
      poUuid.set(d.uuid, d);
    }
    return porcjami(paczka.sprzedaz, rownoleglePaczki, async (w) => {
      const dok = poUuid.get(w.uuid);
      // Wartownik na wypadek niespojnosci z domena (`zlozPaczke`) — wiersz zestawienia bez
      // dopasowania w surowej liscie. Nie powinno sie zdarzyc, ale gdyby sie zdarzylo, ma
      // to byc odmowa z numerem, a nie prosba o bajty `undefined.uuid`.
      if (!dok)
        throw bladOperatora(
          `Nie udało się przygotować zestawienia faktur: brak danych dokumentu ${w.numer} (niespójność wewnętrzna zestawienia).`,
        );
      return wczytaj(await bajtySprzedazy(dok, podglady), w.numer);
    });
  }

  /**
   * Zestawienie po pobraniu stron — dokumenty, które weszły podglądem, dostają znacznik `bezNumeruKsef`
   * (uwaga w wierszu). Kolejność wierszy i sumy te same co w pierwszym złożeniu (znacznik zmienia tylko uwagę).
   */
  function zPodgladami(paczka, wejscie, podglady) {
    if (podglady.size === 0) return paczka;
    const oznacz = (lista) => lista.map((d) => (podglady.has(d.uuid) ? { ...d, bezNumeruKsef: true } : d));
    return zlozPaczke({ ...wejscie, faktury: oznacz(wejscie.faktury), korekty: oznacz(wejscie.korekty) });
  }

  /**
   * Przy programie wbudowanym (TwojeFaktury) kazdy dokument w KSeF dostaje w paczce dwa zalaczniki PDF:
   * `{numer}.xml` (dokladnie bajty wyslane do KSeF) i `{numer}-upo.xml` (gdy UPO jest). Paczka jest jednym scalonym
   * PDF-em, wiec XML i UPO jada jako pliki osadzone (EmbeddedFiles) — strony i stopka bez zmian. Dokument bez KSeF
   * (wchodzi do paczki podglądem) i program zewnętrzny (np. inFakt) — bez załączników. Numer w nazwie jak w archiwum (`doNazwyPliku`).
   */
  async function dolaczPlikiKsef(wynik, wiersze) {
    if (program?.opis?.wbudowany !== true || !plikiKsef) return;
    for (const w of wiersze) {
      const pliki = plikiKsef(w.uuid);
      if (!pliki) continue;
      const nazwa = doNazwyPliku(w.numer) || 'bez-numeru';
      // eslint-disable-next-line no-await-in-loop
      await wynik.attach(pliki.xml, `${nazwa}.xml`, { mimeType: 'application/xml', description: `KSeF ${w.numer}` });
      if (pliki.upo) {
        // eslint-disable-next-line no-await-in-loop
        await wynik.attach(Buffer.from(pliki.upo, 'utf8'), `${nazwa}-upo.xml`, {
          mimeType: 'application/xml',
          description: `UPO ${w.numer}`,
        });
      }
    }
  }

  /** Strony czesci KOSZTOWEJ: faktury zakupowe w kolejnosci wierszy zestawienia. */
  async function stronyKosztow(paczka, koszty) {
    const kosztyPoKluczu = new Map(koszty.map((k) => [k.ksef_number, k]));
    const kosztyPdf = [];
    for (const w of paczka.koszty) {
      // Wiersz bez pliku to koszt wpisany RECZNIE (papier, zagranica, paragon) — w KSeF go
      // nie ma i nigdy nie bedzie, wiec strony w paczce miec nie moze. Zestawienie mowi
      // o nim wprost („dołącz oryginał"), a pytanie KSeF-u o taki numer skonczyloby sie
      // odmowa, ktora wywrocilaby cala paczke.
      if (!w.maPlik) continue;
      const k = kosztyPoKluczu.get(w.klucz);
      if (!k)
        throw bladOperatora(
          `Nie udało się przygotować zestawienia faktur: brak danych kosztu ${w.numer} (niespójność wewnętrzna zestawienia).`,
        );
      // ⚠️ SEKWENCYJNIE, mimo ze sprzedaz idzie po cztery: koszty jada przez WSPOLNA sesje
      // KSeF (ta sama, ktorej uzywa nocny czuwacz) i wspolny limit 16/min. Rownolegle zadania
      // wyscigowaly by sie o odswiezenie tokenu i naganialy 429 zamiast go unikac.
      // eslint-disable-next-line no-await-in-loop
      kosztyPdf.push(await wczytaj(await bajtyKosztu(k), w.numer));
    }
    return kosztyPdf;
  }

  /**
   * Jednostronicowe (albo wielostronicowe przy długim miesiącu) zestawienie przychodów.
   *
   * ⚠️ W przeciwieństwie do paczki nie ma tu ani jednego dokumentu źródłowego: operator
   * pobiera wyłącznie listę sprzedaży i korekt z jej sumami. Nie wolno wołać `stronySprzedazy`,
   * bo to dociągałoby faktury PDF, których ten ekran świadomie już nie dołącza.
   */
  async function zbudujZestawieniePrzychodow(miesiac) {
    const zakres = zakresMiesiaca(miesiac);
    if (!zakres) throw bladOperatora(`„${miesiac ?? ''}" to nie jest miesiąc w formacie RRRR-MM.`);

    const faktury = await program.listaFaktur({ ...zakres, pole: 'sale_date' });
    const korekty = await korektyOkresu(zakres);
    const paczka = zlozPaczke({ miesiac, faktury, korekty, koszty: [], kwarantanna: 0 });
    const wygenerowano = teraz().toISOString();
    const liczbaDokumentow = paczka.sprzedaz.length;
    const tytul = 'Zestawienie przychodów';
    const zestaw = (liczbaStron) =>
      zbudujZestawienie({
        paczka,
        czesc: 'sprzedaz',
        wygenerowano,
        liczbaStron,
        liczbaDokumentow,
        tytul,
        ...(zrodloSprzedazy ? { zrodlo: zrodloSprzedazy } : {}),
      });
    const proba = await PDFDocument.load(await zestaw(0));
    const stron = proba.getPageCount();
    const wynik = await PDFDocument.load(await zestaw(stron));

    if (stron !== wynik.getPageCount()) {
      throw bladOperatora(
        `Nie udało się przygotować zestawienia: liczba stron w stopce (${stron}) nie zgadza się z plikiem (${wynik.getPageCount()}).`,
      );
    }
    return {
      bajty: Buffer.from(await wynik.save()),
      nazwa: `zestawienie-przychodow-${miesiac}.pdf`,
      dokumentow: liczbaDokumentow,
      stron,
    };
  }

  /**
   * Część wspólna zestawienia za okres (`zbuduj`) i zestawienia zaznaczonych (`zbudujZaznaczone`):
   * dwa przebiegi zestawienia, scalenie z dokumentami, tytul, zalaczniki KSeF (czesc sprzedazowa), straznik stron.
   * Wydzielona mechanicznie z `zbuduj` — obie sciezki skladaja plik JEDNA funkcja.
   */
  async function scalZDokumentami({ paczka, czesc, dokumentyPdf, tytulPliku, opcjeZestawienia = {} }) {
    const stronDok = dokumentyPdf.reduce((s, d) => s + d.getPageCount(), 0);
    const wygenerowano = teraz().toISOString();
    const liczbaDokumentow = paczka[czesc].length;

    // ⚠️⚠️ DWA PRZEBIEGI ZESTAWIENIA, BO STOPKA NIESIE LICZBE STRON CALEGO PLIKU — a tej nie da
    // sie znac, zanim zestawienie powstanie (samo ma strony). Przebieg pierwszy jest wylacznie
    // POMIAREM (idzie do kosza), drugi rysuje juz z prawdziwa liczba. Bez tego stopka klamalaby
    // o kompletnosci wydruku, czyli o jedynej rzeczy, do ktorej ksiegowej sluzy.
    // Zalozenie: liczba stron zestawienia nie zalezy od tej liczby (to jeden krotki napis
    // w stopce), wiec drugi przebieg ma tyle samo stron, co pomiarowy.
    //
    // ⚠️ LICZBA STRON JEST LICZBA STRON TEGO PLIKU, nie obu razem: ksiegowa liczy kartki
    // wydruku, ktory trzyma w rece, a nie sume dwoch osobnych pobran.
    const zestaw = (liczbaStron) =>
      zbudujZestawienie({
        paczka,
        czesc,
        wygenerowano,
        liczbaStron,
        liczbaDokumentow,
        ...opcjeZestawienia,
        // Źródło sprzedaży na wydruku = nazwa programu (bez programu — „inFakt” z tabeli wydruku).
        ...(czesc === 'sprzedaz' && zrodloSprzedazy ? { zrodlo: zrodloSprzedazy } : {}),
      });
    const proba = await PDFDocument.load(await zestaw(0));
    const stron = stronDok + proba.getPageCount();
    const zestawienie = await PDFDocument.load(await zestaw(stron));

    // Kolejnosc stron: zestawienie → dokumenty tej czesci. Grupa dokumentow stoi ZA swoim
    // zestawieniem, zeby dalo sie isc po wydruku od spisu do papieru, a nie odwrotnie.
    const wynik = await PDFDocument.create();
    for (const src of [zestawienie, ...dokumentyPdf]) {
      // eslint-disable-next-line no-await-in-loop
      const strony = await wynik.copyPages(src, src.getPageIndices());
      for (const s of strony) wynik.addPage(s);
    }
    wynik.setTitle(tytulPliku);
    if (czesc === 'sprzedaz') await dolaczPlikiKsef(wynik, paczka.sprzedaz);
    // ⚠️ STRAZNIK NA KONIEC: `stron` (napis w stopce KAZDEJ strony zestawienia) MUSI zgadzac
    // sie z faktyczna liczba stron scalonego pliku. Zalozenie o dwoch przebiegach
    // jest zalozeniem, nie dowodem — gdyby kiedys
    // przestalo trzymac (np. zestawienie na krawedzi strony zmienia liczbe stron miedzy
    // przebiegami), stopka klamalaby o kompletnosci wydruku PO CICHU. Lepsza odmowa tutaj niz
    // ksiegowa liczaca strony wydruku przeciw stopce, ktora sie nie zgadza.
    if (stron !== wynik.getPageCount()) {
      throw bladOperatora(
        `Nie udało się przygotować zestawienia faktur: liczba stron w stopce (${stron}) nie zgadza się z plikiem (${wynik.getPageCount()}).`,
      );
    }
    return {
      bajty: Buffer.from(await wynik.save()),
      dokumentow: liczbaDokumentow,
      stron,
    };
  }

  /**
   * JEDEN plik paczki: `czesc` = 'sprzedaz' albo 'koszty' (patrz naglowek modulu — dwa pliki
   * to decyzja produktowa, a nie szczegół implementacji).
   */
  async function zbuduj(miesiac, czesc) {
    const zakres = zakresMiesiaca(miesiac);
    if (!zakres) throw bladOperatora(`„${miesiac ?? ''}" to nie jest miesiąc w formacie RRRR-MM.`);
    // ⚠️ NIEZNANA CZESC ODMAWIA, a nie wraca do domyslnej. Domyslna („niech bedzie sprzedaz")
    // oddawalaby ksiegowej plik z INNYMI dokumentami, niz zamowila — a paczka sprzedazowa
    // wyglada dokladnie tak samo jak kosztowa, dopoki sie jej nie otworzy. Ta sama zasada,
    // co przy miesiacu wyzej.
    if (!CZESCI.includes(czesc)) {
      throw bladOperatora(
        `„${czesc ?? ''}" to nie jest część zestawienia faktur — panel składa dwa pliki: ${CZESCI.join(', ')}.`,
      );
    }
    const sprzedazowa = czesc === 'sprzedaz';

    // ⚠️ DWA ROZNE POLA DATY, I TO NIE JEST NIEKONSEKWENCJA: sprzedaz bierzemy po DACIE
    // SPRZEDAZY (to ona wyznacza okres VAT — art. 19a ustawy o VAT), a korekty po dacie
    // WYSTAWIENIA (korekta „in minus" rozlicza sie w okresie wystawienia — art. 29a ust. 13).
    // Sekwencyjnie, nie `Promise.all`: przy odmowie z programu fakturowego drugie żądanie i tak byłoby
    // bezuzyteczne, a kolejnosc wolan jest sprawdzalna w tescie.
    const faktury = sprzedazowa ? await program.listaFaktur({ ...zakres, pole: 'sale_date' }) : [];
    const korekty = sprzedazowa ? await korektyOkresu(zakres) : [];
    const koszty = sprzedazowa ? [] : kosztyOtrzymaneWMiesiacu(db, miesiac);
    // ⚠️ DOMENA DOSTAJE PUSTE LISTY TEJ CZESCI, KTOREJ W PLIKU NIE MA — i to jest swiadome.
    // `zlozPaczke` potrzebuje `faktury`/`korekty` do ZLOZENIA ODNOSNIKA korekty do faktury
    // pierwotnej („korekta do <numer>"), wiec plik sprzedazowy dostaje obie listy naprawde;
    // plik kosztowy nie ma zadnej korekty do opisania, wiec puste listy niczego mu nie zabieraja.
    //
    // ⚠️ KWARANTANNA (dokumenty KOSZTOWE, ktorych panel nie umial zapisac) liczy sie WYLACZNIE
    // do pliku kosztowego. Ostrzezenie o niej jest zdaniem „ten rejestr NIE jest calym
    // miesiacem" — postawione nad zestawieniem sprzedazy mowiloby o brakach w dokumentach,
    // ktorych ten plik w ogole nie niesie.
    const wejscie = {
      miesiac,
      faktury,
      korekty,
      koszty,
      kwarantanna: sprzedazowa ? 0 : odrzuconeWMiesiacu(db, miesiac),
    };
    const paczka = zlozPaczke(wejscie);

    const podglady = new Set();
    const dokumentyPdf = sprzedazowa
      ? await stronySprzedazy(paczka, faktury, korekty, podglady)
      : await stronyKosztow(paczka, koszty);

    const { bajty, dokumentow, stron } = await scalZDokumentami({
      paczka: zPodgladami(paczka, wejscie, podglady),
      czesc,
      dokumentyPdf,
      tytulPliku: `Zestawienie faktur ${miesiac} — ${czesc}`,
    });
    return {
      bajty,
      nazwa: `zestawienie-faktur-${miesiac}-${czesc}.pdf`,
      czesc,
      dokumentow,
      stron,
    };
  }

  /**
   * Zestawienie ZAZNACZONYCH faktur z listy FAKTURY (jeden miesiac) — strona zestawienia, potem PDF-y
   * dokumentow, przy programie wbudowanym XML i UPO jako zalaczniki; skladane ta sama `scalZDokumentami`.
   * Zaznaczenie niesie TYLKO identyfikatory: listy pobieramy na swiezo za `miesiac` z tym samym `pole` co lista
   * (jak `przelicz` w services/wysylka-ksef.js). Odmowy PRZED jakimkolwiek `pobierzPdf`: pusto / zly miesiac / zle pole,
   * ponad `MAX_ZAZNACZONYCH`, uuid spoza listy (z identyfikatorem — wszystko albo nic, jak zestawienie za okres).
   */
  async function zbudujZaznaczone({ uuids, miesiac, pole } = {}) {
    const zakres = zakresMiesiaca(miesiac);
    if (!zakres) throw bladOperatora(`„${miesiac ?? ''}" to nie jest miesiąc w formacie RRRR-MM.`);
    if (!POLA_ZAZNACZONYCH.includes(pole)) {
      throw bladOperatora(
        `„${pole ?? ''}" to nie jest pole daty listy faktur — dozwolone: ${POLA_ZAZNACZONYCH.join(', ')}.`,
      );
    }
    const wybrane = [
      ...new Set(
        []
          .concat(uuids ?? [])
          .map((u) => String(u).trim())
          .filter(Boolean),
      ),
    ];
    if (wybrane.length === 0) throw bladOperatora('Zaznacz co najmniej jedną fakturę.');
    if (wybrane.length > MAX_ZAZNACZONYCH) {
      throw bladOperatora(
        `Zaznaczono ${wybrane.length} dokumentów — jedno zestawienie zaznaczonych mieści najwyżej ${MAX_ZAZNACZONYCH}. Większy wybór pobierzesz jako zestawienie faktur za cały miesiąc.`,
      );
    }
    const faktury = await program.listaFaktur({ ...zakres, pole });
    const korekty = await program.listaKorekt({ ...zakres, pole });
    const naLiscie = new Set([...faktury, ...korekty].map((d) => String(d.uuid)));
    const obce = wybrane.filter((u) => !naLiscie.has(u));
    if (obce.length > 0) {
      throw bladOperatora(
        `Nie udało się przygotować zestawienia zaznaczonych faktur: dokumentów o identyfikatorach ${obce.join(', ')} nie ma na liście faktur ${miesiac} — odśwież listę i zaznacz ponownie.`,
      );
    }
    const zaznaczone = new Set(wybrane);
    const fakturyZ = faktury.filter((d) => zaznaczone.has(String(d.uuid)));
    const korektyZ = korekty.filter((d) => zaznaczone.has(String(d.uuid)));
    const wejscie = { miesiac, faktury: fakturyZ, korekty: korektyZ, koszty: [], kwarantanna: 0 };
    const paczka = zlozPaczke(wejscie);
    const podglady = new Set();
    const dokumentyPdf = await stronySprzedazy(paczka, fakturyZ, korektyZ, podglady);
    const { bajty, dokumentow, stron } = await scalZDokumentami({
      paczka: zPodgladami(paczka, wejscie, podglady),
      czesc: 'sprzedaz',
      dokumentyPdf,
      tytulPliku: `${ZAZNACZONE.tytul} — ${miesiac}`,
      opcjeZestawienia: { tytul: ZAZNACZONE.tytul, kryterium: ZAZNACZONE.kryterium },
    });
    return { bajty, nazwa: ZAZNACZONE.nazwaPliku(miesiac), dokumentow, stron };
  }

  return { zbuduj, zbudujZestawieniePrzychodow, zbudujZaznaczone };
}
