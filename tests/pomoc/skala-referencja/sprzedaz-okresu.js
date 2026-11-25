// Referencyjna implementacja sprzed optymalizacji do porównania wyników obliczeń.
// Tylko sprzedaż z OMS-u: wiersze zaimportowanej historii dokłada moduł historii sprzedaży, a dane skali
// (demo + zamówienia po granicy) historii nie mają.
import { granice } from '../../../src/oms/db/granice.js';
import { kanalOms, wymagajKlasyfikacji } from '../../../src/domena/kanaly-raportowe.js';
import { anulowaneEfektywnie } from '../../../src/domena/status-reczny.js';
import { dzienWarszawa } from '../../../src/domena/format-daty.js';
import { grosze } from '../../../src/domena/kwoty.js';
import { kwotaOczekiwanaGrosze } from '../../../src/domena/suma-pozycji.js';
import { nalozNadpisaniaPozycji } from '../../../src/domena/pozycje-reczne.js';

import { nettoZamowieniaGrosze } from '../../../src/domena/netto-zamowienia.js';
export { nettoZamowieniaGrosze } from '../../../src/domena/netto-zamowienia.js';
export const KLIENCI_WDT = new Set();
const KOLUMNY_KLASYFIKACJI = ['sklep', 'indywidualne', 'b2b', 'okres_rozliczeniowy_id'];
export function czyTestowe(email, nazwa, { czyTestowe: filtr = () => false } = {}) {
  return filtr(email, nazwa);
}
function granicaDla(mapa, kanal) {
  const g = mapa.get(kanal);
  if (!g) {
    const e = new Error(`Raport nie wie, gdzie przebiega granica historii dla kanału ${kanal}.` + JAK_ZALOZYC_GRANICE);
    e.dlaOperatora = true;
    throw e;
  }
  return g;
}

export function sprzedazWOkresie(db, { od, do: doDnia }, reguly = {}) {
  wymagajKlasyfikacji(reguly.klasyfikacja);
  const mapa = granice(db);
  const wynik = [];

  const zOms = db
    .prepare(
      'SELECT ' +
        KOLUMNY_KLASYFIKACJI.join(', ') +
        ', id, numer, kwota_brutto, utworzone_at,' +
        ' anulowane, anulowane_recznie, chce_fakture, chce_fakture_reczne, klient_json,' +
        ' klient_reczny_json, oplacone_at, oplacone_recznie,' +
        ' koszt_dostawy_brutto, pozycje_reczne_json FROM zamowienia',
    )
    .all();

  for (const w of zOms) {
    if (anulowaneEfektywnie(w)) continue;
    const dzien = dzienWarszawa(w.utworzone_at);
    if (!dzien || dzien < od || dzien > doDnia) continue;
    const kanal = kanalOms(w, reguly.klasyfikacja);
    if (dzien <= granicaDla(mapa, kanal)) continue;
    const klient = { ...bezpiecznyJson(w.klient_json), ...bezpiecznyJson(w.klient_reczny_json) };
    if (
      czyTestowe(klient.email, `${klient.first_name ?? ''} ${klient.last_name ?? ''} ${klient.company ?? ''}`, reguly)
    )
      continue;
    const pozycje = nalozNadpisaniaPozycji(pozycjeSurowe(db, w.id), w.pozycje_reczne_json);
    const bruttoGrosze = kwotaOczekiwanaGrosze({ ...w, pozycje });
    wynik.push({
      zrodlo: 'oms',
      id: w.id,
      numer: w.numer,
      dzien,
      kanal,
      bruttoGrosze,
      nettoGrosze: nettoZamowieniaGrosze(bruttoGrosze, klient.email, reguly.klienciWdt),
      faktura: Boolean(w.chce_fakture_reczne ?? w.chce_fakture),
      oplacone: Boolean(w.oplacone_at || w.oplacone_recznie),
      email: klient.email ?? null,
      tagi: [],
      pozycje: doRankingu(pozycje, w.id),
    });
  }

  return wynik.sort((a, b) => (a.dzien === b.dzien ? 0 : a.dzien < b.dzien ? -1 : 1));
}

function bezpiecznyJson(s) {
  try {
    return JSON.parse(s ?? '{}') ?? {};
  } catch {
    return {};
  }
}

export function zwrotyWOkresie(db, { od, do: doDnia }, reguly = {}) {
  wymagajKlasyfikacji(reguly.klasyfikacja);
  const wiersze = db
    .prepare(
      'SELECT w.id, w.zamowienie_id, w.data, w.kwota, w.kwota_dostawy,' +
        ' ' +
        KOLUMNY_KLASYFIKACJI.map((k) => `z.${k}`).join(', ') +
        ', z.anulowane, z.anulowane_recznie, z.klient_json, z.klient_reczny_json' +
        ' FROM zwroty w JOIN zamowienia z ON z.id = w.zamowienie_id' +
        ' WHERE w.data >= ? AND w.data <= ? ORDER BY w.data, w.id',
    )
    .all(od, doDnia);

  const wynik = [];
  for (const w of wiersze) {
    if (anulowaneEfektywnie(w)) continue;
    const klient = { ...bezpiecznyJson(w.klient_json), ...bezpiecznyJson(w.klient_reczny_json) };
    if (
      czyTestowe(klient.email, `${klient.first_name ?? ''} ${klient.last_name ?? ''} ${klient.company ?? ''}`, reguly)
    )
      continue;
    const bruttoGrosze =
      grosze(w.kwota, `zwrot ${w.id}`) + (w.kwota_dostawy ? grosze(w.kwota_dostawy, `zwrot dostawy ${w.id}`) : 0);
    wynik.push({
      id: w.id,
      zamowienieId: w.zamowienie_id,
      dzien: w.data,
      kanal: kanalOms(w, reguly.klasyfikacja),
      bruttoGrosze,
      nettoGrosze: nettoZamowieniaGrosze(bruttoGrosze, klient.email, reguly.klienciWdt),
    });
  }
  return wynik;
}

function pozycjeSurowe(db, zamowienieId) {
  return db
    .prepare(
      'SELECT id, zrodlo_id, nazwa, ilosc, cena_brutto, brutto_linii, zrodlo FROM pozycje WHERE zamowienie_id = ?',
    )
    .all(zamowienieId);
}

function doRankingu(pozycje, zamowienieId) {
  return pozycje.map((p) => ({
    nazwa: p.nazwa,
    ilosc: p.ilosc,
    typ: 1,
    bruttoGrosze: grosze(p.brutto_linii ?? '0.00', `pozycja ${zamowienieId}`),
  }));
}

const JAK_ZALOZYC_GRANICE =
  ' Granicę kanału bez zaimportowanej historii zakłada polecenie na serwerze OMS:' +
  ' sudo sh /opt/oms/aktualizuj.sh compose exec -T oms node scripts/produkcja-pierwszy-start.mjs --granice' +
  ' (instrukcja instalacji, sekcja 9 „Integracje po kolei”; dzień granicy liczy samo: dzień przed datą z linii PREFIKS_OD kanału albo wczoraj).' +
  ' Kanał z zaimportowaną historią (OMS_HISTORIA_KLASYFIKACJA) to polecenie pomija — jego granicę trzeba ustalić pomiarem.' +
  ' Sprawdź też, czy po zmianie raportu nie pozostała osierocona granica starego identyfikatora.';
