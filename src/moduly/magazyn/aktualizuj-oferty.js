import { stronaOdmowy } from '../../core/web/odmowa.js';
import { klientCenKonta } from './ceny-kanalow.js';
import { createAktualizacjaOfert } from './services/aktualizuj-oferty.js';
import { LIMIT_KART } from './services/ceny-kanalow-podglad.js';
import { OdmowaPodgladu } from './services/podglad-podpisany.js';

const WIDOK = 'magazyn-aktualizuj-oferty.ejs';
const MAGAZYN = '/magazyn';
const POLA = new Map([
  ['cena', 'Cena'],
  ['sku', 'SKU'],
  ['marka', 'Marka'],
  ['wymiary', 'Wymiary'],
  ['waga', 'Waga'],
]);

function odmowaPodgladu(reply, e) {
  if (!(e instanceof OdmowaPodgladu)) throw e;
  const status = ['podpis', 'wybor'].includes(e.kod) ? 400 : 409;
  return stronaOdmowy(reply, status, e.message, { wroc: MAGAZYN, napisWroc: 'otwórz porównanie ponownie' });
}

export function registerAktualizujOfertyKanalow(
  app,
  { db, definicje, pomoc, sklepy, kontaAllegro, kontaErli, zapiszZmianePola },
) {
  const aktualizacja = createAktualizacjaOfert({
    db,
    definicje,
    klienci: () => ({
      ...sklepy,
      ...Object.fromEntries([...kontaAllegro(), ...kontaErli()].map(klientCenKonta)),
    }),
    zapiszZmianePola,
    blokujPromocjeWoo: true,
  });
  registerAktualizujOferty(app, { aktualizacja, definicje, pomoc });
}

export function registerAktualizujOferty(app, { aktualizacja, definicje, pomoc }) {
  const { numeryZaznaczone, pole } = pomoc;
  const etykiety = new Map(definicje.map((d) => [d.klucz, d.etykieta]));
  const doEkranu = (w) => ({
    ...w,
    etykietaKanalu: w.etykietaKanalu || etykiety.get(w.kanal) || w.kanal,
    etykietaPola: POLA.get(w.pole) ?? w.pole,
  });
  const uprawnienia = (req) => ({ admin: req.konto?.admin === true });

  // Obie trasy korzystają ze wspólnej ochrony dostępu do magazynu i haka CSRF.
  app.post('/magazyn/aktualizuj-oferty', async (req, reply) => {
    const ids = [...new Set(numeryZaznaczone(req.body?.zaznaczone))];
    const odmowa = (tekst) => stronaOdmowy(reply, 400, tekst, { wroc: MAGAZYN });
    if (!ids.length) return odmowa('Zaznacz co najmniej jedną kartę.');
    if (ids.length > LIMIT_KART) return odmowa(`Zaznacz najwyżej ${LIMIT_KART} kart.`);

    let podglad;
    try {
      podglad = await aktualizacja.porownaj(req.konto.login, ids, uprawnienia(req));
    } catch (e) {
      return odmowaPodgladu(reply, e);
    }

    return reply.view(WIDOK, {
      title: 'Porównanie ofert',
      podpis: podglad.podpis,
      moznaWyslac: podglad.wiersze.some((w) => w.doWyboru),
      porownanie: {
        wiersze: podglad.wiersze.map(doEkranu),
        wstrzymane: podglad.wstrzymane.map(doEkranu),
        bezZmian: podglad.bezZmian.map(doEkranu),
      },
      grupyWyniku: null,
    });
  });

  app.post('/magazyn/aktualizuj-oferty/wyslij', async (req, reply) => {
    const w = req.body?.w;
    const klucze = Array.isArray(w) ? w : typeof w === 'string' ? [w] : [];
    let wynik;
    try {
      wynik = await aktualizacja.zatwierdz(req.konto.login, pole(req.body, 'podpis'), klucze, uprawnienia(req));
    } catch (e) {
      return odmowaPodgladu(reply, e);
    }

    return reply.view(WIDOK, {
      title: 'Wynik aktualizacji ofert',
      porownanie: null,
      grupyWyniku: [
        { tytul: 'Zapisane', pozycje: wynik.zapisane.map(doEkranu) },
        { tytul: 'Błędy', pozycje: wynik.bledy.map(doEkranu) },
        { tytul: 'Pominięte', pozycje: wynik.pominiete.map(doEkranu) },
      ],
    });
  });
}
