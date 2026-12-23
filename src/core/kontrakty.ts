import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import type { Ekran } from '../domena/rejestr-ekranow.ts';
import type { PozycjaUstawien } from '../domena/rejestr-ustawien.ts';

export type { PozycjaUstawien } from '../domena/rejestr-ustawien.ts';

export type Srodowisko = Readonly<Record<string, string | undefined>>;

export type Migracja = {
  readonly numer: number;
  readonly nazwa: string;
  readonly wykonaj: (db: DatabaseSync) => void;
};

/** Klucz uprawnienia = dzisiejsza kolumna `uprawnienia.ekran`. `role` — kto z ISTNIEJĄCYCH kont dostaje ptaszek, gdy klucz pojawia się pierwszy raz. */
export type Uprawnienie = {
  readonly klucz: string;
  readonly etykieta: string;
  readonly role: readonly string[];
};

export type EkranModulu = Ekran & Uprawnienie;

export type KontekstLicznikaMenu = {
  readonly db: DatabaseSync;
  readonly url: string;
  readonly konto: {
    readonly id?: number;
    readonly admin: boolean;
    readonly uprawnienia: ReadonlySet<string>;
  } | null;
};

export type PozycjaMenu = {
  readonly dzial: string;
  readonly grupa?: string;
  readonly etykieta: string;
  readonly adres: string;
  readonly uprawnienie: string;
  readonly kolejnosc: number;
  readonly licznik?: (kontekst: KontekstLicznikaMenu) => number;
};

export type Zegar = {
  readonly nazwa: string;
  readonly odstepMs: number;
  readonly przebieg: () => Promise<void>;
  /** Pierwszy przebieg zaraz po starcie procesu, nie dopiero po pierwszym odstępie. */
  readonly naStarcie?: boolean;
};

export type StanZdrowia = { readonly alarmy: readonly string[]; readonly uwagi: readonly string[] };

export type KontekstModulu<K> = {
  readonly db: DatabaseSync;
  readonly konfiguracja: K;
  readonly teraz: () => Date;
  readonly log: (...tekst: string[]) => void;
  /** Usługa zbudowana przez moduł wcześniejszy w kolejności `wymaga`, albo nadpisanie z testu/demo pod kluczem `modul.nazwa`. */
  readonly usluga: <T>(modul: string, nazwa: string) => T;
};

export type ZbudowanyModul = {
  readonly trasy?: (app: FastifyInstance) => void;
  readonly zegary?: readonly Zegar[];
  readonly zdrowie?: () => StanZdrowia;
  readonly uslugi?: Readonly<Record<string, unknown>>;
};

export type ModulOms<K = unknown> = {
  readonly nazwa: string;
  readonly wersja: string;
  readonly wymaga: readonly string[];
  /** Nazwy zmiennych z kluczami integracji, blokowane podczas próby. */
  readonly kluczeIntegracji?: readonly string[];
  /** Rzuca przy złej lub brakującej konfiguracji — błąd startu zamiast cichej wartości domyślnej. */
  readonly konfiguracja: (env: Srodowisko) => K;
  readonly migracje: readonly Migracja[];
  readonly uprawnienia: readonly Uprawnienie[];
  /** Ekrany załadowanego modułu oraz role, którym domyślnie przypada ich klucz. */
  readonly ekrany?: readonly EkranModulu[];
  readonly ustawienia?: readonly PozycjaUstawien[];
  readonly menu: readonly PozycjaMenu[];
  readonly zbuduj: (ctx: KontekstModulu<K>) => ZbudowanyModul;
};

// Kanał sprzedaży — kształt wzięty z woo/adapter.js i allegro/adapter.js i services/poller.js.
export type StronaZamowien = { readonly zamowienia: readonly unknown[]; readonly stron: number };

export type KanalSprzedazy<Z = unknown> = {
  readonly pobierzStrone: (p: { od: string | null; kursor: string | null; strona: number }) => Promise<StronaZamowien>;
  readonly kursorZ: (surowe: unknown) => string | null;
  readonly zlozoneZ: (surowe: unknown) => string | null;
  readonly mapuj: (surowe: unknown) => Z;
  // Kanał z kolejką zdarzeń (ERLI) potwierdza odczyt dopiero po zapisie przebiegu w bazie.
  readonly potwierdz?: () => Promise<void>;
};

// Kurier jako moduł
export type PobranieKuriera = 'brak' | 'adapter' | 'umowa';
// adapter: umie wysłać kwotę; umowa: dodatkowo wolno wybrać przy pobraniu na paczce.
// 'adapter' awansuje do 'umowa' ustawieniem firmy (wysylka.umowa_pobrania.<kurier> = tak).
export type UmiejetnosciKuriera = {
  pobranie: PobranieKuriera;
  // Czy adapter wiezie pobranie na paczce N > 1 (zamiennik za pobraniem) z jawnej decyzji operatora.
  // Brak = nie (odmowa, neutralna — bez założenia, który kurier zostaje).
  pobranieNaDosylce?: boolean;
  nadanieAsynchroniczne: boolean;
  sledzenie: 'brak' | 'wlasne' | 'przez_przewoznika';
  etykieta: { zpl: boolean; zplPrzyNadaniu: boolean };
  // Adapter umie ponowić odrzuconą płatność przesyłki (saldo konta u kuriera) i anulować nieopłaconą przesyłkę
  // (`oplacPonownie`, `anulujNieoplacona`). Brak = nie.
  platnoscZSalda?: boolean;
};
export type MetodaKuriera = {
  klucz: string;
  etykieta: string;
  etykietaWyboru?: string;
  etykietaDrogi?: string;
  formularz: 'dpd' | 'paczkomat' | 'wza';
  punktOdbioru: boolean;
};
export type OpisKuriera = {
  klucz: string;
  nazwa: string;
  logo: string;
  idKatalogu: string;
  opisKatalogu: string;
  umowa: 'wlasna' | 'platformy';
  przewoznicy: readonly string[];
  metody: readonly MetodaKuriera[];
  umiejetnosci: UmiejetnosciKuriera;
  /** Adapter ma `pobierzEtykiete` (ponowne pobranie etykiety po nadaniu). InPost tak; DPD i WzA nie —
   *  WzA mimo `sprawdzPrzesylke`. Czyta odmowaWProbie w modul.ts wysyłki; zgodność z adapterami DPD i InPost sprawdza
   *  tests/moduly/wysylka/kurierzy-kontrakt.test.ts. */
  pobieranieEtykiety: boolean;
  kluczeEnv: readonly string[];
  konfigurator: { sciezka: string; etykieta: string; zdanie: string; kroki?: readonly KrokKonfiguratora[] };
  piaskownica: { atrapa: string; komunikat: string };
  /** false = kurier działa tylko w ramach swojego kanału (Przesyłki Erli) i nie jest osobną integracją
   *  w katalogu Ustawień. Brak pola = wpis w katalogu, gdy kurier ma metody. */
  wKatalogu?: false;
};
export type OpisPrzewoznika = {
  klucz: string;
  nazwa: string;
  logo: string;
  sledzenie: string;
  rozpoznanie: {
    kod?: readonly string[];
    carrier?: readonly string[];
    slowa?: readonly string[];
    metody?: readonly string[];
  };
};

// Kurier — kształt wzięty z kurierzy/dpd.js, inpost.js, allegro-wza.js i services/nadanie.js.
// Modele danych faktycznie przekazywanych przez nadanie.js do klientów.
export type WynikNadania = {
  readonly numerListu: string | null;
  readonly shipmentId?: string | number | null;
  readonly wTrakcieTworzenia?: boolean;
  readonly numerPrzewoznika?: string | null;
  readonly zplBladOpis?: string | null;
  readonly etykietaPdf?: Buffer | null;
  readonly etykietaZpl?: Buffer | string | null;
  readonly surowa?: string | null;
  // Kurier odrzucił płatność przesyłki (np. brak środków na koncie) — przesyłka istnieje, bez numeru listu.
  readonly platnoscOdrzucona?: Readonly<{ kod: string; at: string | null }> | null;
};

/** Blok billing/shipping odczytany z JSON kanału przez db/zamowienia.js. */
export type AdresKanalu = Readonly<{
  first_name?: string | null;
  last_name?: string | null;
  company?: string | null;
  address_1?: string | null;
  address_2?: string | null;
  postcode?: string | null;
  city?: string | null;
  country?: string | null;
  phone?: string | null;
  email?: string | null;
}>;

/** Projekcja pobierzZamowienie używana przez nadanie, adresOdbiorcy i wybór taryfy.
 * Kwoty SQLite są tekstem dziesiętnym, flagi mają 0/1; id Allegro jest tekstowe.
 * Pozostałe kolumny/pozycje zamówienia nie są wejściem kontraktu kurierskiego. */
export type ZamowienieDoWysylki = Readonly<{
  id: number;
  sklep: string;
  zrodlo_id: string | number;
  numer: string;
  metoda_wysylki: string;
  kwota_pobrania: string | null;
  pobranie: 0 | 1;
  anulowane: 0 | 1;
  punkt_odbioru: string | null;
  surowe_json: string | null;
  klient: AdresKanalu | null;
  dostawa: AdresKanalu | null;
  dostawa_reczna_json: string | null;
}>;

/** Wyjście parsujPaczke (DPD), parsujPaczkeInpost lub parsujGabarytAllegro. */
export type PaczkaKuriera = Readonly<{ waga: number }> &
  (
    | Readonly<{
        dlugosc: number;
        szerokosc: number;
        wysokosc: number;
        gabaryt?: never;
        oczekiwanyDeliveryMethodId?: never;
      }>
    | Readonly<{
        gabaryt: 'A' | 'B' | 'C';
        dlugosc?: never;
        szerokosc?: never;
        wysokosc?: never;
        oczekiwanyDeliveryMethodId?: never;
      }>
    | Readonly<{
        gabaryt: 'S' | 'M' | 'L';
        dlugosc: number;
        szerokosc: number;
        wysokosc: number;
        oczekiwanyDeliveryMethodId: string;
      }>
  );

/** Wynik adresOdbiorcy/parsujAdresOdbiorcy z poprawkami operatora. */
export type AdresOdbiorcyKuriera = Readonly<{
  nazwa: string | null;
  company?: string | null;
  ulica: string | null;
  kod: string | null;
  miasto: string | null;
  kraj: string;
  phone: string | null;
  email: string | null;
  punkt_odbioru?: string;
}>;

export type ZlecenieKuriera = Readonly<{
  zamowienie: ZamowienieDoWysylki;
  paczka: PaczkaKuriera;
  kolejnosc?: number;
  adres?: AdresOdbiorcyKuriera;
  punktOdbioru?: string | null;
  kwotaPobrania?: string | null;
  pobranieNaTejPaczce?: boolean;
  drukowac?: boolean;
}>;

export type Kurier<Z = ZlecenieKuriera> = {
  readonly nadaj: (zlecenie: Z) => Promise<WynikNadania>;
  readonly sprawdzPrzesylke?: (idPrzesylkiKuriera: string) => Promise<unknown>;
  readonly statusPrzesylki?: (numerListu: string) => Promise<unknown>;
};

// Program fakturowy — kontrakt, za którym stoi inFakt (src/integracje/programy/infakt.ts), a obok niego
// Fakturownia i TwojeFaktury. Nazwy metod = nazwy klienta inFaktu (src/oms/infakt/client.js); jedyna nowa to `przygotujNabywce`.
// Ładunek i wiersz listy mają kształt v3 inFaktu (grosze całkowite) — tłumaczy adapter programu, nie domena.
// Typy celowo luźne tam, gdzie dziś luźny jest kod (JS domeny buduje i czyta te pola bez typów): nazwane pola
// dokumentują kształt, sygnatura indeksu przepuszcza resztę.

export type OdmianaNazwy = Readonly<{ mianownik: string; dopelniacz: string; miejscownik: string; narzednik: string }>;

// Kanał sprzedaży jako moduł.
// Każda umiejętność jest obowiązkowa i stała dla platformy, nie dla konta.
export type ZapisZwrotnyKanalu = Readonly<{
  ustawStatus?: (idZrodla: string, status: string) => Promise<unknown>;
}>;

export type WynikKataloguKanalu = Readonly<{ ok: true; dane: unknown }> | Readonly<{ ok: false; powod: string }>;

/** Osobny kontrakt ofert. Ładunek przygotowuje adapter kanału, nie zapis statusu zamówienia. */
export type KatalogKanalu = Readonly<{
  odczytOfert: (filtry: Readonly<Record<string, unknown>>) => Promise<WynikKataloguKanalu>;
  wystawOferte: (idZewnetrzne: string, dane: Readonly<Record<string, unknown>>) => Promise<WynikKataloguKanalu>;
  zmienOferte: (idZewnetrzne: string, zmiany: Readonly<Record<string, unknown>>) => Promise<WynikKataloguKanalu>;
  // `externalId` = identyfikator oferty w kanale (nie sygnatura OMS-u), `price` w groszach (całkowita).
  // Allegro wymaga w każdej pozycji `commandIdIlosci`/`commandIdCeny` (UUID zapisany przez
  // wołającego przed wywołaniem); bez nich łącznik zwraca `{ok:false}`. Pola są poza typem, by nie poszerzać kontraktu.
  zmienIloscCene: (
    zmiany: readonly Readonly<{ externalId: string; stock?: number; price?: number }>[],
  ) => Promise<WynikKataloguKanalu>;
  stanOferty: (idZewnetrzne: string) => Promise<WynikKataloguKanalu>;
}>;

export type UmiejetnosciKanalu = Readonly<{
  zdarzenia: 'odpytywanie' | 'skrzynka';
  wymagaAkceptacji: boolean;
  statusZwrotny: 'brak' | 'wyslane' | 'mapa';
  numerListu: 'brak' | 'notatka' | 'przesylki';
  plikFaktury: boolean;
  wiadomosci: boolean;
  wysylkaPlatformy: boolean;
  terminWysylki: boolean;
  scalanie: boolean;
  stany: 'brak' | 'produkty' | 'oferty';
  /** Skąd OMS bierze zgłoszenia zwrotów: osobne API kanału, dane zamówienia albo nigdzie (tylko formularz). */
  zwroty: 'brak' | 'api' | 'z_zamowienia';
  /** Kanał pozwala zlecić z OMS-u zwrot pieniędzy kupującemu. */
  zwrotPieniedzy: boolean;
  /** Brak deklaracji = brak umiejętności; stany opisuje tylko rodzaj katalogu. */
  odczytOfert?: boolean;
  wystawOferte?: boolean;
  zmienOferte?: boolean;
  zmienIloscCene?: boolean;
  stanOferty?: boolean;
  /** Kanał przyjmuje cenę liczoną przez OMS (`cenaDlaKanalu`) — także dla oferty prowadzonej ręcznie. */
  cenyZOms?: boolean;
  /** Kanał pozwala OMS-owi zmienić status oferty (publikacja, zakończenie) bez dotykania treści. */
  statusZOms?: boolean;
}>;

export type RodzajPola = 'tekst' | 'adres' | 'sekret' | 'data' | 'wybor';
export type PoleKonfiguratora = Readonly<{
  id: string;
  etykieta: string;
  rodzaj: RodzajPola;
  wymagane: boolean;
  pomoc?: string;
  przyklad?: string;
  domyslna?: string;
  opcje?: readonly Readonly<{ wartosc: string; etykieta: string }>[];
}>;
export type KrokKonfiguratora = Readonly<{
  id: string;
  numer: number;
  tytul: string;
  instrukcja?: readonly string[];
  // Wybór nad instrukcją (pole formularza kroku); punkt instrukcji `punkt` ma wariant na każdą opcję.
  wybor?: Readonly<{ pole: PoleKonfiguratora; punkt: number; warianty: Readonly<Record<string, string>> }>;
  // Dokładnie jedno z formularz/widok.
  formularz?: Readonly<{ akcja: string; przycisk: string; pola: readonly PoleKonfiguratora[] }>;
  widok?: string;
}>;
export type OpisKonfiguratora = Readonly<{
  sciezka: string;
  nowy: string;
  dodaj: string;
  kroki: readonly KrokKonfiguratora[];
}>;
export type OpisKanalu = Readonly<{
  typ: string;
  nazwa: string;
  litera: string;
  komunikaty: OdmianaNazwy;
  idKatalogu: string;
  wzorzecLinku: string;
  umiejetnosci: UmiejetnosciKanalu;
  kluczeEnv: Readonly<{ sekrety: readonly string[]; wymagane: readonly string[] }>;
  konfigurator: OpisKonfiguratora;
}>;

export type ZdolnoscProgramu =
  'nieoplacone' | 'oznaczZaplacona' | 'wyslijDoKsef' | 'numeracjaWlasna' | 'statusKorekty' | 'odczytKorekty';

export type OpisProgramu = Readonly<{
  /** Wartość kolumny `program`: 'infakt'. */
  id: string;
  /** Odmiana do komunikatów: „do inFaktu”, „w inFakcie”, „z inFaktem”. */
  nazwa: OdmianaNazwy;
  /** Jak program liczy VAT dokumentu wielopozycyjnego. Strażnik przyjmuje dziś tylko 'wierszami'. */
  regulaVat: 'wierszami' | 'odSumy';
  /** DOKŁADNIE zbiór metod opcjonalnych, które program ma (strażnik: src/integracje/program-fakturowy.ts). */
  zdolnosci: readonly ZdolnoscProgramu[];
  /** Literał: program, który wysyła do KSeF przy wystawieniu, nie wchodzi (wystawienie ≠ wysyłka). */
  wystawienieWysylaDoKsef: false;
  /** Budżety czasu czuwaczy liczone z limitów programu; `zadanieMs` < PROG_ZAWIESZONEJ_FAKTURY_MS. */
  limity: Readonly<{
    zadanieMs: number;
    najdluzszaListaMs: number;
    stronaListy: number;
    sufitStron: number;
    rownolegleStron: number;
  }>;
  /** Cel diagnostyki łączności, bez sekretów. */
  adres: string;
  /** Ekran Ustawień programu: '/ustawienia/integracje/infakt'. */
  ekran: string;
  /** Program wbudowany w OMS (TwojeFaktury) — dokument jest w panelu, nie w programie zewnętrznym. */
  wbudowany?: true;
  /** WDT numerowane w serii faktur programu, bez serii WDT panelu; program bez tej flagi wymaga serii własnej (services/faktura.js i faktura-okresu.js). */
  wdtWSeriiFaktur?: boolean;
  /** Wartości v3 przyjmowane przy zapisie; brak deklaracji = tylko `delivery`. */
  sposobyPlatnosci?: readonly string[];
  /**
   * Pomiar F9B (Fakturownia): program przyjmuje `paid_date` w ładunku wystawienia i każdą datę zapłaty,
   * także sprzed daty wystawienia. Brak = data zapłaty nie wcześniejsza niż data wystawienia, bez `paid_date`
   * w ładunku (inFakt — dokumentacja `/paid.json`, niezmierzone; TwojeFaktury). Reguła: services/faktura.js.
   */
  dowolnaDataZaplaty?: true;
}>;

/** Pozycja dokumentu: `gross_price` = SUMA LINII brutto w groszach (domena/pozycje-faktury.js), VAT liczy program. */
export type PozycjaDokumentu = Readonly<{
  name: string;
  quantity: number;
  gross_price: number;
  tax_symbol: string;
  [pole: string]: unknown;
}>;

/** Ładunek `wystaw` (services/faktura.js, faktura-okresu.js). Bez `send_to_ksef` — wysyłka to osobna metoda. */
export type LadunekFaktury = Readonly<{
  client_id?: unknown;
  services: readonly PozycjaDokumentu[];
  invoice_date?: string;
  sale_date?: string;
  payment_date?: string;
  payment_method?: string;
  paid_price?: number;
  paid_date?: string;
  number?: string;
  sale_type?: string;
  sales_kind?: string;
  notes?: string;
  [pole: string]: unknown;
}>;

/** Ładunek `wystawKorekte` (zwroty/services/korekta.js): pozycje przed i po korekcie, wskazanie faktury korygowanej. */
export type LadunekKorekty = Readonly<{
  client_id?: unknown;
  corrected_invoice_number?: string;
  corrected_invoice_date?: string;
  corrected_invoice_uuid?: string;
  /** Tekst przyczyny; symbol słownika dobiera program fakturowy. */
  correction_reason?: string;
  correction_reason_symbol?: string;
  services?: readonly Readonly<Record<string, unknown>>[];
  [pole: string]: unknown;
}>;

/** Wiersz listy albo wynik `pobierzFakture` w kształcie v3 inFaktu (domena/lista-faktur.js, archiwum, paczka).
 * ⚠️ `left_to_pay` bywa nieobecne albo tekstem — patrz `stanZaplaty` w domena/lista-faktur.js; adapter innego programu
 * tłumaczy też tę pułapkę. */
export type WierszDokumentu = Readonly<{
  uuid?: string;
  number?: string;
  rodzaj?: string;
  status?: string;
  invoice_date?: string;
  sale_date?: string;
  payment_date?: string | null;
  payment_method?: string;
  paid_date?: string | null;
  ksef_number?: string | null;
  paid_price?: number | string | null;
  left_to_pay?: number | string | null;
  gross_price?: number | string | null;
  client_company_name?: string | null;
  client_nip?: string | null;
  [pole: string]: unknown;
}>;

/** Nabywca do `przygotujNabywce` = wynik `daneFaktury(z)` (domena/dane-faktury.js); faktura okresu podaje sam `nip`. */
export type NabywcaDokumentu = Readonly<{
  firma?: string | null;
  nip?: string | null;
  ulica?: string | null;
  kod?: string | null;
  miasto?: string | null;
  kraj?: string | null;
  email?: string | null;
}>;

/** Neutralny wynik odczytu zlecenia korekty; nazwy pól błędów tłumaczy klient programu. */
export type StatusKorekty = Readonly<{
  stan: 'w_toku' | 'wystawiona' | 'odrzucona' | 'nieznany';
  uuid: string | null;
  bledy: readonly Readonly<{ pole: string; komunikaty: readonly string[] }>[];
}>;

type Operacja<A extends unknown[], W> = (...a: A) => Promise<W>;

export type ProgramFakturowy = {
  readonly opis: OpisProgramu;
  readonly sprawdzPolaczenie: Operacja<[], unknown>;
  /** Pola do rozsypania w ładunku (`{ client_id }` dla inFaktu) albo `null`, gdy nabywcy nie ma i nie wolno go założyć.
   * KAŻDY błąd znaczy „dokumentu na pewno nie ma” (faza przygotowania zwalnia rezerwację). */
  readonly przygotujNabywce: (
    nabywca: NabywcaDokumentu,
    o?: Readonly<{ zalozGdyBrak?: boolean }>,
  ) => Promise<Readonly<Record<string, unknown>> | null>;
  readonly wystaw: Operacja<[ladunek: LadunekFaktury, ...reszta: unknown[]], unknown>;
  readonly wystawKorekte: Operacja<[ladunek: LadunekKorekty, ...reszta: unknown[]], unknown>;
  readonly pobierzPdf: Operacja<[id: string, ...reszta: unknown[]], Buffer>;
  readonly pobierzPdfKorekty: Operacja<[id: string, ...reszta: unknown[]], Buffer>;
  readonly pobierzFakture: Operacja<[id: string, ...reszta: unknown[]], WierszDokumentu | null>;
  readonly listaFaktur: Operacja<unknown[], readonly WierszDokumentu[]>;
  readonly listaKorekt: Operacja<unknown[], readonly WierszDokumentu[]>;
  /** Zdolność 'statusKorekty'; tylko pewna odmowa daje stan 'odrzucona'. */
  readonly statusKorekty?: Operacja<[referencja: string], StatusKorekty>;
  /** Zdolność 'odczytKorekty'; pojedynczy dokument wskazany przez status zlecenia. */
  readonly pobierzKorekte?: Operacja<[uuid: string], WierszDokumentu | null>;
  /** Zdolność 'nieoplacone'. */
  readonly listaNieoplaconych?: Operacja<unknown[], readonly WierszDokumentu[]>;
  /** Zdolność 'oznaczZaplacona'. */
  readonly oznaczZaplacona?: Operacja<[id: string, ...reszta: unknown[]], unknown>;
  /** Zdolność 'wyslijDoKsef' — jedyny wołający: moduly/faktury/services/wysylka-ksef.js. */
  readonly wyslijDokumentDoKsef?: Operacja<[id: string, ...reszta: unknown[]], unknown>;
  /** Zdolność 'numeracjaWlasna' — strażnik duplikatu własnej serii WDT. */
  readonly iluMaNumer?: Operacja<[numer: string, ...reszta: unknown[]], number>;
};
