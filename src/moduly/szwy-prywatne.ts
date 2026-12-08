// Szwy modułów prywatnych (plik WSPÓLNY — zostaje w kopii publicznej). Moduł prywatny nie jest importowany
// statycznie: jego szew ładuje się z adresu, a kopia bez katalogu modułu dostaje `null` i startuje bez niego.
// Każdy adres to osobna instrukcja w jednym wierszu, bo lista wycięcia modułu usuwa z kopii publicznej dokładnie
// ten wiersz (formater nie zwinie go z sąsiednimi).
import type { DatabaseSync } from 'node:sqlite';
import type { ModulOms, Srodowisko } from '../core/kontrakty.ts';
import { wczytajSzew } from '../core/wczytaj-szew.ts';

export type SzewModuluPrywatnego = Readonly<{
  modul: ModulOms;
  /** Flaga instalacji; bez niej modułu nie ma na liście, a baza nie dostaje jego tabel. */
  wlaczony: (env: Srodowisko) => boolean;
  /** Dane demo modułu dla bazy piaskownicy (generator demo, po danych wspólnych). Dostają konfigurację z
   * `modul.konfiguracja` i same rozpoznają próbę; poza nią nic nie robią. */
  daneDemo?: (db: DatabaseSync, o: Readonly<{ konfiguracja: unknown; teraz: Date }>) => Promise<void>;
}>;

const ADRESY: URL[] = [];

const wczytane = await Promise.all(ADRESY.map((adres) => wczytajSzew<SzewModuluPrywatnego>(adres, 'szew')));

export const SZWY_PRYWATNE: readonly SzewModuluPrywatnego[] = wczytane.filter((s) => s !== null);
