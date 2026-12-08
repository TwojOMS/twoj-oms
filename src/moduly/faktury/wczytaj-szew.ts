// Jedyne miejsce, w którym wspólny kod sięga po pliki TwojeFaktury (plik WSPÓLNY).
// Kopia bez modułu TwojeFaktury nie ma `szew-twojefaktury.ts` → `null` (moduł „wkrótce”, bez tabel `tf_*`).
import { wczytajSzew as wczytajSzewModulu } from '../../core/wczytaj-szew.ts';
import type { SzewTwojeFaktury } from './szew-kontrakt.ts';

export const ADRES_SZWU = new URL('./szew-twojefaktury.ts', import.meta.url);

export function wczytajSzew(adres: URL = ADRES_SZWU): Promise<SzewTwojeFaktury | null> {
  return wczytajSzewModulu<SzewTwojeFaktury>(adres, 'szewTwojeFaktury');
}

export const szewTwojeFaktury: SzewTwojeFaktury | null = await wczytajSzew();
