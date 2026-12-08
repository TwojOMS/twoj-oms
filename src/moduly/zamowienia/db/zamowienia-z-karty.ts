import type { DatabaseSync } from 'node:sqlite';

export function zamowieniePowiazaneZKarta(db: DatabaseSync, kartaId: string) {
  const wiersz = db.prepare('SELECT id, numer, utworzone_at FROM zamowienia WHERE karta_id = ?').get(kartaId);
  if (!wiersz) return null;
  const { id, numer, utworzone_at: utworzoneAt } = wiersz;
  if (typeof id !== 'number' || typeof numer !== 'string' || typeof utworzoneAt !== 'string') {
    throw new Error('Niepoprawne powiązanie zamówienia z kartą.');
  }
  return { id, numer, utworzoneAt };
}

export function numerZamowieniaZKarty(db: DatabaseSync, id: number): string | null {
  const numer = db.prepare('SELECT numer FROM zamowienia WHERE id = ?').get(id)?.numer;
  return typeof numer === 'string' ? numer : null;
}
