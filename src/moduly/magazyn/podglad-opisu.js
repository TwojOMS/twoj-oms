// Podgląd oferty „jak na Allegro” z edytora opisu (szablon i karta): fragment HTML `_podglad-opisu-allegro.ejs`
// do okna podglądu. Pokazuje stan edytora (sekcje z żądania), nie zapis; rodzaj „oferta” (ekran wystawiania)
// — zapisaną kartę na koncie wystawiania, z opisem z treści oferty. Trasa WYŁĄCZNIE CZYTA: żadnego zapisu w bazie,
// żadnego wgrywania zdjęć ani wołania Allegro — opis kategorii tylko z pamięci podręcznej (`ofertaAllegroKarty`).
import { ZNACZNIK_WGRANIA } from '../../domena/allegro-oferta-z-karty.js';
import { maDostepDoAdresu, maDostepDoEkranu } from '../../domena/ekrany.js';
import { cenaPolska, zl } from '../../domena/kwoty.js';
import { migawkaStanow } from '../../oms/db/stany-magazynowe.js';
import { kartaPoId } from '../../oms/db/magazyn.js';
import { daneOpisu, opisDoZapisu, walidujOpis } from './opis.js';
import { odnosnikiBledu } from './oferty.js';
import { ofertaAllegroKarty } from './services/tresc-oferty-allegro.js';
import { walidujSekcjeSzablonu, zastosujSzablonDoZdjecKarty } from './services/szablony-opisow.js';

/** Ekran szablonów opisów — podgląd szablonu widzi ten, kto ten ekran otwiera (odczyt). */
const EKRAN_SZABLONOW = '/magazyn/ustawienia/szablony-opisow';
/** Ekran podłączenia kont Allegro w Ustawieniach. */
const ADRES_KONT = '/ustawienia/integracje/allegro';
const SLOT = /^karta:([1-9][0-9]?)$/;

/**
 * Sekcje do podglądu i do domeny. Zapis usuwa puste teksty i puste sekcje (`opisDoZapisu`), więc podgląd też —
 * to, co widać, pójdzie na Allegro. Szablon: sloty `karta:N` → zdjęcia karty; brak N-tego zdjęcia albo pusty slot
 * zostaje pustym miejscem `''` z blokadą (nigdy nie znika po cichu).
 * @returns {{ sekcje: any[], puste: string[] } | { blad: string }}
 */
function sekcjePodgladu(rodzaj, sekcje, zdjecia) {
  if (rodzaj === 'szablon') {
    const walidacja = walidujSekcjeSzablonu(sekcje);
    if ('blad' in walidacja) return { blad: walidacja.blad };
    const szablon = opisDoZapisu({ sekcje: walidacja.sekcje }).sekcje;
    const zKarta = zastosujSzablonDoZdjecKarty(szablon, zdjecia);
    const puste = [];
    szablon.forEach((s, i) =>
      s.elementy.forEach((e, j) => {
        if (e.typ !== 'zdjecie' || zKarta[i].elementy[j].adres !== '') return;
        const slot = SLOT.exec(e.adres);
        puste.push(
          slot ? `Sekcja ${i + 1}: produkt nie ma ${slot[1]}. zdjęcia` : `Sekcja ${i + 1}: nie wybrano zdjęcia`,
        );
      }),
    );
    return { sekcje: zKarta, puste };
  }
  const { czysty, blad } = walidujOpis({ sekcje }, zdjecia);
  if (blad) return { blad };
  return { sekcje: opisDoZapisu(czysty).sekcje, puste: [] };
}

/**
 * Adres zdjęcia oferty (`images`) do pokazania: znacznik wgrania `oms-zdjecie:<id>` → podgląd zdjęcia karty;
 * adres Allegro zdjęcia, które ma plik w magazynie OMS → ten plik; inny adres zostaje.
 */
function adresLokalny(url, wiersze, wgrane) {
  if (typeof url !== 'string') return '';
  const lokalny = (z) => (z?.plik ? `/magazyn/zdjecia/${z.plik}` : null);
  if (url.startsWith(ZNACZNIK_WGRANIA)) {
    const z = wiersze.find((w) => String(w.id) === url.slice(ZNACZNIK_WGRANIA.length));
    return lokalny(z) ?? z?.adres_zrodlowy ?? '';
  }
  const z = wiersze.find((w) => w.adres_zrodlowy === url || wgrane.get(w.id) === url);
  return lokalny(z) ?? url;
}

/** Sekcje widoku: tekst (już sprawdzony: h1, h2, p, b, ul, ol, li bez atrybutów) i zdjęcie jako podgląd karty. */
function sekcjeWidoku(sekcje, zdjecia) {
  return sekcje.map((s) => ({
    elementy: s.elementy.map((e) =>
      e.typ === 'zdjecie'
        ? { typ: 'zdjecie', url: e.adres ? (zdjecia.find((z) => z.adres === e.adres)?.podglad ?? '') : '' }
        : { typ: 'tekst', html: e.html },
    ),
  }));
}

/**
 * @param {import('fastify').FastifyInstance} app
 * @param {{ db: any, kontaAllegro?: () => { klucz: string, nazwa?: string, srodowisko?: string }[] }} o
 */
export function registerPodgladOpisuAllegro(app, { db, kontaAllegro = () => [] }) {
  app.post('/magazyn/oferty/podglad-opisu', async (req, reply) => {
    const cialo = req.body && typeof req.body === 'object' ? req.body : {};
    const rodzaj = cialo.rodzaj;
    /** @type {any} */
    const podglad = {
      rodzaj: rodzaj === 'szablon' || rodzaj === 'oferta' ? rodzaj : 'karta',
      kartaId: null,
      konta: [],
      konto: null,
      kontoOferty: null,
      adresKont: ADRES_KONT,
      wybierzProdukt: false,
      blad: null,
      bledy: [],
      ostrzezenia: [],
      szkic: null,
    };
    const odpowiedz = (kod) =>
      reply.code(kod).header('cache-control', 'no-store').view('_podglad-opisu-allegro.ejs', {
        podglad,
        wlasnyUklad: true,
      });
    const odmowa = (kod, blad) => {
      podglad.blad = blad;
      return odpowiedz(kod);
    };

    if (rodzaj !== 'szablon' && rodzaj !== 'karta' && rodzaj !== 'oferta')
      return odmowa(400, 'Nieznany rodzaj podglądu.');
    // Bramka adresu wpuszcza każde zalogowane konto (`ekranDlaAdresu`), więc prawo sprawdzamy tu: szablon — jak ekran
    // szablonów opisów (Ustawienia), karta i oferta — jak odczyt karty (ekran Magazyn).
    if (rodzaj === 'szablon' && !maDostepDoAdresu(req.konto, EKRAN_SZABLONOW))
      return odmowa(403, 'Nie masz dostępu do szablonów opisów.');
    if (rodzaj !== 'szablon' && !maDostepDoEkranu(req.konto, 'magazyn'))
      return odmowa(403, 'Nie masz dostępu do Magazynu.');

    if (rodzaj === 'oferta') {
      // Ekran wystawiania: zapisana karta na koncie, na które się wystawia — ta sama domena i opcje co
      // podgląd ofert (`ofertaAllegroKarty`, tworzenie), opis z karty w sekcjach Allegro. Konto przypięte, bez wyboru.
      const id = Number(cialo.kartaId);
      if (!Number.isSafeInteger(id) || id <= 0) return odmowa(400, 'Nieprawidłowy produkt.');
      const karta = kartaPoId(db, id);
      if (!karta) return odmowa(404, 'Nie ma takiej karty produktu.');
      podglad.kartaId = karta.id;
      const konta = kontaAllegro();
      const konto = konta.find((k) => k.klucz === cialo.konto);
      if (!konto) return odmowa(400, 'Nie ma takiego konta Allegro.');
      podglad.konto = konto.klucz;
      podglad.kontoOferty = konto.nazwa || konto.klucz;
      const wynik = ofertaAllegroKarty(
        db,
        karta.id,
        { klucz: konto.klucz, nazwa: konto.nazwa, srodowisko: konto.srodowisko },
        {
          kontaSrodowiska: konta.filter((k) => k.srodowisko === konto.srodowisko).map((k) => k.klucz),
          migawka: migawkaStanow(db),
          tworzenie: true,
        },
      );
      blokadyWidoku(req, podglad, wynik, karta.id, konto);
      podglad.szkic = szkicWidoku(db, karta, konto, wynik.szkic, (lokalny) =>
        sekcjeOpisuOferty(wynik.szkic?.description, lokalny),
      );
      return odpowiedz(200);
    }

    if (!Array.isArray(cialo.sekcje)) return odmowa(400, 'Nieprawidłowy opis. Sprawdź listę sekcji i elementów.');
    const kartaId = cialo.kartaId == null || cialo.kartaId === '' ? null : Number(cialo.kartaId);
    if (kartaId !== null && !Number.isSafeInteger(kartaId)) return odmowa(400, 'Nieprawidłowy produkt.');
    const karta = kartaId === null ? null : kartaPoId(db, kartaId);
    if (rodzaj === 'karta' && !karta) return odmowa(404, 'Nie ma takiej karty produktu.');
    podglad.kartaId = karta?.id ?? null;

    const zdjecia = karta ? daneOpisu(db, karta.id).zdjecia : [];
    const opis = sekcjePodgladu(rodzaj, cialo.sekcje, zdjecia);
    if ('blad' in opis) return odmowa(400, opis.blad);

    const konta = kontaAllegro();
    podglad.konta = konta.map((k) => ({ klucz: k.klucz, nazwa: k.nazwa || k.klucz }));
    const konto = konta.find((k) => k.klucz === cialo.konto) ?? konta[0] ?? null;
    podglad.konto = konto?.klucz ?? null;
    if (!karta) {
      podglad.wybierzProdukt = true;
      return odpowiedz(200);
    }
    if (!konto) return odpowiedz(200);

    // Domena dostaje sekcje z żądania; puste miejsce na zdjęcie jako pusty tekst — blokadę daje trasa, a domena
    // nie dopasowuje pustego adresu do zdjęcia bez adresu źródłowego.
    const doDomeny = opis.sekcje.map((s) => ({
      elementy: s.elementy.map((e) => (e.typ === 'zdjecie' && e.adres === '' ? { typ: 'tekst', html: '' } : e)),
    }));
    const kontaSrodowiska = konta.filter((k) => k.srodowisko === konto.srodowisko).map((k) => k.klucz);
    const wynik = ofertaAllegroKarty(
      db,
      karta.id,
      { klucz: konto.klucz, nazwa: konto.nazwa, srodowisko: konto.srodowisko },
      { kontaSrodowiska, migawka: migawkaStanow(db), tworzenie: true, opis: doDomeny },
    );
    blokadyWidoku(req, podglad, wynik, karta.id, konto, opis.puste);
    podglad.szkic = szkicWidoku(db, karta, konto, wynik.szkic, () => sekcjeWidoku(opis.sekcje, zdjecia));
    return odpowiedz(200);
  });
}

/** Blokady i ostrzeżenia domeny do okna; `puste` — blokady trasy (puste miejsca na zdjęcia) przed blokadami domeny. */
function blokadyWidoku(req, podglad, wynik, kartaId, konto, puste = []) {
  const admin = req.konto?.admin === true;
  // Podgląd szablonu widzi też konto bez Magazynu: odnośnik, który odbiłby je 403 (karta, kategorie), znika,
  // a blokada zostaje samym tekstem.
  const dostepne = (b) =>
    odnosnikiBledu(b, kartaId, konto, admin).filter(
      (o) => !o.adres || maDostepDoAdresu(req.konto, o.adres.split('#')[0]),
    );
  podglad.bledy = [
    ...puste.map((tekst) => ({ tekst, odnosniki: [] })),
    ...wynik.bledy.map((b) => ({ tekst: b.tekst, odnosniki: dostepne(b) })),
  ];
  podglad.ostrzezenia = wynik.ostrzezenia.map((o) => o.tekst);
}

/**
 * Szkic oferty do widoku: nazwa, zdjęcia oferty jako pliki magazynu OMS, cena, parametry. Sekcje opisu daje
 * `sekcje(lokalny)` — `lokalny` zamienia adres zdjęcia oferty (znacznik wgrania albo adres Allegro) na podgląd.
 */
function szkicWidoku(db, karta, konto, szkic, sekcje) {
  const wiersze = db.prepare('SELECT id, adres_zrodlowy, plik FROM zdjecia_kart WHERE karta_id = ?').all(karta.id);
  const wgrane = new Map(
    db
      .prepare(
        `SELECT a.zdjecie_id, a.adres FROM zdjecia_kart_allegro a JOIN zdjecia_kart z ON z.id = a.zdjecie_id
        WHERE z.karta_id = ? AND a.konto = ?`,
      )
      .all(karta.id, konto.klucz)
      .map((w) => [w.zdjecie_id, w.adres]),
  );
  const lokalny = (url) => adresLokalny(url, wiersze, wgrane);
  return {
    nazwa: szkic?.name ?? karta.nazwa,
    zdjecia: (szkic?.images ?? []).map(lokalny),
    cena: Number.isSafeInteger(szkic?.cenaGrosze) ? cenaPolska(zl(szkic.cenaGrosze)) : null,
    parametry: (szkic?.parametry ?? []).map((p) => ({ id: p.id, nazwa: p.nazwa, wartosc: p.wartosc })),
    sekcje: sekcje(lokalny),
  };
}

/**
 * Opis oferty w sekcjach Allegro (`description.sections[].items[]`, TEXT/IMAGE) do widoku. TEXT przeszedł w domenie
 * `poprawneSekcje` (tylko h1, h2, p, b, ul, ol, li bez atrybutów) — tak jak opis z edytora w `sekcjePodgladu`.
 */
function sekcjeOpisuOferty(description, lokalny) {
  const lista = (x) => (Array.isArray(x) ? x : []);
  return lista(description?.sections).map((s) => ({
    elementy: lista(s?.items).map((i) =>
      i?.type === 'IMAGE' ? { typ: 'zdjecie', url: lokalny(i.url) } : { typ: 'tekst', html: String(i?.content ?? '') },
    ),
  }));
}
