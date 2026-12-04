// Dyskusje i reklamacje trafiają do lustra z `/sale/issues`. Ekran czyta z bazy stan,
// termin i czat sprawy. Odpowiedź operatora wysyła trasa formularza przez ten sam zasób.

import { kanalZWiadomosciami } from '../../../domena/moduly-kanalow.ts';

export const STATUSY_OTWARTE = ['DISPUTE_ONGOING', 'DISPUTE_UNRESOLVED', 'CLAIM_SUBMITTED'];

// Metadane listy są dostępne także wtedy, gdy czat nie zwrócił żadnego dymka.
export const ID_METADANYCH_CZATU = '!:ostatnia-z-listy';
const ROLE_Z_LISTY = new Map([
  ['BUYER_REPLIED', 'BUYER'],
  ['SELLER_REPLIED', 'SELLER'],
  ['ALLEGRO_ADVISOR_REPLIED', 'ADMIN'],
]);

export function createOdswiezanieSpraw({ db, klienci = {}, brakiKanalu = () => [], teraz = () => new Date() }) {
  // Samo lustro spraw działa też na schemacie rdzenia, zanim dojdą tabele modułu wiadomości.
  const obslugaCzatu = Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'allegro_sprawy_czat'").get(),
  );
  // ⚠️ KLUCZ TO PARA (kanal, issue_id), nie samo `issue_id`. Kont Allegro moze byc kilka i nic nie
  // gwarantuje rozlacznosci identyfikatorow miedzy nimi — sklejenie pokazaloby jeden spor
  // zamiast dwoch.
  const wpis = db.prepare(`
    INSERT INTO allegro_sprawy
      (kanal, issue_id, typ, status, buyer_login, zamowienie_id, opened_date, pobrany_at
       ${obslugaCzatu ? ', termin, czat_aktywny, aktualizacja_at' : ''})
    VALUES (?, ?, ?, ?, ?, ?, ?, ?${obslugaCzatu ? ', ?, ?, ?' : ''})
    ON CONFLICT(kanal, issue_id) DO UPDATE SET
      typ = excluded.typ, status = excluded.status, buyer_login = excluded.buyer_login,
      zamowienie_id = excluded.zamowienie_id, opened_date = excluded.opened_date,
      pobrany_at = excluded.pobrany_at
      ${obslugaCzatu ? ', termin = excluded.termin, czat_aktywny = excluded.czat_aktywny, aktualizacja_at = excluded.aktualizacja_at' : ''}
  `);
  const poprzedniaSprawa =
    obslugaCzatu &&
    db.prepare(`
    SELECT s.status, s.aktualizacja_at FROM allegro_sprawy s
    JOIN allegro_sprawy_czat m USING (kanal, issue_id)
    WHERE s.kanal = ? AND s.issue_id = ? AND m.message_id = ?
  `);
  const zapiszDateCzatu =
    obslugaCzatu &&
    db.prepare(`
      UPDATE allegro_sprawy SET aktualizacja_at = ?
      WHERE kanal = ? AND issue_id = ? AND (aktualizacja_at IS NULL OR julianday(aktualizacja_at) < julianday(?))
    `);
  const wpisCzatu =
    obslugaCzatu &&
    db.prepare(`
    INSERT INTO allegro_sprawy_czat
      (kanal, issue_id, message_id, rola, login, tresc, utworzona_at, zalaczniki_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(kanal, issue_id, message_id) DO UPDATE SET
      rola = excluded.rola, login = excluded.login, tresc = excluded.tresc,
      utworzona_at = excluded.utworzona_at, zalaczniki_json = excluded.zalaczniki_json
  `);

  function zapiszCzat(kanal, issueId, wiadomosci, aktualizacjaAt) {
    // Znacznik listy przesuwamy razem z zapisem czatu, żeby po błędzie ponowić pobranie.
    db.exec('SAVEPOINT odswiezenie_czatu_sprawy');
    try {
      for (const m of wiadomosci) {
        wpisCzatu.run(
          kanal,
          issueId,
          m.id,
          m.author?.role ?? null,
          m.author?.login ?? null,
          m.text ?? null,
          m.createdAt ?? null,
          JSON.stringify(m.attachments ?? []),
        );
      }
      zapiszDateCzatu.run(aktualizacjaAt, kanal, issueId, aktualizacjaAt);
      db.exec('RELEASE odswiezenie_czatu_sprawy');
    } catch (e) {
      db.exec('ROLLBACK TO odswiezenie_czatu_sprawy');
      db.exec('RELEASE odswiezenie_czatu_sprawy');
      throw e;
    }
  }

  async function przebieg({ poOdswiezeniuCzatu = () => {} } = {}) {
    const pobranyAt = teraz().toISOString();
    const bledy = [];
    let zapisane = 0;
    for (const [nazwa, klient] of Object.entries(klienci)) {
      // Mapa kanałów niesie też klientów ERLI — oni nie mają spraw Allegro.
      if (!kanalZWiadomosciami(nazwa)) continue;
      // ⚠️⚠️ NIE WOLAMY ZASOBU, DO KTOREGO KANAL NIE MA UPRAWNIENIA. Bez tego panel wdrozony
      // PRZED przewiazaniem kanalow strzela 403 przy kazdym przebiegu — ponad tysiac nieudanych
      // wywolan na dobe prosto do raportu „Bledy techniczne" Allegro. Zakresy wchodza do tokenu
      // wylacznie przy autoryzacji, wiec ten stan trwa az do przewiazania, nie mija sam.
      // ⚠️ Pusta lista brakow znaczy „nie wiem" i przepuszcza — nie wnioskujemy z niewiedzy
      // (ta sama zasada, co w domena/uprawnienia-kanalu.js).
      if (brakiKanalu(nazwa).includes('allegro:api:disputes')) continue;
      // ⚠️ IZOLACJA NA KANAL. Przed przewiazaniem kanalow o `allegro:api:disputes` ten zasob
      // odda 403 na obu kontach — przebieg ma to zniesc i oddac bledy, a nie odrzucic
      // obietnicy i zabrac ze soba odswiezanie wiadomosci, z ktorym dzieli zegar.
      try {
        const { sprawy } = await klient.pobierzSprawy({ offset: 0 });
        for (const s of sprawy) {
          const stan = s.currentState;
          const status = stan?.status ?? s.status ?? null;
          const ostatniaZListy = s.chat?.lastMessage;
          const aktualizacjaAt = ostatniaZListy?.createdAt ?? null;
          const otwarta = STATUSY_OTWARTE.includes(status);
          const poprzednia = poprzedniaSprawa && otwarta && poprzedniaSprawa.get(nazwa, s.id, ID_METADANYCH_CZATU);
          const zapisanaAt =
            poprzednia && STATUSY_OTWARTE.includes(poprzednia.status) ? poprzednia.aktualizacja_at : null;
          wpis.run(
            nazwa,
            s.id,
            s.type ?? null,
            status,
            s.buyer?.login ?? null,
            s.checkoutForm?.id ?? null,
            s.openedDate ?? null,
            pobranyAt,
            ...(obslugaCzatu
              ? [stan?.statusDueDate ?? null, stan?.chatActive === true ? 1 : 0, otwarta ? zapisanaAt : aktualizacjaAt]
              : []),
          );
          zapisane += 1;
          if (!wpisCzatu || !otwarta) continue;

          try {
            const rola = ROLE_Z_LISTY.get(ostatniaZListy?.status) ?? ostatniaZListy?.author?.role ?? null;
            wpisCzatu.run(nazwa, s.id, ID_METADANYCH_CZATU, rola, null, null, aktualizacjaAt, '[]');
            if (aktualizacjaAt && !(zapisanaAt && Date.parse(aktualizacjaAt) <= Date.parse(zapisanaAt))) {
              zapiszCzat(nazwa, s.id, await klient.pobierzCzatSprawy(s.id), aktualizacjaAt);
            }
            poOdswiezeniuCzatu(nazwa, s.id);
          } catch (e) {
            bledy.push(`${nazwa}/${s.id}: ${e.message}`);
          }
        }
      } catch (e) {
        // ⚠️ Komunikat niesie kod i sciezke (zadbal o to klient) — nigdy tokenu.
        bledy.push(`${nazwa}: ${e.message}`);
      }
    }
    return { zapisane, bledy };
  }

  return { przebieg };
}

/** Sprawy wymagajace uwagi — na znacznik przy zakladce i na liste wiadomosci. */
export function sprawyOtwarte(db) {
  const pytajniki = STATUSY_OTWARTE.map(() => '?').join(',');
  return db
    .prepare(`SELECT * FROM allegro_sprawy WHERE status IN (${pytajniki}) ORDER BY opened_date DESC`)
    .all(...STATUSY_OTWARTE);
}
