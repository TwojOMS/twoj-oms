// Magazyn → Ustawienia → Szablony opisów Allegro: ekran bez JS, zapis, usunięcie, uprawnienia i dane demo.
// Dane zmyślone: „Pracownia Półcień”, lampy i abażury.
import { describe, it, expect } from 'vitest';
import { zalozKonto, kontoPoLoginie, ustawUprawnienia } from '../../../src/core/bezpieczenstwo/konta.js';
import { nowyPanel, jako, get, post } from '../../pomoc/panel-konta-testowe.js';
import { zapiszSzablonOpisu, listaSzablonowOpisow } from '../../../src/moduly/magazyn/services/szablony-opisow.js';
import { zasiejSzablonyOpisowDemo } from '../../../scripts/demo-dane-katalog.mjs';

const ADRES = '/magazyn/ustawienia/szablony-opisow';
const T0 = '2026-12-01T10:00:00.000Z';

function panel() {
  const p = nowyPanel();
  zalozKonto(p.db, { login: 'adam', imie: 'Adam', haslo: 'h', rola: 'administrator', admin: true });
  zalozKonto(p.db, { login: 'ola', imie: 'Ola', haslo: 'h', rola: 'sprzedaz' });
  ustawUprawnienia(p.db, kontoPoLoginie(p.db, 'ola').id, ['magazyn', 'ustawienia']);
  zalozKonto(p.db, { login: 'ewa', imie: 'Ewa', haslo: 'h', rola: 'sprzedaz' });
  ustawUprawnienia(p.db, kontoPoLoginie(p.db, 'ewa').id, ['zamowienia', 'magazyn']);
  return { ...p, admin: jako(p.db, 'adam'), ola: jako(p.db, 'ola'), ewa: jako(p.db, 'ewa') };
}

const wiersze = (db) => db.prepare('SELECT * FROM szablony_opisow ORDER BY id').all();
const zapisany = (db, nazwa = 'Lampa stołowa') =>
  zapiszSzablonOpisu(db, {
    nazwa,
    opisKrotki: '2 sekcje · tekst ze zdjęciem',
    sekcje: [
      {
        elementy: [
          { typ: 'tekst', html: '<h2>Abażur lniany</h2>' },
          { typ: 'zdjecie', adres: 'karta:1' },
        ],
      },
      { elementy: [{ typ: 'tekst', html: '<p>Ciepłe światło</p>' }] },
    ],
    aktor: 'adam',
    teraz: T0,
  }).szablon;

/** Formularz edytora serwerowego: jedna sekcja tekst + zdjęcie ze slotu. */
const formularz = (zmiany = {}) => ({
  id: '',
  nazwa: 'Kinkiet ścienny',
  opis_krotki: '1 sekcja · tekst ze zdjęciem',
  opis_liczba: '1',
  s0_liczba: '2',
  t0_0: 'tekst',
  h0_0: '<h2>Kinkiet Półcień</h2><p>Mosiężna oprawa.</p>',
  a0_0: '',
  t0_1: 'zdjecie',
  h0_1: '',
  a0_1: 'karta:2',
  akcja: 'zapisz',
  ...zmiany,
});

describe('Szablony opisów: administrator', () => {
  it('GET listy, ?id i ?nowy=1 dają 200 z listą i formularzem', async () => {
    const { db, app, admin } = panel();
    const s = zapisany(db);
    const lista = await get(app, ADRES, admin);
    expect(lista.statusCode).toBe(200);
    expect(lista.body).toContain('Lampa stołowa');
    expect(lista.body).toContain('data-tryb-szablonu="1"');
    const wybrany = await get(app, `${ADRES}?id=${s.id}`, admin);
    expect(wybrany.statusCode).toBe(200);
    expect(wybrany.body).toContain(`name="id" value="${s.id}"`);
    expect(wybrany.body).toContain('Abażur lniany');
    expect(wybrany.body).toMatch(/<option value="karta:1" selected>Zdjęcie 1 z karty \(główne\)<\/option>/u);
    const nowy = await get(app, `${ADRES}?nowy=1`, admin);
    expect(nowy.statusCode).toBe(200);
    expect(nowy.body).toContain('name="id" value=""');
    expect(nowy.body).toContain('Pusty slot');
    expect(nowy.body).not.toContain('Abażur lniany');
  });

  it('GET nieistniejącego ?id kończy się 404', async () => {
    const { app, admin } = panel();
    expect((await get(app, `${ADRES}?id=999`, admin)).statusCode).toBe(404);
  });

  it('POST z pustym id tworzy szablon (303 z komunikatem), aktor to login konta', async () => {
    const { db, app, admin } = panel();
    const r = await post(app, ADRES, admin, formularz());
    expect(r.statusCode).toBe(303);
    const [w] = wiersze(db);
    expect(w).toMatchObject({
      nazwa: 'Kinkiet ścienny',
      opis_krotki: '1 sekcja · tekst ze zdjęciem',
      utworzyl: 'adam',
    });
    expect(JSON.parse(w.sekcje_json).sekcje[0].elementy[1]).toEqual({ typ: 'zdjecie', adres: 'karta:2' });
    expect(r.headers.location).toBe(`${ADRES}?id=${w.id}&zapisano=dodano`);
    expect((await get(app, r.headers.location, admin)).body).toContain('Zapisano nowy szablon.');
  });

  it('POST z id poprawia istniejący szablon (303), nie dokłada nowego', async () => {
    const { db, app, admin } = panel();
    const s = zapisany(db);
    const r = await post(app, ADRES, admin, formularz({ id: String(s.id), nazwa: 'Abażur wiszący' }));
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`${ADRES}?id=${s.id}&zapisano=zmieniono`);
    const w = wiersze(db);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ id: s.id, nazwa: 'Abażur wiszący', zmienil: 'adam', utworzono_at: T0 });
  });

  it('POST usunięcia kasuje szablon (303), a ?usun=1 pokazuje potwierdzenie bez kasowania', async () => {
    const { db, app, admin } = panel();
    const s = zapisany(db);
    const pytanie = await get(app, `${ADRES}?id=${s.id}&usun=1`, admin);
    expect(pytanie.statusCode).toBe(200);
    expect(pytanie.body).toContain(`action="${ADRES}/${s.id}/usun"`);
    expect(wiersze(db)).toHaveLength(1);
    const r = await post(app, `${ADRES}/${s.id}/usun`, admin, {});
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`${ADRES}?zapisano=usunieto`);
    expect(wiersze(db)).toHaveLength(0);
    expect((await post(app, `${ADRES}/${s.id}/usun`, admin, {})).statusCode).toBe(404);
  });

  it('błąd walidacji: 422 z formularzem i wpisanymi wartościami, nic nie zapisano', async () => {
    const { db, app, admin } = panel();
    const r = await post(
      app,
      ADRES,
      admin,
      formularz({ nazwa: 'Lampa „Półcień” 40', a0_1: 'https://example.invalid/x.jpg' }),
    );
    expect(r.statusCode).toBe(422);
    expect(r.body).toContain('value="Lampa „Półcień” 40"');
    expect(r.body).toContain('Mosiężna oprawa.');
    expect(r.body).toMatch(/role="alert"[^>]*>[\s\S]*zdjęcie karty od 1 do 20/u);
    expect(wiersze(db)).toHaveLength(0);
    const bezNazwy = await post(app, ADRES, admin, formularz({ nazwa: '   ' }));
    expect(bezNazwy.statusCode).toBe(422);
    expect(bezNazwy.body).toContain('Kinkiet Półcień');
  });

  it('<script> i atrybuty w treści nie trafiają do bazy', async () => {
    const { db, app, admin } = panel();
    const h = '<p onclick="x()">Abażur</p><script>alert(1)</script><p style="color:red">len</p>';
    expect((await post(app, ADRES, admin, formularz({ h0_0: h }))).statusCode).toBe(303);
    const json = wiersze(db)[0].sekcje_json;
    expect(json).not.toMatch(/script|onclick|style=|alert/iu);
    expect(json).toContain('Abażur');
  });

  it('operacje edytora bez JS (dodaj sekcję) pokazują formularz ponownie i niczego nie zapisują', async () => {
    const { db, app, admin } = panel();
    const r = await post(app, ADRES, admin, formularz({ akcja: 'dodaj' }));
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('name="opis_liczba" value="2"');
    expect(r.body).toContain('value="Kinkiet ścienny"');
    expect(wiersze(db)).toHaveLength(0);
  });
});

describe('Szablony opisów: uprawnienia', () => {
  it('konto z „Ustawieniami” bez administratora widzi ekran, ale POST zapisu i usunięcia dostaje 403', async () => {
    const { db, app, ola } = panel();
    const s = zapisany(db);
    expect((await get(app, ADRES, ola)).statusCode).toBe(200);
    expect((await get(app, `${ADRES}?id=${s.id}`, ola)).statusCode).toBe(200);
    const nowy = await post(app, ADRES, ola, formularz());
    expect(nowy.statusCode).toBe(403);
    expect(nowy.body).toContain('Tylko administrator');
    expect((await post(app, ADRES, ola, formularz({ id: String(s.id), nazwa: 'Zmiana' }))).statusCode).toBe(403);
    expect((await post(app, `${ADRES}/${s.id}/usun`, ola, {})).statusCode).toBe(403);
    expect(wiersze(db)).toHaveLength(1);
    expect(wiersze(db)[0].nazwa).toBe('Lampa stołowa');
  });

  it('konto bez „Ustawień” dostaje 403 na GET i POST jak na innych ekranach Ustawień magazynu', async () => {
    const { db, app, ewa } = panel();
    const s = zapisany(db);
    expect((await get(app, ADRES, ewa)).statusCode).toBe(403);
    expect((await get(app, '/magazyn/ustawienia/parametry', ewa)).statusCode).toBe(403);
    expect((await post(app, ADRES, ewa, formularz())).statusCode).toBe(403);
    expect((await post(app, `${ADRES}/${s.id}/usun`, ewa, {})).statusCode).toBe(403);
    expect(wiersze(db)).toHaveLength(1);
  });
});

describe('Magazyn → Ustawienia: kafelek szablonów', () => {
  it('pokazuje licznik zapisanych szablonów i odnośnik „Zarządzaj szablonami”', async () => {
    const { db, app, admin } = panel();
    zapisany(db, 'Lampa stołowa');
    zapisany(db, 'Abażur wiszący');
    const r = await get(app, '/magazyn/ustawienia', admin);
    expect(r.statusCode).toBe(200);
    const kafelek = /<section[^>]*id="ust-szablony-opisow"[\s\S]*?<\/section>/u.exec(r.body)?.[0] ?? '';
    expect(kafelek).toContain('Szablony opisów Allegro');
    expect(kafelek).toMatch(/Zapisanych szablonów: <strong>2<\/strong>/u);
    expect(kafelek).toContain(`<a href="${ADRES}">Zarządzaj szablonami</a>`);
  });
});

describe('Dane demo: szablony opisów', () => {
  const teraz = () => new Date(T0);
  it('trzy szablony także po dwóch uruchomieniach, ze slotami i układem 2-kolumnowym', () => {
    const { db } = nowyPanel();
    zasiejSzablonyOpisowDemo(db, { teraz });
    zasiejSzablonyOpisowDemo(db, { teraz });
    const lista = listaSzablonowOpisow(db);
    expect(lista).toHaveLength(3);
    const elementy = lista.flatMap((s) => s.sekcje.flatMap((x) => x.elementy));
    const sloty = new Set(elementy.filter((e) => e.typ === 'zdjecie').map((e) => e.adres));
    expect([...sloty].sort()).toEqual(['', 'karta:1', 'karta:2', 'karta:3']);
    expect(lista.some((s) => s.sekcje.some((x) => x.elementy.length === 2))).toBe(true);
  });

  it('bez nazw prawdziwych firm', () => {
    const { db } = nowyPanel();
    zasiejSzablonyOpisowDemo(db, { teraz });
    const tekst = JSON.stringify(wiersze(db));
    expect(tekst).not.toMatch(/szkicownia|lumina|trzeciamarka|drugamarka/iu);
    expect(tekst).toContain('Półcień');
  });
});
