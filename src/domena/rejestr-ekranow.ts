import { AsyncLocalStorage } from 'node:async_hooks';

export type Ekran = {
  readonly klucz: string;
  readonly etykieta: string;
  readonly href: string | null;
  readonly prefiksy: readonly string[];
  readonly dokladne?: readonly string[];
  readonly nawigacja?: {
    readonly dzial: string;
    readonly grupa?: string;
    readonly kolejnosc: number;
    readonly etykieta?: string;
  };
  readonly role?: readonly string[];
};

export const kontekstRejestruEkranow = new AsyncLocalStorage<readonly Ekran[]>();
