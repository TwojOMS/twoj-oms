import type { Migracja } from '../../../core/kontrakty.ts';

export const migracjaMcpDziennik: Migracja = {
  numer: 1,
  nazwa: 'dziennik wywolan MCP',
  wykonaj(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS mcp_dziennik (
      id INTEGER PRIMARY KEY,
      klucz_id INTEGER,
      at TEXT NOT NULL,
      narzedzie TEXT NOT NULL,
      wynik TEXT NOT NULL CHECK (wynik IN ('OK', 'BLAD_ARGUMENTU', 'BLAD', 'ZA_DUZY')),
      czas_ms INTEGER NOT NULL,
      pozycji INTEGER,
      parametry TEXT NOT NULL
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS idx_mcp_dziennik_at ON mcp_dziennik (at)');
  },
};
