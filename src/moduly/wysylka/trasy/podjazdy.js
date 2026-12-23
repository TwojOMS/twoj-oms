import { dzienWarszawa, fmtKiedy } from '../../../domena/format-daty.js';
import { ktoKlikal } from '../../zamowienia/lista.js';
import { stronaOdmowy } from '../../../core/web/odmowa.js';
import { nazwaKuriera, opisTerminu, opisStanu } from '../../../domena/podjazdy.js';
import { nazwaDostawy } from '../../../domena/wysylka.js';
import { przewoznikWiersza } from '../../../domena/przewoznik-przesylki.js';
import { klientListy } from '../../../domena/klient-listy.js';
import { rodzajKanalu } from '../../../domena/kanaly.js';
import { KRAJE_PRODUCENTA } from '../../../domena/producenci.js';
import { POLA_PACZEK, PRZEWOZNIK_DPD_UMOWA, ETYKIETA_DPD_UMOWA, KURIER_DPD } from '../services/podjazdy-dpd.js';

// Zlecenie albo grupa podglądu kuriera DPD z umowy własnej (inne pola i szczegóły niż podjazd Allegro).
const zUmowyDpd = (x) => x?.przewoznik === PRZEWOZNIK_DPD_UMOWA || x?.rodzaj === PRZEWOZNIK_DPD_UMOWA;

// Odmowy tras podjazdów w układzie OMS (status i tekst bez zmian).
// Nazwa kuriera (ALLEGRO_ONE_KURIER → „Allegro One Kurier”), termin i stan podjazdu po polsku w widokach.
const POMOCNICY = { nazwaKuriera, opisTerminu, opisStanu, zUmowyDpd };
const TYTUL = 'Podjazdy kurierów';
const LISTA = { wroc: '/przesylki', napisWroc: 'Wróć do listy przesyłek' };
const bezKont = (reply) =>
  stronaOdmowy(reply, 503, 'Konta Allegro są niedostępne.', { tytul: 'Podjazdy Allegro są niedostępne', ...LISTA });
// Adres odbioru: Polska i pozostałe państwa UE.
const KRAJE = KRAJE_PRODUCENTA.filter((k) => k.ue);

const lista = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const polaAdresu = ['name', 'street', 'postalCode', 'city', 'countryCode', 'email', 'phone'];
const adresZ = (source) => Object.fromEntries(polaAdresu.map((k) => [k, source?.[k] ?? '']));
const adresKompletny = (adres) => polaAdresu.every((k) => String(adres?.[k] ?? '').trim());
const dzien = /^\d{4}-\d{2}-\d{2}$/;
// Parametry paczek zamówienia kuriera DPD z formularza; pole nieobecne zostaje z podglądu.
const paczkiZ = (body) => {
  const obecne = POLA_PACZEK.filter((k) => body?.[k] != null);
  return obecne.length ? Object.fromEntries(obecne.map((k) => [k, body[k]])) : null;
};

const odczytJson = (tekst) => {
  try {
    return JSON.parse(tekst ?? 'null');
  } catch {
    return null;
  }
};

// Etykieta konta z definicji kanałów; kanał bez etykiety zostaje kluczem.
const etykietaKonta = (definicje, klucz) => definicje().find((d) => d.klucz === klucz)?.etykieta || klucz;

// Konto grupy DPD z umowy = nazwa integracji DPD z Ustawień (bez sekretów); bez zapisu — „DPD”.
function nazwaIntegracjiDpd(db) {
  const wiersz = db.prepare('SELECT ustawienia_json FROM konfiguracja_integracji WHERE integracja = ?').get(KURIER_DPD);
  const nazwa = odczytJson(wiersz?.ustawienia_json)?.nazwa;
  return typeof nazwa === 'string' && nazwa.trim() ? nazwa.trim() : 'DPD';
}
const kontoZlecenia = (db, definicje, x) => (zUmowyDpd(x) ? nazwaIntegracjiDpd(db) : etykietaKonta(definicje, x.kanal));

// „Terminy ważne do 15:48” dziś, w inny dzień data po polsku.
const waznoscPodgladu = (wygasaAt) => fmtKiedy(wygasaAt).replace(/^dziś /, '');

function wybrane(db, ids, definicje) {
  return lista(ids)
    .map(Number)
    .filter(Number.isSafeInteger)
    .map((id) =>
      db
        .prepare(
          `
    SELECT p.id, p.numer_listu, p.kurier, p.carrier_allegro, p.zamowienie_id, z.numer AS numer_zamowienia, z.sklep,
      z.klient_json, z.metoda_wysylki, z.metoda_wysylki_nazwa, z.pobranie, z.wysylka_reczna_json
    FROM przesylki p JOIN zamowienia z ON z.id=p.zamowienie_id WHERE p.id=?`,
        )
        .get(id),
    )
    .filter(Boolean)
    .map((p) => {
      const klient = klientListy(odczytJson(p.klient_json), rodzajKanalu(p.sklep, definicje()));
      const przewoznik = przewoznikWiersza(p, p);
      return {
        id: p.id,
        numer_listu: p.numer_listu,
        zamowienie_id: p.zamowienie_id,
        numer_zamowienia: p.numer_zamowienia,
        kupujacy: klient.nazwa || klient.login,
        usluga: nazwaDostawy(p),
        plakietka: przewoznik?.klucz ?? null,
        konto: etykietaKonta(definicje, p.sklep),
      };
    });
}

// Paczki grupy podglądu z numerem zamówienia (snapshot podglądu ma tylko numer listu i ID przesyłki).
function zZamowieniami(db, definicje, podglad) {
  const zamowienie = db.prepare(
    'SELECT z.id, z.numer FROM przesylki p JOIN zamowienia z ON z.id = p.zamowienie_id WHERE p.id = ?',
  );
  return {
    ...podglad,
    grupy: (podglad.grupy ?? []).map((g) => ({
      ...g,
      konto: kontoZlecenia(db, definicje, g),
      przesylki: (g.przesylki ?? []).map((p) => ({
        ...p,
        zamowienie: Number.isSafeInteger(Number(p.przesylkaId))
          ? (zamowienie.get(Number(p.przesylkaId)) ?? null)
          : null,
      })),
    })),
  };
}

// Powrót z podglądu do wyboru z tymi samymi paczkami, dniem i adresem.
function adresPowrotu(podglad) {
  const ids = [...new Set((podglad.grupy ?? []).flatMap((g) => (g.przesylki ?? []).map((p) => p.przesylkaId)))].filter(
    (id) => id != null,
  );
  const q = new URLSearchParams();
  for (const id of ids) q.append('ids', String(id));
  if (podglad.data) q.set('data', podglad.data);
  for (const k of polaAdresu) q.set(k, podglad.adres?.[k] ?? '');
  return `/przesylki/podjazdy?${q}`;
}

const widokPodgladu = (db, definicje, podglad) => {
  const pelny = zZamowieniami(db, definicje, podglad);
  return { ...pelny, powrot: adresPowrotu(pelny), wazneDo: waznoscPodgladu(pelny.wygasaAt) };
};

export function registerPodjazdyRoutes(app, { db, podjazdy, adresDomyslny, definicje = () => [] }) {
  app.get('/przesylki/podjazdy/historia', async (_req, reply) => {
    const wiersze = db
      .prepare(
        `SELECT p.*, GROUP_CONCAT(pp.numer_listu, ', ') AS numery_listow,
      MAX(NULLIF(z.metoda_wysylki_nazwa, '')) AS nazwa_uslugi
      FROM podjazdy p LEFT JOIN podjazdy_przesylki pp ON pp.podjazd_id = p.id
      LEFT JOIN przesylki s ON s.id = pp.przesylka_id
      LEFT JOIN zamowienia z ON z.id = s.zamowienie_id
      GROUP BY p.id ORDER BY p.utworzony_at DESC, p.id DESC`,
      )
      .all();
    return reply.view('podjazdy-historia.ejs', {
      ...POMOCNICY,
      szerokosc: 'tabela',
      title: 'Historia podjazdów kurierów',
      wiersze: wiersze.map((w) => ({
        ...w,
        konto: kontoZlecenia(db, definicje, w),
        // Zlecenie DPD z umowy: przewoźnik zamiast nazwy usługi ze sklepu.
        nazwa_uslugi: zUmowyDpd(w) ? ETYKIETA_DPD_UMOWA : w.nazwa_uslugi,
      })),
    });
  });

  app.get('/przesylki/podjazdy', async (req, reply) => {
    const paczki = wybrane(db, req.query?.ids, definicje);
    if (!paczki.length) return reply.redirect('/przesylki?pokaz=utworzone');
    const zPowrotu = polaAdresu.some((k) => typeof req.query?.[k] === 'string');
    const data = req.query?.data;
    return reply.view('podjazdy.ejs', {
      ...POMOCNICY,
      kraje: KRAJE,
      adresKompletny,
      title: TYTUL,
      faza: 'wybor',
      paczki,
      data: typeof data === 'string' && dzien.test(data) ? data : dzienWarszawa(new Date().toISOString()),
      adres: zPowrotu ? adresZ(req.query) : adresDomyslny,
      grupy: [],
      blad: null,
    });
  });

  app.post('/przesylki/podjazdy/podglad', async (req, reply) => {
    const paczki = wybrane(db, req.body?.ids, definicje);
    const adres = adresZ(req.body);
    const data = req.body?.data;
    try {
      if (!podjazdy) throw new Error('Konta Allegro są niedostępne.');
      const podglad = await podjazdy.przygotuj({
        ids: lista(req.body?.ids).map(Number),
        data,
        adres,
        kto: ktoKlikal(req),
      });
      return reply.view('podjazdy.ejs', {
        ...POMOCNICY,
        title: TYTUL,
        faza: 'podglad',
        paczki,
        ...widokPodgladu(db, definicje, podglad),
        blad: null,
      });
    } catch (error) {
      return reply.code(400).view('podjazdy.ejs', {
        ...POMOCNICY,
        kraje: KRAJE,
        adresKompletny,
        title: TYTUL,
        faza: 'wybor',
        paczki,
        data,
        adres,
        grupy: [],
        blad: error.message,
      });
    }
  });

  app.post('/przesylki/podjazdy/zlec', async (req, reply) => {
    if (!podjazdy) return bezKont(reply);
    try {
      const termin = JSON.parse(req.body?.termin ?? 'null');
      const wynik = await podjazdy.zlec({
        podgladId: req.body?.podgladId,
        grupaId: req.body?.grupaId,
        termin,
        paczki: paczkiZ(req.body),
        kto: ktoKlikal(req),
      });
      return reply.redirect(`/przesylki/podjazdy/podglad/${encodeURIComponent(wynik.podglad_id)}`);
    } catch (error) {
      try {
        const podglad = podjazdy.pobierzPodglad({ id: req.body?.podgladId });
        // Grupa, której formularz wrócił: wpisane parametry paczek zostają, złe pola są oznaczone.
        const wpisane = paczkiZ(req.body);
        const grupy = (podglad.grupy ?? []).map((g) =>
          g.id === req.body?.grupaId && g.paczki
            ? { ...g, paczki: { ...g.paczki, ...(wpisane ?? {}) }, bledyPaczek: error.pola ?? [] }
            : g,
        );
        return reply.code(400).view('podjazdy.ejs', {
          ...POMOCNICY,
          title: TYTUL,
          faza: 'podglad',
          paczki: [],
          ...widokPodgladu(db, definicje, { ...podglad, grupy }),
          blad: `Nie zamówiono podjazdu: ${error.message}`,
        });
      } catch {
        return stronaOdmowy(reply, 400, `Nie zamówiono podjazdu: ${error.message}`, {
          tytul: 'Nie zamówiono podjazdu',
          ...LISTA,
        });
      }
    }
  });

  app.get('/przesylki/podjazdy/podglad/:id', async (req, reply) => {
    if (!podjazdy) return bezKont(reply);
    try {
      const podglad = podjazdy.pobierzPodglad({ id: req.params.id });
      return reply.view('podjazdy.ejs', {
        ...POMOCNICY,
        title: TYTUL,
        faza: 'podglad',
        paczki: [],
        ...widokPodgladu(db, definicje, podglad),
        blad: null,
      });
    } catch (error) {
      return stronaOdmowy(reply, 404, error.message, { tytul: 'Nie ma takiego podglądu podjazdu', ...LISTA });
    }
  });

  // Stan zlecenia jako JSON dla widoku, który sam odświeża oczekujący podjazd.
  app.get('/przesylki/podjazdy/:id/stan', async (req, reply) => {
    if (!podjazdy) return reply.code(503).send({ blad: 'Konta Allegro są niedostępne.' });
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(404).send({ blad: 'Nieznane zlecenie podjazdu.' });
    try {
      const wynik = await podjazdy.sprawdz({ id });
      return reply.send({
        id: wynik.id,
        stan: wynik.stan,
        opisStanu: opisStanu(wynik.stan),
        koncowy: wynik.stan === 'potwierdzony' || wynik.stan === 'odrzucony',
        pickupId: wynik.pickup_id ?? null,
        carrierPickupId: wynik.carrier_pickup_id ?? null,
        pickupCarrier: wynik.pickup_carrier ?? null,
        nazwaKuriera: wynik.pickup_carrier ? nazwaKuriera(wynik.pickup_carrier) : null,
        bladOpis: wynik.blad_opis ?? null,
      });
    } catch (error) {
      return reply.code(error.message === 'Nieznane zlecenie podjazdu.' ? 404 : 400).send({ blad: error.message });
    }
  });

  app.get('/przesylki/podjazdy/:id', async (req, reply) => {
    if (!podjazdy) return bezKont(reply);
    try {
      const wynik = await podjazdy.sprawdz({ id: Number(req.params.id) });
      return reply.view('podjazdy.ejs', {
        ...POMOCNICY,
        title: TYTUL,
        faza: 'wynik',
        wynik,
        okruszki: [{ tekst: 'Przesyłki', href: '/przesylki' }, { tekst: `Podjazd ${req.params.id}` }],
        grupy: [],
        paczki: [],
        blad: null,
      });
    } catch (error) {
      return stronaOdmowy(reply, 400, `Nie można sprawdzić podjazdu: ${error.message}`, {
        tytul: 'Nie można sprawdzić podjazdu',
        wroc: '/przesylki/podjazdy/historia',
        napisWroc: 'Wróć do historii podjazdów',
      });
    }
  });
}
