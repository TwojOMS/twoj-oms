import { migracjaZalacznikow } from './migracje/0001-zalaczniki.ts';
import { migracjaRozmow } from './migracje/0002-rozmowy.ts';
import { migracjaPrzypisan } from './migracje/0003-przypisania.ts';
import type { ModulOms, Zegar } from '../../core/kontrakty.ts';
import type { DaneSprzedawcy } from '../../core/sprzedawca.ts';
import { konfiguracjaWiadomosci } from './konfiguracja.ts';
import { utworzUslugiWiadomosci, type FabrykiWiadomosci, type UslugiWiadomosci } from './uslugi.ts';
import { zegarPolleraWiadomosci, zegarCzuwaczaFormulki, zegarWysylkiOdroczonej } from './zegary.ts';
import { registerKlienciRoutes } from './trasy/klienci.js';
import { registerFakturaPdfRoutes } from './trasy/faktura-pdf.js';
import { registerWiadomosciRoutes } from './trasy/wiadomosci.js';
import { registerSzablonyWiadomosciRoutes } from './trasy/szablony.js';
import { utworzPodpisMaili } from './podpis-maili.js';
import { sprzedawcaZwolniony } from '../faktury/db/zwolnienie-vat.js';
import { zProgramu } from '../../integracje/program-fakturowy.ts';
import { kanalZWiadomosciami } from '../../domena/moduly-kanalow.ts';
import { mapaNaZadanie } from '../kanaly/kolekcje-na-zadanie.ts';
import { katalogZalacznikow } from './services/pobieranie-zalacznikow.js';
import { liczbaMoichWatkowCzekajacych } from '../../domena/czyj-ruch-watku.js';
import { statystykiRozmow } from './services/statystyki-rozmow.js';
import { odczytajPrzypisanie, przypisz, zdejmijPrzypisanie } from './services/przypisania.js';
export { utworzUslugiWiadomosci } from './uslugi.ts';

export type UslugaPrzypisan = {
  odczytaj: (kanal: string, rozmowaId: string) => ReturnType<typeof odczytajPrzypisanie>;
  przypisz: (dane: Parameters<typeof przypisz>[1]) => void;
  zdejmij: (kanal: string, rozmowaId: string) => void;
};

function konfiguracjaModulu(env: Parameters<typeof konfiguracjaWiadomosci>[0]) {
  return { ...konfiguracjaWiadomosci(env), katalogZalacznikow: katalogZalacznikow(env) };
}

export function createModulWiadomosci({
  fabryki = {},
  uslugi,
}: {
  fabryki?: FabrykiWiadomosci;
  uslugi?: UslugiWiadomosci;
} = {}): ModulOms<ReturnType<typeof konfiguracjaModulu>> {
  return {
    nazwa: 'wiadomosci',
    wersja: '1.0.0',
    wymaga: ['rdzen', 'web', 'kanaly', 'faktury'],
    migracje: [migracjaZalacznikow, migracjaRozmow, migracjaPrzypisan],
    konfiguracja: konfiguracjaModulu,
    kluczeIntegracji: ['SMTP_USER', 'SMTP_PASS'],
    uprawnienia: [
      { klucz: 'wiadomosci', etykieta: 'Wiadomości', role: ['administrator', 'sprzedaz'] },
      { klucz: 'klienci', etykieta: 'Klienci B2B', role: ['administrator', 'sprzedaz'] },
    ],
    menu: [
      // Grupa „Klienci” w menu bocznym (zgodnie z EKRANY.nawigacja).
      {
        dzial: 'sprzedaz',
        grupa: 'klienci',
        etykieta: 'Wiadomości',
        adres: '/wiadomosci',
        uprawnienie: 'wiadomosci',
        kolejnosc: 40,
      },
      {
        dzial: 'sprzedaz',
        grupa: 'klienci',
        etykieta: 'Klienci B2B',
        adres: '/klienci',
        uprawnienie: 'klienci',
        kolejnosc: 50,
      },
    ],
    zbuduj: (ctx) => {
      // Faktury posiadają dane dokumentów; jawny sprzedawca pochodzi z rdzenia.
      // Zamówienia są konsumentem wiadomości, więc GUS pobieramy dopiero w fazie tras.
      const u: UslugiWiadomosci =
        uslugi ??
        utworzUslugiWiadomosci({
          db: ctx.db,
          config: {
            ...ctx.usluga<object>('kanaly', 'config'),
            ...ctx.usluga<object>('faktury', 'config'),
            ...ctx.konfiguracja,
            sprzedawca: ctx.usluga<DaneSprzedawcy>('rdzen', 'sprzedawca'),
          },
          klienciKanalow: ctx.usluga('kanaly', 'klienciKanalow'),
          tokenyKanalow: ctx.usluga('kanaly', 'tokenyKanalow'),
          wolnoZapisywac: ctx.usluga<{ wolnoZapisywac: (k: string) => boolean }>('kanaly', 'rejestrKanalow')
            .wolnoZapisywac,
          proforma: ctx.usluga('faktury', 'proforma'),
          infakt: ctx.usluga('faktury', 'infakt'),
          // Wybór modułu faktur — zdanie „faktury wyłączone” w odmowie maila z fakturą (bez usługi — `null`).
          wyborProgramu: (() => {
            try {
              return ctx.usluga('faktury', 'wyborProgramu');
            } catch {
              return null;
            }
          })(),
          teraz: ctx.teraz,
          log: ctx.log,
          fabryki,
        });
      // Te same dwa argumenty frozen dochodzą do loggera rzeczywistego produktu.
      const log = ctx.log;
      const zegary: Zegar[] = [];
      if (u.pollerWiadomosci) zegary.push(zegarPolleraWiadomosci({ pollerWiadomosci: u.pollerWiadomosci, log }));
      if (u.czuwaczFormulki) zegary.push(zegarCzuwaczaFormulki({ czuwaczFormulki: u.czuwaczFormulki, log }));
      zegary.push(zegarWysylkiOdroczonej({ wysylkaOdroczona: u.wysylkaOdroczona, log }));
      // Podpis maili (marka, stopka) z Ustawień → Poczta — usługa dla tamtego ekranu i źródło oprawy tras
      // poniżej, liczonej przy każdym żądaniu (zmiana bez restartu; pole z pliku wygrywa).
      const podpisMaili = utworzPodpisMaili({
        db: ctx.db,
        oprawaPoczty: ctx.konfiguracja.oprawaPoczty,
        teraz: ctx.teraz,
      });
      return {
        uslugi: {
          ...u,
          przypisania: {
            odczytaj: (kanal, rozmowaId) => odczytajPrzypisanie(ctx.db, kanal, rozmowaId),
            przypisz: (dane) => przypisz(ctx.db, dane),
            zdejmij: (kanal, rozmowaId) => zdejmijPrzypisanie(ctx.db, kanal, rozmowaId),
          } satisfies UslugaPrzypisan,
          podpisMaili,
          policzMojeWiadomosci: (kontoId: number) => liczbaMoichWatkowCzekajacych(ctx.db, kontoId),
          statystykiRozmow: (zakres: Parameters<typeof statystykiRozmow>[1]) => statystykiRozmow(ctx.db, zakres),
        },
        zegary,
        trasy: (app) => {
          app.addHook('onClose', () => u.wysylkaOdroczona.zatrzymaj());
          const wszyscyKlienci = ctx.usluga<Record<string, any>>('wiadomosci', 'klienciWiadomosci');
          const klienci = mapaNaZadanie(
            () => Object.keys(wszyscyKlienci).filter(kanalZWiadomosciami),
            (sklep) => wszyscyKlienci[sklep],
          );
          // Szablony wiadomości — ekran w Ustawieniach i „Wstaw szablon" w wątku Allegro. Działają także
          // bez skonfigurowanej poczty (szablon da się przygotować przed podłączeniem SMTP).
          const oprawa = () => podpisMaili.oprawa();
          registerWiadomosciRoutes(app, {
            db: ctx.db,
            klienci,
            podpis: () => oprawa().podpis,
            katalog: ctx.konfiguracja.katalogZalacznikow,
            wysylkaOdroczona: u.wysylkaOdroczona,
            teraz: ctx.teraz,
          });
          registerSzablonyWiadomosciRoutes(app, { db: ctx.db, oprawa, config: u.config, teraz: ctx.teraz });
          const gus = Object.hasOwn(u, 'gus') ? u.gus : ctx.usluga('zamowienia', 'gus');
          // Firma zwolniona z VAT — ta sama reguła co karta zamówienia (`sprzedawcaZwolniony`), czytana
          // przy każdym żądaniu; przy inFakcie (i bez modułu faktur) `false`.
          const program = zProgramu({
            infakt: (() => {
              try {
                return ctx.usluga('faktury', 'infakt');
              } catch {
                return null;
              }
            })(),
          });
          const zwolnionaFirma = () => sprzedawcaZwolniony(ctx.db, program?.opis);
          registerFakturaPdfRoutes(app, { db: ctx.db, program, teraz: ctx.teraz });
          registerKlienciRoutes(app, { db: ctx.db, gus: gus as any, zwolnionaFirma });
        },
      };
    },
  };
}

export const modulWiadomosci = createModulWiadomosci();
