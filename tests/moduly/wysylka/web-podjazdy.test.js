import { expect, it, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';

const auth = { authorization: `Basic ${Buffer.from('adam:x').toString('base64')}` };

// Lista przesyłek pokazuje 60 dni wstecz (OKNO_LISTY_DNI, trasy/przesylki.js) — data utworzenia liczona od dziś.
// Stała 2026-09-22 wypadła z okna 21.11 i ekran przestał pokazywać przesyłkę.
const UTWORZONA = new Date(Date.now() - 2 * 86400000).toISOString();
it('ekran podjazdu pokazuje adres i przekazuje do serwisu tylko zaznaczone ID', async () => {
  const db = openOmsDb();
  db.prepare(
    `INSERT INTO zamowienia (sklep,zrodlo_id,numer,utworzone_at,kwota_brutto)
    VALUES ('allegro_swietlik',1,'A1','${UTWORZONA}','0')`,
  ).run();
  const zid = db.prepare('SELECT id FROM zamowienia').get().id;
  db.prepare(
    `INSERT INTO przesylki (zamowienie_id,kurier,status,numer_listu,utworzona_at)
    VALUES (?,'allegro_wza','nadana','AD-1','${UTWORZONA}')`,
  ).run(zid);
  const pid = db.prepare('SELECT id FROM przesylki').get().id;
  db.prepare('UPDATE przesylki SET id_przesylki_kuriera=?, etykieta_sciezka=? WHERE id=?').run(
    'shipment-1',
    '/tmp/etykieta.pdf',
    pid,
  );
  const podjazdy = {
    przygotuj: vi.fn(async () => ({
      id: 'preview',
      data: '2026-09-23',
      adres: {
        name: 'Firma',
        street: 'Polna 1',
        postalCode: '32-600',
        city: 'Oświęcim',
        countryCode: 'PL',
        email: 'f@example.com',
        phone: '500600700',
      },
      grupy: [],
      wygasaAt: '2026-09-23T12:00:00Z',
    })),
  };
  const app = buildOmsServer({
    db,
    config: {
      auth: { user: 'adam', pass: 'x' },
      nadawca: {
        nazwa: 'Firma',
        ulica: 'Polna 1',
        kod: '32-600',
        miasto: 'Oświęcim',
        kraj: 'PL',
        email: 'f@example.com',
        phone: '500600700',
      },
    },
    podjazdy,
  });
  const lista = await app.inject({ method: 'GET', url: '/przesylki?pokaz=utworzone', headers: auth });
  expect(lista.statusCode).toBe(200);
  expect(lista.body).toContain(`name="ids" value="${pid}" form="podjazdy-wybor"`);
  expect(lista.body).toContain('Zaznacz wszystkie widoczne');
  const ekran = await app.inject({ method: 'GET', url: `/przesylki/podjazdy?ids=${pid}`, headers: auth });
  expect(ekran.statusCode).toBe(200);
  expect(ekran.body).toContain('Polna 1');
  const podglad = await app.inject({
    method: 'POST',
    url: '/przesylki/podjazdy/podglad',
    headers: { ...auth, origin: 'http://localhost' },
    payload: {
      ids: String(pid),
      data: '2026-09-23',
      name: 'Firma',
      street: 'Polna 1',
      postalCode: '32-600',
      city: 'Oświęcim',
      countryCode: 'PL',
      email: 'f@example.com',
      phone: '500600700',
    },
  });
  expect(podglad.statusCode).toBe(200);
  expect(podjazdy.przygotuj).toHaveBeenCalledWith(expect.objectContaining({ ids: [pid] }));
});

it('podgląd ma osobny formularz tylko dla potwierdzonego kuriera, bez mieszania grup', async () => {
  const db = openOmsDb();
  const adres = {
    name: 'Firma',
    street: 'Polna 1',
    postalCode: '32-600',
    city: 'Warszawa',
    countryCode: 'PL',
    email: 'f@example.com',
    phone: '500600700',
  };
  const podjazdy = {
    przygotuj: vi.fn(async () => ({
      id: 'podglad-1',
      data: '2026-09-23',
      adres,
      wygasaAt: '2026-09-23T12:00:00Z',
      grupy: [
        {
          id: 'dpd',
          kanal: 'allegro_swietlik',
          etykieta: 'Allegro Kurier DPD',
          kurierOdbierajacy: 'DPD',
          moznaZlecac: true,
          przesylki: [{ numerListu: 'AD-1' }],
          terminy: [{ date: '2026-09-23', minTime: '13:00', maxTime: '17:00' }],
        },
        {
          id: 'one',
          kanal: 'allegro_polcien2',
          etykieta: 'Allegro One Kurier',
          kurierOdbierajacy: null,
          moznaZlecac: false,
          przesylki: [{ numerListu: 'AO-1' }],
          terminy: [{ date: '2026-09-23', minTime: '13:00', maxTime: '17:00' }],
        },
      ],
    })),
  };
  const app = buildOmsServer({
    db,
    config: {
      auth: { user: 'adam', pass: 'x' },
      nadawca: {
        nazwa: 'Firma',
        ulica: 'Polna 1',
        kod: '32-600',
        miasto: 'Warszawa',
        kraj: 'PL',
        email: 'f@example.com',
        phone: '500600700',
      },
    },
    podjazdy,
  });
  const response = await app.inject({
    method: 'POST',
    url: '/przesylki/podjazdy/podglad',
    headers: { ...auth, origin: 'http://localhost' },
    payload: { ids: '1', data: '2026-09-23', ...adres },
  });
  expect(response.statusCode).toBe(200);
  expect(response.body).toContain('Allegro Kurier DPD');
  expect(response.body).toContain('Allegro One Kurier');
  expect(response.body).toContain('Odbierze: DPD');
  expect(response.body.match(/action="\/przesylki\/podjazdy\/zlec"/g)).toHaveLength(1);
  expect(response.body).toContain('Zamawianie z OMS wyłączone');
  expect(response.body).not.toContain('wstrzymane do potwierdzenia przewoźnika');
  await app.close();
});

it('po zleceniu jednej grupy wraca do podglądu z wynikiem i pozostałym formularzem', async () => {
  const db = openOmsDb();
  const adres = {
    name: 'Firma',
    street: 'Polna 1',
    postalCode: '32-600',
    city: 'Warszawa',
    countryCode: 'PL',
    email: 'f@example.com',
    phone: '500600700',
  };
  const pozostala = {
    id: 'one',
    kanal: 'allegro_swietlik',
    etykieta: 'Allegro One Kurier',
    kurierOdbierajacy: 'ALLEGRO_ONE_KURIER',
    moznaZlecac: true,
    przesylki: [{ numerListu: 'AO-2' }],
    terminy: [{ date: '2026-09-23', minTime: '13:00', maxTime: '17:00' }],
  };
  const podjazdy = {
    zlec: vi.fn(async () => ({ id: 7, podglad_id: 'podglad-1' })),
    pobierzPodglad: vi.fn(() => ({
      id: 'podglad-1',
      data: '2026-09-23',
      adres,
      wygasaAt: '2026-09-23T12:00:00Z',
      wygasl: false,
      grupy: [
        {
          ...pozostala,
          id: 'dpd',
          etykieta: 'Allegro Kurier DPD',
          wynik: { id: 7, stan: 'oczekuje' },
          moznaZlecac: false,
        },
        { ...pozostala, wynik: null },
      ],
    })),
  };
  const app = buildOmsServer({ db, config: { auth: { user: 'adam', pass: 'x' } }, podjazdy });
  const zlec = await app.inject({
    method: 'POST',
    url: '/przesylki/podjazdy/zlec',
    headers: { ...auth, origin: 'http://localhost' },
    payload: {
      podgladId: 'podglad-1',
      grupaId: 'dpd',
      termin: JSON.stringify({ date: '2026-09-23', minTime: '13:00', maxTime: '17:00' }),
    },
  });
  expect(zlec.statusCode).toBe(302);
  expect(zlec.headers.location).toBe('/przesylki/podjazdy/podglad/podglad-1');
  const ekran = await app.inject({ method: 'GET', url: zlec.headers.location, headers: auth });
  expect(ekran.statusCode).toBe(200);
  expect(ekran.body).toContain('Allegro Kurier DPD');
  expect(ekran.body).toContain('Wysłano do Allegro — oczekiwanie na potwierdzenie');
  expect(ekran.body).toContain('Allegro One Kurier');
  expect(ekran.body.match(/action="\/przesylki\/podjazdy\/zlec"/g)).toHaveLength(1);
  await app.close();
});

it('historia pokazuje także stare aktywne i odrzucone podjazdy poza 60 dniami listy', async () => {
  const db = openOmsDb();
  const z = db
    .prepare(
      `INSERT INTO zamowienia (sklep,zrodlo_id,numer,utworzone_at,kwota_brutto)
    VALUES ('allegro_swietlik',1,'A1','2026-01-01T08:00:00Z','0')`,
    )
    .run();
  db.prepare('UPDATE zamowienia SET metoda_wysylki_nazwa=? WHERE id=?').run(
    'Allegro Kurier DPD',
    Number(z.lastInsertRowid),
  );
  const p = db
    .prepare(
      `INSERT INTO przesylki
    (zamowienie_id,kurier,status,numer_listu,utworzona_at)
    VALUES (?,'allegro_wza','nadana','AD-STARY','2026-01-01T08:00:00Z')`,
    )
    .run(Number(z.lastInsertRowid));
  const pid = Number(p.lastInsertRowid);
  for (const [nr, stan, aktywna] of [
    [1, 'potwierdzony', 1],
    [2, 'odrzucony', 0],
  ]) {
    db.prepare('INSERT INTO podjazdy_podglady (id,snapshot_json,wygasa_at,utworzony_at) VALUES (?,?,?,?)').run(
      `preview-${nr}`,
      '{}',
      '2026-01-01T10:00:00Z',
      '2026-01-01T08:00:00Z',
    );
    const info = db
      .prepare(
        `INSERT INTO podjazdy
      (podglad_id,grupa_id,command_id,kanal,przewoznik,adres_json,termin_json,stan,pickup_id,utworzony_at)
      VALUES (?,? ,?,'allegro_swietlik','DPD','{}',?, ?,?,'2026-01-01T08:00:00Z')`,
      )
      .run(
        `preview-${nr}`,
        'dpd',
        `command-${nr}`,
        JSON.stringify({ date: '2026-01-02', minTime: '13:00', maxTime: '17:00' }),
        stan,
        nr === 1 ? 'pickup-1' : null,
      );
    db.prepare(
      `INSERT INTO podjazdy_przesylki
      (podjazd_id,przesylka_id,shipment_id,numer_listu,aktywna_rezerwacja)
      VALUES (?,?,?,?,?)`,
    ).run(Number(info.lastInsertRowid), pid, 'shipment-1', 'AD-STARY', aktywna);
  }
  const app = buildOmsServer({ db, config: { auth: { user: 'adam', pass: 'x' } } });
  const lista = await app.inject({ method: 'GET', url: '/przesylki?pokaz=utworzone', headers: auth });
  expect(lista.body).toContain('/przesylki/podjazdy/historia');
  const historia = await app.inject({ method: 'GET', url: '/przesylki/podjazdy/historia', headers: auth });
  expect(historia.statusCode).toBe(200);
  expect(historia.body).toContain('command-1');
  expect(historia.body).toContain('Allegro Kurier DPD');
  expect(historia.body).not.toContain('>DPD</td>');
  expect(historia.body).toContain('pickup-1');
  expect(historia.body).toContain('command-2');
  expect(historia.body).toContain('<td>Odrzucony</td>');
  expect(historia.body).toContain('<td>Potwierdzony</td>');
  expect(historia.body).toContain('Allegro swietlik_pl');
  expect(historia.body).not.toContain('allegro_swietlik');
  await app.close();
});

it.each([
  ['paczka-bez-terminu', 'Allegro nie podało terminu dla części paczek'],
  ['niezgodny-adres', 'Adres lub kontakt w propozycjach Allegro różni się'],
  ['niezgodny-zestaw', 'Odpowiedź Allegro nie potwierdza dokładnego zestawu paczek'],
  ['rozdzielone', 'To starszy podgląd. Wybierz paczki ponownie'],
])('brak terminu pokazuje diagnozę %s i terminy każdej paczki', async (przyczyna, komunikat) => {
  const db = openOmsDb();
  const adres = {
    name: 'Firma',
    street: 'Polna 1',
    postalCode: '32-600',
    city: 'Warszawa',
    countryCode: 'PL',
    email: 'f@example.com',
    phone: '500600700',
  };
  const okno = { date: '2026-09-30', minTime: '10:00', maxTime: '14:00' };
  const podjazdy = {
    przygotuj: vi.fn(async () => ({
      id: 'podglad-d',
      data: '2026-09-30',
      adres,
      wygasaAt: '2026-09-30T12:00:00Z',
      grupy: [
        {
          id: 'dpd',
          kanal: 'allegro_swietlik',
          etykieta: 'Allegro Kurier DPD',
          kurierOdbierajacy: 'DPD',
          moznaZlecac: true,
          przesylki: [{ numerListu: 'AD-1' }, { numerListu: 'AD-2' }],
          terminy: [],
          diagnoza: {
            przyczyna,
            grupAllegro: 2,
            paczki: [
              { shipmentId: 's1', numerListu: 'AD-1', grupaAllegro: 1, terminy: [okno] },
              { shipmentId: 's2', numerListu: 'AD-2', grupaAllegro: 2, terminy: [] },
            ],
          },
        },
      ],
    })),
  };
  const app = buildOmsServer({
    db,
    config: {
      auth: { user: 'adam', pass: 'x' },
      nadawca: {
        nazwa: 'Firma',
        ulica: 'Polna 1',
        kod: '32-600',
        miasto: 'Warszawa',
        kraj: 'PL',
        email: 'f@example.com',
        phone: '500600700',
      },
    },
    podjazdy,
  });
  const response = await app.inject({
    method: 'POST',
    url: '/przesylki/podjazdy/podglad',
    headers: { ...auth, origin: 'http://localhost' },
    payload: { ids: '1', data: '2026-09-30', ...adres },
  });
  expect(response.statusCode).toBe(200);
  expect(response.body).toContain(komunikat);
  expect(response.body).not.toContain('OMS nie skleja takich grup');
  expect(response.body).toMatch(/AD-1<\/strong> · element odpowiedzi Allegro 1: 2026-09-30 10:00–14:00/);
  expect(response.body).toMatch(/AD-2<\/strong> · element odpowiedzi Allegro 2: brak terminu/);
  expect(response.body).not.toContain('name="termin"');
  await app.close();
});

it('lista przesyłek opisuje stan aktywnego podjazdu po polsku', async () => {
  const db = openOmsDb();
  const z = db
    .prepare(
      `INSERT INTO zamowienia (sklep,zrodlo_id,numer,utworzone_at,kwota_brutto)
      VALUES ('allegro_swietlik',2,'A2','${UTWORZONA}','0')`,
    )
    .run();
  const p = db
    .prepare(
      `INSERT INTO przesylki (zamowienie_id,kurier,status,numer_listu,utworzona_at)
      VALUES (?,'allegro_wza','nadana','AD-2','${UTWORZONA}')`,
    )
    .run(Number(z.lastInsertRowid));
  db.prepare('INSERT INTO podjazdy_podglady (id,snapshot_json,wygasa_at,utworzony_at) VALUES (?,?,?,?)').run(
    'preview-1',
    '{}',
    UTWORZONA,
    UTWORZONA,
  );
  const info = db
    .prepare(
      `INSERT INTO podjazdy
      (podglad_id,grupa_id,command_id,kanal,przewoznik,adres_json,termin_json,stan,pickup_id,utworzony_at)
      VALUES ('preview-1','dpd','command-1','allegro_swietlik','DPD','{}',?, 'zarezerwowany',NULL,?)`,
    )
    .run(JSON.stringify({ date: '2099-01-02', minTime: '13:00', maxTime: '17:00' }), UTWORZONA);
  db.prepare(
    `INSERT INTO podjazdy_przesylki (podjazd_id,przesylka_id,shipment_id,numer_listu,aktywna_rezerwacja)
    VALUES (?,?,?,?,1)`,
  ).run(Number(info.lastInsertRowid), Number(p.lastInsertRowid), 'shipment-2', 'AD-2');
  const app = buildOmsServer({ db, config: { auth: { user: 'adam', pass: 'x' } } });
  const lista = await app.inject({ method: 'GET', url: '/przesylki?pokaz=wszystkie', headers: auth });
  expect(lista.body).toContain('Podjazd: Czeka na potwierdzenie');
  expect(lista.body).not.toContain('Podjazd: zarezerwowany');
  await app.close();
});

const NADAWCA_LAMP = {
  nazwa: 'Pracownia Półcień',
  ulica: 'Abażurowa 7',
  kod: '30-001',
  miasto: 'Kraków',
  kraj: 'PL',
  email: 'biuro@polcien.example',
  phone: '500600700',
};
const ADRES_LAMP = {
  name: 'Pracownia Półcień',
  street: 'Abażurowa 7',
  postalCode: '30-001',
  city: 'Kraków',
  countryCode: 'PL',
  email: 'biuro@polcien.example',
  phone: '500600700',
};

function bazaLamp() {
  const db = openOmsDb();
  const z = db
    .prepare(
      `INSERT INTO zamowienia (sklep,zrodlo_id,numer,utworzone_at,kwota_brutto,klient_json,metoda_wysylki,metoda_wysylki_nazwa)
      VALUES ('allegro_swietlik',11,'LAMPA-11','${UTWORZONA}','0',?,'allegro_kurier_dpd','Allegro Kurier DPD')`,
    )
    .run(JSON.stringify({ first_name: 'Iga', last_name: 'Kloszowa', login: 'kinkiet_iga' }));
  const zid = Number(z.lastInsertRowid);
  const p = db
    .prepare(
      `INSERT INTO przesylki (zamowienie_id,kurier,status,numer_listu,utworzona_at,carrier_allegro)
      VALUES (?,'allegro_wza','nadana','AD-LAMPA','${UTWORZONA}','DPD')`,
    )
    .run(zid);
  return { db, zid, pid: Number(p.lastInsertRowid) };
}

const odEncji = (s) =>
  s
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

// Pola, które przeglądarka wysłałaby z formularza wyboru bez dotykania czegokolwiek.
function polaFormularza(html, akcja) {
  const formularz = html.match(new RegExp(`<form[^>]*action="${akcja}"[\\s\\S]*?</form>`))?.[0] ?? '';
  const pola = {};
  const dodaj = (k, v) => {
    pola[k] = k in pola ? [].concat(pola[k], v) : v;
  };
  for (const tag of formularz.match(/<input\b[^>]*>/g) ?? []) {
    const nazwa = tag.match(/\bname="([^"]*)"/)?.[1];
    if (!nazwa || /\bdisabled\b/.test(tag)) continue;
    dodaj(nazwa, odEncji(tag.match(/\bvalue="([^"]*)"/)?.[1] ?? ''));
  }
  for (const [, nazwa, opcje] of formularz.matchAll(/<select\b[^>]*name="([^"]*)"[^>]*>([\s\S]*?)<\/select>/g)) {
    const wybrana =
      opcje.match(/<option value="([^"]*)" selected>/)?.[1] ?? opcje.match(/<option value="([^"]*)"/)?.[1];
    dodaj(nazwa, odEncji(wybrana ?? ''));
  }
  return pola;
}

const serwerLamp = (db, podjazdy, nadawca = NADAWCA_LAMP) =>
  buildOmsServer({ db, config: { auth: { user: 'adam', pass: 'x' }, nadawca }, podjazdy });

it('ekran wyboru: tabela paczek z linkiem do zamówienia, etykietą konta i adresem jedną linią', async () => {
  const { db, zid, pid } = bazaLamp();
  const app = serwerLamp(db, {});
  const ekran = await app.inject({ method: 'GET', url: `/przesylki/podjazdy?ids=${pid}`, headers: auth });
  expect(ekran.statusCode).toBe(200);
  const html = ekran.body;
  expect(html).toMatch(
    /<table[\s\S]*<th[^>]*>Zamówienie<\/th>[\s\S]*Kupujący[\s\S]*Usługa[\s\S]*Numer listu[\s\S]*Konto/,
  );
  expect(html).toContain(`<a class="link-numer" title="LAMPA-11" href="/zamowienia/${zid}">LAMPA-11</a>`);
  expect(html).toContain('Iga Kloszowa');
  expect(html).toMatch(/class="plakietka plakietka--dpd"[^>]*>Allegro Kurier DPD</);
  expect(html).toContain('AD-LAMPA');
  expect(html).toContain('Allegro swietlik_pl');
  expect(html).not.toContain('allegro_swietlik');
  expect(html).toContain('Pracownia Półcień, Abażurowa 7, 30-001 Kraków · 500600700 · biuro@polcien.example');
  expect(html).toMatch(/<details class="podjazdy-adres-zmien">\s*<summary[^>]*>Zmień<\/summary>/);
  expect(html).toMatch(/<label[^>]*>\s*Dzień odbioru\s*<input type="date" name="data"/);
  expect(html).toMatch(/<select name="countryCode"[^>]*>[\s\S]*<option value="PL" selected>Polska<\/option>/);
  expect(html).toContain('<option value="DE">Niemcy</option>');
  expect(html).not.toContain('Sprawdź adres odbioru');
  await app.close();
});

it('formularz wyboru bez rozwijania adresu wysyła adres domyślny', async () => {
  const { db, pid } = bazaLamp();
  const podjazdy = {
    przygotuj: vi.fn(async ({ adres, data }) => ({ id: 'p-lamp', data, adres, grupy: [], wygasaAt: UTWORZONA })),
  };
  const app = serwerLamp(db, podjazdy);
  const ekran = await app.inject({ method: 'GET', url: `/przesylki/podjazdy?ids=${pid}`, headers: auth });
  const pola = polaFormularza(ekran.body, '/przesylki/podjazdy/podglad');
  expect(pola.ids).toBe(String(pid));
  const podglad = await app.inject({
    method: 'POST',
    url: '/przesylki/podjazdy/podglad',
    headers: { ...auth, origin: 'http://localhost' },
    payload: pola,
  });
  expect(podglad.statusCode).toBe(200);
  expect(podjazdy.przygotuj).toHaveBeenCalledWith(expect.objectContaining({ ids: [pid], adres: ADRES_LAMP }));
  await app.close();
});

it('niekompletny adres domyślny ma pola odbioru rozwinięte od razu', async () => {
  const { db, pid } = bazaLamp();
  const app = serwerLamp(db, {}, { ...NADAWCA_LAMP, email: undefined });
  const ekran = await app.inject({ method: 'GET', url: `/przesylki/podjazdy?ids=${pid}`, headers: auth });
  expect(ekran.body).toMatch(/<details class="podjazdy-adres-zmien" open>/);
  await app.close();
});

it('powrót „Zmień dzień lub adres” otwiera wybór z tymi samymi paczkami, dniem i adresem', async () => {
  const { db, pid } = bazaLamp();
  const app = serwerLamp(db, {});
  const zmieniony = { ...ADRES_LAMP, street: 'Kloszowa 3', city: 'Tarnów', postalCode: '33-100' };
  const zapytanie = new URLSearchParams({ ids: String(pid), data: '2099-03-04', ...zmieniony });
  const ekran = await app.inject({ method: 'GET', url: `/przesylki/podjazdy?${zapytanie}`, headers: auth });
  expect(ekran.statusCode).toBe(200);
  const pola = polaFormularza(ekran.body, '/przesylki/podjazdy/podglad');
  expect(pola).toEqual({ ids: String(pid), data: '2099-03-04', ...zmieniony });
  expect(ekran.body).toContain('Pracownia Półcień, Kloszowa 3, 33-100 Tarnów');
  await app.close();
});

it('podgląd: nagłówek grupy, konto etykietą, termin po polsku, paczki z zamówieniem i bez formularza przy wyłączonym zamawianiu', async () => {
  const { db, zid, pid } = bazaLamp();
  const termin = { date: '2099-03-04', minTime: '13:00', maxTime: '17:00' };
  const podjazdy = {
    przygotuj: vi.fn(async () => ({
      id: 'p-lamp',
      data: '2099-03-04',
      adres: ADRES_LAMP,
      wygasaAt: '2099-03-03T14:48:00Z',
      grupy: [
        {
          id: 'one',
          kanal: 'allegro_swietlik',
          etykieta: 'Allegro One Box, One Kurier',
          kurierOdbierajacy: 'ALLEGRO_ONE_KURIER',
          moznaZlecac: true,
          przesylki: [{ przesylkaId: pid, numerListu: 'AD-LAMPA' }],
          terminy: [termin, { date: '2099-03-04' }],
        },
        {
          id: 'dpd',
          kanal: 'allegro_polcien2',
          etykieta: 'Allegro Kurier DPD',
          kurierOdbierajacy: 'DPD',
          moznaZlecac: false,
          przesylki: [{ przesylkaId: pid, numerListu: 'AD-LAMPA' }],
          terminy: [termin],
        },
        {
          id: 'inna',
          kanal: 'allegro_polcien2',
          etykieta: 'Allegro Paczkomaty',
          kurierOdbierajacy: null,
          moznaZlecac: false,
          przesylki: [{ przesylkaId: pid, numerListu: 'AD-LAMPA' }],
          terminy: [termin],
        },
      ],
    })),
  };
  const app = serwerLamp(db, podjazdy);
  const r = await app.inject({
    method: 'POST',
    url: '/przesylki/podjazdy/podglad',
    headers: { ...auth, origin: 'http://localhost' },
    payload: { ids: String(pid), data: '2099-03-04', ...ADRES_LAMP },
  });
  expect(r.statusCode).toBe(200);
  const html = r.body;
  expect(html).toContain('<h3>Allegro One Box, One Kurier</h3>');
  expect(html).toContain('Konto: Allegro swietlik_pl · Paczki: 1 · Odbierze: Allegro One Kurier');
  expect(html).toContain('Konto: Allegro Półcień Druga · Paczki: 1 · Odbierze: DPD');
  expect(html).not.toMatch(/allegro_swietlik|allegro_polcien2/);
  expect(html).toContain('>śr 4.3.2099, 13:00–17:00</option>');
  expect(html).toContain('>śr 4.3.2099 — godzinę ustali przewoźnik</option>');
  expect(html).toContain(`AD-LAMPA · <a class="link-numer" title="LAMPA-11" href="/zamowienia/${zid}">LAMPA-11</a>`);
  expect(html.match(/action="\/przesylki\/podjazdy\/zlec"/g)).toHaveLength(1);
  expect(html.match(/Zamawianie z OMS wyłączone/g)).toHaveLength(2);
  expect(html).not.toContain('jeszcze wyłączone');
  expect(html).not.toContain('Każdą grupę zatwierdzasz osobno');
  expect(html).toContain('Terminy ważne do 3 marca 2099 15:48');
  const zmien = html.match(/<a[^>]*href="(\/przesylki\/podjazdy\?[^"]*)"[^>]*>Zmień dzień lub adres<\/a>/)?.[1];
  expect(zmien).toBeTruthy();
  const parametry = new URLSearchParams(odEncji(zmien.split('?')[1]));
  expect(parametry.getAll('ids')).toEqual([String(pid)]);
  expect(Object.fromEntries(parametry)).toEqual({ ids: String(pid), data: '2099-03-04', ...ADRES_LAMP });
  await app.close();
});

it('wynik podjazdu: stan po polsku, identyfikatory w szczegółach technicznych', async () => {
  const db = openOmsDb();
  const podjazdy = {
    sprawdz: vi.fn(async () => ({
      id: 5,
      stan: 'nieznany',
      command_id: 'komenda-lampa',
      pickup_id: 'odbior-lampa',
      carrier_pickup_id: 'przewoznik-lampa',
      pickup_carrier: 'ALLEGRO_ONE_KURIER',
    })),
  };
  const app = serwerLamp(db, podjazdy);
  const r = await app.inject({ method: 'GET', url: '/przesylki/podjazdy/5', headers: auth });
  expect(r.statusCode).toBe(200);
  expect(r.body).toContain('Nieustalony');
  expect(r.body).not.toMatch(/Stan zlecenia: nieznany/);
  expect(r.body).toMatch(
    /<details[^>]*>\s*<summary[^>]*>Szczegóły techniczne<\/summary>[\s\S]*komenda-lampa[\s\S]*odbior-lampa[\s\S]*przewoznik-lampa[\s\S]*<\/details>/,
  );
  expect(r.body).not.toContain('Potwierdzenie podjazdu nie jest jeszcze potwierdzeniem');
  await app.close();
});

const GRUPA_PODGLADU = {
  id: 'g1',
  kanal: 'allegro_swietlik',
  etykieta: 'Allegro One Kurier',
  kurierOdbierajacy: 'ALLEGRO_ONE_KURIER',
  moznaZlecac: false,
  przesylki: [{ numerListu: 'AO-9' }],
  terminy: [{ date: '2026-09-23', minTime: '13:00', maxTime: '17:00' }],
};
const podgladZ = (grupa) => ({
  id: 'podglad-9',
  data: '2026-09-23',
  adres: ADRES_LAMP,
  wygasaAt: '2026-09-23T12:00:00Z',
  wygasl: false,
  grupy: [{ ...GRUPA_PODGLADU, ...grupa }],
});
async function ekranPodgladu(grupa) {
  const podjazdy = { pobierzPodglad: vi.fn(() => podgladZ(grupa)) };
  const app = serwerLamp(openOmsDb(), podjazdy);
  const r = await app.inject({ method: 'GET', url: '/przesylki/podjazdy/podglad/podglad-9', headers: auth });
  await app.close();
  expect(r.statusCode).toBe(200);
  return r.body;
}

it('stan podjazdu: JSON z wynikiem sprawdzenia, 404 dla złego ID i 401 bez uwierzytelnienia', async () => {
  const podjazdy = {
    sprawdz: vi.fn(async ({ id }) => {
      if (id === 77) throw new Error('Nieznane zlecenie podjazdu.');
      return {
        id,
        stan: 'potwierdzony',
        pickup_id: 'odbior-1',
        carrier_pickup_id: 'przewoznik-1',
        pickup_carrier: 'ALLEGRO_ONE_KURIER',
        blad_opis: null,
      };
    }),
  };
  const app = serwerLamp(openOmsDb(), podjazdy);
  const ok = await app.inject({ method: 'GET', url: '/przesylki/podjazdy/5/stan', headers: auth });
  expect(ok.statusCode).toBe(200);
  expect(podjazdy.sprawdz).toHaveBeenCalledWith({ id: 5 });
  expect(ok.json()).toEqual({
    id: 5,
    stan: 'potwierdzony',
    opisStanu: 'Potwierdzony',
    koncowy: true,
    pickupId: 'odbior-1',
    carrierPickupId: 'przewoznik-1',
    pickupCarrier: 'ALLEGRO_ONE_KURIER',
    nazwaKuriera: 'Allegro One Kurier',
    bladOpis: null,
  });
  expect((await app.inject({ method: 'GET', url: '/przesylki/podjazdy/abc/stan', headers: auth })).statusCode).toBe(
    404,
  );
  expect((await app.inject({ method: 'GET', url: '/przesylki/podjazdy/0/stan', headers: auth })).statusCode).toBe(404);
  const brak = await app.inject({ method: 'GET', url: '/przesylki/podjazdy/77/stan', headers: auth });
  expect(brak.statusCode).toBe(404);
  expect(brak.json()).toEqual({ blad: 'Nieznane zlecenie podjazdu.' });
  expect((await app.inject({ method: 'GET', url: '/przesylki/podjazdy/5/stan' })).statusCode).toBe(401);
  await app.close();
});

it('stan podjazdu: oczekujący nie jest końcowy, inny błąd to 400', async () => {
  const podjazdy = {
    sprawdz: vi
      .fn()
      .mockResolvedValueOnce({ id: 6, stan: 'oczekuje' })
      .mockRejectedValueOnce(new Error('Konto Allegro jest niedostępne.')),
  };
  const app = serwerLamp(openOmsDb(), podjazdy);
  const a = await app.inject({ method: 'GET', url: '/przesylki/podjazdy/6/stan', headers: auth });
  expect(a.json()).toMatchObject({ stan: 'oczekuje', koncowy: false, nazwaKuriera: null, pickupId: null });
  const b = await app.inject({ method: 'GET', url: '/przesylki/podjazdy/6/stan', headers: auth });
  expect(b.statusCode).toBe(400);
  expect(b.json()).toEqual({ blad: 'Konto Allegro jest niedostępne.' });
  await app.close();
});

it('podgląd: oczekujący podjazd Allegro odświeża się sam, pozostałe grupy bez odświeżania', async () => {
  const oczekuje = await ekranPodgladu({ wynik: { id: 7, stan: 'oczekuje' } });
  expect(oczekuje).toContain('data-podjazd-odswiez="7"');
  expect(oczekuje).toContain('data-podjazd-tryb="podglad"');
  expect(oczekuje).toContain('<span class="wir"');
  expect(oczekuje).toContain('Wysłano do Allegro — oczekiwanie na potwierdzenie');
  expect(oczekuje).toContain('podjazdy-odswiezanie.js');
  expect(oczekuje).toMatch(/<script type="module" src="[^"]*podjazdy-odswiezanie\.js[^"]*"><\/script>/);
  const dpd = await ekranPodgladu({ rodzaj: 'dpd_umowa', wynik: { id: 8, stan: 'oczekuje', pickup_id: 'D-1' } });
  const potwierdzony = await ekranPodgladu({ wynik: { id: 9, stan: 'potwierdzony' } });
  for (const html of [dpd, potwierdzony]) {
    expect(html).not.toContain('data-podjazd-odswiez');
    expect(html).not.toContain('class="wir"');
    expect(html).not.toContain('podjazdy-odswiezanie.js');
  }
  expect(potwierdzony).toContain('stan-ok');
  const odrzucony = await ekranPodgladu({ wynik: { id: 10, stan: 'odrzucony' } });
  expect(odrzucony).toContain('stan-zle');
  expect(odrzucony).not.toContain('data-podjazd-odswiez');
});

async function ekranWyniku(wynik) {
  const app = serwerLamp(openOmsDb(), { sprawdz: vi.fn(async () => ({ command_id: 'komenda-1', ...wynik })) });
  const r = await app.inject({ method: 'GET', url: `/przesylki/podjazdy/${wynik.id}`, headers: auth });
  await app.close();
  expect(r.statusCode).toBe(200);
  return r.body;
}

it('wynik: oczekujący ma wskaźnik i „Sprawdź ponownie”, końcowe stany ich nie mają', async () => {
  const oczekuje = await ekranWyniku({ id: 3, stan: 'oczekuje' });
  expect(oczekuje).toContain('data-podjazd-odswiez="3"');
  expect(oczekuje).toContain('data-podjazd-tryb="wynik"');
  expect(oczekuje).toContain('<span class="wir"');
  expect(oczekuje).toContain('Sprawdź ponownie');
  expect(oczekuje).toContain('data-podjazd-szczegoly-lista');
  expect(oczekuje).toContain('podjazdy-odswiezanie.js');
  expect(oczekuje).toMatch(/<script type="module" src="[^"]*podjazdy-odswiezanie\.js[^"]*"><\/script>/);
  const potwierdzony = await ekranWyniku({ id: 4, stan: 'potwierdzony', pickup_id: 'odbior-1' });
  const odrzucony = await ekranWyniku({ id: 5, stan: 'odrzucony', blad_opis: 'Allegro odrzuciło zlecenie.' });
  for (const html of [potwierdzony, odrzucony]) {
    expect(html).not.toContain('data-podjazd-odswiez');
    expect(html).not.toContain('class="wir"');
    expect(html).not.toContain('Sprawdź ponownie');
    expect(html).not.toContain('podjazdy-odswiezanie.js');
  }
  expect(potwierdzony).toContain('<strong class="stan-ok">Potwierdzony</strong>');
  expect(odrzucony).toContain('<strong class="stan-zle">Odrzucony</strong>');
  const nieznany = await ekranWyniku({ id: 6, stan: 'nieznany' });
  expect(nieznany).toContain('Sprawdź ponownie');
  expect(nieznany).not.toContain('data-podjazd-odswiez');
});

it('wynik: DPD z umową własną nie odświeża się ani nie ma „Sprawdź ponownie”', async () => {
  const html = await ekranWyniku({ id: 11, stan: 'oczekuje', przewoznik: 'dpd_umowa', pickup_id: 'D-1' });
  expect(html).not.toContain('data-podjazd-odswiez');
  expect(html).not.toContain('Sprawdź ponownie');
});
