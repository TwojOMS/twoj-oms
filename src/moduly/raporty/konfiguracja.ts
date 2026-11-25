import type { Srodowisko } from '../../core/kontrakty.ts';
import { definicjeKanalow, type DefinicjaKanalu } from '../kanaly/konfiguracja.ts';
import { wczytajKlasyfikacje } from '../kanaly/klasyfikacja.ts';
import { regulyHistorii } from '../kanaly/historia.ts';
import { brakujaceKluczeKanalu } from '../kanaly/kompletnosc.ts';
import { kluczOkresu } from '../../domena/okres-rozliczeniowy.js';
import { szewHistorii } from '../../domena/szew-historii.js';

/** Pola historii, gdy drzewo nie ma modułu historii sprzedaży. */
const BEZ_HISTORII = { kontoHistorii: null, nazwaSklepuHistorii: null, dataImportuHistorii: () => null };
/** Daty pokrycia opisują dane danej instalacji, nie daty wdrożenia firmy autora. */
function dzien(env: Srodowisko, klucz: string): string | null {
  const wartosc = env[klucz]?.trim();
  if (!wartosc) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(wartosc)) throw new Error(`${klucz}: oczekiwany dzień RRRR-MM-DD`);
  try {
    kluczOkresu(wartosc);
  } catch {
    throw new Error(`${klucz}: niepoprawna data kalendarzowa`);
  }
  return wartosc;
}

export function wczytajRaporty(env: Srodowisko) {
  return wczytajRaportyDlaKanalow(env, definicjeKanalow(env));
}

export function wczytajRaportyDlaKanalow(env: Srodowisko, definicje: readonly DefinicjaKanalu[]) {
  const klasyfikacja = wczytajKlasyfikacje(env, definicje);
  const historia: {
    kontoHistorii: number | null;
    nazwaSklepuHistorii: string | null;
    dataImportuHistorii: () => string | null;
  } = szewHistorii?.konfiguracjaRaportow(env, klasyfikacja.konta) ?? BEZ_HISTORII;
  let nazwy: unknown;
  try {
    nazwy = JSON.parse(env.OMS_RAPORTY_NAZWY_KANALOW ?? '{}');
  } catch {
    throw new Error('OMS_RAPORTY_NAZWY_KANALOW: niepoprawny JSON');
  }
  if (
    !nazwy ||
    typeof nazwy !== 'object' ||
    Array.isArray(nazwy) ||
    Object.values(nazwy).some((v) => typeof v !== 'string' || !v.trim())
  ) {
    throw new Error('OMS_RAPORTY_NAZWY_KANALOW: oczekiwany obiekt niepustych etykiet kanałów');
  }
  for (const kanal of Object.keys(nazwy))
    if (!klasyfikacja.raporty.has(kanal)) throw new Error('OMS_RAPORTY_NAZWY_KANALOW: nieznany kanał raportowy');
  return {
    regulySprzedazy: { ...regulyHistorii(env), klasyfikacja },
    kontoHistorii: historia.kontoHistorii,
    podlogaZwrotow: dzien(env, 'OMS_RAPORTY_PODLOGA_ZWROTOW'),
    pierwszyDzienOms: dzien(env, 'OMS_STATYSTYKI_PIERWSZY_DZIEN'),
    nazwyKanalow: nazwy as Record<string, string>,
    nazwaSklepuHistorii: historia.nazwaSklepuHistorii,
    // Data importu sprawdzana w tym miejscu literału — kolejność odmów startu jak przed wydzieleniem modułu.
    dataImportuHistorii: historia.dataImportuHistorii(),
    podlogaKosztow: (() => {
      const m = env.OMS_RAPORTY_PODLOGA_KOSZTOW?.trim();
      if (!m) return null;
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m))
        throw new Error('OMS_RAPORTY_PODLOGA_KOSZTOW: oczekiwany miesiąc RRRR-MM');
      return m;
    })(),
    definicje,
    // Źródła zamówień dla automatu granic — OD i braki kluczy tą samą regułą, co /health (D01).
    zrodlaKanalow: definicje.map((d) => ({
      typ: d.typ,
      prefiks: d.prefiks,
      raport: d.raport ?? null,
      od: String(env[`${d.prefiks}_OD`] ?? '').trim(),
      braki: brakujaceKluczeKanalu(d, env),
    })),
  };
}

export type KonfiguracjaRaportow = ReturnType<typeof wczytajRaporty>;
