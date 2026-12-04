import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { wykonajMigracje } from '../../../src/core/baza.ts';
import { ustawCzynne, zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { MODULY } from '../../../src/moduly/lista.ts';
import { modulWiadomosci } from '../../../src/moduly/wiadomosci/modul.ts';
import { zrodlaRozmow } from '../../../src/moduly/wiadomosci/services/zrodla-rozmow.js';
import { zapiszWatek, zapiszWiadomosci } from '../../../src/oms/db/allegro-watki.js';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { jako, ORIGIN } from '../../pomoc/panel-konta-testowe.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';

const kanal = 'allegro_polcien';
const lista = '/wiadomosci';
const watek = `${lista}/${kanal}/cma`;
const sprawa = `${lista}/${kanal}/sprawa%3Aabazur`;
const poczatek = '2026-03-06T09:00:00.000Z';
const pozniej = '2026-03-06T10:00:00.000Z';
let db, app, daneMenu, ewa, iga, leon;

function zaloz(login, imie) {
  return zalozKonto(db, { login, imie, hashHasla: '', rola: 'sprzedaz' });
}

function wpis(rozmowaId, kontoId, przypisal = ewa) {
  db.prepare('INSERT INTO rozmowy_przypisania VALUES (?, ?, ?, ?, ?)').run(
    kanal,
    rozmowaId,
    kontoId,
    przypisal,
    poczatek,
  );
}

function nowaWiadomosc(id, at) {
  zapiszWatek(db, {
    kanal,
    threadId: id,
    interlocutorLogin: id,
    lastMessageDateTime: at,
    ostatniaOdKupujacego: true,
    pobranyAt: at,
  });
  zapiszWiadomosci(db, kanal, id, [{ id: `${id}-${at}`, createdAt: at, author: { isInterlocutor: true } }]);
}

function uruchomPanel() {
  ewa = zaloz('ewa-demo', 'Ewa');
  iga = zaloz('iga-demo', 'Iga');
  leon = zaloz('leon-demo', 'Leon');
  ustawCzynne(db, leon, false);
  const obserwator = {
    nazwa: 'obserwator-menu',
    wersja: '1.0.0',
    wymaga: ['web'],
    migracje: [],
    menu: [],
    uprawnienia: [],
    konfiguracja: () => null,
    zbuduj: () => ({
      trasy: (app) => {
        app.addHook('onSend', async (_req, reply) => {
          daneMenu = reply.locals;
        });
      },
    }),
  };
  app = buildOmsServer({
    db,
    config: { auth: { user: 'operator', pass: 'atrapa' } },
    moduly: [...MODULY, obserwator],
  });
  nowaWiadomosc('cma', poczatek);
  db.prepare(
    `INSERT INTO allegro_sprawy(kanal, issue_id, typ, buyer_login, status, pobrany_at, czat_aktywny)
    VALUES (?, 'abazur', 'DISPUTE', 'cma-w-sprawie', 'DISPUTE_ONGOING', ?, 1)`,
  ).run(kanal, poczatek);
}

const get = (url, login = 'ewa-demo', dodatkoweCookie = '') => {
  const { cookie } = jako(db, login);
  return app.inject({ url, headers: { cookie: [cookie, dodatkoweCookie].filter(Boolean).join('; ') } });
};
const post = (url, payload, login = 'ewa-demo', origin = ORIGIN) =>
  app.inject({ method: 'POST', url, headers: { ...jako(db, login), ...origin }, payload });
const licznikZakladki = (r) => r.body.match(/Do odpowiedzi\s*<span[^>]*>(\d+)<\/span>/)?.[1];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(poczatek));
  db = openOmsDb(':memory:');
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  db.close();
  vi.useRealTimers();
});

it('rejestruje pustą, powtarzalną migrację z indeksem i dopuszcza NULL w przypisaniu', () => {
  wykonajMigracje(db, [modulWiadomosci]);
  const odczyt = db.prepare('SELECT * FROM rozmowy_przypisania');
  expect(odczyt.all()).toEqual([]);
  const migracja = modulWiadomosci.migracje.find((m) => m.numer === 3);
  migracja.wykonaj(db);
  expect(odczyt.all()).toEqual([]);
  expect(db.prepare('PRAGMA index_info(rozmowy_przypisania_konto)').all()).toMatchObject([{ name: 'konto_id' }]);
  wpis('cma', null, 1);
  migracja.wykonaj(db);
  expect(odczyt.all()).toMatchObject([{ rozmowa_id: 'cma', konto_id: null, przypisal_konto_id: 1 }]);
});

it('pokazuje wątek i sprawę w Moje oraz liczy oba źródła w zakładce i menu', async () => {
  uruchomPanel();
  wpis('cma', ewa, iga);
  wpis('sprawa:abazur', ewa, iga);
  nowaWiadomosc('obca-cma', poczatek);
  wpis('obca-cma', iga);
  zapiszWatek(db, { kanal: 'inne-konto', threadId: 'cma', lastMessageDateTime: poczatek, ostatniaOdKupujacego: true });

  const r = await get(`${lista}?kto=moje`);
  expect(r.statusCode).toBe(200);
  expect(r.body).toContain(watek);
  expect(r.body).toContain(sprawa);
  expect(r.body).not.toContain('obca-cma');
  expect(r.body).not.toContain('/inne-konto/cma');
  expect(licznikZakladki(r)).toBe('2');
  // Czerwony licznik menu liczy same wątki, więc „w tym twoich” też — inaczej podpowiedź
  // mogłaby pokazać więcej „moich” niż wszystkich czekających.
  expect(daneMenu).toMatchObject({ licznikWiadomosci: 3, mojeWiadomosci: 1 });
  await get('/przesylki');
  expect(daneMenu).toMatchObject({ licznikWiadomosci: 3, mojeWiadomosci: 1 });
  await get('/przesylki', 'iga-demo');
  expect(daneMenu).toMatchObject({ licznikWiadomosci: 3, mojeWiadomosci: 1 });

  db.prepare('UPDATE rozmowy_przypisania SET konto_id = ? WHERE rozmowa_id = ?').run(leon, 'obca-cma');
  await get('/przesylki', 'iga-demo');
  expect(daneMenu).toMatchObject({ licznikWiadomosci: 3, mojeWiadomosci: 0 });

  const rozmowy = zrodlaRozmow(db, { teraz: new Date(poczatek) }).filter((r) => r.kanal === kanal);
  for (const id of ['cma', 'sprawa:abazur']) {
    expect(rozmowy.find((r) => r.id === id)?.przypisanie).toEqual({
      kontoId: ewa,
      imie: 'Ewa',
      login: 'ewa-demo',
      czynne: true,
      przypisal: { kontoId: iga, imie: 'Iga', login: 'iga-demo' },
      at: poczatek,
    });
  }
});

it('po Załatwione nowe pytanie wraca do Do odpowiedzi z tą samą osobą', async () => {
  uruchomPanel();
  wpis('cma', ewa, iga);
  expect((await post(`${watek}/zamknij`)).statusCode).toBe(302);
  expect(licznikZakladki(await get(`${lista}?kto=moje`))).toBeUndefined();
  expect((await get(`${lista}?kto=moje&zakladka=zalatwione`)).body).toContain(watek);
  nowaWiadomosc('cma', pozniej);
  const r = await get(`${lista}?kto=moje`);
  expect(licznikZakladki(r)).toBe('1');
  expect(r.body).toContain(watek);
  expect(daneMenu.mojeWiadomosci).toBe(1);
});

it('POST wymaga poprawnego źródła i odrzuca wyłączone, nieistniejące i błędne konto', async () => {
  uruchomPanel();
  const url = `${watek}/przypisz`;
  expect(
    (await post(url, { konto: String(iga) }, 'ewa-demo', { origin: 'https://obce.example.invalid' })).statusCode,
  ).toBe(403);
  for (const konto of [String(leon), String(leon + 100), 'xyz']) {
    expect((await post(url, { konto })).statusCode).toBe(400);
  }
  expect(db.prepare('SELECT * FROM rozmowy_przypisania').all()).toEqual([]);
  expect((await post(`${lista}/${kanal}/brak/przypisz`, { konto: 'ja' })).statusCode).toBe(404);
  expect((await post(`${lista}/${kanal}/sprawa%3Abrak/przypisz`, { konto: 'ja' })).statusCode).toBe(404);
});

it('POST przypisuje wątek i sprawę oraz zachowuje ostatnią zmianę po zdjęciu przypisania', async () => {
  uruchomPanel();
  const ustawienie = await post(`${watek}/przypisz?kto=moje`, { konto: String(iga) });
  expect(ustawienie.statusCode).toBe(302);
  expect(ustawienie.headers.location).toBe(`${watek}?kto=moje`);
  const przejecie = await post(`${sprawa}/przypisz`, { konto: 'ja' });
  expect(przejecie.statusCode).toBe(302);
  expect(przejecie.headers.location).toBe(sprawa);
  const odczyt = db.prepare('SELECT * FROM rozmowy_przypisania WHERE kanal = ? AND rozmowa_id = ?');
  expect(odczyt.get(kanal, 'cma')).toMatchObject({ konto_id: iga, przypisal_konto_id: ewa, przypisane_at: poczatek });
  expect(odczyt.get(kanal, 'sprawa:abazur')).toMatchObject({ konto_id: ewa, przypisal_konto_id: ewa });

  vi.setSystemTime(new Date(pozniej));
  expect((await post(`${watek}/przypisz`, { konto: '' }, 'iga-demo')).statusCode).toBe(302);
  expect(odczyt.get(kanal, 'cma')).toMatchObject({ konto_id: null, przypisal_konto_id: iga, przypisane_at: pozniej });
  const zdjeta = zrodlaRozmow(db, { teraz: new Date(pozniej) }).find((r) => r.id === 'cma');
  expect(zdjeta.przypisanie).toMatchObject({ kontoId: null, przypisal: { kontoId: iga, imie: 'Iga' }, at: pozniej });
});

it('zapisuje wybór filtru z adresu na konto, czyta ciasteczko i szanuje puste kto w adresie', async () => {
  uruchomPanel();
  wpis('cma', ewa);
  wpis('sprawa:abazur', leon);
  const zapisz = await get(`${lista}?kto=moje`);
  expect(zapisz.statusCode).toBe(200);
  const naglowek = zapisz.headers['set-cookie'];
  expect(naglowek).toBe(`oms_wiadomosci_kto_${ewa}=moje; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`);
  const cookie = naglowek.split(';')[0];
  expect(licznikZakladki(await get(lista, 'ewa-demo', cookie))).toBe('1');
  expect(licznikZakladki(await get(lista, 'iga-demo', cookie))).toBe('2');
  const wylaczona = await get(`${lista}?kto=nieprzypisane`, 'ewa-demo', cookie);
  expect(wylaczona.body).toContain(sprawa);
  expect(wylaczona.headers['set-cookie']).toContain('nieprzypisane');
  expect(licznikZakladki(await get(`${lista}?kto=`, 'ewa-demo', cookie))).toBe('2');
});
