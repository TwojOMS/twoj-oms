import { czyjRuch, objeteZamknieciem } from '../../../domena/czyj-ruch-watku.js';
import { czekaOd, rodzaj, zakladka } from '../../../domena/rozmowy.js';
import { tekstZAllegro } from '../../../domena/tekst-allegro.js';
import { zamowieniaWatkow } from '../../../oms/db/allegro-watki.js';
import { KOLUMNY_PRZYPISANIA, przypisanieZWiersza } from './przypisania.js';

const klucz = (kanal, id) => JSON.stringify([kanal, id]);

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{teraz: Date}} _opcje
 * @returns {import('../../../domena/rozmowy.js').Rozmowa[]}
 */
export function rozmowyAllegro(db, _opcje) {
  // Stabilne sortowanie listy zachowuje pierwszeństwo problemu z zakupem przy remisie.
  const watki = db
    .prepare(
      `SELECT w.*, z.zamkniete_do, z.zamkniete_at, d.rodzaj AS rodzaj_dowodu, d.wyslany_at, ${KOLUMNY_PRZYPISANIA},
        EXISTS (
          SELECT 1 FROM allegro_wiadomosci_zalaczniki a WHERE a.kanal = w.kanal AND a.thread_id = w.thread_id
        ) AS ma_zalaczniki
      FROM allegro_watki w
      LEFT JOIN allegro_zamkniecia z ON z.kanal = w.kanal AND z.thread_id = w.thread_id
      LEFT JOIN rozmowy_przypisania p ON p.kanal = w.kanal AND p.rozmowa_id = w.thread_id
      LEFT JOIN konta k ON k.id = p.konto_id
      LEFT JOIN konta autor ON autor.id = p.przypisal_konto_id
      LEFT JOIN allegro_odpowiedzi d ON d.id = (
        SELECT id FROM allegro_odpowiedzi
        WHERE kanal = w.kanal AND thread_id = w.thread_id AND wyslany_at <> ''
        ORDER BY id DESC LIMIT 1
      )
      ORDER BY w.last_message_date_time DESC,
        CASE WHEN w.typ = 'POST_PURCHASE_ISSUE' THEN 0 ELSE 1 END,
        w.thread_id DESC`,
    )
    .all();
  const wiadomosci = db
    .prepare(
      `SELECT m.kanal, m.thread_id, m.od_kupujacego, m.utworzona_at, m.typ, m.zamowienie_id
      FROM allegro_wiadomosci m
      JOIN allegro_watki w USING (kanal, thread_id)
      ORDER BY julianday(m.utworzona_at), m.rowid`,
    )
    .all();
  const wedlugWatku = Map.groupBy(wiadomosci, (m) => klucz(m.kanal, m.thread_id));
  const doDopasowania = [];
  const rozmowy = watki.map((w) => {
    const historia = wedlugWatku.get(klucz(w.kanal, w.thread_id)) ?? [];
    const ostatniaKupujacego = historia.findLast((m) => m.od_kupujacego);
    const zamowienieId = historia.findLast((m) => m.zamowienie_id)?.zamowienie_id ?? null;
    const stan = czyjRuch(w, w.wyslany_at ? [{ rodzaj: w.rodzaj_dowodu, wyslany_at: w.wyslany_at }] : []);
    const rozmowa = {
      kanal: w.kanal,
      konto: w.kanal,
      id: w.thread_id,
      rozmowca: w.interlocutor_login ?? '',
      rodzaj: rodzaj({ typWiadomosci: ostatniaKupujacego?.typ }),
      zakladka: zakladka(stan),
      czekaOd: czekaOd(
        historia
          .filter((m) => m.utworzona_at)
          .map((m) => ({ odKupujacego: Boolean(m.od_kupujacego), at: m.utworzona_at })),
      ),
      termin: null,
      ostatniaTresc: tekstZAllegro(w.ostatnia_tresc) ?? '',
      ostatniaAt: w.last_message_date_time ?? '',
      maZalaczniki: Boolean(w.ma_zalaczniki),
      nieprzeczytana: !w.przeczytany,
      zamknietaAt: stan === 'zalatwione' && objeteZamknieciem(w) ? w.zamkniete_at : null,
      mozeOdpisac: true,
      mozeZamknac: true,
      zamowienieId,
      adresZewnetrzny: null,
      przypisanie: przypisanieZWiersza(w),
    };
    if (!zamowienieId && rozmowa.kanal && rozmowa.rozmowca) doDopasowania.push(rozmowa);
    return rozmowa;
  });
  const zamowienia = zamowieniaWatkow(
    db,
    doDopasowania.map(({ kanal, rozmowca }) => [kanal, rozmowca]),
  );
  const idZamowien = new Map(zamowienia.map(({ kanal, login, id }) => [klucz(kanal, login), String(id)]));
  for (const rozmowa of doDopasowania) {
    rozmowa.zamowienieId = idZamowien.get(klucz(rozmowa.kanal, rozmowa.rozmowca)) ?? null;
  }
  return rozmowy;
}
