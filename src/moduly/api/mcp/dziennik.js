export const WYNIKI_MCP = ['OK', 'BLAD_ARGUMENTU', 'BLAD', 'ZA_DUZY'];

export function zapiszWywolanieMcp(db, { kluczId, at, narzedzie, wynik, czasMs, pozycji, parametry }) {
  const nazwy = parametry.filter((nazwa) => typeof nazwa === 'string' && /^[a-z_]{1,40}$/.test(nazwa));
  db.prepare(
    `INSERT INTO mcp_dziennik (klucz_id, at, narzedzie, wynik, czas_ms, pozycji, parametry)
    VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(kluczId ?? null, at, narzedzie, wynik, czasMs, pozycji ?? null, JSON.stringify(nazwy));
}

export function ostatnieWywolaniaMcp(db, { ile = 50 } = {}) {
  return db
    .prepare(
      `SELECT d.at, k.nazwa AS klucz_nazwa, d.narzedzie, d.wynik, d.czas_ms, d.pozycji
      FROM mcp_dziennik d LEFT JOIN klucze_api k ON k.id = d.klucz_id
      ORDER BY d.at DESC, d.id DESC LIMIT ?`,
    )
    .all(ile);
}

export function wyczyscDziennikMcp(db, { starszeNiz }) {
  db.prepare('DELETE FROM mcp_dziennik WHERE at < ?').run(starszeNiz);
}
