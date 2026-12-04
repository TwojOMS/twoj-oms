// Lustro watkow Centrum wiadomosci + dowody wysylki. Ten modul NIE zna Allegro i NIE zna
// regul autorespondera — sam zapis i odczyt. Decyzje siedzą w src/domena/ i w usługach modułu wiadomości.

import { tekstZAllegro } from '../../domena/tekst-allegro.js';

// ⚠️ ODCZYT DO EKRANU ROZWIJA ENCJE HTML z tekstu Allegro („&Oacute;" → „Ó") — powod i pomiar
// w domena/tekst-allegro.js. Lustro zostaje surowe. Rozwijamy WYLACZNIE to, co przyszlo
// z Allegro (`ostatnia_tresc` w `listaWatkow`, `tresc` w `wiadomosciWatku`):
// - NIE w `watek()` — poller czyta stamtad `ostatnia_tresc` i zapisuje ja z powrotem, wiec
//   rozwiniety tekst wrocilby do lustra i przy nastepnym odczycie rozwijal sie drugi raz;
// - NIGDY w dowodach z `allegro_odpowiedzi` — te wpisal czlowiek w panelu i „&oacute;"
//   napisane tam z palca ma zostac tekstem.
const czytelnyWatek = (w) => ({ ...w, ostatnia_tresc: tekstZAllegro(w.ostatnia_tresc) });

export function zapiszWatek(db, w) {
  db.prepare(
    `
    INSERT INTO allegro_watki
      (kanal, thread_id, interlocutor_login, last_message_date_time, typ, przeczytany,
       ostatnia_od_kupujacego, ostatnia_tresc, pobrany_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(kanal, thread_id) DO UPDATE SET
      interlocutor_login = excluded.interlocutor_login,
      last_message_date_time = excluded.last_message_date_time,
      typ = excluded.typ,
      przeczytany = excluded.przeczytany,
      ostatnia_od_kupujacego = excluded.ostatnia_od_kupujacego,
      ostatnia_tresc = excluded.ostatnia_tresc,
      pobrany_at = excluded.pobrany_at
  `,
  ).run(
    w.kanal,
    w.threadId,
    w.interlocutorLogin ?? null,
    w.lastMessageDateTime ?? null,
    w.typ ?? null,
    w.przeczytany ? 1 : 0,
    w.ostatniaOdKupujacego ? 1 : 0,
    w.ostatniaTresc ?? null,
    w.pobranyAt ?? new Date().toISOString(),
  );
}

// ⚠️⚠️ `zamkniete_do` JEDZIE RAZEM Z WIERSZEM, a nie osobnym wywolaniem — i to jest cala
// sztuczka tej funkcji. Czytelnikow watkow jest TRZECH: kolejka /wiadomosci, czuwacz formulki
// i tabelka ostrzezen na stronie glownej. Zlaczenie tutaj daje reczne „Zalatwione" wszystkim
// trzem naraz, bez zmiany w zadnym z nich — a trzy osobne odpytania to trzy okazje, zeby
// ktores zapomnialo i watek zamkniety recznie dalej wolal o pomoc w jednym miejscu.
//
// ⚠️ `w.*`, nigdy `*` — zlaczenie z `SELECT *` wciagneloby tez `z.kanal` i `z.thread_id`
// i nadpisaloby kolumny lustra wartosciami z drugiej tabeli.
const KOLUMNY_WATKU = 'w.*, z.zamkniete_do AS zamkniete_do';
const ZLACZENIE = `FROM allegro_watki w
  LEFT JOIN allegro_zamkniecia z ON z.kanal = w.kanal AND z.thread_id = w.thread_id`;

export function listaWatkow(db) {
  return db
    .prepare(`SELECT ${KOLUMNY_WATKU} ${ZLACZENIE} ORDER BY w.last_message_date_time DESC, w.thread_id DESC`)
    .all()
    .map(czytelnyWatek);
}

export function watek(db, kanal, threadId) {
  return db.prepare(`SELECT ${KOLUMNY_WATKU} ${ZLACZENIE} WHERE w.kanal = ? AND w.thread_id = ?`).get(kanal, threadId);
}

/**
 * Zamówienie, którego dotyczy wątek („Wstaw szablon" podstawia jego pola), albo `null`.
 *
 * Zachowuje numeryczny identyfikator dla dotychczasowych wywołań, np. podstawiania pól w szablonach.
 */
export function zamowienieWatku(db, kanal, login) {
  if (!kanal || !login) return null;
  return zamowieniaWatkow(db, [[kanal, login]])[0]?.id ?? null;
}

/**
 * Jeden odczyt dla wszystkich szukanych par konto–login. Najpierw dopasowuje login z danych
 * klienta, a dla starszych zapisów korzysta z surowej odpowiedzi Allegro.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {[string, string][]} pary
 * @returns {{kanal: string, login: string, id: number}[]}
 */
export function zamowieniaWatkow(db, pary) {
  if (!pary.length) return [];
  return db
    .prepare(
      `WITH szukane AS (
        SELECT DISTINCT json_extract(value, '$[0]') AS kanal, json_extract(value, '$[1]') AS login
        FROM json_each(?)
      ), zamowienia_kont AS MATERIALIZED (
        SELECT id, sklep, utworzone_at,
          CASE WHEN json_valid(klient_json) THEN json_extract(klient_json, '$.login') END AS login_klienta,
          CASE WHEN json_valid(surowe_json) THEN json_extract(surowe_json, '$.buyer.login') END AS login_surowy
        FROM zamowienia WHERE sklep IN (SELECT kanal FROM szukane)
      ), pasujace AS (
        SELECT s.kanal, s.login, z.id, z.utworzone_at, 0 AS kolejnosc
        FROM szukane s JOIN zamowienia_kont z ON z.sklep = s.kanal AND z.login_klienta = s.login
        UNION ALL
        SELECT s.kanal, s.login, z.id, z.utworzone_at, 1 AS kolejnosc
        FROM szukane s JOIN zamowienia_kont z ON z.sklep = s.kanal AND z.login_surowy = s.login
      ), wybrane AS (
        SELECT kanal, login, id, ROW_NUMBER() OVER (
          PARTITION BY kanal, login ORDER BY kolejnosc, utworzone_at DESC, id DESC
        ) AS pozycja
        FROM pasujace
      )
      SELECT kanal, login, id FROM wybrane WHERE pozycja = 1`,
    )
    .all(JSON.stringify(pary));
}

/**
 * Reczne „Zalatwione" przy watku.
 *
 * ⚠️ ZAPISUJEMY DATE OSTATNIEJ WIADOMOSCI, nie sam znacznik. Dzieki temu nowa wiadomosc
 * kupujacego otwiera watek z powrotem SAMA (domena/czyj-ruch-watku.js) — przelacznik bez
 * daty uciszalby go na zawsze, a nowe pytanie przepadaloby po cichu.
 *
 * ⚠️ NADPISUJE: po nowej wiadomosci wolno zamknac watek jeszcze raz.
 */
export function zamknijWatek(db, kanal, threadId, zamknieteDo, teraz) {
  db.prepare(
    `
    INSERT INTO allegro_zamkniecia (kanal, thread_id, zamkniete_do, zamkniete_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(kanal, thread_id) DO UPDATE SET
      zamkniete_do = excluded.zamkniete_do,
      zamkniete_at = excluded.zamkniete_at
  `,
  ).run(kanal, threadId, zamknieteDo, teraz ?? new Date().toISOString());
}

/**
 * Dowod wysylki. ⚠️ Wolany PRZED strzalem do Allegro. Przy duplikacie formulki rzuca
 * (indeks czesciowy `allegro_formulka_raz`) — i to jest poprawne zachowanie, nie usterka:
 * wolajacy ma sie wtedy wycofac, a nie wysylac.
 */
export function zapiszDowod(db, { kanal, threadId, rodzaj, tresc }, teraz = new Date().toISOString()) {
  const w = db
    .prepare(
      `
    INSERT INTO allegro_odpowiedzi (kanal, thread_id, rodzaj, tresc, zapisany_at)
    VALUES (?, ?, ?, ?, ?)
  `,
    )
    .run(kanal, threadId, rodzaj, tresc, teraz);
  return { id: Number(w.lastInsertRowid) };
}

export function oznaczWyslane(db, id, teraz = new Date().toISOString()) {
  db.prepare('UPDATE allegro_odpowiedzi SET wyslany_at = ?, blad = NULL WHERE id = ? AND wyslany_at IS NULL').run(
    teraz,
    id,
  );
}

// ⚠️ BLAD NIE KASUJE WPISU. Skasowanie zwolniloby indeks i przy nastepnym przebiegu
// formulka poszlaby drugi raz — a nie wiemy, czy pierwsza nie dotarla.
export function oznaczBlad(db, id, komunikat, { tylkoBezWyniku = false } = {}) {
  db.prepare(
    `UPDATE allegro_odpowiedzi SET blad = ? WHERE id = ? AND wyslany_at IS NULL
    ${tylkoBezWyniku ? 'AND blad IS NULL' : ''}`,
  ).run(String(komunikat), id);
}

export function dowody(db, kanal, threadId) {
  return db
    .prepare('SELECT * FROM allegro_odpowiedzi WHERE kanal = ? AND thread_id = ? ORDER BY id')
    .all(kanal, threadId);
}

/**
 * Wiadomosci watku, chronologicznie. Upsert po (kanal, thread_id, message_id) — poller
 * przechodzi po tych samych wiadomosciach przy kazdej zmianie watku i nie moze ich dublowac.
 */
export function zapiszWiadomosci(db, kanal, threadId, wiadomosci = []) {
  const wpis = db.prepare(`
    INSERT INTO allegro_wiadomosci
      (kanal, thread_id, message_id, od_kupujacego, tresc, utworzona_at, typ, zamowienie_id, oferta_id, wiecej_zalacznikow)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(kanal, thread_id, message_id) DO UPDATE SET
      od_kupujacego = excluded.od_kupujacego, tresc = excluded.tresc,
      utworzona_at = excluded.utworzona_at, typ = excluded.typ,
      zamowienie_id = excluded.zamowienie_id, oferta_id = excluded.oferta_id,
      wiecej_zalacznikow = excluded.wiecej_zalacznikow
  `);
  const zalacznik = db.prepare(`
    INSERT INTO allegro_wiadomosci_zalaczniki
      (kanal, thread_id, message_id, allegro_id, nazwa, mime, status_allegro, stan)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'czeka')
    ON CONFLICT(kanal, message_id, allegro_id) DO UPDATE SET
      status_allegro = excluded.status_allegro,
      stan = CASE
        WHEN excluded.status_allegro = 'SAFE' AND status_allegro IS NOT 'SAFE'
          AND stan = 'odrzucony' AND blad = 'STATUS_ALLEGRO' THEN 'czeka'
        ELSE stan END,
      blad = CASE
        WHEN excluded.status_allegro = 'SAFE' AND status_allegro IS NOT 'SAFE'
          AND stan = 'odrzucony' AND blad = 'STATUS_ALLEGRO' THEN NULL
        ELSE blad END
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const m of wiadomosci) {
      wpis.run(
        kanal,
        threadId,
        m.id,
        m.author?.isInterlocutor ? 1 : 0,
        m.text ?? null,
        m.createdAt ?? null,
        m.type ?? null,
        m.relatesTo?.order?.id ?? null,
        m.relatesTo?.offer?.id ?? null,
        m.hasAdditionalAttachments ? 1 : 0,
      );
      for (const a of m.attachments ?? []) {
        const sciezka = a.url ? URL.parse(a.url)?.pathname : null;
        const allegroId = sciezka?.slice(sciezka.lastIndexOf('/') + 1);
        if (!allegroId) continue;
        // Brak nazwy od Allegro nie może zablokować zapisu całego wątku przy każdym przebiegu pollera.
        zalacznik.run(
          kanal,
          threadId,
          m.id,
          allegroId,
          a.fileName || 'zalacznik',
          a.mimeType ?? null,
          a.status ?? null,
        );
      }
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function wiadomosciWatku(db, kanal, threadId) {
  return db
    .prepare(
      `
    SELECT * FROM allegro_wiadomosci WHERE kanal = ? AND thread_id = ?
    ORDER BY utworzona_at, rowid
  `,
    )
    .all(kanal, threadId)
    .map((m) => ({ ...m, tresc: tekstZAllegro(m.tresc) }));
}

export function zalacznikiWatku(db, kanal, threadId) {
  return db
    .prepare(
      `SELECT id, message_id AS messageId, allegro_id AS allegroId, nazwa, mime, status_allegro AS statusAllegro,
        rozmiar, sha256, stan, proby, blad, pobrany_at AS pobranyAt
      FROM allegro_wiadomosci_zalaczniki WHERE kanal = ? AND thread_id = ? ORDER BY id`,
    )
    .all(kanal, threadId);
}

/** Ile formulek FAKTYCZNIE wyszlo od `odIso` — bezpiecznik ilosciowy czuwacza. */
export function licznikFormulek(db, odIso) {
  const r = db
    .prepare(
      `
    SELECT COUNT(*) AS ile FROM allegro_odpowiedzi
    WHERE rodzaj = 'formulka' AND wyslany_at IS NOT NULL AND wyslany_at >= ?
  `,
    )
    .get(odIso);
  return Number(r.ile);
}
