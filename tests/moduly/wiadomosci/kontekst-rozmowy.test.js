import { fileURLToPath } from 'node:url';
import ejs from 'ejs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { wykonajMigracje } from '../../../src/core/baza.ts';
import { modulWiadomosci } from '../../../src/moduly/wiadomosci/modul.ts';
import { kontekstRozmowy } from '../../../src/moduly/wiadomosci/services/kontekst-rozmowy.js';
import * as zrodla from '../../../src/moduly/wiadomosci/services/zrodla-rozmow.js';
import { zapiszWatek, zapiszWiadomosci } from '../../../src/oms/db/allegro-watki.js';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zsynchronizujWplateSklepu } from '../../../src/oms/db/platnosci.js';

const widok = fileURLToPath(new URL('../../../src/moduly/wiadomosci/widoki/_rozmowa-kontekst.ejs', import.meta.url));
const konto = 'test-polcien';
const login = 'lampa-cma-fan';
const data = '2026-02-01T10:00:00Z';
const checkout = '55a6d47f-318d-4ed8-bda0-6c47b3bf9a1f';
const numerListu = 'PACZKA-ABAZUR';

let db;
beforeEach(() => {
  db = openOmsDb(':memory:');
  wykonajMigracje(db, [modulWiadomosci]);
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

function watek(id, kanal = konto, kupujacy = login) {
  zapiszWatek(db, {
    kanal,
    threadId: id,
    interlocutorLogin: kupujacy,
    lastMessageDateTime: data,
    ostatniaOdKupujacego: true,
    ostatniaTresc: 'Czy abażur daje ciepłe światło?',
  });
  return zrodla.zrodlaRozmow(db, { teraz: new Date(data) }).find((r) => r.konto === kanal && r.id === id);
}

function zamowienie({ sklep = konto, zrodloId = checkout, numer = 'OMS-LAMPA' } = {}) {
  return Number(
    db
      .prepare(
        `INSERT INTO zamowienia (sklep, zrodlo_id, numer, kwota_brutto, utworzone_at, wyslane_at, klient_json)
         VALUES (?, ?, ?, '79.80', ?, ?, ?)`,
      )
      .run(
        sklep,
        zrodloId,
        numer,
        data,
        data,
        JSON.stringify({ login, first_name: 'Pola', last_name: 'Ćma', email: 'pola@example.test' }),
      ).lastInsertRowid,
  );
}

const renderuj = (rozmowa) => ejs.renderFile(widok, kontekstRozmowy(db, rozmowa));

it('renderuje zamówienie wskazane lokalnym ID, płatność, pozycje i śledzenie paczki', async () => {
  const kanal = 'allegro_polcien';
  const id = zamowienie({ sklep: kanal });
  zamowienie({ sklep: kanal, zrodloId: 'nowsze', numer: 'NIEPOWIAZANE-ZAMOWIENIE' });
  db.prepare(
    `INSERT INTO pozycje (zamowienie_id, nazwa, sku, ilosc, cena_brutto, brutto_linii)
     VALUES (?, 'Abażur lniany 30 cm', 'AB-LEN', 2, '39.90', '79.80')`,
  ).run(id);
  zsynchronizujWplateSklepu(db, id, { oplacone_at: data, kwota: '79.80' });
  db.prepare(
    `INSERT INTO przesylki (zamowienie_id, kurier, status, numer_listu, status_kuriera, status_kuriera_at, utworzona_at)
     VALUES (?, 'dpd', 'nadana', ?, 'Doręczona', ?, ?)`,
  ).run(id, numerListu, data, data);

  const rozmowa = { ...watek('biezaca', kanal), zamowienieId: String(id) };
  const html = await renderuj(rozmowa);
  expect(html).toContain('Pola Ćma');
  expect(html).toContain('Zamówienie OMS-LAMPA');
  expect(html).not.toContain('NIEPOWIAZANE-ZAMOWIENIE');
  expect(html).toContain('Wysłane');
  expect(html).toContain('Opłacone');
  expect(html).toContain('79,80 zł');
  expect(html).toContain('Abażur lniany 30 cm');
  expect(html).toContain('2 szt.');
  expect(html).toContain('39,90 zł');
  expect(html).toContain('DPD');
  expect(html).toContain(numerListu);
  expect(html).toContain('class="oś"');
  expect(html).toContain('Doręczona');
  expect(html).toMatch(/data-wstaw="https:[^"]+PACZKA-ABAZUR"/);
  expect.soft(html).toContain('aria-label="Wstaw link śledzenia do odpowiedzi"');
  db.prepare(
    "INSERT INTO faktury (zamowienie_id, numer, allegro_wyslana_at, allegro_weryfikacja, utworzona_at) VALUES (?, 'FV-CMA', ?, 'ACCEPTED', ?)",
  ).run(id, data, data);
  const model = kontekstRozmowy(db, rozmowa);
  const faktura = await ejs.renderFile(widok, {
    ...model,
    adresPdfFaktury: '/faktura.pdf',
    nazwaPdfFaktury: 'Faktura_FV-CMA.pdf',
  });
  expect.soft(faktura.match(/class="wstaw"/g) ?? []).toHaveLength(7);
  for (const etykieta of [
    'imię klienta',
    'login',
    'numer zamówienia',
    'kwotę razem',
    'przewoźnika',
    'link śledzenia',
    'numer faktury',
  ]) {
    expect.soft(faktura).toContain(`aria-label="Wstaw ${etykieta} do odpowiedzi"`);
  }
  expect.soft(faktura).toContain('klient nie zaznaczył');
  expect.soft(faktura).toContain('FV-CMA');
  expect.soft(faktura).toContain('Wysłana do Allegro');
  expect.soft(faktura).not.toContain('Dołącz PDF faktury');
});

it('używa zamówienia wątku przy braku ID i ukrywa przycisk śledzenia paczki bez numeru', async () => {
  const id = zamowienie();
  db.prepare(
    `INSERT INTO przesylki (zamowienie_id, kurier, status, utworzona_at)
     VALUES (?, 'dpd', 'w_trakcie', ?)`,
  ).run(id, data);

  const html = await renderuj({ ...watek('biezaca'), zamowienieId: null });
  expect(html).toContain('Zamówienie OMS-LAMPA');
  expect(html).toContain('Jeszcze nie nadana');
  expect(html).not.toContain('aria-label="Wstaw link śledzenia do odpowiedzi"');
});

it('pokazuje pusty kontekst kupującego bez zamówień i bez innych rozmów', async () => {
  zamowienie({ sklep: 'test-inne' });
  const html = await renderuj(watek('biezaca'));
  expect(html).toContain('Brak zamówień tego kupującego');
  expect(html).toContain('To pierwsza rozmowa.');
  expect(html).toMatch(/<button[^>]+data-kontekst[^>]*>\s*Zamknij/);
});

it('pokazuje wyłącznie inne rozmowy i sprawy kupującego na tym samym koncie', async () => {
  const biezaca = watek('biezaca');
  watek('starsza');
  watek('obce-konto', 'test-inne');
  watek('obcy-login', konto, 'inny-kupujacy');
  const wszystkie = zrodla.zrodlaRozmow(db, { teraz: new Date(data) });
  vi.spyOn(zrodla, 'zrodlaRozmow').mockReturnValue([
    ...wszystkie,
    { ...biezaca, id: 'sprawa:abazur', rodzaj: 'reklamacja' },
  ]);
  const kontekst = kontekstRozmowy(db, biezaca);
  expect(kontekst.inneRozmowy.map(({ id }) => id)).not.toContain('biezaca');
  expect(kontekst.inneRozmowy.map(({ id }) => id)).not.toContain('obce-konto');
  expect(kontekst.inneRozmowy.map(({ id }) => id)).toEqual(['starsza', 'sprawa:abazur']);
  const html = await ejs.renderFile(widok, kontekst);
  expect(html).toContain('data-id="starsza"');
  expect(html).toContain('data-id="sprawa:abazur"');
});

it('rozpoznaje checkoutForm.id sprawy i ogranicza wyszukiwanie do jej konta', async () => {
  zamowienie({ sklep: 'test-inne', numer: 'OBCE-ZAMOWIENIE' });
  zamowienie();
  zamowienie({ zrodloId: 'nowsze', numer: 'NIEPOWIAZANE-ZAMOWIENIE' });
  const sprawa = { ...watek('biezaca'), id: 'sprawa:abazur', rodzaj: 'reklamacja', zamowienieId: checkout };

  const html = await renderuj(sprawa);
  expect(html).toContain('Zamówienie OMS-LAMPA');
  expect(html).not.toContain('OBCE-ZAMOWIENIE');
  expect(html).not.toContain('NIEPOWIAZANE-ZAMOWIENIE');
});

it('pokazuje lokalne dane oferty z ostatniej wiadomości', async () => {
  const id = zamowienie({ numer: 'ZAKUP-INNEGO-KLIENTA' });
  db.prepare('UPDATE zamowienia SET klient_json = NULL WHERE id = ?').run(id);
  db.prepare(
    `INSERT INTO pozycje (zamowienie_id, nazwa, ilosc, cena_brutto, oferta_id)
     VALUES (?, 'Abażur lniany 30 cm', 2, '39.90', 'oferta-abazur')`,
  ).run(id);
  const rozmowa = watek('pytanie');
  zapiszWiadomosci(db, konto, rozmowa.id, [
    { id: 'nowsza', createdAt: data, relatesTo: { offer: { id: 'oferta-abazur' } } },
    { id: 'starsza', createdAt: '2026-02-01T09:00:00Z', relatesTo: { offer: { id: 'oferta-nieznana' } } },
  ]);
  const html = await renderuj(rozmowa);
  expect(html).toContain('Oferta, o którą pyta');
  expect(html).toContain('Abażur lniany 30 cm');
  expect(html).toContain('39,90 zł');

  zapiszWiadomosci(db, konto, rozmowa.id, [{ id: 'kolejna', createdAt: '2026-02-01T11:00:00Z' }]);
  expect(kontekstRozmowy(db, rozmowa).oferta).toBeNull();
});
