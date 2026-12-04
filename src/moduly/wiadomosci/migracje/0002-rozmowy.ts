import type { Migracja } from '../../../core/kontrakty.ts';

export const migracjaRozmow: Migracja = {
  numer: 2,
  nazwa: 'kontekst rozmów, załączniki przychodzące, czat i odroczone odpowiedzi Allegro',
  wykonaj(db) {
    db.exec(`
      ALTER TABLE allegro_wiadomosci ADD COLUMN typ TEXT;
      ALTER TABLE allegro_wiadomosci ADD COLUMN zamowienie_id TEXT;
      ALTER TABLE allegro_wiadomosci ADD COLUMN oferta_id TEXT;
      ALTER TABLE allegro_wiadomosci ADD COLUMN wiecej_zalacznikow INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE allegro_wiadomosci_zalaczniki (
        id INTEGER PRIMARY KEY,
        kanal TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        allegro_id TEXT NOT NULL,
        nazwa TEXT NOT NULL,
        mime TEXT,
        status_allegro TEXT,
        rozmiar INTEGER,
        sha256 TEXT,
        stan TEXT NOT NULL DEFAULT 'czeka' CHECK (stan IN ('czeka', 'pobrany', 'blad', 'odrzucony')),
        proby INTEGER NOT NULL DEFAULT 0,
        blad TEXT,
        pobrany_at TEXT,
        UNIQUE (kanal, message_id, allegro_id)
      );
      CREATE INDEX allegro_wiadomosci_zalaczniki_watek ON allegro_wiadomosci_zalaczniki (kanal, thread_id);
      CREATE INDEX allegro_wiadomosci_zalaczniki_stan ON allegro_wiadomosci_zalaczniki (stan);

      ALTER TABLE allegro_sprawy ADD COLUMN termin TEXT;
      ALTER TABLE allegro_sprawy ADD COLUMN czat_aktywny INTEGER;
      ALTER TABLE allegro_sprawy ADD COLUMN aktualizacja_at TEXT;

      CREATE TABLE allegro_sprawy_czat (
        kanal TEXT NOT NULL,
        issue_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        rola TEXT,
        login TEXT,
        tresc TEXT,
        utworzona_at TEXT,
        zalaczniki_json TEXT,
        PRIMARY KEY (kanal, issue_id, message_id)
      );

      ALTER TABLE allegro_odpowiedzi ADD COLUMN wyslij_po TEXT;
      ALTER TABLE allegro_odpowiedzi ADD COLUMN cofnieta_at TEXT;
      ALTER TABLE allegro_odpowiedzi ADD COLUMN przejeta_at TEXT;
      CREATE INDEX allegro_odpowiedzi_wyslij_po ON allegro_odpowiedzi (wyslij_po)
        WHERE wyslany_at IS NULL AND cofnieta_at IS NULL;
      CREATE INDEX allegro_odpowiedzi_przejeta ON allegro_odpowiedzi (julianday(przejeta_at))
        WHERE przejeta_at IS NOT NULL AND wyslany_at IS NULL;
    `);
  },
};
