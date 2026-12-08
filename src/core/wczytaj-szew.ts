import { fileURLToPath } from 'node:url';

export async function wczytajSzew<T>(adres: URL, nazwaEksportu: string): Promise<T | null> {
  try {
    const modul = await import(/* @vite-ignore */ adres.href);
    return modul[nazwaEksportu] as T;
  } catch (blad) {
    // Brak zależności obecnego szwu oznacza niespójny eksport i musi przerwać start.
    if (blad instanceof Error && 'code' in blad && blad.code === 'ERR_MODULE_NOT_FOUND') {
      const brak = /Cannot find module '([^']+)'/u.exec(blad.message)?.[1];
      if (brak && (brak === adres.href || brak === fileURLToPath(adres))) return null;
    }
    throw blad;
  }
}
