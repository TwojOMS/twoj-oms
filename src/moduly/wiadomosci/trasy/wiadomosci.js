import multipart from '@fastify/multipart';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { odczytajOdpowiedz, sprawdzNazwe, MAKS_PLIK, MAKS_PLIKOW } from '../zalaczniki.js';
import { katalogZalacznikow } from '../services/pobieranie-zalacznikow.js';
import {
  BRAK_POTWIERDZENIA,
  normalizujTrescWysylki,
  SEKUNDY_COFNIECIA,
  zapiszPlikZalacznika,
} from '../services/wysylka-odroczona.js';
import { stronaOdmowy } from '../../../core/web/odmowa.js';
import { nazwaPlikuPdf } from '../../../domena/pliki.js';
// Powrót z odmowy: do wątku, z którego przyszedł człowiek (adres w obrębie panelu).
const adresWatku = (kanal, threadId) => `/wiadomosci/${encodeURIComponent(kanal)}/${encodeURIComponent(threadId)}`;
const PREFIKS_SPRAWY = 'sprawa:';
const ZAMKNIETY_CZAT = 'Allegro zamknęło czat tej sprawy';
// Trasy Centrum wiadomosci Allegro.
//
// ⚠️ EKRAN CZYTA WYLACZNIE LUSTRO (`allegro_watki`, `allegro_wiadomosci`, `allegro_odpowiedzi`)
// i NIGDY nie dzwoni do Allegro. POST zapisuje odpowiedź, a wysyłka następuje w osobnym przebiegu.

import {
  watek,
  dowody,
  zapiszDowod,
  wiadomosciWatku,
  zalacznikiWatku,
  zamknijWatek,
} from '../../../oms/db/allegro-watki.js';
import { czyjRuch, objeteZamknieciem } from '../../../domena/czyj-ruch-watku.js';
import { STATUSY_OTWARTE } from '../services/dyskusje.js';
import { czatSprawy } from '../services/rozmowy-spraw.js';
import { kontekstRozmowy } from '../services/kontekst-rozmowy.js';
import { MAKS_ZNAKOW_WIADOMOSCI, ustawieniaFormulki } from '../../../domena/ustawienia-formulki.js';
import { filtruj, pilnosc, PROGI, RODZAJE, sortuj, trwanie, ZAKLADKI } from '../../../domena/rozmowy.js';
import { tekstZAllegro } from '../../../domena/tekst-allegro.js';
import { dzienWarszawa, fmtDataCzasKrotko, fmtKiedy } from '../../../domena/format-daty.js';
import { wczytajUstawienia } from '../../../oms/db/ustawienia.js';
import { KANALY_WKROTCE, zrodlaRozmow } from '../services/zrodla-rozmow.js';
import { wczytajSzablonyWiadomosci } from '../../../oms/db/szablony-wiadomosci.js';
import { zamowienieWatku } from '../../../oms/db/allegro-watki.js';
import { pobierzZamowienie } from '../../../oms/db/zamowienia.js';
import { tekstDoWatku } from '../szablony.js';
import { zdaniaPlatnosciTeraz } from '../zdania-platnosci.js';
import { PODPIS } from '../../../domena/potwierdzenie-zamowienia.js';
import { ciasteczkoPaskaRozmowy, pasekSchowanyZNaglowka } from '../../../domena/pasek-rozmowy.js';
import { NieczynneKontoPrzypisania, przypisz } from '../services/przypisania.js';

function dyspozycjaZalacznika(tryb, nazwa) {
  let bezpieczna;
  try {
    bezpieczna = sprawdzNazwe(nazwa).toWellFormed();
  } catch {
    bezpieczna = 'zalacznik';
  }
  const ascii = bezpieczna.replace(/[^\x20-\x7e]|["%]/g, '_');
  if (ascii === bezpieczna) return `${tryb}; filename="${ascii}"`;
  const utf8 = encodeURIComponent(bezpieczna).replace(/['()*]/g, (znak) => `%${znak.charCodeAt(0).toString(16)}`);
  return `${tryb}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

function historiaWatku(wiadomosci, dowodyWatku) {
  const wyslane = new Set(dowodyWatku.filter((d) => d.wyslany_at));
  const historia = wiadomosci.map((m) => {
    const at = Date.parse(m.utworzona_at);
    // Lustro nie zna id dowodu. Dopasowanie po treści i czasie nie dubluje odpowiedzi po odczycie z Allegro.
    const dowod =
      m.od_kupujacego || m.rola === 'ADMIN' || m.rola === 'SYSTEM'
        ? null
        : [...wyslane].find(
            (d) =>
              (at >= Date.parse(d.zapisany_at) - 1000 &&
                at <= Date.parse(d.wyslany_at) + 1000 &&
                m.tresc === tekstZAllegro(d.tresc)) ||
              // Poller zapisuje datę z lustra, także przy przesuniętym zegarze Allegro.
              (d.przejeta_at &&
                m.utworzona_at === d.wyslany_at &&
                normalizujTrescWysylki(m.tresc) === normalizujTrescWysylki(d.tresc)),
          );
    if (dowod) wyslane.delete(dowod);
    return { ...m, auto: dowod?.rodzaj === 'formulka' };
  });
  for (const d of wyslane) historia.push({ tresc: d.tresc, utworzona_at: d.wyslany_at, auto: d.rodzaj === 'formulka' });
  return historia.sort((a, b) => (Date.parse(a.utworzona_at) || 0) - (Date.parse(b.utworzona_at) || 0));
}

/** @param {unknown} wartosc @returns {import('../../../domena/rozmowy.js').FiltrKto|undefined} */
function filtrKto(wartosc) {
  if (wartosc === '' || wartosc === 'moje' || wartosc === 'nieprzypisane') return wartosc;
}

// Osobne ciasteczko na konto, jak stan paska: na wspólnym komputerze każdy ma swój wybór.
const nazwaFiltruKto = (kontoId) => (kontoId == null ? 'oms_wiadomosci_kto' : `oms_wiadomosci_kto_${kontoId}`);

function filtrKtoZNaglowka(cookie, kontoId) {
  const przedrostek = `${nazwaFiltruKto(kontoId)}=`;
  const wpis = String(cookie ?? '')
    .split(';')
    .map((w) => w.trim())
    .find((w) => w.startsWith(przedrostek));
  return filtrKto(wpis?.slice(przedrostek.length)) ?? '';
}

function zapiszFiltrKto(reply, kontoId, kto) {
  reply.header('Set-Cookie', `${nazwaFiltruKto(kontoId)}=${kto}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`);
}

function parametryListy(query = {}, domyslnaZakladka = 'do-odpowiedzi') {
  const tekst = (wartosc) => (typeof wartosc === 'string' ? wartosc.trim() : '');
  const zakladkaZQuery = ZAKLADKI.find(([id]) => id === query.zakladka)?.[0];
  const zakladka = zakladkaZQuery ?? domyslnaZakladka;
  const rodzaj = RODZAJE.find((id) => id === query.rodzaj) ?? '';
  const sort = query.sort === 'termin' || query.sort === 'najnowsze' ? query.sort : 'najdluzej';
  const kanal = tekst(query.kanal);
  const q = tekst(query.q);
  const zalaczniki = query.zal === '1';
  const parametry = new URLSearchParams();
  if (zakladkaZQuery || zakladka !== 'do-odpowiedzi') parametry.set('zakladka', zakladka);
  if (kanal) parametry.set('kanal', kanal);
  if (rodzaj) parametry.set('rodzaj', rodzaj);
  if (q) parametry.set('q', q);
  if (zalaczniki) parametry.set('zal', '1');
  if (sort !== 'najdluzej') parametry.set('sort', sort);
  if (filtrKto(query.kto) !== undefined) parametry.set('kto', query.kto);
  return { zakladka, kanal, rodzaj, sort, q, zalaczniki, parametry };
}

const queryString = (parametry) => (parametry.size ? '?' + parametry : '');
const poprawneId = (id) => typeof id === 'string' && /^[1-9]\d*$/.test(id);

function wynikWysylki(dowod) {
  if (dowod.wyslany_at || dowod.cofnieta_at) return null;
  const { blad } = dowod;
  if (!blad) {
    return dowod.przejeta_at ? { status: 200, komunikat: 'Wysyłanie…', wToku: true } : null;
  }
  // Przy zwykłej odpowiedzi usługa oznacza plik błędem przed POST-em wiadomości.
  // Klient spraw zachowuje opis etapu, gdy Allegro odrzuci deklarację albo wgranie pliku.
  const bladPrzedWysylka =
    dowod.zalaczniki.some((plik) => plik.stan === 'blad') ||
    /^Allegro: HTTP \d{3} przy \/sale\/issues\/attachments(?::|$)/.test(blad) ||
    /^Allegro: (?:nie udało się wgrać|HTTP \d{3} przy wgrywaniu) załącznika sprawy\.$/.test(blad) ||
    /^Allegro nie potwierdziło (?:deklaracji|identyfikatora wgranego) załącznika sprawy\.$/.test(blad) ||
    /^(?:Limit OMS:|Kanał Allegro nie jest skonfigurowany\.)/.test(blad);
  const kodHttp = /^(?:Allegro: )?HTTP (4\d{2})(?:\s|$)/.exec(blad)?.[1];
  if (!bladPrzedWysylka && kodHttp === '409' && dowod.thread_id.startsWith(PREFIKS_SPRAWY)) {
    return { status: 409, komunikat: ZAMKNIETY_CZAT };
  }
  if (bladPrzedWysylka || kodHttp || (!dowod.wyslij_po && !blad.startsWith('Brak potwierdzenia wysłania.'))) {
    return { status: 200, komunikat: blad, niewyslana: true };
  }
  return { status: 502, komunikat: BRAK_POTWIERDZENIA };
}

export function registerWiadomosciRoutes(app, options) {
  app.register(async (scoped) => {
    await scoped.register(multipart, {
      limits: { files: MAKS_PLIKOW, fileSize: MAKS_PLIK, fields: 2, fieldSize: 8192, parts: 7 },
      preservePath: true,
    });
    registerRoutes(scoped, options);
  });
}
function registerRoutes(
  app,
  {
    db,
    klienci = {},
    podpis = PODPIS,
    katalog = katalogZalacznikow({ OMS_DB_PATH: db.location() }),
    wysylkaOdroczona,
    teraz: zegar = () => new Date(),
  },
) {
  // Podpis może być funkcją (Ustawienia → Poczta, czytany przy każdym żądaniu) albo stałą.
  const podpisTeraz = typeof podpis === 'function' ? podpis : () => podpis;
  /**
   * „Wstaw szablon" — szablony własne z podstawionymi polami TEGO wątku. Zamówienie wątku = najnowsze
   * zamówienie z tego konta Allegro z tym samym loginem kupującego; bez niego pola z zamówienia są puste
   * (nigdy dosłowne `{…}`), a bloki zamówienia znikają. Liczone z lustra i bazy — bez zapytań do Allegro.
   */
  function szablonyWatku(w) {
    if (!w || w.typ === 'POST_PURCHASE_ISSUE') return { szablony: [], zamowienieSzablonow: null };
    const wlasne = wczytajSzablonyWiadomosci(db).wlasne;
    if (!wlasne.length) return { szablony: [], zamowienieSzablonow: null };
    const idZ = zamowienieWatku(db, w.kanal, w.interlocutor_login);
    const z = idZ ? pobierzZamowienie(db, idZ) : null;
    // „Pozdrawiamy," i stałe teksty bloków z Ustawień → Szablony wiadomości, przy każdym otwarciu wątku.
    const zdania = zdaniaPlatnosciTeraz(db);
    return {
      szablony: wlasne.map((s) => ({
        id: s.id,
        nazwa: s.nazwa,
        tekst: tekstDoWatku(z, s, { podpis: podpisTeraz(), zdania }),
      })),
      zamowienieSzablonow: z ? { id: z.id, numer: z.numer } : null,
    };
  }
  function daneListy(req, wybrana, reply) {
    const teraz = zegar();
    const wszystkie = zrodlaRozmow(db, { teraz });
    const aktualna = wszystkie.find((r) => r.kanal === wybrana?.kanal && r.id === wybrana?.threadId);
    const query = req.query;
    const opcje = parametryListy(query, aktualna?.zakladka);
    const { zakladka, kanal, rodzaj, zalaczniki, sort, q, parametry } = opcje;
    const kontoId = req.konto?.id ?? null;
    const ktoZapamietane = filtrKtoZNaglowka(req.headers.cookie, kontoId);
    const kto = filtrKto(query?.kto) ?? ktoZapamietane;
    // Wybór z adresu (przełącznik nad listą to zwykłe odnośniki) zostaje zapamiętany na następne wejście.
    if (reply && req.method === 'GET' && kto !== ktoZapamietane) zapiszFiltrKto(reply, kontoId, kto);
    const wspolne = filtruj(wszystkie, { kanal, rodzaj, zalaczniki, q });
    const pasujace = filtruj(wspolne, { kto, kontoId });
    const oczekujace = wspolne.filter((r) => r.zakladka !== 'zalatwione');
    const licznikiKto = {
      moje: filtruj(oczekujace, { kto: 'moje', kontoId }).length,
      nieprzypisane: filtruj(oczekujace, { kto: 'nieprzypisane' }).length,
    };
    const liczniki = Object.fromEntries(ZAKLADKI.map(([id]) => [id, pasujace.filter((r) => r.zakladka === id).length]));
    const wybrane = sortuj(filtruj(pasujace, { zakladka: q ? '' : zakladka }), sort);
    const limit = 500;
    return {
      wszystkie,
      aktualna,
      teraz,
      kontoId,
      kontaDoPrzypisania: db
        .prepare('SELECT id, imie, login FROM konta WHERE czynne = 1 ORDER BY imie COLLATE NOCASE, login')
        .all(),
      rozmowy: wybrane.slice(0, limit),
      liczniki,
      filtry: {
        ...opcje,
        kto,
        licznikiKto,
        suffix: queryString(parametry),
        wybrana: aktualna,
        konta: [...new Set([...Object.keys(klienci), ...wszystkie.map((r) => r.kanal)])].sort(),
        wkrotce: KANALY_WKROTCE,
        zakladki: ZAKLADKI,
        autoresponder: ustawieniaFormulki(wczytajUstawienia(db)).wlaczona,
        liczbaWynikow: wybrane.length,
        przycieto: wybrane.length > limit,
        pilnosc,
        trwanie,
        fmtDataCzasKrotko,
      },
    };
  }

  function dowodWysylkiOdroczonej(id) {
    if (!poprawneId(id)) return null;
    return db
      .prepare("SELECT * FROM allegro_odpowiedzi WHERE id = ? AND rodzaj = 'reczna' AND wyslij_po IS NOT NULL")
      .get(id);
  }

  function zalacznikiDowodu(id) {
    return db
      .prepare(
        'SELECT nazwa,mime,rozmiar,stan,blad FROM allegro_odpowiedzi_zalaczniki WHERE odpowiedz_id=? ORDER BY id',
      )
      .all(id);
  }

  function komunikatOdmowyCofniecia(dowod) {
    if (!dowod) return 'Nie znaleziono próby wysyłki';
    if (dowod.wyslany_at) return 'Już wysłane';
    if (dowod.cofnieta_at) return 'Już cofnięta';
    if (dowod.blad) {
      const wynik = wynikWysylki({ ...dowod, zalaczniki: zalacznikiDowodu(dowod.id) });
      return wynik.niewyslana ? 'Nie wysłano — nie ma czego cofać' : wynik.komunikat;
    }
    return 'Wysyłka w toku — nie da się już cofnąć';
  }

  function widokRozmowy(req, reply, status = 200, blad = null, szkic = '') {
    const { kanal, threadId } = req.params;
    const { wszystkie, aktualna: rozmowa, ...dane } = daneListy(req, req.params, reply);
    const adres = adresWatku(kanal, threadId);
    const adresPdf = adres + '/faktura.pdf';
    const czySprawa = threadId.startsWith(PREFIKS_SPRAWY);
    const w = rozmowa && !czySprawa ? watek(db, kanal, threadId) : null;
    const lista = rozmowa
      ? dowody(db, kanal, threadId).map((d) => {
          const dowod = { ...d, zalaczniki: zalacznikiDowodu(d.id) };
          const wynik = wynikWysylki(dowod);
          let adresPonowienia = null;
          if (dowod.blad && wynik && wynik.status !== 409) {
            const parametry = new URLSearchParams(dane.filtry.parametry);
            parametry.set('szkic', String(dowod.id));
            adresPonowienia = adres + queryString(parametry) + '#m-reply';
          }
          return { ...dowod, wynik, adresPonowienia };
        })
      : [];
    const wiadomosci = !rozmowa
      ? []
      : czySprawa
        ? czatSprawy(db, kanal, threadId.slice(PREFIKS_SPRAWY.length)).map((m) => ({
            ...m,
            od_kupujacego: m.rola === 'BUYER',
          }))
        : wiadomosciWatku(db, kanal, threadId);
    const szablony = szablonyWatku(rozmowa && (w ?? { kanal, interlocutor_login: rozmowa.rozmowca }));
    const wstawiony = szablony.szablony.find((s) => s.id === String(req.query?.szablon ?? ''));
    const dowod = dowodWysylkiOdroczonej(req.query?.wysylka);
    const odbiorca = dowod && wszystkie.find((r) => r.kanal === dowod.kanal && r.id === dowod.thread_id);
    const przyjetaOdpowiedz = odbiorca && !dowod.cofnieta_at ? dowod : null;
    const pozostaloMs = przyjetaOdpowiedz ? Date.parse(dowod.wyslij_po) - dane.teraz.getTime() : 0;
    const odliczanie =
      pozostaloMs > 0 && !dowod.wyslany_at && !dowod.przejeta_at && !dowod.blad
        ? {
            id: dowod.id,
            login: odbiorca.rozmowca || 'kupującego',
            wyslijPo: dowod.wyslij_po,
            maks: SEKUNDY_COFNIECIA,
            pozostalo: Math.ceil(pozostaloMs / 1000),
            postep: Math.min(SEKUNDY_COFNIECIA, pozostaloMs / 1000),
          }
        : null;
    const dowodBiezacejRozmowy = przyjetaOdpowiedz && dowod.kanal === kanal && dowod.thread_id === threadId;
    const wynik = dowodBiezacejRozmowy
      ? lista.find((d) => d.id === dowod.id)?.wynik
      : przyjetaOdpowiedz && wynikWysylki({ ...dowod, zalaczniki: zalacznikiDowodu(dowod.id) });
    const zrodloSzkicu = lista.find((d) => (d.cofnieta_at || d.adresPonowienia) && String(d.id) === req.query?.szkic);
    const szkicPoBledzie = wynik?.niewyslana && dowodBiezacejRozmowy ? dowod.tresc : '';
    const statusWidoku = status === 200 ? (wynik?.status ?? status) : status;
    const kontekst = rozmowa ? kontekstRozmowy(db, rozmowa) : null;
    return reply.code(rozmowa ? statusWidoku : 404).view('wiadomosc-watek.ejs', {
      title: 'Wiadomości',
      szerokosc: 'tabela',
      progiWiadomosci: PROGI,
      ...dane,
      rozmowa,
      czySprawa,
      w,
      lista,
      blad,
      stan: w ? czyjRuch(w, lista) : null,
      zamknieta: objeteZamknieciem(w),
      adres,
      adresAllegro: czySprawa
        ? 'https://allegro.pl/dyskusje'
        : 'https://allegro.pl/moje-allegro/sprzedaz/centrum-wiadomosci',
      korespondencja: historiaWatku(wiadomosci, lista),
      zalaczniki: rozmowa ? zalacznikiWatku(db, kanal, threadId) : [],
      kontekst,
      adresPdfFaktury: adresPdf,
      nazwaPdfFaktury: kontekst?.zamowienie?.faktura?.maPdf
        ? nazwaPlikuPdf('Faktura', kontekst.zamowienie.faktura.numer)
        : null,
      pasekSchowany: pasekSchowanyZNaglowka(req.headers.cookie, req.konto?.id),
      szkic: zrodloSzkicu?.tresc ?? wstawiony?.tekst ?? (szkic || szkicPoBledzie),
      maks: MAKS_ZNAKOW_WIADOMOSCI,
      odliczanie,
      przyjetaOdpowiedz,
      wynikPozaWatkiem: dowodBiezacejRozmowy ? null : wynik,
      fmtDataCzasKrotko,
      fmtKiedy,
      dzienWarszawa,
      trwanie,
      ...szablony,
    });
  }

  app.get('/wiadomosci', async (req, reply) => {
    const { wszystkie, aktualna, ...dane } = daneListy(req, undefined, reply);
    return reply.view('wiadomosci.ejs', {
      title: 'Wiadomości',
      szerokosc: 'tabela',
      progiWiadomosci: PROGI,
      ...dane,
      pasekSchowany: pasekSchowanyZNaglowka(req.headers.cookie, req.konto?.id),
    });
  });
  app.post('/wiadomosci/pasek', async (req, reply) => {
    const stan = req.body?.stan;
    if (stan !== 'schowany' && stan !== 'otwarty') return reply.code(400).send();
    return reply.header('Set-Cookie', ciasteczkoPaskaRozmowy(stan, req.konto?.id)).code(204).send();
  });
  app.get('/wiadomosci/:kanal/:threadId', async (req, reply) => widokRozmowy(req, reply));

  app.get('/wiadomosci/:kanal/:threadId/zalacznik/:id', async (req, reply) => {
    const { kanal, threadId, id } = req.params;
    const zalacznik = db
      .prepare(
        `SELECT nazwa, mime, sha256 FROM allegro_wiadomosci_zalaczniki
        WHERE id = ? AND kanal = ? AND thread_id = ? AND stan = 'pobrany'`,
      )
      .get(id, kanal, threadId);
    if (zalacznik?.sha256?.length !== 64 || /[^a-f0-9]/.test(zalacznik.sha256)) return reply.code(404).send();

    let plik;
    try {
      plik = await open(
        join(katalog, zalacznik.sha256),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      if (!(await plik.stat()).isFile()) {
        await plik.close();
        return reply.code(404).send();
      }
    } catch (e) {
      await plik?.close();
      if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(e.code)) return reply.code(404).send();
      throw e;
    }

    const tryb = req.query?.pobierz === '1' ? 'attachment' : 'inline';
    if (tryb === 'inline' && req.query?.podglad === '1' && zalacznik.mime === 'application/pdf') {
      reply
        .header('X-Frame-Options', 'SAMEORIGIN')
        .header('Content-Security-Policy', "sandbox; frame-ancestors 'self'");
    } else if (tryb === 'inline') {
      reply.header('Content-Security-Policy', 'sandbox');
    }
    return reply
      .type(zalacznik.mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', dyspozycjaZalacznika(tryb, zalacznik.nazwa))
      .header('Cache-Control', 'private')
      .send(plik.createReadStream());
  });

  app.post('/wiadomosci/:kanal/:threadId/odpowiedz', async (req, reply) => {
    const { kanal, threadId } = req.params;
    const czySprawa = threadId.startsWith(PREFIKS_SPRAWY);
    const issueId = czySprawa ? threadId.slice(PREFIKS_SPRAWY.length) : null;
    const w = czySprawa ? null : watek(db, kanal, threadId);
    const wroc = adresWatku(kanal, threadId);
    const odmowaSprawy = (status, komunikat) =>
      stronaOdmowy(reply, status, komunikat, {
        tytul: 'Odpowiedź w sprawie nie została wysłana',
        napisWroc: 'Wróć do sprawy',
        wroc,
      });
    if (!czySprawa && !w)
      return stronaOdmowy(reply, 404, 'Nie ma takiego wątku.', {
        tytul: 'Nie ma takiego wątku',
        napisWroc: 'Wróć do wiadomości',
        wroc: '/wiadomosci',
      });

    // Odpowiedź na problem z zakupem wymaga właściwej sprawy z /sale/issues.
    if (w?.typ === 'POST_PURCHASE_ISSUE') {
      return stronaOdmowy(reply, 400, 'To problem z zakupem — odpowiedz w Allegro, nie stąd.', {
        tytul: 'Odpowiedz w Allegro',
        napisWroc: 'Wróć do wątku',
        wroc,
      });
    }
    let odpowiedz;
    try {
      odpowiedz = await odczytajOdpowiedz(req);
    } catch (error) {
      if (czySprawa)
        return odmowaSprawy(400, 'Nie wysłano: nie odczytano załączników. Sprawdź formaty i limity plików.');
      return widokRozmowy(
        req,
        reply,
        400,
        'Nie odczytano załączników. Sprawdź formaty, limit 5 plików / 5 MiB każdy / 20 MiB łącznie i wybierz pliki ponownie.',
        String(error.szkic ?? req.body?.tresc ?? ''),
      );
    }
    function odmowaNieaktywnejSprawy() {
      if (!czySprawa) return null;
      const sprawa = db
        .prepare('SELECT czat_aktywny, status FROM allegro_sprawy WHERE kanal = ? AND issue_id = ?')
        .get(kanal, issueId);
      if (!sprawa) return odmowaSprawy(404, 'Panel nie zna tej sprawy.');
      if (!sprawa.czat_aktywny || !STATUSY_OTWARTE.includes(sprawa.status)) return odmowaSprawy(409, ZAMKNIETY_CZAT);
      return null;
    }
    const odmowa = odmowaNieaktywnejSprawy();
    if (odmowa) return odmowa;

    const { tresc, pliki } = odpowiedz;
    if (!tresc.trim() || tresc.length > MAKS_ZNAKOW_WIADOMOSCI) {
      const komunikat = 'Wpisz treść odpowiedzi, najwyżej ' + MAKS_ZNAKOW_WIADOMOSCI + ' znaków.';
      if (czySprawa) return odmowaSprawy(400, komunikat);
      return widokRozmowy(req, reply, 400, komunikat, tresc);
    }
    if (!klienci[kanal])
      return stronaOdmowy(reply, 503, 'Kanał Allegro nie jest skonfigurowany.', {
        tytul: 'Kanał Allegro nie jest skonfigurowany',
        napisWroc: 'Wróć do wątku',
        wroc,
      });

    const kolejka = odpowiedz.nastepna === '1' ? daneListy(req, req.params) : null;
    const indeks = kolejka?.rozmowy.indexOf(kolejka.aktualna) ?? -1;
    const nastepna = indeks < 0 ? null : kolejka.rozmowy[indeks + 1];

    if (pliki.length) {
      try {
        for (const p of pliki) await zapiszPlikZalacznika(katalog, p.sha256, p.bajty);
      } catch {
        return widokRozmowy(req, reply, 500, 'Nie zapisano załączników. Wybierz pliki i spróbuj ponownie.', tresc);
      }
      // Podczas zapisu plików poller mógł zamknąć czat.
      const odmowa = odmowaNieaktywnejSprawy();
      if (odmowa) return odmowa;
    }

    // Po zatwierdzeniu dowodu zegar może wysłać odpowiedź także po restarcie.
    const teraz = zegar();
    const wyslijPo = new Date(teraz.getTime() + SEKUNDY_COFNIECIA * 1000).toISOString();
    let dowod;
    try {
      db.exec('BEGIN IMMEDIATE');
      try {
        dowod = zapiszDowod(db, { kanal, threadId, rodzaj: 'reczna', tresc }, teraz.toISOString());
        db.prepare('UPDATE allegro_odpowiedzi SET wyslij_po = ? WHERE id = ?').run(wyslijPo, dowod.id);
        for (const p of pliki) {
          db.prepare(
            'INSERT INTO allegro_odpowiedzi_zalaczniki(odpowiedz_id,nazwa,mime,rozmiar,sha256) VALUES(?,?,?,?,?)',
          ).run(dowod.id, p.nazwa, p.mime, p.rozmiar, p.sha256);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    } catch (e) {
      return stronaOdmowy(reply, 409, `Nie zapisano dowodu wysyłki, więc nic nie wysłano: ${e.message}`, {
        tytul: 'Odpowiedź nie została wysłana',
        napisWroc: 'Wróć do wątku',
        wroc,
      });
    }

    wysylkaOdroczona.zaplanuj(dowod.id);
    const { parametry } = kolejka?.filtry ?? parametryListy(req.query);
    parametry.set('wysylka', String(dowod.id));
    return reply.redirect((nastepna ? adresWatku(nastepna.kanal, nastepna.id) : wroc) + queryString(parametry));
  });

  app.post('/wiadomosci/odpowiedz/:id/cofnij', async (req, reply) => {
    const dowod = dowodWysylkiOdroczonej(req.params.id);
    const wroc = dowod ? adresWatku(dowod.kanal, dowod.thread_id) : '/wiadomosci';
    const { parametry } = parametryListy(req.query);
    if (!dowod || !wysylkaOdroczona.cofnij(dowod.id)) {
      // Przejęcie mogło wygrać między pierwszym odczytem a próbą cofnięcia.
      const aktualny = dowodWysylkiOdroczonej(req.params.id);
      return stronaOdmowy(reply, 409, komunikatOdmowyCofniecia(aktualny), {
        tytul: 'Nie można cofnąć odpowiedzi',
        napisWroc: 'Wróć do wiadomości',
        wroc: wroc + queryString(parametry),
      });
    }
    parametry.set('szkic', String(dowod.id));
    return reply.redirect(wroc + queryString(parametry));
  });

  // RECZNE „ZALATWIONE": sa watki, w ktorych kupujacy
  // napisal na koniec „Dziekuje" i nie ma na co odpisywac. Panel nie ma jak odroznic
  // podziekowania od pytania, wiec te jedna rzecz musi mu powiedziec czlowiek.
  //
  // ⚠️⚠️ NIC NIE WYCHODZI DO ALLEGRO. To zmiana WYLACZNIE u nas: kupujacy nie ma prawa
  // dostac wiadomosci dlatego, ze ktos posprzatal sobie kolejke.
  app.post('/wiadomosci/:kanal/:threadId/zalatwione', async (req, reply) => {
    const { kanal, threadId } = req.params;
    return reply.redirect(
      adresWatku(kanal, threadId) + '/zamknij' + queryString(parametryListy(req.query).parametry),
      308,
    );
  });

  function zmienZamkniecie(req, reply, zamknij) {
    const { kanal, threadId } = req.params;
    if (threadId.startsWith(PREFIKS_SPRAWY)) {
      return stronaOdmowy(reply, 409, 'Stan sprawy zmienia się w Allegro.', {
        tytul: 'Nie można oznaczyć sprawy jako załatwionej',
        napisWroc: 'Wróć do sprawy',
        wroc: adresWatku(kanal, threadId),
      });
    }
    const w = watek(db, kanal, threadId);
    if (!w)
      return stronaOdmowy(reply, 404, 'Panel nie zna tego wątku.', {
        tytul: 'Nie ma takiego wątku',
        napisWroc: 'Wróć do wiadomości',
        wroc: '/wiadomosci',
      });
    // ⚠️ BEZ DATY NIE MA CZEGO ZAKOTWICZYC. Zamkniecie obejmuje stan NA CHWILE klikniecia,
    // wiec bez daty albo uciszyloby watek na zawsze, albo nie zrobilo nic. Odmowa jest
    // uczciwsza niz jedno i drugie.
    if (zamknij && !w.last_message_date_time) {
      return stronaOdmowy(reply, 409, 'Wątek nie ma daty ostatniej wiadomości — nie ma czego zamknąć.', {
        tytul: 'Nie można oznaczyć jako załatwione',
        napisWroc: 'Wróć do wątku',
        wroc: adresWatku(kanal, threadId),
      });
    }
    if (zamknij) zamknijWatek(db, kanal, threadId, w.last_message_date_time, new Date().toISOString());
    else db.prepare('DELETE FROM allegro_zamkniecia WHERE kanal = ? AND thread_id = ?').run(kanal, threadId);
    const { parametry } = parametryListy(req.query);
    // Po zmianie stanu GET dobiera zakładkę rozmowy, zachowując filtry kolejki.
    parametry.delete('zakladka');
    return reply.redirect(adresWatku(kanal, threadId) + queryString(parametry));
  }
  app.post('/wiadomosci/:kanal/:threadId/zamknij', (req, reply) => zmienZamkniecie(req, reply, true));
  app.post('/wiadomosci/:kanal/:threadId/otworz', (req, reply) => zmienZamkniecie(req, reply, false));
  app.post('/wiadomosci/:kanal/:threadId/przypisz', (req, reply) => {
    const { kanal, threadId } = req.params;
    const przypisal = req.konto?.id;
    const adres = adresWatku(kanal, threadId) + queryString(parametryListy(req.query).parametry);
    if (przypisal == null) {
      return stronaOdmowy(reply, 403, 'Zaloguj się na konto użytkownika, aby przypisać rozmowę.', {
        wroc: adres,
        napisWroc: 'Wróć do rozmowy',
      });
    }
    const rozmowa = threadId.startsWith(PREFIKS_SPRAWY)
      ? db
          .prepare('SELECT 1 FROM allegro_sprawy WHERE kanal = ? AND issue_id = ?')
          .get(kanal, threadId.slice(PREFIKS_SPRAWY.length))
      : watek(db, kanal, threadId);
    if (!rozmowa) {
      return stronaOdmowy(reply, 404, 'Panel nie zna tej rozmowy.', {
        wroc: '/wiadomosci',
        napisWroc: 'Wróć do wiadomości',
      });
    }

    const wartosc = req.body?.konto;
    const konto = typeof wartosc === 'number' ? String(wartosc) : wartosc;
    const kontoId = konto === 'ja' ? przypisal : konto === '' ? null : poprawneId(konto) ? Number(konto) : NaN;
    try {
      if (kontoId !== null && !Number.isSafeInteger(kontoId)) {
        throw new NieczynneKontoPrzypisania('Wybierz istniejące, czynne konto.');
      }
      przypisz(db, { kanal, rozmowaId: threadId, kontoId, przypisal, teraz: zegar().toISOString() });
    } catch (blad) {
      if (!(blad instanceof NieczynneKontoPrzypisania)) throw blad;
      return stronaOdmowy(reply, 400, blad.message, { wroc: adres, napisWroc: 'Wróć do rozmowy' });
    }
    return reply.redirect(adres);
  });
}
