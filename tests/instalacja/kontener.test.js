import { wzorzecNazw } from '../pomoc/skroty-nazw-firmy.js';
// Instalacja OMS w Dockerze u klienta — compose, obraz, pierwszy start i paczka wydania.
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const KLIENT = path.join(ROOT, 'deploy/klient');
const compose = () => fs.readFileSync(path.join(KLIENT, 'compose.yaml'), 'utf8');
const dockerfile = () => fs.readFileSync(path.join(KLIENT, 'Dockerfile'), 'utf8');
const katalogi = [];
function katalog() {
  const p = fs.mkdtempSync(path.join(os.tmpdir(), 'oms-kontener-'));
  katalogi.push(p);
  return p;
}
afterEach(() => {
  for (const p of katalogi.splice(0)) fs.rmSync(p, { recursive: true, force: true });
});

// Wycinek jednej usługi z compose.yaml (wcięcie 2 spacje) — bez parsera YAML w zależnościach.
function usluga(nazwa) {
  const linie = compose().split(/\r?\n/);
  const start = linie.indexOf(`  ${nazwa}:`);
  if (start < 0) throw new Error('Brak usługi ' + nazwa);
  const koniec = linie.findIndex((l, i) => i > start && /^ {2}\S/.test(l));
  return linie.slice(start, koniec < 0 ? undefined : koniec).join('\n');
}

describe('compose i obraz klienta', () => {
  it('jest neutralny: zero nazw firmy autora, kanałów i adresów sieci domowej', () => {
    for (const tekst of [
      compose(),
      dockerfile(),
      ...['diagnostyka.sh', 'aktualizuj.sh', 'kopia.mjs'].map((p) => fs.readFileSync(path.join(KLIENT, p), 'utf8')),
    ]) {
      expect(
        wzorzecNazw(
          [
            {
              'wzor': '\\p{L}{8}',
              'skrot': '3876cd847a24f6d3a8f3542919b9f6545e500e2eea8583bb58583508cefe9a57',
              'bezWielkosci': true,
            },
            {
              'wzor': '\\p{L}{8}',
              'skrot': 'a2ac0b2e157811634f85a0cd5e7ec6ae46b6123e724924eba975ef822566f72e',
              'bezWielkosci': true,
            },
            {
              'wzor': '\\p{L}{7}',
              'skrot': 'bbad42404dae7eccdb5c9da096a448d035cbe65c428a1f58cad5e8617dff6d6a',
              'bezWielkosci': true,
            },
            {
              'wzor': '\\p{L}{7}',
              'skrot': '621ff5bc8c1a1c6efc971f9b84d23fd0cd4d1253e9591b25270647d40c165c4b',
              'bezWielkosci': true,
            },
          ],
          /zetaklient|synology|volume1|192\.168|panel-zamowien/i,
        ).test(tekst),
      ).toBe(false);
    }
  });

  it('usługi wstają same po restarcie, dane leżą w /opt/oms według planu aktualizatora', () => {
    expect(compose()).toMatch(/^name: oms$/m);
    for (const nazwa of ['oms', 'kopia']) {
      const u = usluga(nazwa);
      expect(u).toContain('restart: unless-stopped');
      expect(u).toContain('- /opt/oms/data:/opt/oms/data');
    }
    expect(usluga('oms')).toContain('container_name: oms\n');
    expect(usluga('kopia')).toContain('container_name: oms-kopia');
    expect(usluga('kopia')).toContain('- /opt/oms/backups:/opt/oms/backups');
    // Kopia klienta (kopia.mjs) zamiast pętli produkcji: archiwum plików z rotacją, nośnik zewnętrzny.
    expect(usluga('kopia')).toContain('OMS_KOPIE_KATALOG: /opt/oms/backups');
    expect(usluga('kopia')).toContain('OMS_DB_PATH: /opt/oms/data/oms.sqlite');
    expect(usluga('kopia')).toContain('OMS_ETYKIETY_KATALOG: /opt/oms/data/etykiety');
    expect(usluga('kopia')).toContain('OMS_PROFORMY_KATALOG: /opt/oms/data/proformy');
    expect(usluga('kopia')).not.toContain('UPLOAD_DIR');
    expect(usluga('kopia')).toContain('path: /opt/oms/config/kopia.env');
    expect(usluga('kopia')).not.toContain('oms.env');
    // Nośnik zewnętrzny: zapis tylko w kontenerze kopii; rslave — pendrive podłączony po starcie też widoczny.
    expect(usluga('kopia')).toMatch(
      /- type: bind\n {8}source: \/opt\/oms\/kopia-zewnetrzna\n {8}target: \/opt\/oms\/kopia-zewnetrzna\n {8}bind: \{ propagation: rslave, create_host_path: true \}/,
    );
    expect(usluga('oms')).toMatch(
      /- type: bind\n {8}source: \/opt\/oms\/kopia-zewnetrzna\n {8}target: \/opt\/oms\/kopia-zewnetrzna\n {8}read_only: true\n(.*\n)* {8}bind: \{ propagation: rslave, create_host_path: true \}/,
    );
    // OMS widzi kopie tylko do odczytu i ma włączony nadzór kopii w /health.
    expect(usluga('oms')).toContain('- /opt/oms/backups:/opt/oms/backups:ro');
    expect(usluga('oms')).toContain('OMS_KOPIE_KATALOG: /opt/oms/backups');
    expect(usluga('oms')).toContain('path: /opt/oms/config/kopia.env');
    expect(usluga('oms')).toContain('start_interval: 5s');
    // Przed instalacją kopia nie może wystartować i założyć pustej bazy.
    expect(usluga('kopia')).toMatch(/depends_on:\n {6}oms:\n {8}condition: service_healthy/);
    expect(usluga('kopia')).toContain('command: ["node", "deploy/klient/kopia.mjs", "petla"]');
    // Kopia i instalacja nie potrzebują sieci; instalacja nie wstaje przy `up`.
    expect(usluga('kopia')).toContain('network_mode: none');
    expect(usluga('instalacja')).toContain('network_mode: none');
    expect(usluga('instalacja')).toContain('profiles: [instalacja]');
    expect(usluga('instalacja')).toContain('- /opt/oms/config:/opt/oms/config');
    // Konfiguracja nie jest montowana w działającym OMS — compose czyta ją na hoście.
    expect(usluga('oms')).not.toContain('/opt/oms/config:');
    expect(usluga('oms')).toContain('path: /opt/oms/config/oms.env');
    // Klucz poświadczeń trzecim env_file usługi oms (bez pliku compose nie pada — OMS odmawia startu
    // czytelnym zdaniem). Kopia klucza nie dostaje: kopiuje szyfrogramy, nie klucz.
    expect(usluga('oms')).toMatch(/- path: \/opt\/oms\/config\/klucz\.env\n {8}required: false/);
    expect(usluga('kopia')).not.toContain('klucz.env');
    expect(compose()).toMatch(/^# +\/opt\/oms\/config .*klucz\.env/m);
  });

  it('ścieżki danych OMS są przybite do wolumenu, port wystawiony do LAN, proxy bez zaufania', () => {
    const u = usluga('oms');
    for (const linia of [
      'OMS_DB_PATH: /opt/oms/data/oms.sqlite',
      'OMS_PROFORMY_KATALOG: /opt/oms/data/proformy',
      'OMS_ETYKIETY_KATALOG: /opt/oms/data/etykiety',
      'OMS_ETYKIETY_DIR: /opt/oms/data/etykiety',
      'OMS_PORT: "3001"',
    ]) {
      expect(u).toContain(linia);
    }
    // LAN po IPv4; bez adresu Docker publikuje też [::] — globalny IPv6 bez zapory = panel w internecie.
    expect(u).toContain('- "0.0.0.0:${OMS_PORT_LAN:-3001}:3001"');
    expect(u).not.toMatch(/ports:\s*\n\s*- "?127\.0\.0\.1:/);
    expect(compose()).not.toContain('OMS_TRUST_PROXY');
  });

  it('obraz: lokalny build z etykietą revision, bez roota, bez rejestru', () => {
    expect(compose()).toMatch(/image: oms:\$\{OMS_REVISION:-lokalny\}/);
    expect(compose()).toContain('pull_policy: never');
    expect(usluga('oms')).toMatch(/APP_REVISION: \$\{OMS_REVISION:-nieznana\}/);
    const d = dockerfile();
    // Obraz bazowy przypięty skrótem indeksu (amd64 i arm64).
    expect(d).toMatch(/^FROM node:24-bookworm-slim@sha256:[0-9a-f]{64}$/m);
    expect(d).toContain('LABEL org.opencontainers.image.revision=$APP_REVISION');
    expect(d).toMatch(/^USER 10001:10001$/m);
    expect(d).toContain('COPY package.json wydanie.jso[n] ./');
    // Wszystko, czego używa compose i instalacja, jest w obrazie.
    for (const plik of [
      'scripts/instalacja-kontener.mjs',
      'scripts/instalacja-demo.mjs',
      'scripts/instalacja-proba.mjs',
      'scripts/instalacja-przygotuj.mjs',
      'scripts/instalacja-wspolne.mjs',
      'scripts/sekrety.mjs',
    ]) {
      expect(d).toContain(plik);
    }
    expect(d).toContain('COPY deploy/klient/kopia.mjs ./deploy/klient/kopia.mjs');
  });

  // Obraz instaluje `npm ci --omit=dev` z locka — wersje z poprawkami bezpieczeństwa muszą być w nim przypięte.
  it('lock obrazu: zależności runtime w wersjach z poprawkami, semver bez ReDoS', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
    const oczekiwane = {
      fastify: '5.12.10',
      '@fastify/multipart': '10.1.10',
      nodemailer: '10.6.8',
    };
    for (const [nazwa, wersja] of Object.entries(oczekiwane)) {
      expect(pkg.dependencies[nazwa], nazwa).toBe(wersja);
      expect(lock.packages[`node_modules/${nazwa}`].version, nazwa).toBe(wersja);
    }
    const liczby = (w) => w.split('.').map(Number);
    const semvery = Object.entries(lock.packages).filter(([p]) => /(^|\/)node_modules\/semver$/.test(p));
    expect(semvery.length).toBeGreaterThan(0);
    for (const [p, { version }] of semvery) {
      const [a, b, c] = liczby(version);
      expect(a > 7 || (a === 7 && (b > 8 || (b === 8 && c >= 6))), `${p}@${version}`).toBe(true);
    }
  });
});

describe('pierwszy start w kontenerze (instalacja-kontener.mjs)', () => {
  const skrypt = path.join(ROOT, 'scripts/instalacja-kontener.mjs');
  function uruchom(dane, konfiguracja, port, env = {}) {
    return spawnSync(process.execPath, [skrypt, '--port', String(port)], {
      encoding: 'utf8',
      timeout: 120_000,
      env: { ...process.env, OMS_KATALOG_DANYCH: dane, OMS_KATALOG_KONFIGURACJI: konfiguracja, ...env },
    });
  }

  it('robi próbę i demo istniejącymi skryptami, a konfigurację i konto przenosi do katalogu konfiguracji', () => {
    const baza = katalog();
    const dane = path.join(baza, 'data');
    const konfiguracja = path.join(baza, 'config');
    fs.mkdirSync(dane);
    fs.mkdirSync(konfiguracja);
    const wynik = uruchom(dane, konfiguracja, 39160, {
      OMS_PASS: 'cudzy-sekret',
      ALLEGRO_CLIENT_SECRET: 'cudzy-sekret',
    });
    expect(wynik.status, wynik.stderr).toBe(0);
    expect(wynik.stdout).toContain('instalacja-zakonczona');
    // „co dalej” dla człowieka, JSON nadal ostatnią linią (instrukcja Dockera: „Kończy się wierszem…”).
    expect(JSON.parse(wynik.stdout.trim().split(/\r?\n/).at(-1)).status).toBe('instalacja-zakonczona');
    expect(wynik.stdout).toContain('sudo docker compose up -d');
    expect(wynik.stdout).toContain(':39160/login');
    expect(wynik.stdout).toContain(path.join(konfiguracja, 'administrator-proby.env'));
    // Sekret żyje w jednym miejscu: katalog danych (kopie zapasowe) nie ma pliku env ani hasła admina.
    for (const plik of ['proba.env', 'administrator-proby.env', 'produkcja.env.example'])
      expect(fs.existsSync(path.join(dane, plik))).toBe(false);
    const env = fs.readFileSync(path.join(konfiguracja, 'oms.env'), 'utf8');
    expect(env).toContain('OMS_TRYB=proba\n');
    expect(env).toContain(`OMS_DB_PATH=${path.join(dane, 'oms.sqlite')}\n`);
    expect(env).toContain('OMS_KANALY=[]\n');
    expect(env).not.toContain('cudzy-sekret');
    const admin = fs.readFileSync(path.join(konfiguracja, 'administrator-proby.env'), 'utf8');
    expect(admin).toMatch(/^login=administrator-proby\nhaslo=\S{20,}\n$/);
    expect(fs.readFileSync(path.join(konfiguracja, 'produkcja.env.example'), 'utf8')).toContain(
      'OMS_SPRZEDAWCA_NIP=\n',
    );
    const haslo = /haslo=(.+)/.exec(admin)[1];
    const serwis = /OMS_PASS=(.+)/.exec(env)[1];
    for (const sekret of [haslo, serwis, 'cudzy-sekret'])
      expect(`${wynik.stdout}${wynik.stderr}`).not.toContain(sekret);
    const db = new DatabaseSync(path.join(dane, 'oms.sqlite'), { readOnly: true });
    try {
      expect(db.prepare('PRAGMA integrity_check').get().integrity_check).toBe('ok');
      expect(db.prepare("SELECT count(*) AS n FROM zamowienia WHERE numer LIKE 'DEMO-%'").get().n).toBe(3);
      expect(db.prepare("SELECT login FROM konta WHERE login='administrator-proby'").get()?.login).toBe(
        'administrator-proby',
      );
    } finally {
      db.close();
    }
    // Klucz poświadczeń powstaje od razu w katalogu konfiguracji — nigdy w katalogu danych (kopie),
    // nigdy na ekranie; wynik podaje ścieżkę pliku i każe go zapisać w menedżerze haseł.
    const plikKlucza = path.join(konfiguracja, 'klucz.env');
    const klucz = /^OMS_KLUCZ_SEKRETOW=([A-Za-z0-9_-]{43})$/m.exec(fs.readFileSync(plikKlucza, 'utf8'))?.[1];
    expect(klucz).toBeTruthy();
    if (process.platform !== 'win32') expect(fs.statSync(plikKlucza).mode & 0o777).toBe(0o600);
    expect(`${wynik.stdout}${wynik.stderr}`).not.toContain(klucz);
    expect(env).not.toContain('OMS_KLUCZ_SEKRETOW');
    expect(wynik.stdout).toContain(plikKlucza);
    expect(wynik.stdout).toContain(
      'Zapisz zawartość tego pliku w menedżerze haseł. Bez niego kopia bazy nie odda podłączonych integracji.',
    );
    expect(JSON.parse(wynik.stdout.trim().split(/\r?\n/).at(-1)).kluczPoswiadczen).toBe(plikKlucza);
    const wszystkie = (k) =>
      fs
        .readdirSync(k, { withFileTypes: true })
        .flatMap((e) => (e.isDirectory() ? wszystkie(path.join(k, e.name)) : [path.join(k, e.name)]));
    for (const plik of wszystkie(dane)) {
      expect(path.basename(plik), plik).not.toBe('klucz.env');
      expect(fs.readFileSync(plik).includes(Buffer.from(klucz)), plik).toBe(false);
    }
    // Ponowne uruchomienie na gotowej instalacji: odmowa, klucz bez zmian.
    const przed = fs.readFileSync(plikKlucza);
    const ponownie = uruchom(dane, konfiguracja, 39160);
    expect(ponownie.status).toBe(1);
    expect(ponownie.stderr).toContain('INSTALACJA_ODMOWA_NADPISANIA');
    expect(fs.readFileSync(plikKlucza)).toEqual(przed);
  }, 120_000);

  it('istniejący prawidłowy klucz przy pustym katalogu danych jest używany, nie nadpisywany', async () => {
    const baza = katalog();
    const dane = path.join(baza, 'data');
    const konfiguracja = path.join(baza, 'config');
    fs.mkdirSync(dane);
    fs.mkdirSync(konfiguracja);
    const klucz = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 11 + 5) % 256)).toString('base64url');
    const plikKlucza = path.join(konfiguracja, 'klucz.env');
    fs.writeFileSync(plikKlucza, `OMS_KLUCZ_SEKRETOW=${klucz}\n`, { mode: 0o600 });
    const przed = fs.readFileSync(plikKlucza);
    const wynik = uruchom(dane, konfiguracja, 39164);
    expect(wynik.status, wynik.stderr).toBe(0);
    expect(fs.readFileSync(plikKlucza)).toEqual(przed);
    expect(`${wynik.stdout}${wynik.stderr}`).not.toContain(klucz);
    const { idKlucza, bajtyKlucza } = await import('../../src/core/bezpieczenstwo/sejf-sekretow.js');
    const { uruchom: sekrety } = await import('../../scripts/sekrety.mjs');
    const linie = [];
    expect(
      sekrety(['sprawdz', '--baza', path.join(dane, 'oms.sqlite')], { OMS_KLUCZ_SEKRETOW: klucz }, (l) =>
        linie.push(l),
      ),
      linie.join('\n'),
    ).toBe(0);
    expect(linie).toContain(`wymagane id kluczy: ${idKlucza(bajtyKlucza(klucz))}`);
  }, 120_000);

  it.each([
    ['pusty', ''],
    ['ucięty', 'OMS_KLUCZ_SEKRETOW=abc'],
  ])('plik klucza %s w konfiguracji = odmowa, dane puste, plik bez zmian', (_n, tresc) => {
    const baza = katalog();
    const dane = path.join(baza, 'data');
    const konfiguracja = path.join(baza, 'config');
    fs.mkdirSync(dane);
    fs.mkdirSync(konfiguracja);
    fs.writeFileSync(path.join(konfiguracja, 'klucz.env'), tresc);
    const wynik = uruchom(dane, konfiguracja, 39165);
    expect(wynik.status).toBe(1);
    expect(wynik.stderr).toMatch(/^INSTALACJA_KLUCZ_ODMOWA: /m);
    expect(fs.readdirSync(dane)).toEqual([]);
    expect(fs.readdirSync(konfiguracja)).toEqual(['klucz.env']);
    expect(fs.readFileSync(path.join(konfiguracja, 'klucz.env'), 'utf8')).toBe(tresc);
  });

  it('odmawia, gdy konfiguracja już istnieje — i nie dotyka katalogu danych', () => {
    const baza = katalog();
    const dane = path.join(baza, 'data');
    const konfiguracja = path.join(baza, 'config');
    fs.mkdirSync(dane);
    fs.mkdirSync(konfiguracja);
    fs.writeFileSync(path.join(konfiguracja, 'oms.env'), 'OMS_TRYB=produkcja\n');
    const wynik = uruchom(dane, konfiguracja, 39161);
    expect(wynik.status).toBe(1);
    expect(wynik.stderr).toContain('INSTALACJA_ODMOWA_NADPISANIA');
    expect(fs.readdirSync(dane)).toEqual([]);
    expect(fs.readFileSync(path.join(konfiguracja, 'oms.env'), 'utf8')).toBe('OMS_TRYB=produkcja\n');
  });

  it('odmawia niepustego katalogu danych bez tworzenia konfiguracji', () => {
    const baza = katalog();
    const dane = path.join(baza, 'data');
    const konfiguracja = path.join(baza, 'config');
    fs.mkdirSync(dane);
    fs.mkdirSync(konfiguracja);
    fs.writeFileSync(path.join(dane, 'oms.sqlite'), 'cudza baza');
    const wynik = uruchom(dane, konfiguracja, 39162);
    expect(wynik.status).toBe(1);
    expect(wynik.stderr).toContain('INSTALACJA_ODMOWA_NADPISANIA');
    expect(fs.readdirSync(konfiguracja)).toEqual([]);
    expect(fs.readFileSync(path.join(dane, 'oms.sqlite'), 'utf8')).toBe('cudza baza');
  });

  it('zgłasza brak katalogu zamiast go tworzyć (właściciela ustawia instrukcja)', () => {
    const baza = katalog();
    const wynik = uruchom(path.join(baza, 'brak'), path.join(baza, 'config-brak'), 39163);
    expect(wynik.status).toBe(1);
    expect(wynik.stderr).toContain('INSTALACJA_KONTENER_BRAK_KATALOGU');
    expect(fs.existsSync(path.join(baza, 'brak'))).toBe(false);
  });
});

describe('paczka wydania dla klienta (paczka-klienta.mjs)', () => {
  const skrypt = path.join(ROOT, 'scripts/paczka-klienta.mjs');
  const tar = process.platform === 'win32' ? 'C:/Windows/System32/tar.exe' : 'tar';
  const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

  it('pakuje listę plików z commita bez modułów prywatnych, wydanie.json z commit/tree i .env z OMS_REVISION', async () => {
    const { plikiPaczki } = await import('../../scripts/paczka-klienta.mjs');
    const commit = git('rev-parse', 'HEAD');
    const tree = git('rev-parse', 'HEAD^{tree}');
    const wyjscie = path.join(katalog(), 'wynik');
    const r = spawnSync(process.execPath, [skrypt, '--commit', commit, '--wyjscie', wyjscie], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 120_000,
    });
    expect(r.status, r.stderr).toBe(0);
    const nazwa = `oms-${commit.slice(0, 12)}`;
    const archiwum = path.join(wyjscie, `${nazwa}.tar.gz`);
    const suma = fs.readFileSync(`${archiwum}.sha256`, 'utf8');
    expect(suma).toBe(`${createHash('sha256').update(fs.readFileSync(archiwum)).digest('hex')}  ${nazwa}.tar.gz\n`);
    // Root rozpakowuje tryby wiernie: żaden wpis nie może być zapisywalny dla grupy ani innych.
    const szczegoly = execFileSync(tar, ['-tvzf', archiwum], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
      .split(/\r?\n/)
      .filter(Boolean);
    expect(szczegoly.length).toBeGreaterThan(400);
    for (const wpis of szczegoly) expect(wpis).toMatch(/^(-rw-r--r--|drwxr-xr-x)\s.*root.*root/);
    const rozpakowane = path.join(katalog(), 'x');
    fs.mkdirSync(rozpakowane);
    execFileSync(tar, ['-xzf', archiwum, '-C', rozpakowane]);
    const korzen = path.join(rozpakowane, nazwa);
    const lista = (k, p = '') =>
      fs
        .readdirSync(path.join(k, p), { withFileTypes: true })
        .flatMap((e) => (e.isDirectory() ? lista(k, path.posix.join(p, e.name)) : [path.posix.join(p, e.name)]));
    const wGicie = git('ls-tree', '-r', '--name-only', '--full-tree', commit).split('\n');
    // Kopia publiczna nie ma modułów prywatnych ani list wycięcia — paczka to pełna lista plików z commita.
    const plan = { operacje: new Set(), edycje: new Map() };
    const wzgledna = (cel) => path.relative(fs.realpathSync(ROOT), cel).split(path.sep).join('/');
    const wyciete = [...plan.operacje].map(wzgledna);
    const przyciete = new Set([...plan.edycje.keys()].map(wzgledna));
    const czyWyciety = (plik) => wyciete.some((w) => plik === w || plik.startsWith(`${w}/`));
    const pelna = plikiPaczki(wGicie);
    const oczekiwane = pelna.filter((plik) => !czyWyciety(plik));
    expect(oczekiwane).toEqual(pelna);
    expect(lista(korzen).sort()).toEqual([...oczekiwane, 'wydanie.json', 'deploy/klient/.env'].sort());
    for (const wymagany of [
      'package.json',
      'package-lock.json',
      'src/oms.js',
      'scripts/instalacja-demo.mjs',
      'deploy/klient/aktualizuj.sh',
      'deploy/klient/kopia.mjs',
    ]) {
      expect(oczekiwane).toContain(wymagany);
    }
    // Porównanie bajtów z obiektami gita (niezależnie od pakowacza): odcisk blobu = sha1("blob N\0" + bajty).
    const bloby = new Map(
      execFileSync('git', ['ls-tree', '-r', '--full-tree', commit], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      })
        .split('\n')
        .filter(Boolean)
        .map((w) => {
          const [meta, plik] = w.split('\t');
          return [plik, meta.split(' ')[2]];
        }),
    );
    for (const plik of oczekiwane.filter((p) => !przyciete.has(p))) {
      const bajty = fs.readFileSync(path.join(korzen, plik));
      const odcisk = createHash('sha1')
        .update(Buffer.concat([Buffer.from(`blob ${bajty.length}\0`), bajty]))
        .digest('hex');
      expect(odcisk, plik).toBe(bloby.get(plik));
    }
    expect(
      oczekiwane.some((p) => /(^|\/)(\.env|node_modules|\.git)(\/|$)|\.sqlite$|^tests\/|^docs\/prz|mutacje/.test(p)),
    ).toBe(false);
    const wydanie = JSON.parse(fs.readFileSync(path.join(korzen, 'wydanie.json'), 'utf8'));
    expect(wydanie.commit).toBe(commit);
    expect(wydanie.tree).toBe(tree);
    expect(wydanie.podpisane).toBe(false);
    expect(fs.readFileSync(path.join(korzen, 'deploy/klient/.env'), 'utf8')).toMatch(
      new RegExp(`^# .*\\nOMS_REVISION=${commit}\\n$`),
    );
  }, 120_000);

  it('odmawia istniejącego katalogu wyjścia i niepełnego commita', () => {
    const istniejacy = katalog();
    const r1 = spawnSync(process.execPath, [skrypt, '--commit', git('rev-parse', 'HEAD'), '--wyjscie', istniejacy], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(r1.status).toBe(1);
    const r2 = spawnSync(process.execPath, [skrypt, '--commit', 'HEAD', '--wyjscie', path.join(istniejacy, 'nowy')], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(r2.status).toBe(1);
    expect(fs.existsSync(path.join(istniejacy, 'nowy'))).toBe(false);
  });
});
