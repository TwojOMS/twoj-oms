// Kolejka odesłań statusu do kanałów (tabela z migracji modułu zamówień 0006).
// Sam SQL — o tym, co i kiedy wysłać, decyduje usługa wysyłki statusów.
//
// Czasy jako ISO, jak w całej bazie; `teraz` i `przed` przyjmują napis ISO albo `Date`. Brak czasu to błąd
// wywołującego — rzucamy, zamiast zapisać napis „undefined”, z którym wiersz utknąłby po cichu.
// Warunek `zlecen = ? AND stan = 'czeka'` przy zakończeniu i odłożeniu chroni przed wyścigiem: gdy zamówienie
// zlecono ponownie w trakcie wysyłki, wynik starej wysyłki nie zamyka nowego zlecenia.

const STANY_KONCOWE = ['wyslane', 'pominiete', 'blad'];
const LIMIT_BLEDOW_PARTII = 20;

const iso = (t, pole) => {
  if (t == null || t === '') throw new Error(`Kolejka odesłań statusu: brak czasu „${pole}”.`);
  return t instanceof Date ? t.toISOString() : String(t);
};

const SQL_ZLEC = `INSERT INTO odeslania_statusow (zamowienie_id, partia, kto, zlecone_at, nastepna_proba_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(zamowienie_id) WHERE stan = 'czeka'`;

/**
 * Zleca odesłanie statusu zamówień `ids`. Zamówienie, które już czeka, nie dostaje drugiego wiersza:
 * wiersz przejmuje nową partię i zlecającego, próby liczą się od zera, termin = teraz, `zlecen` + 1.
 * Przy `tylkoNowe` istniejący wiersz „czeka” zostaje nietknięty (także jego termin po przerwie kanału).
 * @returns {number} liczba wstawionych (nowych) wierszy
 */
export function zlecOdeslania(db, ids, { partia = null, kto = null, teraz, tylkoNowe = false }) {
  const kiedy = iso(teraz, 'teraz');
  const zapytanie = db.prepare(
    tylkoNowe
      ? `${SQL_ZLEC} DO NOTHING RETURNING zlecen`
      : `${SQL_ZLEC} DO UPDATE SET partia = excluded.partia, kto = excluded.kto,
           nastepna_proba_at = excluded.nastepna_proba_at, proby = 0, zlecen = zlecen + 1
         RETURNING zlecen`,
  );
  const wstaw = () => {
    let nowe = 0;
    for (const id of new Set(ids)) {
      // Nowy wiersz ma `zlecen = 1`; zaktualizowany — co najmniej 2; przy DO NOTHING brak wiersza.
      const w = zapytanie.get(id, partia, kto, kiedy, kiedy);
      if (w && w.zlecen === 1) nowe += 1;
    }
    return nowe;
  };
  if (db.isTransaction) return wstaw();
  db.exec('BEGIN IMMEDIATE');
  try {
    const nowe = wstaw();
    db.exec('COMMIT');
    return nowe;
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw e;
  }
}

/** Wiersze „czeka” z terminem ≤ teraz, najstarszy termin pierwszy; z kanałem (`sklep`) i numerem zamówienia. */
export function doWyslania(db, { teraz }) {
  return db
    .prepare(
      `SELECT o.*, z.sklep, z.numer
         FROM odeslania_statusow o
         JOIN zamowienia z ON z.id = o.zamowienie_id
        WHERE o.stan = 'czeka' AND o.nastepna_proba_at <= ?
        ORDER BY o.nastepna_proba_at, o.id`,
    )
    .all(iso(teraz, 'teraz'));
}

/** Zamyka wiersz stanem końcowym — tylko gdy nikt go w międzyczasie nie zlecił ponownie. @returns {number} changes */
export function zakonczOdeslanie(db, { id, zlecen, stan, wynik = null, teraz }) {
  if (!STANY_KONCOWE.includes(stan)) throw new Error(`Nieznany stan końcowy odesłania: ${stan}`);
  return Number(
    db
      .prepare(
        `UPDATE odeslania_statusow SET stan = ?, wynik = ?, zakonczone_at = ?
          WHERE id = ? AND zlecen = ? AND stan = 'czeka'`,
      )
      .run(stan, wynik, iso(teraz, 'teraz'), id, zlecen).changes,
  );
}

/** Odkłada wiersz na `nastepna` i liczy próbę — ten sam warunek co przy zakończeniu. @returns {number} changes */
export function odlozOdeslanie(db, { id, zlecen, nastepna }) {
  return Number(
    db
      .prepare(
        `UPDATE odeslania_statusow SET proby = proby + 1, nastepna_proba_at = ?
          WHERE id = ? AND zlecen = ? AND stan = 'czeka'`,
      )
      .run(iso(nastepna, 'nastepna'), id, zlecen).changes,
  );
}

/**
 * Stan partii dla paska postępu: liczby w stanach, kanały z wierszami „czeka”, pierwsze błędy z numerem.
 * @returns {null | { partia: string, razem: number, czeka: number, wyslane: number, pominiete: number,
 *   blad: number, kanalyCzeka: string[], bledy: { zamowienie_id: number, numer: string, wynik: string | null }[],
 *   wiecej: number }}
 */
export function stanPartii(db, partia) {
  const l = db
    .prepare(
      `SELECT COUNT(*) AS razem,
              COALESCE(SUM(stan = 'czeka'), 0) AS czeka,
              COALESCE(SUM(stan = 'wyslane'), 0) AS wyslane,
              COALESCE(SUM(stan = 'pominiete'), 0) AS pominiete,
              COALESCE(SUM(stan = 'blad'), 0) AS blad
         FROM odeslania_statusow WHERE partia = ?`,
    )
    .get(partia);
  if (!l || !l.razem) return null;
  const kanalyCzeka = db
    .prepare(
      `SELECT DISTINCT z.sklep FROM odeslania_statusow o JOIN zamowienia z ON z.id = o.zamowienie_id
        WHERE o.partia = ? AND o.stan = 'czeka' ORDER BY z.sklep`,
    )
    .all(partia)
    .map((w) => w.sklep);
  const bledy = db
    .prepare(
      `SELECT o.zamowienie_id, z.numer, o.wynik FROM odeslania_statusow o JOIN zamowienia z ON z.id = o.zamowienie_id
        WHERE o.partia = ? AND o.stan = 'blad' ORDER BY o.id LIMIT ?`,
    )
    .all(partia, LIMIT_BLEDOW_PARTII)
    .map((w) => ({ zamowienie_id: w.zamowienie_id, numer: w.numer, wynik: w.wynik }));
  return {
    partia,
    razem: l.razem,
    czeka: l.czeka,
    wyslane: l.wyslane,
    pominiete: l.pominiete,
    blad: l.blad,
    kanalyCzeka,
    bledy,
    wiecej: Math.max(0, l.blad - bledy.length),
  };
}

/** Wiersz „czeka” zamówienia, a bez niego ostatni zakończony; `null`, gdy zamówienie nie ma odesłań. */
export function odeslanieZamowienia(db, id) {
  return (
    db
      .prepare(
        `SELECT * FROM odeslania_statusow WHERE zamowienie_id = ?
          ORDER BY stan = 'czeka' DESC, zakonczone_at DESC, id DESC LIMIT 1`,
      )
      .get(id) ?? null
  );
}

/** Usuwa zakończone przed `przed`. Wiersza „czeka” nie rusza nigdy. @returns {number} liczba usuniętych */
export function sprzatnijOdeslania(db, { przed }) {
  return Number(
    db.prepare(`DELETE FROM odeslania_statusow WHERE stan <> 'czeka' AND zakonczone_at < ?`).run(iso(przed, 'przed'))
      .changes,
  );
}

/**
 * Z `ids` zostawia istniejące zamówienia, które mają kanał (bez ręcznych), w kolejności podania i bez powtórzeń.
 * @returns {number[]}
 */
export function zamowieniaZKanalem(db, ids) {
  const kolejno = [...new Set(ids.map(Number))];
  if (!kolejno.length) return [];
  const sa = new Set(
    db
      .prepare(`SELECT id FROM zamowienia WHERE id IN (SELECT value FROM json_each(?)) AND sklep <> 'reczne'`)
      .all(JSON.stringify(kolejno))
      .map((w) => Number(w.id)),
  );
  return kolejno.filter((id) => sa.has(id));
}
