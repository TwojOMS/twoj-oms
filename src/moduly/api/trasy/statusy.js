import { ETYKIETY } from '../../../domena/status.js';
import { statusyWKolejnosci } from '../../../oms/db/statusy.js';
import { wymagajZakresu } from '../zakres.js';

export function trasaStatusy(app, { db }) {
  app.get('/statusy', { preHandler: wymagajZakresu('zamowienia:odczyt') }, async () => ({
    statusy: statusyWKolejnosci(db).map(({ klucz, etykieta }) => ({
      klucz,
      nazwa: etykieta,
      wlasny: !Object.hasOwn(ETYKIETY, klucz),
    })),
  }));
}
