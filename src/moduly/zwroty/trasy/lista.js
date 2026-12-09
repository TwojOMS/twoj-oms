import { KOLEJKI_ZWROTOW, licznikiKolejek, stronaKolejki } from '../services/lista-zwrotow.js';
import { adresKanalu } from '../../../domena/kanaly.js';
import { adresKartyZamowienia } from '../../../domena/adres-karty-zamowienia.js';
import { fmtDzienKrotko } from '../../../domena/format-daty.js';
import { zl, zlotowki } from '../../../domena/kwoty.js';

const DOMYSLNA = KOLEJKI_ZWROTOW[0].klucz;

function adresKolejki(kolejka, strona = 1) {
  const pytanie = new URLSearchParams();
  if (kolejka !== DOMYSLNA) pytanie.set('kolejka', kolejka);
  if (strona > 1) pytanie.set('strona', String(strona));
  const tekst = pytanie.toString();
  return `/zwroty${tekst ? `?${tekst}` : ''}`;
}

/** `GET /zwroty?kolejka=&strona=` — kolejki zgłoszeń i zwrotów; uprawnienie `zwroty-zamowienia` (rejestr ekranów). */
export function registerListaZwrotowRoutes(app, { db, definicje, teraz = () => new Date() }) {
  app.get('/zwroty', async (req, reply) => {
    const zadana = typeof req.query?.kolejka === 'string' ? req.query.kolejka : '';
    const kolejka = KOLEJKI_ZWROTOW.some((k) => k.klucz === zadana) ? zadana : DOMYSLNA;
    const chwila = teraz();
    const liczniki = licznikiKolejek(db, { teraz: chwila });
    const strona = stronaKolejki(db, { kolejka, strona: req.query?.strona, teraz: chwila });
    const etykietaKolejki = KOLEJKI_ZWROTOW.find((k) => k.klucz === kolejka).etykieta;
    return reply.view('zwroty-lista.ejs', {
      title: 'Zwroty',
      szerokosc: 'tabela',
      fmtDzien: fmtDzienKrotko,
      etykietaKolejki,
      kolejki: KOLEJKI_ZWROTOW.map((k) => ({
        etykieta: k.etykieta,
        liczba: liczniki[k.klucz],
        href: adresKolejki(k.klucz),
        aktywna: k.klucz === kolejka,
      })),
      wiersze: strona.wiersze.map((w) => ({
        ...w,
        kanalEtykieta: w.kanal ? adresKanalu(w.kanal, definicje) : '',
        karta: w.zamowienieId != null ? adresKartyZamowienia(w.zamowienieId, {}, definicje) : null,
        prowizjaZwrocona: w.prowizjaZwroconaGr == null ? '' : zlotowki(zl(w.prowizjaZwroconaGr)),
      })),
      stronicowanie:
        strona.stron > 1
          ? {
              strona: strona.strona,
              stron: strona.stron,
              lacznie: strona.lacznie,
              poprzednia: strona.strona > 1 ? adresKolejki(kolejka, strona.strona - 1) : null,
              nastepna: strona.strona < strona.stron ? adresKolejki(kolejka, strona.strona + 1) : null,
            }
          : null,
    });
  });
}
