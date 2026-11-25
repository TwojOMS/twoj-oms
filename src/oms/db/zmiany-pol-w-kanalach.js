const naTekst = (wartosc) => (wartosc == null ? null : String(wartosc));

/**
 * Zapisuje zmianę pola w kanale i zwraca id wpisu.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ kanal: string, kartaId: number, cel: string, pole: string, stara?: unknown, nowa?: unknown,
 *   kto: string, at: string, wynik: string, blad?: string | null }} zmiana
 */
export function zapiszZmianePola(
  db,
  { kanal, kartaId, cel, pole, stara = null, nowa = null, kto, at, wynik, blad = null },
) {
  const wpis = db
    .prepare(
      `INSERT INTO zmiany_pol_w_kanalach (kanal, karta_id, cel, pole, stara, nowa, kto, at, wynik, blad)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(kanal, kartaId, cel, pole, naTekst(stara), naTekst(nowa), kto, at, wynik, blad);
  return Number(wpis.lastInsertRowid);
}

export function zmianyPolKarty(db, kartaId, limit = 50) {
  return db
    .prepare('SELECT * FROM zmiany_pol_w_kanalach WHERE karta_id = ? ORDER BY at DESC, id DESC LIMIT ?')
    .all(kartaId, limit);
}
