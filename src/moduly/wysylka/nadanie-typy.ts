import type {
  AdresOdbiorcyKuriera,
  Kurier,
  PaczkaKuriera,
  WynikNadania,
  ZamowienieDoWysylki,
} from '../../core/kontrakty.ts';
import type { createWooClient } from '../../oms/woo/client.js';
import type { pobierzZamowienie } from '../../oms/db/zamowienia.js';
import type { MapaKurierow } from './kurierzy.ts';

export type KurierNadania = Omit<Kurier, 'sprawdzPrzesylke' | 'statusPrzesylki'> & {
  sprawdzPrzesylke?: (id: string, zamowienie?: Pick<ZamowienieDoWysylki, 'sklep'>) => Promise<WynikNadania>;
  statusPrzesylki?: (numer: string, kontekst?: { kanal?: string; carrier?: string }) => Promise<unknown>;
  /** Ponowny zakup przesyłki z odrzuconą płatnością (po zapisanym identyfikatorze). */
  oplacPonownie?: (id: string, zamowienie?: Pick<ZamowienieDoWysylki, 'sklep'> | null) => Promise<WynikNadania>;
  /** Usunięcie nieopłaconej przesyłki u kuriera. */
  anulujNieoplacona?: (id: string) => Promise<{ anulowana: true; status: string }>;
  bezSledzenia?: boolean;
};
export type KurierSledzenia = {
  nadaj?: never;
  sprawdzPrzesylke?: never;
  statusPrzesylki: (numer: string, kontekst?: { kanal?: string; carrier?: string }) => Promise<unknown>;
  bezSledzenia?: boolean;
};
export type ZamowienieNadania = ZamowienieDoWysylki & { pochodzenie?: string; kwota_brutto?: string | number | null };
export type OpcjeNadania = {
  db: Parameters<typeof pobierzZamowienie>[0];
  kurierzy: MapaKurierow;
  klienci?: Record<string, Pick<ReturnType<typeof createWooClient>, 'dodajNotatke'>>;
  klienciKanalow?: Record<string, any>;
  katalogEtykiet: string;
  paczkaDomyslna?: PaczkaKuriera;
  /** Odstęp przed powtórką notatki; testy podają atrapę. */
  czekaj?: (ms: number) => Promise<void>;
};
export type OpcjePaczkiNadania = {
  kolejnosc?: number;
  komentarz?: string | null;
  adres?: AdresOdbiorcyKuriera;
  punktOdbioru?: string | null;
  kwotaPobrania?: string | null;
  kurierWybrany?: string;
  pobranieNaTejPaczce?: boolean;
  drukowac?: boolean;
  /** Niedopłata, którą operator potwierdził na ekranie (kwota pobrania poniżej niej). */
  potwierdzonaNiedoplata?: string | null;
  /** Nadanie zbiorcze: kurierzy, którzy w tej partii odrzucili płatność — kolejna paczka u nich jest pomijana. */
  kurieryBezPlatnosci?: ReadonlySet<string>;
};
/** Metadane wyjątków rzucanych przez rzeczywiste adaptery kurierskie. */
export type BladNadania = Error & {
  pobranieNiepotwierdzone?: boolean;
  numerListu?: string | null;
  shipmentId?: string | number | null;
  surowa?: string | null;
  /** Paczka pominięta w partii, bo ten kurier odrzucił już płatność. */
  pominietyPlatnosc?: boolean;
  /** Błąd po zakupie przesyłki — opłata mogła przejść. */
  poZakupie?: boolean;
};
export type ZapisPrzesylki = {
  numerListu?: string | null;
  etykietaSciezka?: string | null;
  etykietaZplSciezka?: string | null;
  surowa?: string | null;
  adresUzyty?: string | null;
  idPrzesylkiKuriera?: string | number | null;
  opis?: string | null;
};
