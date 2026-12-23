import type { Migracja } from '../../../core/kontrakty.ts';

// Odrzucona płatność przesyłki u kuriera: kod odmowy (`platnosc_odrzucona`) i chwila z odpowiedzi kuriera
// (`platnosc_odrzucona_at`, tekst bez przeliczania). Dwie kolumny NULL, bez indeksu — czytane tylko razem z wierszem
// przesyłki. Każda dokładana tylko gdy jej brak, więc ponowne uruchomienie jest bezpieczne.
export const migracjaPlatnosciOdrzuconej: Migracja = {
  numer: 1,
  nazwa: 'odrzucona płatność przesyłki u kuriera',
  wykonaj(db) {
    const jest = new Set(db.prepare('PRAGMA table_info(przesylki)').all().map((k) => (k as { name: string }).name));
    for (const kolumna of ['platnosc_odrzucona', 'platnosc_odrzucona_at']) {
      if (!jest.has(kolumna)) db.exec(`ALTER TABLE przesylki ADD COLUMN ${kolumna} TEXT`);
    }
  },
};
