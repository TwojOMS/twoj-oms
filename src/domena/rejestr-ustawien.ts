import { AsyncLocalStorage } from 'node:async_hooks';

export type PozycjaUstawien = {
  readonly klucz: string;
  readonly etykieta: string;
  readonly href: string;
  readonly grupa: 'firma' | 'sprzedaz' | 'komunikacja' | 'integracje' | 'system';
  readonly uprawnienie?: string;
  readonly tylkoAdmin?: boolean;
};

const rejestr = new AsyncLocalStorage<{
  wszystkie: readonly PozycjaUstawien[];
  modulowe: readonly PozycjaUstawien[];
}>();

export function utworzKontekstUstawien(rdzen: readonly PozycjaUstawien[], moduly: readonly PozycjaUstawien[]) {
  const modulowe = Object.freeze(moduly.map((p) => Object.freeze({ ...p })));
  const sklad = { wszystkie: Object.freeze([...rdzen, ...modulowe]), modulowe };
  return <T>(fn: () => T): T => rejestr.run(sklad, fn);
}

export function pozycjeUstawienModulow() {
  return rejestr.getStore()?.modulowe ?? [];
}

export function pozycjeUstawienDlaRejestru(rdzen: readonly PozycjaUstawien[]) {
  return rejestr.getStore()?.wszystkie ?? rdzen;
}

export function widocznaPozycjaUstawien(
  pozycja: PozycjaUstawien,
  { admin = false, konto }: { admin?: boolean; konto?: { admin?: boolean; uprawnienia?: ReadonlySet<string> } | null },
) {
  if (admin || konto?.admin) return true;
  return !pozycja.tylkoAdmin && (!pozycja.uprawnienie || konto?.uprawnienia?.has(pozycja.uprawnienie) === true);
}
