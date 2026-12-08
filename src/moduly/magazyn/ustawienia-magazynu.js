// Magazyn → Ustawienia — przełącznik „Włącz stany magazynowe”, kolejność źródeł treści, odnośnik do parametrów kart
// i szablony opisów Allegro.
// Reguły i zapis przełącznika siedzą w rdzeniu (oms/db/stany-magazynowe.js); ta trasa tylko pokazuje i przełącza.
//
// Kto może przełączyć: strażnik (`ekranDlaAdresu` mapuje `/magazyn/ustawienia` na uprawnienie „ustawienia”) wpuszcza wyłącznie konto z uprawnieniem „ustawienia”,
// a gościa demo w podglądzie zatrzymuje na każdym POST-cie (core/bezpieczenstwo/podglad-demo.js) — tu nie
// powtarzamy żadnej z tych blokad. Zapis stanów i szablonów opisów dodatkowo wymaga administratora (403 `stronaOdmowy`).
import { przelacznikStanow, przelaczStany } from '../../oms/db/stany-magazynowe.js';
import { listaProducentow } from '../../oms/db/producenci.js';
import { stronaOdmowy } from '../../core/web/odmowa.js';
import { registerParametrowKartRoutes } from './parametry-kart-ustawienia.js';
import { kolejnoscZrodel, polaczeniaZrodel, zapiszKolejnoscZrodel } from './services/kolejnosc-zrodel.js';
import {
  listaSzablonowOpisow,
  szablonOpisuPoId,
  usunSzablonOpisu,
  zapiszSzablonOpisu,
} from './services/szablony-opisow.js';
import { daneEdytoraOpisu, odczytajOpis, zmienSekcje } from './opis.js';

const KOMUNIKATY = {
  wlaczono: 'Stany magazynowe są włączone. Ustal stan otwarcia i zatwierdź podgląd ilości w kanałach.',
  wylaczono: 'Stany magazynowe są wyłączone.',
  bez_zmian: 'Nic się nie zmieniło — stany były już w tym położeniu.',
};

/** Liczba producentów GPSR i nazwa domyślnego (`null`, gdy żaden nie jest domyślny). */
function podsumowanieProducentow(db) {
  const lista = listaProducentow(db);
  return { liczba: lista.length, domyslny: lista.find((p) => p.domyslny)?.nazwa ?? null };
}

const SZABLONY = '/magazyn/ustawienia/szablony-opisow';
const KOMUNIKATY_SZABLONOW = {
  dodano: 'Zapisano nowy szablon.',
  zmieniono: 'Zapisano zmiany szablonu.',
  usunieto: 'Usunięto szablon.',
};
// Sloty zdjęć szablonu: na karcie `karta:N` zamienia się na N-te zdjęcie galerii (services/szablony-opisow.js).
const SLOTY_SZABLONU = [
  { adres: '', etykieta: 'Pusty slot' },
  ...Array.from({ length: 6 }, (_, i) => ({
    adres: `karta:${i + 1}`,
    etykieta: `Zdjęcie ${i + 1} z karty${i === 0 ? ' (główne)' : ''}`,
  })),
];
const tekstPola = (w) => (typeof w === 'string' ? w : '');
const sekcjiSzablonu = (n) =>
  n === 1 ? '1 sekcja' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? `${n} sekcje` : `${n} sekcji`;

/** Sekcje do formularza edytora: każdy element ma napisy `typ`, `html`, `adres` (jak `daneOpisu`). */
function sekcjeFormularza(sekcje) {
  return (Array.isArray(sekcje) ? sekcje : []).map((s) => ({
    elementy: (Array.isArray(s?.elementy) ? s.elementy : []).map((e) => ({
      typ: typeof e?.typ === 'string' ? e.typ : '',
      html: typeof e?.html === 'string' ? e.html : '',
      adres: typeof e?.adres === 'string' ? e.adres : '',
    })),
  }));
}

/** Edytor szablonu: sloty `karta:N` zamiast galerii (bez podglądu), bez listy szablonów do wstawienia. */
function opisSzablonu(sekcje, blad) {
  return {
    sekcje,
    zdjecia: SLOTY_SZABLONU,
    podglad: [],
    blad,
    edytor: { json: daneEdytoraOpisu({ sekcje, zdjecia: SLOTY_SZABLONU, trybSzablonu: true }) },
  };
}

/**
 * @param {import('fastify').FastifyInstance} app
 * @param {{ db: import('node:sqlite').DatabaseSync, teraz?: () => Date }} o
 */
export function registerUstawieniaMagazynuRoutes(app, { db, teraz = () => new Date() }) {
  // Dawne adresy w Ustawieniach: GET przenosi na nowy adres (z resztą ścieżki i zapytaniem), a POST zostaje bez trasy
  // (404) — formularz z otwartej starej karty nie ma się po cichu wykonać pod innym adresem.
  const przekieruj = async (req, reply) => {
    // Z parametru trasy, nie z surowego adresu: `/ustawienia/%6Dagazyn/…` inaczej przekierowałby sam na siebie.
    const reszta = req.params['*'] ? `/${req.params['*'].split('/').map(encodeURIComponent).join('/')}` : '';
    const zapytanie = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    return reply.code(301).redirect(`/magazyn/ustawienia${reszta}${zapytanie}`);
  };
  app.get('/ustawienia/magazyn', przekieruj);
  app.get('/ustawienia/magazyn/*', przekieruj);
  registerParametrowKartRoutes(app, { db });
  const liczniki = () => {
    const maRejestr = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'oferty_kanalow'").get();
    if (!maRejestr) return { zarzadzane: 0, przejete: 0 };
    return db
      .prepare(
        `SELECT COUNT(CASE WHEN tryb = 'zarzadzana' THEN 1 END) zarzadzane,
      COUNT(CASE WHEN tryb = 'obserwowana' AND ilosc_z_oms = 1 THEN 1 END) przejete FROM oferty_kanalow`,
      )
      .get();
  };
  app.get('/magazyn/ustawienia', async (req, reply) => {
    const przelacznik = przelacznikStanow(db);
    return reply.view('magazyn-ustawienia.ejs', {
      title: 'Stany magazynowe',
      przelacznik,
      liczniki: przelacznik.wlaczone ? liczniki() : { zarzadzane: 0, przejete: 0 },
      zrodla: kolejnoscZrodel(db).map((klucz) => polaczeniaZrodel(db).find((p) => p.klucz === klucz)),
      producenci: podsumowanieProducentow(db),
      szablonyOpisow: Number(db.prepare('SELECT COUNT(*) AS n FROM szablony_opisow').get()?.n ?? 0),
      // Było już kiedyś włączone — ponowne włączenie zacznie liczyć od nowa (ostrzeżenie przy przycisku).
      bylWlaczony: przelacznik.historia.some((w) => w.wlaczone),
      zapisano:
        req.query?.zapisano === 'zrodla'
          ? 'Zapisano kolejność źródeł treści karty.'
          : (KOMUNIKATY[req.query?.zapisano] ?? null),
    });
  });

  // Uprawnienie, podgląd demo i CSRF jak przy stanach (patrz nagłówek pliku).
  app.post('/magazyn/ustawienia/zrodla', async (req, reply) => {
    const lista = req.body?.kolejnosc;
    const kolejnosc = typeof lista === 'string' ? [lista] : lista;
    try {
      if (req.body?.przesun !== undefined) {
        const przesun = String(req.body.przesun);
        const granica = przesun.indexOf(':');
        const kierunek = przesun.slice(0, granica);
        const klucz = przesun.slice(granica + 1);
        const indeks = Array.isArray(kolejnosc) ? kolejnosc.indexOf(klucz) : -1;
        const cel = indeks + (kierunek === 'wyzej' ? -1 : 1);
        if (!['wyzej', 'nizej'].includes(kierunek) || indeks < 0 || cel < 0 || cel >= kolejnosc.length) {
          throw new Error('Kolejność musi wskazywać połączenie i dostępny kierunek przesunięcia.');
        }
        [kolejnosc[indeks], kolejnosc[cel]] = [kolejnosc[cel], kolejnosc[indeks]];
      }
      zapiszKolejnoscZrodel(db, kolejnosc);
    } catch (e) {
      if (!(e instanceof Error) || !e.message.startsWith('Kolejność musi')) throw e;
      return stronaOdmowy(reply, 400, e.message, {
        tytul: 'Nie udało się zapisać kolejności źródeł',
        wroc: '/magazyn/ustawienia',
        napisWroc: 'Wróć do ustawień magazynu',
      });
    }
    return reply.code(303).redirect('/magazyn/ustawienia?zapisano=zrodla#ust-zrodla');
  });

  app.post('/magazyn/ustawienia/stany', async (req, reply) => {
    if (req.konto?.admin !== true)
      return stronaOdmowy(reply, 403, 'Tylko administrator może przełączać stany.', {
        tytul: 'Stany magazynowe',
        wroc: '/magazyn/ustawienia',
        napisWroc: 'Wróć do ustawień magazynu',
      });
    const wartosc = String(req.body?.wlacz ?? '');
    if (wartosc !== '1' && wartosc !== '0') {
      return stronaOdmowy(reply, 400, 'Pole „wlacz” musi mieć wartość 1 albo 0.', {
        tytul: 'Nie udało się zmienić stanów magazynowych',
        wroc: '/magazyn/ustawienia',
        napisWroc: 'Wróć do ustawień magazynu',
      });
    }
    const wlacz = wartosc === '1';
    const { zarzadzane, przejete } = liczniki();
    if (!wlacz && przelacznikStanow(db).wlaczone && zarzadzane + przejete > 0 && req.body?.rozumiem !== '1') {
      return stronaOdmowy(
        reply,
        400,
        `${zarzadzane} ofert wróci do stałej ilości, ${przejete} przejętych przestanie być synchronizowanych. Zaznacz „Rozumiem”.`,
        { tytul: 'Potwierdź wyłączenie stanów', wroc: '/magazyn/ustawienia', napisWroc: 'Wróć do ustawień magazynu' },
      );
    }
    const konto = req.konto ? { id: req.konto.id ?? null, login: req.konto.login ?? null } : null;
    const { zmieniono } = przelaczStany(db, { wlacz, konto });
    const zapisano = !zmieniono ? 'bez_zmian' : wlacz ? 'wlaczono' : 'wylaczono';
    return reply.code(303).redirect(`/magazyn/ustawienia?zapisano=${zapisano}`);
  });

  // Szablony opisów Allegro: ekran działa bez JS na edytorze serwerowym opisu karty (opis.js), zdjęcia to sloty.
  const tylkoAdmin = (req, reply) =>
    req.konto?.admin === true
      ? null
      : stronaOdmowy(reply, 403, 'Tylko administrator może zmieniać szablony opisów.', {
          tytul: 'Szablony opisów Allegro',
          wroc: SZABLONY,
          napisWroc: 'Wróć do szablonów opisów',
        });
  const brakSzablonu = (reply) =>
    stronaOdmowy(reply, 404, 'Nie ma takiego szablonu — mógł zostać usunięty.', {
      tytul: 'Szablony opisów Allegro',
      wroc: SZABLONY,
      napisWroc: 'Wróć do szablonów opisów',
    });

  const ekranSzablonow = (req, reply, { status = 200, wybrany, pola, sekcje, blad = null, usun = false }) =>
    reply.code(status).view('magazyn-szablony-opisow.ejs', {
      title: 'Szablony opisów Allegro',
      arkuszKartyMagazynu: true,
      okruszki: [
        { tekst: 'Magazyn', href: '/magazyn' },
        { tekst: 'Ustawienia', href: '/magazyn/ustawienia' },
        { tekst: 'Szablony opisów Allegro' },
      ],
      adres: SZABLONY,
      szablony: listaSzablonowOpisow(db).map((s) => ({ ...s, opisSekcji: sekcjiSzablonu(s.liczbaSekcji) })),
      wybrany,
      pola,
      opisKarty: opisSzablonu(sekcjeFormularza(sekcje), blad),
      blad,
      usun,
      mozeZapisywac: req.konto?.admin === true,
      zapisano: KOMUNIKATY_SZABLONOW[req.query?.zapisano] ?? null,
    });

  app.get(SZABLONY, async (req, reply) => {
    const nowy = req.query?.nowy === '1';
    const id = req.query?.id;
    let wybrany = null;
    if (!nowy && id !== undefined && id !== '') {
      wybrany = szablonOpisuPoId(db, id);
      if (!wybrany) return brakSzablonu(reply);
    }
    if (!nowy && !wybrany) wybrany = listaSzablonowOpisow(db)[0] ?? null;
    return ekranSzablonow(req, reply, {
      wybrany,
      pola: { nazwa: wybrany?.nazwa ?? '', opisKrotki: wybrany?.opisKrotki ?? '' },
      sekcje: wybrany?.sekcje ?? [
        {
          elementy: [
            { typ: 'tekst', html: '' },
            { typ: 'zdjecie', adres: 'karta:1' },
          ],
        },
      ],
      usun: wybrany !== null && req.query?.usun === '1',
    });
  });

  // Puste `id` — nowy szablon, inaczej zapis zmian. Akcje edytora (dodaj, usuń, przesuń sekcję) tylko pokazują
  // formularz ponownie; zapisuje wyłącznie „Zapisz szablon”.
  app.post(SZABLONY, async (req, reply) => {
    const odmowa = tylkoAdmin(req, reply);
    if (odmowa) return odmowa;
    const b = req.body ?? {};
    const idPola = tekstPola(b.id).trim();
    const wybrany = idPola === '' ? null : szablonOpisuPoId(db, idPola);
    if (idPola !== '' && !wybrany) return brakSzablonu(reply);
    const pola = { nazwa: tekstPola(b.nazwa), opisKrotki: tekstPola(b.opis_krotki) };
    let sekcje;
    try {
      sekcje = sekcjeFormularza(odczytajOpis(b)?.sekcje);
    } catch {
      return ekranSzablonow(req, reply, {
        status: 422,
        wybrany,
        pola,
        sekcje: wybrany?.sekcje ?? [],
        blad: 'Nieprawidłowe sekcje szablonu. Sprawdź listę sekcji i elementów.',
      });
    }
    const akcja = b.akcja ?? 'zapisz';
    if (akcja !== 'zapisz') {
      const opis = { sekcje };
      if (typeof akcja === 'string' && zmienSekcje(opis, akcja))
        return ekranSzablonow(req, reply, { wybrany, pola, sekcje: opis.sekcje });
      return ekranSzablonow(req, reply, {
        status: 400,
        wybrany,
        pola,
        sekcje,
        blad: 'Nieznana operacja edytora szablonu.',
      });
    }
    const wynik = zapiszSzablonOpisu(db, {
      id: wybrany?.id ?? null,
      nazwa: pola.nazwa,
      opisKrotki: pola.opisKrotki,
      sekcje,
      aktor: req.konto?.login ?? null,
      teraz: teraz(),
    });
    if ('blad' in wynik) {
      if (wybrany && !szablonOpisuPoId(db, wybrany.id)) return brakSzablonu(reply);
      return ekranSzablonow(req, reply, { status: 422, wybrany, pola, sekcje, blad: wynik.blad });
    }
    const zapisano = wybrany ? 'zmieniono' : 'dodano';
    return reply.code(303).redirect(`${SZABLONY}?id=${wynik.szablon.id}&zapisano=${zapisano}`);
  });

  // Potwierdzenie usunięcia pokazuje GET `?id=…&usun=1` (bez `confirm()`, działa bez JS).
  app.post(`${SZABLONY}/:id/usun`, async (req, reply) => {
    const odmowa = tylkoAdmin(req, reply);
    if (odmowa) return odmowa;
    if (!usunSzablonOpisu(db, req.params.id)) return brakSzablonu(reply);
    return reply.code(303).redirect(`${SZABLONY}?zapisano=usunieto`);
  });
}
