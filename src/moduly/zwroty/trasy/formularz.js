import { pobierzZamowienie, dopiszLog } from '../../../oms/db/zamowienia.js';
import {
  dodajZwrot,
  usunZwrot,
  oznaczPieniadzeOddane,
  zwrot,
  odblokujKorekte,
  zapiszRecznyNumerKorekty,
} from '../../../oms/db/zwroty.js';
import {
  parsujZwrot,
  powodOdmowyUsunieciaZwrotu,
  korektaPrzepadla,
  powodOdmowyOdblokowaniaKorekty,
  parsujNumerKorekty,
  korektaNieSprawdzona,
  powodOdmowyKorektyDlaFaktury,
  powodOdmowyRejestracjiZwrotu,
  wierszeFormularzaZwrotu,
} from '../../../domena/zwrot.js';
import { formularzZwrotu, przygotujKrok2, razemZwrotuZl } from '../../../domena/zwrot-formularz.js';
import { dzienWarszawa } from '../../../domena/format-daty.js';
import { komunikatDlaOperatora } from '../../../domena/bledy.js';
import { adresKartyZamowienia } from '../../../domena/adres-karty-zamowienia.js';
import { bezpiecznyPowrotNaListe } from '../../../domena/filtry-listy.js';
import { ktoKlikal } from '../../zamowienia/wspolne.js';

import { createWspolne } from './wspolne.js';
import { AKCJA_LOGU } from '../services/zwrot-pieniedzy.js';
import { ladunekZwrotuPieniedzy, POWODY_ZWROTU_PIENIEDZY } from '../../../domena/zwrot-pieniedzy.js';
import { adresKanalu } from '../../../domena/kanaly.js';
import { zl } from '../../../domena/kwoty.js';
import { stronaOdmowy } from '../../../core/web/odmowa.js';
import { randomUUID } from 'node:crypto';

/** Pola ukryte ekranu potwierdzenia: zwrot po `parsujZwrot` w kształcie ciała formularza kroku 2. */
function polaZwrotu(body, kandydat, powod, zgloszenieId) {
  const pola = [['powrot', String(body?.powrot ?? '')]];
  for (const w of wierszeFormularzaZwrotu(body) ?? []) {
    pola.push(['klucz', w.klucz_pozycji], ['nazwa', w.nazwa], ['ilosc', String(w.ilosc)], ['pozycja_kwota', w.kwota]);
  }
  pola.push(['kwota', String(body?.kwota ?? '')], ['kwota_dostawy', String(body?.kwota_dostawy ?? '')]);
  if (body?.zwroc_dostawe) pola.push(['zwroc_dostawe', '1']);
  pola.push(['data', kandydat.data], ['powod', kandydat.powod ?? ''], ['powod_allegro', powod]);
  if (zgloszenieId != null) pola.push(['zgloszenie', String(zgloszenieId)]);
  return pola;
}
export function registerFormularzRoutes(app, { db, korekta = null, definicje, infakt = null, klienci }) {
  const {
    powrotKarty,
    adresKarty,
    adresZwrotu,
    zamowienieAlbo404,
    slad,
    pokazKrok1,
    zgloszenieFormularza,
    kanalZwrotu,
    zwrotyPieniedzy,
  } = createWspolne({ db, korekta, definicje, infakt, klienci });
  app.get('/zamowienia/:id/zwrot', async (req, reply) => {
    let z = zamowienieAlbo404(req, reply);
    if (!z) return reply;
    if (korekta) {
      for (const w of z.zwroty ?? []) {
        // Sekwencyjnie, nie hurtem: zwrotow przy jednym zamowieniu sa najwyzej dwa,
        // a rownolegle wywolania do inFaktu nie maja tu czego przyspieszyc.
        // eslint-disable-next-line no-await-in-loop
        await korekta.doczytaj(z.id, w.id);
      }
      // Ponowny odczyt WYLACZNIE po doczytaniu: `z` powyzej niesie zwroty sprzed petli, wiec
      // numer korekty zapisany przez `doczytaj` w tym samym zadaniu bylby na ekranie niewidoczny
      // az do przeladowania strony. Ta sama pulapka i to samo lekarstwo, co przy numerze KSeF
      // na karcie zamowienia (moduly/zamowienia/karta.js: ponowny odczyt po `doczytanieKsef.dlaFaktury`).
      z = pobierzZamowienie(db, z.id);
    }
    return pokazKrok1(req, reply, z);
  });

  /**
   * KROK 2 — „Dalej — sprawdź sumę". NICZEGO NIE ZAPISUJE.
   *
   * ⚠️⚠️ TU KWOTY PODĄŻAJĄ ZA ILOŚCIĄ (`przygotujKrok2` w domena/zwrot-formularz.js). Kwota, ktorej operator nie tknal (rowna propozycji
   * przyniesionej z kroku 1 w polu ukrytym), przelicza sie dla liczby sztuk, ktora wpisal;
   * kwota zmieniona recznie wygrywa, ale wraca stad jako OSTRZEZENIE do pokazania na ekranie.
   *
   * ⚠️ Kwote laczna liczy `przygotujKrok2` (domena/zwrot-formularz.js), a nie operator. Bariera spojnosci w `parsujZwrot` (kwota laczna = suma kwot przy
   * pozycjach) przestaje przez to kogokolwiek odrzucac i zostaje STRAZNIKIEM miedzy krokiem 2
   * a zapisem: pola ukryte kroku 2 nioslyby rozjazd rownie dobrze, gdyby ktos je podmienil.
   *
   * ⚠️ Reguly sa TE SAME, co przy zapisie (`parsujZwrot`) — odmowa ma przyjsc TU, na kroku 2,
   * a nie dopiero po kliknieciu „Zarejestruj zwrot" na ekranie bez pol do poprawienia.
   *
   * ⚠️ BEZ WPISU DO LOGU, choć trasy zwrotów, które coś zapisują, piszą do logu zamówienia
   * (`slad` w wspolne.js). Ta trasa NICZEGO NIE ZMIENIA: nie zapisuje zwrotu,
   * nie dotyka inFaktu, nie zmienia statusu. Wpis przy kazdej literowce zasypywalby log
   * zamowienia szumem i utrudnial odczytanie tego, co zapisano NAPRAWDE — a to jest dokladnie
   * ten log, z ktorego po miesiacu odtwarza sie, ile i kiedy zdjeto z przychodu.
   */
  app.post('/zamowienia/:id/zwrot/podglad', async (req, reply) => {
    const z = zamowienieAlbo404(req, reply);
    if (!z) return reply;
    const dzis = dzienWarszawa(new Date().toISOString());
    // Zgłoszenie, którego nie ma albo które już rozliczono, wraca na krok 1 z błędem (liczy go `pokazKrok1`).
    const zgl = zgloszenieFormularza(z, req.body?.zgloszenie);
    if (zgl.blad) return pokazKrok1(req, reply, z, { wpisane: req.body });
    // ⚠️⚠️ `try` WOKOL PRZELICZENIA. Pozycja bez
    // ceny wywraca `wartoscPozycjiGrosze` — bez `try` trasa zamiast zdania po
    // polsku oddałaby 500. Z ekranu jest to nieosiagalne (krok 1 blokuje takie zamowienie
    // wczesniej, patrz `pokazKrok1`), ale sciezka POST istnieje i przyjmuje cialo od kogokolwiek.
    // DOMKNIETE Z DWOCH STRON: straznik zera stoi PRZED odczytem ceny
    // (domena/zwrot-formularz.js), a tu lezy siatka na przypadek, w ktorym ceny naprawde
    // potrzeba. Odmowa wraca na KROK 1 tym samym zdaniem, ktore oddalby zapis.
    let cialo;
    let ostrzezenia;
    try {
      ({ cialo, ostrzezenia } = przygotujKrok2(z, req.body));
    } catch (e) {
      return pokazKrok1(req, reply, z, { blad: komunikatDlaOperatora(e), wpisane: req.body, kod: 400 });
    }
    const { zwrot: kandydat, blad } = parsujZwrot(z, cialo, { dzis });
    // Odmowa wraca na KROK 1 z zachowanymi wartosciami — ekran bez pol do poprawienia
    // kazalby operatorowi wpisywac wszystko od nowa.
    //
    // ⚠️ Wracaja wartosci PO PRZELICZENIU (`cialo`), a nie surowe `req.body`. Inaczej kwota,
    // ktora panel wlasnie policzyl dla nowej liczby sztuk, wrocilaby na ekran w starej postaci,
    // przy nastepnym podejsciu wygladalaby jak „wpisana recznie" i przestalaby podazac za
    // ilością — przy każdej odmowie reguły kwoty znów przestawałyby liczyć się same.
    if (blad) return pokazKrok1(req, reply, z, { blad, wpisane: cialo, kod: 400 });
    const allegro = await przyciskAllegro(z, kandydat, zgl.zgloszenie);
    return pokazKrok2(req, reply, z, { kandydat, cialo, ostrzezenia, zgloszenie: zgl.zgloszenie, allegro });
  });

  /**
   * Ekran potwierdzenia zwrotu pieniędzy przez Allegro. NICZEGO NIE ZAPISUJE i niczego nie wysyła.
   * Warunki kanału, zgody, płatności i sufit liczone od nowa (krok 2 mógł być otwarty dawno).
   * Identyfikator zlecenia powstaje tu, przy każdym renderze nowy, i jedzie polem ukrytym do „Zwróć".
   */
  app.post('/zamowienia/:id/zwrot/allegro', async (req, reply) => {
    const z = zamowienieAlbo404(req, reply);
    if (!z) return reply;
    const zgl = zgloszenieFormularza(z, req.body?.zgloszenie);
    if (zgl.blad) return pokazKrok1(req, reply, z, { wpisane: req.body });
    const { zwrot: kandydat, blad } = parsujZwrot(z, req.body, { dzis: dzienWarszawa(new Date().toISOString()) });
    if (blad) return pokazKrok1(req, reply, z, { blad, wpisane: req.body, kod: 400 });
    const powod = String(req.body?.powod_allegro ?? 'REFUND');
    const commandId = randomUUID();
    const { odmowa, surowe, ladunek, kwotaGr } = await zwrotyPieniedzy.ocena({
      zamowienieId: z.id,
      ...kanalZwrotu(z),
      zgloszenie: zgl.zgloszenie,
      zwrot: kandydat,
      powod,
      commandId,
    });
    if (odmowa) {
      return pokazKrok2(req, reply, z, {
        kandydat,
        cialo: req.body,
        ostrzezenia: [],
        zgloszenie: zgl.zgloszenie,
        allegro: null,
        blad: odmowa,
        kod: 400,
      });
    }
    return reply.view('zwrot-allegro.ejs', {
      title: `Zamówienie ${z.numer} / Zwrot pieniędzy`,
      okruszki: [{ tekst: `Zamówienie ${z.numer}`, href: `/zamowienia/${z.id}` }, { tekst: 'Zwrot pieniędzy' }],
      z,
      akcja: `/zamowienia/${z.id}/zwrot/allegro/zlec`,
      powrot: powrotKarty(req),
      adresKarty: adresKarty(req, z.id),
      kwotaZl: zl(kwotaGr),
      pozycjeZl: kandydat.kwota,
      dostawaZl: ladunek.delivery ? kandydat.kwotaDostawy : null,
      konto: adresKanalu(z.sklep, definicje),
      kupujacy: typeof surowe?.buyer?.login === 'string' ? surowe.buyer.login : '',
      powod: POWODY_ZWROTU_PIENIEDZY[powod],
      commandId,
      pola: polaZwrotu(req.body, kandydat, powod, zgl.zgloszenie?.id ?? null),
    });
  });

  /**
   * „Zwróć X zł": zapis zwrotu z dzisiejszą datą i jedno zlecenie w kanale (serwis). Zgoda i umiejętność kanału
   * liczone od nowa z bazy; serwis sprawdza pod blokadą resztę warunków i sufit. Ten sam identyfikator drugi
   * raz → istniejące zlecenie, bez wysyłki.
   */
  app.post('/zamowienia/:id/zwrot/allegro/zlec', async (req, reply) => {
    const z = zamowienieAlbo404(req, reply);
    if (!z) return reply;
    const wroc = `/zamowienia/${z.id}/zwrot`;
    const odmow = (blad) => {
      slad(z.id, AKCJA_LOGU, `BŁĄD: ${blad}`);
      return stronaOdmowy(reply, 400, blad, {
        tytul: 'Nie udało się zwrócić pieniędzy',
        wroc,
        napisWroc: 'Wróć do ekranu zwrotu',
      });
    };
    // Drugi klik tym samym formularzem: zwrot jest już zapisany, więc `parsujZwrot` odmówiłby sztuk —
    // a ma się pokazać istniejące zlecenie.
    const juz = zwrotyPieniedzy.zleceniePoKomendzie(String(req.body?.command_id ?? ''));
    if (juz) return reply.redirect(adresZwrotu(req, z.id));
    const { zwrot: dane, blad } = parsujZwrot(z, req.body, { dzis: dzienWarszawa(new Date().toISOString()) });
    if (blad) return odmow(blad);
    const zgloszenie = String(req.body?.zgloszenie ?? '').trim();
    try {
      const { klient, zwrotPieniedzy, zgoda } = kanalZwrotu(z);
      await zwrotyPieniedzy.zlec({
        zamowienieId: z.id,
        klient,
        zwrotPieniedzy,
        zgoda,
        dane,
        zgloszenieId: zgloszenie ? (/^\d+$/.test(zgloszenie) ? Number(zgloszenie) : 0) : null,
        powod: String(req.body?.powod_allegro ?? ''),
        commandId: req.body?.command_id,
        kto: ktoKlikal(req),
      });
    } catch (e) {
      return odmow(komunikatDlaOperatora(e));
    }
    return reply.redirect(adresZwrotu(req, z.id));
  });

  // Przycisk Allegro na kroku 2 i rachunek kupującego przy pobraniu — odczyty kanału z limitem czasu, bez zapisu.
  async function przyciskAllegro(z, kandydat, zgloszenie) {
    const kanal = kanalZwrotu(z);
    const { odmowa, surowe } = await zwrotyPieniedzy.ocena({
      zamowienieId: z.id,
      ...kanal,
      zgloszenie,
      pozycje: kandydat.pozycje,
    });
    const pobranie = surowe?.payment?.type === 'CASH_ON_DELIVERY';
    const rachunek =
      zgloszenie && kanal.zwrotyApi && pobranie && kanal.klient
        ? await zwrotyPieniedzy.rachunekKupujacego(kanal.klient, zgloszenie.zewnetrzne_id)
        : null;
    return { przycisk: odmowa == null, powody: POWODY_ZWROTU_PIENIEDZY, rachunek };
  }

  function pokazKrok2(req, reply, z, { kandydat, cialo, ostrzezenia, zgloszenie, allegro, blad = null, kod = 200 }) {
    return reply.code(kod).view('zwrot-podglad.ejs', {
      title: `Zamówienie ${z.numer} / Zwrot`,
      okruszki: [{ tekst: `Zamówienie ${z.numer}`, href: `/zamowienia/${z.id}` }, { tekst: 'Zwrot' }],
      z,
      powrot: powrotKarty(req),
      adresKarty: adresKarty(req, z.id),
      kandydat,
      // RAZEM liczy DOMENA z wyniku `parsujZwrot` — widok nie sumuje niczego u siebie.
      razemZl: razemZwrotuZl(kandydat),
      // ⚠️ Kwoty wpisane inaczej, niz policzylby panel — zdania gotowe, liczone w domenie.
      // Widok je WYPISUJE, nie osadza: „ostrzezenie, nie odmowa" jest decyzja regulaminowa.
      ostrzezenia,
      // ⚠️ WSZYSTKIE wiersze, TAKZE te z iloscia 0 — pola ukryte kroku 2 sa jedynym nosnikiem
      // wartosci dla „Wstecz — popraw". Pominiecie wierszy, ktore nie wracaja, cofaloby im
      // recznie wyzerowana ilosc do podpowiedzi i gubilo decyzje operatora.
      wiersze: wierszeFormularzaZwrotu(cialo) ?? [],
      kwotaZl: cialo.kwota,
      kwotaDostawyZl: cialo.kwota_dostawy,
      zwrocDostawe: Boolean(cialo?.zwroc_dostawe),
      zgloszenieId: zgloszenie?.id ?? null,
      allegro,
      blad,
    });
  }

  /**
   * „Wstecz — popraw" z kroku 2. Renderuje krok 1 Z WARTOSCIAMI z pol ukrytych — nic nie ginie.
   *
   * ⚠️ To jest POST, a nie odnosnik do `GET /zwrot`, i inaczej byc nie moze: bez javascriptu
   * w przegladarce jedynym sposobem, zeby przeniesc wpisane liczby z powrotem na formularz,
   * jest odeslanie ich w ciele zadania.
   */
  app.post('/zamowienia/:id/zwrot/popraw', async (req, reply) => {
    const z = zamowienieAlbo404(req, reply);
    if (!z) return reply;
    return pokazKrok1(req, reply, z, { wpisane: req.body });
  });
}
