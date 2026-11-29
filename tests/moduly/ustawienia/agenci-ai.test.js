import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { zalozKluczApi } from '../../../src/core/bezpieczenstwo/klucze-api.js';
import { ostatnieWywolaniaMcp, zapiszWywolanieMcp } from '../../../src/moduly/api/mcp/dziennik.js';
import { jako, nowyPanel } from '../../pomoc/panel-konta-testowe.js';

const ekran = '/ustawienia/agenci-ai';
const pomost = `${ekran}/pomost.mjs`;
const klucze = '/ustawienia/klucze-api';
const host = 'polcien.example:8080';
const zakresyAgenta = ['mcp:odczyt', 'zamowienia:odczyt', 'produkty:odczyt', 'stany:odczyt', 'sprzedaz:odczyt'];
let panel;

function zbuduj(env) {
  panel = nowyPanel({ env });
  const id = zalozKonto(panel.db, { login: 'admin', imie: 'Ada', haslo: 'h', rola: 'administrator', admin: true });
  return { ...panel, id };
}

function odczytaj(url, login = 'admin', opcje = {}) {
  return panel.app.inject({
    url,
    remoteAddress: opcje.remoteAddress,
    headers: { accept: 'text/html', host, ...jako(panel.db, login), ...opcje.headers },
  });
}

afterEach(async () => {
  if (!panel) return;
  await panel.app.close();
  panel.db.close();
  panel = undefined;
});

describe('Agenci AI w Ustawieniach', () => {
  it.each([ekran, pomost])('odmawia pracownikowi z dostępem do Ustawień wejścia na %s', async (url) => {
    const { db } = zbuduj();
    zalozKonto(db, { login: 'pracownik', imie: 'Ala', haslo: 'h', rola: 'sprzedaz', ekrany: ['ustawienia'] });
    expect((await odczytaj(url, 'pracownik')).statusCode).toBe(403);
  });

  it('pokazuje adres z żądania, zakładkę i sześć konfiguracji bez sekretu istniejącego klucza', async () => {
    const { db, id } = zbuduj();
    const { klucz, prefiks } = zalozKluczApi(db, {
      nazwa: 'Agent Pracowni Półcień',
      zakresy: zakresyAgenta,
      kontoId: id,
      teraz: new Date().toISOString(),
    });
    const odpowiedz = await odczytaj(ekran);
    expect(odpowiedz.statusCode).toBe(200);
    expect(odpowiedz.body).toMatch(
      /href="\/ustawienia\/klucze-api"[^>]*>Klucze API<\/a>\s*<a[^>]+href="\/ustawienia\/agenci-ai"/,
    );
    expect(odpowiedz.body).toContain(`http://${host}/api/v1/mcp`);
    expect(odpowiedz.body).toContain(`href="${klucze}?agent=1"`);
    expect(odpowiedz.body).toContain(`href="${pomost}"`);
    const konfiguracje = [...odpowiedz.body.matchAll(/<pre[^>]*>\s*<code>([\s\S]*?)<\/code>\s*<\/pre>/g)].map(
      ([, kod]) => kod.replaceAll('&#34;', '"').replaceAll('&#39;', "'"),
    );
    expect(konfiguracje).toHaveLength(6);
    const [claude, codex, cursor, vscode, gemini, desktop] = konfiguracje;
    expect(claude).toContain('claude mcp add --transport http --scope user twoj-oms');
    expect(claude).toContain('Authorization: Bearer $TWOJ_OMS_KLUCZ');
    expect(codex).toContain('bearer_token_env_var = "TWOJ_OMS_KLUCZ"');
    expect(JSON.parse(cursor).mcpServers['twoj-oms'].headers.Authorization).toBe('Bearer ${env:TWOJ_OMS_KLUCZ}');
    expect(JSON.parse(vscode)).toMatchObject({
      inputs: [{ id: 'TWOJ_OMS_KLUCZ', password: true }],
      servers: { 'twoj-oms': { type: 'http', headers: { Authorization: 'Bearer ${input:TWOJ_OMS_KLUCZ}' } } },
    });
    expect(JSON.parse(gemini).mcpServers['twoj-oms']).toMatchObject({
      httpUrl: `http://${host}/api/v1/mcp`,
      headers: { Authorization: 'Bearer ${TWOJ_OMS_KLUCZ}' },
    });
    expect(JSON.parse(desktop).mcpServers['twoj-oms']).toEqual({
      command: 'node',
      args: ['/ścieżka/twoj-oms-mcp.mjs'],
      env: { TWOJ_OMS_ADRES: `http://${host}`, TWOJ_OMS_KLUCZ: 'TWOJ_OMS_KLUCZ' },
    });
    for (const kod of konfiguracje.slice(0, 5)) expect(kod).toContain(`http://${host}/api/v1/mcp`);
    expect(odpowiedz.body).not.toContain(klucz);
    expect(odpowiedz.body).not.toContain(klucz.slice(`toms_${prefiks}_`.length));
  });

  it('korzysta z adresu przekazanego przez zaufane proxy', async () => {
    zbuduj({ OMS_TRUST_PROXY: '127.0.0.1' });
    const odpowiedz = await odczytaj(ekran, 'admin', {
      remoteAddress: '127.0.0.1',
      headers: {
        'x-forwarded-for': '192.0.2.5',
        'x-forwarded-host': 'oms.polcien.example',
        'x-forwarded-proto': 'https',
      },
    });
    expect(odpowiedz.statusCode).toBe(200);
    expect(odpowiedz.body).toContain('https://oms.polcien.example/api/v1/mcp');
  });

  it.each([
    ['?agent=1', 'Agent AI', zakresyAgenta],
    ['', '', []],
  ])('pokazuje oczekiwane wartości formularza kluczy dla zapytania „%s”', async (query, nazwa, zakresy) => {
    zbuduj();
    const odpowiedz = await odczytaj(`${klucze}${query}`);
    expect(odpowiedz.statusCode).toBe(200);
    expect(odpowiedz.body).toContain(`name="nazwa" required value="${nazwa}"`);
    const zaznaczone = [...odpowiedz.body.matchAll(/name="zakresy" value="([^"]+)"\s+checked\b/g)].map(([, z]) => z);
    expect(zaznaczone.sort()).toEqual([...zakresy].sort());
  });

  it('pokazuje wiersz dziennika z nazwą klucza i czyta dziennik bez opcji', async () => {
    const { db, id } = zbuduj();
    const nazwa = 'Agent Pracowni Półcień';
    const at = new Date().toISOString();
    const { id: kluczId } = zalozKluczApi(db, { nazwa, zakresy: zakresyAgenta, kontoId: id, teraz: at });
    zapiszWywolanieMcp(db, {
      kluczId,
      at,
      narzedzie: 'zamowienia_lista',
      wynik: 'OK',
      czasMs: 12,
      pozycji: 3,
      parametry: [],
    });

    expect(ostatnieWywolaniaMcp(db)).toEqual([
      { at, klucz_nazwa: nazwa, narzedzie: 'zamowienia_lista', wynik: 'OK', czas_ms: 12, pozycji: 3 },
    ]);
    const odpowiedz = await odczytaj(ekran);
    expect(odpowiedz.statusCode).toBe(200);
    expect(odpowiedz.body).toContain('Ostatnie wywołania');
    expect(odpowiedz.body).toMatch(
      /<td>Agent Pracowni Półcień<\/td>\s*<td>zamowienia_lista<\/td>\s*<td>OK<\/td>\s*<td>12 ms<\/td>\s*<td>3<\/td>/,
    );
  });

  it('pokazuje pusty stan dziennika', async () => {
    zbuduj();
    const odpowiedz = await odczytaj(ekran);
    expect(odpowiedz.statusCode).toBe(200);
    expect(odpowiedz.body).toContain('Agent jeszcze nie łączył się z OMS-em.');
  });

  it('pobiera plik pomostu z właściwymi nagłówkami', async () => {
    zbuduj();
    const odpowiedz = await odczytaj(pomost);
    expect(odpowiedz.statusCode).toBe(200);
    expect(odpowiedz.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(odpowiedz.headers['content-disposition']).toBe('attachment; filename="twoj-oms-mcp.mjs"');
    const plik = await readFile(new URL('../../../scripts/twoj-oms-mcp.mjs', import.meta.url));
    expect(odpowiedz.rawPayload.equals(plik)).toBe(true);
  });
});
