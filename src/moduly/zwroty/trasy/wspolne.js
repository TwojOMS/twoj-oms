import { stronaOdmowy } from '../../../core/web/odmowa.js';
import { pobierzZamowienie, dopiszLog } from '../../../oms/db/zamowienia.js';
import {
  dodajZwrot,
  usunZwrot,
  oznaczPieniadzeOddane,
  zwrot,
  odblokujKorekte,
  zapiszRecznyNumerKorekty,
  zgloszenieZwrotu,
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
  powodOdmowyKorektyBezDostawy,
  zwrotWymagaPozycjiDostawy,
} from '../../../domena/zwrot.js';
import { idDokumentu, czyDokumentProgramu, podgladFakturyZTerminem } from '../../../domena/dokument-programu.js';
import { formularzZwrotu, przygotujKrok2, razemZwrotuZl } from '../../../domena/zwrot-formularz.js';
import { dzienWarszawa } from '../../../domena/format-daty.js';
import { komunikatDlaOperatora } from '../../../domena/bledy.js';
import { adresKartyZamowienia, adresEkranuZwrotu } from '../../../domena/adres-karty-zamowienia.js';
import { bezpiecznyPowrotNaListe } from '../../../domena/filtry-listy.js';
import { ktoKlikal } from '../../zamowienia/wspolne.js';
import { odmianaNazwyProgramu, gdzieDokument } from '../../../domena/nazwa-programu.js';
import { umiejetnosciZamowienia } from '../../../domena/moduly-kanalow.ts';
import { maZgodeNaZwrotyPieniedzy } from '../../../domena/uprawnienia-kanalu.js';
import { STATUSY_BEZ_PIENIEDZY, STATUSY_W_TOKU, powodOdmowyZleceniaPonownie } from '../../../domena/zwrot-pieniedzy.js';
import { wczytajTokeny } from '../../../oms/db/tokeny.js';
import { zl } from '../../../domena/kwoty.js';
import { createZwrotyPieniedzy } from '../services/zwrot-pieniedzy.js';
import { createPrzyjecie } from '../services/przyjecie.js';

/**
 * Krok 1 wypełniony ze zgłoszenia zwrotu z kanału, w kształcie ciała formularza (`wpisane`): ilości pozycji
 * z dopasowanym kluczem (reszta 0), dostawa zaznaczona, gdy zgłoszenie obejmuje wszystkie pozostałe sztuki
 * i dostawa jeszcze nie wróciła, powód zgłoszenia, data = dziś. Kwoty zostają puste, więc formularz liczy
 * je dla tych ilości tak samo, jak przy ręcznym zwrocie.
 */
export function wpisaneZeZgloszenia(z, zgloszenie, dzis) {
  const bazowy = formularzZwrotu(z, { dzis });
  const sztuki = new Map();
  for (const p of zgloszenie?.pozycje ?? []) {
    const ile = Number(p?.ilosc);
    if (p?.klucz == null || !Number.isInteger(ile) || ile <= 0) continue;
    sztuki.set(String(p.klucz), (sztuki.get(String(p.klucz)) ?? 0) + ile);
  }
  const ilosci = bazowy.pozycje.map((p) => sztuki.get(p.klucz) ?? 0);
  const wszystkie =
    bazowy.pozycje.some((p) => p.doZwrotu > 0) && bazowy.pozycje.every((p, i) => ilosci[i] >= p.doZwrotu);
  return {
    klucz: bazowy.pozycje.map((p) => p.klucz),
    nazwa: bazowy.pozycje.map((p) => p.nazwa),
    ilosc: ilosci.map(String),
    pozycja_kwota: bazowy.pozycje.map(() => undefined),
    ...(wszystkie && bazowy.dostawa.zaznaczona ? { zwroc_dostawe: '1' } : {}),
    kwota_dostawy: '',
    data: dzis,
    powod: zgloszenie?.powod ?? '',
  };
}

// Helpery widoku i odmów wspólne dla ośmiu tras zwrotów (formularz.js, akcje.js, korekty.js).
export function createWspolne({ db, korekta = null, definicje, infakt: programFaktur = null, klienci = null }) {
  const korektaDostepna = Boolean(korekta);
  const zwrotyPieniedzy = createZwrotyPieniedzy({ db });
  const przyjecie = createPrzyjecie({ db });

  // Stan kanału zamówienia liczony przy każdym żądaniu: zgoda konta czytana z tokenu w bazie, nie z formularza.
  const kanalZwrotu = (z) => {
    let zgoda = false;
    try {
      zgoda = maZgodeNaZwrotyPieniedzy(wczytajTokeny(db, z.sklep)?.access_token);
    } catch {
      zgoda = false;
    }
    const umie = umiejetnosciZamowienia({ sklep: z.sklep });
    return {
      klient: klienci?.[z.sklep] ?? null,
      zwrotPieniedzy: umie.zwrotPieniedzy === true,
      zwrotyApi: umie.zwroty === 'api',
      zgoda,
    };
  };
  const powrotKarty = (req) => bezpiecznyPowrotNaListe(req.query?.powrot ?? req.body?.powrot, definicje);
  const adresKarty = (req, id) => adresKartyZamowienia(id, { powrot: powrotKarty(req) }, definicje);
  // Ekran zwrotu z tym samym `powrot` (przekierowanie po zleceniu korekty, „Odśwież stan”).
  const adresZwrotu = (req, id) => adresEkranuZwrotu(id, { powrot: powrotKarty(req) }, definicje);

  const zamowienieAlbo404 = (req, reply) => {
    const id = Number(req.params.id);
    const z = pobierzZamowienie(db, id);
    if (!z) {
      stronaOdmowy(reply, 404, 'Nie ma takiego zamówienia', {
        tytul: 'Nie udało się obsłużyć zwrotu',
        wroc: '/',
        napisWroc: 'Wróć do listy zamówień',
      });
      return null;
    }
    return z;
  };

  // Zgłoszenie zwrotu z kanału z adresu („Rozlicz”) albo z pola ukrytego kroków 1 i 2. Puste = zwykły zwrot.
  const zgloszenieFormularza = (z, surowe) => {
    const tekst = String(surowe ?? '').trim();
    if (!tekst) return { zgloszenie: null, blad: null, kod: 200 };
    const zg = /^\d+$/.test(tekst) ? zgloszenieZwrotu(db, z.id, Number(tekst)) : null;
    if (!zg) return { zgloszenie: null, blad: 'Nie ma takiego zgłoszenia zwrotu przy tym zamówieniu.', kod: 404 };
    if (zg.zwrot_id != null) return { zgloszenie: null, blad: 'Zgłoszenie jest już rozliczone.', kod: 409 };
    return { zgloszenie: zg, blad: null, kod: 200 };
  };

  // Skrot na dwie formy tego samego wpisu. Slad zapisujemy ZAWSZE tym samym ksztaltem, co
  // reszta panelu: udana akcja to „Ręcznie (kto): …", nieudana to „BŁĄD: …".
  const slad = (id, akcja, wynik) => dopiszLog(db, id, { akcja, wynik });
  const decyzja = (req, tresc) => `Ręcznie (${ktoKlikal(req)}): ${tresc}`;

  // ---------------------------------------------------------------------------------
  // ⚠️⚠️ EKRAN NOWEGO ZWROTU MA DWA KROKI — operator ma widzieć, jakie kwoty
  // wpisać i że panel liczy je sam.
  //
  // Krok 1 (`GET /zwrot`) pokazuje podsumowanie zamowienia i tabele pozycji z JUZ WPISANYMI
  // podpowiedziami sztuk i kwot. Krok 2 (`POST /zwrot/podglad`) wypisuje, co wraca, i RAZEM
  // policzone przez serwer. Zapisuje dopiero `POST /zwrot` — trasa BEZ ZMIAN.
  //
  // Powodem podzialu na dwa kroki jest to, ze panel NIE MA JAVASCRIPTU W PRZEGLADARCE i miec
  // nie ma: sumy nie da sie pokazac w trakcie wpisywania, wiec pokazuje sie ja po wyslaniu.
  //
  // ⚠️ Reguly (podpowiedzi, suma, zerowanie dostawy) licza sie w domenie
  // (domena/zwrot-formularz.js) — trasa ich nie liczy, dokladnie jak przy `parsujZwrot`.
  // ---------------------------------------------------------------------------------

  // Wszystko, co ekran pokazuje POZA formularzem nowego zwrotu — mapy decyzji domenowych dla
  // sekcji „Zarejestrowane zwroty". Trzy trasy renderuja ten sam widok (GET, odmowa na kroku 2
  // i „Wstecz — popraw"), wiec licza sie w JEDNYM miejscu.
  const daneRozliczenia = (z) => ({
    // Mapa `id zwrotu -> czy zlecenie korekty przepadlo` — widok NIE liczy tego sam
    // (domena/zwrot.js: korektaPrzepadla), zeby regula progu mieszkala w jednym miejscu.
    przepadle: Object.fromEntries((z.zwroty ?? []).map((w) => [w.id, korektaPrzepadla(w)])),
    // ⚠️⚠️ WARUNEK: mapa `id zwrotu -> czy `doczytaj` SWIADOMIE
    // NIE ZAPYTAL inFaktu o ten zwrot` (sito „wiecej niz jedna otwarta sprawa korekty",
    // domena/zwrot.js: korektaNieSprawdzona — DOKLADNIE ta sama regula, ktorej uzywa
    // `services/korekta.js`). Bez tego rozróżnienia ekran po progu (`przepadle`) mówiłby „inFakt
    // nie wystawił dokumentu — zlecenie zostało odrzucone" NAWET WTEDY, gdy nikt nigdy nie
    // zapytał — zdanie o fakcie, którego panel nie zna. Widok CZYTA te mape, nie liczy jej sam.
    niePytano: Object.fromEntries((z.zwroty ?? []).map((w) => [w.id, korektaNieSprawdzona(w, z.zwroty)])),
    // Mapa `id zwrotu -> dlaczego trasa POST /korekta
    // ZAWSZE by odmowila` (domena/zwrot.js: powodOdmowyKorektyDlaFaktury — ta sama regula,
    // ktora liczy `services/korekta.js` PRZED wywolaniem inFaktu). `null`, gdy przycisk
    // moze sie udac. Widok ma NIE RYSOWAC przycisku, ktory i tak dostalby 400 — zamiast tego
    // pokazuje to samo zdanie, ktore trasa by oddala.
    korektaBlokada: Object.fromEntries((z.zwroty ?? []).map((w) => [w.id, powodOdmowyKorektyDlaFaktury(w, z.zwroty)])),
    pieniadzeAllegro: Object.fromEntries((z.zwroty ?? []).map((w) => [w.id, zleceniaPieniedzy(z, w)])),
    // Przyjęcie towaru na stan: wiersze pozycji z numerem kolejnym; `null` = bez formularza.
    przyjecia: Object.fromEntries((z.zwroty ?? []).map((w) => [w.id, przyjecie.stan(z, w)])),
    przyjetoTowar: Object.fromEntries((z.zwroty ?? []).map((w) => [w.id, przyjecie.maPrzyjecia(w.id)])),
  });

  // Zlecenia zwrotu pieniędzy przez kanał przy jednym zwrocie: lista ze statusami po polsku i które przyciski
  // wolno pokazać. `null` = zwrot bez zleceń.
  const zleceniaPieniedzy = (z, w) => {
    const lista = zwrotyPieniedzy.zleceniaZwrotu(z.id, w.id).map((x) => ({ ...x, kwotaZl: zl(x.kwota_gr) }));
    if (!lista.length) return null;
    const ostatnie = lista[lista.length - 1];
    return {
      lista,
      sprawdz: ostatnie.status === 'wynik_nieznany' ? ostatnie.id : null,
      ponownie: powodOdmowyZleceniaPonownie(ostatnie, w) == null,
      wToku: lista.some((x) => STATUSY_W_TOKU.includes(x.status)),
      zPieniedzmi: lista.some((x) => !STATUSY_BEZ_PIENIEDZY.includes(x.status)),
    };
  };

  /**
   * Renderuje KROK 1. `wpisane` (cialo formularza) wygrywa z podpowiedziami — dzieki temu
   * „Wstecz — popraw" z kroku 2 i odmowa reguly wracaja na ekran Z ZACHOWANYMI wartosciami,
   * zamiast kazac operatorowi wpisywac wszystko od nowa.
   */
  // Zwrot z dostawą bez korekty — pozycje faktury z programu, żeby ekran znał regułę „faktura bez pozycji
  // Dostawa” (domena/zwrot.js) zanim operator kliknie. Mapa `id zwrotu -> zdanie`; błąd odczytu → pusta mapa
  // (przycisk zostaje, odmowę da jak dotąd usługa korekty).
  const korektaBezDostawy = async (z) => {
    if (
      !korektaDostepna ||
      typeof programFaktur?.pobierzFakture !== 'function' ||
      !czyDokumentProgramu(z.faktura, programFaktur)
    )
      return {};
    const zDostawa = (z.zwroty ?? []).filter(zwrotWymagaPozycjiDostawy);
    if (!zDostawa.length) return {};
    const faktura = await podgladFakturyZTerminem(programFaktur, idDokumentu(z.faktura));
    if (!faktura) return {};
    const nazwa = odmianaNazwyProgramu(programFaktur);
    return Object.fromEntries(zDostawa.map((w) => [w.id, powodOdmowyKorektyBezDostawy(w, faktura, { nazwa })]));
  };

  const pokazKrok1 = async (req, reply, z, { blad = null, wpisane = null, kod = 200 } = {}) => {
    const dzis = dzienWarszawa(new Date().toISOString());
    let formularz = null;
    // ⚠️ Zamówienie ANULOWANE nie dostaje formularza. Inaczej miałoby pełny, wypełniony
    // formularz — z podsumowaniem i podpowiedziami kwot — a odmowę dopiero PO kliknięciu
    // „Zarejestruj zwrot", na ekranie bez pól. Regule liczy DOMENA (tym samym zdaniem, ktore
    // oddaje `parsujZwrot`), a trasa tylko nie rysuje formularza, ktory nie ma prawa sie zapisac.
    const odmowaZamowienia = powodOdmowyRejestracjiZwrotu(z);
    // Zgłoszenie jedzie w adresie przy pierwszym wejściu, potem w ciele formularza (odmowa, „Wstecz — popraw”).
    const zgl = zgloszenieFormularza(z, wpisane ? wpisane.zgloszenie : req.query?.zgloszenie);
    let bladEkranu = blad ?? odmowaZamowienia ?? zgl.blad;
    try {
      if (!odmowaZamowienia && !zgl.blad) {
        const zeZgloszenia = !wpisane && zgl.zgloszenie ? wpisaneZeZgloszenia(z, zgl.zgloszenie, dzis) : null;
        formularz = formularzZwrotu(z, { dzis, wpisane: wpisane ?? zeZgloszenia });
      }
    } catch (e) {
      // ⚠️ `kwotaOczekiwanaGrosze` i `wartoscPozycjiGrosze` RZUCAJA przy pozycji bez ceny —
      // i takiemu zamowieniu `parsujZwrot` odmawia zapisu z tego samego powodu (bariera kwoty
      // lapie ten sam wyjatek). Ekran ma wtedy POWIEDZIEC, dlaczego, zamiast oddac 500 albo
      // narysowac formularz, ktory nie ma prawa sie zapisac.
      bladEkranu = bladEkranu ?? komunikatDlaOperatora(e);
    }
    return reply.code(zgl.blad ? zgl.kod : kod).view('zwrot.ejs', {
      title: `Zamówienie ${z.numer} / Zwrot`,
      okruszki: [{ tekst: `Zamówienie ${z.numer}`, href: `/zamowienia/${z.id}` }, { tekst: 'Zwrot' }],
      z,
      powrot: powrotKarty(req),
      adresKarty: adresKarty(req, z.id),
      adresZwrotu: adresZwrotu(req, z.id),
      dzis,
      formularz,
      zgloszenie: zgl.zgloszenie,
      korektaDostepna,
      // Nazwa programu fakturowego w zdaniach o korekcie (bez programu — inFakt, jak dotąd).
      nazwaProgramu: odmianaNazwyProgramu(programFaktur),
      gdzieProgramu: gdzieDokument(programFaktur),
      blad: bladEkranu,
      ...daneRozliczenia(z),
      korektaBezDostawy: await korektaBezDostawy(z),
    });
  };

  return {
    powrotKarty,
    adresKarty,
    adresZwrotu,
    zamowienieAlbo404,
    slad,
    decyzja,
    pokazKrok1,
    zgloszenieFormularza,
    kanalZwrotu,
    zwrotyPieniedzy,
  };
}
