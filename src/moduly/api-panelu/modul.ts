import type { ModulOms } from '../../core/kontrakty.ts';
import { trasaApiZamowieniaZKarty } from './trasy/api-zamowienia-z-karty.js';
import type { UslugaZamowienZKarty } from '../zamowienia/modul.ts';

/** API panelu indywidualnego (zamówienia z karty); te same usługi co interfejs OMS. */
export const modulApiPanelu: ModulOms = {
  nazwa: 'api-panelu',
  wersja: '1.0.0',
  wymaga: ['rdzen', 'web', 'kanaly', 'faktury', 'zamowienia'],
  konfiguracja: () => null,
  migracje: [],
  uprawnienia: [],
  menu: [],
  zbuduj: (ctx) => ({
    zegary: [],
    trasy: (app) => {
      trasaApiZamowieniaZKarty(app, {
        db: ctx.db,
        proforma: ctx.usluga('faktury', 'proforma'),
        opcjeZw: ctx.usluga<() => { zw: boolean }>('zamowienia', 'opcjeZw'),
        zamowieniaZKarty: ctx.usluga<UslugaZamowienZKarty>('zamowienia', 'zamowieniaZKarty'),
      });
    },
  }),
};
