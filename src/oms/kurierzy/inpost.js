import { transport } from '../../integracje/transport.js';
import { bladOperatora } from '../../domena/bledy.js';
// Taryfa ShipX per zamowienie (sklep / Allegro / Allegro Smart) — patrz domena/usluga-inpost.js.
import { uslugaInpost } from '../../domena/usluga-inpost.js';
import { naTelefonInPost } from '../../domena/telefon.js';
import { PROG_ZAWIESZONEGO_NADANIA_MS } from '../../domena/przesylka-stan.js';
import { adresOdbiorcy } from '../../domena/adres-odbiorcy.js';

// Klient InPost ShipX (paczkomaty). KONTRAKT TEN SAM CO `kurierzy/dpd.js` — reszta panelu
// nie wie, ktory kurier jest podpiety (patrz kurierzy/index.js), wiec ten modul oddaje
// dokladnie te pola, ktorych uzywa services/nadanie.js: numer listu, dwie etykiety, powod
// awarii ZPL i surowa odpowiedz do zapisu w bazie. Rozni sie JEDNA rzecza, ktorej DPD nie ma:
// `shipmentId` — patrz komentarz przy nadaj().
//
// Kształt żądania NIE pochodzi z dokumentacji InPostu (siedzi na Confluence i nie da się jej
// odczytać maszynowo), tylko z odwzorowania kilku prawdziwych przesyłek z żywego konta.

// Gabaryt paczkomatu podaje sie SZABLONEM, nie wymiarami (zmierzone: `small` oddaje
// dimensions 380 x 640 x 80 mm, czyli 38 x 64 x 8 cm = gabaryt A).
export const SZABLONY_GABARYTU = { A: 'small', B: 'medium', C: 'large' };

// Sygnatury zawartości etykiety.
// ZPL jest NATYWNY dla drukarki etykiet Zebra, więc kolejka druku nie wymaga żadnej zmiany.
const SYGNATURY_ETYKIETY = { pdf: '%PDF', zpl: '^XA' };

// Twardy limit JEDNEGO zadania HTTP. Bez wlasnego sygnalu undici czeka na naglowki 300 000 ms,
// a przez ten czas wiersz przesylki stoi 'w_trakcie' i przegladarka operatora wisi na POST /nadaj.
export const LIMIT_ZADANIA_MS = 30 * 1000;

// Osobny, DUZO krotszy limit na jedno zapytanie o status przesylki — dokladnie ta sama
// decyzja i ten sam powod co LIMIT_ZAPYTANIA_STATUS_MS w dpd.js. Sledzenie jest JEDYNYM
// wywolaniem robionym SYNCHRONICZNIE przy renderowaniu karty zamowienia, a Fastify nie ma
// limitu trasy: gdyby jechalo na limicie nadania, jeden milczacy InPost zawiesilby karte
// na 30 s RAZY liczba paczek w zamowieniu. Nadanie moze czekac (operator wie, ze czeka na
// etykiete), otwarcie karty — nie.
export const LIMIT_ZAPYTANIA_STATUS_MS = 5000;

// ⚠️ TWORZENIE PRZESYŁKI JEST PRAWDOPODOBNIE ASYNCHRONICZNE. W innych programach etykieta
// paczkomatowa przychodzi po „kilkunastu sekundach”, podczas gdy DPD oddaje numer od razu.
// Kod dziala w OBU wariantach: numer w odpowiedzi POST -> gotowe, brak numeru
// -> odpytywanie. Okno odpytywania jest TWARDE: po nim oddajemy „przesylka istnieje, numeru
// jeszcze nie ma", a nie czekamy w nieskonczonosc — zadanie HTTP operatora nie ma prawa wisiec,
// a przesylki i tak nie zgubimy, bo niesiemy `shipmentId`.
export const LIMIT_ODPYTYWANIA_MS = 30 * 1000;
export const ODSTEP_ODPYTYWANIA_MS = 1000;

// Najdluzsze mozliwe nadanie: POST + cale okno odpytywania + ostatni GET, ktory moze byc
// jeszcze w locie, gdy okno sie zamyka + dwie etykiety.
const NAJDLUZSZE_NADANIE_MS = LIMIT_ODPYTYWANIA_MS + 4 * LIMIT_ZADANIA_MS;

// Strażnik przy wczytaniu modułu — ten sam wzorzec co w dpd.js:
// „przesylka starsza od progu" MUSI znaczyc „nic juz nie leci". Gdyby najdluzsze nadanie
// dosiegalo progu, panel moglby uznac ZYWE wywolanie za osierocone, operator odblokowalby
// je w trakcie, a InPost dostalby druga paczke do tego samego zamowienia. Panel ma wtedy
// NIE WSTAC, zamiast po cichu wrocic do tego wyscigu.
if (NAJDLUZSZE_NADANIE_MS >= PROG_ZAWIESZONEGO_NADANIA_MS) {
  throw new Error(
    'Limity zadan InPostu (z oknem odpytywania) musza sumowac sie do czasu KROTSZEGO niz prog ' +
      'zawieszonego nadania — inaczej „zawieszone" moze oznaczac zywe wywolanie, a odblokowanie ' +
      'da druga paczke.',
  );
}

const uspij = (ms) =>
  new Promise((koniec) => {
    setTimeout(koniec, ms);
  });

// Stany przesyłki po polsku:
// `confirmed` → `ready_to_pickup` → `delivered`, plus `returned_to_sender`
// i stany posrednie z `tracking_details`.
//
// ⚠️ SLOWNIK JEST CELOWO NIEPELNY i to nie jest przeoczenie. Wpisujemy WYLACZNIE stany
// znane z odpowiedzi API — wszystko poza nimi wychodzi na karte jako stan nieznany (nizej),
// razem z surowym kodem. Dopisanie tu stanow „z pamieci" znaczyloby, ze panel tlumaczy
// na polski cos, czego nigdy nie widzial, i przy pierwszej pomylce mowi operatorowi
// o paczce nieprawde z pelna pewnoscia siebie.
export const OPISY_STANOW = {
  confirmed: 'Przesyłka zarejestrowana',
  adopted_at_source_branch: 'Przyjęta w oddziale nadawczym',
  sent_from_source_branch: 'Wysłana z oddziału nadawczego',
  out_for_delivery: 'W doręczeniu',
  ready_to_pickup: 'Gotowa do odbioru w paczkomacie',
  delivered: 'Odebrana przez klienta',
  returned_to_sender: 'Zwrócona do nadawcy',
};

// ⚠️ NIEZNANY STAN NIE MOZE ANI ZNIKNAC, ANI UDAWAC ZNANEGO. InPost dolozy kiedys stan,
// ktorego dzis nie ma na koncie (awizo, zwrot w toku, paczka przeniesiona do innego
// automatu) — a karta zamowienia jest jedynym miejscem, w ktorym czlowiek to zobaczy.
// Ciche zmapowanie na „najblizszy znany" byloby najgorszym z mozliwych wyjsc: operator
// podjalby decyzje o paczce na podstawie zdania, ktorego kurier nigdy nie powiedzial.
function opisStanu(stan) {
  const kod = String(stan ?? '').trim();
  // Zdarzenie BEZ stanu zostaje z opisem `null` (czas sam w sobie jest informacja, a widok
  // pokaze „zdarzenie bez opisu") — ta sama swiadoma asymetria co w dpd.js. `null`, a NIE
  // `undefined`: undefined jest tym, czego node:sqlite nie potrafi zbindowac.
  if (!kod) return null;
  return OPISY_STANOW[kod] ?? `InPost: nieznany stan „${kod}”`;
}

// Znacznik czasu zdarzenia. Pomiar na koncie pokazał, że KAŻDY wpis `tracking_details` ma znacznik
// czasu, ale NIE PODAJE nazwy pola (dokumentacja ShipX siedzi na Confluence i nie da sie jej
// odczytac maszynowo, a odpytanie zywego API o strukture zdarzen nie wchodzi w gre przed
// pierwszym nadaniem pod nadzorem). Bierzemy wiec pierwsze pasujace z kilku prawdopodobnych
// nazw — a gdy nie ma zadnej, zdarzenie po prostu ODPADA (patrz nizej), bo czas wziety
// z powietrza bylby gorszy niz jego brak.
//
// ⚠️ ALE ODPADNIĘCIE WSZYSTKICH ZDARZEŃ NIE JEST „bezpiecznym trybem awarii”. Chybione zgadywanie nazwy pola znaczyloby, ze KAZDA paczka pokazuje
// „brak zdarzen" na zawsze, a nikt sie nie dowiaduje, ze sledzenie nie dziala. Dlatego
// statusPrzesylki() odmawia GLOSNO, gdy lista byla niepusta, a nie zostalo z niej nic.
// ⚠️ Nazwa do potwierdzenia przy pierwszym prawdziwym nadaniu.
const POLA_CZASU = ['datetime', 'date', 'created_at', 'time', 'timestamp'];

function czasZdarzenia(zdarzenie) {
  for (const pole of POLA_CZASU) {
    const wartosc = zdarzenie?.[pole];
    if (typeof wartosc === 'string' && wartosc.trim()) return wartosc.trim();
  }
  return null;
}

// Odpowiedzi bledow ShipX sa JSON-em, ale proxy po drodze potrafi oddac HTML albo pustke —
// wtedy zostaje sam tekst. Parser NIE MOZE rzucac: tekst i tak trafia do komunikatu i do bazy.
function parsujJson(tekst) {
  try {
    return JSON.parse(tekst);
  } catch {
    return null;
  }
}

// `details` ShipX zagniezdza sie do dwoch poziomow ({ receiver: { phone: ["is invalid"] } }).
// Splaszczamy je do jednej linii, bo operator ma zobaczyc POWOD odmowy, a nie „HTTP 400".
function splaszcz(wartosc) {
  if (Array.isArray(wartosc)) return wartosc.map(splaszcz).join(', ');
  if (wartosc && typeof wartosc === 'object') {
    return Object.entries(wartosc)
      .map(([k, w]) => `${k}: ${splaszcz(w)}`)
      .join(', ');
  }
  return String(wartosc);
}

// Stany, w których ShipX pozwala edytować przesyłkę (`PUT`) — i jedyne, w których przesyłka może czekać
// na opłatę. Poza nimi panel niczego nie kupuje ani nie anuluje.
const STANY_DO_OPLATY = new Set(['created', 'offers_prepared', 'offer_selected']);
const STANY_ANULOWANE = new Set(['canceled', 'cancelled']);

/**
 * Odrzucona płatność przesyłki ShipX: `{ kod, at }` albo `null`.
 *
 * Konto przedpłacone płaci przy zakupie oferty; brak środków nie jest błędem HTTP, tylko transakcją
 * `failure` na przesyłce, która zostaje bez numeru listu (`offer_selected`). Rozstrzyga OSTATNIA transakcja
 * (po czasie utworzenia, remis — późniejsza w tablicy): późniejszy `success` znaczy „opłacona albo zakup
 * w toku”. `pominiete` to identyfikatory transakcji sprzed ponownej opłaty — przez chwilę po zakupie
 * ShipX pokazuje tylko starą porażkę i nie wolno jej wziąć za nową.
 */
export function platnoscOdrzucona(dane, pominiete = new Set()) {
  if (dane?.tracking_number) return null;
  const transakcje = (Array.isArray(dane?.transactions) ? dane.transactions : []).filter(
    (t) => !pominiete.has(String(t?.id)),
  );
  if (!transakcje.length) return null;
  // Sukcesu bez daty nie da się ustawić w czasie, a opłata mogła już przejść — wygrywa z każdą porażką,
  // żeby panel nie zaproponował drugiego zakupu.
  if (transakcje.some((t) => t?.status === 'success' && Number.isNaN(Date.parse(t?.created_at)))) return null;
  // Porównanie z największą ZNANĄ datą: transakcja bez daty wygrywa tylko, gdy żadna wcześniejsza daty nie ma.
  let ostatnia = transakcje[0];
  let najpozniej = Date.parse(ostatnia?.created_at);
  for (const t of transakcje.slice(1)) {
    const czas = Date.parse(t?.created_at);
    const wygrywa = Number.isNaN(czas) ? Number.isNaN(najpozniej) : !(czas < najpozniej);
    if (!wygrywa) continue;
    ostatnia = t;
    if (!Number.isNaN(czas)) najpozniej = czas;
  }
  if (ostatnia?.status !== 'failure') return null;
  // Pusty kod (także same spacje) dałby w domenie stan „tworzona u kuriera” zamiast odrzuconej płatności.
  const napis = (w) => (w == null ? '' : String(w).trim());
  return {
    kod: napis(ostatnia.details?.error) || napis(ostatnia.details?.message) || 'nieznany',
    at: ostatnia.updated_at ?? ostatnia.created_at ?? null,
  };
}

const niepuste = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && String(v).trim() !== ''));

/**
 * Ciało `PUT /shipments/{id}` z odczytu przesyłki — wyłącznie pola, które panel wysyła przy tworzeniu.
 * `custom_attributes` NIE przechodzi w całości: ShipX dopisuje tam własne pola (np. kod nadania), których
 * żądanie edycji nie może odesłać. `usluga` pusta = bez klucza `service` (przeliczenie przed anulowaniem).
 */
export function cialoPrzeliczenia(dane, usluga) {
  const atrybuty = dane?.custom_attributes ?? {};
  const sposob = dane?.sending_method ?? 'any_point';
  const odbiorca = dane?.receiver ?? {};
  const nadawca = dane?.sender ?? {};
  const adres = nadawca.address ?? {};
  return {
    ...(usluga ? { service: usluga } : {}),
    reference: dane?.reference,
    sending_method: sposob,
    custom_attributes: {
      target_point: atrybuty.target_point,
      sending_method: atrybuty.sending_method ?? sposob,
      ...(atrybuty.dropoff_point ? { dropoff_point: atrybuty.dropoff_point } : {}),
    },
    receiver: niepuste({
      first_name: odbiorca.first_name,
      last_name: odbiorca.last_name,
      email: odbiorca.email,
      phone: odbiorca.phone,
      company_name: odbiorca.company_name,
    }),
    sender: {
      company_name: nadawca.company_name,
      first_name: nadawca.first_name,
      last_name: nadawca.last_name,
      email: nadawca.email,
      phone: nadawca.phone,
      address: {
        line1: adres.line1,
        line2: adres.line2,
        city: adres.city,
        post_code: adres.post_code,
        country_code: adres.country_code,
      },
    },
    parcels: (Array.isArray(dane?.parcels) ? dane.parcels : []).map((p) => ({
      template: p.template,
      weight: p.weight,
    })),
    insurance: dane?.insurance,
    ...(dane?.cod?.amount != null ? { cod: { amount: dane.cod.amount, currency: dane.cod.currency ?? 'PLN' } } : {}),
    ...(Array.isArray(dane?.additional_services) && dane.additional_services.length
      ? { additional_services: dane.additional_services }
      : {}),
  };
}

/** @param {import('../../integracje/opcje.ts').OpcjeInpost} opcje */
export function createInpostClient({
  url,
  token,
  organizacja,
  nadawca,
  paczkomatNadawczy = null,
  fetchImpl,
  http = transport({ fetchImpl }),
}) {
  // Bez walidacji tutaj brak np. `nadawcy` wywala sie dopiero przy pierwszym nadaniu
  // niezrozumialym TypeError — zbyt pozno i zbyt niejasno na cos, co jest bledem
  // konfiguracji, nie danych zamowienia. Dokladnie jak w createDpdClient.
  const brak = [];
  if (!url) brak.push('url');
  if (!token) brak.push('token');
  if (!organizacja) brak.push('organizacja');
  // ⚠️ `nadawca` może być NULL-em albo obiektem z pustymi polami (adres firmy z DPD_NADAWCA_*,
  // patrz moduly/wysylka/kurierzy.ts). Klient InPostu ma wtedy ODMÓWIĆ już przy tworzeniu,
  // a nie nadać przesyłkę bez nadawcy. Sprawdzamy POLA, nie samo istnienie obiektu — obiekt
  // z pustymi stringami to właśnie ta cicha awaria, przez którą każda paczka
  // jechała z pustą ulicą, a kurier i tak oddawał numer listu.
  if (!nadawca) brak.push('nadawca');
  else {
    for (const klucz of ['nazwa', 'ulica', 'kod', 'miasto']) {
      if (!String(nadawca[klucz] ?? '').trim()) brak.push(`nadawca.${klucz}`);
    }
  }
  if (brak.length) throw new Error(`createInpostClient: brak wymaganej konfiguracji: ${brak.join(', ')}.`);

  // ⚠️ TELEFON I E-MAIL NADAWCY SĄ WYMAGANE PRZEZ InPost, a przez DPD NIE. Adres nadawcy
  // powstał pod DPD, więc bez tych pól żywe API odpowiada:
  //   „There are some validation errors. … sender: email: required, phone: required".
  //
  // ⚠️ BRAK TYCH PÓL NIE MOŻE PRZEWRÓCIĆ USŁUGI. Zasada „połowiczna
  // konfiguracja wywala start" obowiązuje w tym repo, ale TUTAJ ustępuje mocniejszemu
  // argumentowi: DPD działa bez tych pól, a panel obsługuje WSZYSTKIE zamówienia. Brak jednej
  // zmiennej po wdrożeniu znaczyłby pętlę restartów kontenera i panel niedostępny dla
  // wszystkich zamówień. Dlatego klient WSTAJE, a odmawia
  // dopiero `nadaj()`, wymieniając brakującą zmienną po nazwie.
  //
  // Format sprawdzamy JEDNAK przy starcie: numer wpisany bzdurnie ma sie wydac od razu,
  // a nie przy pierwszej spakowanej paczce.
  let telefonNadawcy = null;
  if (String(nadawca.phone ?? '').trim()) {
    try {
      telefonNadawcy = naTelefonInPost(nadawca.phone);
    } catch (e) {
      throw new Error(`createInpostClient: telefon nadawcy (DPD_NADAWCA_TELEFON) — ${e.message}`);
    }
  }
  const emailNadawcy = String(nadawca.email ?? '').trim();

  // ⚠️ TOKEN TO SEKRET. Komunikaty bledow i `odpowiedz_surowa` trafiaja do BAZY i do logu
  // zamowienia, wiec token nie ma prawa tam wyladowac — ani przez echo serwera, ani przez
  // komunikat sterownika sieci. Ta sama maszyneria co maskowanie loginu i hasła w dpd.js.
  const oczysc = (t) =>
    token
      ? String(t ?? '')
          .split(token)
          .join('***')
      : String(t ?? '');

  // ⚠️ INPOST_URL MOŻE MIEĆ KOŃCOWY UKOŚNIK — konfiguracja go nie obcina (patrz
  // moduly/wysylka/kurierzy.ts). Sklejanie „${url}/shipments" dawaloby wtedy podwojny ukosnik
  // w sciezce, a to juz jest inny zasob i inne 404.
  const bazowy = String(url).replace(/\/+$/, '');
  const sciezka = (...czesci) => [bazowy, ...czesci.map((c) => String(c).replace(/^\/+|\/+$/g, ''))].join('/');

  function opisBledu({ dane, tekst, status }) {
    const czesci = [];
    const glowny = dane?.message ?? dane?.error;
    if (glowny) czesci.push(String(glowny));
    if (dane?.details && typeof dane.details === 'object') czesci.push(splaszcz(dane.details));
    // Brak czytelnego pola = pokazujemy poczatek tresci. Pusty komunikat („InPost odrzucil
    // przesylke: ") nie mowi operatorowi NICZEGO, a to jest jedyny slad, jaki dostanie.
    if (!czesci.length)
      czesci.push(
        String(tekst ?? '')
          .trim()
          .slice(0, 300) || `HTTP ${status}`,
      );
    return oczysc(czesci.join('; '));
  }

  // Sygnal przerwania jest NARZUCONY, a nie parametrem: gdyby wolajacy mogl podac wlasny,
  // twardy limit znikalby po cichu, a straznik przy wczytaniu modulu tego nie wylapie
  // (pilnuje stalych, nie miejsca uzycia). Nowy sygnal na KAZDE zadanie — wspolny starzalby
  // sie razem z procesem i po pol godzinie pracy panelu przerywal kazde nadanie natychmiast.
  //
  // `limitMs` jest argumentem WEWNETRZNYM tego modulu (zadna funkcja oddana na zewnatrz go
  // nie przyjmuje), bo dwie sciezki maja rozne wymagania: nadanie moze czekac 30 s, a
  // sledzenie — jedyne wywolanie robione przy renderowaniu karty — nie ma prawa (patrz
  // LIMIT_ZAPYTANIA_STATUS_MS). Domyslna wartosc trzyma stare zachowanie nadania.
  async function wywolaj(adres, opcje = {}, limitMs = LIMIT_ZADANIA_MS) {
    let res;
    let tekst;
    try {
      res = await http(adres, {
        method: 'GET',
        ...opcje,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...opcje.headers,
        },
        signal: AbortSignal.timeout(limitMs),
      });
      // Odczyt CIALA musi byc w tym samym try co samo polaczenie: przerwanie po limicie,
      // reset polaczenia i urwany strumien rzucaja DOPIERO tutaj, a taki wyjatek poza try
      // szedlby w gore surowy — bez znacznika `dlaOperatora` i, co gorsza, bez oczysc().
      tekst = await res.text();
    } catch (e) {
      throw bladOperatora(`InPost nieosiągalny: ${oczysc(e.message)}`);
    }
    return { res, tekst, dane: parsujJson(tekst), status: res.status };
  }

  function szablonGabarytu(gabaryt) {
    const klucz = String(gabaryt ?? '')
      .trim()
      .toUpperCase();
    const szablon = SZABLONY_GABARYTU[klucz];
    // ⚠️ NIGDY CICHA DOMYSLKA. Paczka zgloszona w zlym gabarycie to paczka, ktorej automat
    // fizycznie nie przyjmie — a domyslne wymiary panelu (110 x 75 x 1 cm) nie mieszcza sie
    // w ZADNEJ skrytce. Brak gabarytu to blad wolajacego, nie powod do zgadywania.
    if (!szablon) {
      throw bladOperatora(
        `InPost: nieznany gabaryt „${gabaryt ?? ''}” — dozwolone są ${Object.keys(SZABLONY_GABARYTU).join(', ')}.`,
      );
    }
    return szablon;
  }

  function wagaWKg(surowa) {
    const liczba = Number(String(surowa ?? '').trim());
    if (!Number.isFinite(liczba) || liczba <= 0) {
      throw bladOperatora(`InPost: nie umiem odczytać wagi paczki: „${surowa ?? ''}”.`);
    }
    return liczba;
  }

  // Pobranie. Ta sama dyscyplina co w dpd.js, bo to te same pieniadze:
  //  - `null`/`undefined` = braku pobrania, klucza `cod` po prostu NIE MA w zadaniu;
  //  - '0.00' jest truthy jako STRING, wiec sprawdzamy kwote, nie prawdziwosc wartosci;
  //  - wartosci nie do odczytania (przecinek dziesietny, tekst z jednostka) RZUCAJA, zamiast
  //    po cichu pominac pobranie — cicha przedplata znaczy, ze nikt nie zainkasuje pieniedzy
  //    i nikt sie o tym nie dowie.
  //
  // ⚠️ Kwota nalezy do ZAMOWIENIA, nie do paczki: powtorzona na paczce nr 2 znaczy, ze klient
  // zaplaci ja DRUGI RAZ. Dlatego jedzie tylko na paczce, na ktorej ma jechac
  // (`pobranieNaTejPaczce`): domyslnie nr 1, a na paczce N > 1 wylacznie z JAWNEJ decyzji
  // operatora (zamiennik za pobraniem) — ta sama zasada co w dpd.js.
  // ⚠️ `nadpisanie` to kwota poprawiona na ekranie nadania — WARTOSC, nigdy obejscie
  // warunku `pobranieNaTejPaczce` ponizej. Brak nadpisania (wywolania spoza formularza,
  // nadanie zbiorcze) znaczy „kwota z zamowienia", dokladnie jak dotad.
  function kwotaPobrania(zamowienie, pobranieNaTejPaczce, nadpisanie) {
    const surowa = nadpisanie ?? zamowienie?.kwota_pobrania;
    if (!pobranieNaTejPaczce || surowa == null) return null;
    const kwota = Number(String(surowa).trim());
    if (!Number.isFinite(kwota)) {
      throw bladOperatora(`InPost: nie umiem odczytać kwoty pobrania: „${surowa}”.`);
    }
    return kwota > 0 ? kwota : null;
  }

  // Imie i nazwisko odbiorcy. ShipX chce ich OSOBNO, a panel trzyma jedno pole `nazwa` —
  // bo to ono jest edytowalne na ekranie nadania i to ono jest zrodlem prawdy.
  //
  // To zgadywanie jest DOPUSZCZALNE, w odroznieniu od zgadywania numeru domu (patrz
  // adresNadawcy nizej): oba czlony i tak drukuja sie na etykiecie OBOK SIEBIE, wiec zly
  // podzial „Anna Maria | Nowak" niczego nie psuje — paczka jedzie tam, gdzie miala.
  // Numer domu wyciety z ulicy psulby ADRES, czyli miejsce doreczenia.
  function podzielNazwe(nazwa) {
    const czlony = String(nazwa ?? '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (!czlony.length) return {};
    // Jednoczlonowa nazwa idzie w `last_name`: powtorzenie jej w obu polach wydrukowaloby
    // na etykiecie „Kowalski Kowalski".
    if (czlony.length === 1) return { last_name: czlony[0] };
    return { first_name: czlony.slice(0, -1).join(' '), last_name: czlony.at(-1) };
  }

  // ⚠️ ADRES NADAWCY — NIE ZGADUJEMY NUMERU DOMU. `nadawca.ulica` to JEDEN napis
  // („ul. 11 Listopada 7"), a ShipX rozbija adres na `street` i `building_number`. Zgadywanie
  // numeru z tekstu psułoby „Aleja 11 Listopada 7” częściej, niż cokolwiek naprawiało, więc cały
  // napis idzie w `line1`, a `street`/`building_number` w ogóle nie wyjeżdżają.
  //
  // ⚠️ DO POTWIERDZENIA PRZY PIERWSZYM PRAWDZIWYM NADANIU. Gdyby ShipX odmowil przyjecia
  // adresu w tej postaci, wlasciwym rozwiazaniem sa OSOBNE POLA W KONFIGURACJI
  // (DPD_NADAWCA_ULICA + numer), a nie parsowanie napisu.
  //
  // Kod pocztowy leci tak, jak stoi w konfiguracji („00-001”) — inaczej niz w DPD, gdzie
  // myslnik trzeba bylo wyciac, bo zywe API odrzucalo go jako NONEXISTING_POSTAL_CODE.
  // Dla ShipX nie mamy takiego pomiaru, a wszystkie przesylki na koncie maja kod z myslnikiem.
  function adresNadawcy() {
    // `phone` i `email` BEZWARUNKOWO — ich obecnosc gwarantuje odmowa w `nadaj()` wyzej,
    // wiec warunkowe doklejanie tylko udawaloby, ze przesylka bez nich ma sens. InPost
    // odrzuca takie zadanie i tak, tyle ze dopiero po sieci i mniej zrozumiale.
    return {
      company_name: nadawca.nazwa,
      phone: telefonNadawcy,
      email: emailNadawcy,
      address: {
        line1: nadawca.ulica,
        city: nadawca.miasto,
        post_code: nadawca.kod,
        country_code: nadawca.kraj || 'PL',
      },
    };
  }

  /**
   * Etykieta w zadanym formacie. `zpl` idzie na Zebre (natywnie), `pdf` do wgladu.
   *
   * ⚠️ WERYFIKUJEMY SYGNATURE ZAWARTOSCI, NIE STATUS HTTP. Przy inFakcie serwer potrafil
   * oddac 200 z czyms, co nie bylo dokumentem, i panel zapisywal na dysku plik, ktorego
   * nikt nie mogl otworzyc. Etykieta ma zaczynac sie od `%PDF` albo `^XA` — kropka.
   */
  async function pobierzEtykiete(shipmentId, format) {
    const klucz = String(format ?? '')
      .trim()
      .toLowerCase();
    const sygnatura = SYGNATURY_ETYKIETY[klucz];
    if (!sygnatura) {
      throw bladOperatora(
        `InPost: nieznany format etykiety „${format ?? ''}” — dozwolone są ${Object.keys(SYGNATURY_ETYKIETY).join(', ')}.`,
      );
    }

    let res;
    let bufor;
    try {
      res = await http(`${sciezka('shipments', shipmentId, 'label')}?format=${klucz}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: '*/*' },
        signal: AbortSignal.timeout(LIMIT_ZADANIA_MS),
      });
      bufor = Buffer.from(await res.arrayBuffer());
    } catch (e) {
      throw bladOperatora(`InPost nieosiągalny przy etykiecie ${klucz.toUpperCase()}: ${oczysc(e.message)}`);
    }

    if (bufor.subarray(0, sygnatura.length).toString('latin1') !== sygnatura) {
      // Poczatek tresci trafia do komunikatu: przy bledzie ShipX to JSON z powodem,
      // a bez niego operator wiedzialby tylko tyle, ze „cos nie jest etykieta".
      const poczatek = oczysc(bufor.subarray(0, 300).toString('utf8')).trim();
      throw bladOperatora(
        `InPost nie oddał etykiety ${klucz.toUpperCase()} (HTTP ${res.status}): ${poczatek || '(pusta odpowiedź)'}`,
      );
    }
    return bufor;
  }

  /**
   * Status przesylki dla karty zamowienia.
   *
   * KONTRAKT IDENTYCZNY JAK `dpd.statusPrzesylki` (kurierzy/dpd.js) — trasa karty wola
   * jedno albo drugie, nie wiedzac ktore: oddaje `{ opis, at }` NAJNOWSZEGO zdarzenia albo
   * `null`, gdy zdarzen nie ma. `null` NIE JEST AWARIA: swiezo utworzona przesylka po prostu
   * nie ma jeszcze historii, a panel ma to pokazac jako „brak zdarzen", nie jako blad.
   *
   * `null` znaczy jednak WYLACZNIE „lista byla pusta". Lista niepusta, z ktorej nic nie dalo
   * sie odczytac, konczy sie odmowa operatorska — patrz warunek przy `zdarzenia.length`.
   */
  async function statusPrzesylki(numerListu) {
    // Numer idzie do SCIEZKI, wiec musi byc zakodowany — inaczej numer ze znakiem '/' albo
    // '?' (dzis niespotykany, ale to zalozenie o cudzym formacie) pytalby o inny zasob.
    const { res, tekst, dane, status } = await wywolaj(
      sciezka('tracking', encodeURIComponent(String(numerListu ?? ''))),
      {},
      LIMIT_ZAPYTANIA_STATUS_MS,
    );

    if (!res.ok) {
      // 404 to „śledzenia tej przesyłki jeszcze nie ma” — InPost tak odpowiada tuż po nadaniu (zmierzone:
      // zdarza się przy pierwszym pytaniu w sekundzie nadania). Znacznik pozwala usłudze
      // statusu (services/status-kuriera.js) odróżnić świeżą paczkę od zmyślonego numeru; komunikat bez zmian.
      throw bladOperatora(
        `InPost: nie udało się sprawdzić statusu przesyłki: ${opisBledu({ dane, tekst, status })}`,
        status === 404 ? { brakSledzenia: true } : {},
      );
    }

    // ⚠️ HTTP 200 NIE ZNACZY SUKCES — sprawdzamy KSZTALT odpowiedzi, nie sam status. Proxy
    // po drodze potrafi oddac 200 z HTML-em albo pustka, a wtedy „brak `tracking_details`"
    // wygladaloby dokladnie tak samo, jak przesylka bez historii. Roznica jest zasadnicza:
    // pierwsze to awaria, ktora ma byc WIDOCZNA (kolumna bledu na karcie), drugie to
    // normalny stan. Odpowiedz musi wiec wygladac jak sledzenie przesylki.
    if (!dane || typeof dane !== 'object' || (dane.tracking_number == null && dane.status == null)) {
      throw bladOperatora(
        `InPost nie oddał statusu przesyłki: ${
          oczysc(
            String(tekst ?? '')
              .trim()
              .slice(0, 300),
          ) || '(pusta odpowiedź)'
        }`,
      );
    }

    const szczegoly = Array.isArray(dane.tracking_details) ? dane.tracking_details : [];
    const zdarzenia = szczegoly
      .map((z) => ({ opis: opisStanu(z?.status), at: czasZdarzenia(z) }))
      // Zdarzenie bez czasu odpada: nie da sie go porownac z innymi (a najnowsze wybieramy
      // wlasnie po czasie) ani powiedziec operatorowi „kiedy". Zdarzenie bez stanu ZOSTAJE
      // — ta sama swiadoma asymetria co w dpd.js.
      .filter((z) => z.at && Number.isFinite(Date.parse(z.at)));

    // ⚠️ „NIE ROZUMIEM ZDARZEN" NIE MOZE WYGLADAC JAK „NIE MA ZDARZEN". Kilka linii wyzej
    // pilnujemy, zeby 200-z-HTML-em nie udawalo pustej historii — a tu jest ta sama pulapka
    // drugimi drzwiami: lista NIEPUSTA, z której odpadły WSZYSTKIE wpisy, nie może dawać
    // tego samego `null`, co historia naprawdę pusta.
    //
    // To ważne, bo nazwa pola ze znacznikiem czasu jest ZGADNIETA (POLA_CZASU wyzej).
    // Gdyby zgadywanie bylo chybione, kazda paczkomatowa paczka pokazywalaby „brak zdarzen"
    // NA ZAWSZE, znacznik proby zapisywalby sie bez bledu i nikt by sie nie dowiedzial, ze
    // sledzenie nie dziala — bo wygladaloby to identycznie jak przesylka nadana przed chwila.
    // To jest sygnal POMIAROWY na pierwsze prawdziwe nadanie, wiec ma byc GLOSNY.
    if (!zdarzenia.length) {
      // Historia naprawde pusta to NIE awaria — swiezo utworzona przesylka nie ma jeszcze
      // czego pokazac. To rozroznienie jest cala tresc tego warunku.
      if (!szczegoly.length) return null;
      throw bladOperatora(
        `InPost oddał zdarzenia przesyłki (${szczegoly.length}), ale panel nie znalazł w nich ` +
          `znacznika czasu — sprawdzane nazwy pól: ${POLA_CZASU.join(', ')}. Śledzenie paczkomatowe ` +
          'nie działa, dopóki ta nazwa nie zostanie poprawiona (kurierzy/inpost.js, POLA_CZASU).',
      );
    }

    // Najnowsze wybieramy PO WARTOSCI CZASU, a nie po kolejnosci w dokumencie ani tekstowo.
    // Inaczej niz w DPD (gdzie eventTime nie ma strefy i porownanie tekstowe jest jedynym
    // sensownym) InPost oddaje znaczniki Z PRZESUNIECIEM STREFY — a wtedy tekst i wartosc
    // to dwie rozne kolejnosci, np. '…T00:30+02:00' jest PO '…T23:35+02:00' z dnia
    // poprzedniego, ale tekstowo wypada przed nim.
    let najnowsze = zdarzenia[0];
    for (const z of zdarzenia) if (Date.parse(z.at) > Date.parse(najnowsze.at)) najnowsze = z;
    return najnowsze;
  }

  const numerZOdpowiedzi = (dane) => {
    const numer = dane?.tracking_number;
    return numer ? String(numer) : null;
  };

  /**
   * Dobiera numer przesylki (odpytywaniem, jesli trzeba) i obie etykiety.
   *
   * Wyodrębnione z nadaj(), bo przycisk „Sprawdź ponownie” potrzebuje DOKŁADNIE tego:
   * przesyłka u kuriera juz istnieje, brakuje tylko numeru.
   */
  async function sprawdzPrzesylke(shipmentId, pierwsza = null, { pominieteTransakcje = new Set() } = {}) {
    const odpowiedzi = pierwsza ? [pierwsza.tekst] : [];
    let numer = numerZOdpowiedzi(pierwsza?.dane);

    // ⚠️ ODRZUCONA PŁATNOŚĆ KOŃCZY ODPYTYWANIE. Przesyłka bez środków na koncie zostaje bez numeru na zawsze —
    // czekanie całego okna kończyłoby się „tworzona u kuriera”, a przycisk „Sprawdź ponownie” nie ma tu czego
    // dobrać. Etykiet nie ma: przesyłka nie jest opłacona.
    const odrzucona = (dane) => {
      const platnosc = platnoscOdrzucona(dane, pominieteTransakcje);
      if (!platnosc) return null;
      return {
        shipmentId,
        numerListu: null,
        wTrakcieTworzenia: false,
        platnoscOdrzucona: platnosc,
        etykietaPdf: null,
        etykietaZpl: null,
        zplBladOpis: null,
        surowa: oczysc(odpowiedzi.join('\n---\n')),
      };
    };
    const odrzuconaNaStarcie = odrzucona(pierwsza?.dane);
    if (odrzuconaNaStarcie) return odrzuconaNaStarcie;

    // Odpytywanie: co sekunde, w TWARDYM oknie. Warunek liczy uplyw czasu, a nie liczbe
    // prob — nierowne opoznienia sieci nie moga wydluzyc czekania ponad okno.
    const koniec = Date.now() + LIMIT_ODPYTYWANIA_MS;
    while (!numer && Date.now() < koniec) {
      await uspij(ODSTEP_ODPYTYWANIA_MS);
      const g = await wywolaj(sciezka('shipments', shipmentId));
      odpowiedzi.push(g.tekst);
      // HTTP 200 NIE ZNACZY SUKCES — ale i odwrotnie: blad odpytywania NIE jest dowodem,
      // ze przesylki nie ma. Rzucamy glosno, a wolajacy (nadaj() nizej) dokleja `shipmentId`.
      if (!g.res.ok || !g.dane?.id) {
        throw bladOperatora(`InPost: nie udało się sprawdzić przesyłki: ${opisBledu(g)}`, {
          surowa: oczysc(odpowiedzi.join('\n---\n')),
        });
      }
      const odrzuconaPoOdczycie = odrzucona(g.dane);
      if (odrzuconaPoOdczycie) return odrzuconaPoOdczycie;
      numer = numerZOdpowiedzi(g.dane);
    }

    const surowa = oczysc(odpowiedzi.join('\n---\n'));

    // ⚠️ WYCZERPANE OKNO TO NIE JEST BLAD. Przesylka u kuriera ISTNIEJE, tylko numeru
    // jeszcze nie dostala. Oddajemy to jako wynik z `wTrakcieTworzenia`, a wolajacy
    // (services/nadanie.js) zostawia wiersz 'w_trakcie' i pokazuje „Sprawdz ponownie". Wyjatek
    // w tym miejscu kazalby operatorowi szukac awarii, ktorej nie ma.
    if (!numer) {
      return {
        shipmentId,
        numerListu: null,
        wTrakcieTworzenia: true,
        etykietaPdf: null,
        etykietaZpl: null,
        zplBladOpis: null,
        surowa,
      };
    }

    // Etykieta PDF: jej awaria RZUCA (tak samo jak przy DPD) — ale wyjatek niesie juz numer
    // i identyfikator, wiec nadanie.js zapisze jedno i drugie.
    let etykietaPdf;
    try {
      etykietaPdf = await pobierzEtykiete(shipmentId, 'pdf');
    } catch (e) {
      e.numerListu = numer;
      e.shipmentId = shipmentId;
      e.surowa = oczysc(`${surowa}\n---\n${e.surowa ?? '(brak odpowiedzi na żądanie etykiety)'}`);
      throw e;
    }

    // Etykieta ZPL (drukarka Zebra przez czuwacza) — jej awaria NIE MOZE wywalic nadania:
    // przesylka u kuriera juz istnieje, a operator dostanie PDF i informacje „druku na
    // Zebrze nie bedzie". Dokladnie ta sama asymetria co w dpd.js.
    let etykietaZpl = null;
    let zplBladOpis = null;
    try {
      etykietaZpl = await pobierzEtykiete(shipmentId, 'zpl');
    } catch (e) {
      zplBladOpis = oczysc(e.message);
    }

    return { shipmentId, numerListu: numer, wTrakcieTworzenia: false, etykietaPdf, etykietaZpl, zplBladOpis, surowa };
  }

  /**
   * Nadanie przesylki do paczkomatu.
   *
   * `paczka` to `{ waga, gabaryt }` — dla InPostu NIE MA wymiarow, jest szablon skrytki.
   * `adres` i `punktOdbioru` wolajacy przekazuje JAWNIE (ekran nadania pozwala je poprawic);
   * fallback na dane zamowienia zostaje wylacznie dla wywolan spoza HTTP.
   */
  /** @param {import('../../core/kontrakty.ts').ZlecenieKuriera} zlecenie */
  async function nadaj({
    zamowienie,
    paczka,
    kolejnosc = 1,
    adres: adresPrzekazany,
    punktOdbioru: punktPrzekazany,
    // ⚠️ Nadpisanie kwoty pobrania z ekranu nadania — spójnie z dpd.js. Nazwa
    // zmieniona przy destrukturyzacji, bo `kwotaPobrania` to funkcja w tym module (ta sama
    // pulapka, co `adres` w dpd.js: przeslonieta nazwa wywalilaby nadaj() na TypeError).
    kwotaPobrania: kwotaPrzekazana,
    // ⚠️ Jak w dpd.js: domyslnie `kolejnosc === 1` (dawne zachowanie dla kazdego, kto tego
    // nie poda); jawne `true` przy paczce N > 1 to decyzja operatora z ekranu nadania.
    pobranieNaTejPaczce = kolejnosc === 1,
  }) {
    // ⚠️ Adres odbiorcy: od chwili, gdy ekran nadania pozwala operatorowi POPRAWIC adres,
    // TU nie wolno go przeliczac z `zamowienie` — to bylaby edycja POZORNA: operator
    // poprawilby literowke, zatwierdzil, a do kuriera pojechalby adres SPRZED poprawki.
    const odbiorca = adresPrzekazany ?? adresOdbiorcy(zamowienie);

    // Paczkomaty tej umowy sa krajowe. Zagraniczna przesylka ma odmowic GLOSNO, zanim
    // cokolwiek pojedzie do API — tak samo jak w dpd.js.
    if (odbiorca.kraj && odbiorca.kraj !== 'PL') {
      throw bladOperatora(`InPost: przesyłki zagraniczne (${odbiorca.kraj}) nie są obsługiwane w tym panelu.`);
    }

    // ⚠️ NADAWCA BEZ TELEFONU ALBO E-MAILA — odmowa PRZED wywolaniem, z nazwa zmiennej
    // srodowiskowej. InPost wymaga obu (`sender: email: required, phone: required`), DPD
    // zadnego — patrz komentarz przy `telefonNadawcy` wyzej. Komunikat ma nazywac ZMIENNA,
    // a nie „konfiguracje": operator czyta to na ekranie nadania i ma wiedziec, co dopisac
    // do `.env.oms`, bez czytania kodu.
    const brakNadawcy = [];
    if (!telefonNadawcy) brakNadawcy.push('DPD_NADAWCA_TELEFON');
    if (!emailNadawcy) brakNadawcy.push('DPD_NADAWCA_EMAIL');
    if (brakNadawcy.length) {
      throw bladOperatora(
        `InPost wymaga telefonu i e-maila NADAWCY, a w konfiguracji panelu ich nie ma: ${brakNadawcy.join(', ')}. ` +
          'Dopisz je do .env.oms i zrestartuj usługę — DPD działa bez nich, dlatego brakowało ich niezauważenie.',
      );
    }

    // Kod paczkomatu to ADRES tej przesylki. Bez niego nie ma dokad jej nadac — i lepiej
    // powiedziec to przed wywolaniem, niz utworzyc u kuriera przesylke donikad.
    const punkt = String(punktPrzekazany ?? zamowienie?.punkt_odbioru ?? '')
      .trim()
      .toUpperCase();
    if (!punkt) {
      throw bladOperatora('InPost: zamówienie nie ma kodu paczkomatu — nie wiadomo, dokąd ma jechać paczka.');
    }

    const template = szablonGabarytu(paczka?.gabaryt);
    const waga = wagaWKg(paczka?.waga);
    const telefon = naTelefonInPost(odbiorca.phone);
    const cod = kwotaPobrania(zamowienie, pobranieNaTejPaczce, kwotaPrzekazana);

    // Referencja: InPost NIE odsiewa po niej duplikatów,
    // wiec jedyna ochrona przed druga paczka zostaje indeks czesciowy w naszej bazie.
    // Wypelniamy ja mimo to — kosztuje nic, a pozwala odnalezc przesylke w panelu InPostu.
    // Sufiks „/N" dla kolejnych paczek, tak samo jak przy DPD.
    const reference = kolejnosc > 1 ? `${zamowienie.numer}/${kolejnosc}` : String(zamowienie.numer);

    // ⚠️⚠️ TARYFA DOBIERANA PER ZAMÓWIENIE, NIE NA SZTYWNO. Stałe `inpost_locker_standard`
    // jest poprawne tylko dla paczkomatów ZE SKLEPU — paczkomat z ALLEGRO pojechałby na taryfie
    // standardowej zamiast allegrowej i trzeba by go anulować. Reguła i pomiar: domena/usluga-inpost.js.
    const service = uslugaInpost(zamowienie);
    const cialo = {
      service,
      // `sending_method: any_point` — paczkę nadaje się w automacie, nie zamawia się kuriera
      // po odbiór (tak wyglądały wszystkie zmierzone przesyłki na koncie).
      sending_method: 'any_point',
      custom_attributes: {
        target_point: punkt,
        sending_method: 'any_point',
        // ⚠️ PACZKOMAT NADAWCZY — automat, W KTÓRYM SPRZEDAWCA ZOSTAWIA PACZKĘ (`dropoff_point`,
        // np. „ABC01M”). NIEOBOWIĄZKOWE: brak konfiguracji znaczy „nie wysylamy
        // pola", czyli DOKLADNIE dawne zachowanie — zamowienie nie ma prawa nie dac sie nadac
        // dlatego, ze ktos nie dopisal zmiennej srodowiskowej.
        ...(paczkomatNadawczy ? { dropoff_point: paczkomatNadawczy } : {}),
      },
      receiver: {
        ...podzielNazwe(odbiorca.nazwa),
        // Firma tylko wtedy, gdy naprawde jest: adresOdbiorcy() podstawia pod `company`
        // imie i nazwisko, gdy klient firmy nie podal (fallback wymuszony przez DPD),
        // a powtorzenie tego samego napisu w dwoch polach smieci etykiete.
        ...(odbiorca.company && odbiorca.company !== odbiorca.nazwa ? { company_name: odbiorca.company } : {}),
        ...(odbiorca.email ? { email: odbiorca.email } : {}),
        phone: telefon,
      },
      // Nadawcę wysyłamy JAWNIE, mimo że organizacja ma własny adres: ten w InPoście bywa
      // NIEAKTUALNY (stary adres firmy zamiast obecnego), a etykieta ma mówić prawdę.
      sender: adresNadawcy(),
      parcels: [{ template, weight: { amount: waga, unit: 'kg' } }],
      reference,
      // ⚠️ KLUCZ `cod` ISTNIEJE WYLACZNIE PRZY POBRANIU. `cod: { amount: null }` to nie jest
      // „brak pobrania", tylko zepsute zadanie — i taka wlasnie roznica dzieli paczke
      // przedplacona od paczki, przy ktorej kurier ma zainkasowac pieniadze.
      ...(cod == null ? {} : { cod: { amount: cod, currency: 'PLN' } }),
    };

    const { res, tekst, dane, status } = await wywolaj(sciezka('organizations', organizacja, 'shipments'), {
      method: 'POST',
      body: JSON.stringify(cialo),
    });

    // HTTP 200 NIE ZNACZY SUKCES — sprawdzamy KSZTALT odpowiedzi, nie sam status.
    if (!res.ok) {
      throw bladOperatora(`InPost odrzucił przesyłkę: ${opisBledu({ dane, tekst, status })}`, {
        surowa: oczysc(tekst),
      });
    }
    const shipmentId = dane?.id;
    if (!shipmentId) {
      // Najgorszy mozliwy przypadek: przesylka MOGLA powstac, a my nie wiemy, jak sie
      // nazywa. Surowa odpowiedz jest jedynym sladem — musi trafic do bazy w calosci.
      throw bladOperatora('InPost nie oddał identyfikatora przesyłki.', { surowa: oczysc(tekst) });
    }

    // ⚠️⚠️ POBRANIE MA WRÓCIĆ Z INPOSTU, A NIE TYLKO DO NIEGO POJECHAĆ.
    //
    // Samo sprawdzenie, co panel WYSŁAŁ, nie wystarcza: umowa z InPostem może nie obejmować
    // przesyłek pobraniowych (konto bez ani jednej przesyłki z `cod` i z listą usług
    // organizacji bez wariantu pobraniowego).
    //
    // Tryb awarii jest CICHY i najdrozszy z mozliwych: InPost przyjmuje przesylke, ignoruje
    // pobranie, oddaje numer listu i etykiete. Panel meldowalby „nadane", operator wrzucilby
    // paczke do automatu, klient odebralby ja NIC NIE PLACAC — i nikt by sie nie dowiedzial,
    // bo po drodze nie ma ani jednego bledu. Tu jest jedyne miejsce, w ktorym to widac.
    //
    // Zmierzony ksztalt: przesylka BEZ pobrania niesie `cod: { amount: null, currency: null }`,
    // czyli pole istnieje zawsze, a `null` w nim znaczy „pobrania nie ma".
    //
    // ⚠️ RZUCAMY JUZ PO UTWORZENIU PRZESYLKI, wiec wyjatek MUSI niesc `shipmentId` — bez niego
    // nie da sie jej anulowac, a anulowanie jest jedyna sensowna reakcja na taki wynik.
    if (cod != null) {
      const oddane = dane?.cod?.amount;
      const grosze = (k) => Math.round(Number(k) * 100);
      if (oddane == null || !Number.isFinite(Number(oddane)) || grosze(oddane) !== grosze(cod)) {
        throw bladOperatora(
          `InPost przyjął przesyłkę, ale NIE POTWIERDZIŁ pobrania ${cod.toFixed(2)} zł ` +
            `(oddał: ${oddane == null ? 'brak' : oddane}). Przesyłka u kuriera ISTNIEJE — ` +
            'nie wrzucaj paczki do automatu, tylko anuluj ją w Managerze Paczek, bo klient ' +
            'odebrałby ją nic nie płacąc. Sprawdź, czy umowa z InPostem obejmuje przesyłki pobraniowe.',
          // ⚠️ `pobranieNiepotwierdzone` KIERUJE WIERSZ NA 'do_wyjasnienia' (services/nadanie.js).
          // Bez tej flagi sam `shipmentId` wpychalby sprawe na 'w_trakcie' z przyciskiem
          // „Sprawdz ponownie" — a to klikniecie dobiera numer i etykiety, KONCZAC nadanie
          // z pominieciem tego straznika (`sprawdzPrzesylke` pobrania nie oglada). Byloby to
          // dokladnie to, przed czym stoi ten kod, tylko o jedno klikniecie dalej.
          // `numerListu` niesiemy, GDY JUZ JEST — to drugi slad prowadzacy do przesylki.
          {
            shipmentId,
            numerListu: numerZOdpowiedzi(dane),
            pobranieNiepotwierdzone: true,
            surowa: oczysc(tekst),
          },
        );
      }
    }

    // ⚠️ OD TEJ CHWILI PRZESYLKA U KURIERA ISTNIEJE. `shipmentId` jest cenniejszy niz numer,
    // niz etykieta i niz cokolwiek innego: bez niego panel nigdy jej nie dokonczy ani nie
    // odnajdzie. KAZDA sciezka wyjscia — takze blad odpytywania i takze awaria etykiety —
    // musi go wyniesc na zewnatrz. To ta sama lekcja co „numer listu jest cenniejszy niz
    // PDF" przy DPD.
    try {
      return await sprawdzPrzesylke(shipmentId, { tekst, dane });
    } catch (e) {
      e.shipmentId ??= shipmentId;
      e.surowa = oczysc(`${tekst}\n---\n${e.surowa ?? '(brak dalszej odpowiedzi)'}`);
      throw e;
    }
  }

  /** Odczyt przesyłki, który MUSI się udać (inaczej odmowa) — początek opłaty i anulowania. */
  async function odczytajPrzesylke(shipmentId) {
    let g;
    try {
      g = await wywolaj(sciezka('shipments', shipmentId));
    } catch (e) {
      throw bladOperatora(`InPost: nie udało się odczytać przesyłki: ${oczysc(e.message)}`, { shipmentId });
    }
    return g;
  }

  /**
   * Odpytuje `GET /shipments/{id}` w tym samym oknie co nadanie, aż `warunek(status)`. Oddaje odczyt albo
   * `null` po wyczerpaniu okna; błąd odczytu rzuca (wołający niczego wtedy nie kupuje ani nie anuluje).
   */
  async function czekajNaStan(shipmentId, warunek) {
    const koniec = Date.now() + LIMIT_ODPYTYWANIA_MS;
    while (Date.now() < koniec) {
      await uspij(ODSTEP_ODPYTYWANIA_MS);
      const g = await wywolaj(sciezka('shipments', shipmentId));
      if (!g.res.ok || !g.dane?.id) {
        throw bladOperatora(`InPost: nie udało się odczytać przesyłki: ${opisBledu(g)}`, { surowa: oczysc(g.tekst) });
      }
      if (warunek(String(g.dane.status ?? ''))) return g.dane;
    }
    return null;
  }

  // Pobranie w groszach; brak kwoty = null. Porównanie dwóch odczytów tej samej przesyłki.
  const groszePobrania = (dane) => {
    const kwota = dane?.cod?.amount;
    return kwota == null ? null : Math.round(Number(kwota) * 100);
  };

  /**
   * „Opłać ponownie” przesyłki z odrzuconą płatnością.
   *
   * ⚠️⚠️ PIENIĄDZE. Panel kupuje WYŁĄCZNIE ofertę taryfy, na której przesyłkę nadano — nigdy „pierwszą
   * dostępną” (ShipX po przeliczeniu oferuje kilka taryf, a tańsza standardowa stoi przed allegrową).
   * Każda wątpliwość przed zakupem (taryfa nieznana albo inna niż zamówienia, zmieniony punkt lub kwota
   * pobrania, brak oferty) to odmowa, po której nic nie zostało kupione.
   *
   * Kolejność: odczyt → (już opłacona albo zakup w toku: tylko dobranie numeru) → przeliczenie (`PUT`, bo
   * oferta z nadania wygasa po kilku minutach) → oferty → zakup → odpytywanie z pominięciem starych
   * transakcji. Wyjątek po zakupie niesie `poZakupie: true` — opłata mogła pójść, wiersz wraca na
   * „Sprawdź ponownie”, nie na kolejną opłatę.
   */
  async function oplacPonownie(shipmentId, zamowienie) {
    const g = await odczytajPrzesylke(shipmentId);
    try {
      return await oplacPoOdczycie(shipmentId, zamowienie, g);
    } catch (e) {
      e.shipmentId ??= shipmentId;
      throw e;
    }
  }

  async function oplacPoOdczycie(shipmentId, zamowienie, g) {
    if (!g.res.ok || !g.dane?.id) {
      throw bladOperatora(`InPost: nie udało się odczytać przesyłki: ${opisBledu(g)}`, { surowa: oczysc(g.tekst) });
    }
    const dane = g.dane;
    const pominiete = new Set((Array.isArray(dane.transactions) ? dane.transactions : []).map((t) => String(t?.id)));
    const poZakupie = (e) => Object.assign(e, { shipmentId: e.shipmentId ?? shipmentId, poZakupie: true });

    // Ostatnia transakcja nie jest porażką: przesyłka opłacona albo zakup trwa. Druga opłata = druga płatność.
    if (numerZOdpowiedzi(dane) || !platnoscOdrzucona(dane)) {
      try {
        return await sprawdzPrzesylke(shipmentId, { tekst: g.tekst, dane });
      } catch (e) {
        throw poZakupie(e);
      }
    }

    const status = String(dane.status ?? '');
    if (!STANY_DO_OPLATY.has(status)) {
      throw bladOperatora(`InPost: przesyłka ${shipmentId} ma status ${status} — opłata niemożliwa.`);
    }

    // Taryfa z przesyłki; z zamówienia tylko wtedy, gdy zamówienie ma kanał (uslugaInpost bez kanału oddaje
    // taryfę sklepową, czyli zgadywałoby). Rozbieżność przesyłki z zamówieniem = odmowa, nie wybór.
    const zPrzesylki = dane.service || dane.selected_offer?.service?.id || null;
    const zZamowienia = String(zamowienie?.sklep ?? '').trim() ? uslugaInpost(zamowienie) : null;
    const usluga = zPrzesylki || zZamowienia;
    if (!usluga) throw bladOperatora('Nie wiadomo, na jakiej taryfie nadano przesyłkę — nic nie kupiono.');
    if (zPrzesylki && zZamowienia && zPrzesylki !== zZamowienia) {
      throw bladOperatora(
        `Taryfa przesyłki (${zPrzesylki}) różni się od taryfy zamówienia (${zZamowienia}) — nic nie kupiono.`,
      );
    }

    const cialo = cialoPrzeliczenia(dane, usluga);
    const punkt = cialo.custom_attributes.target_point;
    const zmienione = () =>
      bladOperatora('InPost po przeliczeniu zmienił punkt odbioru albo kwotę pobrania — nic nie kupiono.');

    const p = await wywolaj(sciezka('shipments', shipmentId), { method: 'PUT', body: JSON.stringify(cialo) });
    if (!p.res.ok) {
      throw bladOperatora(`InPost odrzucił przeliczenie przesyłki: ${opisBledu(p)}`, { surowa: oczysc(p.tekst) });
    }
    if (p.dane?.custom_attributes?.target_point !== punkt) throw zmienione();

    const przeliczona = await czekajNaStan(shipmentId, (s) => s === 'offers_prepared');
    if (!przeliczona) throw bladOperatora('InPost nie przygotował ofert w 30 s — nic nie kupiono.');
    if (przeliczona.custom_attributes?.target_point !== punkt || groszePobrania(przeliczona) !== groszePobrania(dane)) {
      throw zmienione();
    }

    const tejTaryfy = (Array.isArray(przeliczona.offers) ? przeliczona.offers : []).filter(
      (o) => o?.service?.id === usluga,
    );
    const oferta = tejTaryfy.find((o) => o.status === 'available');
    if (!oferta) {
      const powody = tejTaryfy.flatMap((o) =>
        (Array.isArray(o.unavailability_reasons) ? o.unavailability_reasons : [])
          .map((r) => r?.message ?? r?.key)
          .filter(Boolean),
      );
      const opis = !tejTaryfy.length
        ? 'brak oferty'
        : powody.length
          ? powody.join('; ')
          : `oferta ${tejTaryfy.map((o) => o.status).join(', ')}`;
      throw bladOperatora(`InPost nie oferuje taryfy ${usluga} dla tej przesyłki: ${oczysc(opis)}`);
    }

    let k;
    try {
      k = await wywolaj(sciezka('shipments', shipmentId, 'buy'), {
        method: 'POST',
        body: JSON.stringify({ offer_id: oferta.id }),
      });
    } catch (e) {
      // Zerwane połączenie przy zakupie: nie wiadomo, czy InPost go przyjął — traktujemy jak zakup.
      throw poZakupie(e);
    }
    if (!k.res.ok) throw bladOperatora(`InPost odrzucił opłatę: ${opisBledu(k)}`, { surowa: oczysc(k.tekst) });

    try {
      return await sprawdzPrzesylke(shipmentId, null, { pominieteTransakcje: pominiete });
    } catch (e) {
      throw poZakupie(e);
    }
  }

  /**
   * „Anuluj u kuriera” nieopłaconej przesyłki. ShipX anuluje tylko w `created`/`offers_prepared`, więc przesyłkę
   * z wybraną ofertą najpierw przelicza (`PUT` bez taryfy — po nim InPost niczego sam nie kupuje).
   * Powtórne wywołanie po udanym anulowaniu (404 albo stan anulowany) to sukces. Po `DELETE` 204 tylko stan
   * wciąż do kupienia albo opłacony jest odmową; każdy inny odczyt — także nieudany — to sukces, bo inaczej
   * wiersz zostałby zablokowany na zawsze.
   * @returns {Promise<{ anulowana: true, status: string }>}
   */
  async function anulujNieoplacona(shipmentId) {
    try {
      return await anulujPoId(shipmentId);
    } catch (e) {
      e.shipmentId ??= shipmentId;
      throw e;
    }
  }

  async function anulujPoId(shipmentId) {
    const g = await odczytajPrzesylke(shipmentId);
    if (g.status === 404) return { anulowana: true, status: 'brak' };
    if (!g.res.ok || !g.dane?.id) {
      throw bladOperatora(`InPost: nie udało się odczytać przesyłki: ${opisBledu(g)}`, { surowa: oczysc(g.tekst) });
    }
    const dane = g.dane;
    const status = String(dane.status ?? '');
    if (STANY_ANULOWANE.has(status)) return { anulowana: true, status };
    if (numerZOdpowiedzi(dane) || !platnoscOdrzucona(dane) || !STANY_DO_OPLATY.has(status)) {
      throw bladOperatora(`InPost: przesyłka ${shipmentId} ma status ${status} — anulowanie przez API niemożliwe.`);
    }

    if (status === 'offer_selected') {
      const p = await wywolaj(sciezka('shipments', shipmentId), {
        method: 'PUT',
        body: JSON.stringify(cialoPrzeliczenia(dane, null)),
      });
      if (!p.res.ok) {
        throw bladOperatora(`InPost odrzucił przeliczenie przesyłki: ${opisBledu(p)}`, { surowa: oczysc(p.tekst) });
      }
      const przeliczona = await czekajNaStan(shipmentId, (s) => s === 'created' || s === 'offers_prepared');
      if (!przeliczona) throw bladOperatora('InPost nie przeliczył przesyłki w 30 s — nic nie anulowano.');
    }

    const d = await wywolaj(sciezka('shipments', shipmentId), { method: 'DELETE' });
    if (d.status !== 204) {
      throw bladOperatora(`InPost odmówił anulowania: ${opisBledu(d)}`, { surowa: oczysc(d.tekst) });
    }

    let po;
    try {
      po = await wywolaj(sciezka('shipments', shipmentId));
    } catch {
      return { anulowana: true, status: 'nieodczytany' };
    }
    if (po.status === 404) return { anulowana: true, status: 'brak' };
    if (!po.res.ok || !po.dane?.id) return { anulowana: true, status: 'nieodczytany' };
    const statusPo = String(po.dane.status ?? '');
    if (numerZOdpowiedzi(po.dane) || STANY_DO_OPLATY.has(statusPo) || statusPo === 'confirmed') {
      throw bladOperatora(`InPost po anulowaniu pokazuje status ${statusPo} — przesyłka nie została zwolniona.`);
    }
    return { anulowana: true, status: statusPo || 'nieodczytany' };
  }

  /**
   * „Sprawdź połączenie” na ekranie Ustawienia → Integracje → Kurier InPost.
   * Jedno `GET /organizations/{id}`: odczyt organizacji, NICZEGO nie nadaje i nie tworzy. To samo żądanie
   * służy do rozpoznania taryf (domena/usluga-inpost.js) — odpowiedź niesie pole `services`.
   * Sukces wymaga tego pola i (gdy jest) zgodnego `id`: strona pośrednika z HTTP 200 ani cudza organizacja nie są
   * „połączenie działa”. Błędy idą przez opisBledu/oczysc — token nie trafia do komunikatu.
   */
  async function sprawdzPolaczenie() {
    const g = await wywolaj(sciezka('organizations', organizacja));
    if (g.status === 403 || g.status === 404) {
      throw bladOperatora(
        `InPost nie udostępnia organizacji ${organizacja} temu tokenowi (HTTP ${g.status}) — sprawdź numer organizacji i token: ${opisBledu(g)}`,
      );
    }
    if (!g.res.ok) throw bladOperatora(`InPost odrzucił żądanie (HTTP ${g.status}): ${opisBledu(g)}`);
    if (!Array.isArray(g.dane?.services)) {
      throw bladOperatora('InPost odpowiedział, ale nie rozpoznaję odpowiedzi — sprawdź adres API.');
    }
    if (g.dane.id != null && String(g.dane.id) !== String(organizacja)) {
      throw bladOperatora(
        `InPost oddał organizację ${oczysc(g.dane.id)}, a wpisana jest ${organizacja} — sprawdź numer organizacji.`,
      );
    }
    return { ok: true };
  }

  return {
    nadaj,
    sprawdzPrzesylke,
    pobierzEtykiete,
    statusPrzesylki,
    sprawdzPolaczenie,
    oplacPonownie,
    anulujNieoplacona,
  };
}
