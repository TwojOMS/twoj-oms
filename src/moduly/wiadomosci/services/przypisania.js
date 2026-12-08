export class NieczynneKontoPrzypisania extends Error {}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{kanal: string, rozmowaId: string, kontoId: number|null, przypisal: number, teraz: string}} dane
 */
export function przypisz(db, { kanal, rozmowaId, kontoId, przypisal, teraz }) {
  // Sprawdzenie konta w tym samym zapisie zabezpiecza przed jego równoczesnym wyłączeniem.
  const { changes } = db
    .prepare(
      `INSERT INTO rozmowy_przypisania (kanal, rozmowa_id, konto_id, przypisal_konto_id, przypisane_at)
       SELECT $kanal, $rozmowaId, $kontoId, $przypisal, $teraz
       WHERE $kontoId IS NULL OR EXISTS (SELECT 1 FROM konta WHERE id = $kontoId AND czynne = 1)
       ON CONFLICT (kanal, rozmowa_id) DO UPDATE SET
         konto_id = excluded.konto_id,
         przypisal_konto_id = excluded.przypisal_konto_id,
         przypisane_at = excluded.przypisane_at`,
    )
    .run({ kanal, rozmowaId, kontoId, przypisal, teraz });
  if (!changes) throw new NieczynneKontoPrzypisania('Wybierz istniejące, czynne konto.');
}

export const KOLUMNY_PRZYPISANIA = `p.konto_id, p.przypisal_konto_id, p.przypisane_at,
  k.imie AS imie_prowadzacego, k.login AS login_prowadzacego, k.czynne AS czynne_prowadzacego,
  autor.imie AS imie_przypisujacego, autor.login AS login_przypisujacego`;

/** @param {import('node:sqlite').DatabaseSync} db @param {string} kanal @param {string} rozmowaId */
export function odczytajPrzypisanie(db, kanal, rozmowaId) {
  const wiersz = db
    .prepare(
      `SELECT ${KOLUMNY_PRZYPISANIA} FROM rozmowy_przypisania p
       LEFT JOIN konta k ON k.id = p.konto_id
       LEFT JOIN konta autor ON autor.id = p.przypisal_konto_id
       WHERE p.kanal = ? AND p.rozmowa_id = ?`,
    )
    .get(kanal, rozmowaId);
  return wiersz ? przypisanieZWiersza(wiersz) : null;
}

/** @param {import('node:sqlite').DatabaseSync} db @param {string} kanal @param {string} rozmowaId */
export function zdejmijPrzypisanie(db, kanal, rozmowaId) {
  db.prepare('DELETE FROM rozmowy_przypisania WHERE kanal = ? AND rozmowa_id = ?').run(kanal, rozmowaId);
}

/** @returns {import('../../../domena/rozmowy.js').Przypisanie|null} */
export function przypisanieZWiersza(w) {
  if (w.przypisal_konto_id == null) return null;
  return {
    kontoId: w.konto_id,
    imie: w.imie_prowadzacego,
    login: w.login_prowadzacego,
    czynne: w.czynne_prowadzacego === 1,
    przypisal: { kontoId: w.przypisal_konto_id, imie: w.imie_przypisujacego, login: w.login_przypisujacego },
    at: w.przypisane_at,
  };
}
