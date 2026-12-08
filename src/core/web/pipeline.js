import { koloryStatusow, etykietyStatusow, wPamieciStatusowZadania } from '../../oms/db/statusy.js';
import { katalogiWidokow, sciezkaWidoku } from './widoki.js';
import fastifyView from '@fastify/view';
import fastifyStatic from '@fastify/static';
import { adresZasobu } from './wersja-zasobow.js';
import { logoInstalacji } from './logo-instalacji.js';
import fastifyFormbody from '@fastify/formbody';
import fastifyBasicAuth from '@fastify/basic-auth';
import ejs from 'ejs';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { zarejestrujOchroneCsrf } from '../bezpieczenstwo/csrf.js';
import { zbudujStraznika, czyTrasaMaszynowaZdekodowana } from '../bezpieczenstwo/straznik.js';
import { wpisDoDziennika } from '../bezpieczenstwo/dziennik-api.js';
import { utworzLimitApi } from '../bezpieczenstwo/limit-api.js';
import { podgladUstawienDemo, wUstawieniach } from '../bezpieczenstwo/podglad-demo.js';
import { nazwaCiasteczkaOms } from '../bezpieczenstwo/sesja.js';
import { wczytajSekret } from '../bezpieczenstwo/sekret-sesji.js';
import { kontoPoLoginie, czyIstniejeCzynnyAdmin } from '../bezpieczenstwo/konta.js';
import { motywZNaglowka, bezpiecznyPowrot } from '../../domena/motyw.js';
import { menuZwinieteZNaglowka } from '../../domena/menu-boczne.js';
import { liczbaWatkowCzekajacych } from '../../domena/czyj-ruch-watku.js';
import { bezpiecznyPowrotNaListe } from '../../domena/filtry-listy.js';
import { wKontekscie } from '../../domena/kontekst-zadania.js';
import { nawigacjaDla } from '../../domena/menu-stron.js';
import { wylaczoneModuly } from '../../oms/db/moduly-opcjonalne.js';
import { indeksListy } from '../../oms/db/indeks-listy.js';
import { menuKontaDla } from '../../domena/menu-konta.js';
import { maDostepDoAdresu, tytulEkranuDlaAdresu } from '../../domena/ekrany.js';
import { fmtDataCzas, fmtDataCzasKrotko, fmtKiedy } from '../../domena/format-daty.js';
import { pasTerminu } from '../../domena/rozmowy.js';
import { etapPrzesylki, etykietaEtapu, dniKalendarzowe } from '../../domena/etap-przesylki.js';
import { etykietaWysylki, nazwaDostawy } from '../../domena/wysylka.js';
import { zlotowki } from '../../domena/kwoty.js';
import { klasaStatusu, modyfikatorStatusu } from './klasa-statusu.js';
import { zarejestrujZasobyModulow } from './zasoby-modulow.ts';
// Licznik przy „Wiadomości” jest dodatkiem do menu — jego awaria nie może
// wywalić strony (jak liczniki statusów niżej), menu pokazuje się wtedy bez plakietki.
function licznikWiadomosciDlaMenu(db, req, policzMojeWiadomosci) {
  let licznikWiadomosci = 0;
  let mojeWiadomosci = 0;
  try {
    licznikWiadomosci = liczbaWatkowCzekajacych(db);
  } catch (e) {
    req.log?.error?.(e, 'menu: licznik wiadomości niepoliczony');
  }
  try {
    const kontoId = req.konto?.id;
    if (kontoId != null) mojeWiadomosci = policzMojeWiadomosci?.(kontoId) ?? 0;
  } catch (e) {
    req.log?.error?.(e, 'menu: licznik moich wiadomości niepoliczony');
  }
  return { licznikWiadomosci, mojeWiadomosci };
}

function licznikiPozycjiDlaMenu(db, req, nawigacja, log) {
  const pozycje = nawigacja.boczne.flatMap((grupa) => grupa.pozycje.flatMap((p) => [p, ...(p.podmenu ?? [])]));
  if (nawigacja.ustawienia) pozycje.push(nawigacja.ustawienia);
  const liczniki = new Map();
  const kontekst = { db, url: req.url, konto: req.konto ?? null };
  for (const p of pozycje) {
    if (!p.licznik) continue;
    try {
      const liczba = p.licznik(kontekst);
      if (Number.isFinite(liczba) && liczba > 0) liczniki.set(p, liczba);
    } catch (e) {
      log(`menu: licznik pozycji ${p.href} niepoliczony`, e instanceof Error ? e.message : String(e));
    }
  }
  return liczniki;
}

// Liczniki statusów zamówień do bocznego menu na ekranach, które nie niosą własnego `panelStatusow`
// (Przesyłki, Faktury…). Z TEGO SAMEGO indeksu co lista, więc liczby się zgadzają.
// ⚠️ Bez liczb, gdy indeksu nie ma (baza bez migracji) albo się nie odświeżył:
// liczba sprzed zapisu, który nie doszedł, twierdziłaby coś, czego nie ma, a strona ma się otworzyć.
// Liczy je render pełnej strony z menu (wrapper `reply.view` niżej), bez względu na metodę i kod odpowiedzi:
// krok formularza, podgląd i formularz z błędem po POST mają te same liczby co po GET. Przekierowanie,
// odpowiedź JSON i fragment htmx menu nie rysują, więc indeksu nie odświeżają.
async function licznikiStatusowDlaMenu(db, req, nawigacja) {
  if (!nawigacja?.kontekst?.statusy?.length) return null;
  try {
    const teraz = Date.now();
    const indeks = indeksListy(db);
    await indeks.odswiez(teraz);
    const l = indeks.liczniki(teraz);
    return { do_zrobienia: l.do_zrobienia, wszystkie: l.wszystkie, po_terminie: l.po_terminie, ...l.statusy };
  } catch (e) {
    req.log?.error?.(e, 'indeks listy: liczniki menu niepoliczone');
    return null;
  }
}

function kanonicznyPowrot(adresPowrotu, definicje) {
  const adres = new URL(bezpiecznyPowrot(adresPowrotu), 'http://oms.local');
  const zagniezdzone = adres.searchParams.getAll('powrot');
  if (zagniezdzone.length === 1) {
    const powrot = bezpiecznyPowrotNaListe(zagniezdzone[0], definicje);
    if (powrot === '/') adres.searchParams.delete('powrot');
    else adres.searchParams.set('powrot', powrot);
  } else if (zagniezdzone.length > 1) {
    // Dwie wartosci nie maja jednoznacznego znaczenia. Nie wybieramy pierwszej ani ostatniej,
    // bo warstwy HTTP roznie interpretuja duplikaty, a jedna z nich moze wskazywac obcy host.
    adres.searchParams.delete('powrot');
  }
  return `${adres.pathname}${adres.search}`;
}
function adresZReferer(req) {
  const referer = req.headers.referer ?? req.headers.referrer;
  const host = req.headers.host;
  if (!referer || !host) return null;
  try {
    const zrodlo = new URL(String(referer));
    const biezacyOrigin = new URL(`${req.protocol}://${host}`).origin;
    if (zrodlo.origin !== biezacyOrigin) return null;
    return `${zrodlo.pathname}${zrodlo.search}`;
  } catch {
    return null;
  }
}
function sciezkaPowrotuDlaMenu(app, req, definicje) {
  if (req.method === 'GET' || req.method === 'HEAD') return kanonicznyPowrot(req.url, definicje);

  // Odpowiedz wyrenderowana przez POST nie moze wracac pod ten sam adres: przegladarka po
  // zmianie motywu wykona GET. Referer opisuje ekran z formularzem, a pole `powrot` jest
  // bezpiecznym zapasem dla lancuchow POST -> POST. Kazdy kandydat musi byc istniejaca
  // trasa GET; ciala operacji ani pozostalych pol formularza nie przenosimy do URL-a.
  const kandydaci = [adresZReferer(req), req.body?.powrot];
  for (const kandydat of kandydaci) {
    if (kandydat == null) continue;
    const powrot = kanonicznyPowrot(kandydat, definicje);
    const pathname = new URL(powrot, 'http://oms.local').pathname;
    // ⚠️ `findRoute`, NIE `hasRoute` (Fastify 5). W v5 `hasRoute` porownuje
    // WZORZEC definicji (`/zamowienia/:id`), wiec adres karty z numerem nie pasowal i powrot
    // po cichu spadal na liste. `findRoute` idzie przez `router.find` — dopasowuje KONKRETNA
    // sciezke tym samym routerem, ktory obsluguje zadania (tak dzialalo `hasRoute` w v4).
    // Wlasne dopasowanie po spisie `trasyOms` byloby drugim routerem z inna semantyka
    // (parametry z regexem, `/public/*`, ukosnik koncowy). Pilnuje: motyw-post.test.js.
    if (app.findRoute({ method: 'GET', url: pathname })) return powrot;
  }
  return '/';
}
const __dir = dirname(fileURLToPath(import.meta.url));
const __publicDir = join(__dir, '../../public');
const SYGNATURA_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function wczytajLogo(plik) {
  let bajty;
  try {
    bajty = readFileSync(plik);
  } catch {
    throw new Error('OMS_LOGO_PLIK: nie da się odczytać pliku');
  }
  if (!bajty.subarray(0, 8).equals(SYGNATURA_PNG)) throw new Error('OMS_LOGO_PLIK: plik nie jest obrazem PNG');
  return bajty;
}
function dzwonekDlaKonta(req, odczytDzwonka) {
  try {
    return odczytDzwonka(req.konto);
  } catch (e) {
    req.log?.error?.(e, 'menu: odczyt powiadomień nie powiódł się');
    return { nieprzeczytane: 0, pilne: false, wiersze: [], nieaktualne: true };
  }
}

/**
 * @param {any} app
 * @param {{db: any, config: any, odczytDzwonka?: (konto: any) => object,
 *   policzMojeWiadomosci?: (kontoId: number) => number, log?: (...tekst: string[]) => void}} opcje
 */
export function registerWeb(app, { db, config, odczytDzwonka, policzMojeWiadomosci, log = console.error }) {
  // Ten sam znak w belce i na karcie; bez konfiguracji karta używa PNG 32 px z paczki.
  const logo = config.marka?.logoPlik ? wczytajLogo(config.marka.logoPlik) : null;
  const znak = logoInstalacji(db, {
    bajty: logo,
    alt: config.marka?.logoAlt ?? '',
    wPliku: Boolean(config.marka?.logoPlik),
  });
  app.decorate('logoInstalacji', znak);
  let ostatnieLogo;
  let adres;
  const zasob = (nazwa) => {
    const bajty = znak.biezace().bajty;
    if (!adres || bajty !== ostatnieLogo) {
      ostatnieLogo = bajty;
      adres = adresZasobu(__publicDir, bajty ? { 'favicon-32.png': bajty, 'favicon-192.png': bajty } : {});
    }
    return adres(nazwa);
  };
  const menu = app.menuOms;
  if (!Array.isArray(menu)) throw new Error('Brak menuOms z manifestów Aplikacja.menu');
  const trasyOms = [];
  app.addHook('onRequest', (_req, _reply, done) => {
    wPamieciStatusowZadania(done);
  });
  app.addHook('onRoute', (opcje) => {
    const metody = Array.isArray(opcje.method) ? opcje.method : [opcje.method];
    for (const metoda of metody) trasyOms.push({ metoda, url: opcje.url });
  });
  app.decorate('trasyOms', trasyOms);
  app.addHook('onRoute', (opcje) => {
    const oryginal = opcje.handler;
    opcje.handler = function (req, reply) {
      const kto = req.konto && !req.konto.serwisowe ? req.konto.imie : null;
      return wKontekscie(kto, () => oryginal.call(this, req, reply));
    };
  });
  app.register(fastifyFormbody);
  app.register(fastifyBasicAuth, {
    authenticate: { realm: 'OMS' },
    validate: async (user, pass) => {
      if (user !== config.auth.user || pass !== config.auth.pass) throw new Error('Unauthorized');
    },
  });
  app.register(fastifyView, {
    engine: { ejs },
    root: join(__dir, '../..'),
    layout: 'core/web/widoki/layout-oms.ejs',
    options: { views: katalogiWidokow() },
    // `fmtDataCzas`/`fmtDataCzasKrotko` w defaultContext, zeby byly dostepne w KAZDYM
    // widoku bez przekazywania ich osobno w kazdej trasie — jeden format daty w calym
    // module, patrz domena/format-daty.js. Tak samo `klasaStatusu`: lista i karta maluja
    // ten sam status jedna funkcja (core/web/klasa-statusu.js).
    //
    // ⚠️ `etykietaWysylki` jest tu z TEGO SAMEGO powodu, ale stawka jest wyzsza:
    // nazwa dostawy i dopisek „(pobranie)" to DWIE wartosci sklejane w jedna
    // etykiete. Lista, karta i ekran nadania musza mowic o tej samej paczce tak samo —
    // widok skladajacy ten dopisek u siebie zgubilby go przy pierwszym przeoczeniu, a to
    // jest informacja o pieniadzach, ktore kurier ma zainkasowac.
    defaultContext: {
      title: 'Zamówienia',
      fmtDataCzas,
      fmtDataCzasKrotko,
      fmtKiedy,
      pasTerminu,
      klasaStatusu,
      modyfikatorStatusu,
      etykietaStatusu: (klucz) => klucz,
      etapPrzesylki,
      etykietaEtapu,
      dniKalendarzowe,
      etykietaWysylki,
      zlotowki,
      // Pelna nazwa uslugi (Allegro) z odwrotem na etykiete kubelka — patrz domena/wysylka.js.
      nazwaDostawy,
      // ⚠️ htmx WYLACZONY DOMYSLNIE i wlaczany po jednym ekranie (`htmx: true` z trasy).
      // Ekran zwrotu ma nie miec ANI JEDNEGO skryptu — jego dwukrokowosc bierze sie stad,
      // ze nic nie liczy sie na zywo (patrz layout-oms.ejs). Wartosc domyslna tutaj sprawia,
      // ze ekran dopisany w przyszlosci nie dostanie biblioteki przez przypadek ani nie
      // wywali szablonu na brak zmiennej.
      htmx: false,
      // Gorny pasek rysuje sie WSZEDZIE poza ekranem logowania. Wartosc domyslna stoi
      // tutaj, a nie w kazdej trasie osobno - inaczej pierwszy widok dopisany pozniej
      // wywalilby caly szablon na brak zmiennej.
      bezPaska: false,
      proba: false,
      demo: null,
      podgladDemo: false,
      // Adresy /public/*.css|js z wersją (`?v=`) — po wydaniu przeglądarka za pośrednikiem nie trzyma starego pliku.
      zasob,
    },
  });
  app.register(fastifyStatic, { root: __publicDir, prefix: '/public/' });
  zarejestrujZasobyModulow(app, app.nazwyModulowOms);
  // Te same adresy dla pliku, zapisu z panelu i paczki. Zapis działa bez restartu.
  for (const nazwa of ['favicon-192.png', 'favicon-32.png']) {
    app.get(`/public/${nazwa}`, async (_req, reply) =>
      reply.type('image/png').send(znak.biezace().bajty ?? readFileSync(join(__publicDir, nazwa))),
    );
  }
  // Czyste moduły domeny, którymi formularz liczy na żywo to samo, co serwer zapisze — bez
  // drugiej kopii arytmetyki w src/public. Lista zamknięta: reszta domeny nie wychodzi z serwera.
  for (const nazwa of ['cena-sprzedazy.js', 'vat.js', 'kwota.js']) {
    const kod = readFileSync(join(__dir, '../../domena', nazwa), 'utf8');
    app.get(`/public/domena/${nazwa}`, async (_req, reply) =>
      reply.type('text/javascript; charset=utf-8').header('cache-control', 'no-cache').send(kod),
    );
  }
  // Starsze zakładki i przeglądarki pytające domyślnie o ICO trafiają na ten sam PNG co układ.
  app.get('/favicon.ico', async (_req, reply) => reply.redirect(zasob('favicon-32.png'), 301));
  wczytajSekret(db);
  app.after(() => {
    app.addHook('preHandler', async (req, reply) => {
      const view = reply.view;
      reply.view = function (page, ...args) {
        const dane = args[0];
        const dzialy = dane?.nawigacja?.kontekst?.dzialy;
        const dzial = dzialy?.find((d) => d.aktywna);
        if (dzial)
          args[0] = {
            ...dane,
            okruszki: [
              { tekst: 'Ustawienia', href: dzialy[0].href },
              { tekst: dzial.etykieta, href: dzial.href },
            ],
          };
        const render = () => view.call(this, typeof page === 'string' ? sciezkaWidoku(page) : page, ...args);
        // Liczby statusów tylko tam, gdzie układ rysuje menu z nimi: bez samodzielnego dokumentu odmowy
        // (`wlasnyUklad`) i bez ekranu bez paska (logowanie). Własny `panelStatusow` listy zwalnia z liczenia,
        // ale karta nie niesie w nim „Po terminie” — układ bierze brakujące statusy z `licznikiStatusow`.
        // Wynik zostaje w `reply.locals`, więc drugi render w tym samym żądaniu indeksu już nie odświeża.
        const widok = { ...reply.locals, ...args[0] };
        if (
          widok.nawigacja?.boczne &&
          !widok.wlasnyUklad &&
          !widok.bezPaska &&
          widok.licznikiPozycjiMenu === undefined
        ) {
          reply.locals = {
            ...reply.locals,
            licznikiPozycjiMenu: licznikiPozycjiDlaMenu(db, req, widok.nawigacja, log),
          };
        }
        if (odczytDzwonka && req.konto && !widok.wlasnyUklad && !widok.bezPaska && widok.dzwonek === undefined) {
          reply.locals = { ...reply.locals, dzwonek: dzwonekDlaKonta(req, odczytDzwonka) };
        }
        const wlasne = widok.panelStatusow ?? [];
        if (
          widok.licznikiStatusow === undefined &&
          widok.nawigacja?.kontekst?.statusy?.some((s) => !wlasne.some((p) => p.klucz === s.klucz)) &&
          !widok.wlasnyUklad &&
          !widok.bezPaska
        ) {
          return licznikiStatusowDlaMenu(db, req, widok.nawigacja).then((licznikiStatusow) => {
            reply.locals = { ...reply.locals, licznikiStatusow };
            args[0] = { ...args[0], licznikiStatusow };
            return render();
          });
        }
        return render();
      };
    });
    app.addHook(
      'onRequest',
      zbudujStraznika({
        basicAuth: app.basicAuth,
        db,
        nazwaCiasteczka: nazwaCiasteczkaOms(config.proba),
        odlozoneEkrany: () => config.odlozoneEkrany ?? wylaczoneModuly(db),
        // ⚠️ WSTRZYKIWANE, a nie siegane ze srodka straznika: ten sam modul obsluguje panel
        // zamowien indywidualnych, ktory kont NIE MA i ma sie zachowywac dokladnie jak dotad
        // (dowodzi tego tests/security/panel-bez-kont.test.js).
        konta: {
          kontoPoLoginie: (login) => kontoPoLoginie(db, login),
          czyIstniejeCzynnyAdmin: () => czyIstniejeCzynnyAdmin(db),
          loginSerwisowy: config.auth.user,
          usluga: 'oms',
        },
        // /api/v1 tylko kluczem API. Panel indywidualny tego parametru nie podaje.
        // Limit jeden na aplikację (licznik wywołań klucza i złych kluczy z IP), tworzony tutaj obok strażnika.
        klucze: { db, limit: utworzLimitApi() },
      }),
    );
    // Kolejki druku na Bearer mają ten sam dziennik co API; /api/v1 obsługuje wyłącznie plugin.
    const wpisDrukuDoDziennika = wpisDoDziennika({ db, teraz: () => new Date() });
    app.addHook('onResponse', async (req, reply) => {
      if (typeof req.headers.authorization !== 'string' || !/^\s*Bearer(\s|$)/i.test(req.headers.authorization)) return;
      if (!czyTrasaMaszynowaZdekodowana(req.url)) return;
      await wpisDrukuDoDziennika(req, reply);
    });
    // Demo publiczne — gość ogląda Ustawienia, nie zapisuje (podglad-demo.js). Bez konta gościa haka nie ma.
    if (config.demo) app.addHook('onRequest', podgladUstawienDemo({ loginGoscia: config.demo.login }));
    // Ta sama nazwa ciasteczka co strażnikowi — żądanie z kluczem API i bez ciasteczka sesji omija CSRF.
    zarejestrujOchroneCsrf(app, { nazwaCiasteczka: nazwaCiasteczkaOms(config.proba) });
    app.addHook('preHandler', async (req, reply) => {
      const kolory = koloryStatusow(db);
      const etykiety = etykietyStatusow(db);
      const sciezkaPowrotu = sciezkaPowrotuDlaMenu(app, req, config.definicje);
      const odlozoneEkrany = config.odlozoneEkrany ?? wylaczoneModuly(db);
      const nawigacja = nawigacjaDla({
        sciezka: req.url,
        konto: req.konto ?? null,
        menu,
        odlozoneEkrany,
        etykietyStatusow: etykiety,
      });
      reply.locals = {
        ...(reply.locals ?? {}),
        klasaStatusu: (s) => klasaStatusu(s, kolory),
        modyfikatorStatusu: (s) => modyfikatorStatusu(s, kolory),
        etykietaStatusu: (klucz) => etykiety[klucz] ?? klucz,
        title: tytulEkranuDlaAdresu(req.url),
        motyw: motywZNaglowka(req.headers.cookie),
        menuZwiniete: menuZwinieteZNaglowka(req.headers.cookie),
        // Adres, na ktory ma wrocic przelacznik motywu. `req.url` niesie sciezke razem
        // z zapytaniem, wiec przelaczenie nie gubi ani filtrow, ani otwartej sekcji karty.
        sciezkaPowrotu,
        // Wspólny model działów i menu kontekstowego korzysta z tej samej mapy ekranów
        // oraz tych samych praw co strażnik. Lista i karta nadpisują wyłącznie
        // `panelStatusow`, bo jako jedyne znają rzeczywiste liczniki i aktywny filtr.
        nawigacja,
        ...(nawigacja.boczne?.some((g) => g.pozycje.some((p) => p.klucz === 'wiadomosci')) &&
        // W trybie próby (piaskownica, demo) wątki są z atrapy — plakietka „czeka na odpowiedź” byłaby szumem.
        config.proba !== true
          ? licznikWiadomosciDlaMenu(db, req, policzMojeWiadomosci)
          : { licznikWiadomosci: 0, mojeWiadomosci: 0 }),
        modulWlaczony: (modul) => !odlozoneEkrany.includes(modul),
        // Kontrolki pytaja o SWOJ adres. Mapowanie adres -> zakres pozostaje jedno,
        // wspolne ze straznikiem; widok nie utrzymuje drugiej listy praw.
        mozeAdres: (url) => maDostepDoAdresu(req.konto ?? null, url),
        // Model Ustawień ukrywa „Użytkowników i uprawnienia" bez flagi `admin` — bez tego
        // pola trasy nie wiedziałyby, które pozycje przekazać do wspólnego slotu nawigacji,
        // kto akurat patrzy na strone. `req.konto` bywa `undefined`, gdy straznik dziala bez
        // modulu kont (patrz core/bezpieczenstwo/straznik.js), stad `?? null`.
        konto: req.konto ?? null,
        menuKonta: menuKontaDla(req.konto ?? null, { powrot: sciezkaPowrotu }),
        // Tekst alternatywny znaku w belce (OMS_LOGO_ALT); bez niego znak jest ozdobą.
        marka: { logoAlt: znak.biezace().alt },
        logoInstalacji: { wPliku: znak.wPliku, ...znak.biezace() },
        // Tryb próby (lista: komunikat demo zamiast alarmu synchronizacji) i konto gościa demo
        // (ekran logowania pokazuje jego login i hasło). Poza trybem próby `demo` jest zawsze null (core/demo.ts).
        proba: config.proba === true,
        demo: config.demo ?? null,
        // Gość demo na ekranie Ustawień — układ robi treść martwą i stawia pasek podglądu (podglad-demo.js).
        podgladDemo: req.konto?.podgladDemo === true && wUstawieniach(req.url),
      };
    });
  });
  return app;
}
