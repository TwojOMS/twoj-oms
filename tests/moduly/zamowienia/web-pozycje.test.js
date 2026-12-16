// Pozycje na karcie zamówienia: edycja, VAT, kwoty i odnośniki do produktów.
import { describe, it, expect, beforeEach } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import {
  zapiszZamowienie,
  pobierzZamowienie,
  dodajPozycjeReczna,
  zapiszNadpisaniaPozycji,
} from '../../../src/oms/db/zamowienia.js';
import { parsujNowaPozycje } from '../../../src/domena/pozycje-reczne.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { zapiszStawkeDomyslna } from '../../../src/moduly/faktury/db/stawka-vat.js';

// ⚠️ `sklepy` NIE JEST TU OZDOBA. Odnosnik do produktu powstaje wylacznie wtedy, gdy trasa
// zna `baseUrl` kanalu — bez tego KAZDY test „nie ma odnosnika" przechodzilby za darmo,
// takze na kodzie, ktory odnosniki rozdaje bledom. Zlapane przez test graniczny.
const config = {
  auth: { user: 'adam', pass: 'x' },
  sklepy: {
    pro: { baseUrl: 'https://pro.swietlik.example.test' },
    swietlik: { baseUrl: 'https://swietlik.example.test' },
  },
};
const naglowek = { authorization: 'Basic ' + Buffer.from('adam:x').toString('base64'), origin: 'http://localhost' };
const poller = { stan: () => ({ ostatni_przebieg_at: '2026-07-29T12:00:00', ostatni_blad: null }) };

const zmapowane = (nad = {}) => ({
  zrodlo_id: 1301,
  numer: '1301',
  klient: { first_name: 'Jan', email: 'j@k.pl' },
  dostawa: { city: 'Warszawa' },
  metoda_wysylki: 'dpd',
  kwota_pobrania: null,
  chce_fakture: 0,
  nip: null,
  kwota_brutto: '212.90',
  koszt_dostawy_brutto: '89.90',
  koszt_dostawy_netto: '73.09',
  status_woo: 'processing',
  oplacone_at: null,
  anulowane: 0,
  utworzone_at: '2026-07-29T13:19:52',
  pozycje: [
    {
      zrodlo_id: 4321,
      nazwa: 'STOP',
      sku: 'PRO-STOP-001',
      ilosc: 2,
      cena_brutto: '61.50',
      cena_netto: '50.00',
      brutto_linii: '123.00',
      netto_linii: '100.00',
      vat: null,
    },
  ],
  ...nad,
});

let db, app;
beforeEach(async () => {
  db = openOmsDb(':memory:');
  app = buildOmsServer({ db, config, poller });
  await app.ready();
});

// Liczniki AUTOINCREMENT roznych tabel zbiegaja sie w swiezej bazie,
// wiec bez wypelniaczy `id` zamowienia rownaloby sie `id` pozycji i pomylka argumentu
// w trasie przeszlaby niezauwazona.
function zamowienieZRozjechanymiLicznikami(nad = {}) {
  for (let i = 0; i < 4; i += 1) zapiszZamowienie(db, 'pro', zmapowane({ zrodlo_id: 9000 + i, numer: `900${i}` }), {});
  return zapiszZamowienie(db, 'pro', zmapowane(nad), {});
}

const log = (id) => db.prepare('SELECT * FROM log WHERE zamowienie_id = ? ORDER BY id').all(id);
const karta = (id, query = '') => app.inject({ method: 'GET', url: `/zamowienia/${id}${query}`, headers: naglowek });
const wyslij = (url, payload) => app.inject({ method: 'POST', url, headers: naglowek, payload });

const kluczReczna = (id) => pobierzZamowienie(db, id).pozycje.find((p) => p.reczna).klucz;

describe('tabela pozycji na karcie', () => {
  it('podgląd pozycji nie ma wiersza „Razem” — sumę niesie podsumowanie pod tabelą', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    const r = await karta(id);
    const tabela = r.body.slice(r.body.indexOf('id="pozycje"'));
    const koniecTabeli = tabela.indexOf('</table>');
    expect(tabela.slice(0, koniecTabeli)).not.toContain('wiersz-razem');
    expect(tabela.slice(0, koniecTabeli)).not.toContain('Razem');
    expect(tabela).toMatch(/data-pv-brutto>212,90</u);
  });

  it('błąd podsumowania VAT: wiersz „Razem” zostaje ostatnim wierszem tabeli', async () => {
    const innyProgram = buildOmsServer({
      db,
      config,
      poller,
      nadpisania: { 'faktury.infakt': { opis: { regulaVat: 'odSumy' } } },
    });
    await innyProgram.ready();
    try {
      const id = zamowienieZRozjechanymiLicznikami();
      const r = await innyProgram.inject({ method: 'GET', url: `/zamowienia/${id}`, headers: naglowek });
      expect(r.statusCode).toBe(200);
      const tabela = r.body.slice(r.body.indexOf('id="pozycje"'));
      const koniecTabeli = tabela.indexOf('</table>');
      // Cały atrybut, nie sama nazwa klasy: EJS escapuje cudzysłowy w `<%= %>`.
      const znacznik = '<tr class="wiersz-razem">';
      const wiersz = tabela.indexOf(znacznik);
      expect(wiersz).toBeGreaterThan(-1);
      expect(wiersz).toBeLessThan(koniecTabeli);
      const zaWierszem = tabela.slice(wiersz + znacznik.length, koniecTabeli);
      expect(zaWierszem).not.toContain('<tr');
      expect(zaWierszem).toContain('212,90 zł');
    } finally {
      await innyProgram.close();
    }
  });

  // Kolumna „Lp." znikla z tabeli (numer porzadkowy nie niesie przy
  // pakowaniu nic, czego nie widac z kolejnosci wierszy), wiec zostaje sedno testu: wysylka
  // jest PELNOPRAWNYM wierszem z wlasna iloscia 1, a nie wierszem myslnikow.
  it('wiersz wysyłki ma ilość 1, a nie myślniki', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    const r = await karta(id);
    // Szukamy w TABELI POZYCJI, nie w calej stronie: belka faktow na gorze karty tez ma
    // slowo „Wysyłka" jako etykiete pola, wiec indexOf po calym HTML-u trafialby w nia.
    const tabela = r.body.slice(r.body.indexOf('id="pozycje"'));
    const wysylka = tabela.slice(tabela.lastIndexOf('<tr', tabela.indexOf('Wysyłka')));
    const wiersz = wysylka.slice(0, wysylka.indexOf('</tr>'));
    expect(wiersz).toMatch(/1×/);
    expect(wiersz).not.toContain('—');
  });

  it('ostrzeżenie o rozjeździe zostaje i jest czytelne pod tabelą', async () => {
    const id = zamowienieZRozjechanymiLicznikami({ kwota_brutto: '999.99' });
    const r = await karta(id);
    expect(r.body).toContain('NIE ZGADZA SIĘ');
    expect(r.body).toContain('999.99');
  });

  it('bez rozjazdu nie ma ostrzeżenia', async () => {
    const r = await karta(zamowienieZRozjechanymiLicznikami());
    expect(r.body).not.toContain('NIE ZGADZA SIĘ');
  });
});

describe('dopisywanie pozycji', () => {
  it('formularz tabeli jest w trybie edycji pozycji, z wymaganą nazwą, ilością i ceną', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    const r = await karta(id, '?edytuj=pozycje');
    expect(r.body).toContain(`action="/zamowienia/${id}/pozycje/zapisz"`);
    expect(r.body).toContain('+ Dodaj wiersz');
    expect(r.body).toMatch(/name="nazwa"[^>]*required/u);
    expect(r.body).toContain('name="ilosc" value="1" required');
    expect(r.body).toMatch(/name="cena_brutto"[^>]*required/u);
  });

  it('dopisana pozycja pojawia się w tabeli, oznaczona jako ręczna, i wchodzi do sumy', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    const r = await wyslij(`/zamowienia/${id}/pozycje`, { nazwa: 'Dodatkowy klosz', ilosc: '1', cena_brutto: '80,00' });
    expect(r.statusCode).toBe(302);

    const karta1 = await karta(id);
    expect(karta1.body).toContain('Dodatkowy klosz');
    expect(karta1.body).toContain('dopisana ręcznie');
    // Suma: 123,00 + 80,00 + 89,90 = 292,90 — i tyle samo wynosi kwota oczekiwana,
    // więc ostrzeżenia o rozjeździe NIE MA.
    expect(karta1.body).toContain('292.90');
    expect(karta1.body).not.toContain('NIE ZGADZA SIĘ');
  });

  it('dopisanie pozycji trafia do logu jako decyzja człowieka, z kwotą', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    await wyslij(`/zamowienia/${id}/pozycje`, { nazwa: 'Dodatkowy klosz', ilosc: '2', cena_brutto: '40.00' });
    const wpis = log(id).at(-1);
    expect(wpis.akcja).toBe('pozycja.dodana');
    expect(wpis.wynik).toMatch(/Ręcznie \(adam\)/);
    expect(wpis.wynik).toContain('Dodatkowy klosz');
    expect(wpis.wynik).toContain('80.00');
  });

  it('przecinek dziesiętny w cenie jest przyjmowany', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    await wyslij(`/zamowienia/${id}/pozycje`, { nazwa: 'X', ilosc: '1', cena_brutto: '80,50' });
    expect(pobierzZamowienie(db, id).pozycje.at(-1).cena_brutto).toBe('80.50');
  });

  it('pusta nazwa → 400 z wyjaśnieniem, nic nie zapisane', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    const r = await wyslij(`/zamowienia/${id}/pozycje`, { nazwa: '', ilosc: '1', cena_brutto: '80.00' });
    expect(r.statusCode).toBe(400);
    expect(r.body).toMatch(/nazwę/i);
    expect(pobierzZamowienie(db, id).pozycje).toHaveLength(1);
  });

  it('ilość zero → 400, nic nie zapisane', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    const r = await wyslij(`/zamowienia/${id}/pozycje`, { nazwa: 'X', ilosc: '0', cena_brutto: '80.00' });
    expect(r.statusCode).toBe(400);
    expect(pobierzZamowienie(db, id).pozycje).toHaveLength(1);
  });

  it('cena zero → 400, nic nie zapisane', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    const r = await wyslij(`/zamowienia/${id}/pozycje`, { nazwa: 'X', ilosc: '1', cena_brutto: '0' });
    expect(r.statusCode).toBe(400);
    expect(pobierzZamowienie(db, id).pozycje).toHaveLength(1);
  });

  it('nieistniejące zamówienie → 404', async () => {
    const r = await wyslij('/zamowienia/99999/pozycje', { nazwa: 'X', ilosc: '1', cena_brutto: '1.00' });
    expect(r.statusCode).toBe(404);
  });
});

// ⚠️ kwota ze sklepu nie rosnie, wiec doplata JEST WIDOCZNA
// jako niedoplata — panel nie przestaje pokazywac, ze klient jest nam winien pieniadze.
describe('dopisana pozycja a saldo wpłat', () => {
  it('zamówienie opłacone w sklepie + dopisana pozycja = widoczna NIEDOPŁATA', async () => {
    const id = zamowienieZRozjechanymiLicznikami({ oplacone_at: '2026-07-29T14:00:00' });
    // G9a2: nowa plakietka zastępuje NIEDOPŁATĘ; pasek spraw używa innego napisu.
    expect((await karta(id)).body).not.toContain('>Nieopłacone<');

    await wyslij(`/zamowienia/${id}/pozycje`, { nazwa: 'Dopłata', ilosc: '1', cena_brutto: '80.00' });

    const r = await karta(id);
    // G9a2: dopisana pozycja zmienia plakietkę płatności na Nieopłacone.
    expect(r.body).toContain('>Nieopłacone<');
    // G9a2: podpisane saldo z przecinkiem zastępuje tekst „brakuje”.
    expect(r.body).toMatch(/Saldo[\s\S]*-80,00 zł/);
  });

  it('kwota zamówienia w sklepie zostaje nietknięta w bazie', async () => {
    const id = zamowienieZRozjechanymiLicznikami({ oplacone_at: '2026-07-29T14:00:00' });
    await wyslij(`/zamowienia/${id}/pozycje`, { nazwa: 'Dopłata', ilosc: '1', cena_brutto: '80.00' });
    expect(db.prepare('SELECT kwota_brutto FROM zamowienia WHERE id = ?').get(id).kwota_brutto).toBe('212.90');
    expect(db.prepare("SELECT kwota FROM platnosci WHERE zamowienie_id = ? AND zrodlo = 'sklep'").get(id).kwota).toBe(
      '212.90',
    );
  });
});

// Lista jest ekranem, na ktory operator patrzy pierwszy — kwota sklepowa przy zamowieniu
// z doplata znaczylaby, ze panel zanizza tu dlug klienta w miejscu najlatwiejszym do przeoczenia.
describe('kwota na liście zamówień', () => {
  const lista = () => app.inject({ method: 'GET', url: '/?wszystkie=1', headers: naglowek });

  it('bez dopisków pokazuje kwotę ze sklepu, bez dopowiedzeń', async () => {
    zamowienieZRozjechanymiLicznikami();
    const r = await lista();
    expect(r.body).toContain('212.90 zł');
    expect(r.body).not.toContain('w sklepie:');
  });

  it('z dopisaną pozycją pokazuje kwotę OCZEKIWANĄ i mówi wprost, ile jest w sklepie', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    await wyslij(`/zamowienia/${id}/pozycje`, { nazwa: 'Dopłata', ilosc: '1', cena_brutto: '80.00' });
    const r = await lista();
    expect(r.body).toContain('292.90 zł');
    expect(r.body).toContain('w sklepie: 212.90 zł');
  });

  it('uszkodzona kwota nie wywala listy — spada do wartości ze sklepu', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    db.prepare('UPDATE zamowienia SET kwota_brutto = ? WHERE id = ?').run('', id);
    const r = await lista();
    expect(r.statusCode).toBe(200);
  });
});

describe('edycja pozycji', () => {
  // JEDEN odnośnik „Edytuj" otwiera CAŁY panel, a nie osobny
  // formularz przy każdym wierszu. W trybie edycji każda pozycja — sklepowa i ręczna —
  // ma własne pola, i to jest tu sedno.
  it('jedno „Edytuj" otwiera pola przy KAŻDEJ pozycji — sklepowej i ręcznej', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    dodajPozycjeReczna(db, id, parsujNowaPozycje({ nazwa: 'Dopłata', ilosc: '1', cena_brutto: '80.00' }));
    expect((await karta(id)).body).toContain('?edytuj=pozycje');
    const r = await karta(id, '?edytuj=pozycje');
    expect(r.body).toContain('value="s4321"');
    expect(r.body).toContain(`value="${kluczReczna(id)}"`);
  });

  // ⚠️ ZAPIS HURTEM NIE MA PRAWA SKASOWAC NADPISANIA POZYCJI, KTOREJ NIE BYLO W FORMULARZU.
  // Realny przypadek: sklep usunal pozycje z zamowienia, a jej poprawka dalej lezy w bazie
  // (ustawNadpisaniePozycji CELOWO nie kasuje kluczy osieroconych — nadpisanie samo niczego
  // nie robi, dopoki nie ma do czego przylgnac, a pozycja moze wrocic przy nastepnej
  // synchronizacji). Gdyby zapis budowal mape OD ZERA, jedno klikniecie „Zapisz pozycje"
  // kasowaloby po cichu uzgodnione z klientem ceny innych wierszy.
  it('zapis hurtem zachowuje nadpisanie pozycji spoza formularza', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    // Poprawka pozycji, ktorej w zamowieniu (i w formularzu) juz nie ma.
    db.prepare('UPDATE zamowienia SET pozycje_reczne_json = ? WHERE id = ?').run(
      JSON.stringify({ s9999: { ilosc: 7 } }),
      id,
    );

    const r = await wyslij(`/zamowienia/${id}/pozycje/zapisz`, {
      klucz: 's4321',
      nazwa: 'STOP',
      ilosc: '3',
      cena_brutto: '61.50',
    });
    expect(r.statusCode).toBe(302);

    const mapa = JSON.parse(
      db.prepare('SELECT pozycje_reczne_json FROM zamowienia WHERE id = ?').get(id).pozycje_reczne_json,
    );
    expect(mapa).toEqual({ s9999: { ilosc: 7 }, s4321: { ilosc: 3 } });
  });

  it('pola edycji pokazują się WYŁĄCZNIE po kliknięciu „Edytuj"', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    // Karta jest domyślnie TYLKO DO ODCZYTU — ani jednego pola formularza pozycji.
    expect((await karta(id)).body).not.toContain('Zapisz pozycje');
    const r = await karta(id, '?edytuj=pozycje');
    expect(r.body).toContain('Zapisz pozycje');
    expect(r.body).toContain(`action="/zamowienia/${id}/pozycje/zapisz"`);
  });

  it('edycja pozycji SKLEPOWEJ zapisuje nadpisanie, nie rusza wiersza ze sklepu', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    const r = await wyslij(`/zamowienia/${id}/pozycje/zapisz`, {
      klucz: 's4321',
      nazwa: 'STOP',
      ilosc: '3',
      cena_brutto: '61.50',
    });
    expect(r.statusCode).toBe(302);

    // Wiersz w bazie DALEJ ma wartości ze sklepu...
    expect(db.prepare("SELECT ilosc FROM pozycje WHERE zamowienie_id = ? AND zrodlo = 'sklep'").get(id).ilosc).toBe(2);
    // ...a nadpisanie leży obok, POLOWO: wyłącznie ilość.
    expect(
      JSON.parse(db.prepare('SELECT pozycje_reczne_json FROM zamowienia WHERE id = ?').get(id).pozycje_reczne_json),
    ).toEqual({ s4321: { ilosc: 3 } });
    // Karta pokazuje wartość efektywną i oznaczenie.
    expect((await karta(id)).body).toContain('zmienione ręcznie: ilosc');
  });

  // Wartość efektywna musi być tym, co widzi WSZYSTKO — także suma pod tabelą i ostrzeżenie
  // o rozjeździe. Suma licząca dalej wartości ze sklepu rozjechałaby się z kwotą oczekiwaną
  // i panel krzyczałby o rozjeździe przy każdej poprawionej pozycji.
  it('suma w tabeli idzie za wartością POPRAWIONĄ, bez fałszywego ostrzeżenia o rozjeździe', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    await wyslij(`/zamowienia/${id}/pozycje/zapisz`, {
      klucz: 's4321',
      nazwa: 'STOP',
      ilosc: '3',
      cena_brutto: '61.50',
    });

    const r = await karta(id);
    // 3 × 61,50 = 184,50 w linii; razem z wysyłką 89,90 → 274,40.
    expect(r.body).toContain('184,50 zł');
    expect(r.body).toContain('274,40 zł');
    expect(r.body).not.toContain('NIE ZGADZA SIĘ');
  });

  // ⚠️ NADPISANIE JEST POLOWE — i to jest jedyny powód, dla którego edycja pozycji sklepowej
  // w ogóle ma prawo istnieć. Gdyby zapisywała cały wiersz, poprawka ceny w sklepie nigdy
  // by już nie doszła, a panel pokazywałby dane tym starsze, im dawniej ktoś kliknął „zapisz".
  it('po zmianie SAMEJ ilości przez formularz zmiana ceny w sklepie DALEJ dochodzi', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    await wyslij(`/zamowienia/${id}/pozycje/zapisz`, {
      klucz: 's4321',
      nazwa: 'STOP',
      ilosc: '3',
      cena_brutto: '61.50',
    });

    // Sklep podnosi cenę: 2 szt. po 70,00 zł brutto. To robi zwykła synchronizacja.
    zapiszZamowienie(
      db,
      'pro',
      zmapowane({
        kwota_brutto: '229.90',
        pozycje: [
          {
            zrodlo_id: 4321,
            nazwa: 'STOP',
            sku: 'PRO-STOP-001',
            ilosc: 2,
            cena_brutto: '70.00',
            cena_netto: '56.91',
            brutto_linii: '140.00',
            netto_linii: '113.82',
            vat: null,
          },
        ],
      }),
      {},
    );

    const p = pobierzZamowienie(db, id).pozycje[0];
    expect(p.cena_brutto).toBe('70.00');
    expect(p.ilosc).toBe(3);
    expect(p.brutto_linii).toBe('210.00');
  });

  it('edycja pozycji RĘCZNEJ zmienia wiersz wprost', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    dodajPozycjeReczna(db, id, parsujNowaPozycje({ nazwa: 'Dopłata', ilosc: '1', cena_brutto: '80.00' }));
    const klucz = kluczReczna(id);

    await wyslij(`/zamowienia/${id}/pozycje/zapisz`, {
      klucz: `${klucz}`,
      nazwa: 'Dopłata x2',
      ilosc: '2',
      cena_brutto: '80,00',
    });

    const p = pobierzZamowienie(db, id).pozycje.find((w) => w.reczna);
    expect(p).toMatchObject({ nazwa: 'Dopłata x2', ilosc: 2, brutto_linii: '160.00' });
    expect(
      db.prepare('SELECT pozycje_reczne_json FROM zamowienia WHERE id = ?').get(id).pozycje_reczne_json,
    ).toBeNull();
  });

  it('edycja pozycji ręcznej NIE gubi SKU', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    dodajPozycjeReczna(db, id, parsujNowaPozycje({ nazwa: 'Dopłata', sku: 'X-1', ilosc: '1', cena_brutto: '80.00' }));
    const klucz = kluczReczna(id);
    await wyslij(`/zamowienia/${id}/pozycje/zapisz`, {
      klucz: `${klucz}`,
      nazwa: 'Dopłata',
      ilosc: '2',
      cena_brutto: '80.00',
    });
    expect(pobierzZamowienie(db, id).pozycje.find((w) => w.reczna).sku).toBe('X-1');
  });

  it('edycja idzie do logu jako decyzja człowieka', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    await wyslij(`/zamowienia/${id}/pozycje/zapisz`, {
      klucz: 's4321',
      nazwa: 'STOP',
      ilosc: '3',
      cena_brutto: '61.50',
    });
    const wpis = log(id).at(-1);
    expect(wpis.akcja).toBe('pozycje.zapisz');
    expect(wpis.wynik).toMatch(/Ręcznie \(adam\)/);
    expect(wpis.wynik).toContain('STOP'); // log hurtu wymienia POZYCJE, nie nazwy pol
  });

  it('błędna wartość → 400 z wyjaśnieniem, nadpisanie nie powstaje', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    const r = await wyslij(`/zamowienia/${id}/pozycje/zapisz`, {
      klucz: 's4321',
      nazwa: 'STOP',
      ilosc: '1,5',
      cena_brutto: '61.50',
    });
    expect(r.statusCode).toBe(400);
    expect(r.body).toMatch(/całkowit/i);
    expect(
      db.prepare('SELECT pozycje_reczne_json FROM zamowienia WHERE id = ?').get(id).pozycje_reczne_json,
    ).toBeNull();
  });

  // ZMIANA ŚWIADOMA: przy zapisie hurtem obcy klucz jest POMIJANY, a nie odrzucany całym
  // żądaniem — poller przenumerowuje pozycje co dwie minuty, więc formularz otwarty przed
  // synchronizacją potrafi celować w wiersz, którego już nie ma. Reszta wierszy ma się
  // zapisać; odmowa całości kasowałaby pracę operatora z powodu, na który nie ma wpływu.
  it('nieznany klucz pozycji jest POMIJANY, nic nie zapisane', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    const r = await wyslij(`/zamowienia/${id}/pozycje/zapisz`, {
      klucz: 's9999',
      nazwa: 'X',
      ilosc: '1',
      cena_brutto: '1.00',
    });
    expect(r.statusCode).toBe(302);
    expect(
      db.prepare('SELECT pozycje_reczne_json FROM zamowienia WHERE id = ?').get(id).pozycje_reczne_json,
    ).toBeNull();
  });
});

describe('„Przywróć ze sklepu" przy pozycji', () => {
  it('przycisk pokazuje się WYŁĄCZNIE przy pozycji z nadpisaniem', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    expect((await karta(id, '?edytuj=pozycje')).body).not.toContain('Przywróć ze sklepu');
    zapiszNadpisaniaPozycji(db, id, { s4321: { ilosc: 3 } });
    expect((await karta(id, '?edytuj=pozycje')).body).toContain('Przywróć ze sklepu');
  });

  it('kasuje nadpisanie tej pozycji i wraca do wartości ze sklepu', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    zapiszNadpisaniaPozycji(db, id, { s4321: { ilosc: 3, cena_brutto: '70.00' } });

    const r = await wyslij(`/zamowienia/${id}/pozycje/s4321/przywroc`, {});
    expect(r.statusCode).toBe(302);

    const p = pobierzZamowienie(db, id).pozycje[0];
    expect(p).toMatchObject({ ilosc: 2, cena_brutto: '61.50', brutto_linii: '123.00' });
    expect(p.polaZmienione).toEqual([]);
    expect(
      db.prepare('SELECT pozycje_reczne_json FROM zamowienia WHERE id = ?').get(id).pozycje_reczne_json,
    ).toBeNull();
  });

  it('przywrócenie idzie do logu jako decyzja człowieka', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    zapiszNadpisaniaPozycji(db, id, { s4321: { ilosc: 3 } });
    await wyslij(`/zamowienia/${id}/pozycje/s4321/przywroc`, {});
    const wpis = log(id).at(-1);
    expect(wpis.akcja).toBe('pozycja.przywroc');
    expect(wpis.wynik).toMatch(/Ręcznie \(adam\)/);
  });

  it('przy pozycji ręcznej nie ma czego przywracać → 400 z wyjaśnieniem', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    dodajPozycjeReczna(db, id, parsujNowaPozycje({ nazwa: 'Dopłata', ilosc: '1', cena_brutto: '80.00' }));
    const r = await wyslij(`/zamowienia/${id}/pozycje/${kluczReczna(id)}/przywroc`, {});
    expect(r.statusCode).toBe(400);
    expect(r.body).toMatch(/sklep o niej nie wie/i);
    // Odmowa wraca jako karta z pozycjami w edycji i paskiem w sekcji pozycji, nie goły tekst.
    const sekcja = r.body.match(/<section class="panel panel--edycja" id="pozycje">[\s\S]*?<\/section>/)?.[0] ?? '';
    expect(sekcja).toMatch(
      /<p class="pasek-blokada" id="blad-dane-pozycje">Nie udało się zapisać pozycji: [^<]*sklep o niej nie wie/i,
    );
    expect(sekcja).toContain('/pozycje/zapisz');
    expect(r.body.match(/id="blad-dane-/g)).toHaveLength(1);
  });
});

describe('usunięcie pozycji ręcznej', () => {
  // „×” stoi przy każdej pozycji, także sklepowej, i wysyła tabelę z name="usun".
  it('„×" jest przy pozycji sklepowej i przy dopisanej ręcznie (name="usun")', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    expect((await karta(id, '?edytuj=pozycje')).body).toMatch(/name="usun" value="s[^"]*"/);
    dodajPozycjeReczna(db, id, parsujNowaPozycje({ nazwa: 'Dopłata', ilosc: '1', cena_brutto: '80.00' }));
    expect((await karta(id, '?edytuj=pozycje')).body).toContain(`name="usun" value="${kluczReczna(id)}"`);
  });

  it('usuwa pozycję i cofa niedopłatę, którą wprowadziła', async () => {
    const id = zamowienieZRozjechanymiLicznikami({ oplacone_at: '2026-07-29T14:00:00' });
    await wyslij(`/zamowienia/${id}/pozycje`, { nazwa: 'Pomyłka', ilosc: '1', cena_brutto: '80.00' });
    const klucz = kluczReczna(id);
    // G9a2: stan po dopisaniu pozycji pokazuje nowa plakietka płatności.
    expect((await karta(id)).body).toContain('>Nieopłacone<');

    const r = await wyslij(`/zamowienia/${id}/pozycje/${klucz}/usun`, {});
    expect(r.statusCode).toBe(303);

    expect(pobierzZamowienie(db, id).pozycje).toHaveLength(1);
    // G9a2: usunięcie dopłaty usuwa stan Nieopłacone z plakietki.
    expect((await karta(id)).body).not.toContain('>Nieopłacone<');
  });

  it('usunięcie trafia do logu jako decyzja człowieka, z nazwą i kwotą', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    await wyslij(`/zamowienia/${id}/pozycje`, { nazwa: 'Pomyłka', ilosc: '1', cena_brutto: '80.00' });
    const klucz = kluczReczna(id);
    await wyslij(`/zamowienia/${id}/pozycje/${klucz}/usun`, {});
    const wpis = log(id).at(-1);
    expect(wpis.akcja).toBe('pozycja.usunieta');
    expect(wpis.wynik).toMatch(/Ręcznie \(adam\)/);
    expect(wpis.wynik).toContain('Pomyłka');
    expect(wpis.wynik).toContain('80.00');
  });

  it('pozycja ze sklepu → znacznik, karta bez niej, przywróć ją oddaje', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    dodajPozycjeReczna(db, id, parsujNowaPozycje({ nazwa: 'Druga', ilosc: '1', cena_brutto: '10.00' }));
    const r = await wyslij(`/zamowienia/${id}/pozycje/s4321/usun`, {});
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`/zamowienia/${id}?edytuj=pozycje#pozycje`);
    expect(pobierzZamowienie(db, id).pozycje).toHaveLength(1);
    expect(pobierzZamowienie(db, id).pozycje_usuniete[0].klucz).toBe('s4321');
    expect((await karta(id)).body).not.toContain('PRO-STOP-001');
    const przywroc = await wyslij(`/zamowienia/${id}/pozycje/s4321/przywroc`, {});
    expect(przywroc.statusCode).toBe(303);
    expect(pobierzZamowienie(db, id).pozycje).toHaveLength(2);
    expect(pobierzZamowienie(db, id).pozycje_reczne_json).toBeNull();
  });
});

// Ochrona przed CSRF obowiazuje tak samo, jak wszedzie indziej w panelu.
describe('ochrona przed CSRF', () => {
  it('POST bez nagłówka Origin jest odrzucany', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    const r = await app.inject({
      method: 'POST',
      url: `/zamowienia/${id}/pozycje`,
      headers: { authorization: naglowek.authorization },
      payload: { nazwa: 'X', ilosc: '1', cena_brutto: '1.00' },
    });
    expect(r.statusCode).toBe(403);
    expect(pobierzZamowienie(db, id).pozycje).toHaveLength(1);
  });
});

// ⚠️ TA SAMA USTERKA, CO PRZY DARMOWEJ DOSTAWIE — druga jej twarz. Formularz
// „Zapisz pozycje" odsyla WSZYSTKIE wiersze, wiec pozycja wyceniona przez sklep na 0 zl
// (probka, gratis z promocji) niosla `0.00` i bezwarunkowa odmowa parsera wywracala zapis
// CALEGO zamowienia — razem z pozycjami, ktore operator faktycznie poprawil.
describe('pozycja ze sklepu za 0 zł nie blokuje zapisu', () => {
  const zGratisem = () =>
    zamowienieZRozjechanymiLicznikami({
      pozycje: [
        {
          zrodlo_id: 4321,
          nazwa: 'STOP',
          sku: 'PRO-STOP-001',
          ilosc: 2,
          cena_brutto: '61.50',
          cena_netto: '50.00',
          brutto_linii: '123.00',
          netto_linii: '100.00',
          vat: null,
        },
        {
          zrodlo_id: 4322,
          nazwa: 'Próbka gratis',
          sku: 'PRO-GRATIS',
          ilosc: 1,
          cena_brutto: '0.00',
          cena_netto: '0.00',
          brutto_linii: '0.00',
          netto_linii: '0.00',
          vat: null,
        },
      ],
    });

  it('poprawka płatnej pozycji przechodzi, choć obok jedzie wiersz za 0 zł', async () => {
    const id = zGratisem();
    const r = await wyslij(`/zamowienia/${id}/pozycje/zapisz`, {
      klucz: ['s4321', 's4322'],
      nazwa: ['STOP', 'Próbka gratis'],
      ilosc: ['3', '1'],
      cena_brutto: ['61.50', '0.00'],
    });
    expect(r.statusCode).toBe(302);

    // Gratis zostaje bez nadpisania — zero rowne sklepowi to brak zmiany, nie decyzja.
    const mapa = JSON.parse(
      db.prepare('SELECT pozycje_reczne_json FROM zamowienia WHERE id = ?').get(id).pozycje_reczne_json,
    );
    expect(mapa).toEqual({ s4321: { ilosc: 3 } });
  });

  it('wyzerowanie pozycji PLATNEJ dalej jest odmową', async () => {
    const id = zGratisem();
    const r = await wyslij(`/zamowienia/${id}/pozycje/zapisz`, {
      klucz: ['s4321', 's4322'],
      nazwa: ['STOP', 'Próbka gratis'],
      ilosc: ['2', '1'],
      cena_brutto: ['0.00', '0.00'],
    });
    expect(r.statusCode).toBe(400);
    expect(r.body).toMatch(/większa od zera/);
    expect(db.prepare('SELECT pozycje_reczne_json FROM zamowienia WHERE id = ?').get(id).pozycje_reczne_json).toBe(
      null,
    );
  });
});

// =====================================================================================
// ODNOSNIK DO PRODUKTU — TEST NA STYKU, bo dokladnie tam peklo.
//
// Regula „pozycja z oferty nie dostaje odnosnika" mieszkala w domenie i miala tam swoje
// testy — a mimo to kazda pozycja zamowienia z oferty prowadzila do ukrytego
// produktu-zaslepki. Powod: zmiana w SASIEDNIM module (domain/tabela-pozycji.js) zabrala
// regule jej jedyna przeslanke, wiec obie strony byly zielone, a styk miedzy nimi nie.
// Ten test patrzy na GOTOWA STRONE i dlatego lapie to, czego zaden test jednostkowy nie mial
// jak zobaczyc.
// =====================================================================================
describe('odnośnik do produktu na karcie', () => {
  const zOferty = (nad = {}) =>
    zmapowane({
      zrodlo_id: 28216,
      numer: '28216',
      kwota_brutto: '115.00',
      koszt_dostawy_brutto: '0.00',
      koszt_dostawy_netto: '0.00',
      pozycje: [
        {
          zrodlo_id: 9001,
          nazwa: 'lampa wisząca na zamówienie - klosz mleczny, mosiądz',
          sku: 'psm-zam-placeholder',
          ilosc: 2,
          cena_brutto: '48.00',
          cena_netto: '48.00',
          brutto_linii: '96.00',
          netto_linii: '96.00',
          vat: null,
          produkt_id: 28040,
        },
        {
          zrodlo_id: 9002,
          nazwa: 'wysyłka kurierem DPD',
          sku: 'psm-zam-placeholder',
          ilosc: 1,
          cena_brutto: '19.00',
          cena_netto: '19.00',
          brutto_linii: '19.00',
          netto_linii: '19.00',
          vat: null,
          produkt_id: 28040,
        },
      ],
      ...nad,
    });

  it('pozycja z oferty NIE prowadzi do ukrytego produktu-zaślepki', async () => {
    const id = zapiszZamowienie(db, 'swietlik', zOferty(), {});
    const body = (await karta(id)).body;
    expect(body).not.toContain('post_type=product&amp;p=28040');
    expect(body).not.toContain('post_type=product&p=28040');
  });

  it('SKU zaślepki nie pokazuje się, ani w odczycie, ani w edycji', async () => {
    const id = zapiszZamowienie(db, 'swietlik', zOferty(), {});
    expect((await karta(id)).body).not.toContain('psm-zam-placeholder');
    expect((await karta(id, '?edytuj=pozycje')).body).not.toContain('psm-zam-placeholder');
  });

  // GRANICA: zwykla pozycja sklepowa odnosnik dalej MA — bez tego test wyzej przechodzilby
  // takze wtedy, gdyby ktos skasowal odnosniki w ogole.
  it('zwykła pozycja sklepowa dalej ma odnośnik do produktu', async () => {
    const id = zapiszZamowienie(
      db,
      'pro',
      zmapowane({
        zrodlo_id: 7777,
        pozycje: [
          {
            zrodlo_id: 9003,
            nazwa: 'Kałamarz 30x45',
            sku: 'PRO-KAL-001',
            ilosc: 1,
            cena_brutto: '123.00',
            cena_netto: '100.00',
            brutto_linii: '123.00',
            netto_linii: '100.00',
            vat: null,
            produkt_id: 5150,
          },
        ],
      }),
      {},
    );
    expect((await karta(id)).body).toContain('p=5150');
  });
});

// Stawka VAT pozycji ręcznej dopisywanej i edytowanej na karcie.
describe('karta — stawka VAT pozycji ręcznej', () => {
  const stawkaReczna = (id) =>
    db.prepare("SELECT vat FROM pozycje WHERE zamowienie_id = ? AND zrodlo = 'reczna'").get(id)?.vat;

  it('„Dodaj pozycję” z vat 8 zapisuje 8; netto przelicza się stawką wiersza', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    const r = await wyslij(`/zamowienia/${id}/pozycje`, { nazwa: 'Album', ilosc: '1', cena_netto: '100', vat: '8' });
    expect(r.statusCode, r.body).toBeLessThan(400);
    expect(stawkaReczna(id)).toBe('8');
    expect(pobierzZamowienie(db, id).pozycje.find((p) => p.reczna).cena_brutto).toBe('108.00');
  });

  it('„Dodaj pozycję” bez pola vat → stawka domyślna z Ustawień (5)', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    zapiszStawkeDomyslna(db, '5');
    await wyslij(`/zamowienia/${id}/pozycje`, { nazwa: 'Album', ilosc: '1', cena_brutto: '10.50' });
    expect(stawkaReczna(id)).toBe('5');
  });

  it('nabywca z UE: netto 100 → brutto 100,00 (0% przy przeliczeniu)', async () => {
    const id = zamowienieZRozjechanymiLicznikami({ nip: 'DE123456789' });
    await wyslij(`/zamowienia/${id}/pozycje`, { nazwa: 'Album', ilosc: '1', cena_netto: '100', vat: '23' });
    expect(pobierzZamowienie(db, id).pozycje.find((p) => p.reczna).cena_brutto).toBe('100.00');
  });

  it('edycja zbiorcza bez pola vat NIE zmienia stawki pozycji ręcznej (8 zostaje 8)', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    dodajPozycjeReczna(db, id, parsujNowaPozycje({ nazwa: 'Album', ilosc: '1', cena_brutto: '10.80', vat: '8' }));
    const r = await wyslij(`/zamowienia/${id}/pozycje/zapisz`, {
      klucz: ['s4321', kluczReczna(id)],
      nazwa: ['STOP', 'Album'],
      ilosc: ['2', '2'],
      cena_brutto: ['61.50', '10.80'],
    });
    expect(r.statusCode, r.body).toBeLessThan(400);
    expect(stawkaReczna(id)).toBe('8');
  });
});

// Karta — kolumna „VAT”, podsumowanie netto/VAT/brutto, wybór stawki w „Dodaj pozycję” i w edycji.
describe('karta — kolumna VAT i podsumowanie', () => {
  const sekcjaPozycji = (html) => html.slice(html.indexOf('id="pozycje"'), html.indexOf('id="przesylka"'));

  it('tabela ma kolumnę „Stawka VAT” (po SKU i cenie netto, przed ceną brutto); wiersze pokazują stawkę', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    dodajPozycjeReczna(db, id, parsujNowaPozycje({ nazwa: 'Album', ilosc: '1', cena_brutto: '10.80', vat: '8' }));
    const s = sekcjaPozycji((await karta(id)).body);
    expect(s).toMatch(
      /<th>Nazwa<\/th><th class="kol-sku">SKU<\/th><th class="liczba">Cena netto<\/th><th class="liczba kol-vat">Stawka VAT<\/th><th class="liczba">Cena brutto<\/th>/u,
    );
    expect([...s.matchAll(/<td class="liczba kol-vat">([^<]*)<\/td>/gu)].map((m) => m[1].trim())).toEqual([
      '23%',
      '8%',
      '23%',
    ]);
  });

  it('pod tabelą: Razem netto · VAT · Razem brutto — liczby z reguły faktury', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    const s = sekcjaPozycji((await karta(id)).body);
    // 123,00 / 23% → 100,00; dostawa 89,90 / 23% → 73,09; razem 173,09 netto, 39,81 VAT, 212,90 brutto.
    expect(s).toMatch(/Razem netto<\/dt><dd><span data-pv-netto>173,09<\/span> zł/u);
    expect(s).toMatch(/<span data-pv-vat>39,81<\/span> zł/u);
    expect(s).toMatch(/Razem brutto[\s\S]*?<span data-pv-brutto>212,90<\/span> zł/u);
  });

  it('nabywca z UE: kolumna „0% — WDT”, VAT 0,00 zł', async () => {
    const id = zamowienieZRozjechanymiLicznikami({ nip: 'DE123456789' });
    const s = sekcjaPozycji((await karta(id)).body);
    expect(s).toContain('0% — WDT');
    expect(s).toMatch(/<span data-pv-vat>0,00<\/span> zł/u);
    expect(s).toMatch(/data-pv-wdt>0% — WDT/u);
  });

  it('„Dodaj pozycję”: lista stawek z zaznaczoną domyślną z Ustawień, między netto a brutto', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    zapiszStawkeDomyslna(db, '8');
    const r = await karta(id, '?edytuj=pozycje');
    const f =
      /<form method="post" action="\/zamowienia\/\d+\/pozycje\/zapisz" class="formularz-pozycji"[\s\S]*?<\/form>/u.exec(
        r.body,
      )?.[0] ?? '';
    expect(f).toMatch(/name="cena_netto"[\s\S]*name="vat"[\s\S]*name="cena_brutto"/u);
    expect(f).toMatch(/<option value="8" selected>/u);
  });

  it('edycja zbiorcza: stawka do wyboru przy pozycji ręcznej i zapis ją zmienia', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    dodajPozycjeReczna(db, id, parsujNowaPozycje({ nazwa: 'Album', ilosc: '1', cena_brutto: '10.80', vat: '8' }));
    const r = await karta(id, '?edytuj=pozycje');
    const f =
      /<form method="post" action="\/zamowienia\/\d+\/pozycje\/zapisz"[^>]*>[\s\S]*?<\/form>/u.exec(r.body)?.[0] ?? '';
    const istniejace = f.replace(/<tr data-wiersz-pozycji>[\s\S]*?<\/tr>/u, '');
    expect((istniejace.match(/<select[^>]*name="vat"/gu) ?? []).length).toBe(1);
    expect((istniejace.match(/name="vat"/gu) ?? []).length).toBe(3);
    const z = await wyslij(`/zamowienia/${id}/pozycje/zapisz`, {
      klucz: ['s4321', kluczReczna(id), 'wysylka'],
      nazwa: ['STOP', 'Album', 'Wysyłka'],
      ilosc: ['2', '1', '1'],
      cena_brutto: ['61.50', '10.80', '89.90'],
      vat: ['', '5', ''],
    });
    expect(z.statusCode, z.body).toBeLessThan(400);
    expect(db.prepare("SELECT vat FROM pozycje WHERE zamowienie_id = ? AND zrodlo = 'reczna'").get(id).vat).toBe('5');
  });
});

// Stara pozycja ręczna bez stawki (vat NULL = „domyślna w chwili faktury”) nie może dostać
// stawki zamrożonej przez samo „Zapisz pozycje” — lista ma opcję „domyślna (X%)” z pustą wartością.
describe('edycja zbiorcza — pozycja ręczna bez stawki zostaje bez stawki', () => {
  it('lista ma zaznaczoną „domyślna (23%)” z pustą wartością; zapis zostawia NULL', async () => {
    const id = zamowienieZRozjechanymiLicznikami();
    dodajPozycjeReczna(db, id, { nazwa: 'Stara dopłata', ilosc: 1, cena_brutto: '10.00', brutto_linii: '10.00' });
    const r = await karta(id, '?edytuj=pozycje');
    const f =
      /<form method="post" action="\/zamowienia\/\d+\/pozycje\/zapisz"[^>]*>[\s\S]*?<\/form>/u.exec(r.body)?.[0] ?? '';
    expect(f).toMatch(/<select[^>]*name="vat"[^>]*><option value="" selected>domyślna \(23%\)<\/option>/u);
    await wyslij(`/zamowienia/${id}/pozycje/zapisz`, {
      klucz: ['s4321', kluczReczna(id), 'wysylka'],
      nazwa: ['STOP', 'Stara dopłata', 'Wysyłka'],
      ilosc: ['2', '1', '1'],
      cena_brutto: ['61.50', '10.00', '89.90'],
      vat: ['', '', ''],
    });
    expect(db.prepare("SELECT vat FROM pozycje WHERE zamowienie_id = ? AND zrodlo = 'reczna'").get(id).vat).toBeNull();
  });
});
