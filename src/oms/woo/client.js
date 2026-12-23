import { transport } from '../../integracje/transport.js';
// Jedyne miejsce w OMS, ktore robi HTTP do sklepu.
import { miniaturyZeStoreApi } from '../../domena/miniatury.js';
import { bladTylkoOdczyt, bladKluczaTylkoOdczyt, czyOdmowaZapisu } from '../../domena/woo-uprawnienia.js';

// `tylkoTenSamOrigin` (sklepy z panelu) — przekierowanie na inny origin (host, port,
// https→http) przerywa żądanie PRZED wysłaniem kolejnego, więc ani odczyt nie bierze cudzej odpowiedzi,
// ani zapis 307/308 nie idzie na obcy host. Sklepy z env (bez opcji) zachowują dawne zachowanie.
export function bladInnegoOrigin(origin) {
  return Object.assign(
    new Error(`Sklep WooCommerce przekierował na inny adres (${origin}). Popraw adres sklepu w Ustawieniach.`),
    { name: 'WooInnyOrigin' },
  );
}

// ⚠️⚠️ GRANICE ZAPISU CENY I STATUSU PRODUKTU. Eksportowane, bo atrapa piaskownicy sprawdza
// dokładnie te same — rozjazd atrapy z klientem ukryłby w piaskownicy pole, które poszłoby do sklepu.
// Cena: wyłącznie cena regularna. Promocję (`sale_price`, daty promocji) OMS tylko czyta — zapis
// skasowałby albo przestawił promocję ustawioną ręcznie w sklepie. `price` liczy sam Woo.
export const POLA_CENY_WOO = Object.freeze(['id', 'regular_price']);
// Szkic ukrywa produkt przed kupującym bez kasowania; `private`, `pending` i kosz zostają w sklepie.
export const STATUSY_PRODUKTU_WOO = Object.freeze(['publish', 'draft']);

/** Identyfikator produktu/wariantu Woo: dodatnia liczba całkowita (ląduje w adresie zapytania). */
export function idProduktuWoo(id) {
  const s = String(id ?? '');
  if (!/^\d+$/.test(s) || !Number.isSafeInteger(Number(s)) || Number(s) <= 0) {
    throw new Error(`Niepoprawny identyfikator produktu Woo „${s}”`);
  }
  return s;
}

/**
 * Sprawdza CAŁĄ listę cen przed pierwszym żądaniem i oddaje pozycje zbudowane od nowa, wyłącznie
 * z pól białej listy. Cena to napis „123.45” > 0 — tak ją oddaje Woo i tak buduje ją OMS.
 */
export function pozycjeCenWoo(pozycje) {
  return pozycje.map((p) => {
    if (!p || typeof p !== 'object' || Object.keys(p).some((k) => !POLA_CENY_WOO.includes(k)))
      throw new Error('Niedozwolone pole zapisu ceny Woo — wolno tylko id i regular_price');
    idProduktuWoo(p.id);
    const cena = p.regular_price;
    if (typeof cena !== 'string' || !/^\d+\.\d{2}$/.test(cena) || !(Number(cena) > 0))
      throw new Error(`Niepoprawna cena Woo „${cena}” — oczekuję kwoty „123.45” większej od zera`);
    return { id: p.id, regular_price: cena };
  });
}

export function statusProduktuWoo(status) {
  if (!STATUSY_PRODUKTU_WOO.includes(status))
    throw new Error(`Niedozwolony status produktu Woo „${status}” — wolno tylko publish albo draft`);
  return status;
}

export function createWooClient({
  baseUrl,
  ck,
  cs,
  fetchImpl,
  http = transport({ fetchImpl }),
  tylkoTenSamOrigin = false,
  uprawnienia = 'zapis',
}) {
  const tylkoOdczyt = uprawnienia === 'odczyt';
  const auth = 'Basic ' + Buffer.from(`${ck}:${cs}`).toString('base64');
  let zapytanListy = 0;

  async function wyslij(sciezka, opcje = {}, informacje = {}) {
    const naglowki = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: auth,
      ...(opcje.headers || {}),
    };
    return zaPrzekierowaniami(`${baseUrl}/wp-json/wc/v3${sciezka}`, opcje, naglowki, informacje);
  }

  // Wspólna pętla 3xx dla REST i Store API: przy `tylkoTenSamOrigin` inny origin rzuca przed wysłaniem.
  async function zaPrzekierowaniami(adres, opcje, naglowkiStartowe, informacje = {}) {
    let url = new URL(adres);
    const origin = url.origin;
    let naglowki = naglowkiStartowe;
    let metoda = opcje.method;
    let body = opcje.body;
    for (let i = 0; i <= 10; i++) {
      const res = await http(url.href, { ...opcje, method: metoda, body, headers: naglowki, redirect: 'manual' });
      const location = res.headers?.get?.('location');
      if (![301, 302, 303, 307, 308].includes(res.status) || !location) return res;
      const nastepny = new URL(location, url);
      if (!['http:', 'https:'].includes(nastepny.protocol)) throw new Error('Niepoprawne przekierowanie');
      if (nastepny.origin !== origin) {
        if (tylkoTenSamOrigin) throw bladInnegoOrigin(nastepny.origin);
        informacje.innyOrigin = true;
        naglowki = Object.fromEntries(Object.entries(naglowki).filter(([k]) => k.toLowerCase() !== 'authorization'));
      }
      if (res.status === 303 || ([301, 302].includes(res.status) && metoda?.toUpperCase() === 'POST')) {
        metoda = 'GET';
        body = undefined;
      }
      url = nastepny;
    }
    throw new Error('Zbyt wiele przekierowań');
  }

  async function strzal(sciezka, opcje = {}) {
    let res;
    try {
      res = await wyslij(sciezka, opcje);
    } catch (e) {
      // WooKluczTylkoOdczyt rzuca transport panelu (sklepy-woo-runtime) — to nie awaria sieci, nie ponawiamy.
      if (e?.name === 'WooInnyOrigin' || e?.name === 'WooKluczTylkoOdczyt') throw e;
      throw new Error(`Sklep nieosiągalny: ${e.message}`);
    }
    let dane = null;
    try {
      dane = await res.json();
    } catch {
      dane = null;
    }
    if (czyOdmowaZapisu(res.status, dane, opcje.method)) throw bladKluczaTylkoOdczyt();
    const powod = dane?.message || 'brak powodu';
    // Komunikat NIE zawiera ck/cs — sekret nie ma prawa trafic do logu.
    if (res.status === 401) throw new Error(`Sklep odrzucił klucz REST: ${powod}`);
    if (!res.ok) {
      const blad = Object.assign(new Error(`Sklep odpowiedział ${res.status}: ${powod}`), {
        status: res.status,
        code: dane?.code,
      });
      // Przerwa podana przez sklep (np. przy 429) — wskazówka dla kolejki odesłań; tutaj nie czekamy.
      const retryAfter = res.headers?.get?.('Retry-After');
      if (/^[1-9]\d*$/.test(String(retryAfter ?? ''))) blad.retryAfterS = Number(retryAfter);
      throw blad;
    }
    return { dane, res };
  }

  async function sprawdzPolaczenie() {
    try {
      const informacje = {};
      const res = await wyslij('/orders?per_page=1', {}, informacje);
      if (informacje.innyOrigin) return { ok: false, powod: 'przekierowanie', status: res.status };
      if (res.ok) {
        let dane;
        try {
          dane = await res.json();
        } catch {
          dane = null;
        }
        return Array.isArray(dane) ? { ok: true } : { ok: false, powod: 'brak_api', status: res.status };
      }
      const powod = res.status === 401 || res.status === 403 ? 'klucze' : res.status === 404 ? 'brak_api' : 'siec';
      return { ok: false, powod, status: res.status };
    } catch (e) {
      if (e?.name === 'WooInnyOrigin') return { ok: false, powod: 'przekierowanie', status: null };
      const kod = e?.code || e?.cause?.code || '';
      // WRONG_VERSION_NUMBER = https na porcie mówiącym czystym HTTP — błąd adresu, nie certyfikatu.
      const powod =
        /CERT|TLS|SSL|VERIFY|SIGNATURE|ISSUER/i.test(kod) && !/WRONG_VERSION_NUMBER/i.test(kod)
          ? 'certyfikat'
          : /ENOTFOUND|EAI_AGAIN|ERR_INVALID_URL|WRONG_VERSION_NUMBER/i.test(kod) || (e instanceof TypeError && !kod)
            ? 'adres'
            : 'siec';
      return { ok: false, powod, status: null };
    }
  }

  const tekst = (w) => (typeof w === 'string' ? w : '');
  async function pobierzBramkiPlatnosci() {
    const { dane } = await strzal('/payment_gateways?_fields=id,title,method_title,enabled');
    if (!Array.isArray(dane)) throw new Error('Sklep zwrócił nieprawidłową listę bramek płatności');
    // Typy wymuszone: obiekt w `title` (np. z `settings`) nie przejdzie dalej, `enabled: 'yes'` to nie włączona.
    return dane
      .filter((b) => b && typeof b === 'object' && !Array.isArray(b))
      .map((b) => ({
        id: String(b.id ?? ''),
        tytul: tekst(b.title),
        nazwaWoo: tekst(b.method_title),
        wlaczona: b.enabled === true,
      }));
  }

  async function pobierzMetodyWysylki() {
    const { dane: strefy } = await strzal('/shipping/zones');
    if (!Array.isArray(strefy)) throw new Error('Sklep zwrócił nieprawidłową listę stref wysyłki');
    const wszystkie = strefy.some((s) => Number(s.id) === 0)
      ? strefy
      : [...strefy, { id: 0, name: 'Pozostałe lokalizacje' }];
    const wynik = [];
    for (const strefa of wszystkie) {
      const { dane: metody } = await strzal(`/shipping/zones/${encodeURIComponent(strefa.id)}/methods`);
      if (!Array.isArray(metody)) throw new Error('Sklep zwrócił nieprawidłową listę metod wysyłki');
      wynik.push(
        ...metody.map((m) => ({
          strefa: strefa.name,
          instanceId: m.instance_id,
          tytul: m.title,
          metodaWoo: m.method_id,
          wlaczona: m.enabled,
        })),
      );
    }
    return wynik;
  }

  async function pobierzZamowienia({ modifiedAfter = null, page = 1 } = {}) {
    const p = new URLSearchParams({
      orderby: 'modified',
      order: 'asc',
      status: 'any',
      per_page: '50',
      page: String(page),
    });
    // Anulowanie zamowienia tez jest zmiana — dlatego status=any, nie processing.
    // dates_are_gmt: bez tego Woo interpretuje modified_after w czasie LOKALNYM sklepu,
    // a przy przejsciu na czas zimowy przesuwa okno o godzine i zamowienia znikaja na zawsze
    // (kursor zostaje "przed" nimi, ale Woo liczy inaczej niz my). UTC po obu stronach usuwa problem.
    if (modifiedAfter) {
      p.set('modified_after', modifiedAfter);
      p.set('dates_are_gmt', 'true');
    }
    // Unikalny adres omija pamięć podręczną serwera sklepu. LiteSpeed Cache potrafi trzymać tę
    // listę pół godziny, a przy stojącym kursorze poller pyta tym samym adresem — nowe zamówienie
    // czekałoby do pół godziny. Nagłówek `Cache-Control: no-cache` tej pamięci nie omija; Woo nieznany
    // parametr pomija.
    p.set('_oms', `${Date.now().toString(36)}-${(++zapytanListy).toString(36)}`);
    const { dane, res } = await strzal(`/orders?${p.toString()}`);
    // Odpowiedz 200, ktora NIE jest tablica, wygladalaby jak "brak nowych zamowien" —
    // a to dokladnie ten failure mode, przed ktorym poller ma chronic. Lepiej glosno
    // wywalic przebieg, niz cicho udawac ze sklep nie ma nic nowego.
    if (!Array.isArray(dane)) {
      const opis = dane === null ? 'pustą odpowiedź (nie JSON)' : JSON.stringify(dane).slice(0, 300);
      throw new Error(`Sklep zwrócił niespodziewaną odpowiedź zamiast listy zamówień: ${opis}`);
    }
    const stron = Number(res.headers?.get?.('X-WP-TotalPages') || 1) || 1;
    return { zamowienia: dane, stron };
  }

  /**
   * Zamowienia w oknie DAT ZLOZENIA, rosnaco — wylacznie do jednorazowego importu historii.
   *
   * ⚠️ TO NIE JEST DRUGA WERSJA `pobierzZamowienia`. Tamta czyta po dacie MODYFIKACJI, bo
   * poller ma dowiedziec sie o KAZDEJ zmianie. Import historii czyta po dacie ZLOZENIA, bo
   * zbiór ma stać w miejscu przez cały przebieg: sklep potrafi dotknąć całego archiwum naraz
   * (zamówienia sprzed kilku lat dostają `date_modified_gmt` w tej samej sekundzie), więc okno po modyfikacji potrafi sie zmienic w trakcie stronicowania — i strona 40
   * pokazalaby wtedy co innego niz strona 39 oczekiwala.
   *
   * ⚠️ `after`/`before` w Woo sa OSTRE po obu stronach (`>` i `<`). Wolajacy podaje granice
   * z zapasem doby, a wlasciwe odciecie robi sie po `dzien` (czas warszawski) — filtr jedzie
   * w GMT, wiec sam nie umie odciac po dobie warszawskiej.
   *
   * ⚠️⚠️ `perPage = 100` I NIE ZMNIEJSZAĆ „ŻEBY BYŁO DELIKATNIEJ" — wbrew intuicji.
   * Koszt zapytania jest w PRZEWAŻAJĄCEJ CZĘŚCI stały (rozruch
   * WordPressa + WooCommerce + autoryzacja), a nie proporcjonalny do liczby zamówień: strona
   * 100 zamówień kosztuje około dwa razy tyle co strona 10, a nie dziesięć razy. Zmniejszenie
   * strony do 10 mnoży liczbę rozruchów mniej więcej dziesięciokrotnie i wydłuża cały import
   * kilkukrotnie — WIĘCEJ pracy serwera, nie mniej. Powtórzone zapytanie kosztuje tyle samo,
   * więc nie ma tu żadnego cache'u, który miałby to zamortyzować. Strona w głębi listy NIE jest
   * droższa (zmierzone od początku do końca listy), więc nie ma urwiska na końcu przebiegu.
   */
  async function pobierzZamowieniaZakresu({ after, before, page = 1, perPage = 100 } = {}) {
    const p = new URLSearchParams({
      orderby: 'date',
      order: 'asc',
      status: 'any',
      dates_are_gmt: 'true',
      per_page: String(perPage),
      page: String(page),
      after,
      before,
    });
    const { dane, res } = await strzal(`/orders?${p.toString()}`);
    if (!Array.isArray(dane)) {
      const opis = dane === null ? 'pustą odpowiedź (nie JSON)' : JSON.stringify(dane).slice(0, 300);
      throw new Error(`Sklep zwrócił niespodziewaną odpowiedź zamiast listy zamówień: ${opis}`);
    }
    return {
      zamowienia: dane,
      stron: Number(res.headers?.get?.('X-WP-TotalPages') || 1) || 1,
      razem: Number(res.headers?.get?.('X-WP-Total') || 0) || 0,
    };
  }

  // Twarda granica: sklep, ktory zglosi absurdalne X-WP-TotalPages (blad wtyczki, zle
  // policzony filtr), zapetlilby odczyt na godziny. Lepiej wywalic przebieg glosno.
  const MAX_STRON = 200;

  // Jedna petla paginacji dla produktow i wariantow — druga kopia tej logiki to ta sama
  // klasa bledu, co druga kopia regul kursora.
  async function pobierzWszystkieStrony(sciezka, parametry, coTo, naStronie = undefined) {
    const wszystko = [];
    let strona = 1;
    let stron = 1;
    let zapowiedziano = null;
    do {
      // Parametry ida z KAZDYM zadaniem, nie tylko z pierwszym. Doklejenie filtrow
      // wylacznie do strony 1 sciagneloby szkice na stronach 2-7 i zameldowalo sukces.
      const p = new URLSearchParams({ ...parametry, per_page: '100', page: String(strona) });
      const { dane, res } = await strzal(`${sciezka}?${p.toString()}`);
      // 200 z ciałem, ktore NIE jest tablica, wygladaloby jak "sklep nie ma nic" — a to
      // dokladnie ten failure mode, przed ktorym odczyt ma chronic.
      if (!Array.isArray(dane)) {
        const opis = dane === null ? 'pustą odpowiedź (nie JSON)' : JSON.stringify(dane).slice(0, 300);
        throw new Error(`Sklep zwrócił niespodziewaną odpowiedź zamiast listy ${coTo}: ${opis}`);
      }
      wszystko.push(...dane);
      // Oczekiwana liczba pozycji z PIERWSZEJ strony: gdyby naglowki przestaly przychodzic
      // w trakcie odczytu, wziecie jej z ostatniej strony skasowaloby kontrole dokladnie
      // w tym scenariuszu, przed ktorym ma bronic.
      if (strona === 1) {
        const total = Number(res.headers?.get?.('X-WP-Total'));
        zapowiedziano = Number.isFinite(total) && total > 0 ? total : null;
      }
      stron = Number(res.headers?.get?.('X-WP-TotalPages') || 1) || 1;
      if (stron > MAX_STRON) {
        throw new Error(
          `Sklep zgłosił ${stron} stron ${coTo} (limit ${MAX_STRON}) — przerywam odczyt, żeby się nie zapętlić.`,
        );
      }
      naStronie?.({ strona, stron });
      strona += 1;
    } while (strona <= stron);
    // Uciety odczyt (proxy zjadlo naglowki X-WP-*, sklep oddal je tylko na pierwszej stronie)
    // wyglada jak sukces, a potem sync oznacza brakujace pozycje jako zniknal_at — czyli
    // jest nieodrozninalny od "sklep stracil pol katalogu". Lepiej wywalic przebieg.
    // Wiecej niz zapowiedziano przepuszczamy: przy orderby=id&order=asc pozycja dodana
    // w trakcie odczytu dokleja sie na koncu. Kosztem jest falszywy alarm, gdy cos w
    // trakcie odczytu zniknie — swiadomie wolimy glosny falszywy alarm od cichej straty.
    if (zapowiedziano !== null && wszystko.length < zapowiedziano) {
      throw new Error(
        `Odczyt ${coTo} urwał się: sklep zapowiedział ${zapowiedziano} pozycji, a zebraliśmy ${wszystko.length}. Nie oddaję niepełnej listy, bo brakujące pozycje wyglądałyby jak usunięte ze sklepu.`,
      );
    }
    return wszystko;
  }

  // status=publish JAWNIE: REST v3 domyślnie oddaje `any`, a sklep potrafi mieć setki szkiców
  // (np. produkty przeniesione do innego sklepu). Bez tego magazyn założyłby karty-duchy.
  // orderby=id&order=asc: stabilna kolejnosc miedzy stronami, inaczej zmiana w sklepie
  // w trakcie odczytu przesuwa okno i wiersz wpada dwa razy albo znika.
  const pobierzWszystkieProdukty = (naStronie = undefined) =>
    pobierzWszystkieStrony('/products', { status: 'publish', orderby: 'id', order: 'asc' }, 'produktów', naStronie);

  const pobierzWarianty = (produktId) =>
    pobierzWszystkieStrony(`/products/${produktId}/variations`, { orderby: 'id', order: 'asc' }, 'wariantów');

  // Drzewo kategorii produktów sklepu (tylko odczyt; po 100 na stronę, wszystkie strony).
  const pobierzKategorieProduktow = () =>
    pobierzWszystkieStrony('/products/categories', { orderby: 'id', order: 'asc' }, 'kategorii');

  async function pobierzMarki() {
    try {
      const marki = await pobierzWszystkieStrony('/products/brands', { orderby: 'id', order: 'asc' }, 'marek');
      return marki.map(({ id, name }) => ({ id, name }));
    } catch (e) {
      if (e?.status === 404 && e.code === 'rest_no_route') return null;
      throw e;
    }
  }

  // ——— STORE API: ADRESY MINIATUR ———————————————————————————————————————————
  //
  // ⚠️⚠️ INNY ZASÓB NIŻ CAŁA RESZTA TEGO PLIKU. REST v3 (`/wp-json/wc/v3`) NIE ODDAJE adresu
  // miniatury — przy zdjęciu jest wyłącznie `src` oryginału. Store API oddaje przy każdym
  // zdjęciu gotowe `thumbnail`, w rozmiarze, który TEN sklep naprawdę wygenerował. To dlatego
  // panel przestaje zgadywać rozmiar z nazwy pliku (patrz `domena/miniatury.js`).
  //
  // ⚠️ BEZ UWIERZYTELNIANIA, I TO CELOWO. Store API jest publicznym katalogiem sklepu i klucza
  // REST nie zna. Doklejony `Authorization` byłby sekretem wysłanym pod zasób, który go nie
  // potrzebuje — a przy przekierowaniu pojechałby razem z nim. Stąd `strzalStore`, a nie
  // `strzal`: ten drugi wpisuje nagłówek i prefiks `/wc/v3` na sztywno.
  //
  // ⚠️ STORE API POKAZUJE WYŁĄCZNIE PRODUKTY OPUBLIKOWANE (szkiców nie widać). Nie jest to
  // usterka ani utrata danych: magazyn i tak czyta katalog z `status=publish`, więc oba
  // zbiory się pokrywają.
  const STORE_API = '/wp-json/wc/store/v1/products';

  async function strzalStore(parametry) {
    const p = new URLSearchParams({ ...parametry });
    let res;
    const adres = `${baseUrl}${STORE_API}?${p.toString()}`;
    try {
      // Sklep z panelu: ta sama kontrola origin co w `wyslij`. Env: bez zmian (redirect wg transportu).
      res = tylkoTenSamOrigin
        ? await zaPrzekierowaniami(adres, {}, { Accept: 'application/json' })
        : await http(adres, { headers: { Accept: 'application/json' } });
    } catch (e) {
      if (e?.name === 'WooInnyOrigin') throw e;
      throw new Error(`Sklep nieosiągalny: ${e.message}`);
    }
    let dane = null;
    try {
      dane = await res.json();
    } catch {
      dane = null;
    }
    if (!res.ok) throw new Error(`Sklep odpowiedział ${res.status}: ${dane?.message || 'brak powodu'}`);
    return { dane, res };
  }

  /**
   * MAPA `id produktu` → `adres miniatury` dla całego katalogu sklepu.
   *
   * ⚠️ RZUCA przy odmowie sklepu i nie zamienia jej po cichu w pustą mapę. Decyzję „to tylko
   * miniatury, odczyt katalogu ma się udać" podejmuje `services/magazyn-sync.js` — tam, gdzie
   * widać cały przebieg. Klient milczący o 503 zamieniłby awarię sklepu w „ten sklep nie ma
   * miniatur", czyli w stan nieodróżnialny od poprawnego.
   *
   * Paginacja i twarda granica stron — te same, co przy katalogu; ta sama pętla, bo druga
   * kopia reguł paginacji to ta sama klasa błędu, co druga kopia reguł kursora.
   */
  async function pobierzMiniatury(naStronie = undefined) {
    const wszystkie = [];
    let strona = 1;
    let stron = 1;
    do {
      // `orderby=id&order=asc`: stabilna kolejność między stronami — bez niej zmiana
      // w sklepie w trakcie odczytu przesuwa okno i produkt wpada dwa razy albo znika.
      const { dane, res } = await strzalStore({
        per_page: '100',
        page: String(strona),
        orderby: 'id',
        order: 'asc',
      });
      // 200 z ciałem, które NIE jest tablicą (HTML WAF-a, strona trybu konserwacji,
      // `rest_no_route` na sklepie bez Store API) wygląda jak „sklep nie ma miniatur".
      // Rzucamy, żeby przebieg mógł to ZAPISAĆ W LOGU — a nie udawać, że wszystko gra.
      if (!Array.isArray(dane)) {
        const opis = dane === null ? 'pustą odpowiedź (nie JSON)' : JSON.stringify(dane).slice(0, 300);
        throw new Error(`Store API sklepu oddało coś innego niż listę produktów: ${opis}`);
      }
      wszystkie.push(...dane);
      stron = Number(res.headers?.get?.('X-WP-TotalPages') || 1) || 1;
      if (stron > MAX_STRON) {
        throw new Error(
          `Store API zgłosiło ${stron} stron (limit ${MAX_STRON}) — przerywam odczyt miniatur, żeby się nie zapętlić.`,
        );
      }
      naStronie?.({ strona, stron });
      strona += 1;
    } while (strona <= stron);
    // Regula „ktore pole jest miniatura" siedzi w DOMENIE, zeby dalo sie ja sprawdzic
    // bez sieci — klient odpowiada wylacznie za HTTP i paginacje.
    return miniaturyZeStoreApi(wszystkie);
  }

  // Ustawienie sklepu (np. woocommerce_dimension_unit) — oddajemy samą wartość, bo
  // wywołujący potrzebuje jednostki, nie opisu pola z panelu.
  async function ustawienieSklepu(id, grupa = 'products') {
    const { dane } = await strzal(`/settings/${grupa}/${id}`);
    // Ciche `undefined` zamiast jednostki wymiaru konczy sie produktem 70 mm zamiast
    // 70 cm wyslanym do sklepu — cicho i za pieniadze. Pusty napis jest poprawna
    // wartoscia (np. separator tysiecy), brak napisu nie jest.
    if (typeof dane?.value !== 'string') {
      // strzal przy niezdatnym JSON-ie ustawia dane = null, nigdy undefined — stad bez
      // galezi na undefined; JSON.stringify zawsze odda tu napis (choćby "null").
      const opis = JSON.stringify(dane).slice(0, 300);
      throw new Error(`Ustawienie ${id} ze sklepu nie ma wartości będącej napisem — przyszło: ${opis}`);
    }
    return dane.value;
  }

  // ——— PRODUKT: ODCZYT I ZAPIS POD KONKRETNA SCIEZKA ——————————————————————————
  //
  // ⚠️⚠️ SCIEZKA ROZSTRZYGA RODZIC vs WARIANT: `products/944/variations/1091` to WARIANT,
  // `products/944` to rodzic. Zapis SKU na rodzica produktu wariantowego jest w WooCommerce
  // LEGALNY I CICHY — odpowie 200, a numer nie pojawi sie tam, gdzie zyje cena. Sklada ja
  // `domena/zapis-do-sklepu.js`; klient jej NIE WYMYSLA i nie poprawia.
  //
  // ⚠️⚠️ BIALA LISTA KSZTALTU SCIEZKI. `produkty_sklepowe.produkt_id` jest kolumna TEKSTOWA
  // (bo identyfikator Allegro przychodzi napisem), a ta wartosc laduje wprost w adresie HTTP
  // metody PUT. Smiec w niej („900/../orders/5") trafilby w zupelnie inny zasob REST-a —
  // i to zasob, ktory panel ma prawo modyfikowac. Odmawiamy PRZED wyslaniem czegokolwiek.
  // Ten sam warunek stoi drugi raz w domenie, i ma stac: tam chroni ekran, tu adres.
  const SCIEZKA_PRODUKTU = /^products\/\d+(\/variations\/\d+)?$/u;

  function sprawdzSciezke(sciezka) {
    const s = String(sciezka ?? '');
    if (!SCIEZKA_PRODUKTU.test(s)) {
      throw new Error(
        `Ścieżka „${s}" nie jest adresem produktu ani wariantu ` +
          '(products/{id} albo products/{id}/variations/{id}) — nie wysyłam pod nią niczego.',
      );
    }
    return s;
  }

  /**
   * ⚠️⚠️ ODMOWA MA WYNIKAC Z POZYTYWNEGO ROZPOZNANIA PRODUKTU, A NIE Z BRAKU POLA.
   *
   * Zmierzone na atrapie: `strzal` robi
   * `try { dane = await res.json(); } catch { dane = null; }` i rzuca WYLACZNIE przy
   * `!res.ok`. Odpowiedz 200 z cialem, ktorego nie rozumiemy — HTML WAF-a, strona trybu
   * konserwacji, JSON o innym ksztalcie — dawala wiec `dane = null`, czyli `wSklepie?.sku`
   * rowne `undefined`, czyli dla reguly „produkt NIE MA numeru". I PUT szedl, nadpisujac
   * tozsamosc produktu, ktory numer MIAL. Zdanie „nieudany odczyt = odmowa" bylo prawda
   * WYLACZNIE dla odczytow, ktore RZUCAJA.
   *
   * ⚠️⚠️ NAJGORSZE BYLO TO, ZE NADZOR CZLOWIEKA TEGO NIE LAPAL: ekran pokazywal wtedy
   * „poszło", identycznie jak przy zapisie udanym. A pierwsze uruchomienie to moment,
   * w ktorym ktos zwykle grzebie przy sklepie — czyli najbardziej prawdopodobna chwila
   * na tryb konserwacji albo challenge WAF-a.
   *
   * Dlatego odpowiedz musi byc JEDNOCZESNIE: obiektem (i NIE tablica), z obecnym kluczem
   * `sku` bedacym napisem (obecnosc klucza jest sygnalem, ze to produkt, a nie cokolwiek
   * innego; pusty napis jest legalnym stanem „produkt bez numeru"), oraz o identyfikatorze
   * ZGODNYM z tym, o ktory pytalismy. Cokolwiek innego RZUCA — a `wyslijDoSklepow` zamienia
   * to swoim `catch`-em w odmowe per produkt.
   */
  function rozpoznanyProdukt(dane, sciezka) {
    const czym = (x) => (x === null ? 'null' : (JSON.stringify(x)?.slice(0, 200) ?? typeof x));
    // ⚠️ `Array.isArray` osobno: tablica jest obiektem, a `Object.hasOwn([], 'sku')` oddaje
    // po prostu `false` — bez tego warunku komunikat mowilby „brak pola sku" o czyms,
    // co produktem w ogole nie jest.
    if (dane === null || typeof dane !== 'object' || Array.isArray(dane)) {
      throw new Error(
        `Sklep nie oddał produktu ${sciezka}: odpowiedź nie jest obiektem ` +
          `(${czym(dane)}). Kod 200 z ciałem, którego nie rozumiem — tryb konserwacji, WAF ` +
          'albo strona logowania hostingu. NIE zapisuję, bo nie wiem, czy produkt ma numer.',
      );
    }
    if (!Object.hasOwn(dane, 'sku') || typeof dane.sku !== 'string') {
      throw new Error(
        `Sklep nie oddał produktu ${sciezka}: w odpowiedzi nie ma pola „sku" ` +
          'będącego napisem. Brak tego pola to NIE JEST „produkt bez numeru" — to odpowiedź, ' +
          'której nie rozpoznaję, więc nie zapisuję.',
      );
    }
    // ⚠️ ZGODNOSC IDENTYFIKATORA: przekierowanie, cache albo wtyczka potrafia oddac INNY
    // produkt. Bariera sprawdzona na cudzym wierszu jest gorsza niz jej brak, bo wyglada
    // na spelniona. Dla wariantu porownujemy identyfikator WARIANTU (ostatni czlon sciezki)
    // — to on jest tym zasobem, pod ktory pojdzie PUT.
    const oczekiwany = sciezka.split('/').pop();
    if (String(dane.id ?? '') !== String(oczekiwany)) {
      throw new Error(
        `Sklep oddał produkt o identyfikatorze „${dane.id}", a pytałem o ` +
          `„${oczekiwany}" (${sciezka}). Nie sprawdzam bariery na cudzym produkcie.`,
      );
    }
    return dane;
  }

  // Stan produktu W SKLEPIE, czytany TUZ PRZED zapisem. ⚠️ To jest bariera przed nadpisaniem
  // cudzego SKU, a nie optymalizacja: lustro (`produkty_sklepowe`) jest swieze wylacznie na
  // moment ostatniego klikniecia „Odczytaj katalogi", a ten chodzi z przycisku.
  // ⚠️ `async`, a nie zwykla strzalka: straznik sciezki RZUCA, a metoda klienta ma zawsze
  // oddawac obietnice — wolajacy lapie awarie jednej pozycji `catch`-em przy `await`
  // (services/magazyn-zapis.js), a synchroniczny wyjatek wyleciałby obok tej izolacji.
  const pobierzProduktPoSciezce = async (sciezka) => {
    const s = sprawdzSciezke(sciezka);
    const { dane } = await strzal(`/${s}`);
    return rozpoznanyProdukt(dane, s);
  };

  async function pobierzProdukt(id) {
    // Magazyn przekazuje ścieżkę produktu lub wariantu do odczytu przed zapisem SKU.
    if (typeof id === 'string' && id.includes('/')) return pobierzProduktPoSciezce(id);
    const { dane } = await strzal(`/products/${idProduktuWoo(id)}`);
    return dane;
  }

  async function pobierzWariant(produktId, wariantId) {
    const { dane } = await strzal(`/products/${idProduktuWoo(produktId)}/variations/${idProduktuWoo(wariantId)}`);
    return dane;
  }

  /**
   * Zapis pol produktu albo wariantu. ⚠️ WOLAJACY PODAJE KOMPLET POL i tylko one jada —
   * panel wysyla WYLACZNIE `sku` i `dimensions` (reguła modułu magazynu), a klient nie
   * dokleja niczego od siebie.
   *
   * ⚠️ PUT, nie POST: POST na `/products` ZALOZYLBY nowy produkt.
   */
  // Przy kluczu „Odczyt” trzy zapisy odmawiają tu, zanim cokolwiek wyjdzie do sklepu.
  const zapiszProdukt = async (sciezka, pola) =>
    tylkoOdczyt
      ? Promise.reject(bladTylkoOdczyt())
      : strzal(`/${sprawdzSciezke(sciezka)}`, { method: 'PUT', body: JSON.stringify(pola ?? {}) }).then(
          ({ dane }) => dane,
        );

  // Osobna, zawężona ścieżka stanów magazynowych. Świeży odczyt przed zapisem zapewnia pętla
  // stanów Woo (moduly/magazyn/services/petla-stanow-woo.js).
  const ROZMIAR_PACZKI_STANOW = 100;
  const idStanu = (id) => {
    if (!/^\d+$/.test(String(id)) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) {
      throw new Error('Niepoprawny identyfikator stanu Woo');
    }
    return String(id);
  };
  const sciezkaStanow = (rodzicId) => (rodzicId === null ? '/products' : `/products/${idStanu(rodzicId)}/variations`);
  async function odczytajStany(rodzicId, ids) {
    const sciezka = sciezkaStanow(rodzicId);
    const identyfikatory = ids.map(idStanu);
    const wynik = [];
    for (let i = 0; i < identyfikatory.length; i += ROZMIAR_PACZKI_STANOW) {
      const p = new URLSearchParams({
        include: identyfikatory.slice(i, i + ROZMIAR_PACZKI_STANOW).join(','),
        per_page: '100',
      });
      const { dane } = await strzal(`${sciezka}?${p}`);
      if (!Array.isArray(dane)) throw new Error('Sklep zwrócił nieprawidłową listę stanów');
      wynik.push(...dane);
    }
    return wynik;
  }
  const pobierzStany = (ids) => odczytajStany(null, ids);
  const pobierzStanyWariantow = (rodzicId, ids) => odczytajStany(rodzicId, ids);
  async function zapiszStanyHurtem(rodzicId, pozycje) {
    if (tylkoOdczyt) throw bladTylkoOdczyt();
    const sciezka = sciezkaStanow(rodzicId);
    // Sprawdź CAŁĄ listę przed pierwszym żądaniem, także pola w dalszych paczkach.
    const update = pozycje.map((p) => {
      if (!p || Object.keys(p).some((k) => !['id', 'stock_quantity'].includes(k)))
        throw new Error('Niedozwolone pole zapisu stanu Woo');
      idStanu(p.id);
      if (!Number.isSafeInteger(p.stock_quantity) || p.stock_quantity < 0)
        throw new Error('Niepoprawna ilość stanu Woo');
      return { id: p.id, stock_quantity: p.stock_quantity };
    });
    return zapiszPaczkami(sciezka, update, 'Brak wyniku zapisu stanu Woo');
  }

  // `POST …/batch {update}` po ≤ 100 pozycji; wynik dla każdej pozycji osobno.
  async function zapiszPaczkami(sciezka, update, brakWyniku, dolaczCene = false) {
    const wynik = [];
    for (let i = 0; i < update.length; i += ROZMIAR_PACZKI_STANOW) {
      const paczka = update.slice(i, i + ROZMIAR_PACZKI_STANOW);
      let dane;
      try {
        ({ dane } = await strzal(`${sciezka}/batch`, { method: 'POST', body: JSON.stringify({ update: paczka }) }));
      } catch (e) {
        if (['WooInnyOrigin', 'WooKluczTylkoOdczyt', 'WooTylkoOdczyt'].includes(e?.name)) throw e;
        // Błąd jednej paczki nie gubi wyników paczek już zapisanych w sklepie.
        for (const p of paczka) wynik.push({ id: p.id, ok: false, blad: e.message });
        continue;
      }
      for (const p of paczka) {
        // Woo może umieścić id odrzuconej pozycji w error.data.id.
        const odpowiedz = dane?.update?.find((w) => String(w.id || w.error?.data?.id) === String(p.id));
        wynik.push(
          odpowiedz && !odpowiedz.error
            ? { id: p.id, ok: true, ...(dolaczCene ? { cena: odpowiedz.price } : {}) }
            : { id: p.id, ok: false, blad: odpowiedz?.error?.message || brakWyniku },
        );
      }
    }
    return wynik;
  }

  // Cena regularna produktów albo wariantów jednego rodzica. Pozycje przechodzą przez białą listę
  // `POLA_CENY_WOO` całe, zanim wyjdzie pierwsze żądanie.
  async function zapiszCenyHurtem(rodzicId, pozycje) {
    if (tylkoOdczyt) throw bladTylkoOdczyt();
    const sciezka = rodzicId === null ? '/products' : `/products/${idProduktuWoo(rodzicId)}/variations`;
    return zapiszPaczkami(sciezka, pozycjeCenWoo(pozycje), 'Brak wyniku zapisu ceny Woo', true);
  }

  // Status zawsze na produkcie nadrzędnym: wariant nie ma w Woo osobnej widoczności w sklepie.
  // Ciało to dokładnie `{status}` — żadne inne pole produktu nie jedzie tą ścieżką.
  const ustawStatusProduktu = async (id, status) => {
    if (tylkoOdczyt) throw bladTylkoOdczyt();
    const s = statusProduktuWoo(status);
    const { dane } = await strzal(`/products/${idProduktuWoo(id)}`, {
      method: 'PUT',
      body: JSON.stringify({ status: s }),
    });
    return dane;
  };

  // Powiązane produkty, które w sklepie są szkicem: `pobierzWszystkieProdukty` czyta tylko `publish`,
  // więc bez tego odczytu powiązany szkic wyglądałby jak usunięty ze sklepu. To odczyt — działa także
  // przy kluczu „Odczyt”. `include` ogranicza wynik do podanych id, więc jedna strona na paczkę.
  async function pobierzProduktyPowiazane(ids) {
    const identyfikatory = ids.map(idProduktuWoo);
    const wynik = [];
    for (let i = 0; i < identyfikatory.length; i += ROZMIAR_PACZKI_STANOW) {
      const p = new URLSearchParams({
        include: identyfikatory.slice(i, i + ROZMIAR_PACZKI_STANOW).join(','),
        status: 'draft',
        per_page: '100',
      });
      const { dane } = await strzal(`/products?${p}`);
      if (!Array.isArray(dane)) throw new Error('Sklep zwrócił nieprawidłową listę szkiców produktów');
      wynik.push(...dane);
    }
    return wynik;
  }

  const dodajNotatke = (id, tresc) =>
    tylkoOdczyt
      ? Promise.reject(bladTylkoOdczyt())
      : strzal(`/orders/${id}/notes`, {
          method: 'POST',
          body: JSON.stringify({ note: tresc, customer_note: false }),
        }).then(({ dane }) => dane);

  const ustawStatus = (id, status) =>
    tylkoOdczyt
      ? Promise.reject(bladTylkoOdczyt())
      : strzal(`/orders/${id}`, { method: 'PUT', body: JSON.stringify({ status }) }).then(({ dane }) => dane);

  return {
    tylkoOdczyt,
    sprawdzPolaczenie,
    pobierzMetodyWysylki,
    pobierzBramkiPlatnosci,
    pobierzZamowienia,
    pobierzZamowieniaZakresu,
    pobierzWszystkieProdukty,
    pobierzWarianty,
    pobierzKategorieProduktow,
    pobierzMiniatury,
    ustawienieSklepu,
    pobierzProdukt,
    pobierzWariant,
    pobierzMarki,
    zapiszProdukt,
    dodajNotatke,
    ustawStatus,
    pobierzStany,
    pobierzStanyWariantow,
    zapiszStanyHurtem,
    zapiszCenyHurtem,
    ustawStatusProduktu,
    pobierzProduktyPowiazane,
  };
}
