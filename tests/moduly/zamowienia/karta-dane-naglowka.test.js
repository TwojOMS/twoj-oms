// Karta zamówienia: dane nagłówka dla widoku — skrócony numer w tytule (karta przeglądarki, okruszki),
// pełny numer obok, nazwa kanału zamiast klucza, metoda wysyłki na przycisku nadania, szerokość ekranu.
// Dane widoku czytamy z wykonania szablonu — część pól drukuje dopiero kolejny krok widoku.
import { describe, it, expect, afterEach, vi } from 'vitest';
import ejs from 'ejs';
import { zapiszZamowienie } from '../../../src/oms/db/zamowienia.js';
import { zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { nowyPanel, jako, get } from '../../pomoc/panel-konta-testowe.js';

const UUID = '0d5c2e1a-7b3f-11f1-9e2a-5a1f0c8d4b27';

function zamowienie(numer, o = {}) {
  return {
    zrodlo_id: 101,
    numer,
    klient: { first_name: 'Ewa', last_name: 'Półcień' },
    dostawa: { city: 'Abażurowo' },
    metoda_wysylki: 'allegro_paczkomat',
    kwota_pobrania: null,
    chce_fakture: 0,
    nip: null,
    kwota_brutto: '100.00',
    status_woo: 'processing',
    oplacone_at: null,
    anulowane: 0,
    utworzone_at: '2026-12-10T09:00:00',
    pozycje: [
      {
        nazwa: 'Lampa stołowa Kałamarz',
        sku: null,
        cena_brutto: '100.00',
        vat: '23',
        zdjecie_url: null,
        zrodlo_id: 1,
        produkt_id: null,
        oferta_id: null,
        wariant_id: null,
        ilosc: 1,
      },
    ],
    ...o,
  };
}

let panel = null;
afterEach(async () => {
  vi.restoreAllMocks();
  await panel?.app.close();
  panel?.db.close();
  panel = null;
});

/**
 * Panel z kontem administratora; `przechwyt.dane` = dane, z którymi szablon karty został wykonany
 * (rozpoznane po polu `terminWysylkiKarty`, które ma tylko karta zamówienia).
 */
function przygotuj() {
  panel = nowyPanel();
  zalozKonto(panel.db, { login: 'ewa', imie: 'Ewa', haslo: 'h', rola: 'administrator', admin: true });
  const przechwyt = { dane: null };
  const kompiluj = ejs.compile;
  vi.spyOn(ejs, 'compile').mockImplementation((zrodlo, opcje) => {
    const szablon = kompiluj.call(ejs, zrodlo, opcje);
    return (dane, ...reszta) => {
      if (dane && Object.hasOwn(dane, 'terminWysylkiKarty')) przechwyt.dane = dane;
      return szablon(dane, ...reszta);
    };
  });
  return { ...panel, admin: jako(panel.db, 'ewa'), przechwyt };
}

const tytulStrony = (html) => /<title>([^<]*)<\/title>/u.exec(html)?.[1];
const okruszek = (html) => /<div class="oms-breadcrumb">[\s\S]*?<strong>([^<]*)<\/strong>/u.exec(html)?.[1];

describe('karta zamówienia — dane nagłówka', () => {
  it('numer UUID: tytuł i okruszki ze skrótem, pełny numer i znacznik skrótu dla widoku', async () => {
    const { db, app, admin, przechwyt } = przygotuj();
    const id = zapiszZamowienie(db, 'reczne', zamowienie(UUID), {});
    const r = await get(app, `/zamowienia/${id}`, admin);
    expect(r.statusCode).toBe(200);
    expect(tytulStrony(r.body)).toBe('Zamówienie 0d5c2e1a…');
    expect(okruszek(r.body)).toBe('Zamówienie 0d5c2e1a…');
    expect(przechwyt.dane.title).toBe('Zamówienie 0d5c2e1a…');
    expect(przechwyt.dane.numerKrotki).toBe('0d5c2e1a…');
    expect(przechwyt.dane.numerSkrocony).toBe(true);
    expect(przechwyt.dane.szerokosc).toBe('karta-zamowienia');
  });

  it('krótki numer: pełny tytuł, bez znacznika skrótu', async () => {
    const { db, app, admin, przechwyt } = przygotuj();
    const id = zapiszZamowienie(db, 'reczne', zamowienie('PC-101'), {});
    const r = await get(app, `/zamowienia/${id}`, admin);
    expect(r.statusCode).toBe(200);
    expect(tytulStrony(r.body)).toBe('Zamówienie PC-101');
    expect(przechwyt.dane.numerKrotki).toBe('PC-101');
    expect(przechwyt.dane.numerSkrocony).toBe(false);
  });

  it('kanał nazwą z katalogu kanałów, nie kluczem; metoda wysyłki na przycisk nadania', async () => {
    const { db, app, admin, przechwyt } = przygotuj();
    const id = zapiszZamowienie(db, 'pro', zamowienie('PC-102'), {});
    const r = await get(app, `/zamowienia/${id}`, admin);
    expect(r.statusCode).toBe(200);
    expect(przechwyt.dane.kanalKarty).toBe('pro.swietlik.example.test');
    expect(przechwyt.dane.metodaNaPrzycisku).toBe('Allegro Paczkomat InPost');
  });

  it('metoda nieznana → pusty napis na przycisk', async () => {
    const { db, app, admin, przechwyt } = przygotuj();
    const id = zapiszZamowienie(db, 'reczne', zamowienie('PC-103', { metoda_wysylki: 'nieznana' }), {});
    const r = await get(app, `/zamowienia/${id}`, admin);
    expect(r.statusCode).toBe(200);
    expect(przechwyt.dane.metodaNaPrzycisku).toBe('');
  });
});
