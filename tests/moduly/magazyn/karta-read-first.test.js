// Karta produktu „read-first”: panele Dane karty, GPSR i Cennik dostaw domyślnie pokazują zwarty odczyt, a formularz
// otwiera dopiero „Edytuj”/„Zmień”. HTML z prawdziwej trasy GET /magazyn/:id; klienci Allegro to atrapy, dane zmyślone
// („Pracownia Półcień”, lampy).
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { utworzKarte } from '../../../src/oms/db/magazyn.js';
import { zapiszUstawieniaOfertKonta } from '../../../src/oms/db/oferty-kanalow.ts';
import { zalozKonto, ustawUprawnienia } from '../../../src/core/bezpieczenstwo/konta.js';
import { podpisz, NAZWA_CIASTECZKA_OMS } from '../../../src/core/bezpieczenstwo/sesja.js';
import { wczytajSekret } from '../../../src/core/bezpieczenstwo/sekret-sesji.js';

const KONTO = 'allegro_polcien';
const T0 = '2026-11-14T08:00:00.000Z';
const auth = {
  authorization: `Basic ${Buffer.from('operator:atrapa').toString('base64')}`,
  origin: 'http://localhost',
};

let db, app, nazwaKonta;

async function ekran(url, headers = auth) {
  const r = await app.inject({ method: 'GET', url, headers });
  expect(r.statusCode).toBe(200);
  return r.body;
}

/** Sekcja panelu po id (partiale paneli nie zagnieżdżają innych `<section>`). */
function sekcja(html, id) {
  const m = html.match(new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`));
  expect(m, `brak sekcji #${id}`).not.toBeNull();
  return m[0];
}

/** Część sekcji bez ukrytego ciała edycji (to, co człowiek widzi bez kliknięcia). */
function odczyt(s) {
  return s.replace(/<div[^>]*data-kp-edycja-cialo="[^"]+"[^>]*hidden[^>]*>[\s\S]*<\/form>\s*<\/div>/, '');
}

const POLA = /<(input|select|textarea)\b/;

function karta() {
  return utworzKarte(
    db,
    { nazwa: 'Abażur Półcień', sku: `ABZ-${Math.random().toString(36).slice(2, 8)}`, marka: 'Pracownia Półcień' },
    { at: T0 },
  );
}

function czytelnik() {
  zalozKonto(db, { login: 'admin', imie: 'Admin', haslo: 'test', rola: 'admin', admin: true });
  const user = zalozKonto(db, { login: 'czytelnik', imie: 'Czytelnik', haslo: 'test', rola: 'operator' });
  ustawUprawnienia(db, user, ['magazyn']);
  return {
    origin: 'http://localhost',
    cookie: `${NAZWA_CIASTECZKA_OMS}=${podpisz('czytelnik', wczytajSekret(db), Date.now(), 0)}`,
  };
}

async function uruchom(nazwa) {
  nazwaKonta = nazwa;
  db = openOmsDb(':memory:');
  const atrapa = { utworzOferte: vi.fn(), zmienOferte: vi.fn(), pobierzOferte: vi.fn() };
  app = buildOmsServer({
    db,
    config: { auth: { user: 'operator', pass: 'atrapa' } },
    magazyn: { stan: () => ({ trwa: false, kanaly: [] }) },
    nadpisania: {
      'kanaly.klienciKanalow': { [KONTO]: atrapa },
      'kanaly.repozytoriumKanalow': {
        listaTypu: (typ) =>
          typ === 'allegro'
            ? [{ klucz: KONTO, nazwa: nazwaKonta, autoryzacja: 'polaczone', srodowisko: 'produkcja' }]
            : [],
        zapisyZablokowane: () => false,
        konfliktKlucza: () => false,
      },
    },
  });
  await app.ready();
  zapiszUstawieniaOfertKonta(
    db,
    KONTO,
    {
      cennikDostaw: 'cennik-1',
      bezpieczenstwoDomyslne: 'Tekst domyślny konta.',
      slowniki: {
        pobranoAt: T0,
        cenniki: [{ id: 'cennik-1', nazwa: 'Półcień — standard' }],
        producenci: [],
        osoby: [],
      },
    },
    { teraz: T0 },
  );
}

afterEach(async () => {
  await app.close();
  db.close();
});

describe('panele w trybie odczytu', () => {
  beforeEach(() => uruchom('Allegro Półcień'));

  it('domyślnie Dane karty, GPSR i Cennik dostaw nie mają otwartych pól; formularze GPSR i cenników są ukryte', async () => {
    const html = await ekran(`/magazyn/${karta()}`);
    const dane = sekcja(html, 'dane-karty');
    expect(dane).not.toMatch(POLA);
    expect(dane).not.toContain('panel--edycja');
    expect(dane).toMatch(/<a class="link-edytuj"[^>]*>Edytuj<\/a>/);

    for (const [id, klucz, etykieta] of [
      ['gpsr-karty', 'gpsr', 'Edytuj'],
      ['cenniki-karty', 'cenniki', 'Zmień'],
    ]) {
      const s = sekcja(html, id);
      expect(s).not.toContain('panel--edycja');
      expect(s).toMatch(
        new RegExp(`<button[^>]*data-kp-przelacz="${klucz}"[^>]*aria-expanded="false"[^>]*>${etykieta}</button>`),
      );
      expect(s).toMatch(new RegExp(`<div[^>]*data-kp-edycja-cialo="${klucz}"[^>]*hidden`));
      expect(odczyt(s), `pola w odczycie #${id}`).not.toMatch(POLA);
      expect(s).toMatch(/<button[^>]*type="button"[^>]*data-kp-przelacz="[^"]+"[^>]*>Anuluj<\/button>/);
    }
  });

  it('po odmowie zapisu Danych karty panel jest w edycji z wpisanymi wartościami', async () => {
    const id = karta();
    const r = await app.inject({
      method: 'POST',
      url: `/magazyn/${id}`,
      payload: { nazwa: 'Abażur Półcień duży', sku: 'ABZ-NOWY', ean: '123', cena_zl: '49,90' },
      headers: auth,
    });
    expect(r.statusCode).toBe(400);
    const dane = sekcja(r.body, 'dane-karty');
    expect(dane).toMatch(/class="panel panel--edycja"/);
    expect(dane).toContain('name="nazwa" value="Abażur Półcień duży"');
    expect(dane).toContain('name="ean" value="123"');
    expect(dane).toContain('name="cena_zl" value="49,90"');
    expect(dane).toMatch(/<button class="btn btn--glowny" type="submit">Zapisz<\/button>/);
    expect(dane).toMatch(/<a class="btn" href="[^"]*">Anuluj<\/a>/);
  });

  it('źródło pola: w odczycie ikonka „i” z pełnym opisem w title, tekst osobno', async () => {
    const id = karta();
    db.prepare('INSERT INTO karty_zrodla_pol (karta_id,pole,zrodlo,reczne,zmieniono_at) VALUES (?,?,?,?,?)').run(
      id,
      'nazwa',
      'api',
      1,
      '2026-11-13',
    );
    const dane = sekcja(await ekran(`/magazyn/${id}`), 'dane-karty');
    expect(dane).toMatch(
      /<small class="zrodlo-pola" title="Źródło: API"><span class="zrodlo-pola-ikona" aria-hidden="true">i<\/span><span class="zrodlo-pola-tekst">API<\/span><\/small>/,
    );
  });

  it('GPSR nie dokleja „Allegro”, gdy nazwa konta już się od niego zaczyna', async () => {
    const s = sekcja(await ekran(`/magazyn/${karta()}`), 'gpsr-karty');
    expect(s).toContain('Allegro Półcień');
    expect(s).not.toMatch(/Allegro\s+Allegro/);
  });

  it('konto bez uprawnień do ofert nie widzi Edytuj przy GPSR ani Zmień przy cennikach', async () => {
    const html = await ekran(`/magazyn/${karta()}`, czytelnik());
    for (const [id, klucz] of [
      ['gpsr-karty', 'gpsr'],
      ['cenniki-karty', 'cenniki'],
    ]) {
      const s = sekcja(html, id);
      expect(s).not.toContain(`data-kp-przelacz="${klucz}"`);
      expect(s).not.toContain('data-kp-edycja-cialo');
      expect(s).not.toMatch(POLA);
      expect(s).not.toContain('<form');
    }
  });

  it('„Dopisz istniejącą ofertę Allegro” jest zwinięte, a przy wyszukiwaniu otwarte', async () => {
    const id = karta();
    const zwykly = await ekran(`/magazyn/${id}`);
    expect(zwykly).toMatch(/<details class="panel kp-dopisz-details"[^>]*id="dopisz-oferte">/);
    const szukam = await ekran(`/magazyn/${id}?fraza=abazur`);
    expect(szukam).toMatch(/<details class="panel kp-dopisz-details"[^>]*id="dopisz-oferte" open>/);
  });

  it('„Dopisz istniejącą ofertę Allegro” jest otwarte zaraz po przypięciu oferty (komunikat widoczny)', async () => {
    const id = karta();
    const html = await ekran(`/magazyn/${id}?przypieto=tak`);
    expect(html).toMatch(/<details class="panel kp-dopisz-details"[^>]*id="dopisz-oferte" open>/);
    expect(html).toContain('Przypięto ofertę Allegro.');
  });
});

describe('nazwa konta bez przedrostka', () => {
  beforeEach(() => uruchom('Półcień'));

  it('GPSR dokleja „Allegro” przed nazwą konta, która go nie ma', async () => {
    const s = sekcja(await ekran(`/magazyn/${karta()}`), 'gpsr-karty');
    expect(s).toContain('Allegro Półcień');
  });
});
