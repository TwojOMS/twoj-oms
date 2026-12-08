import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const tar = process.platform === 'win32' ? 'C:/Windows/System32/tar.exe' : 'tar';
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function rozpakuj(repozytorium: string, commit: string, katalog: string) {
  const wyjscie = path.join(katalog, `wydanie-${commit.slice(0, 12)}`);
  execFileSync(process.execPath, ['scripts/paczka-klienta.mjs', '--commit', commit, '--wyjscie', wyjscie], {
    cwd: repozytorium,
  });
  const nazwa = `oms-${commit.slice(0, 12)}`;
  const archiwum = path.join(wyjscie, `${nazwa}.tar.gz`);
  const lista = execFileSync(tar, ['-tzf', archiwum], { encoding: 'utf8' })
    .split(/\r?\n/)
    .filter((plik) => plik && !plik.endsWith('/'))
    .map((plik) => plik.slice(nazwa.length + 1));
  const czytaj = (plik: string) => execFileSync(tar, ['-xOzf', archiwum, `${nazwa}/${plik}`], { encoding: 'utf8' });
  return { archiwum, nazwa, lista, czytaj };
}

it('paczka usuwa pliki, wpis konfiguracji i zależność modułu z listy pakowanego commita', () => {
  const katalog = fs.mkdtempSync(path.join(os.tmpdir(), 'paczka-moduly-'));
  const zapisz = (plik: string, dane: string) => {
    const cel = path.join(katalog, plik);
    fs.mkdirSync(path.dirname(cel), { recursive: true });
    fs.writeFileSync(cel, dane);
  };
  try {
    git(katalog, 'init', '-q');
    zapisz('src/oms.js', '// wspólny punkt wejścia\n');
    zapisz('src/moduly/przyklad/modul.ts', 'export const nazwa = "przyklad";\n');
    zapisz('deploy/klient/Dockerfile', '# dockerfile\n');
    zapisz('deploy/klient/compose.yaml', 'services: {}\n');
    zapisz('package-lock.json', '{}\n');
    zapisz('package.json', '{"dependencies":{"prywatny-pakiet":"1.0.0","wspolny-pakiet":"2.0.0"}}\n');
    zapisz('docs/konfiguracja.json', '{"zmienne":[{"nazwa":"OMS_PRZYKLAD"},{"nazwa":"OMS_WSPOLNE"}]}\n');
    zapisz('docs/zmienne.md', '| OMS_PRZYKLAD | Prywatna |\n| OMS_WSPOLNE | Wspólna |\n');
    const lista = 'docs/wyciecie/przyklad.txt';
    zapisz(
      lista,
      'src/moduly/przyklad/\nkonfiguracja :: OMS_PRZYKLAD\ndocs/zmienne.md :: | OMS_PRZYKLAD | Prywatna |\npakiet :: prywatny-pakiet\n',
    );
    git(katalog, 'add', '.');
    git(katalog, '-c', 'user.name=Test paczki', '-c', 'user.email=paczka@example.invalid', 'commit', '-qm', 'Moduł');
    const commit = git(katalog, 'rev-parse', 'HEAD');
    // Generator znajduje się w katalogu testowym, ale lista z kopii roboczej jest celowo inna.
    zapisz(lista, 'src/oms.js\n');
    for (const skrypt of ['paczka-klienta.mjs', 'wytnij-moduly-prywatne.mjs']) {
      fs.mkdirSync(path.join(katalog, 'scripts'), { recursive: true });
      fs.copyFileSync(path.join(repo, 'scripts', skrypt), path.join(katalog, 'scripts', skrypt));
    }
    const paczka = rozpakuj(katalog, commit, katalog);
    expect(paczka.lista).toContain('src/oms.js');
    expect(paczka.lista).not.toContain('src/moduly/przyklad/modul.ts');
    expect(paczka.lista).not.toContain('docs/wyciecie/przyklad.txt');
    expect(paczka.lista).not.toContain('docs/konfiguracja.json');
    expect(paczka.czytaj('docs/zmienne.md')).toBe('| OMS_WSPOLNE | Wspólna |\n');
    expect(JSON.parse(paczka.czytaj('package.json')).dependencies).toEqual({ 'wspolny-pakiet': '2.0.0' });

    // Eksport zachowuje listy, których używają strażnicy wycięcia w kopii.
    git(katalog, 'restore', '--', lista);
    execFileSync(process.execPath, ['scripts/wytnij-moduly-prywatne.mjs', katalog], { cwd: katalog });
    git(katalog, 'add', '-u');
    git(katalog, '-c', 'user.name=Test paczki', '-c', 'user.email=paczka@example.invalid', 'commit', '-qm', 'Eksport');
    const poEksporcie = rozpakuj(katalog, git(katalog, 'rev-parse', 'HEAD'), katalog);
    expect(poEksporcie.lista).toEqual(paczka.lista);
    expect(poEksporcie.czytaj('docs/zmienne.md')).toBe(paczka.czytaj('docs/zmienne.md'));
    expect(poEksporcie.czytaj('package.json')).toBe(paczka.czytaj('package.json'));
  } finally {
    fs.rmSync(katalog, { recursive: true, force: true });
  }
});

it('paczka z listą TwojeFaktury zachowuje dotychczasową listę plików pomniejszoną o pliki modułu', async () => {
  const katalog = fs.mkdtempSync(path.join(os.tmpdir(), 'paczka-tf-'));
  try {
    const commit = git(repo, 'rev-parse', 'HEAD');
    const { plikiPaczki } = await import('../../scripts/paczka-klienta.mjs');
    const wejscie = plikiPaczki(git(repo, 'ls-tree', '-r', '--name-only', commit).split('\n'));
    // Każdy moduł prywatny ma własną listę; wpis zakończony „/” wycina cały katalog.
    const reguly = git(repo, 'ls-tree', '--name-only', commit, 'docs/wyciecie/')
      .split('\n')
      .filter((lista) => lista.endsWith('.txt'))
      .flatMap((lista) => git(repo, 'show', `${commit}:${lista}`).split(/\r?\n/))
      .filter((w) => w && !w.startsWith('#') && !w.includes(' :: '));
    const usuwane = wejscie.filter(
      (p: string) =>
        reguly.some((r) => (r.endsWith('/') ? p.startsWith(r) : p === r)) || /^docs\/twojefaktury.*\.md$/.test(p),
    );
    const paczka = rozpakuj(repo, commit, katalog);
    expect(paczka.lista.sort()).toEqual(
      [...wejscie.filter((p: string) => !usuwane.includes(p)), 'wydanie.json', 'deploy/klient/.env'].sort(),
    );
    expect(paczka.czytaj('docs/modul-faktur.md')).not.toContain('](twojefaktury-ksef.md');
    execFileSync(tar, ['-xzf', paczka.archiwum, '-C', katalog]);
    const modul = path.join(katalog, paczka.nazwa, 'src/moduly/faktury');
    const probaSzwu = path.join(modul, 'sprawdz-szew.mjs');
    fs.writeFileSync(
      probaSzwu,
      "import assert from 'node:assert/strict';\nimport { szewTwojeFaktury } from './wczytaj-szew.ts';\nassert.equal(szewTwojeFaktury, null);\n",
    );
    execFileSync(process.execPath, [probaSzwu]);
  } finally {
    fs.rmSync(katalog, { recursive: true, force: true });
  }
});
