import { dzienWarszawa, poczatekDniaWarszawa } from '../../../domena/format-daty.js';
import { medianaPierwszejOdpowiedzi, PROGI, trwanie } from '../../../domena/rozmowy.js';
import { tekstZAllegro } from '../../../domena/tekst-allegro.js';
import { zrodlaRozmow } from './zrodla-rozmow.js';

function koniecDniaWarszawa(dzien) {
  const nastepny = new Date(`${dzien}T00:00:00.000Z`);
  nastepny.setUTCDate(nastepny.getUTCDate() + 1);
  const polnoc = poczatekDniaWarszawa(nastepny.toISOString().slice(0, 10));
  return polnoc && new Date(Date.parse(polnoc) - 1).toISOString();
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{teraz: Date, od: string, do: string}} zakres Dni kalendarzowe Warszawy, włącznie.
 */
export function statystykiRozmow(db, { teraz, od, do: doDnia }) {
  const rozmowy = zrodlaRozmow(db, { teraz });
  const doOdpowiedzi = rozmowy.filter((r) => r.zakladka === 'do-odpowiedzi');
  const poAutoresponderze = rozmowy.filter((r) => r.zakladka === 'po-autoresponderze');
  const czasCzekania = (r) => (r.czekaOd ? teraz.getTime() - Date.parse(r.czekaOd) : 0);
  const najdluzej = [...doOdpowiedzi, ...poAutoresponderze].reduce((ms, r) => Math.max(ms, czasCzekania(r)), 0);

  const oknoOd = poczatekDniaWarszawa(od);
  const terazIso = teraz.toISOString();
  const oknoDo = doDnia < dzienWarszawa(terazIso) ? koniecDniaWarszawa(doDnia) : terazIso;

  // Dowód nie przechowuje identyfikatora wiadomości Allegro. Dopasowanie wymaga tego samego
  // konta, wątku, treści i czasu próby. Margines sekundy uwzględnia dokładność znacznika Allegro.
  const wiadomosci = db
    .prepare(
      `SELECT m.kanal, m.thread_id, m.od_kupujacego, m.utworzona_at, m.tresc, d.tresc AS formulka
       FROM allegro_wiadomosci m
       LEFT JOIN allegro_odpowiedzi d ON m.od_kupujacego = 0 AND d.kanal = m.kanal
         AND d.thread_id = m.thread_id AND d.rodzaj = 'formulka' AND d.wyslany_at IS NOT NULL
         AND julianday(m.utworzona_at) BETWEEN julianday(d.zapisany_at, '-1 second')
                                         AND julianday(d.wyslany_at, '+1 second')
       WHERE julianday(m.utworzona_at) BETWEEN julianday(?) AND julianday(?)`,
    )
    .all(oknoOd, oknoDo)
    .map((m) => ({
      watek: JSON.stringify([m.kanal, m.thread_id]),
      odKupujacego: Boolean(m.od_kupujacego),
      at: m.utworzona_at,
      autoresponder: m.formulka !== null && tekstZAllegro(m.tresc) === tekstZAllegro(m.formulka),
    }));

  return {
    teraz: {
      najdluzej: najdluzej ? trwanie(najdluzej) : '—',
      ponadDobe: doOdpowiedzi.filter((r) => czasCzekania(r) >= PROGI.pilnaH * 3_600_000).length,
      zTerminem: doOdpowiedzi.filter((r) => r.termin).length,
    },
    mediana: medianaPierwszejOdpowiedzi(wiadomosci, oknoOd),
    oknoOd,
    oknoDo,
  };
}
