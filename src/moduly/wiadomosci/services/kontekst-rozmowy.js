import { plakietkaFakturyAllegro, zdanieKartyPoZamianieNip } from '../../../domena/allegro-faktura.js';
import { chceFakture } from '../../../domena/dane-faktury.js';
import { fmtDataCzasKrotko } from '../../../domena/format-daty.js';
import { adresPaczki, statusPaczki } from '../../../domena/karta-paczki.js';
import { cenaPolska } from '../../../domena/kwoty.js';
import { umiejetnosciZamowienia } from '../../../domena/moduly-kanalow.ts';
import { linkSledzeniaPaczki, przewoznikPaczki } from '../../../domena/przewoznik-przesylki.js';
import { przesylkaUkryta, stanPrzesylki } from '../../../domena/przesylka-stan.js';
import { stanPlatnosciKarty } from '../../../domena/stan-platnosci-karty.js';
import { ETYKIETY, wyliczStatus } from '../../../domena/status.js';
import { nazwaDostawy } from '../../../domena/wysylka.js';
import { zamowienieWatku } from '../../../oms/db/allegro-watki.js';
import { kartaPoId } from '../../../oms/db/magazyn.js';
import { ofertaPoIdZewnetrznym } from '../../../oms/db/oferty-kanalow.ts';
import { pobierzZamowienie } from '../../../oms/db/zamowienia.js';
import { zrodlaRozmow } from './zrodla-rozmow.js';

function zamowienieRozmowy(db, { konto, rozmowca, zamowienieId }) {
  if (!konto) return null;
  if (!zamowienieId) return zamowienieWatku(db, konto, rozmowca);
  // Identyfikator liczbowy pochodzi z lokalnego dopasowania wątku, a checkoutForm.id z Allegro.
  const kolumna = /^\d+$/.test(zamowienieId) ? 'id' : 'zrodlo_id';
  return (
    db.prepare(`SELECT id FROM zamowienia WHERE sklep = ? AND ${kolumna} = ?`).get(konto, zamowienieId)?.id ?? null
  );
}

export function pobierzZamowienieRozmowy(db, rozmowa) {
  const id = zamowienieRozmowy(db, rozmowa);
  return id == null ? null : pobierzZamowienie(db, id);
}

export function maPdfFaktury(faktura) {
  return Boolean(faktura?.numer && faktura.ksef_numer);
}

function daneFakturyZamowienia(z) {
  const chce = chceFakture(z);
  const f = z.faktura;
  if (!chce && !f) return null;
  return {
    chce,
    numer: f?.numer || null,
    allegro: umiejetnosciZamowienia(z).plikFaktury
      ? (zdanieKartyPoZamianieNip(f) ?? plakietkaFakturyAllegro(f)?.tekst ?? null)
      : null,
    ksef: f?.ksef_numer || null,
    maPdf: maPdfFaktury(f),
  };
}

function daneKlienta(db, { konto, rozmowca: login }, z) {
  const historia =
    konto && login
      ? db
          .prepare(
            `SELECT COUNT(*) AS liczba, MIN(utworzone_at) AS od,
            SUM(CAST(ROUND(kwota_brutto * 100) AS INTEGER)) AS suma_gr
          FROM zamowienia WHERE sklep = ? AND (
            CASE WHEN json_valid(klient_json) THEN json_extract(klient_json, '$.login') END = ?
            OR CASE WHEN json_valid(surowe_json) THEN json_extract(surowe_json, '$.buyer.login') END = ?
          )`,
          )
          .get(konto, login, login)
      : null;
  const k = z?.klient;
  return {
    login,
    nazwa: [k?.first_name, k?.last_name].filter(Boolean).join(' ') || login,
    firma: k?.company ?? null,
    email: k?.email ?? null,
    telefon: k?.phone ?? null,
    liczbaZamowien: historia?.liczba ?? 0,
    sumaZamowien: historia?.liczba ? cenaPolska(historia.suma_gr / 100) : null,
    od: historia?.od ? fmtDataCzasKrotko(historia.od) : null,
  };
}

const TONY_STATUSOW = { nowe: 'nowe', wyslane: 'ok', w_realizacji: 'uwaga', anulowane: 'zle', zwrot: 'zle' };

function daneZamowienia(z, rozmowa) {
  const status = wyliczStatus(z);
  const platnosc = stanPlatnosciKarty(z, { zwroty: z.zwroty, wOkresie: Boolean(z.okres_rozliczeniowy_id) });
  const adres = `/zamowienia/${z.id}`;
  return {
    id: z.id,
    numer: z.numer,
    status: z.etykiety_statusow?.[status] ?? ETYKIETY[status] ?? status,
    tonStatusu: TONY_STATUSOW[status] ?? '',
    data: fmtDataCzasKrotko(z.utworzone_at),
    platnosc: platnosc.etykieta,
    kwota: platnosc.kwotaGr === null ? '—' : cenaPolska(platnosc.kwotaGr / 100),
    faktura: daneFakturyZamowienia(z),
    pozycje: z.pozycje.map((p) => ({
      nazwa: p.nazwa,
      sku: p.sku,
      ilosc: p.ilosc,
      cena: cenaPolska(p.cena_brutto),
      zdjecie: p.zdjecie_url,
    })),
    adres,
    adresZwrotu: `${adres}/zwrot`,
    adresDosylki: ['dyskusja', 'reklamacja'].includes(rozmowa.rodzaj) ? `${adres}/nadaj?wybor=1` : null,
  };
}

function daneDostawy(z, teraz) {
  const paczki = z.przesylki.filter((p) => !przesylkaUkryta(p));
  const p = paczki.findLast((paczka) => paczka.numer_listu?.trim()) ?? paczki.at(-1);
  const numer = p?.numer_listu?.trim() || null;
  const stan = p ? statusPaczki(p, stanPrzesylki(p, teraz.getTime()), teraz).tekst : 'Jeszcze nie nadana';
  const os = [];
  if (numer && p?.utworzona_at && p.status_kuriera) {
    os.push({ stan: 'Nadana', data: fmtDataCzasKrotko(p.utworzona_at) });
  }
  os.push({ stan, data: fmtDataCzasKrotko(p?.status_kuriera_at ?? p?.utworzona_at) });
  return {
    przewoznik: przewoznikPaczki(p, z)?.nazwa ?? nazwaDostawy(z),
    gdzie: adresPaczki(p, z).tekst,
    numer,
    stan,
    os,
    link: linkSledzeniaPaczki(p, z),
  };
}

function daneOferty(db, { id, konto }) {
  if (!konto || id.startsWith('sprawa:')) return null;
  const ofertaId = db
    .prepare(
      `SELECT oferta_id FROM allegro_wiadomosci WHERE kanal = ? AND thread_id = ?
       ORDER BY julianday(utworzona_at) DESC, rowid DESC LIMIT 1`,
    )
    .get(konto, id)?.oferta_id;
  if (!ofertaId) return null;
  const produkt = db
    .prepare(
      `SELECT nazwa, cena_gr, miniatura, karta_id FROM produkty_sklepowe
       WHERE kanal = ? AND produkt_id = ? AND wariant_id = ''`,
    )
    .get(konto, ofertaId);
  const rejestr = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'oferty_kanalow'").get();
  const oferta = rejestr ? ofertaPoIdZewnetrznym(db, konto, ofertaId) : null;
  const kartaId = oferta?.kartaId ?? produkt?.karta_id;
  const karta = kartaId ? kartaPoId(db, kartaId) : null;
  const pozycja =
    !produkt && !karta
      ? db
          .prepare(
            `SELECT p.nazwa, p.cena_brutto, p.zdjecie_url FROM pozycje p
          JOIN zamowienia z ON z.id = p.zamowienie_id
          WHERE z.sklep = ? AND p.oferta_id = ?
          ORDER BY z.utworzone_at DESC, p.id DESC LIMIT 1`,
          )
          .get(konto, ofertaId)
      : null;
  const zdjecie = db.prepare('SELECT zdjecie_url FROM zdjecia_ofert WHERE oferta_id = ?').get(ofertaId)?.zdjecie_url;
  if (!produkt && !oferta && !pozycja && !zdjecie) return null;
  const cenaGr = oferta?.odczytCenaGr ?? produkt?.cena_gr ?? oferta?.wyslanaCenaGr;
  return {
    id: ofertaId,
    nazwa: produkt?.nazwa ?? karta?.nazwa ?? pozycja?.nazwa ?? null,
    cena: cenaGr != null ? cenaPolska(cenaGr / 100) : pozycja ? cenaPolska(pozycja.cena_brutto) : null,
    zdjecie: produkt?.miniatura || zdjecie || pozycja?.zdjecie_url || null,
    stan: oferta?.odczytIlosc ?? oferta?.wyslanaIlosc ?? null,
    adres: /^\d+$/.test(ofertaId) ? `https://allegro.pl/oferta/${ofertaId}` : null,
    adresKarty: karta ? `/magazyn/${kartaId}` : null,
  };
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {import('../../../domena/rozmowy.js').Rozmowa} rozmowa
 */
export function kontekstRozmowy(db, rozmowa) {
  const teraz = new Date();
  const z = pobierzZamowienieRozmowy(db, rozmowa);
  const inneRozmowy = rozmowa.rozmowca
    ? zrodlaRozmow(db, { teraz }).filter(
        (inna) => inna.konto === rozmowa.konto && inna.rozmowca === rozmowa.rozmowca && inna.id !== rozmowa.id,
      )
    : [];
  return {
    klient: daneKlienta(db, rozmowa, z),
    zamowienie: z ? daneZamowienia(z, rozmowa) : null,
    dostawa: z ? daneDostawy(z, teraz) : null,
    oferta: daneOferty(db, rozmowa),
    inneRozmowy,
  };
}
