import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zbudujOms } from '../../../src/oms/bootstrap.ts';
import { zapiszZamowienie } from '../../../src/oms/db/zamowienia.js';
import { ekranDlaAdresu, maDostepDoAdresu, ekrany } from '../../../src/domena/ekrany.js';
import { MODULY } from '../../../src/moduly/lista.ts';

// Ekran listy zwrotów: zakładki kolejek z licznikami, tabela wierszy, stronicowanie, adres pod uprawnieniem zwrotów.

const env = {
  OMS_SPRZEDAWCA_NIP: '1234563218',
  OMS_RACHUNEK: '34109010140000000000000000',
  OMS_USER: 'operator',
  OMS_PASS: 'atrapa',
  OMS_PROFORMY_KATALOG: tmpdir(),
  OMS_ETYKIETY_KATALOG: tmpdir(),
};
const basic = 'Basic ' + Buffer.from('operator:atrapa').toString('base64');

async function przypadek(praca) {
  const katalog = mkdtempSync(join(tmpdir(), 'oms-lista-zwrotow-'));
  const db = openOmsDb(join(katalog, 'oms.sqlite'));
  let aplikacja;
  try {
    aplikacja = await zbudujOms({ db, env });
    let n = 0;
    const zamowienie = () => {
      n += 1;
      return zapiszZamowienie(
        db,
        'kanal-testowy',
        {
          zrodlo_id: 5100 + n,
          numer: `PC-${5100 + n}`,
          klient: null,
          dostawa: null,
          metoda_wysylki: 'dpd',
          kwota_pobrania: null,
          chce_fakture: 0,
          nip: null,
          kwota_brutto: '120.00',
          koszt_dostawy_brutto: '15.00',
          status_woo: 'processing',
          oplacone_at: null,
          anulowane: 0,
          utworzone_at: '2026-11-20T12:00:00',
          pozycje: [],
        },
        {},
      );
    };
    let z = 0;
    const zgloszenie = (zamowienieId, status, { doreczono = null, utworzono = new Date().toISOString() } = {}) => {
      z += 1;
      return Number(
        db
          .prepare(
            `INSERT INTO zwroty_kanalu (kanal, zewnetrzne_id, zamowienie_id, zewnetrzne_zamowienie_id, status_kanalu,
               status, utworzono_w_kanale_at, doreczono_at, przewoznik, numer_nadania, powod, pozycje_json,
               pobrano_at, aktualizacja_at)
             VALUES ('kanal-testowy', ?, ?, ?, 'DELIVERED', ?, ?, ?, 'DPD', ?, 'Uszkodzony', ?, ?, ?)`,
          )
          .run(
            `zgl-${z}`,
            zamowienieId,
            `zam-kanal-${z}`,
            status,
            utworzono,
            doreczono,
            `NAD-${z}`,
            JSON.stringify([{ offerId: '7001', nazwa: 'Abażur lniany', ilosc: 2, cenaGr: 4500, klucz: null }]),
            utworzono,
            utworzono,
          ).lastInsertRowid,
      );
    };
    const pobierz = (url) => aplikacja.app.inject({ method: 'GET', url, headers: { authorization: basic } });
    await praca({ db, zamowienie, zgloszenie, pobierz });
  } finally {
    await aplikacja?.app.close();
    db.close();
    rmSync(katalog, { recursive: true, force: true });
  }
}

const nawigacjaKolejek = (html) => html.match(/<nav class="prz065-zakladki"[\s\S]*?<\/nav>/)?.[0] ?? '';
const zakladki = (html) => [...nawigacjaKolejek(html).matchAll(/<a [^>]*>([^<]*)<\/a>/g)].map((m) => m[1].trim());
const aktywna = (html) =>
  nawigacjaKolejek(html)
    .match(/<a [^>]*aria-current="page"[^>]*>([^<]*)<\/a>/)?.[1]
    ?.trim();
const wierszeTabeli = (html) => [...html.matchAll(/<tr class="zwroty-wiersz"[\s\S]*?<\/tr>/g)].map((m) => m[0]);

describe('ekran /zwroty', () => {
  it('adres należy do uprawnienia zwrotów i jest w menu pod „Obsługą zamówień”', () => {
    expect(ekranDlaAdresu('/zwroty')).toBe('zwroty-zamowienia');
    expect(ekranDlaAdresu('/zamowienia/12/zwrot')).toBe('zwroty-zamowienia');
    expect(maDostepDoAdresu({ admin: false, uprawnienia: new Set(['zamowienia']) }, '/zwroty')).toBe(false);
    expect(maDostepDoAdresu({ admin: false, uprawnienia: new Set(['zwroty-zamowienia']) }, '/zwroty')).toBe(true);
    const ekran = ekrany().find((e) => e.klucz === 'zwroty-zamowienia');
    expect(ekran).toMatchObject({ href: '/zwroty', prefiksy: ['/zwroty'] });
    expect(ekran.nawigacja).toEqual({ dzial: 'sprzedaz', grupa: 'obsluga', kolejnosc: 25 });
    const pozycja = MODULY.flatMap((m) => m.menu).find((p) => p.adres === '/zwroty');
    expect(pozycja).toMatchObject({
      dzial: 'sprzedaz',
      grupa: 'obsluga',
      etykieta: 'Zwroty',
      uprawnienie: 'zwroty-zamowienia',
      kolejnosc: 25,
    });
    expect(typeof pozycja.licznik).toBe('function');
  });

  it('licznik menu = liczba zgłoszeń do decyzji', async () => {
    await przypadek(async ({ db, zamowienie, zgloszenie }) => {
      const licznik = MODULY.flatMap((m) => m.menu).find((p) => p.adres === '/zwroty').licznik;
      const kontekst = { db, url: '/', konto: null };
      expect(licznik(kontekst)).toBe(0);
      zgloszenie(zamowienie(), 'doreczony', { doreczono: new Date().toISOString() });
      zgloszenie(zamowienie(), 'w_drodze');
      zgloszenie(zamowienie(), 'nieznany');
      expect(licznik(kontekst)).toBe(2);
    });
  });

  it('osiem zakładek z licznikami, domyślnie „Do decyzji”, tabela z wierszem zgłoszenia, prowizją zwróconą i „Rozlicz”', async () => {
    await przypadek(async ({ db, zamowienie, zgloszenie, pobierz }) => {
      const id = zamowienie();
      const zg = zgloszenie(id, 'doreczony', { doreczono: new Date().toISOString() });
      for (const [n, kwota, status] of [
        [1, 624, 'GRANTED'],
        [2, 2117, 'GRANTED'],
        [3, 5000, 'REJECTED'],
      ]) {
        db.prepare(
          `INSERT INTO zwroty_rabaty (kanal, zewnetrzne_id, zamowienie_id, line_item_id, ilosc, kwota_gr, status, typ,
             utworzono_w_kanale_at) VALUES ('kanal-testowy', ?, ?, ?, 1, ?, ?, 'AUTOMATIC', '2026-11-26T10:00:00Z')`,
        ).run(`rabat-${n}`, id, `linia-${n}`, kwota, status);
      }
      zgloszenie(zamowienie(), 'w_drodze');
      zgloszenie(null, 'w_drodze');
      const r = await pobierz('/zwroty');
      expect(r.statusCode).toBe(200);
      expect(zakladki(r.body)).toEqual([
        'Do decyzji (1)',
        'W drodze (1)',
        'Do rozliczenia (0)',
        'Do korekty (0)',
        'Zamknięte (0)',
        'Archiwalne (0)',
        'Bez zamówienia (1)',
        'Wszystkie (3)',
      ]);
      expect(aktywna(r.body)).toBe('Do decyzji (1)');
      expect(r.body).toContain('href="/zwroty?kolejka=w-drodze"');
      const wiersze = wierszeTabeli(r.body);
      expect(wiersze).toHaveLength(1);
      expect(wiersze[0]).toContain(`href="/zamowienia/${id}"`);
      expect(wiersze[0]).toContain('PC-5101');
      expect(wiersze[0]).toContain('Abażur lniany × 2');
      expect(wiersze[0]).toContain('Uszkodzony');
      expect(wiersze[0]).toContain('Doręczony');
      expect(wiersze[0]).toContain('za 7 dni');
      expect(wiersze[0]).toContain('DPD NAD-1');
      expect(wiersze[0]).toContain('27,41 zł');
      expect(wiersze[0]).toContain(`href="/zamowienia/${id}/zwrot?zgloszenie=${zg}"`);
      expect(wiersze[0]).toContain('>Rozlicz</a>');
      for (const naglowek of [
        'Zamówienie',
        'Zgłoszono',
        'Pozycje',
        'Powód',
        'Status',
        'Doręczono',
        'Termin decyzji',
        'Automatyczny zwrot',
        'Przesyłka',
        'Prowizja zwrócona',
      ]) {
        expect(r.body).toContain(`<th scope="col">${naglowek}</th>`);
      }
      expect(r.body).not.toContain('[object Object]');
    });
  });

  it('wybrana kolejka i strona; nieznana kolejka = „Do decyzji”', async () => {
    await przypadek(async ({ zamowienie, zgloszenie, pobierz }) => {
      const id = zamowienie();
      for (let i = 0; i < 51; i += 1) zgloszenie(id, 'w_drodze');
      const s1 = await pobierz('/zwroty?kolejka=w-drodze');
      expect(aktywna(s1.body)).toBe('W drodze (51)');
      expect(wierszeTabeli(s1.body)).toHaveLength(50);
      expect(s1.body).toContain('href="/zwroty?kolejka=w-drodze&amp;strona=2" rel="next"');
      const s2 = await pobierz('/zwroty?kolejka=w-drodze&strona=2');
      expect(wierszeTabeli(s2.body)).toHaveLength(1);
      expect(s2.body).toContain('href="/zwroty?kolejka=w-drodze" rel="prev"');
      const zla = await pobierz('/zwroty?kolejka=%3Cscript%3E');
      expect(zla.statusCode).toBe(200);
      expect(aktywna(zla.body)).toBe('Do decyzji (0)');
      expect(zla.body).not.toContain('<script>');
    });
  });
});
