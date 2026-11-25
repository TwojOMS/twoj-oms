import { openOmsDb as otworzProdukcja } from '../../src/oms/db/db.ts';
import { kategoriaDlaNip, przypnijKategorie } from '../../src/oms/db/kategorie-kosztow.js';
export * from '../../src/oms/db/dane-miesieczne.js';
// Baza testów raportów zaczyna jak produkt: z pustą tabelą danych miesięcznych. Każdy test, który
// potrzebuje miesiąca, wpisuje go sam (`zapiszDaneMiesiaca`). Sam mechanizm importu startowego
// sprawdza tests/moduly/raporty/neutralny-produkt.test.ts na zmyślonych wierszach.
export function openOmsDb(...args) {
  const db = otworzProdukcja(...args);
  try {
    // Rachunek zarządczy w testach przypisuje dostawcę z jawnej mapy, neutralny produkt jej nie wgrywa.
    if (!kategoriaDlaNip(db, '5252674798')) przypnijKategorie(db, '5252674798', 'Prowizje sprzedażowe', 'zmienny');
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}
