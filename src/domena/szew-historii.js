// Szew historii sprzedaży: jedyne miejsce, w którym rdzeń sięga po moduł `moduly/historia-sprzedazy/`
// (zaimportowana sprzedaż sprzed uruchomienia OMS-u). Drzewo bez modułu → `null`, a rdzeń liczy wtedy
// wyłącznie sprzedaż z OMS-u: bez wierszy historii, pasa zastrzeżeń i importu historii sklepu.
// Granice historii (`oms/db/granice.js`) i filtry zamówień testowych należą do rdzenia.
//
// Za „brak modułu” uchodzi WYŁĄCZNIE brak pliku szwu. Każdy inny błąd ładowania — także brak pliku, który
// szew importuje (częściowe wycięcie) — przerywa start. Specyfikator zmienny (URL), więc ani `tsc`, ani
// strażnik importów nie widzą krawędzi do modułu.
//
// Kształt szwu (`moduly/historia-sprzedazy/szew.js`):
//   nazwaZrodla: string
//   wierszeSprzedazy(db, { od, doDnia, reguly, czyTestowe, granicaDla }) — generator wierszy raportu (null co 500)
//   sprawdzGraniceBezHistorii(db, klasyfikacja, kanalyBezHistorii: Set<string>)
//   maHistorie(db): boolean
//   klienciPrzed(db, dzien): string[]
//   zastrzezenia(db, configRaportow, od): string[]
//   ostrzezenieBezTagu(wiersze): { kod, tresc } | null
//   konfiguracjaRaportow(env, konta): { kontoHistorii, nazwaSklepuHistorii, dataImportuHistorii: () => string | null }
//   konfiguracjaSklepu(env, klucz, prefiks): konfiguracja importu historii sklepu | null
//   sprawdzKontaKanalow(env, definicje, konta): void (rzuca)
//   createImportSklepu({ db, sklep, klient, konfiguracja, log })
import { fileURLToPath } from 'node:url';

export const ADRES_SZWU_HISTORII = new URL('../moduly/historia-sprzedazy/szew.js', import.meta.url);

function brakujacyModul(e) {
  if (e?.code !== 'ERR_MODULE_NOT_FOUND') return null;
  return /Cannot find module '([^']+)'/u.exec(String(e.message))?.[1] ?? null;
}

export async function wczytajSzewHistorii(adres = ADRES_SZWU_HISTORII) {
  try {
    const m = await import(/* @vite-ignore */ adres.href);
    // Plik szwu bez eksportu to uszkodzone drzewo, nie „brak modułu”.
    if (!m.szewHistorii) throw new Error(`Szew historii sprzedaży bez eksportu szewHistorii: ${adres.href}`);
    return m.szewHistorii;
  } catch (e) {
    const brak = brakujacyModul(e);
    if (brak && (brak === adres.href || brak === fileURLToPath(adres))) return null;
    throw e;
  }
}

export const szewHistorii = await wczytajSzewHistorii();

/**
 * Drzewo bez modułu, a baza ma zaimportowaną historię (np. paczka bez katalogu modułu na bazie firmy):
 * raport odmawia, zamiast po cichu liczyć bez sprzedaży sprzed granicy. Nowa instalacja nie ma tej tabeli.
 */
export function odmowaHistoriiBezModulu(db) {
  const tabela = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sprzedaz_historyczna'").get();
  if (!tabela || !db.prepare('SELECT 1 FROM sprzedaz_historyczna LIMIT 1').get()) return;
  const e = new Error(
    'Baza zawiera zaimportowaną historię sprzedaży, a ta instalacja nie ma modułu historii sprzedaży — raport bez niej byłby niepełny.',
  );
  e.dlaOperatora = true;
  throw e;
}

/** Szew z reguł raportu (`historia`, także `null` = bez modułu — testy kontraktu), domyślnie z drzewa. */
export const szewZRegul = (reguly) => (reguly && Object.hasOwn(reguly, 'historia') ? reguly.historia : szewHistorii);
