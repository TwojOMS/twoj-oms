// Ekran podjazdów dla kuriera DPD z umowy własnej: zaznaczanie na liście Przesyłek, grupa w podglądzie z polami
// paczek z domyślnego szablonu, błąd przy polu, wynik i historia. Klient DPD jest atrapą — nic nie wychodzi do DPD.
import { expect, it, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { createPodjazdy } from '../../../src/moduly/wysylka/services/podjazdy.js';
import { zapiszPodgladPodjazdu, zarezerwujPodjazd } from '../../../src/moduly/wysylka/db/podjazdy.js';
import { zapiszUstawienia } from '../../../src/oms/db/ustawienia.js';
import { zapiszSzablony } from '../../../src/domena/szablony-paczek.js';
import { mozePodjazd } from '../../../src/moduly/wysylka/trasy/przesylki.js';

const auth = { authorization: `Basic ${Buffer.from('adam:x').toString('base64')}` };
const zapis = { ...auth, origin: 'http://localhost' };
const UTWORZONA = new Date(Date.now() - 2 * 86400000).toISOString();
const DZIEN = '2099-03-04';
const NADAWCA = {
  nazwa: 'Pracownia Półcień',
  ulica: 'Abażurowa 7',
  kod: '30-001',
  miasto: 'Kraków',
  kraj: 'PL',
  email: 'biuro@polcien.example',
  phone: '500600700',
};
const ADRES = {
  name: 'Pracownia Półcień',
  street: 'Abażurowa 7',
  postalCode: '30-001',
  city: 'Kraków',
  countryCode: 'PL',
  email: 'biuro@polcien.example',
  phone: '500600700',
};

const odEncji = (s) =>
  s
    .replace(/&#39;/g, "'")
    .replace(/&quot;|&#34;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

// Pola, które przeglądarka wysłałaby z formularza bez dotykania czegokolwiek.
function polaFormularza(html, akcja) {
  const formularz = html.match(new RegExp(`<form[^>]*action="${akcja}"[\\s\\S]*?</form>`))?.[0] ?? '';
  const pola = {};
  for (const tag of formularz.match(/<input\b[^>]*>/g) ?? []) {
    const nazwa = tag.match(/\bname="([^"]*)"/)?.[1];
    if (nazwa) pola[nazwa] = odEncji(tag.match(/\bvalue="([^"]*)"/)?.[1] ?? '');
  }
  for (const [, nazwa, opcje] of formularz.matchAll(/<select\b[^>]*name="([^"]*)"[^>]*>([\s\S]*?)<\/select>/g)) {
    pola[nazwa] = odEncji(opcje.match(/<option value="([^"]*)"/)?.[1] ?? '');
  }
  return pola;
}

function baza() {
  const db = openOmsDb();
  let n = 0;
  // Każda paczka we własnym zamówieniu; `zmiany` ustawia dodatkowe kolumny przesyłki (przejęcie, ukrycie).
  const paczka = (numer, zmiany = {}) => {
    n += 1;
    const zid = Number(
      db
        .prepare(
          `INSERT INTO zamowienia (sklep,zrodlo_id,numer,utworzone_at,kwota_brutto)
          VALUES ('sklep_polcien',?,?,'${UTWORZONA}','0')`,
        )
        .run(n, `KLOSZ-${20 + n}`).lastInsertRowid,
    );
    const id = Number(
      db
        .prepare(
          `INSERT INTO przesylki (zamowienie_id,kurier,status,numer_listu,etykieta_sciezka,utworzona_at)
          VALUES (?,'dpd','nadana',?,'etykieta.pdf','${UTWORZONA}')`,
        )
        .run(zid, numer).lastInsertRowid,
    );
    for (const [kolumna, wartosc] of Object.entries(zmiany)) {
      db.prepare(`UPDATE przesylki SET ${kolumna}=? WHERE id=?`).run(wartosc, id);
    }
    return id;
  };
  db.prepare(
    `INSERT INTO konfiguracja_integracji (integracja,ustawienia_json,sekrety_json,zmieniono_at)
    VALUES ('dpd',?,'{}','2026-09-22T08:00:00Z')`,
  ).run(JSON.stringify({ nazwa: 'Kurier Półcień', login: '11112222', fid: '333444', typEtykiety: 'A4' }));
  zapiszUstawienia(
    db,
    zapiszSzablony({
      domyslnyId: 'abazur',
      szablony: [
        { id: 'klosz', nazwa: 'Klosz mały', waga: 0.5, dlugosc: 20, szerokosc: 20, wysokosc: 20 },
        { id: 'abazur', nazwa: 'Abażur duży', waga: 2.5, dlugosc: 60, szerokosc: 40, wysokosc: 35 },
      ],
    }),
  );
  return { db, paczka };
}

function klientDpd() {
  return {
    terminyOdbioru: vi.fn(async () => ({
      status: 'OK',
      przedzialy: [
        { od: '10:00', do: '13:00', range: '10:00-13:00', offset: '0' },
        { od: '13:00', do: '16:00', range: '13:00-16:00', offset: '1' },
      ],
      nieparsowalne: ['rano'],
    })),
    zamowKuriera: vi.fn(async () => ({ stan: 'potwierdzony', numer: 'ZL-7701', status: 'OK', bledy: [] })),
  };
}

function serwer(db, klient) {
  const podjazdy = createPodjazdy({ db, allegroDla: () => null, dpdDla: () => klient });
  return buildOmsServer({ db, config: { auth: { user: 'adam', pass: 'x' }, nadawca: NADAWCA }, podjazdy });
}

async function podglad(app, ids) {
  const r = await app.inject({
    method: 'POST',
    url: '/przesylki/podjazdy/podglad',
    headers: zapis,
    payload: { ids: ids.map(String), data: DZIEN, ...ADRES },
  });
  expect(r.statusCode, r.body).toBe(200);
  return r.body;
}

it('wybór do podjazdu: paczka DPD z umowy tylko nadana, nieprzejęta, bez aktywnego podjazdu i nieukryta', () => {
  const dpd = { kurier: 'dpd', status: 'nadana', numer_listu: '0000111111111U', przejeta_at: null };
  const wolna = { ukryta: false, aktywnyPodjazd: undefined };
  expect(mozePodjazd(dpd, wolna)).toBe(true);
  expect(mozePodjazd({ ...dpd, przejeta_at: UTWORZONA }, wolna)).toBe(false);
  expect(mozePodjazd(dpd, { ...wolna, aktywnyPodjazd: { id: 1, stan: 'nieznany' } })).toBe(false);
  expect(mozePodjazd(dpd, { ...wolna, ukryta: true })).toBe(false);
  expect(mozePodjazd({ ...dpd, status: 'utworzona' }, wolna)).toBe(false);
  expect(mozePodjazd({ ...dpd, numer_listu: null }, wolna)).toBe(false);
  // Paczka Allegro WzA bez zmian: z identyfikatorem przesyłki i etykietą.
  const wza = { kurier: 'allegro_wza', status: 'nadana', id_przesylki_kuriera: 's-1', etykieta_sciezka: 'e.pdf' };
  expect(mozePodjazd(wza, wolna)).toBe(true);
  expect(mozePodjazd({ ...wza, etykieta_sciezka: null }, wolna)).toBe(false);
  expect(mozePodjazd({ kurier: 'inpost', status: 'nadana', numer_listu: 'X' }, wolna)).toBe(false);
});

it('lista Przesyłek: checkbox dla nadanej paczki DPD z umowy, bez niego dla paczki z aktywnym podjazdem', async () => {
  const { db, paczka } = baza();
  const wolna = paczka('0000111111111U');
  const wPodjezdzie = paczka('0000333333333U');
  zapiszPodgladPodjazdu(db, { id: 'p-stary', snapshot: { grupy: [] }, wygasaAt: '2099-01-01T00:00:00Z' });
  zarezerwujPodjazd(db, {
    podgladId: 'p-stary',
    grupaId: 'dpd_umowa',
    commandId: 'zl-stare',
    kanal: 'dpd',
    przewoznik: 'dpd_umowa',
    adres: ADRES,
    termin: { date: DZIEN, minTime: '10:00', maxTime: '13:00' },
    przesylki: [{ przesylkaId: wPodjezdzie, shipmentId: '0000333333333U', numerListu: '0000333333333U' }],
  });
  const app = serwer(db, klientDpd());
  const pole = (id) => `name="ids" value="${id}" form="podjazdy-wybor"`;
  const lista = await app.inject({ method: 'GET', url: '/przesylki?pokaz=utworzone', headers: auth });
  expect(lista.statusCode).toBe(200);
  expect(lista.body).toContain('0000111111111U');
  expect(lista.body).toContain('0000333333333U');
  expect(lista.body).toContain(pole(wolna));
  expect(lista.body).not.toContain(pole(wPodjezdzie));
  await app.close();
});

it('podgląd: grupa „DPD — umowa własna” z nazwą integracji, godzinami odbioru i paczkami z domyślnego szablonu', async () => {
  const { db, paczka } = baza();
  const ids = [paczka('0000111111111U'), paczka('0000222222222U')];
  const klient = klientDpd();
  const app = serwer(db, klient);
  const wybor = await app.inject({ method: 'GET', url: `/przesylki/podjazdy?ids=${ids.join('&ids=')}`, headers: auth });
  expect(wybor.body).toMatch(/<title>Podjazdy kurierów/);
  expect(wybor.body).not.toContain('Podjazdy Allegro');
  const html = await podglad(app, ids);
  expect(html).toContain('<h3>DPD — umowa własna</h3>');
  expect(html).toContain('Konto: Kurier Półcień · Paczki: 2');
  expect(html).toMatch(/<label[^>]*>\s*Godziny odbioru\s*<select name="termin"/);
  expect(html).toContain('>śr 4.3.2099, 10:00–13:00</option>');
  expect(html).toContain('>śr 4.3.2099, 13:00–16:00</option>');
  for (const napis of [
    'Liczba paczek',
    'Łączna waga (kg)',
    'Waga najcięższej (kg)',
    'Długość największej (cm)',
    'Szerokość największej (cm)',
    'Wysokość największej (cm)',
  ]) {
    expect(html).toMatch(new RegExp(`<label[^>]*>\\s*${napis.replace(/[()]/g, '\\$&')}\\s*<input`));
  }
  const pola = polaFormularza(html, '/przesylki/podjazdy/zlec');
  expect(pola).toMatchObject({
    grupaId: 'dpd_umowa',
    liczba: '2',
    wagaLaczna: '5',
    wagaMax: '2.5',
    dlugoscMax: '60',
    szerokoscMax: '40',
    wysokoscMax: '35',
  });
  expect(html).toContain('Zamów podjazd · paczki: 2');
  // Surowe przedziały z `offset` i nieodczytane wartości tylko w szczegółach technicznych.
  expect(html).toMatch(
    /<details[^>]*>\s*<summary[^>]*>Szczegóły techniczne<\/summary>[\s\S]*13:00-16:00[\s\S]*rano[\s\S]*<\/details>/,
  );
  // Formularz bez zmian trafia do DPD z wartościami z szablonu.
  const zlec = await app.inject({ method: 'POST', url: '/przesylki/podjazdy/zlec', headers: zapis, payload: pola });
  expect(zlec.statusCode, zlec.body).toBe(302);
  expect(klient.zamowKuriera).toHaveBeenCalledTimes(1);
  expect(klient.zamowKuriera.mock.calls[0][0].paczki).toEqual({
    liczba: 2,
    wagaLaczna: 5,
    wagaMax: 2.5,
    dlugoscMax: 60,
    szerokoscMax: 40,
    wysokoscMax: 35,
  });
  await app.close();
});

it('waga ≤ 0: błąd przy polu, wpisane wartości zostają, nic nie idzie do DPD', async () => {
  const { db, paczka } = baza();
  const ids = [paczka('0000111111111U')];
  const klient = klientDpd();
  const app = serwer(db, klient);
  const pola = polaFormularza(await podglad(app, ids), '/przesylki/podjazdy/zlec');
  const r = await app.inject({
    method: 'POST',
    url: '/przesylki/podjazdy/zlec',
    headers: zapis,
    payload: { ...pola, wagaLaczna: '7', wagaMax: '0', dlugoscMax: '-3' },
  });
  expect(r.statusCode).toBe(400);
  expect(klient.zamowKuriera).not.toHaveBeenCalled();
  const pole = (nazwa) => r.body.match(new RegExp(`<input\\b[^>]*name="${nazwa}"[^>]*>`))?.[0] ?? '';
  expect(pole('wagaMax')).toMatch(/aria-invalid="true"/);
  expect(pole('wagaMax')).toMatch(/value="0"/);
  expect(pole('dlugoscMax')).toMatch(/aria-invalid="true"/);
  expect(pole('wagaLaczna')).toMatch(/value="7"/);
  expect(pole('wagaLaczna')).not.toMatch(/aria-invalid="true"/);
  const opis = pole('wagaMax').match(/aria-describedby="([^"]+)"/)?.[1];
  expect(opis).toBeTruthy();
  expect(r.body).toMatch(new RegExp(`id="${opis}"[^>]*>Podaj liczbę większą od zera\\.<`));
  expect(r.body).toContain('Zamów podjazd · paczki: 1');
  await app.close();
});

it('wynik i historia: stan po polsku, numer zlecenia DPD, przewoźnik „DPD — umowa własna”', async () => {
  const { db, paczka } = baza();
  const ids = [paczka('0000111111111U')];
  const app = serwer(db, klientDpd());
  const pola = polaFormularza(await podglad(app, ids), '/przesylki/podjazdy/zlec');
  const zlec = await app.inject({ method: 'POST', url: '/przesylki/podjazdy/zlec', headers: zapis, payload: pola });
  expect(zlec.statusCode, zlec.body.match(/class="stan-zle">[^<]*/)?.[0]).toBe(302);
  const poZleceniu = await app.inject({ method: 'GET', url: zlec.headers.location, headers: auth });
  expect(poZleceniu.body).toContain('Podjazd: Potwierdzony · numer zlecenia DPD: ZL-7701');
  const id = db.prepare('SELECT id FROM podjazdy').get().id;
  const wynik = await app.inject({ method: 'GET', url: `/przesylki/podjazdy/${id}`, headers: auth });
  expect(wynik.statusCode).toBe(200);
  expect(wynik.body).toContain('Stan: <strong class="stan-ok">Potwierdzony</strong>');
  expect(wynik.body).toContain('Numer zlecenia DPD: <strong>ZL-7701</strong>');
  expect(wynik.body).not.toContain('Komenda Allegro');
  expect(wynik.body).not.toContain('Sprawdź ponownie');
  const historia = await app.inject({ method: 'GET', url: '/przesylki/podjazdy/historia', headers: auth });
  expect(historia.statusCode).toBe(200);
  expect(historia.body).toMatch(/<title>Historia podjazdów kurierów/);
  expect(historia.body).not.toContain('Allegro');
  expect(historia.body).toContain('Kurier Półcień<br>DPD — umowa własna');
  expect(historia.body).toContain('0000111111111U');
  expect(historia.body).toContain('ZL-7701');
  await app.close();
});
