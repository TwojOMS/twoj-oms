import { stronaOdmowy } from '../../../core/web/odmowa.js';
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
import { bladOperatora, komunikatDlaOperatora } from '../../../domena/bledy.js';
import { adresKartyZamowienia } from '../../../domena/adres-karty-zamowienia.js';
import { bezpiecznyPowrotNaListe } from '../../../domena/filtry-listy.js';
import { ktoKlikal } from '../../zamowienia/wspolne.js';

import { createWspolne } from './wspolne.js';
import { createZwrotyPieniedzy, AKCJA_LOGU } from '../services/zwrot-pieniedzy.js';
import { POWODY_ZWROTU_PIENIEDZY, powodOdmowyZleceniaPonownie } from '../../../domena/zwrot-pieniedzy.js';
import { adresKanalu } from '../../../domena/kanaly.js';
import { zl } from '../../../domena/kwoty.js';
import { randomUUID } from 'node:crypto';
import { createPrzyjecie, OCENY_PRZYJECIA } from '../services/przyjecie.js';
export function registerAkcjeRoutes(app, { db, korekta = null, definicje, infakt = null, klienci }) {
  const zwrotyPieniedzy = createZwrotyPieniedzy({ db });
  const przyjecie = createPrzyjecie({ db });
  const { powrotKarty, adresKarty, adresZwrotu, zamowienieAlbo404, slad, decyzja, kanalZwrotu } = createWspolne({
    db,
    korekta,
    definicje,
    infakt,
    klienci,
  });
  const odmowaPieniedzy = (reply, z, blad) => {
    slad(z.id, AKCJA_LOGU, `BŁĄD: ${blad}`);
    return stronaOdmowy(reply, 400, blad, {
      tytul: 'Nie udało się zwrócić pieniędzy',
      wroc: `/zamowienia/${z.id}/zwrot`,
      napisWroc: 'Wróć do ekranu zwrotu',
    });
  };
  const ostatnieZlecenie = (zwrotId) =>
    db.prepare('SELECT * FROM zwroty_pieniedzy WHERE zwrot_id = ? ORDER BY id DESC LIMIT 1').get(zwrotId) ?? null;

  // „Sprawdź" przy wyniku nieznanym: serwis wysyła ponownie ten sam identyfikator i ten sam ładunek.
  app.post('/zamowienia/:id/zwroty/:zwrotId/allegro/:zlecenieId/sprawdz', async (req, reply) => {
    const z = zamowienieAlbo404(req, reply);
    if (!z) return reply;
    try {
      await zwrotyPieniedzy.sprawdz({
        zamowienieId: z.id,
        klient: kanalZwrotu(z).klient,
        zlecenieId: Number(req.params.zlecenieId),
        kto: ktoKlikal(req),
      });
    } catch (e) {
      return odmowaPieniedzy(reply, z, komunikatDlaOperatora(e));
    }
    return reply.redirect(adresZwrotu(req, z.id));
  });

  /**
   * Potwierdzenie „Zleć ponownie": ten sam ładunek i kwota co ostatnie zlecenie, nowy identyfikator zlecenia
   * z tego renderu. NICZEGO NIE ZAPISUJE. Warunki kanału, zgody i sufit liczone od nowa.
   */
  app.post('/zamowienia/:id/zwroty/:zwrotId/allegro/ponownie', async (req, reply) => {
    const z = zamowienieAlbo404(req, reply);
    if (!z) return reply;
    const w = zwrot(db, z.id, Number(req.params.zwrotId));
    if (!w) return odmowaPieniedzy(reply, z, 'Nie ma takiego zwrotu przy tym zamówieniu.');
    const ostatnie = ostatnieZlecenie(w.id);
    const nie = powodOdmowyZleceniaPonownie(ostatnie, w);
    if (nie) return odmowaPieniedzy(reply, z, nie);
    const zgloszenie = db.prepare('SELECT status FROM zwroty_kanalu WHERE zwrot_id = ?').get(w.id) ?? null;
    const { odmowa, surowe } = await zwrotyPieniedzy.ocena({
      zamowienieId: z.id,
      ...kanalZwrotu(z),
      zgloszenie,
      pozycje: w.pozycje,
      kwotaGr: ostatnie.kwota_gr,
    });
    if (odmowa) return odmowaPieniedzy(reply, z, odmowa);
    let ladunek = null;
    try {
      ladunek = JSON.parse(ostatnie.ladunek_json);
    } catch {
      ladunek = null;
    }
    const akcja = `/zamowienia/${z.id}/zwroty/${w.id}/allegro/ponownie/zlec`;
    return reply.view('zwrot-allegro.ejs', {
      title: `Zamówienie ${z.numer} / Zwrot pieniędzy`,
      okruszki: [{ tekst: `Zamówienie ${z.numer}`, href: `/zamowienia/${z.id}` }, { tekst: 'Zwrot pieniędzy' }],
      z,
      akcja,
      powrot: powrotKarty(req),
      adresKarty: adresKarty(req, z.id),
      kwotaZl: zl(ostatnie.kwota_gr),
      pozycjeZl: w.kwota,
      dostawaZl: ladunek?.delivery ? w.kwota_dostawy : null,
      konto: adresKanalu(z.sklep, definicje),
      kupujacy: typeof surowe?.buyer?.login === 'string' ? surowe.buyer.login : '',
      powod: POWODY_ZWROTU_PIENIEDZY[ostatnie.powod] ?? ostatnie.powod,
      commandId: randomUUID(),
      pola: [['powrot', powrotKarty(req)]],
    });
  });

  // „Zwróć" z potwierdzenia „Zleć ponownie": serwis sprawdza warunki i sufit pod blokadą i wysyła.
  app.post('/zamowienia/:id/zwroty/:zwrotId/allegro/ponownie/zlec', async (req, reply) => {
    const z = zamowienieAlbo404(req, reply);
    if (!z) return reply;
    try {
      const { klient, zwrotPieniedzy, zgoda } = kanalZwrotu(z);
      await zwrotyPieniedzy.zlecPonownie({
        zamowienieId: z.id,
        klient,
        zwrotPieniedzy,
        zgoda,
        zwrotId: Number(req.params.zwrotId),
        commandId: req.body?.command_id,
        kto: ktoKlikal(req),
      });
    } catch (e) {
      return odmowaPieniedzy(reply, z, komunikatDlaOperatora(e));
    }
    return reply.redirect(adresZwrotu(req, z.id));
  });

  app.post('/zamowienia/:id/zwroty/:zwrotId/pieniadze', async (req, reply) => {
    const z = zamowienieAlbo404(req, reply);
    if (!z) return reply;
    const zwrotId = Number(req.params.zwrotId);
    // Odczyt PRZED zapisem: po `oznaczPieniadzeOddane` kwota jest ta sama, ale slad ma
    // powstac z tego samego wiersza, ktory dostal fakt — takze wtedy, gdy zapis odmowi.
    const w = zwrot(db, z.id, zwrotId);
    try {
      // Pieniądze w drodze przez kanał: ręczne oznaczenie zapisałoby zły dzień i ukryło wynik zlecenia.
      const wToku = zwrotyPieniedzy.powodOdmowyRecznegoOddania(zwrotId);
      if (wToku) throw bladOperatora(wToku);
      oznaczPieniadzeOddane(db, z.id, zwrotId);
    } catch (e) {
      slad(z.id, 'zwrot.pieniadze', `BŁĄD: ${e.message}`);
      return stronaOdmowy(reply, 400, komunikatDlaOperatora(e), {
        tytul: 'Nie udało się obsłużyć zwrotu',
        wroc: `/zamowienia/${z.id}/zwrot`,
        napisWroc: 'Wróć do ekranu zwrotu',
      });
    }
    slad(
      z.id,
      'zwrot.pieniadze',
      decyzja(req, `pieniądze za zwrot z ${w.data} (${w.kwota} zł) oznaczone jako oddane kupującemu.`),
    );
    return reply.redirect(adresKarty(req, z.id));
  });

  // Przyjęcie zwróconego towaru na stan: ilość i ocena na pozycję, jedna transakcja w usłudze.
  app.post('/zamowienia/:id/zwroty/:zwrotId/przyjecie', async (req, reply) => {
    const z = zamowienieAlbo404(req, reply);
    if (!z) return reply;
    let wynik;
    try {
      wynik = przyjecie.przyjmij({
        z,
        zwrotId: Number(req.params.zwrotId),
        cialo: req.body,
        kto: ktoKlikal(req),
        konto: req.konto ?? null,
      });
    } catch (e) {
      slad(z.id, 'zwrot.przyjecie', `BŁĄD: ${e.message}`);
      return stronaOdmowy(reply, 400, komunikatDlaOperatora(e), {
        tytul: 'Nie udało się przyjąć towaru',
        wroc: `/zamowienia/${z.id}/zwrot`,
        napisWroc: 'Wróć do ekranu zwrotu',
      });
    }
    const opis = wynik.zapisane.map((r) => `${r.nazwa} × ${r.ilosc} (${OCENY_PRZYJECIA[r.ocena]})`).join(', ');
    slad(z.id, 'zwrot.przyjecie', decyzja(req, `przyjęty towar ze zwrotu z ${wynik.zwrot.data}: ${opis}.`));
    return reply.redirect(adresZwrotu(req, z.id));
  });

  app.post('/zamowienia/:id/zwroty/:zwrotId/usun', async (req, reply) => {
    const z = zamowienieAlbo404(req, reply);
    if (!z) return reply;
    const w = zwrot(db, z.id, Number(req.params.zwrotId));
    if (!w)
      return stronaOdmowy(reply, 404, 'Nie ma takiego zwrotu przy tym zamówieniu.', {
        tytul: 'Nie udało się obsłużyć zwrotu',
        wroc: `/zamowienia/${z.id}/zwrot`,
        napisWroc: 'Wróć do ekranu zwrotu',
      });
    const powod = powodOdmowyUsunieciaZwrotu(w);
    if (powod) {
      slad(z.id, 'zwrot.usuniecie', `BŁĄD: ${powod}`);
      return stronaOdmowy(reply, 400, powod, {
        tytul: 'Nie udało się obsłużyć zwrotu',
        wroc: `/zamowienia/${z.id}/zwrot`,
        napisWroc: 'Wróć do ekranu zwrotu',
      });
    }
    // ⚠️ `powodOdmowyUsunieciaZwrotu` wyzej liczy sie POZA transakcja, wiec `usunZwrot` ma
    // WLASNY warunek w SQL-u (db/zwroty.js) i potrafi odmowic mimo zielonego sprawdzenia:
    // przy dwoch otwartych kartach „pieniądze oddane" mieszcza sie miedzy jednym a drugim.
    // Bez tego `try` taka odmowa wychodzila jako 500 i BEZ WPISU W LOGU.
    try {
      usunZwrot(db, z.id, w.id);
    } catch (e) {
      slad(z.id, 'zwrot.usuniecie', `BŁĄD: ${e.message}`);
      return stronaOdmowy(reply, 400, komunikatDlaOperatora(e), {
        tytul: 'Nie udało się obsłużyć zwrotu',
        wroc: `/zamowienia/${z.id}/zwrot`,
        napisWroc: 'Wróć do ekranu zwrotu',
      });
    }
    // ⚠️ SKASOWANY ZWROT ZNIKA Z BAZY BEZ RESZTY (razem z pozycjami — kaskada). Log jest
    // wtedy JEDYNYM miejscem, z ktorego da sie odtworzyc, ze w ogole istnial i za ile byl.
    slad(
      z.id,
      'zwrot.usuniecie',
      decyzja(
        req,
        `skasowany zwrot z ${w.data} na ${w.kwota} zł` +
          `${w.kwota_dostawy ? ` + dostawa ${w.kwota_dostawy} zł` : ''}` +
          `, pozycji: ${w.pozycje.length}${w.powod ? `; powód: ${w.powod}` : ''}.`,
      ),
    );
    return reply.redirect(adresKarty(req, z.id));
  });
}
