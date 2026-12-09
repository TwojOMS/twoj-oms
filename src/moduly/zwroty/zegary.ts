import type { Zegar } from '../../core/kontrakty.ts';

/** Odstęp odczytu zgłoszeń zwrotu z kanałów. */
export const ODSTEP_POLLERA_ZWROTOW_MS = 900000;

type Log = (...tekst: string[]) => void;
const komunikat = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Odczyt zgłoszeń zwrotu, także zaraz po starcie. Błąd kanału albo przebiegu idzie do logu, zegar chodzi dalej. */
export function zegarPolleraZwrotow({
  pollerZwrotow,
  log,
}: {
  pollerZwrotow: { przebieg: () => Promise<{ bledy?: string[] } | unknown> };
  log: Log;
}): Zegar {
  return {
    nazwa: 'pollerZwrotow',
    odstepMs: ODSTEP_POLLERA_ZWROTOW_MS,
    naStarcie: true,
    przebieg: async () => {
      try {
        const wynik = (await pollerZwrotow.przebieg()) as { bledy?: string[] } | undefined;
        for (const blad of wynik?.bledy ?? []) log('poller zwrotów:', blad);
      } catch (e) {
        log('poller zwrotów:', komunikat(e));
      }
    },
  };
}
