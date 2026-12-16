// Nazwy metod, jakie umie rozpoznać ten moduł. Eksportowane, żeby konfiguracja kanałów
// (moduly/kanaly/konfiguracja.ts) mogła walidować wpisy z env bez duplikowania tej listy.
//
// `odbior_osobisty` NIE MA kuriera i to jest jego cała treść — patrz oms/kurierzy/index.js.
// Metoda istnieje po to, żeby sprzedaż na miejscu dało się odróżnić od wysyłkowej,
// a nie żeby cokolwiek nadawać.
// ⚠️ ROZDZIELENIE DOSTAWY I POBRANIA. Dawniej
// „za pobraniem" bylo OSOBNA METODA WYSYLKI (`dpd_pobranie`) i dzialalo, dopoki kurier
// byl jeden. Przy dwoch lista podwaja sie (`inpost_kurier`, `inpost_kurier_pobranie`,
// `inpost_paczkomat`, `inpost_paczkomat_pobranie`), przy Allegro rozjezdza sie zupelnie.
//
// Pobranie jest CECHA PLATNOSCI, nie sposobem dostawy — widac to w trzech niezaleznych
// miejscach: DPD przyjmuje je jako atrybut paczki (<cod>), a nie inna usluge; ekran
// zakladania zamowienia pyta o dostawe i platnosc osobno; a ta sama fizyczna dostawa
// („Kurier DPD") wystepuje w sklepie raz jako `flexible_shipping`, raz jako `local_pickup`
// WYLACZNIE dlatego, ze rozni sie platnoscia.
//
// Dlatego sa teraz DWIE niezalezne wartosci: RODZAJ DOSTAWY (ta lista) i `pobranie` (0/1,
// kolumna obok). Dolozenie kuriera to jeden wpis w rejestrze `moduly-kurierow.ts`, nie dwa.
//
// `inpost_paczkomat` jest tu WYŁĄCZNIE rodzajem
// dostawy — pobranie paczkomatowe jest flaga obok, dokladnie jak przy DPD, a nie osobna
// nazwa. Kuriera InPost na umowie NIE MA (rozpoznanie ShipX: carriers to `inpost_locker`
// i `inpost_letter`), wiec nie ma go tez na tej liscie: metoda, ktorej panel nie umie
// nadac, bylaby obietnica bez pokrycia.
//
// ⚠️ METODY ALLEGRO. Są tu, żeby panel umiał je NAZWAĆ i po nich filtrować. Żadna nie ma kuriera
// na WŁASNEJ umowie w rejestrze `moduly-kurierow.ts` (`kurierDlaMetody`, opis w oms/kurierzy/index.js):
// cztery (`allegro_dpd`, `allegro_punkt`, `allegro_kurier`, `allegro_inne`) nadaje „Wysyłam z Allegro”
// (kurier `allegro_wza`), a `allegro_paczkomat` panel przepina na nasz InPost przez `NADAJEMY_SAMI`
// (domena/kurier-nadania.js). Nadanie paczki opłaconej u Allegro własnym kurierem znaczyłoby DRUGĄ,
// płatną przesyłkę do tego samego klienta — i tego nie da się cofnąć. Brak takiego kuriera w rejestrze
// JEST tu mechanizmem odmowy, dokładnie jak przy `odbior_osobisty`; słownik identyfikatorów siedzi
// w domena/allegro-dostawa.js.
//
// `allegro_inne` NIE JEST tym samym, co `nieznana`. „Nieznana" znaczy „metoda DO WYJASNIENIA,
// popraw ja na karcie"; `allegro_inne` znaczy „Allegro dolozylo usluge, ktorej jeszcze nie
// nazwalismy" — i nie ma z tym roboty na karcie, bo nadaje je „Wysyłam z Allegro”.
//
// Na początku metody kurierów na WŁASNEJ umowie, czytane z rejestru;
// za nimi stala lista metod kanalu bez wlasnego kuriera (odbior osobisty i metody Allegro).
const METODY_KANALU = [
  'odbior_osobisty',
  'allegro_dpd',
  'allegro_paczkomat',
  'allegro_punkt',
  'allegro_kurier',
  'allegro_inne',
];

/**
 * Metody wysylki dla podanego rejestru kurierow (domyslnie produkcyjnego).
 * @param {import('./moduly-kurierow.ts').RejestrKurierow} [rejestr]
 * @returns {string[]}
 */
export function metodyWysylki(rejestr = MODULY_KURIEROW) {
  return [...metodyNaUmowie('wlasna', rejestr).map((m) => m.klucz), ...METODY_KANALU];
}
export const METODY_WYSYLKI = metodyWysylki();

/**
 * Czy zamowienie przyszlo KANALEM Allegro — po kolumnie `zamowienia.sklep`, nie po metodzie.
 *
 * ⚠️ TO JEST DYSKRYMINATOR ODMOWY NADANIA i musi nim byc wlasnie `sklep`, a nie
 * `metoda_wysylki`. Metoda jest EDYTOWALNA z karty zamowienia (wysylka_reczna_json), wiec
 * odmowa kluczowana metoda ma furtke: operator przestawia zamowienie z Allegro na `dpd`
 * i panel nadaje mu DRUGA, platna paczke do klienta, ktory dostal juz swoja z Allegro.
 * Kolumna `sklep` jest trwala — ustawia ja poller kanalu przy zapisie i nic z panelu jej
 * nie zmienia (nie ma jej na liscie pol zadnego formularza).
 *
 * Klucze kanałów (np. `allegro_a`, `allegro_b`) pochodzą z pliku (`OMS_KANALY`) albo z Ustawień (tabela
 * `kanaly_sprzedazy`; kanał dodany w panelu dostaje klucz `allegro_<id>`).
 * Sprawdzamy PREFIKS, a nie liste: dolozenie trzeciego konta Allegro to jeden wpis tam
 * i nic tutaj. Podkreslnik w prefiksie jest istotny — sklep o kluczu „allegrowy" nie jest
 * kanalem Allegro (ta sama pulapka, co przy metodach w masowe.js).
 *
 * Klucz kanalu z pliku jest dowolny (`OMS_KANALY`), a demo ma `allegro` i `allegro-outlet`.
 * Dlatego DRUGA galaz: klucz kanalu o `typ: 'allegro'` z konfiguracji. Zbior ustawia modul kanalow
 * raz przy budowie aplikacji (`ustawKanalyAllegro`); bez niego (testy domeny, skrypty) zostaje sam
 * prefiks. Prefiks WYGRYWA: sklep `allegro_x` z `typ: 'woo'` dalej jest brany za Allegro
 * (bezpiecznik kanałów, moduly/zdrowie/bezpiecznik-kanalow.ts, alarmuje o takim kluczu).
 */
import { umiejetnosciZamowienia } from './moduly-kanalow.ts';
import { MODULY_KURIEROW, metodyNaUmowie, metodaKuriera, metodyKurierow } from './moduly-kurierow.ts';
import { odczytajKwotePobrania } from './pobranie-nadania.js';
export { ustawKanalyAllegro, kanalyAllegro, czyKanalAllegro } from './moduly-kanalow.ts';

// Nazwy metod DLA CZLOWIEKA — jedno zrodlo dla kolumny „Dostawa" w tabeli, pola wyboru
// w filtrach i chipa aktywnego filtra. Wpisane osobno w kazdym z tych miejsc rozjechalyby
// sie przy pierwszej zmianie nazwy, a filtr „DPD (pobranie)" pokazywalby wtedy wiersze
// opisane inaczej niz wybrana pozycja listy. 'nieznana' JEST tu, bo to realna wartosc
// kolumny (metoda, ktorej panel nie rozpoznal), a nie brak danych.
//
// Nazwy metod KURIERÓW („Kurier DPD” i brzmienie
// metod Allegro, razem z powodami) stoja w rejestrze `moduly-kurierow.ts` (`metoda.etykieta`).
// Tu zostaja tylko metody kanalu bez kuriera. Metoda bez etykiety = wyjatek przy imporcie.
const ETYKIETY_KANALU = {
  odbior_osobisty: 'Odbiór osobisty',
  // Paczkomat z Allegro nadajemy sami naszym InPostem (`NADAJEMY_SAMI` w kurier-nadania.js),
  // wiec nie jest metoda zadnego kuriera; brzmienie z rodziny „Allegro …" jak metody WzA.
  allegro_paczkomat: 'Allegro Paczkomat InPost',
};

/**
 * Etykiety metod wysylki dla podanego rejestru kurierow (domyslnie produkcyjnego) + `nieznana`.
 * @param {import('./moduly-kurierow.ts').RejestrKurierow} [rejestr]
 * @returns {Record<string, string>}
 */
export function etykietyWysylki(rejestr = MODULY_KURIEROW) {
  /** @type {Record<string, string>} */
  const wynik = {};
  for (const m of metodyWysylki(rejestr)) {
    const etykieta = metodaKuriera(m, rejestr)?.etykieta ?? ETYKIETY_KANALU[m];
    if (!etykieta) throw new Error(`Metoda wysylki ${m} nie ma etykiety`);
    wynik[m] = etykieta;
  }
  // Metoda kuriera spoza METODY_WYSYLKI (Przesyłki Erli — wybiera ją droga nadania ERLI,
  // nie operator ani filtr) też ma nazwę dla człowieka, z rejestru — ekran nadania i karta mówią jednym brzmieniem.
  for (const m of metodyKurierow(rejestr)) wynik[m.klucz] ??= m.etykieta;
  wynik.nieznana = 'Nieznana metoda';
  return wynik;
}
export const ETYKIETY_WYSYLKI = etykietyWysylki();

/**
 * Nazwa dostawy DLA CZLOWIEKA, razem z dopiskiem o pobraniu.
 *
 * Skladana TUTAJ, a nie w kazdym widoku osobno: lista, karta, ekran nadania i pozycje
 * filtra maja mowic o tej samej przesylce tak samo. Wczesniej „DPD (pobranie)" bylo
 * osobna WARTOSCIA kolumny, wiec skladac nie bylo czego — po rozdzieleniu dostawy
 * i pobrania trzeba to robic w jednym miejscu, inaczej polowa ekranow zgubi informacje,
 * ze kurier ma cos zainkasowac.
 */
export function etykietaWysylki(metoda, czyPobranie, nazwaDokladna = null) {
  // Metoda kuriera spoza metod zamówienia (Przesyłki Erli wybiera droga kanału, nie operator)
  // też ma nazwę z rejestru — inaczej ekran nadania pokazywał klucz `erli_przesylki`.
  const nazwa = String(nazwaDokladna ?? '').trim() || ETYKIETY_WYSYLKI[metoda] || metoda;
  if (!czyPobranie) return nazwa;
  // ⚠️⚠️ NAZWA ALLEGRO DLA POBRANIA JUŻ MÓWI „pobranie” („Allegro Kurier DPD pobranie (AD)”).
  // Bezwarunkowy dopisek dawalby „…pobranie (pobranie)"
  // na karcie, w mailu do klienta i na specyfikacji drukowanej do paczki.
  if (/pobrani/i.test(nazwa)) return nazwa;
  return `${nazwa} (pobranie)`;
}

/**
 * NAZWA DOSTAWY DLA CALEGO ZAMOWIENIA — jedno wejscie dla listy, karty, maila i specyfikacji.
 *
 * Istnieje po to, zeby regula „kiedy nazwa od Allegro jest jeszcze prawdziwa" nie musiala byc
 * powtorzona w siedmiu widokach. Rozjazd tych kopii znaczylby nazwe uslugi na karcie i inna
 * w mailu, ktory dostaje klient.
 *
 * ⚠️⚠️ RECZNA ZMIANA METODY ALBO POBRANIA UNIEWAZNIA NAZWE OD ALLEGRO. `metoda_wysylki_nazwa`
 * opisuje wybor KUPUJACEGO; gdy operator poprawil metode na karcie, powiedzial „paczka jedzie
 * inaczej, niz mowi kanal" — a tamta nazwa pokazana obok poprawionej metody klamalaby o tym,
 * dokad paczka jedzie, dokladnie tam, gdzie operator sprawdza, czy trafil dobrze. To ta sama
 * zasada, co przy `punktOdbioruOpis`: opis nalezy do wartosci, z ktora przyszedl.
 *
 * ⚠️ ALE NIE UZYWAMY TU `metodaZmienionaRecznie` — i to nie jest niedopatrzenie. Tamten
 * predykat laczy trzy rzeczy (metoda, pobranie, PUNKT ODBIORU), a poprawka samego punktu to
 * nadal TA SAMA USLUGA: nazwa metody zostaje prawdziwa. Szerszy warunek gubilby nazwe przy
 * najczestszej korekcie, jaka robi operator.
 */
export function nazwaDostawy(z) {
  return etykietaWysylki(metodaWysylki(z), czyPobranie(z), nazwaAllegroAktualna(z));
}

/**
 * Nazwa od Allegro, JEŚLI jest jeszcze prawdziwa — albo `null`, gdy ręczna zmiana metody
 * lub pobrania ją unieważniła. Cała reguła z akapitu wyżej stoi TUTAJ, w jednym miejscu,
 * bo ma dwóch czytelników: `nazwaDostawy` (kolumna „Dostawa", karta, mail, specyfikacja)
 * i `uslugaDostawy` (rozkład przewoźników w zakładce STATYSTYKI). Druga kopia tego warunku
 * rozjechałaby się przy pierwszej zmianie — a rozjazd tych dwóch wyglądałby dokładnie jak
 * wada opisana niżej przy `uslugaDostawy`.
 */
function nazwaAllegroAktualna(z) {
  const nadpisane = metodaWysylki(z) !== metodaZeSklepu(z) || czyPobranie(z) !== pobranieZeSklepu(z);
  return nadpisane ? null : (z?.metoda_wysylki_nazwa ?? null);
}

/**
 * NAZWA USŁUGI DOSTAWY BEZ DOPISKU O POBRANIU — dla rozkładu przewoźników.
 *
 * ⚠️⚠️ POWSTAŁA Z WADY WAŻNEJ. Zakładka STATYSTYKI wołała
 * `etykietaWysylki(z.metoda_wysylki, false, z.metoda_wysylki_nazwa)` na SUROWYCH kolumnach,
 * więc omijała obie ręczne poprawki: zamówienie przychodzące jako `inpost_paczkomat`
 * i poprawione na karcie na `dpd` pokazywało się na liście jako „Kurier DPD", a w statystyce
 * liczyło się jako „InPost Paczkomat". Dwa ekrany o tej samej paczce mówiły co innego.
 *
 * ⚠️ `czyPobranie = false` JEST TU TREŚCIĄ, nie skrótem, i dlatego ta funkcja istnieje osobno
 * od `nazwaDostawy`: pobranie NIE ROZDZIELA usługi na dwa wiersze rozkładu („Kurier DPD"
 * i „Kurier DPD (pobranie)" nie są dwiema usługami tego samego przewoźnika). Pobranie jest
 * cechą PŁATNOŚCI i liczy się w sekcji płatności. To świadoma
 * decyzja z własnym testem — a nazwa od Allegro unieważnia się przy zmianie pobrania TAK SAMO,
 * bo opisuje wybór kupującego, nie sposób liczenia.
 */
/**
 * ⚠️⚠️ DOPISEK „pobranie" SCHODZI Z NAZWY USŁUGI — ale WYŁĄCZNIE w rozkładzie statystyk.
 *
 * Reguła: „Allegro Kurier DPD pobranie” liczy się razem z „Allegro Kurier DPD”, tak samo
 * „Allegro Paczkomaty InPost pobranie”. Allegro sprzedaje pobranie jako OSOBNĄ USŁUGĘ
 * o własnej nazwie, więc bez tego te same paczki tego samego kuriera stałyby w rozkładzie
 * jako dwie pozycje.
 *
 * To DRUGA droga rozdzielenia usługi, niezależna od flagi `pobranie` (tę zdejmuje już
 * `czyPobranie = false` niżej): nasze własne DPD za pobraniem ma `metoda_wysylki_nazwa`
 * puste i scala się przez etykietę kubełka, a Allegro niesie dopisek w samej nazwie.
 *
 * ⚠️ OBCINAMY TYLKO DOPISEK NA KOŃCU — wymagane `\s+` przed słowem. Nazwa, w której
 * „pobranie" jest TREŚCIĄ usługi (hipotetyczne „Pobranie kurierem po Polsce"), zostaje
 * nietknięta; bez tego warunku zniknęłaby cała. Przyrostek po słowie też schodzi, bo
 * spotykany wariant brzmi „Allegro Kurier DPD pobranie (AD)" — Allegro dokłada
 * takie ogonki bez pytania nas o zdanie.
 *
 * ⛔ `nazwaDostawy` (kolumna „Dostawa", karta, mail, specyfikacja) tego NIE robi i nie ma
 * robić: tam operator musi widzieć, że kurier ma coś zainkasować.
 */
const bezDopiskuPobrania = (nazwa) => {
  const obciete = String(nazwa ?? '')
    .replace(/\s+pobrani\w*\b.*$/i, '')
    .trim();
  return obciete || nazwa;
};

export function uslugaDostawy(z) {
  return etykietaWysylki(metodaWysylki(z), false, bezDopiskuPobrania(nazwaAllegroAktualna(z)));
}

// Decyduje instance_id z konfiguracji sklepu, NIE tytul metody. Tytul to tekst,
// ktory da sie zmienic jednym klikiem w wp-adminie; instance_id nie.
//
// Mapa idzie OD instance_id DO nazwy metody (a nie odwrotnie), bo jeden fizyczny
// kurier moze miec wiele instancji w tej samej strefie Woo — np. "Kurier DPD" (platny)
// i "Darmowa dostawa (DPD)" (nad progiem 199 zl) to DWIE instancje tego samego DPD.
// Mapa metoda -> instance pozwalalaby przypisac tylko jedna instancje na metode i nie
// umialaby wyrazic tego splotu; mapa instance -> metoda pozwala wielu instancjom
// wskazywac na tego samego kuriera.
export function rozpoznajMetodeWysylki(zamowienie, mapa) {
  const linie = zamowienie?.shipping_lines;
  if (!Array.isArray(linie) || linie.length === 0) return 'nieznana';
  // Patrzymy WYŁĄCZNIE na linię[0]: zakładamy jedną metodę wysyłki na zamówienie.
  // Sklep, ktory dopusci kilka linii wysylki w jednym zamowieniu, wymaga przemyslenia tego od nowa.
  const id = Number(linie[0].instance_id);
  if (!Number.isFinite(id)) return 'nieznana';
  return mapa?.[id] ?? 'nieznana';
}

// ---------------------------------------------------------------------------------
// RECZNE NADPISANIE METODY WYSYLKI (kolumna `zamowienia.wysylka_reczna_json`)
//
// ⚠️ TO NIE JEST TO SAMO CO `dostawa_reczna_json`. Tamta kolumna trzyma poprawiony ADRES
// odbiorcy (domena/dane-reczne.js); ta trzyma METODE i kwote pobrania. Rozdzielone
// CELOWO: „Przywroc dane ze sklepu" przy adresie nie ma prawa po cichu cofac decyzji
// o pobraniu, a zapis adresu (ktory podmienia CALY JSON) skasowalby metode przy kazdym
// kliknieciu „Zapisz dane do wysylki".
//
// ⚠️ METODA I KWOTA LEZA W JEDNEJ WARTOSCI, i to jest niezmiennik, nie wygoda: nie da sie
// zapisac pobrania bez kwoty ani kwoty bez metody, bo obie sa jednym obiektem. Ta sama
// zasada, co przy `oplacone_at` + `oplacone_recznie` i przy `zwrot_at` + `zwrot_powod`.
//
// Ochrona przed pollerem: kolumny NIE MA na liscie pol w UPDATE zapiszZamowienie
// (oms/db/zamowienia.js) — i to jest cała jej ochrona, dokładnie jak przy danych klienta.
// ---------------------------------------------------------------------------------

// Wszystkie funkcje ponizej sa IDEMPOTENTNE — wolno je wywolac na surowym wierszu z bazy
// I na wierszu przepuszczonym przez zLinii, gdzie `metoda_wysylki` jest juz wartoscia
// EFEKTYWNA, a sklepowa lezy w `metoda_wysylki_sklep`. Bez tego oznaczenie „zmienione
// recznie" porownywaloby wartosc efektywna z nia sama i nigdy by sie nie pokazalo.
const zeSklepu = (z, pole) => (z && Object.hasOwn(z, `${pole}_sklep`) ? z[`${pole}_sklep`] : z?.[pole]);

export const metodaZeSklepu = (z) => zeSklepu(z, 'metoda_wysylki') ?? 'nieznana';
export const kwotaPobraniaZeSklepu = (z) => zeSklepu(z, 'kwota_pobrania') ?? null;

// Uszkodzony JSON (reczny UPDATE w pliku SQLite, przerwany zapis) NIE MOZE wywalic karty —
// wtedy po prostu rzadzi sklep, bo to jedyny bezpieczny domyslny stan. Nadpisanie z metoda
// spoza listy panelu jest smieciem, a nie decyzja: przepuszczenie go daloby `wybierzKuriera`
// metode, ktorej nie zna, a widok — napis, ktorego nikt nie potrafi obsluzyc.
function odczytajNadpisanie(surowy) {
  if (!surowy) return null;
  try {
    const o = JSON.parse(surowy);
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    return METODY_WYSYLKI.includes(o.metoda) ? o : null;
  } catch {
    return null;
  }
}

/** Czy w bazie w ogole lezy nadpisanie — steruje przyciskiem „Przywroc metode ze sklepu". */
export const saNadpisanieWysylki = (z) => odczytajNadpisanie(z?.wysylka_reczna_json) != null;

/**
 * Samo nadpisanie (`{ metoda, kwota_pobrania }`) albo `null`.
 *
 * Potrzebne w JEDNYM miejscu: `przeliczKwoteRecznego` odswieza kwote pobrania takze wtedy,
 * gdy pobranie zostalo wlaczone z karty i siedzi w nadpisaniu, a nie w kolumnie. Idzie
 * przez TA SAMA walidacje, co reszta modulu — smiec w kolumnie ma dalej znaczyc „rzadzi
 * sklep", a nie „przepisz smiec z powrotem".
 */
export const nadpisanieWysylki = (z) => odczytajNadpisanie(z?.wysylka_reczna_json);

/**
 * Czy zamowienie jedzie ZA POBRANIEM — wartosc efektywna (nadpisanie wygrywa z kolumna).
 *
 * ⚠️ Osobna od rodzaju dostawy. Wcześniej odpowiedź brzmiała
 * „metoda === dpd_pobranie" i byla rozsiana po dwunastu plikach; teraz jest jedna
 * i kazdy, kto pyta o pieniadze do zainkasowania, pyta wlasnie tutaj.
 */
export function czyPobranie(z) {
  const nadpisanie = odczytajNadpisanie(z?.wysylka_reczna_json);
  if (nadpisanie) return Boolean(nadpisanie.pobranie);
  return Boolean(pobranieZeSklepu(z));
}

export const pobranieZeSklepu = (z) => Boolean(zeSklepu(z, 'pobranie'));

/** Metoda wysylki, ktora panel uwaza za prawdziwa. */
export function metodaWysylki(z) {
  return odczytajNadpisanie(z?.wysylka_reczna_json)?.metoda ?? metodaZeSklepu(z);
}

// Metody bez konkretnej nazwy usługi — przycisk nadania zostaje wtedy bez dopisku.
const BEZ_NAZWY_NA_PRZYCISKU = new Set(['nieznana', 'allegro_inne']);

/** Nazwa metody na przycisku nadania: bez dopisku o pobraniu (przycisk dokleja go sam). */
export function metodaNaPrzycisku(z) {
  const metoda = metodaWysylki(z);
  if (BEZ_NAZWY_NA_PRZYCISKU.has(metoda)) return '';
  return etykietaWysylki(metoda, false);
}

/**
 * Kwota pobrania, ktora panel uwaza za prawdziwa.
 *
 * ⚠️ TO SA PIENIADZE. Kwota istnieje WYLACZNIE przy metodzie „za pobraniem" — i wlasnie ten
 * warunek jest cala tresc tej funkcji. Zamowienie zlozone jako pobranie ma kwote w kolumnie
 * ze sklepu; przelaczenie go recznie na zwykla wysylke (klient dokonal przedplaty) MUSI te
 * kwote przestac uwzgledniac, inaczej kurier zainkasowalby ja od klienta DRUGI RAZ.
 * Zwracamy null, a nie '0.00': oms/kurierzy/dpd.js rozroznia „brak pobrania" (nie ma <cod>)
 * od kwoty niemozliwej do odczytania (odmowa) i to rozroznienie musi zostac.
 */
export function kwotaPobrania(z) {
  if (!czyPobranie(z)) return null;
  const nadpisanie = odczytajNadpisanie(z?.wysylka_reczna_json);
  return nadpisanie ? (nadpisanie.kwota_pobrania ?? null) : kwotaPobraniaZeSklepu(z);
}

// ---------------------------------------------------------------------------------
// PUNKT ODBIORU (kod paczkomatu InPost + opis lokalizacji)
//
// Kod przychodzi ze sklepu w `meta_data` zamowienia (`_parcel_machine_id`, np. „WRO10B")
// i lezy we WLASNEJ kolumnie `zamowienia.punkt_odbioru` — bo to fakt sklepu, ktory poller
// ma odswiezac. Reczna korekta idzie tam, gdzie wszystkie korekty wysylki: do
// `wysylka_reczna_json`, obok metody i pobrania. Powód jest ten sam co zawsze: poller
// nadpisuje dane sklepu przy każdej synchronizacji, więc poprawka wpisana wprost do kolumny
// znikałaby przy najbliższej (reguła: dane ręczne obok danych sklepu).
//
// Korekta jest potrzebna z zycia: klient bywa, ze poda kod paczkomatu w uwagach zamiast
// wybrac go w checkoucie — wtedy w kolumnie nie ma nic, a nadac trzeba.
// ---------------------------------------------------------------------------------

export const punktOdbioruZeSklepu = (z) => zeSklepu(z, 'punkt_odbioru') ?? null;
export const punktOdbioruOpisZeSklepu = (z) => zeSklepu(z, 'punkt_odbioru_opis') ?? null;

/**
 * Kod paczkomatu, ktory panel uwaza za prawdziwy — nadpisanie WYGRYWA ze sklepem.
 *
 * ⚠️ Inaczej niz przy kwocie pobrania: tam obecnosc nadpisania KASUJE wartosc sklepowa
 * (brak klucza = „ma nie byc pobrania"), a tutaj brak klucza znaczy „czlowiek o punkcie
 * nie decydowal". Roznica jest celowa i wynika ze stawki. Kwota to decyzja o pieniadzach,
 * ktore ma zainkasowac kurier — przemilczana musi znaczyc zero. Kod paczkomatu to ADRES
 * przesylki: zgubiony przy zwyklym przelaczeniu pobrania zostawilby zamowienie, ktorego
 * nie da sie nadac, mimo ze sklep od poczatku wiedzial, dokad ma jechac.
 */
export function punktOdbioru(z) {
  return odczytajNadpisanie(z?.wysylka_reczna_json)?.punkt_odbioru ?? punktOdbioruZeSklepu(z);
}

/**
 * Opis lokalizacji paczkomatu („Przy Centrum Handlowyn Borek") — sam tekst dla czlowieka.
 *
 * ⚠️ Opis NALEZY DO KODU, z ktorym przyszedl. Gdy czlowiek poprawil kod, opis ze sklepu
 * opisuje INNY paczkomat — pokazany obok poprawionego kodu klamalby o tym, dokad jedzie
 * paczka, i to w miejscu, w ktorym operator wlasnie sprawdza, czy trafil dobrze. Wlasny
 * opis wpisany razem z korekta wygrywa; bez niego wolimy nie powiedziec nic.
 */
export function punktOdbioruOpis(z) {
  const nadpisanie = odczytajNadpisanie(z?.wysylka_reczna_json);
  if (nadpisanie?.punkt_odbioru_opis) return nadpisanie.punkt_odbioru_opis;
  if (punktOdbioru(z) !== punktOdbioruZeSklepu(z)) return null;
  return punktOdbioruOpisZeSklepu(z);
}

/**
 * Czy wysylka ODBIEGA od sklepu — to ona dostaje na karcie oznaczenie „zmienione recznie".
 * Liczone z porownania wartosci, nie z samej obecnosci nadpisania: gdy sklep dogoni reczna
 * decyzje, nie ma juz czego oznaczac (ta sama zasada, co przy danych klienta).
 *
 * ⚠️ POROWNUJE TRZY WARTOSCI — dostawe, pobranie I punkt odbioru. Sama metoda nie wystarcza,
 * bo najczestsza reczna korekta („ten sam DPD, ale za pobraniem") metody w ogole nie rusza:
 * karta pokazywalaby wtedy wlaczone inkaso bez ani slowa o tym, ze zdecydowal o nim czlowiek,
 * a przycisk „Przywroc metode ze sklepu" wygladalby na niepotrzebny. Poprawiony kod
 * paczkomatu jest dokladnie tym samym przypadkiem: metoda zostaje `inpost_paczkomat`,
 * a paczka jedzie gdzie indziej, niz mowi sklep.
 */
export const metodaZmienionaRecznie = (z) =>
  metodaWysylki(z) !== metodaZeSklepu(z) ||
  czyPobranie(z) !== pobranieZeSklepu(z) ||
  punktOdbioru(z) !== punktOdbioruZeSklepu(z);

/**
 * Bramka na pieniadze: co wolno zapisac jako nadpisanie metody.
 * Zwraca `{ nadpisanie, blad }` — dokladnie jak parsujPaczke i parsujAdresOdbiorcy,
 * bo to ta sama klasa sprawy: bledny formularz, a nie awaria czegokolwiek.
 *
 * ⚠️ TRZY ARGUMENTY, bo pobranie przestało być nazwą metody. Formularz na
 * karcie oddaje teraz dwie niezalezne decyzje — dostawe i pobranie — i obie musza przejsc
 * przez TE SAMA bramke. Zgadywanie pobrania z nazwy metody (`metoda === 'dpd_pobranie'`)
 * przy drugim kurierze przepuscilo by `inpost_kurier` jako „bez pobrania" i paczka
 * pojechalaby bez inkasa.
 *
 * Pobranie i kwota lezą w JEDNYM obiekcie razem z metoda — patrz niezmiennik opisany
 * wyzej: nie da sie zapisac pobrania bez kwoty ani kwoty bez decyzji o pobraniu.
 *
 * ⚠️ CZWARTY ARGUMENT: kod punktu odbioru. Jest OPCJONALNY
 * i zapisuje sie DOKLADNIE tak, jak kwota pobrania — wylacznie przy metodzie, ktora go
 * w ogole ma. Kod zostawiony przy przelaczeniu na DPD bylby smieciem udajacym adres.
 *
 * ⚠️ PIĄTY ARGUMENT: CAŁE ZAMÓWIENIE, po to i tylko po to, żeby
 * bramka znala KANAL. Bez niego funkcja widzi wylacznie nazwe metody, a nazwa metody jest
 * tym, co ten formularz wlasnie zmienia — rozstrzyga umiejętność kanału. Argument jest
 * OPCJONALNY (wywolanie bez niego zachowuje sie jak dotad), bo nie kazdy wolajacy ma
 * zamowienie pod reka; jedyny dzisiejszy wolajacy — trasa karty — ma je i podaje.
 */
export function sprawdzZmianeMetody(metoda, czyPobranieWybrane, surowaKwota, surowyPunkt, zamowienie) {
  if (!METODY_WYSYLKI.includes(metoda)) {
    return { nadpisanie: null, blad: `Metoda „${metoda}” nie jest obsługiwana w tym panelu.` };
  }
  // ⚠️ NIEODWRACALNE PIENIADZE. Paczke zamowienia z Allegro nadaje SPRZEDAWCA W PANELU
  // ALLEGRO, na umowie Allegro — panel jej nie nada i nie ma nadawac. Przestawienie metody
  // na dostawe, ktora panel UMIE nadac, jest wiec jedyna droga do drugiej, platnej przesylki
  // do klienta, ktory swoja juz dostal; `podzielDoNadania` czyta wartosc EFEKTYWNA, wiec
  // takie zamowienie poszloby hurtem, bez ani jednego pytania.
  //
  // Odmawiamy KAŻDEJ metody spoza kanału, a nie tylko tych z kurierem w rejestrze
  // (`kurierDlaMetody`). Warunek „które panel umie nadać” trzeba by trzymać w zgodzie
  // z rejestrem, a pierwszy dołożony kurier (np. inpost_kurier) otworzyłby tę furtkę
  // z powrotem — po cichu. Poprawka
  // metody W OBREBIE kanalu (allegro_inne → allegro_paczkomat) zostaje mozliwa, bo to jest
  // jedyna reczna korekta, ktora przy tym kanale ma sens.
  if (umiejetnosciZamowienia(zamowienie).wysylkaPlatformy && !metoda.startsWith('allegro_')) {
    return {
      nadpisanie: null,
      blad:
        'To zamówienie przyszło z Allegro — paczki tego kanału nadajesz w Allegro, więc panel nie ' +
        'pozwala przestawić go na dostawę, którą sam nadaje (poszłaby DRUGA, płatna paczka do klienta, ' +
        'który już dostał swoją). Metodę wolno poprawić tylko w obrębie metod Allegro.',
    };
  }
  // ⚠️ Odbior osobisty z pobraniem to sprzecznosc, nie wariant: inkasuje KURIER, a przy
  // odbiorze na miejscu kuriera nie ma (ta sama odmowa, co przy zakladaniu zamowienia —
  // domena/nowe-zamowienie.js). Wczesniej byla niewyrazalna, bo „odbior_osobisty" i
  // „dpd_pobranie" byly jedna wartoscia; po rozdzieleniu da sie ja kliknac, wiec musi
  // dostac odmowe TUTAJ.
  if (czyPobranieWybrane && metoda === 'odbior_osobisty') {
    return {
      nadpisanie: null,
      blad:
        'Odbiór osobisty i pobranie wykluczają się — pobranie inkasuje kurier, a przy odbiorze ' +
        'osobistym kuriera nie ma.',
    };
  }
  // Kod paczkomatu doklejamy do KAZDEGO wariantu ponizej — i tylko przy metodzie, ktora
  // punkt odbioru w ogole ma. Wielkie litery, bo tak wygladaja kody InPostu na etykietach
  // i w API („wro10b" przepisane z uwag klienta zostaloby odrzucone przez ShipX); to ta
  // sama rodzina normalizacji, co telefon bez `+48` (domena/telefon.js).
  const punkt = metodaKuriera(metoda)?.punktOdbioru
    ? String(surowyPunkt ?? '')
        .trim()
        .toUpperCase()
    : '';
  const zPunktem = (o) => (punkt ? { ...o, punkt_odbioru: punkt } : o);

  // Zwykla wysylka NIE ZAPISUJE kwoty w ogole — nie „zapisuje zero". Klucza po prostu nie
  // ma, wiec nie istnieje stan „przedplata z kwota pobrania czekajaca w tle". `pobranie: 0`
  // zapisujemy JAWNIE, bo to decyzja („ma NIE byc pobrania"), ktora musi przebic kolumne
  // ze sklepu — brak klucza czytaloby sie tak samo, ale w logu i w pliku bazy nie widac
  // by bylo, ze ktos ja swiadomie podjal.
  if (!czyPobranieWybrane) return { nadpisanie: zPunktem({ metoda, pobranie: 0 }), blad: null };

  const przycieta = String(surowaKwota ?? '').trim();
  if (!przycieta) {
    return {
      nadpisanie: null,
      blad:
        'Przełączenie na pobranie wymaga podania kwoty pobrania — paczka za pobraniem bez kwoty ' +
        'to paczka, za którą kurier nic nie zainkasuje.',
    };
  }
  const odczyt = odczytajKwotePobrania(przycieta);
  // Zachowujemy dotychczasowe zdanie dla zera i kwot ujemnych.
  if (odczyt.blad && Number(przycieta.replace(',', '.')) <= 0) {
    return { nadpisanie: null, blad: 'Kwota pobrania musi być większa od zera.' };
  }
  if (odczyt.rodzaj === 'ksztalt') {
    return {
      nadpisanie: null,
      blad: `Nie umiem odczytać kwoty pobrania: „${przycieta}” (wpisz kwotę w złotych, np. 12,50).`,
    };
  }
  if (odczyt.blad) {
    return { nadpisanie: null, blad: 'Kwota pobrania musi być większa od zera.' };
  }
  return { nadpisanie: zPunktem({ metoda, pobranie: 1, kwota_pobrania: odczyt.kwota }), blad: null };
}
