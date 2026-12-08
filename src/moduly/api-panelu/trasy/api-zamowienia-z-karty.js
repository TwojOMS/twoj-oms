import { komunikatDlaOperatora } from '../../../domena/bledy.js';
import { dopiszLog, pobierzZamowienie } from '../../../oms/db/zamowienia.js';
import { adresOdbiorcy } from '../../../domena/adres-odbiorcy.js';
import { chceFakture, daneFaktury, firmaNabywcy } from '../../../domena/dane-faktury.js';
import { czyPobranie, nazwaDostawy, metodaWysylki, punktOdbioru, punktOdbioruOpis } from '../../../domena/wysylka.js';

// Panel podaje Origin, bo jego żądania zapisu podlegają temu samemu strażnikowi CSRF co przeglądarka.
export function trasaApiZamowieniaZKarty(app, { db, proforma = null, opcjeZw, zamowieniaZKarty }) {
  const uslugi = { zamowieniaZKarty };
  app.post('/api/zamowienia-z-karty', obslugaZalozeniaZKarty(uslugi));
  app.get('/api/zamowienia-z-karty/:kartaId', obslugaZamowieniaZKarty(uslugi));
  app.get('/api/zamowienia/:id/dostawa', obslugaDostawy({ db }));
  app.get('/api/zamowienia/:id/stan-wysylki', obslugaStanuWysylki(uslugi));
  app.get('/api/zamowienia/po-numerze/:numer', obslugaZamowieniaPoNumerze(uslugi));
  app.post('/api/zamowienia/:id/proforma', obslugaProformy({ db, proforma, opcjeZw }));
  app.get('/api/proformy/:id/pdf', obslugaPdfProformy({ proforma }));
  app.post('/api/zamowienia/:id/w-realizacji', obslugaWRealizacji(uslugi));
}

/** Wspólna obsługa GET panelu i API v1. */
export function obslugaZamowieniaZKarty({ zamowieniaZKarty }) {
  return async (req, reply) => {
    const z = zamowieniaZKarty.poKarcie(req.params.kartaId);
    if (!z) return reply.code(404).send({ powod: 'Ta karta nie ma zamówienia w OMS-ie.' });
    return reply.send({
      id: z.id,
      numer: z.numer,
      oplacone: Boolean(z.oplaconeAt),
      anulowane: z.anulowane,
      kwotaBrutto: z.kwotaBrutto,
    });
  };
}

/** Wspólna obsługa GET panelu i API v1. */
export function obslugaDostawy({ db }) {
  return async (req, reply) => {
    const id = Number(req.params.id);
    const z = Number.isFinite(id) ? pobierzZamowienie(db, id) : null;
    if (!z) return reply.code(404).send({ powod: 'Nie ma takiego zamówienia.' });

    return reply.send(dostawaZamowienia(z));
  };
}

export function dostawaZamowienia(z) {
  const adres = adresOdbiorcy(z);
  const faktura = chceFakture(z) ? daneFaktury(z) : null;
  return {
    id: z.id,
    numer: z.numer,
    adres: {
      // `firma` OSOBNO od `nazwa` — dla osoby prywatnej firmy nie ma i nie wolno jej
      // podstawiac imieniem (patrz firmaNabywcy w domena/dane-faktury.js).
      nazwa: adres?.nazwa || null,
      firma: adres?.company || null,
      ulica: adres?.ulica || null,
      kod: adres?.kod || null,
      miasto: adres?.miasto || null,
      telefon: adres?.phone || null,
    },
    // ⚠️ „Nieznana metoda" NIE JEDZIE DO KLIENTA. Wewnątrz OMS-u to sensowna wartość
    // („do wyjaśnienia przez operatora"), ale na stronie, na której klient sprawdza swoje
    // dane, brzmi jak awaria u nas. Zamiast tego nie mówimy nic i strona pomija tę linię —
    // stan spotykany w produkcji (zamówienia sprzed mapowania metod).
    metoda: metodaWysylki(z) === 'nieznana' ? null : nazwaDostawy(z),
    punkt: punktOdbioru(z),
    punktOpis: punktOdbioruOpis(z),
    dokument: faktura ? 'faktura' : 'paragon',
    faktura: faktura
      ? {
          firma: firmaNabywcy(z) ?? faktura.firma ?? null,
          nip: faktura.nip ?? null,
          ulica: faktura.ulica ?? null,
          kod: faktura.kod ?? null,
          miasto: faktura.miasto ?? null,
        }
      : null,
  };
}

/** Wspólna obsługa GET panelu i API v1. */
export function obslugaStanuWysylki({ zamowieniaZKarty }) {
  return async (req, reply) => {
    const stan = zamowieniaZKarty.stanWysylki(Number(req.params.id));
    if (!stan) return reply.code(404).send({ powod: 'Nie ma takiego zamówienia.' });
    return reply.send(stan);
  };
}

/** Wspólna obsługa GET panelu i API v1. */
export function obslugaZamowieniaPoNumerze({ zamowieniaZKarty }) {
  return async (req, reply) => {
    const sklep = String(req.query?.sklep ?? '').trim();
    if (!sklep) {
      return reply.code(400).send({
        powod:
          'Brakuje parametru „sklep". Numer zamówienia nie jest unikalny między sklepami ' +
          '(sklepy numerują niezależnie), więc bez wskazania sklepu nie da się ' +
          'powiedzieć, o które zamówienie chodzi.',
      });
    }

    const numer = String(req.params.numer ?? '').trim();
    const wynik = zamowieniaZKarty.poNumerze(numer, sklep);
    if (wynik.rodzaj === 'brak') {
      return reply.code(404).send({ powod: `Sklep „${sklep}" nie ma zamówienia o numerze „${numer}".` });
    }
    if (wynik.rodzaj === 'wieloznaczne') {
      return reply.code(409).send({
        powod:
          `Numer „${numer}" pasuje w sklepie „${sklep}" do więcej niż jednego zamówienia ` +
          `(${wynik.liczba}) — nie da się wskazać jednoznacznie. Zgłoś to jako usterkę.`,
      });
    }

    const z = wynik.zamowienie;
    return reply.send({
      id: z.id,
      numer: z.numer,
      sklep: z.sklep,
      oplacone: Boolean(z.oplaconeAt),
      anulowane: z.anulowane,
      kwotaBrutto: z.kwotaBrutto,
      indywidualne: z.indywidualne,
    });
  };
}

/** Wspólna obsługa panelu i API v1. */
export function obslugaZalozeniaZKarty({ zamowieniaZKarty }) {
  return async (req, reply) => {
    const wynik = zamowieniaZKarty.zaloz(req.body);
    switch (wynik.rodzaj) {
      case 'zalozone':
        return reply.code(201).send({ id: wynik.id, numer: wynik.numer });
      case 'powtorka':
        return reply.code(409).send({ id: wynik.id, numer: wynik.numer, powod: wynik.powod });
      case 'niepoprawne_dane':
        return reply.code(400).send({ powod: wynik.powod });
      case 'kanal_wylaczony':
        return reply.code(503).send({ powod: wynik.powod });
      case 'blad_zapisu':
        return reply.code(500).send({ powod: wynik.powod });
    }
  };
}

/** Wspólna obsługa panelu i API v1. */
export function obslugaProformy({
  db,
  proforma = null,
  opcjeZw = () => ({ zw: false }),
  adresProform = '/api/proformy',
}) {
  return async (req, reply) => {
    const id = Number(req.params.id);
    if (!pobierzZamowienie(db, id)) return reply.code(404).send({ powod: 'Nie ma takiego zamówienia.' });
    if (!proforma) return reply.code(503).send({ powod: 'Proformy nie są skonfigurowane.' });
    let p;
    try {
      // SYNCHRONICZNIE — cały dokument powstaje u nas, bez sieci (faktury/services/proforma.js).
      p = proforma.wystaw(id, opcjeZw());
    } catch (e) {
      // ⚠️ ODMOWA MA DOJSC NA ZEWNATRZ W CALOSCI. `czyWolnoWystawic` odmawia po polsku
      // („zamówienie jest anulowane", „wyszłaby na 0,00 zł") i panel wpisuje ten tekst do
      // logu karty — to jedyna rzecz, z ktorej czlowiek dowie sie, czemu dokument nie
      // powstal. Blad techniczny (sterownik bazy, sciezka serwera) zostaje w dzienniku,
      // dokladnie jak przy zakladaniu zamowienia wyzej.
      dopiszLog(db, id, { akcja: 'proforma.http', wynik: `BŁĄD: ${e.message}` });
      return reply.code(400).send({ powod: `Nie udało się wystawić proformy: ${komunikatDlaOperatora(e)}` });
    }
    // ⚠️ `id` W ODPOWIEDZI TO IDENTYFIKATOR PROFORMY, NIE ZAMOWIENIA — cala odpowiedz opisuje
    // POWSTALY DOKUMENT. Proforma ma HISTORIE (kolejna uniewaznia poprzednia), wiec kazda ma
    // wlasny, staly adres do pobrania — i to on jedzie w `pdfUrl` gotowy, zamiast byc sklejany
    // po stronie panelu z identyfikatora. Dwa miejsca wiedzace, jak wyglada ta trasa,
    // rozjechalyby sie przy pierwszej zmianie adresu.
    return reply.code(201).send({ id: p.id, numer: p.numer, pdfUrl: `${adresProform}/${p.id}/pdf` });
  };
}

/** Wspólna obsługa panelu i API v1. */
export function obslugaPdfProformy({ proforma = null }) {
  return async (req, reply) => {
    if (!proforma) return reply.code(503).send({ powod: 'Proformy nie są skonfigurowane.' });
    const id = Number(req.params.id);
    let wynik;
    try {
      wynik = proforma.pdf(id);
    } catch (e) {
      // Brak wiersza, brak sciezki, brak pliku na dysku — dla panelu to jedno: „nie ma czego
      // pobrac". Powod jest operatorski i ma dojsc do logu karty w calosci.
      return reply.code(404).send({ powod: komunikatDlaOperatora(e) });
    }
    return reply.type('application/pdf').send(wynik.bajty);
  };
}

/** Wspólna obsługa panelu i API v1. */
export function obslugaWRealizacji({ zamowieniaZKarty }) {
  return async (req, reply) => {
    const wynik = await zamowieniaZKarty.wRealizacji(Number(req.params.id));
    if (wynik.rodzaj === 'brak') return reply.code(404).send({ powod: 'Nie ma takiego zamówienia.' });
    const { id, numer, status } = wynik;
    if (wynik.rodzaj === 'odmowa') return reply.code(409).send({ id, numer, status, powod: wynik.powod });
    return reply.send({ id, numer, status, wRealizacjiAt: wynik.wRealizacjiAt });
  };
}
