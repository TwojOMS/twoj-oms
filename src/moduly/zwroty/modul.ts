import type { ModulOms } from '../../core/kontrakty.ts';
import { registerZwrotyRoutes } from './trasy/rejestracja.js';
import { registerFormularzRoutes } from './trasy/formularz.js';
import { registerAkcjeRoutes } from './trasy/akcje.js';
import { registerKorektyRoutes } from './trasy/korekty.js';
import { createKorekta } from './services/korekta.js';
import { migracjaZwrotowKanalow } from './migracje/0001-zwroty-kanalow.ts';
import { createPollerZwrotow } from './services/poller-zwrotow.js';
import { zegarPolleraZwrotow } from './zegary.ts';
import { registerListaZwrotowRoutes } from './trasy/lista.js';
import { liczbaDoDecyzji } from './services/lista-zwrotow.js';

// Klient należy do faktur; zwroty budują wyłącznie usługę domenową korekt.
// Zgłoszenia zwrotu czyta poller z klientów kanałów (moduł `kanaly`).
export const modulZwroty: ModulOms = {
  nazwa: 'zwroty',
  wersja: '1.0.0',
  wymaga: ['rdzen', 'web', 'faktury', 'kanaly'],
  konfiguracja: () => ({}),
  migracje: [migracjaZwrotowKanalow],
  // Między Przesyłkami (20) a Fakturami (30).
  menu: [
    {
      dzial: 'sprzedaz',
      grupa: 'obsluga',
      etykieta: 'Zwroty',
      adres: '/zwroty',
      uprawnienie: 'zwroty-zamowienia',
      kolejnosc: 25,
      licznik: ({ db }) => liczbaDoDecyzji(db),
    },
  ],
  uprawnienia: [
    {
      klucz: 'zwroty-zamowienia',
      etykieta: 'Obsługa zwrotu i korekty',
      role: ['administrator', 'sprzedaz', 'produkcja'],
    },
  ],
  zbuduj: (ctx) => {
    const infakt = ctx.usluga<any>('faktury', 'infakt');
    const korekta = infakt
      ? createKorekta({
          db: ctx.db,
          infakt,
          nipSprzedawcy: () => ctx.usluga<any>('faktury', 'config').nipBdoFirmy?.()?.nip,
        })
      : null;
    // Żywe mapy modułu kanałów: konto połączone po starcie trafia do następnego przebiegu.
    const tokenyKanalow = ctx.usluga<Record<string, any>>('kanaly', 'tokenyKanalow');
    const pollerZwrotow = createPollerZwrotow({
      db: ctx.db,
      klienci: ctx.usluga<Record<string, any>>('kanaly', 'klienciKanalow'),
      sklepy: ctx.usluga<Record<string, any>>('kanaly', 'klienciSklepow'),
      brakiKanalu: (kanal: string) => tokenyKanalow?.[kanal]?.stanDlaEkranu().brakujaceUprawnienia ?? [],
      teraz: ctx.teraz,
      log: ctx.log,
    });
    return {
      uslugi: { korekta, pollerZwrotow },
      zegary: [zegarPolleraZwrotow({ pollerZwrotow, log: ctx.log })],
      trasy: (app) => {
        const definicje = ctx.usluga<any>('faktury', 'config').definicje;
        // `infakt` (klient albo program) — nazwa programu w zdaniach ekranu zwrotu i odmów korekty.
        // Wybór modułu faktur — zdanie „faktury wyłączone” w odmowie korekty (bez modułu faktur — `null`, stary tekst).
        let wyborProgramu: any = null;
        try {
          wyborProgramu = ctx.usluga<any>('faktury', 'wyborProgramu');
        } catch {
          wyborProgramu = null;
        }
        const opcje = {
          db: ctx.db,
          definicje,
          korekta: ctx.usluga<any>('zwroty', 'korekta'),
          infakt,
          wyborProgramu,
          // Klient kanału do zwrotu pieniędzy (przycisk kroku 2, zlecenie, „Sprawdź", „Zleć ponownie").
          klienci: ctx.usluga<Record<string, any>>('kanaly', 'klienciKanalow'),
        };
        registerZwrotyRoutes(app, { db: ctx.db, definicje });
        registerListaZwrotowRoutes(app, { db: ctx.db, definicje, teraz: ctx.teraz });
        registerFormularzRoutes(app, opcje);
        registerAkcjeRoutes(app, opcje);
        registerKorektyRoutes(app, opcje);
      },
    };
  },
};
