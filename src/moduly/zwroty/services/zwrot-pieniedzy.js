// Zwrot pieniędzy kupującemu przez kanał sprzedaży (Allegro): zapis, wysyłka, „Sprawdź", „Zleć ponownie"
// i odczyt wyniku dla pollera.
//
// ⚠️ ZLECENIE PRZENOSI PIENIĄDZE I NIE DA SIĘ GO COFNĄĆ. Kolejność jest stała:
//   1. rezerwacja w `BEGIN IMMEDIATE` — zwrot OMS i wiersz `zwroty_pieniedzy` (`zarezerwowany`) razem,
//      pod tą samą blokadą sprawdzenie warunków, sufitu i „jedno zlecenie w toku na płatność";
//   2. `wyslany` i JEDNA próba POST z limitem czasu;
//   3. odpowiedź → status kanału; 4xx → `odrzucony`; każda niepewność → `wynik_nieznany`.
// Wynik nieznany rozstrzyga człowiek przyciskiem „Sprawdź": ten sam `command_id` i ten sam ładunek, więc
// kanał odda wynik pierwszego zlecenia zamiast tworzyć drugie. Nowy `command_id` powstaje wyłącznie przy
// „Zleć ponownie" po zleceniu zamkniętym bez pieniędzy. Poller nigdy nie wysyła zlecenia — tylko czyta wynik.

import { bladOperatora } from '../../../domena/bledy.js';
import { dzienWarszawa } from '../../../domena/format-daty.js';
import { zl } from '../../../domena/kwoty.js';
import {
  STATUSY_W_TOKU,
  STATUSY_OCZEKUJACE,
  STATUSY_ZAKONCZONE,
  ladunekZwrotuPieniedzy,
  opisStatusuZwrotuPieniedzy,
  powodOdmowySufitu,
  powodOdmowyZwrotuPieniedzy,
  powodOdmowyZleceniaPonownie,
} from '../../../domena/zwrot-pieniedzy.js';
import { dopiszLog } from '../../../oms/db/zamowienia.js';
import {
  dodajZwrotBezTransakcji,
  dodajZwrotZeZgloszeniaBezTransakcji,
  oznaczPieniadzeOddane,
  zgloszenieZwrotu,
  zwrot as zwrotZamowienia,
} from '../../../oms/db/zwroty.js';

/** Limit jednej próby zlecenia; po nim wynik jest nieznany, nie „nieudany". */
export const LIMIT_WYSYLKI_MS = 30 * 1000;
/** Limit odczytu listy zwrotów zamówienia z kanału (sufit kwoty i widok przycisku). */
export const LIMIT_ODCZYTU_MS = 5000;
/** Rezerwacja albo wysyłka starsza niż to bez wyniku = proces padł między krokami. */
export const WIEK_OSIEROCENIA_MS = 2 * 60 * 1000;
export const AKCJA_LOGU = 'zwrot.pieniadze.allegro';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const W_TOKU_SQL = `(${STATUSY_W_TOKU.map((s) => `'${s}'`).join(',')})`;
const OCZEKUJACE_SQL = `(${STATUSY_OCZEKUJACE.map((s) => `'${s}'`).join(',')})`;
const ZNANE_STATUSY = new Set([...STATUSY_OCZEKUJACE, ...STATUSY_ZAKONCZONE]);
const MAKS_KOMUNIKATU = 300;

/**
 * Wiersz `zwroty_pieniedzy` w statusie `zarezerwowany` — tylko gdy ta płatność nie ma zlecenia w toku.
 * Warunek stoi w samym `INSERT`, więc trzyma także bez sprawdzenia u wołającego. Wołający ma otwarte
 * `BEGIN IMMEDIATE`. Zwraca `id` nowego wiersza albo `null`, gdy płatność ma zlecenie w toku.
 */
export function wstawZlecenie(db, w) {
  const wynik = db
    .prepare(
      `INSERT INTO zwroty_pieniedzy (zwrot_id, kanal, payment_id, order_id, command_id, ladunek_json, kwota_gr, powod,
         status, zlecono_at, kto)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'zarezerwowany', ?, ?
       WHERE NOT EXISTS (SELECT 1 FROM zwroty_pieniedzy WHERE payment_id = ? AND status IN ${W_TOKU_SQL})`,
    )
    .run(
      w.zwrot_id,
      w.kanal,
      w.payment_id,
      w.order_id,
      w.command_id,
      w.ladunek_json,
      w.kwota_gr,
      w.powod,
      w.zlecono_at,
      w.kto,
      w.payment_id,
    );
  return wynik.changes ? Number(wynik.lastInsertRowid) : null;
}

/** Obietnica z limitem czasu; `fn` wołane leniwie, żeby wyjątek synchroniczny też był odrzuceniem. */
function zLimitem(fn, ms, opis) {
  let zegar;
  const limit = new Promise((_, odrzuc) => {
    zegar = setTimeout(() => odrzuc(new Error(opis)), ms);
  });
  return Promise.race([Promise.resolve().then(fn), limit]).finally(() => clearTimeout(zegar));
}

function parsujJson(napis) {
  try {
    return JSON.parse(napis);
  } catch {
    return null;
  }
}

/**
 * Tylko odmowa merytoryczna (400 — zły ładunek, 422 — kanał ocenił zlecenie i go nie przyjął) znaczy
 * „nie wykonane". Pozostałe 4xx (token, uprawnienia, konflikt, limit zapytań, limit czasu) nie mówią nic
 * o tym, czy wcześniejsza próba tym samym `command_id` przeniosła pieniądze — wynik zostaje nieznany.
 */
const KODY_ODMOWY = new Set([400, 422]);
const odrzucone = (e) => KODY_ODMOWY.has(e?.status);
const opisBledu = (e) => String(e instanceof Error ? e.message : e).slice(0, MAKS_KOMUNIKATU);

/**
 * @param {{ db: any, teraz?: () => Date, limitWysylkiMs?: number, limitOdczytuMs?: number,
 *   log?: (...tekst: string[]) => void }} opcje
 */
export function createZwrotyPieniedzy({
  db,
  teraz = () => new Date(),
  limitWysylkiMs = LIMIT_WYSYLKI_MS,
  limitOdczytuMs = LIMIT_ODCZYTU_MS,
  log = () => {},
}) {
  const teraz_ = () => teraz().toISOString();

  function wTransakcji(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const wynik = fn();
      db.exec('COMMIT');
      return wynik;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  const zlecenie = (id) => db.prepare('SELECT * FROM zwroty_pieniedzy WHERE id = ?').get(id) ?? null;
  const zleceniePoKomendzie = (commandId) =>
    db.prepare('SELECT * FROM zwroty_pieniedzy WHERE command_id = ?').get(commandId) ?? null;
  const zleceniaPlatnosci = (paymentId) =>
    db.prepare('SELECT * FROM zwroty_pieniedzy WHERE payment_id = ? ORDER BY id').all(paymentId);
  const zamowienieZwrotu = (zwrotId) => db.prepare('SELECT zamowienie_id FROM zwroty WHERE id = ?').get(zwrotId);

  /** Zamówienie z kanałem i rozpakowanym surowym zamówieniem kanału. */
  function zamowienie(zamowienieId) {
    const w = db.prepare('SELECT id, sklep, surowe_json FROM zamowienia WHERE id = ?').get(zamowienieId);
    if (!w) throw bladOperatora('Nie ma takiego zamówienia.');
    return { id: w.id, kanal: w.sklep, surowe: parsujJson(w.surowe_json) };
  }

  /**
   * Rezerwacja albo wysyłka bez wyniku starsza niż `WIEK_OSIEROCENIA_MS` → `wynik_nieznany`. Bez tego
   * płatność zostałaby zablokowana na zawsze. Liczy się chwila ostatniej wysyłki (także „Sprawdź"),
   * a bez wysyłki — chwila zlecenia.
   */
  function oznaczOsierocone() {
    const granica = new Date(teraz().getTime() - WIEK_OSIEROCENIA_MS).toISOString();
    return db
      .prepare(
        `UPDATE zwroty_pieniedzy SET status = 'wynik_nieznany'
         WHERE status IN ('zarezerwowany','wyslany') AND COALESCE(wyslano_at, zlecono_at) < ?`,
      )
      .run(granica).changes;
  }

  /** Zlecenia zwrotu (z opisem statusu) do ekranu; osierocone są przestawiane przed odczytem. */
  function zleceniaZwrotu(zamowienieId, zwrotId) {
    oznaczOsierocone();
    return db
      .prepare(
        `SELECT zp.* FROM zwroty_pieniedzy zp JOIN zwroty z ON z.id = zp.zwrot_id
         WHERE zp.zwrot_id = ? AND z.zamowienie_id = ? ORDER BY zp.id`,
      )
      .all(zwrotId, zamowienieId)
      .map((w) => ({ ...w, opis: opisStatusuZwrotuPieniedzy(w.status) }));
  }

  /** Ręczne „Pieniądze oddane" jest niedozwolone, gdy zwrot ma zlecenie w toku. `null` = wolno. */
  function powodOdmowyRecznegoOddania(zwrotId) {
    oznaczOsierocone();
    const wToku = db
      .prepare(`SELECT 1 FROM zwroty_pieniedzy WHERE zwrot_id = ? AND status IN ${W_TOKU_SQL}`)
      .get(zwrotId);
    return wToku ? 'Zwrot pieniędzy tego zwrotu jest w toku' : null;
  }

  /** Lista zwrotów zamówienia z kanału; błąd albo przekroczony limit → `null`. */
  async function zwrotyKanalu(klient, orderId) {
    if (typeof orderId !== 'string' || !orderId) return null;
    try {
      const lista = await zLimitem(
        () => klient.pobierzZwrotyPieniedzyZamowienia(orderId),
        limitOdczytuMs,
        'limit czasu odczytu zwrotów pieniędzy',
      );
      return Array.isArray(lista) ? lista : null;
    } catch {
      return null;
    }
  }

  /**
   * Warunki zwrotu pieniędzy dla ekranu (przycisk kroku 2, ekran potwierdzenia) — ten sam zestaw, co przy
   * zapisie. Niczego nie wysyła. Z `zwrot` (po `parsujZwrot`) liczy też ładunek i sufit pozostałej wpłaty;
   * bez niego — warunki dla `pozycje` i sufit dla `kwotaGr`, gdy podana („Zleć ponownie”).
   * `odmowa: null` = wolno.
   */
  async function ocena({
    zamowienieId,
    klient,
    zwrotPieniedzy,
    zgoda,
    zgloszenie = null,
    pozycje = [],
    zwrot = null,
    powod,
    commandId,
    kwotaGr = null,
  }) {
    const zam = zamowienie(zamowienieId);
    const wynik = { odmowa: null, surowe: zam.surowe, ladunek: null, kwotaGr };
    const wstepny = powodOdmowyZwrotuPieniedzy({ zwrotPieniedzy, zgoda, surowe: zam.surowe, zwrotyAllegro: [] });
    if (wstepny) return { ...wynik, odmowa: wstepny };
    if (zwrot) {
      const l = ladunekZwrotuPieniedzy({ zwrot, surowe: zam.surowe, commandId, powod });
      if (l.blad) return { ...wynik, odmowa: l.blad };
      Object.assign(wynik, { ladunek: l.ladunek, kwotaGr: l.kwotaGr });
    }
    oznaczOsierocone();
    const paymentId = zam.surowe?.payment?.id;
    const zlecenia = typeof paymentId === 'string' && paymentId ? zleceniaPlatnosci(paymentId) : [];
    const zwrotyAllegro = await zwrotyKanalu(klient, zam.surowe?.id);
    wynik.odmowa =
      powodOdmowyZwrotuPieniedzy({
        zwrotPieniedzy,
        zgoda,
        surowe: zam.surowe,
        zlecenia,
        zgloszenie,
        pozycje: zwrot?.pozycje ?? pozycje,
        zwrotyAllegro,
      }) ??
      (wynik.kwotaGr == null
        ? null
        : powodOdmowySufitu(wynik.kwotaGr, { surowe: zam.surowe, zlecenia, zwrotyAllegro }));
    return wynik;
  }

  /**
   * Rachunek kupującego ze zgłoszenia zwrotu w kanale — tylko do pokazania na ekranie. Bez zapisu i bez logu:
   * to dane osobowe, które mają żyć wyłącznie w odpowiedzi kanału.
   */
  async function rachunekKupujacego(klient, zewnetrzneId) {
    try {
      const zgloszenie = await zLimitem(
        () => klient.pobierzZwrotKupujacego(zewnetrzneId),
        limitOdczytuMs,
        'limit czasu odczytu zgłoszenia zwrotu',
      );
      const konto = zgloszenie?.refund?.bankAccount;
      const numer = konto?.iban || konto?.accountNumber;
      if (typeof numer !== 'string' || !numer) return { blad: true };
      return { blad: false, wlasciciel: typeof konto.owner === 'string' ? konto.owner : '', numer };
    } catch {
      return { blad: true };
    }
  }

  function wpisDoLogu(w, kto) {
    const zam = zamowienieZwrotu(w.zwrot_id);
    if (!zam) return;
    dopiszLog(db, zam.zamowienie_id, {
      akcja: AKCJA_LOGU,
      wynik: `${zl(w.kwota_gr)} zł, ${opisStatusuZwrotuPieniedzy(w.status)}, ${kto ?? w.kto}`,
    });
  }

  /**
   * Status zlecenia z kanału (odpowiedź na POST albo odczyt). Zapis tylko, gdy wiersz jest nadal
   * w statusie `oczekiwany` — równoległy zapis innej ścieżki wygrywa. `SUCCESS` oddaje pieniądze
   * z dniem zlecenia (wtedy zeszły z salda sprzedawcy), nie z chwilą odczytu.
   */
  function zapiszStatus(w, oczekiwany, status, allegroId = null) {
    const at = teraz_();
    const koniec = STATUSY_ZAKONCZONE.includes(status) ? at : null;
    return wTransakcji(() => {
      const zmiana = db
        .prepare(
          `UPDATE zwroty_pieniedzy SET status = ?, allegro_id = COALESCE(?, allegro_id), komunikat = NULL,
             zakonczono_at = COALESCE(?, zakonczono_at)
           WHERE id = ? AND status = ?`,
        )
        .run(status, allegroId, koniec, w.id, oczekiwany);
      if (!zmiana.changes) return false;
      if (status === 'SUCCESS') {
        const zam = zamowienieZwrotu(w.zwrot_id);
        oznaczPieniadzeOddane(db, zam.zamowienie_id, w.zwrot_id, w.zlecono_at);
      }
      return true;
    });
  }

  /** Jedna próba wysyłki wiersza; ciało = zapisany ładunek z `command_id` TEGO wiersza. */
  async function wyslij(w, klient) {
    const start = db
      .prepare(
        `UPDATE zwroty_pieniedzy SET status = 'wyslany', wyslano_at = ?
         WHERE id = ? AND status IN ('zarezerwowany','wynik_nieznany')`,
      )
      .run(teraz_(), w.id);
    // Inna ścieżka już wysyła albo wynik jest znany — drugi POST niczego nie rozstrzyga.
    if (!start.changes) return zlecenie(w.id);
    const ladunek = { ...parsujJson(w.ladunek_json), commandId: w.command_id };
    let odpowiedz;
    try {
      odpowiedz = await zLimitem(
        () => klient.zlecZwrotPieniedzy(ladunek),
        limitWysylkiMs,
        'Allegro nie odpowiedziało w limicie czasu',
      );
    } catch (e) {
      const status = odrzucone(e) ? 'odrzucony' : 'wynik_nieznany';
      db.prepare(
        `UPDATE zwroty_pieniedzy SET status = ?, komunikat = ?,
           zakonczono_at = CASE WHEN ? = 'odrzucony' THEN ? ELSE zakonczono_at END
         WHERE id = ? AND status = 'wyslany'`,
      ).run(status, opisBledu(e), status, teraz_(), w.id);
      return zlecenie(w.id);
    }
    const status = typeof odpowiedz?.status === 'string' ? odpowiedz.status : null;
    const allegroId = typeof odpowiedz?.id === 'string' ? odpowiedz.id : null;
    // Status spoza listy nie trafia do kolumny `status`: wiersz wypadłby z pollera i odblokował płatność.
    if (status == null || allegroId == null || !ZNANE_STATUSY.has(status)) {
      db.prepare(
        `UPDATE zwroty_pieniedzy SET status = 'wynik_nieznany', allegro_id = COALESCE(?, allegro_id), komunikat = ?
         WHERE id = ? AND status = 'wyslany'`,
      ).run(allegroId, 'Allegro nie potwierdziło zlecenia', w.id);
      return zlecenie(w.id);
    }
    zapiszStatus(w, 'wyslany', status, allegroId);
    return zlecenie(w.id);
  }

  function wymagajUuid(commandId) {
    if (typeof commandId !== 'string' || !UUID.test(commandId)) throw bladOperatora('Brak identyfikatora zlecenia');
  }

  /**
   * „Zapisz i zwróć pieniądze przez Allegro": zwrot OMS z dzisiejszą datą (Warszawa) i zlecenie w kanale.
   * `dane` = zwrot po `parsujZwrot`; jego data jest pomijana — miesiąc zwrotu wyznacza dzień zlecenia.
   * Ten sam `commandId` drugi raz → istniejący wiersz bez wysyłki (`nowe: false`).
   */
  async function zlec({
    zamowienieId,
    klient,
    zwrotPieniedzy,
    zgoda,
    dane,
    zgloszenieId = null,
    powod,
    commandId,
    kto,
  }) {
    wymagajUuid(commandId);
    const byl = zleceniePoKomendzie(commandId);
    if (byl) return { zlecenie: byl, nowe: false };
    const zam = zamowienie(zamowienieId);
    const daneDzis = { ...dane, data: dzienWarszawa(teraz_()) };
    const z = ladunekZwrotuPieniedzy({ zwrot: daneDzis, surowe: zam.surowe, commandId, powod });
    if (z.blad) throw bladOperatora(z.blad);
    const wstepny = powodOdmowyZwrotuPieniedzy({ zwrotPieniedzy, zgoda, surowe: zam.surowe, zwrotyAllegro: [] });
    if (wstepny) throw bladOperatora(wstepny);
    const zwrotyAllegro = await zwrotyKanalu(klient, zam.surowe.id);

    const rezerwacja = wTransakcji(() => {
      const juz = zleceniePoKomendzie(commandId);
      if (juz) return { zlecenie: juz, nowe: false };
      oznaczOsierocone();
      const zlecenia = zleceniaPlatnosci(z.ladunek.payment.id);
      const zgloszenie = zgloszenieId == null ? null : zgloszenieZwrotu(db, zam.id, zgloszenieId);
      if (zgloszenieId != null && !zgloszenie)
        throw bladOperatora('Nie ma takiego zgłoszenia zwrotu przy tym zamówieniu.');
      const odmowa =
        powodOdmowyZwrotuPieniedzy({
          zwrotPieniedzy,
          zgoda,
          surowe: zam.surowe,
          zlecenia,
          zgloszenie,
          pozycje: daneDzis.pozycje ?? [],
          zwrotyAllegro,
        }) ?? powodOdmowySufitu(z.kwotaGr, { surowe: zam.surowe, zlecenia, zwrotyAllegro });
      if (odmowa) throw bladOperatora(odmowa);
      const nowy = zgloszenie
        ? dodajZwrotZeZgloszeniaBezTransakcji(db, zam.id, zgloszenie.id, daneDzis)
        : dodajZwrotBezTransakcji(db, zam.id, daneDzis);
      const id = wstawZlecenie(db, {
        zwrot_id: nowy.id,
        kanal: zam.kanal,
        payment_id: z.ladunek.payment.id,
        order_id: z.ladunek.order.id,
        command_id: commandId,
        ladunek_json: JSON.stringify(z.ladunek),
        kwota_gr: z.kwotaGr,
        powod: z.ladunek.reason,
        zlecono_at: teraz_(),
        kto,
      });
      if (id == null) throw bladOperatora('Zwrot pieniędzy tej płatności jest w toku');
      return { zlecenie: zlecenie(id), nowe: true };
    });
    if (!rezerwacja.nowe) return rezerwacja;

    const po = await wyslij(rezerwacja.zlecenie, klient);
    wpisDoLogu(po, kto);
    return { zlecenie: po, nowe: true };
  }

  /** „Sprawdź" przy wyniku nieznanym: ten sam `command_id`, ten sam ładunek. Inny status → bez wysyłki. */
  async function sprawdz({ zamowienieId, klient, zlecenieId, kto }) {
    oznaczOsierocone();
    const w = db
      .prepare(
        `SELECT zp.* FROM zwroty_pieniedzy zp JOIN zwroty z ON z.id = zp.zwrot_id
         WHERE zp.id = ? AND z.zamowienie_id = ?`,
      )
      .get(zlecenieId, zamowienieId);
    if (!w) throw bladOperatora('Nie ma takiego zlecenia zwrotu pieniędzy przy tym zamówieniu.');
    if (w.status !== 'wynik_nieznany') return w;
    const po = await wyslij(w, klient);
    wpisDoLogu(po, kto);
    return po;
  }

  /**
   * „Zleć ponownie" po zleceniu zamkniętym bez pieniędzy: nowy wiersz tego samego zwrotu, ten sam ładunek
   * z nowym `commandId`, warunki i sufit liczone od nowa, data zwrotu = dzień nowego zlecenia.
   */
  async function zlecPonownie({ zamowienieId, klient, zwrotPieniedzy, zgoda, zwrotId, commandId, kto }) {
    wymagajUuid(commandId);
    const byl = zleceniePoKomendzie(commandId);
    if (byl) return { zlecenie: byl, nowe: false };
    const zam = zamowienie(zamowienieId);
    if (!zwrotZamowienia(db, zam.id, zwrotId)) throw bladOperatora('Nie ma takiego zwrotu przy tym zamówieniu.');
    const wstepny = powodOdmowyZwrotuPieniedzy({ zwrotPieniedzy, zgoda, surowe: zam.surowe, zwrotyAllegro: [] });
    if (wstepny) throw bladOperatora(wstepny);
    const zwrotyAllegro = await zwrotyKanalu(klient, zam.surowe.id);

    const rezerwacja = wTransakcji(() => {
      const juz = zleceniePoKomendzie(commandId);
      if (juz) return { zlecenie: juz, nowe: false };
      oznaczOsierocone();
      const w = zwrotZamowienia(db, zam.id, zwrotId);
      const ostatnie =
        db.prepare('SELECT * FROM zwroty_pieniedzy WHERE zwrot_id = ? ORDER BY id DESC LIMIT 1').get(zwrotId) ?? null;
      const nie = powodOdmowyZleceniaPonownie(ostatnie, w);
      if (nie) throw bladOperatora(nie);
      const zlecenia = zleceniaPlatnosci(ostatnie.payment_id);
      const zgloszenie = db.prepare('SELECT status FROM zwroty_kanalu WHERE zwrot_id = ?').get(zwrotId) ?? null;
      const odmowa =
        powodOdmowyZwrotuPieniedzy({
          zwrotPieniedzy,
          zgoda,
          surowe: zam.surowe,
          zlecenia,
          zgloszenie,
          pozycje: w.pozycje,
          zwrotyAllegro,
        }) ?? powodOdmowySufitu(ostatnie.kwota_gr, { surowe: zam.surowe, zlecenia, zwrotyAllegro });
      if (odmowa) throw bladOperatora(odmowa);
      const data = db
        .prepare('UPDATE zwroty SET data = ? WHERE id = ? AND korekta_zlecona_at IS NULL AND korekta_numer IS NULL')
        .run(dzienWarszawa(teraz_()), zwrotId);
      if (!data.changes) throw bladOperatora('Zwrot ma już korektę');
      const id = wstawZlecenie(db, {
        zwrot_id: zwrotId,
        kanal: ostatnie.kanal,
        payment_id: ostatnie.payment_id,
        order_id: ostatnie.order_id,
        command_id: commandId,
        ladunek_json: JSON.stringify({ ...parsujJson(ostatnie.ladunek_json), commandId }),
        kwota_gr: ostatnie.kwota_gr,
        powod: ostatnie.powod,
        zlecono_at: teraz_(),
        kto,
      });
      if (id == null) throw bladOperatora('Zwrot pieniędzy tej płatności jest w toku');
      return { zlecenie: zlecenie(id), nowe: true };
    });
    if (!rezerwacja.nowe) return rezerwacja;

    const po = await wyslij(rezerwacja.zlecenie, klient);
    wpisDoLogu(po, kto);
    return { zlecenie: po, nowe: true };
  }

  /**
   * Krok pollera: zlecenia kanału przyjęte i czekające na wynik → odczyt stanu z kanału. Status spoza
   * listy i zlecenie, którego kanał nie zna, zostają bez zmian (wpis w logu procesu). Błąd jednego
   * odczytu nie zatrzymuje pozostałych; po pętli wychodzi jako błąd kanału.
   */
  async function odczytajWyniki(kanal, klient) {
    const wiersze = db
      .prepare(
        `SELECT * FROM zwroty_pieniedzy WHERE kanal = ? AND allegro_id IS NOT NULL AND status IN ${OCZEKUJACE_SQL}
         ORDER BY id`,
      )
      .all(kanal);
    const bledy = [];
    for (const w of wiersze) {
      try {
        const r = await klient.pobierzZwrotPieniedzy(w.allegro_id);
        const status = r?.status;
        if (status == null) {
          log(`poller zwrotów: brak zlecenia zwrotu pieniędzy ${w.allegro_id} w kanale ${kanal}`);
          continue;
        }
        if (status === w.status) continue;
        if (!ZNANE_STATUSY.has(status)) {
          log(`poller zwrotów: nieznany status zwrotu pieniędzy ${String(status)}`);
          continue;
        }
        if (zapiszStatus(w, w.status, status)) wpisDoLogu({ ...w, status }, null);
      } catch (e) {
        bledy.push(opisBledu(e));
      }
    }
    if (bledy.length) throw new Error(`odczyt wyniku zwrotu pieniędzy: ${bledy.join('; ')}`);
  }

  return {
    oznaczOsierocone,
    zleceniaZwrotu,
    powodOdmowyRecznegoOddania,
    ocena,
    rachunekKupujacego,
    zleceniePoKomendzie,
    zlec,
    sprawdz,
    zlecPonownie,
    odczytajWyniki,
  };
}
