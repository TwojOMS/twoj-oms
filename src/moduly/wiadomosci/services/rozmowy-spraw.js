import { czekaOd, rodzaj } from '../../../domena/rozmowy.js';
import { tekstZAllegro } from '../../../domena/tekst-allegro.js';
import { ID_METADANYCH_CZATU, STATUSY_OTWARTE } from './dyskusje.js';
import { KOLUMNY_PRZYPISANIA, przypisanieZWiersza } from './przypisania.js';

const klucz = ({ kanal, issue_id }) => JSON.stringify([kanal, issue_id]);
const czekaNaSprzedawce = (rola) => rola === 'BUYER' || rola === 'ADMIN';

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{teraz: Date}} _opcje
 * @returns {import('../../../domena/rozmowy.js').Rozmowa[]}
 */
export function rozmowySpraw(db, _opcje) {
  const sprawy = db
    .prepare(
      `SELECT s.*, m.rola AS rola_z_listy, m.utworzona_at AS data_z_listy, ${KOLUMNY_PRZYPISANIA},
        (SELECT wyslany_at FROM allegro_odpowiedzi
         WHERE kanal = s.kanal AND thread_id = 'sprawa:' || s.issue_id AND wyslany_at <> ''
         ORDER BY julianday(wyslany_at) DESC LIMIT 1) AS wyslany_at
       FROM allegro_sprawy s
       LEFT JOIN allegro_sprawy_czat m ON m.kanal = s.kanal AND m.issue_id = s.issue_id AND m.message_id = ?
       LEFT JOIN rozmowy_przypisania p ON p.kanal = s.kanal AND p.rozmowa_id = 'sprawa:' || s.issue_id
       LEFT JOIN konta k ON k.id = p.konto_id
       LEFT JOIN konta autor ON autor.id = p.przypisal_konto_id`,
    )
    .all(ID_METADANYCH_CZATU);
  const czat = db
    .prepare(
      `SELECT kanal, issue_id, rola, tresc, utworzona_at, json_array_length(zalaczniki_json) AS ile_zalacznikow
       FROM allegro_sprawy_czat WHERE message_id <> ? ORDER BY julianday(utworzona_at), rowid`,
    )
    .all(ID_METADANYCH_CZATU);
  const wedlugSprawy = Map.groupBy(czat, klucz);

  return sprawy.map((s) => {
    const historia = wedlugSprawy.get(klucz(s)) ?? [];
    const ostatnia = historia.at(-1);
    const mozeOdpisac = Boolean(s.czat_aktywny) && STATUSY_OTWARTE.includes(s.status);
    const wymagaOdpowiedzi = czekaNaSprzedawce(ostatnia ? ostatnia.rola : (s.rola_z_listy ?? 'BUYER'));
    const wiadomosci = historia
      .filter((m) => m.utworzona_at && (m.rola === 'SELLER' || czekaNaSprzedawce(m.rola)))
      .map((m) => ({ odKupujacego: czekaNaSprzedawce(m.rola), at: m.utworzona_at }));
    if (!ostatnia && wymagaOdpowiedzi && s.data_z_listy) wiadomosci.push({ odKupujacego: true, at: s.data_z_listy });
    const ostatniaProszacaOOdpowiedz = wiadomosci.findLast((m) => m.odKupujacego)?.at;
    const odpowiedzAt = Date.parse(s.wyslany_at);
    const prosbaAt = Date.parse(ostatniaProszacaOOdpowiedz);
    if (Number.isFinite(odpowiedzAt) && odpowiedzAt !== prosbaAt)
      wiadomosci.push({ odKupujacego: false, at: s.wyslany_at });
    return {
      id: 'sprawa:' + s.issue_id,
      kanal: s.kanal,
      konto: s.kanal,
      rozmowca: s.buyer_login ?? '',
      rodzaj: rodzaj({ typSprawy: s.typ }),
      zakladka: mozeOdpisac && wymagaOdpowiedzi && !(odpowiedzAt > prosbaAt) ? 'do-odpowiedzi' : 'zalatwione',
      czekaOd: mozeOdpisac ? czekaOd(wiadomosci) : null,
      termin: s.termin,
      terminOd: s.opened_date ?? null,
      ostatniaTresc: tekstZAllegro(ostatnia?.tresc) ?? '',
      ostatniaAt: ostatnia?.utworzona_at ?? s.data_z_listy ?? s.aktualizacja_at ?? s.opened_date ?? '',
      maZalaczniki: historia.some((m) => m.ile_zalacznikow > 0),
      nieprzeczytana: false,
      zamknietaAt: null,
      mozeOdpisac,
      mozeZamknac: false,
      zamowienieId: s.zamowienie_id,
      adresZewnetrzny: null,
      przypisanie: przypisanieZWiersza(s),
    };
  });
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} kanal
 * @param {string} issueId
 */
export function czatSprawy(db, kanal, issueId) {
  return db
    .prepare(
      `SELECT message_id, rola, login, tresc, utworzona_at, zalaczniki_json FROM allegro_sprawy_czat
       WHERE kanal = ? AND issue_id = ? AND message_id <> ? ORDER BY julianday(utworzona_at), rowid`,
    )
    .all(kanal, issueId, ID_METADANYCH_CZATU)
    .map(({ zalaczniki_json, ...m }) => ({
      ...m,
      tresc: tekstZAllegro(m.tresc) ?? '',
      rodzaj: m.rola === 'SYSTEM' ? 'zdarzenie' : 'dymek',
      zalaczniki: JSON.parse(zalaczniki_json ?? '[]'),
    }));
}
