// Strażnik: komentarze i tytuły testów nie opisują zdarzeń z jednej instalacji („zmierzone na produkcji”,
// „prawdziwe zamówienie”, „decyzja właściciela”). Wzorce i zasięg: tests/pomoc/komentarze-o-instalacji.js.
// Komentarzem jest linia zaczynająca się od `//`, `/*`, `*`, `<%#`, `#` albo `//` po kodzie poza napisem;
// tytułem — stała część pierwszego argumentu `describe`/`it`/`test` w tej samej linii.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { trafienia, naruszeniaPliku, plikiDoSprawdzenia } from '../pomoc/komentarze-o-instalacji.js';

const KORZEN = fileURLToPath(new URL('../../', import.meta.url));

describe('komentarze bez opisów jednej instalacji', () => {
  it.each([
    ['// Zmierzone na produkcji: zamówienie wisiało na liście.'],
    ['// Kształt z prawdziwego zamówienia sklepu.'],
    ['* decyzja właściciela: bez ekranu wyboru'],
    ['// pomiar na żywym koncie Allegro'],
    ['// właściciel poprosił o strzałki przy ilości'],
  ])('wzorzec łapie: %s', (tekst) => {
    expect(trafienia(tekst)).not.toEqual([]);
  });

  it.each([
    ['// OMS_TRYB=produkcja włącza pollery'],
    ['// tryb produkcyjny bez atrap'],
    ['// za atrapą stoi PRAWDZIWY klient Allegro (obiekt z src/oms/allegro)'],
    ['// właściciel konta Allegro nadaje paczkę'],
  ])('wzorzec przepuszcza: %s', (tekst) => {
    expect(trafienia(tekst)).toEqual([]);
  });

  it('napis w kodzie nie jest komentarzem, tytuł testu jest sprawdzany', () => {
    expect(naruszeniaPliku("const a = 'dane z produkcji'; // zwykły komentarz")).toEqual([]);
    expect(naruszeniaPliku("it('przypadek z produkcji', () => {});")).toHaveLength(1);
    expect(naruszeniaPliku('const u = "http://x"; // zmierzone na produkcji')).toHaveLength(1);
  });

  it('w src/, tests/, scripts/ i deploy/ nie ma takich komentarzy ani tytułów', () => {
    const pliki = plikiDoSprawdzenia(KORZEN);
    expect(pliki.length).toBeGreaterThan(500);
    const naruszenia = [];
    for (const p of pliki) {
      for (const n of naruszeniaPliku(fs.readFileSync(path.join(KORZEN, p), 'utf8'))) {
        naruszenia.push(`${p}:${n.linia} [${n.wzorce.join(', ')}] ${n.tekst}`);
      }
    }
    expect(naruszenia).toEqual([]);
  });
});
