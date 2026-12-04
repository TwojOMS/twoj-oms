// PIATY ZEGAR — odswiezanie lustra Centrum wiadomosci ze WSZYSTKICH kont Allegro.
//
// ⚠️⚠️ NIE ZATRZYMUJE SIE NA PIERWSZYM ZNANYM WATKU. Dokumentacja Allegro nie gwarantuje
// kolejnosci przy GET /messaging/threads — podaje wylacznie `limit` i `offset`. Poller,
// ktory przerywa na pierwszym znanym, przy innej kolejnosci przestaje widziec nowe wiadomosci
// i wyglada to na cisze u kupujacych, nie na usterke. Chodzimy do konca stron albo do sufitu.
//
// ⚠️ Co jest „nowe", rozstrzyga POROWNANIE `lastMessageDateTime` z lustrem, a nie pozycja
// na liscie ani `read`. Flaga `read` mowi, czy CZLOWIEK to otworzyl w Allegro — nie, czy my
// juz to mamy.
//
// ⚠️ NIE WOLAMY `PUT /messaging/threads/{id}/read`. To zmiana stanu po stronie Allegro:
// skasowalaby znacznik „nowe" w aplikacji na telefonie sprzedawcy. Przeczytanie zostaje
// czynnoscia czlowieka.
//
// ⚠️ Awaria jednego kanalu nie moze zabic drugiego — kazde konto to niezalezna skrzynka.

import { MAKS_STRON_WATKOW, LIMIT_STRONY_WATKOW } from '../../../oms/allegro/client.js';
import { zapiszWatek, watek, zapiszWiadomosci } from '../../../oms/db/allegro-watki.js';
import { najnowszaWiadomosc } from '../../../domena/najnowsza-wiadomosc.js';
import { kanalZWiadomosciami } from '../../../domena/moduly-kanalow.ts';
import { createPobieranieZalacznikow, katalogZalacznikow } from './pobieranie-zalacznikow.js';
import { rozstrzygnijNiepotwierdzone } from './wysylka-odroczona.js';

// ⚠️ `sprawy` (dyskusje i reklamacje) jedzie NA TYM SAMYM ZEGARZE, a nie na wlasnym — jeden
// zegar, dwa zrodla. Osobny znaczylby drugiego straznika „jeden przebieg naraz" i druga rzecz
// do pilnowania, a oba odczyty i tak pytaja te same konta Allegro.
export function createPollerWiadomosci({
  db,
  klienci = {},
  sprawy = null,
  brakiKanalu = () => [],
  teraz = () => new Date(),
  katalog = katalogZalacznikow({}),
  log = () => {},
}) {
  let trwa = false;

  async function kanal(nazwa, klient, pobranyAt, licznik) {
    // ⚠️ Postep liczymy WATKAMI, ktore faktycznie przyszly, a nie numerem strony razy limit.
    // Allegro potrafi oddac strone krotsza niz limit i JEDNOCZESNIE zapowiadac w `totalCount`,
    // ze jest wiecej — arytmetyka po numerze strony uznalaby to za koniec listy.
    let widziane = 0;

    for (let strona = 0; strona < MAKS_STRON_WATKOW; strona += 1) {
      const { watki, razem } = await klient.pobierzWatki({ offset: strona * LIMIT_STRONY_WATKOW });
      if (watki.length === 0) return widziane >= (razem ?? widziane);
      widziane += watki.length;

      for (const t of watki) {
        licznik.watkow += 1;
        const znany = watek(db, nazwa, t.id);
        const data = t.lastMessageDateTime ?? null;
        // Bez zmiany daty nie ma po co pytac o tresc — to najdrozsze wywolanie przebiegu.
        if (znany && znany.last_message_date_time === data) continue;

        const { wiadomosci } = await klient.pobierzWiadomosci(t.id, { offset: 0 });
        // ⚠️ CALA korespondencja do lustra, nie sama ostatnia linijka — karta watku ma ja
        // pokazac bez dzwonienia do Allegro. Te wiadomosci i tak juz mamy w rece.
        zapiszWiadomosci(db, nazwa, t.id, wiadomosci);
        // ⚠️⚠️ NAJNOWSZA PO DACIE, NIGDY PO POZYCJI W TABLICY. `GET /messaging/messages`
        // oddaje OD NAJNOWSZEJ, wiec ostatni element tablicy to najstarszy wpis, prawie zawsze
        // pytanie kupujacego. Wszystkie watki swiecilyby sie jako czekajace i nie zgasly
        // nigdy, a czuwacz formulki wysyla DOKLADNIE do takich watkow.
        // Szczegoly: domena/najnowsza-wiadomosc.js.
        const ostatnia = najnowszaWiadomosc(wiadomosci);

        zapiszWatek(db, {
          kanal: nazwa,
          threadId: t.id,
          interlocutorLogin: t.interlocutor?.login ?? null,
          lastMessageDateTime: data,
          typ: t.type ?? 'COMMON',
          przeczytany: t.read ? 1 : 0,
          // ⚠️ `author.isInterlocutor` to JEDYNE zrodlo „kto pisal". `role: 'BUYER'` jest
          // dopiero w beta.v1, a my chodzimy po public.v1.
          ostatniaOdKupujacego: ostatnia?.author?.isInterlocutor ? 1 : 0,
          ostatniaTresc: ostatnia?.text ?? znany?.ostatnia_tresc ?? null,
          pobranyAt,
        });
        licznik.odswiezonych += 1;
      }

      // Koniec listy: mamy juz tyle watkow, ile Allegro zapowiedzialo. `razem === null` znaczy
      // „Allegro nie podalo liczby" — wtedy jedynym warunkiem konca jest krotka strona.
      //
      // ⚠️ Krotka strona NIE konczy przebiegu, kiedy `razem` mowi, ze jest wiecej. Zawyzony
      // `totalCount` kosztuje tu najwyzej dojscie do sufitu (przebieg chodzi w tle, bez
      // czlowieka), a przerwanie za wczesnie kosztuje NIEWIDZIANE wiadomosci kupujacych —
      // i wyglada wtedy na cisze, nie na usterke.
      if (razem === null || razem === undefined) {
        if (watki.length < LIMIT_STRONY_WATKOW) return true;
      } else if (widziane >= razem) {
        return true;
      }
    }
    // Po dojściu do sufitu stron brak wiadomości w lustrze nie jest rozstrzygający.
    return false;
  }

  async function przebieg() {
    if (trwa) return { pominiety: true };
    trwa = true;
    try {
      const poczatekPrzebiegu = teraz();
      const pobranyAt = poczatekPrzebiegu.toISOString();
      const licznik = { watkow: 0, odswiezonych: 0 };
      const bledy = [];
      const klienciZalacznikow = Object.create(null);
      const kanalyOdswiezone = new Set();
      const sprawyOdswiezone = new Map();
      for (const [nazwa, klient] of Object.entries(klienci)) {
        // Mapa kanałów niesie też klientów ERLI — oni nie mają wątków Allegro.
        if (!kanalZWiadomosciami(nazwa)) continue;
        // ⚠️⚠️ NIE WOLAMY ZASOBU, DO KTOREGO KANAL NIE MA UPRAWNIENIA. Bez tego panel wdrozony
        // PRZED przewiazaniem kanalow strzela 403 przy kazdym przebiegu — ponad tysiac nieudanych
        // wywolan na dobe prosto do raportu „Bledy techniczne" Allegro. Zakresy wchodza do tokenu
        // wylacznie przy autoryzacji, wiec ten stan trwa az do przewiazania, nie mija sam.
        // ⚠️ Pusta lista brakow znaczy „nie wiem" i przepuszcza — nie wnioskujemy z niewiedzy
        // (ta sama zasada, co w domena/uprawnienia-kanalu.js).
        if (brakiKanalu(nazwa).includes('allegro:api:messaging')) continue;
        if (typeof klient?.pobierzZalacznikWiadomosci === 'function') klienciZalacznikow[nazwa] = klient;
        try {
          if (await kanal(nazwa, klient, pobranyAt, licznik)) kanalyOdswiezone.add(nazwa);
        } catch (e) {
          // ⚠️ Komunikat niesie kod i sciezke (klient juz o to zadbal) — nigdy tokenu.
          bledy.push(`${nazwa}: ${e.message}`);
        }
      }
      if (Object.keys(klienciZalacznikow).length) {
        const zalaczniki = createPobieranieZalacznikow({ db, klienci: klienciZalacznikow, katalog, teraz });
        const wynikZalacznikow = await zalaczniki.przebieg();
        for (const blad of wynikZalacznikow.bledy) log('załącznik wiadomości', blad);
        bledy.push(...wynikZalacznikow.bledy);
      }
      // ⚠️ SPRAWY W OSOBNYM `try` — przed przewiazaniem kanalow o `allegro:api:disputes`
      // `/sale/issues` odda 403 na obu kontach. Bez tej izolacji brak JEDNEGO uprawnienia
      // kasowalby wynik pobrania wiadomosci, ktore poszlo poprawnie.
      if (sprawy) {
        try {
          const wynikSpraw = await sprawy.przebieg({
            poOdswiezeniuCzatu(nazwa, issueId) {
              const czaty = sprawyOdswiezone.get(nazwa) ?? new Set();
              czaty.add(issueId);
              sprawyOdswiezone.set(nazwa, czaty);
            },
          });
          bledy.push(...(wynikSpraw?.bledy ?? []));
        } catch (e) {
          bledy.push(`sprawy: ${e.message}`);
        }
      }
      rozstrzygnijNiepotwierdzone(db, { teraz: poczatekPrzebiegu, kanalyOdswiezone, sprawyOdswiezone });
      return { ...licznik, bledy };
    } finally {
      trwa = false;
    }
  }

  return { przebieg };
}
