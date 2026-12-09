// Poller zgłoszeń zwrotu z kanałów sprzedaży → tabela `zwroty_kanalu`.
//
// Kanały z umiejętnością `zwroty: 'api'` (Allegro, każde konto osobno) odpytujemy z kursorem
// `zwroty_kursory.zmienione_od`. Kanały `zwroty: 'z_zamowienia'` NIE wychodzą do sieci: ERLI niesie
// zgłoszenia w zapisanym zamówieniu (`surowe_json.returns`), WooCommerce — wykonane zwroty pieniędzy
// (`surowe_json.refunds`). Pozostałe kanały — pomijane.
//
// ⚠️ Zgłoszenie to fakt z kanału, nie zwrot w OMS: nie tworzy wiersza `zwroty` i nie rusza zamówienia
// (status i raporty liczą wyłącznie `zwroty`). Zwrot powstaje dopiero rozliczeniem przez człowieka.
//
// ⚠️ Do bazy idą wyłącznie wybrane kolumny. Odczyt kanału niesie dane osobowe (e-mail kupującego,
// rachunek do zwrotu pieniędzy, nadawcę paczki) — żadne z nich nie trafia do tabeli ani do logu.
//
// ⚠️ Awaria jednego kanału nie zatrzymuje pozostałych; jej opis zostaje w `zwroty_kursory.ostatni_blad`.

import { modulZamowienia } from '../../../domena/moduly-kanalow.ts';
import { statusZgloszenia, opisPowoduZwrotu, doreczonoPoObserwacji } from '../../../domena/zwrot-kanalu.js';
import { opisPowoduErli } from '../../../domena/erli-zwroty.js';
import { kluczPozycji } from '../../../domena/pozycje-reczne.js';
import { groszeZKwoty } from '../../../domena/kwota.js';
import { dopiszLog } from '../../../oms/db/zamowienia.js';
import { createZwrotyPieniedzy } from './zwrot-pieniedzy.js';

/** Sufit jednego odczytu kanału; więcej znaczy zły kursor albo zła podłoga, nie normalny ruch. */
export const MAKS_ZWROTOW_ODCZYTU = 2000;
/** Zakładka kursora: zgłoszenie zmienione tuż przed poprzednim odczytem nie wypada z okna. */
export const ZAKLADKA_KURSORA_MS = 5 * 60 * 1000;
/** Sufit odczytu rabatów transakcyjnych: kanał oddaje zawsze całą listę, bez filtra daty. */
export const MAKS_RABATOW_ODCZYTU = 10000;
const UPRAWNIENIE_ODCZYTU = 'allegro:api:orders:read';

const ZDANIE_STATUSU = new Map(
  Object.entries({
    zgloszony: 'zgłoszono',
    w_drodze: 'w drodze',
    doreczony: 'doręczono',
    pieniadze_oddane: 'pieniądze oddane',
    odrzucony: 'odrzucono',
  }),
);

const tekst = (x) => (x == null || x === '' ? null : String(x));
const czas = (x) => {
  const t = Date.parse(x ?? '');
  return Number.isFinite(t) ? t : null;
};

function parsujJson(napis) {
  try {
    return JSON.parse(napis);
  } catch {
    return null;
  }
}

function cenaGroszy(kwota) {
  try {
    return groszeZKwoty(kwota, 'cena pozycji zgłoszenia zwrotu');
  } catch {
    return null;
  }
}

/** Paczka zwrotna o najpóźniejszym `createdAt` (paczka bez daty przegrywa z każdą datowaną). */
function najpozniejszaPaczka(paczki) {
  let wybrana = null;
  for (const p of Array.isArray(paczki) ? paczki : []) {
    if (!p || typeof p !== 'object') continue;
    if (!wybrana || (czas(p.createdAt) ?? -Infinity) > (czas(wybrana.createdAt) ?? -Infinity)) wybrana = p;
  }
  return wybrana;
}

/**
 * Klucz pozycji OMS dla oferty: linia formularza zakupowego z tą ofertą → `s<id linii>`.
 * Dwie linie z tą samą ofertą albo żadna → `null` (wybór zostaje dla człowieka w formularzu).
 */
function kluczOferty(liniePoOfercie, offerId) {
  if (offerId == null) return null;
  const linie = liniePoOfercie.get(String(offerId)) ?? [];
  return linie.length === 1 ? kluczPozycji({ zrodlo_id: linie[0] }, 0) : null;
}

function liniePoOfercie(surowyJson) {
  const mapa = new Map();
  const linie = parsujJson(surowyJson)?.lineItems;
  for (const li of Array.isArray(linie) ? linie : []) {
    const oferta = li?.offer?.id;
    if (oferta == null || li?.id == null) continue;
    const klucz = String(oferta);
    mapa.set(klucz, [...(mapa.get(klucz) ?? []), String(li.id)]);
  }
  return mapa;
}

/**
 * `klienci` — kanały z klientem kanału (Allegro, ERLI); `sklepy` — sklepy z klientem sklepu (WooCommerce).
 * @param {{ db: any, klienci?: Record<string, any>, sklepy?: Record<string, any>, modulKanalu?: (klucz: string) => any,
 *   brakiKanalu?: (kanal: string) => string[], teraz?: () => Date, log?: (...tekst: string[]) => void }} opcje
 */
export function createPollerZwrotow({
  db,
  klienci = {},
  sklepy = {},
  modulKanalu = (klucz) => modulZamowienia({ sklep: klucz }),
  brakiKanalu = () => [],
  teraz = () => new Date(),
  log = () => {},
}) {
  let trwa = false;
  const zwrotyPieniedzy = createZwrotyPieniedzy({ db, teraz, log });

  const zamowienieKanalu = (kanal, orderId) =>
    db.prepare('SELECT id, surowe_json FROM zamowienia WHERE sklep = ? AND zrodlo_id = ?').get(kanal, orderId) ?? null;

  function zapiszKursor(kanal, { zmienioneOd, blad, at }) {
    db.prepare(
      `INSERT INTO zwroty_kursory (kanal, zmienione_od, ostatni_przebieg_at, ostatni_blad) VALUES (?, ?, ?, ?)
       ON CONFLICT (kanal) DO UPDATE SET
         zmienione_od = COALESCE(excluded.zmienione_od, zwroty_kursory.zmienione_od),
         ostatni_przebieg_at = excluded.ostatni_przebieg_at,
         ostatni_blad = excluded.ostatni_blad`,
    ).run(kanal, zmienioneOd ?? null, at, blad ?? null);
  }

  /**
   * Zapis jednego zgłoszenia po `(kanal, zewnetrzne_id)`. Zmiana statusu kanału (także pierwsza obserwacja)
   * daje wiersz historii i wpis w logu zamówienia. `pobrano_at` i `zwrot_id` zostają z pierwszego zapisu.
   */
  function zapiszZgloszenie(kanal, nazwaKanalu, z, at, licznik) {
    const dotychczas = db
      .prepare('SELECT id, status_kanalu, doreczono_at FROM zwroty_kanalu WHERE kanal = ? AND zewnetrzne_id = ?')
      .get(kanal, z.zewnetrzneId);
    const doreczono = doreczonoPoObserwacji(dotychczas?.doreczono_at ?? null, z.status, at);
    const { id } = db
      .prepare(
        `INSERT INTO zwroty_kanalu (kanal, zewnetrzne_id, zamowienie_id, zewnetrzne_zamowienie_id, numer_referencyjny,
           status_kanalu, status, utworzono_w_kanale_at, zmieniono_w_kanale_at, doreczono_at, przewoznik, numer_nadania,
           powod, komentarz_kupujacego, pozycje_json, pobrano_at, aktualizacja_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (kanal, zewnetrzne_id) DO UPDATE SET
           zamowienie_id = COALESCE(excluded.zamowienie_id, zwroty_kanalu.zamowienie_id),
           zewnetrzne_zamowienie_id = excluded.zewnetrzne_zamowienie_id,
           numer_referencyjny = excluded.numer_referencyjny,
           status_kanalu = excluded.status_kanalu,
           status = excluded.status,
           utworzono_w_kanale_at = excluded.utworzono_w_kanale_at,
           zmieniono_w_kanale_at = excluded.zmieniono_w_kanale_at,
           doreczono_at = excluded.doreczono_at,
           przewoznik = excluded.przewoznik,
           numer_nadania = excluded.numer_nadania,
           powod = excluded.powod,
           komentarz_kupujacego = excluded.komentarz_kupujacego,
           pozycje_json = excluded.pozycje_json,
           aktualizacja_at = excluded.aktualizacja_at
         RETURNING id`,
      )
      .get(
        kanal,
        z.zewnetrzneId,
        z.zamowienieId,
        z.zewnetrzneZamowienieId,
        z.numerReferencyjny,
        z.statusKanalu,
        z.status,
        z.utworzono,
        z.zmieniono,
        doreczono,
        z.przewoznik,
        z.numerNadania,
        z.powod,
        z.komentarz,
        JSON.stringify(z.pozycje),
        at,
        at,
      );
    if (dotychczas) licznik.zaktualizowanych += 1;
    else licznik.nowych += 1;
    if (dotychczas?.status_kanalu === z.statusKanalu) return;

    db.prepare(
      'INSERT INTO zwroty_kanalu_zdarzenia (zwrot_kanalu_id, status_kanalu, zaobserwowano_at) VALUES (?, ?, ?)',
    ).run(id, z.statusKanalu, at);
    if (z.status === 'nieznany') log(`poller zwrotów: nieznany status ${z.statusKanalu}`);
    const zdanie = ZDANIE_STATUSU.get(z.status) ?? `status ${z.statusKanalu}`;
    const zamowienieId =
      z.zamowienieId ?? db.prepare('SELECT zamowienie_id FROM zwroty_kanalu WHERE id = ?').get(id)?.zamowienie_id;
    if (zamowienieId != null)
      dopiszLog(db, zamowienieId, { akcja: 'zwrot.zgloszenie', wynik: `${nazwaKanalu}: ${zdanie}` });
  }

  // ---- Allegro (zwroty: 'api') ----

  /** Zgłoszenie z odczytu kanału → kolumny tabeli. Tu kończy się droga danych osobowych z odczytu. */
  function zgloszenieAllegro(kanal, r) {
    const orderId = String(r.orderId ?? '');
    const zamowienie = orderId ? zamowienieKanalu(kanal, orderId) : null;
    const linie = liniePoOfercie(zamowienie?.surowe_json);
    const pozycje = (Array.isArray(r.items) ? r.items : []).map((p) => ({
      offerId: tekst(p?.offerId),
      nazwa: tekst(p?.name),
      ilosc: Number.isInteger(p?.quantity) ? p.quantity : null,
      cenaGr: cenaGroszy(p?.price?.amount),
      klucz: zamowienie ? kluczOferty(linie, p?.offerId) : null,
    }));
    const paczka = najpozniejszaPaczka(r.parcels);
    const statusKanalu = String(r.status ?? '');
    const pierwsza = Array.isArray(r.items) ? r.items[0] : null;
    return {
      zewnetrzneId: String(r.id),
      zamowienieId: zamowienie?.id ?? null,
      zewnetrzneZamowienieId: orderId,
      numerReferencyjny: tekst(r.referenceNumber),
      statusKanalu,
      status: statusZgloszenia(statusKanalu),
      utworzono: String(r.createdAt),
      zmieniono: tekst(r.updatedAt),
      przewoznik: tekst(paczka?.transportingCarrierId ?? paczka?.carrierId),
      numerNadania: tekst(paczka?.transportingWaybill ?? paczka?.waybill),
      powod: opisPowoduZwrotu(pierwsza?.reason?.type),
      komentarz: (r.items ?? []).map((p) => tekst(p?.reason?.userComment?.trim?.())).find(Boolean) ?? null,
      pozycje,
    };
  }

  /** Zgłoszenia bez zamówienia w OMS: zamówienie mogło dojść później — dopasowanie przy każdym przebiegu. */
  function dopasujOsierocone(kanal, at) {
    const sieroty = db
      .prepare(
        'SELECT id, zewnetrzne_zamowienie_id, pozycje_json FROM zwroty_kanalu WHERE kanal = ? AND zamowienie_id IS NULL',
      )
      .all(kanal);
    for (const s of sieroty) {
      const zamowienie = zamowienieKanalu(kanal, s.zewnetrzne_zamowienie_id);
      if (!zamowienie) continue;
      const linie = liniePoOfercie(zamowienie.surowe_json);
      const pozycje = parsujJson(s.pozycje_json);
      const nowe = (Array.isArray(pozycje) ? pozycje : []).map((p) => ({
        ...p,
        klucz: kluczOferty(linie, p?.offerId),
      }));
      db.prepare('UPDATE zwroty_kanalu SET zamowienie_id = ?, pozycje_json = ?, aktualizacja_at = ? WHERE id = ?').run(
        zamowienie.id,
        JSON.stringify(nowe),
        at,
        s.id,
      );
    }
  }

  /**
   * Historia sprzed pierwszego odczytu kanału: zgłoszenie utworzone w kanale, zanim OMS pobrał pierwsze
   * zgłoszenie tego kanału, wiąże się ze zwrotem zapisanym w OMS przed jego pobraniem — tylko gdy przy
   * zamówieniu jest dokładnie jedno wolne zgłoszenie i dokładnie jeden wolny zwrot. Bez tego zwrot zapisany
   * wcześniej ręcznie wracałby jako drugi w „Do rozliczenia”. Każdy inny układ zostaje do decyzji człowieka.
   */
  function powiazHistorieZeZwrotami(kanal, at) {
    const kandydaci = db
      .prepare(
        `SELECT zk.id, zk.zamowienie_id, zk.pobrano_at FROM zwroty_kanalu zk
          WHERE zk.kanal = ? AND zk.zwrot_id IS NULL AND zk.zamowienie_id IS NOT NULL
            AND julianday(zk.utworzono_w_kanale_at) <
                (SELECT julianday(MIN(p.pobrano_at)) FROM zwroty_kanalu p WHERE p.kanal = zk.kanal)`,
      )
      .all(kanal);
    const wolneZgloszenia = db.prepare(
      'SELECT COUNT(*) AS n FROM zwroty_kanalu WHERE zamowienie_id = ? AND zwrot_id IS NULL',
    );
    const wolneZwroty = db.prepare(
      `SELECT w.id, w.utworzony_at FROM zwroty w
        WHERE w.zamowienie_id = ? AND NOT EXISTS (SELECT 1 FROM zwroty_kanalu zk WHERE zk.zwrot_id = w.id)`,
    );
    const powiaz = db.prepare(
      'UPDATE zwroty_kanalu SET zwrot_id = ?, aktualizacja_at = ? WHERE id = ? AND zwrot_id IS NULL',
    );
    for (const k of kandydaci) {
      if (wolneZgloszenia.get(k.zamowienie_id).n !== 1) continue;
      const zwroty = wolneZwroty.all(k.zamowienie_id);
      if (zwroty.length !== 1) continue;
      const [w] = zwroty;
      if (!(Date.parse(w.utworzony_at) <= Date.parse(k.pobrano_at))) continue;
      powiaz.run(w.id, at, k.id);
      log(`poller zwrotów: zgłoszenie ${k.id} (${kanal}) powiązane z istniejącym zwrotem ${w.id}`);
    }
  }

  async function kanalApi(kanal, modul, klient, at, licznik) {
    const kursor = db.prepare('SELECT zmienione_od FROM zwroty_kursory WHERE kanal = ?').get(kanal)?.zmienione_od;
    let okno;
    if (kursor) {
      okno = { zmienioneOd: new Date(Date.parse(kursor) - ZAKLADKA_KURSORA_MS).toISOString() };
    } else {
      // Pierwszy przebieg: zgłoszenia od najstarszego zamówienia tego kanału w OMS — starszych OMS nie zna.
      const najstarsze = db.prepare('SELECT MIN(utworzone_at) AS at FROM zamowienia WHERE sklep = ?').get(kanal)?.at;
      if (!najstarsze) return;
      okno = { utworzoneOd: najstarsze };
    }

    const odczyt = [];
    let pelny = true;
    for (let offset = 0; ;) {
      const { customerReturns, count } = await klient.pobierzZwrotyKupujacych({ ...okno, offset });
      if (count > MAKS_ZWROTOW_ODCZYTU) throw new Error('za dużo zwrotów w jednym odczycie');
      odczyt.push(...customerReturns);
      offset += customerReturns.length;
      if (offset >= count) break;
      // Strona pusta przed zapowiedzianym końcem: zapisujemy, co przyszło, kursor zostaje na miejscu.
      if (customerReturns.length === 0) {
        pelny = false;
        break;
      }
    }

    let najpozniej = null;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const r of odczyt) {
        if (!r || r.id == null || r.createdAt == null) continue;
        zapiszZgloszenie(kanal, modul.nazwa, zgloszenieAllegro(kanal, r), at, licznik);
        const zmiana = czas(r.updatedAt ?? r.createdAt);
        if (zmiana != null && (najpozniej == null || zmiana > najpozniej)) najpozniej = zmiana;
      }
      dopasujOsierocone(kanal, at);
      powiazHistorieZeZwrotami(kanal, at);
      zapiszKursor(kanal, { zmienioneOd: pelny && najpozniej != null ? new Date(najpozniej).toISOString() : null, at });
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    if (!pelny) throw new Error('kanał oddał mniej zgłoszeń zwrotów, niż zapowiedział');
  }

  // ---- Allegro: rabaty transakcyjne (zwrot prowizji) ----

  /** Wpis odczytu → kolumny `zwroty_rabaty`; wpis niepełny albo w innej walucie niż złoty → `null` (pominięty). */
  function rabatAllegro(r) {
    const linia = tekst(r?.lineItem?.id);
    const waluta = r?.commission?.currency;
    if (r?.id == null || linia == null || r.createdAt == null || !Number.isInteger(r.quantity)) return null;
    if (waluta != null && waluta !== 'PLN') return null;
    const kwota = cenaGroszy(r.commission?.amount);
    if (kwota == null) return null;
    return {
      zewnetrzneId: String(r.id),
      linia,
      oferta: tekst(r.lineItem?.offer?.id),
      ilosc: r.quantity,
      kwota,
      status: String(r.status ?? ''),
      typ: String(r.type ?? ''),
      utworzono: String(r.createdAt),
    };
  }

  /**
   * Zamówienia kanału po identyfikatorach linii formularza zakupowego (`surowe_json.lineItems[].id`).
   * Pytamy tylko o linie bez zapisanego zamówienia — po dopasowaniu kolejne przebiegi nie czytają zamówień.
   */
  function zamowieniaPoLiniach(kanal, linie) {
    const mapa = new Map();
    if (linie.length === 0) return mapa;
    const wiersze = db
      .prepare(
        `SELECT z.id, json_extract(li.value, '$.id') AS linia
           FROM zamowienia z,
                json_each(CASE WHEN json_valid(z.surowe_json) THEN z.surowe_json ELSE '{}' END, '$.lineItems') li
          WHERE z.sklep = ? AND json_extract(li.value, '$.id') IN (SELECT value FROM json_each(?))`,
      )
      .all(kanal, JSON.stringify(linie));
    for (const w of wiersze) mapa.set(String(w.linia), w.id);
    return mapa;
  }

  /**
   * Cała lista rabatów kanału (kanał nie filtruje ich po dacie) → upsert po `(kanal, zewnetrzne_id)`.
   * Kanał bez zamówień w OMS jest pomijany jak przy zgłoszeniach: rabatu nie ma do czego przypisać.
   */
  async function rabatyApi(kanal, klient) {
    if (!db.prepare('SELECT 1 FROM zamowienia WHERE sklep = ? LIMIT 1').get(kanal)) return;
    const odczyt = [];
    let pelny = true;
    for (let offset = 0; ;) {
      const { refundClaims, count } = await klient.pobierzRabatyTransakcyjne({ offset });
      if (count > MAKS_RABATOW_ODCZYTU) throw new Error('za dużo rabatów transakcyjnych w jednym odczycie');
      odczyt.push(...refundClaims);
      offset += refundClaims.length;
      if (offset >= count) break;
      if (refundClaims.length === 0) {
        pelny = false;
        break;
      }
    }

    const rabaty = odczyt.map(rabatAllegro).filter(Boolean);
    const znane = new Map(
      db
        .prepare('SELECT zewnetrzne_id, zamowienie_id FROM zwroty_rabaty WHERE kanal = ?')
        .all(kanal)
        .map((w) => [w.zewnetrzne_id, w.zamowienie_id]),
    );
    const zamowienia = zamowieniaPoLiniach(kanal, [
      ...new Set(rabaty.filter((r) => znane.get(r.zewnetrzneId) == null).map((r) => r.linia)),
    ]);
    const zapisz = db.prepare(
      `INSERT INTO zwroty_rabaty (kanal, zewnetrzne_id, zamowienie_id, line_item_id, offer_id, ilosc, kwota_gr, status,
         typ, utworzono_w_kanale_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (kanal, zewnetrzne_id) DO UPDATE SET
         zamowienie_id = COALESCE(excluded.zamowienie_id, zwroty_rabaty.zamowienie_id),
         line_item_id = excluded.line_item_id,
         offer_id = excluded.offer_id,
         ilosc = excluded.ilosc,
         kwota_gr = excluded.kwota_gr,
         status = excluded.status,
         typ = excluded.typ,
         utworzono_w_kanale_at = excluded.utworzono_w_kanale_at`,
    );
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const r of rabaty) {
        zapisz.run(
          kanal,
          r.zewnetrzneId,
          zamowienia.get(r.linia) ?? null,
          r.linia,
          r.oferta,
          r.ilosc,
          r.kwota,
          r.status,
          r.typ,
          r.utworzono,
        );
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    if (!pelny) throw new Error('kanał oddał mniej rabatów transakcyjnych, niż zapowiedział');
  }

  // ---- ERLI (zwroty: 'z_zamowienia') ----

  /**
   * Zgłoszenia z zapisanych zamówień kanału, bez sieci. Identyfikator `<zamówienie>:<created albo ->:<indeks>`
   * jest stały między przebiegami, więc kolejny odczyt aktualizuje ten sam wiersz.
   */
  function kanalErli(kanal, modul, at, licznik) {
    const zamowienia = db
      .prepare(
        `SELECT id, zrodlo_id, utworzone_at,
                CASE WHEN json_valid(surowe_json) THEN json_extract(surowe_json, '$.returns') END AS returns,
                CASE WHEN json_valid(surowe_json) THEN json_extract(surowe_json, '$.items') END AS items
           FROM zamowienia WHERE sklep = ? ORDER BY id`,
      )
      .all(kanal);
    const pozycjeSklepu = db.prepare(
      "SELECT id, zrodlo, zrodlo_id FROM pozycje WHERE zamowienie_id = ? AND COALESCE(zrodlo, 'sklep') <> 'reczna' ORDER BY id",
    );
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const z of zamowienia) {
        const zgloszenia = parsujJson(z.returns);
        if (!Array.isArray(zgloszenia) || zgloszenia.length === 0) continue;
        const items = parsujJson(z.items);
        const pozycje = pozycjeSklepu.all(z.id);
        zgloszenia.forEach((zw, indeks) => {
          if (!zw || typeof zw !== 'object') return;
          const created = tekst(zw.created);
          zapiszZgloszenie(
            kanal,
            modul.nazwa,
            {
              zewnetrzneId: `${z.zrodlo_id}:${created ?? '-'}:${indeks}`,
              zamowienieId: z.id,
              zewnetrzneZamowienieId: String(z.zrodlo_id),
              numerReferencyjny: null,
              statusKanalu: 'zgloszony',
              status: 'zgloszony',
              utworzono: created ?? z.utworzone_at,
              zmieniono: null,
              przewoznik: null,
              numerNadania: null,
              powod: opisPowoduErli(zw.reason),
              komentarz: tekst(typeof zw.comment === 'string' ? zw.comment.trim() : zw.comment),
              pozycje: (Array.isArray(zw.items) ? zw.items : []).map((p) => {
                const i = p?.index;
                const wZakresie = Number.isInteger(i) && i >= 0;
                const surowa = wZakresie && Array.isArray(items) ? items[i] : null;
                const pozycja = wZakresie ? pozycje[i] : null;
                return {
                  offerId: null,
                  nazwa: tekst(surowa?.name) ?? `pozycja nr ${i}`,
                  ilosc: Number.isInteger(p?.quantity) ? p.quantity : null,
                  cenaGr: Number.isInteger(surowa?.unitPrice) ? surowa.unitPrice : null,
                  klucz: pozycja ? kluczPozycji(pozycja, i) : null,
                };
              }),
            },
            at,
            licznik,
          );
        });
      }
      powiazHistorieZeZwrotami(kanal, at);
      zapiszKursor(kanal, { at });
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  // ---- WooCommerce (zwroty: 'z_zamowienia') ----

  /**
   * Zwroty pieniędzy wykonane w sklepie (`surowe_json.refunds`), bez sieci. Sklep oddaje kwotę refundu jako
   * ujemny tekst; zgłoszenie niesie ją dodatnio jako jedną pozycję bez klucza (pozycje wybiera człowiek).
   */
  function kanalWoo(kanal, modul, at, licznik) {
    const zamowienia = db
      .prepare(
        `SELECT id, zrodlo_id, utworzone_at,
                CASE WHEN json_valid(surowe_json) THEN json_extract(surowe_json, '$.refunds') END AS refunds
           FROM zamowienia WHERE sklep = ? ORDER BY id`,
      )
      .all(kanal);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const z of zamowienia) {
        const refundy = parsujJson(z.refunds);
        if (!Array.isArray(refundy)) continue;
        for (const r of refundy) {
          const id = tekst(r?.id);
          if (!id) continue;
          // Wartość bezwzględna kwoty: sklep zapisuje refund ze znakiem minus.
          const kwotaGr = cenaGroszy(tekst(r.total)?.trim().replace(/^-/, ''));
          zapiszZgloszenie(
            kanal,
            modul.nazwa,
            {
              zewnetrzneId: id,
              zamowienieId: z.id,
              zewnetrzneZamowienieId: String(z.zrodlo_id),
              numerReferencyjny: null,
              statusKanalu: 'pieniadze_oddane',
              status: 'pieniadze_oddane',
              utworzono: z.utworzone_at,
              zmieniono: null,
              przewoznik: null,
              numerNadania: null,
              powod: tekst(typeof r.reason === 'string' ? r.reason.trim() : r.reason),
              komentarz: null,
              pozycje: [
                {
                  offerId: null,
                  nazwa: 'Zwrot w sklepie',
                  ilosc: 1,
                  cenaGr: kwotaGr,
                  klucz: null,
                },
              ],
            },
            at,
            licznik,
          );
        }
      }
      powiazHistorieZeZwrotami(kanal, at);
      zapiszKursor(kanal, { at });
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  // Odczyt zgłoszeń z zapisanych zamówień — po typie kanału; typ bez wpisu jest pomijany.
  const CZYTNIKI_Z_ZAMOWIEN = new Map([
    ['erli', kanalErli],
    ['woo', kanalWoo],
  ]);

  async function przebieg() {
    if (trwa) return { pominiety: true };
    trwa = true;
    try {
      const at = teraz().toISOString();
      const licznik = { nowych: 0, zaktualizowanych: 0 };
      const bledy = [];
      // Zlecenie zwrotu pieniędzy zawieszone po awarii procesu blokuje płatność — rozstrzyga je „Sprawdź".
      try {
        zwrotyPieniedzy.oznaczOsierocone();
      } catch (e) {
        bledy.push(`zwroty pieniędzy: ${e instanceof Error ? e.message : String(e)}`);
      }
      const kanaly = Object.entries(klienci);
      const zKlientemKanalu = new Set(kanaly.map(([kanal]) => kanal));
      for (const [kanal, klient] of Object.entries(sklepy ?? {}))
        if (!zKlientemKanalu.has(kanal)) kanaly.push([kanal, klient]);
      for (const [kanal, klient] of kanaly) {
        const modul = modulKanalu(kanal);
        const sposob = modul?.umiejetnosci?.zwroty;
        try {
          if (sposob === 'api') {
            // Pusta lista braków znaczy „nie wiem" i przepuszcza; brak odczytu zamówień = pewne 403.
            if (brakiKanalu(kanal).includes(UPRAWNIENIE_ODCZYTU)) continue;
            await kanalApi(kanal, modul, klient, at, licznik);
            await rabatyApi(kanal, klient);
          } else if (sposob === 'z_zamowienia') {
            CZYTNIKI_Z_ZAMOWIEN.get(modul.typ)?.(kanal, modul, at, licznik);
          }
        } catch (e) {
          const opis = e instanceof Error ? e.message : String(e);
          bledy.push(`${kanal}: ${opis}`);
          try {
            zapiszKursor(kanal, { blad: opis, at });
          } catch {
            // Zapis stanu kursora nie może zasłonić właściwego błędu kanału.
          }
        }
        // Wynik zleceń zwrotu pieniędzy — osobno, żeby błąd zgłoszeń nie wstrzymał odczytu wyniku i odwrotnie.
        // Ten krok tylko czyta; zlecenie wysyła wyłącznie człowiek.
        if (sposob === 'api' && typeof klient?.pobierzZwrotPieniedzy === 'function') {
          try {
            await zwrotyPieniedzy.odczytajWyniki(kanal, klient);
          } catch (e) {
            bledy.push(`${kanal}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      }
      return { ...licznik, bledy };
    } finally {
      trwa = false;
    }
  }

  return { przebieg };
}
