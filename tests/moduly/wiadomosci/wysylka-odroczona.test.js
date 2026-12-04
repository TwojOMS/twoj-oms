import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { wykonajMigracje } from '../../../src/core/baza.ts';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zapiszDowod } from '../../../src/oms/db/allegro-watki.js';
import { modulWiadomosci } from '../../../src/moduly/wiadomosci/modul.ts';
import { sprawdzPlik } from '../../../src/moduly/wiadomosci/zalaczniki.js';
import * as wysylka from '../../../src/moduly/wiadomosci/services/wysylka-odroczona.js';
import * as zegary from '../../../src/moduly/wiadomosci/zegary.ts';

const START = new Date('2026-09-10T18:00:00.000Z');
const TERMIN = '2026-09-10T18:00:03.000Z';
const KANAL = 'allegro_fikcyjny';
const TRESC = 'Abażur lniany jest już gotowy.';

describe('wysyłka odroczona', () => {
  let db, klient, zatrzymania, katalog;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    db = openOmsDb(':memory:');
    wykonajMigracje(db, [modulWiadomosci]);
    zatrzymania = [];
    klient = {
      wyslijWiadomosc: vi.fn().mockResolvedValue({ id: 'wiadomosc' }),
      wyslijWiadomoscWSprawie: vi.fn().mockResolvedValue({ id: 'czat' }),
      deklarujZalacznikWiadomosci: vi.fn().mockResolvedValue({ id: 'zalacznik' }),
      wgrajZalacznikWiadomosci: vi.fn().mockResolvedValue({ id: 'zalacznik' }),
    };
  });

  afterEach(async () => {
    for (const zatrzymaj of zatrzymania) await zatrzymaj();
    vi.useRealTimers();
    db.close();
    if (katalog) await rm(katalog, { recursive: true, force: true });
    katalog = undefined;
  });

  function usluga() {
    const u = wysylka.createWysylkaOdroczona({ db, klienci: { [KANAL]: klient }, katalog });
    zatrzymania.push(u.zatrzymaj);
    return u;
  }

  function kolejkuj(threadId = 'watek') {
    const { id } = zapiszDowod(db, { kanal: KANAL, threadId, rodzaj: 'reczna', tresc: TRESC });
    db.prepare('UPDATE allegro_odpowiedzi SET wyslij_po = ? WHERE id = ?').run(TERMIN, id);
    return id;
  }

  function wiersz(id) {
    return db.prepare('SELECT * FROM allegro_odpowiedzi WHERE id = ?').get(id);
  }

  it('cofa przed terminem i zachowuje treść bez wysyłki także po restarcie', async () => {
    const id = kolejkuj();
    const u = usluga();
    u.zaplanuj(id);
    expect(await u.cofnij(id)).toBe(true);
    expect(wiersz(id)).toMatchObject({ tresc: TRESC, cofnieta_at: START.toISOString(), wyslany_at: null });
    await vi.advanceTimersByTimeAsync(3000);
    await usluga().przebieg();
    expect(klient.wyslijWiadomosc).not.toHaveBeenCalled();
  });

  it('w chwili terminu cofa, dopóki wiersz nie jest przejęty', () => {
    const id = kolejkuj();
    const przejety = kolejkuj('kolejny');
    db.prepare('UPDATE allegro_odpowiedzi SET przejeta_at = ? WHERE id = ?').run(TERMIN, przejety);
    vi.setSystemTime(TERMIN);
    const u = usluga();
    expect(u.cofnij(id)).toBe(true);
    expect(wiersz(id).cofnieta_at).toBe(TERMIN);
    expect(u.cofnij(przejety)).toBe(false);
    expect(wiersz(przejety).cofnieta_at).toBeNull();
  });

  it('po restarcie cofa zaległą odpowiedź, dopóki żaden przebieg jej nie przejął', async () => {
    const id = kolejkuj();
    vi.setSystemTime(new Date(Date.parse(TERMIN) + 1000));
    const poRestarcie = usluga();
    expect(poRestarcie.cofnij(id)).toBe(true);
    await poRestarcie.przebieg();
    expect(klient.wyslijWiadomosc).not.toHaveBeenCalled();
    expect(wiersz(id)).toMatchObject({ cofnieta_at: new Date().toISOString(), przejeta_at: null, wyslany_at: null });
  });

  it('przejęcie przez przebieg wygrywa z cofnięciem jeszcze przed wynikiem Allegro', async () => {
    const id = kolejkuj();
    const odpowiedzAllegro = Promise.withResolvers();
    klient.wyslijWiadomosc.mockReturnValue(odpowiedzAllegro.promise);
    vi.setSystemTime(TERMIN);
    const wToku = usluga().przebieg();
    try {
      expect(wiersz(id)).toMatchObject({ przejeta_at: TERMIN, wyslany_at: null });
      expect(usluga().cofnij(id)).toBe(false);
      expect(wiersz(id).cofnieta_at).toBeNull();
    } finally {
      odpowiedzAllegro.resolve({ id: 'wiadomosc' });
      await wToku;
    }
  });

  it('timer wysyła dopiero po trzech sekundach i nie podtrzymuje procesu', async () => {
    const id = kolejkuj();
    expect(wysylka.SEKUNDY_COFNIECIA).toBe(3);
    const ustaw = vi.spyOn(globalThis, 'setTimeout');
    try {
      usluga().zaplanuj(id);
      expect(ustaw.mock.results[0].value.hasRef()).toBe(false);
      await vi.advanceTimersByTimeAsync(2999);
      expect(klient.wyslijWiadomosc).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(klient.wyslijWiadomosc).toHaveBeenCalledExactlyOnceWith('watek', TRESC);
    } finally {
      ustaw.mockRestore();
    }
  });

  it('po zatrzymaniu timerów nowa usługa dosyła zaległą odpowiedź raz i pomija przyszłą', async () => {
    const id = kolejkuj();
    const przyszly = kolejkuj('kolejny');
    db.prepare('UPDATE allegro_odpowiedzi SET wyslij_po = ? WHERE id = ?').run('2026-09-10T18:00:04.000Z', przyszly);
    const u = usluga();
    u.zaplanuj(id);
    await u.zatrzymaj();
    await vi.advanceTimersByTimeAsync(3000);
    expect(klient.wyslijWiadomosc).not.toHaveBeenCalled();
    const poRestarcie = usluga();
    await poRestarcie.przebieg();
    await poRestarcie.przebieg();
    expect(klient.wyslijWiadomosc).toHaveBeenCalledExactlyOnceWith('watek', TRESC);
    expect(wiersz(id)).toMatchObject({ wyslany_at: TERMIN, blad: null });
    expect(wiersz(przyszly).wyslany_at).toBeNull();
  });

  it('timer i przebieg równocześnie wysyłają tylko raz', async () => {
    const id = kolejkuj();
    const u = usluga();
    const wyslanie = Promise.withResolvers();
    klient.wyslijWiadomosc.mockReturnValue(wyslanie.promise);
    // Najpierw przebieg przejmuje wpis, a timer próbuje go wysłać przed odpowiedzią Allegro.
    const drugi = usluga();
    let przebieg;
    setTimeout(() => {
      przebieg = drugi.przebieg();
    }, 3000);
    u.zaplanuj(id);
    await vi.advanceTimersByTimeAsync(3000);
    wyslanie.resolve({ id: 'wiadomosc' });
    await przebieg;
    expect(klient.wyslijWiadomosc).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['już wysłanego wpisu bez znacznika przejęcia', 'wyslany_at'],
    ['cofniętego wpisu z timerem w innym procesie', 'cofnieta_at'],
  ])('timer nie wysyła %s', async (_opis, kolumna) => {
    const id = kolejkuj();
    usluga().zaplanuj(id);
    db.prepare(`UPDATE allegro_odpowiedzi SET ${kolumna} = ? WHERE id = ?`).run(START.toISOString(), id);
    await vi.advanceTimersByTimeAsync(3000);
    expect(klient.wyslijWiadomosc).not.toHaveBeenCalled();
  });

  it('zapisuje błąd Allegro i po restarcie nie ponawia przejętej próby', async () => {
    const id = kolejkuj();
    klient.wyslijWiadomosc.mockRejectedValue(new Error('Allegro: HTTP 500'));
    vi.setSystemTime(TERMIN);
    await usluga().przebieg();
    await usluga().przebieg();
    expect(klient.wyslijWiadomosc).toHaveBeenCalledTimes(1);
    expect(wiersz(id)).toMatchObject({ wyslany_at: null, przejeta_at: TERMIN, blad: 'Allegro: HTTP 500' });
  });

  it('brak zapisanego załącznika kończy próbę błędem bez wysyłania częściowej odpowiedzi', async () => {
    katalog = await mkdtemp(join(tmpdir(), 'odroczone-'));
    const id = kolejkuj();
    const plik = sprawdzPlik('abazur.pdf', Buffer.from('%PDF-1.4'));
    db.prepare(
      'INSERT INTO allegro_odpowiedzi_zalaczniki(odpowiedz_id,nazwa,mime,rozmiar,sha256) VALUES(?,?,?,?,?)',
    ).run(id, plik.nazwa, plik.mime, plik.rozmiar, plik.sha256);
    vi.setSystemTime(TERMIN);
    await usluga().przebieg();
    expect(klient.deklarujZalacznikWiadomosci).not.toHaveBeenCalled();
    expect(klient.wyslijWiadomosc).not.toHaveBeenCalled();
    expect(wiersz(id)).toMatchObject({ wyslany_at: null, blad: 'Brak załącznika zgodnego z manifestem wysyłki.' });
    expect(db.prepare('SELECT stan FROM allegro_odpowiedzi_zalaczniki WHERE odpowiedz_id = ?').get(id).stan).toBe(
      'blad',
    );
  });

  it.each(['watek', 'sprawa:reklamacja'])('po restarcie wysyła odpowiedź i załącznik dla %s', async (threadId) => {
    katalog = await mkdtemp(join(tmpdir(), 'odroczone-'));
    const id = kolejkuj(threadId);
    const plik = sprawdzPlik('abazur.pdf', Buffer.from('%PDF-1.4'));
    await wysylka.zapiszPlikZalacznika(katalog, plik.sha256, plik.bajty);
    db.prepare(
      'INSERT INTO allegro_odpowiedzi_zalaczniki(odpowiedz_id,nazwa,mime,rozmiar,sha256) VALUES(?,?,?,?,?)',
    ).run(id, plik.nazwa, plik.mime, plik.rozmiar, plik.sha256);
    vi.setSystemTime(TERMIN);
    await usluga().przebieg();
    if (threadId.startsWith('sprawa:')) {
      expect(klient.wyslijWiadomoscWSprawie).toHaveBeenCalledExactlyOnceWith('reklamacja', TRESC, [
        expect.objectContaining(plik),
      ]);
      expect(klient.wyslijWiadomosc).not.toHaveBeenCalled();
    } else {
      expect(klient.deklarujZalacznikWiadomosci).toHaveBeenCalledExactlyOnceWith(plik.nazwa, plik.rozmiar);
      expect(klient.wgrajZalacznikWiadomosci).toHaveBeenCalledExactlyOnceWith('zalacznik', plik.bajty, plik.mime);
      expect(klient.wyslijWiadomosc).toHaveBeenCalledExactlyOnceWith('watek', TRESC, ['zalacznik']);
    }
    expect(wiersz(id).wyslany_at).toBe(TERMIN);
    expect(db.prepare('SELECT stan FROM allegro_odpowiedzi_zalaczniki WHERE odpowiedz_id = ?').get(id).stan).toBe(
      'wgrany',
    );
  });
});

it('zegar uruchamia przebieg co 15 sekund i loguje jego błędy', async () => {
  const przebieg = vi.fn().mockRejectedValue(new Error('baza niedostępna'));
  const log = vi.fn();
  const zegar = zegary.zegarWysylkiOdroczonej({ wysylkaOdroczona: { przebieg }, log });
  expect(zegar.odstepMs).toBe(15000);
  await zegar.przebieg();
  expect(przebieg).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledWith(expect.stringContaining('wysyłka odroczona'), 'baza niedostępna');
});

it('zegar wysyłki uruchamia pierwszy przebieg od razu po starcie', () => {
  const zegar = zegary.zegarWysylkiOdroczonej({ wysylkaOdroczona: { przebieg: vi.fn() }, log: vi.fn() });
  expect(zegar.naStarcie).toBe(true);
});
