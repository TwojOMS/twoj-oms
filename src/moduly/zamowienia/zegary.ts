import type { Zegar } from '../../core/kontrakty.ts';
import { ODSTEP_PONAWIANIA_STATUSU_MS } from './services/sync-sklep.js';
import { ODSTEP_MIGAWKI_POWIADOMIEN_MS } from './services/migawka-powiadomien.js';

type Wynik = { kandydatow: number; zlecone: number };

const ODSTEP_WYSYLKI_STATUSOW_MS = 2000;
const ODSTEP_SPRZATANIA_ODESLAN_MS = 60 * 60 * 1000;
const PRZECHOWANIE_ODESLAN_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Ponawianie statusu, który nie dojechał do Allegro albo sklepu przez chwilową awarię — zleca do kolejki
 * odesłań, wysyła zegar `wysylkaStatusow`. Cichy, gdy nic nie zlecił; awaria przebiegu idzie do logu kontenera
 * i nie zatrzymuje zegara.
 */
export function zegarPonawianiaStatusow(o: {
  sync: { ponowPrzejsciowe: (a: { teraz: Date }) => Promise<Wynik> };
  teraz: () => Date;
  log: (...tekst: string[]) => void;
}): Zegar {
  return {
    nazwa: 'ponawianieStatusow',
    odstepMs: ODSTEP_PONAWIANIA_STATUSU_MS,
    przebieg: async () => {
      try {
        const w = await o.sync.ponowPrzejsciowe({ teraz: o.teraz() });
        if (w.zlecone > 0) o.log(`ponawianie statusów: ${w.zlecone} zamówień w kolejce do kanałów.`);
      } catch (e) {
        o.log('ponawianie statusów:', e instanceof Error ? e.message : String(e));
      }
    },
  };
}

/**
 * Wysyłka statusów do kanałów z kolejki: także zaraz po starcie (wiersze sprzed restartu). Tylko budzi kolejkę —
 * pętla wysyłki żyje własnym życiem, więc tyknięcie nie trwa tyle co wysyłka i runner nie zgłasza nakładek.
 * Raz na godzinę usuwa odesłania zakończone ponad 7 dni temu (pamięć ostatniego sprzątania w zegarze).
 */
export function zegarWysylkiStatusow(o: {
  wysylka: { budz: () => void };
  sprzatnij: (a: { przed: Date }) => unknown;
  teraz: () => Date;
}): Zegar {
  let sprzatane: number | null = null;
  return {
    nazwa: 'wysylkaStatusow',
    odstepMs: ODSTEP_WYSYLKI_STATUSOW_MS,
    naStarcie: true,
    przebieg: async () => {
      o.wysylka.budz();
      const t = o.teraz().getTime();
      if (sprzatane !== null && t - sprzatane < ODSTEP_SPRZATANIA_ODESLAN_MS) return;
      // Termin przed sprzątaniem: błąd bazy nie powtarza się co 2 s, tylko przy następnej godzinie.
      sprzatane = t;
      o.sprzatnij({ przed: new Date(t - PRZECHOWANIE_ODESLAN_MS) });
    },
  };
}

/**
 * Migawka powiadomień: także zaraz po starcie, żeby dzwonek po restarcie nie czekał odstępu na pierwszy stan.
 * Błąd przebiegu ląduje w stanie migawki (`/health`) i logu w samej usłudze, zegar idzie dalej.
 */
export function zegarMigawkiPowiadomien(o: { migawka: { przebieg: () => Promise<unknown> } }): Zegar {
  return {
    nazwa: 'migawkaPowiadomien',
    odstepMs: ODSTEP_MIGAWKI_POWIADOMIEN_MS,
    naStarcie: true,
    przebieg: async () => {
      await o.migawka.przebieg();
    },
  };
}
