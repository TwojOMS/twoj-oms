import { afterEach, expect, it, vi } from 'vitest';
import { zbudujAplikacje, type Aplikacja } from '../../../src/core/aplikacja.ts';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { modulyPiaskownicy } from '../../../deploy/proba/atrapy/index.mjs';
import { createModulKanaly } from '../../../src/moduly/kanaly/modul.ts';
import { zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { podpisz } from '../../../src/core/bezpieczenstwo/sesja.js';
import { wczytajSekret } from '../../../src/core/bezpieczenstwo/sekret-sesji.js';
import { scopesAllegro, fixtureAllegro, daneAllegro, aktorAllegro } from '../../pomoc/allegro-konfigurator.ts';
import type { ModulOms } from '../../../src/core/kontrakty.ts';
import { zapiszTokeny, wczytajTokeny } from '../../../src/oms/db/tokeny.js';
import { UPRAWNIENIA_OFERT, UPRAWNIENIA_ZWROTOW_PIENIEDZY } from '../../../src/domena/uprawnienia-kanalu.js';
import { UPRAWNIENIA_NOWEGO_POLACZENIA } from '../../../src/oms/allegro/oauth-code.ts';
import { OPISY_UPRAWNIEN, uprawnieniaDoZaznaczenia } from '../../../src/moduly/kanaly/instrukcja-aplikacji-allegro.ts';
import { migracjaTypuKanaluISklepow } from '../../../src/moduly/kanaly/migracje/0003-kanaly-typ-sklepy.ts';
import { zbudujUslugiKanalow } from '../../../src/moduly/kanaly/services/kompozycja-kanalow.ts';
import { konfiguracjaKanalow } from '../../../src/moduly/kanaly/konfiguracja.ts';
import { createAutoryzacjaAllegro } from '../../../src/moduly/kanaly/services/autoryzacja-allegro.ts';
import { konfiguracjeJawne } from '../../pomoc/sejf-testowy.ts';

// Zgoda na zwroty pieniędzy — zestaw równoległy do zgody na oferty. Zakresy są opcjonalne;
// konto bez nich działa jak dziś. Ponowna zgoda tylko na żądanie: sprawdzenie aplikacji
// (sam znacznik), „Chcę zwracać pieniądze przez Allegro” (znacznik konta), potem wiązanie.

const root = '/ustawienia/integracje/allegro';
const zakresZwrotow = UPRAWNIENIA_ZWROTOW_PIENIEDZY.join(' ');
const jwt = (scope: string[], konto = '456') =>
  'fixture.' + Buffer.from(JSON.stringify({ user_name: konto, scope })).toString('base64url') + '.fixture';
const bazowe = scopesAllegro.filter((s) => s !== 'allegro:api:profile:read');
const env = {
  OMS_USER: 'serwis',
  OMS_PASS: 'fixture',
  OMS_TRYB: 'proba',
  OMS_KANALY: '[]',
  OMS_SPRZEDAWCA_NIP: '1234563218',
  OMS_RACHUNEK: '34109010140000000000000000',
  OMS_PROFORMY_KATALOG: '/tmp/zwroty-zgoda-proformy',
  OMS_ETYKIETY_KATALOG: '/tmp/zwroty-zgoda-etykiety',
};
let a: Aplikacja | undefined, db: ReturnType<typeof openOmsDb> | undefined;
const bazy: ReturnType<typeof fixtureAllegro>[] = [];
afterEach(async () => {
  await a?.app.close();
  db?.close();
  a = undefined;
  db = undefined;
  vi.restoreAllMocks();
  for (const f of bazy.splice(0)) f.db.close();
});
const odpowiedzDevice = (scope: string, appZwroty: boolean, opis = 'OPIS-BAIT') =>
  scope.includes('allegro:api:payments:') && !appZwroty
    ? Response.json({ error: 'invalid_scope', error_description: opis }, { status: 400 })
    : Response.json({
        device_code: 'DEVICE-BAIT',
        user_code: 'TEST-123',
        verification_uri: 'https://allegro.pl/skojarz',
        expires_in: 600,
        interval: 5,
      });

async function setupEnv(o: { appZwroty?: boolean; zeZwrotami?: boolean } = {}) {
  let appZwroty = o.appZwroty ?? true;
  const calls: { url: string; body: URLSearchParams }[] = [];
  const http = async (u: string, i: RequestInit = {}) => {
    calls.push({ url: u, body: new URLSearchParams(String(i.body ?? '')) });
    if (u.endsWith('/device'))
      return odpowiedzDevice(new URLSearchParams(String(i.body)).get('scope') ?? '', appZwroty);
    if (u.includes('/order/checkout-forms?')) return Response.json({ checkoutForms: [], totalCount: 0 });
    throw Error('Nieoczekiwane API: ' + u);
  };
  const def = ['legacy', 'allegro_polcien'].map((klucz) => ({
    klucz,
    typ: 'allegro' as const,
    prefiks: klucz.toUpperCase(),
    raport: klucz.toUpperCase(),
  }));
  const m = createModulKanaly(def, false, {
    fetchImpl: (u, i) => http(String(u), i),
    autoryzacjaAtrapy: {
      http,
      softwareStatementId: '',
      redirectUri: 'http://localhost' + root + '/oauth/powrot',
      userAgent: 'Fixture/1 (+https://example.invalid)',
    },
  });
  const kanal = {
    ...m,
    konfiguracja: () => ({
      ...m.konfiguracja(env),
      kanaly: Object.fromEntries(
        def.map((d) => [
          d.klucz,
          {
            clientId: 'app-public',
            clientSecret: 'SECRET-BAIT',
            userAgent: 'Fixture/1 (+https://example.invalid)',
            api: 'https://api.allegro.pl',
            auth: 'https://allegro.pl/auth/oauth',
            od: '2024-11-01T00:00:00Z',
          },
        ]),
      ),
    }),
  };
  db = openOmsDb();
  for (const d of def)
    zapiszTokeny(db, d.klucz, {
      accessToken: jwt(
        o.zeZwrotami ? [...bazowe, ...UPRAWNIENIA_ZWROTOW_PIENIEDZY] : bazowe,
        d.klucz === 'legacy' ? '123' : '456',
      ),
      refreshToken: 'REFRESH-OLD',
      wygasaAt: '2099-01-01T00:00:00Z',
      refreshWygasaAt: '2099-02-01T00:00:00Z',
    });
  a = await zbudujAplikacje({
    db,
    moduly: modulyPiaskownicy(env).map((x) => (x.nazwa === 'kanaly' ? kanal : x)) as ModulOms[],
    env,
    teraz: () => new Date('2026-11-14T12:00:00Z'),
    log: () => {},
  });
  zalozKonto(db, { login: 'admin', imie: 'Administrator', haslo: 'fixture', rola: 'administrator', admin: true });
  zalozKonto(db, {
    login: 'operator',
    imie: 'Operator',
    haslo: 'fixture',
    rola: 'sprzedaz',
    ekrany: ['ustawienia'],
  } as any);
  const cookie = (login: string) => 'sesja_oms_proba=' + podpisz(login, wczytajSekret(db), Date.now());
  let admin = cookie('admin');
  async function req(
    method: 'GET' | 'POST',
    path: string,
    payload?: Record<string, unknown>,
    auth?: string,
    origin = 'http://localhost',
  ) {
    const r = await a!.app.inject({
      method,
      url: path,
      headers: { accept: 'text/html', cookie: auth ?? admin, ...(method === 'POST' && origin ? { origin } : {}) },
      payload,
    });
    // Ciasteczko sesji konfiguratora (komunikat po przekierowaniu) jak w przeglądarce.
    if (auth === undefined)
      for (const c of [r.headers['set-cookie'] ?? []].flat())
        if (!admin.includes(c.split(';')[0])) admin += '; ' + c.split(';')[0];
    expect(r.body).not.toMatch(/SECRET-BAIT|DEVICE-BAIT|REFRESH-OLD|OPIS-BAIT|fixture\./);
    return r;
  }
  const stan = (k: string) =>
    a!
      .usluga<any>('kanaly', 'stanyKanalow')()
      .find((s: any) => s.kanal === k);
  const flagi = () =>
    db!
      .prepare(
        "SELECT integracja FROM konfiguracja_integracji WHERE integracja LIKE 'allegro_zwroty%' OR integracja LIKE 'allegro_oferty%' ORDER BY integracja",
      )
      .all()
      .map((r: any) => r.integracja);
  return {
    calls,
    req,
    stan,
    flagi,
    cookie,
    repo: a.usluga<any>('kanaly', 'repozytoriumKanalow'),
    setAppZwroty: (v: boolean) => {
      appZwroty = v;
    },
  };
}
const sekcja = (html: string) => html.match(/<h2>Zwroty pieniędzy<\/h2>([\s\S]*?)<\/section>/)?.[1] ?? null;

it('konto env bez zgody: stan „Brak zgody”, sekcja z przyciskiem sprawdzenia aplikacji, bez wywołań', async () => {
  const f = await setupEnv();
  const r = await f.req('GET', root + '/legacy');
  expect(r.statusCode).toBe(200);
  expect(r.body).toMatch(/<dt>Zwroty pieniędzy<\/dt>\s*<dd>Brak zgody<\/dd>/);
  const s = sekcja(r.body)!;
  expect(s).toContain('action="' + root + '/legacy/zwroty-pieniedzy-aplikacja"');
  expect(s).toContain('Sprawdź uprawnienia do zwrotów pieniędzy');
  expect(s).not.toContain('Chcę zwracać pieniądze przez Allegro');
  expect(s).not.toContain('/wiazanie');
  expect(f.stan('legacy')).toMatchObject({ wolnoWiazac: false, zgodaZwrotowPieniedzyOtwarta: false });
  expect(f.calls.filter((c) => c.url.endsWith('/device'))).toEqual([]);
});

it('konto env ze zgodą na zwroty: „Zgoda jest”, bez sekcji i przycisków zwrotów', async () => {
  const f = await setupEnv({ zeZwrotami: true });
  const r = await f.req('GET', root + '/legacy');
  expect(r.body).toMatch(/<dt>Zwroty pieniędzy<\/dt>\s*<dd>Zgoda jest<\/dd>/);
  expect(sekcja(r.body)).toBeNull();
  expect(r.body).not.toContain('zwroty-pieniedzy-aplikacja');
  expect(r.body).not.toContain('zwroty-pieniedzy-chce');
});

it('„Sprawdź” zapisuje tylko znacznik aplikacji; „Chcę” otwiera wiązanie wyłącznie tego konta', async () => {
  const f = await setupEnv();
  const przed = f.repo.pobierz('legacy'),
    tokenyPrzed = db!.prepare('SELECT * FROM tokeny_kanalu ORDER BY kanal').all();
  const s = await f.req('POST', root + '/legacy/zwroty-pieniedzy-aplikacja');
  expect(s.statusCode).toBe(200);
  expect(s.body).toContain('Aplikacja ma uprawnienia do zwrotów pieniędzy.');
  const proba = f.calls.filter((c) => c.url.endsWith('/device'));
  expect(proba).toHaveLength(1);
  expect(proba[0].url).toBe('https://allegro.pl/auth/oauth/device');
  expect(proba[0].body.get('scope')).toBe(zakresZwrotow);
  expect(proba[0].body.get('client_id')).toBe('app-public');
  expect(f.repo.pobierz('legacy')).toEqual(przed);
  expect(db!.prepare('SELECT * FROM tokeny_kanalu ORDER BY kanal').all()).toEqual(tokenyPrzed);
  expect(f.flagi()).toEqual(['allegro_zwroty_aplikacja:produkcja']);
  // Sam znacznik aplikacji nie otwiera bariery — zdrowe konto bez kliknięcia zostaje zamknięte.
  expect(f.stan('legacy').wolnoWiazac).toBe(false);
  expect((await f.req('POST', '/ustawienia/kanaly/legacy/wiazanie')).statusCode).toBe(403);
  const ekran = await f.req('GET', root + '/legacy');
  expect(sekcja(ekran.body)).toContain('Chcę zwracać pieniądze przez Allegro');
  expect(sekcja(ekran.body)).toContain('action="' + root + '/legacy/zwroty-pieniedzy-chce"');
  const c = await f.req('POST', root + '/legacy/zwroty-pieniedzy-chce');
  expect(c.statusCode).toBe(303);
  expect(c.headers.location).toBe(root + '/legacy#zwroty-pieniedzy-polacz');
  expect(f.flagi()).toEqual(['allegro_zwroty_aplikacja:produkcja', 'allegro_zwroty_chce:legacy']);
  expect(f.stan('legacy')).toMatchObject({ wolnoWiazac: true, zgodaZwrotowPieniedzyOtwarta: true });
  expect(f.stan('legacy').zgodaOfertOtwarta).toBe(false);
  expect(f.stan('allegro_polcien').wolnoWiazac).toBe(false);
  const poKliku = await f.req('GET', root + '/legacy');
  const krok = poKliku.body.match(/<div id="zwroty-pieniedzy-polacz">([\s\S]*?)<\/div>/)![1];
  expect(krok).toMatch(/^<p class="pas-potwierdzenie" role="status">Zapisano\.<\/p>/);
  expect(krok).toContain('action="/ustawienia/kanaly/legacy/wiazanie"');
  expect(krok).toContain('Połącz ponownie z Allegro');
  expect(krok).not.toContain('Chcę zwracać pieniądze przez Allegro');
  // Potwierdzenie znika po pierwszym wyświetleniu.
  expect((await f.req('GET', root + '/legacy')).body).not.toContain('role="status">Zapisano.');
  const w = await f.req('POST', '/ustawienia/kanaly/legacy/wiazanie');
  expect(w.statusCode).toBe(200);
  expect(w.body).toContain('TEST-123');
  // Wiązanie „legacy” bez scope — bez zmian: Allegro daje wszystkie zakresy aplikacji.
  expect(
    f.calls
      .filter((c) => c.url.endsWith('/device'))
      .at(-1)!
      .body.has('scope'),
  ).toBe(false);
  expect(f.repo.pobierz('legacy')).toEqual(przed);
});

it('aplikacja bez zakresów zwrotów: komunikat, znacznik „nie”, „Chcę” odmawia 400', async () => {
  const f = await setupEnv({ appZwroty: false });
  const s = await f.req('POST', root + '/legacy/zwroty-pieniedzy-aplikacja');
  expect(s.statusCode).toBe(200);
  expect(s.body).toContain('Aplikacja nie ma uprawnień do zwrotów pieniędzy.');
  expect(sekcja(s.body)).toContain('Aplikacja nie ma uprawnień do zwrotów pieniędzy.');
  const zapis: any = JSON.parse(
    String(
      (
        db!
          .prepare(
            "SELECT ustawienia_json FROM konfiguracja_integracji WHERE integracja='allegro_zwroty_aplikacja:produkcja'",
          )
          .get() as any
      ).ustawienia_json,
    ),
  );
  expect(Object.values(zapis.aplikacje)).toEqual([expect.objectContaining({ zwrotyPieniedzy: false })]);
  expect(JSON.stringify(zapis)).not.toContain('app-public');
  const c = await f.req('POST', root + '/legacy/zwroty-pieniedzy-chce');
  expect(c.statusCode).toBe(400);
  expect(f.stan('legacy').wolnoWiazac).toBe(false);
  expect(f.flagi()).toEqual(['allegro_zwroty_aplikacja:produkcja']);
  f.setAppZwroty(true);
  expect((await f.req('POST', root + '/legacy/zwroty-pieniedzy-aplikacja')).body).toContain(
    'Aplikacja ma uprawnienia do zwrotów pieniędzy.',
  );
  expect((await f.req('POST', root + '/legacy/zwroty-pieniedzy-chce')).statusCode).toBe(303);
});

it('konto ze zgodą: „Chcę” odmawia, nic nie zapisuje', async () => {
  const f = await setupEnv({ zeZwrotami: true });
  expect((await f.req('POST', root + '/legacy/zwroty-pieniedzy-aplikacja')).statusCode).toBe(200);
  expect((await f.req('POST', root + '/legacy/zwroty-pieniedzy-chce')).statusCode).toBe(409);
  expect(f.flagi()).toEqual(['allegro_zwroty_aplikacja:produkcja']);
  expect(f.stan('legacy').wolnoWiazac).toBe(false);
});

it('oba przyciski: bez CSRF → 403 i bez roli administratora → 403, bez wywołań i zapisów', async () => {
  const f = await setupEnv();
  for (const sciezka of ['zwroty-pieniedzy-aplikacja', 'zwroty-pieniedzy-chce']) {
    expect((await f.req('POST', root + '/legacy/' + sciezka, {}, undefined, '')).statusCode).toBe(403);
    expect((await f.req('POST', root + '/legacy/' + sciezka, {}, undefined, 'https://obcy.example')).statusCode).toBe(
      403,
    );
    expect((await f.req('POST', root + '/legacy/' + sciezka, {}, f.cookie('operator'))).statusCode).toBe(403);
  }
  expect(f.calls).toEqual([]);
  expect(f.flagi()).toEqual([]);
});

it('instrukcja aplikacji: zakresy zwrotów mają opis i są opcjonalne; lista połączenia bez zmian', async () => {
  expect(UPRAWNIENIA_NOWEGO_POLACZENIA).toHaveLength(8);
  const lista = uprawnieniaDoZaznaczenia();
  for (const u of UPRAWNIENIA_ZWROTOW_PIENIEDZY) {
    expect(OPISY_UPRAWNIEN[u], 'opis dla ' + u).toBeTruthy();
    expect(lista.find((x) => x.nazwa === u)?.opis).toMatch(/opcjonalne.*zwracać pieniądze/);
  }
  for (const u of UPRAWNIENIA_NOWEGO_POLACZENIA)
    expect(lista.find((x) => x.nazwa === u)?.opis).not.toMatch(/opcjonalne/);
  const f = await setupEnv();
  const p = await f.req('GET', root + '/aplikacja?srodowisko=sandbox');
  expect(p.statusCode).toBe(200);
  for (const u of UPRAWNIENIA_ZWROTOW_PIENIEDZY) {
    expect(p.body).toContain(u);
    expect(p.body).toContain(OPISY_UPRAWNIEN[u]);
  }
});

// ── Ścieżka panelu (aplikacja Device z instalacji) i DCR — na usługach, bez HTTP panelu.
function setupPanel(o: { clientId?: string; appZwroty?: boolean; f?: ReturnType<typeof fixtureAllegro> } = {}) {
  const f = o.f ?? fixtureAllegro();
  if (!bazy.includes(f)) {
    bazy.push(f);
    migracjaTypuKanaluISklepow.wykonaj(f.db);
  }
  const clientId = o.clientId ?? 'polcien-device-id';
  const calls: { url: string; body: URLSearchParams }[] = [];
  const http = async (url: string, init: RequestInit = {}) => {
    calls.push({ url, body: new URLSearchParams(String(init.body ?? '')) });
    if (url.endsWith('/device'))
      return odpowiedzDevice(new URLSearchParams(String(init.body)).get('scope') ?? '', o.appZwroty ?? true);
    return f.http(url, init);
  };
  const envPanelu = clientId
    ? { OMS_ALLEGRO_DEVICE_CLIENT_ID: clientId, OMS_ALLEGRO_DEVICE_CLIENT_SECRET: 'SEKRET-POLCIEN' }
    : {};
  const u = zbudujUslugiKanalow(
    {
      db: f.db,
      konfiguracja: konfiguracjaKanalow([], envPanelu),
      teraz: f.teraz,
      log: vi.fn(),
      usluga: () => () => {},
    } as any,
    [],
    { fetchImpl: (url, i) => http(String(url), i) },
  );
  const szkicPanelu = (nazwa = 'Półcień') =>
    daneAllegro(
      u.repozytoriumKanalow.utworzSzkic(
        { nazwa, odUtc: '2026-10-31T23:00:00Z', srodowisko: 'produkcja' },
        aktorAllegro,
      ),
    );
  return { ...f, ...u, calls, f, szkicPanelu };
}
const scopeStartu = (calls: { url: string; body: URLSearchParams }[]) =>
  calls
    .filter((c) => c.url.endsWith('/device'))
    .at(-1)!
    .body.get('scope')!
    .split(' ');

it('panel: zakresy zwrotów w żądaniu tylko przy znaczniku aplikacji I „Chcę” tego konta', async () => {
  const p = setupPanel();
  const k = p.szkicPanelu();
  const przed = p.repozytoriumKanalow.pobierz(k.klucz);
  expect(daneAllegro(await p.zwrotyPieniedzyAllegro.sprawdzAplikacje(k.klucz, aktorAllegro))).toEqual({
    zwrotyPieniedzy: true,
  });
  expect(scopeStartu(p.calls)).toEqual([...UPRAWNIENIA_ZWROTOW_PIENIEDZY]);
  expect(p.repozytoriumKanalow.pobierz(k.klucz)).toEqual(przed);
  expect(p.zwrotyPieniedzyAllegro.stan(k.klucz)).toMatchObject({ sciezka: 'panel', aplikacja: true, chce: false });
  // Aplikacja ma zakresy, ale nikt nie kliknął „Chcę” — żądanie bez nich.
  daneAllegro(await p.autoryzacjaAllegro.rozpocznijDevice(k.klucz, aktorAllegro, 'A'));
  expect(scopeStartu(p.calls)).toEqual(UPRAWNIENIA_NOWEGO_POLACZENIA);
  const k2 = p.szkicPanelu('Półcień 2');
  expect(daneAllegro(p.zwrotyPieniedzyAllegro.chce(k2.klucz, aktorAllegro))).toEqual({ chce: true });
  daneAllegro(await p.autoryzacjaAllegro.rozpocznijDevice(k2.klucz, aktorAllegro, 'A'));
  expect(scopeStartu(p.calls)).toEqual([...UPRAWNIENIA_NOWEGO_POLACZENIA, ...UPRAWNIENIA_ZWROTOW_PIENIEDZY]);
  // Znacznik ofert dokłada swoje zakresy niezależnie.
  const k3 = p.szkicPanelu('Półcień 3');
  daneAllegro(p.zwrotyPieniedzyAllegro.chce(k3.klucz, aktorAllegro));
  daneAllegro(await p.ofertyAllegro.sprawdzAplikacje(k3.klucz, aktorAllegro));
  daneAllegro(await p.autoryzacjaAllegro.rozpocznijDevice(k3.klucz, aktorAllegro, 'A'));
  expect(scopeStartu(p.calls)).toEqual([
    ...UPRAWNIENIA_NOWEGO_POLACZENIA,
    ...UPRAWNIENIA_OFERT,
    ...UPRAWNIENIA_ZWROTOW_PIENIEDZY,
  ]);
  expect(JSON.stringify(konfiguracjeJawne(p.db))).not.toContain('polcien-device-id');
});

it('panel: zmiana Client ID kasuje znacznik zwrotów (nowa aplikacja nie dziedziczy)', async () => {
  const p = setupPanel();
  const k = p.szkicPanelu();
  daneAllegro(await p.zwrotyPieniedzyAllegro.sprawdzAplikacje(k.klucz, aktorAllegro));
  daneAllegro(p.zwrotyPieniedzyAllegro.chce(k.klucz, aktorAllegro));
  expect(p.aplikacjaAllegro.aplikacjaMaZwrotyPieniedzy('produkcja', 'polcien-device-id')).toBe(true);
  const q = setupPanel({ clientId: 'polcien-device-inna', f: p.f });
  expect(q.aplikacjaAllegro.aplikacjaMaZwrotyPieniedzy('produkcja', 'polcien-device-inna')).toBeNull();
  expect(q.zwrotyPieniedzyAllegro.stan(k.klucz)).toMatchObject({ sciezka: 'panel', aplikacja: null, chce: true });
  daneAllegro(await q.autoryzacjaAllegro.rozpocznijDevice(k.klucz, aktorAllegro, 'A'));
  expect(scopeStartu(q.calls)).toEqual(UPRAWNIENIA_NOWEGO_POLACZENIA);
});

it('panel: aplikacja bez zakresów zwrotów → znacznik „nie”, „Chcę” odmawia, żądanie bez nich', async () => {
  const p = setupPanel({ appZwroty: false });
  const k = p.szkicPanelu();
  expect(daneAllegro(await p.zwrotyPieniedzyAllegro.sprawdzAplikacje(k.klucz, aktorAllegro))).toEqual({
    zwrotyPieniedzy: false,
  });
  expect(p.zwrotyPieniedzyAllegro.chce(k.klucz, aktorAllegro)).toMatchObject({ ok: false, kod: 'walidacja' });
  daneAllegro(await p.autoryzacjaAllegro.rozpocznijDevice(k.klucz, aktorAllegro, 'A'));
  expect(scopeStartu(p.calls)).toEqual(UPRAWNIENIA_NOWEGO_POLACZENIA);
});

it('DCR: zwroty pieniędzy niedostępne, bez wywołań; zapytanie /authorize bez zmian', async () => {
  const p = setupPanel({ clientId: '' });
  const k = p.szkicPanelu();
  expect(p.zwrotyPieniedzyAllegro.stan(k.klucz)).toMatchObject({ sciezka: 'dcr', aplikacja: null });
  const w = await p.zwrotyPieniedzyAllegro.sprawdzAplikacje(k.klucz, aktorAllegro);
  expect(w).toMatchObject({ ok: false, kod: 'konflikt' });
  expect(!w.ok && w.komunikat).toMatch(/^Zwroty pieniędzy niedostępne w tej instalacji/);
  expect(p.zwrotyPieniedzyAllegro.chce(k.klucz, aktorAllegro)).toMatchObject({ ok: false, kod: 'konflikt' });
  expect(p.calls).toEqual([]);
  const auth = createAutoryzacjaAllegro({
    repozytorium: p.repo,
    aplikacjaDlaInstalacji: () => p.app,
    http: p.http,
    userAgent: 'OMS/1 (+https://example.invalid)',
    teraz: p.teraz,
    zakresyZwrotowPieniedzy: () => true,
  });
  const sz = p.szkic();
  const start = daneAllegro(await auth.rozpocznijAutoryzacje(sz.klucz, aktorAllegro, 'A'));
  expect(new URL(start.adres).searchParams.get('scope')!.split(' ')).toEqual(UPRAWNIENIA_NOWEGO_POLACZENIA);
});

it('stan zwrotów szkicu bez tokenów: zgoda nieznana, nic nie otwiera, bez wywołań', () => {
  const p = setupPanel();
  const k = p.szkicPanelu();
  expect(p.zwrotyPieniedzyAllegro.stan(k.klucz)).toMatchObject({ zgoda: null, chce: false, wolnoWiazac: false });
  expect(p.calls).toEqual([]);
});

// ── Połączone konto z panelu: ponowna zgoda bez zrywania połączenia, jak dla ofert.
function polaczonePanelu(o: { tokenZeZwrotami?: boolean } = {}) {
  const p = setupPanel();
  const sz = p.szkicPanelu();
  const k = daneAllegro(
    p.repozytoriumKanalow.zapiszZmiane(
      sz.klucz,
      sz.wersja,
      {
        aplikacja: 'device',
        autoryzacja: 'polaczone',
        kontoId: '1000001',
        login: 'polcien_test',
        pobieranie: 'wlaczone',
      },
      aktorAllegro,
    ),
  );
  zapiszTokeny(
    p.db,
    k.klucz,
    {
      accessToken: jwt(o.tokenZeZwrotami ? [...bazowe, ...UPRAWNIENIA_ZWROTOW_PIENIEDZY] : bazowe, '1000001'),
      refreshToken: 'REFRESH-STARY',
      wygasaAt: '2099-01-01T00:00:00Z',
      refreshWygasaAt: '2099-02-01T00:00:00Z',
    },
    k.generacja,
  );
  const wiersz = () => p.db.prepare('SELECT * FROM kanaly_sprzedazy WHERE klucz=?').get(k.klucz);
  const tokeny = () => {
    const t = wczytajTokeny(p.db, k.klucz);
    return t && { access_token: t.access_token, refresh_token: t.refresh_token };
  };
  return { ...p, k, wiersz, tokeny };
}

it('panel połączony: bez „Chcę” nie wiąże się ponownie; po nim — te same tokeny do zgody, potem nowe', async () => {
  const p = polaczonePanelu();
  expect(daneAllegro(await p.zwrotyPieniedzyAllegro.sprawdzAplikacje(p.k.klucz, aktorAllegro))).toEqual({
    zwrotyPieniedzy: true,
  });
  expect(p.zwrotyPieniedzyAllegro.stan(p.k.klucz)).toMatchObject({
    sciezka: 'panel',
    zgoda: false,
    wolnoWiazac: false,
  });
  const przed = p.wiersz(),
    tokenyPrzed = p.tokeny();
  expect(await p.autoryzacjaAllegro.rozpocznijDevice(p.k.klucz, aktorAllegro, 'A')).toMatchObject({
    ok: false,
    kod: 'konflikt',
  });
  // „Chcę wystawiać oferty” bez znacznika ofert w aplikacji niczego tu nie otwiera.
  expect(p.ofertyAllegro.chce(p.k.klucz, aktorAllegro)).toMatchObject({ ok: false });
  daneAllegro(p.zwrotyPieniedzyAllegro.chce(p.k.klucz, aktorAllegro));
  expect(p.zwrotyPieniedzyAllegro.stan(p.k.klucz)).toMatchObject({ chce: true, wolnoWiazac: true });
  const start = daneAllegro(await p.autoryzacjaAllegro.rozpocznijDevice(p.k.klucz, aktorAllegro, 'A'));
  expect(scopeStartu(p.calls)).toEqual([...UPRAWNIENIA_NOWEGO_POLACZENIA, ...UPRAWNIENIA_ZWROTOW_PIENIEDZY]);
  expect(p.wiersz()).toEqual(przed);
  expect(p.tokeny()).toEqual(tokenyPrzed);
  p.setKonto('1000001');
  p.setScopes([...scopesAllegro, ...UPRAWNIENIA_ZWROTOW_PIENIEDZY]);
  p.setCzas('2026-11-01T12:00:06Z');
  const para = daneAllegro(await p.autoryzacjaAllegro.sprawdzDevice(start.probaId, aktorAllegro, 'A'));
  expect(para).toMatchObject({ gotowe: true, kontoId: '1000001' });
  expect(p.tokeny()).toEqual(tokenyPrzed);
  const w = await p.zarzadzanieAllegro.aktywuj(
    p.k.klucz,
    start.probaId,
    para.gotowe ? para.wersja : 0,
    false,
    aktorAllegro,
    'A',
  );
  expect(w).toMatchObject({ ok: true, dane: { autoryzacja: 'polaczone', kontoId: '1000001' } });
  expect(p.tokeny()).toEqual({ access_token: 'ACCESS-WABIK', refresh_token: 'REFRESH-WABIK' });
});

it('panel połączony ze zgodą na zwroty: „Chcę” odmawia, wiązanie zamknięte', async () => {
  const p = polaczonePanelu({ tokenZeZwrotami: true });
  daneAllegro(await p.zwrotyPieniedzyAllegro.sprawdzAplikacje(p.k.klucz, aktorAllegro));
  expect(p.zwrotyPieniedzyAllegro.stan(p.k.klucz)).toMatchObject({ zgoda: true, wolnoWiazac: false });
  expect(p.zwrotyPieniedzyAllegro.chce(p.k.klucz, aktorAllegro)).toMatchObject({ ok: false, kod: 'konflikt' });
  expect(await p.autoryzacjaAllegro.rozpocznijDevice(p.k.klucz, aktorAllegro, 'A')).toMatchObject({
    ok: false,
    kod: 'konflikt',
  });
});
