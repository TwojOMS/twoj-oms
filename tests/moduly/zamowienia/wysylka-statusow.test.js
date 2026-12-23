import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { modulRdzen } from '../../../src/moduly/rdzen/modul.ts';
import { createModulZamowienia } from '../../../src/moduly/zamowienia/modul.ts';
import { createSyncSklep } from '../../../src/moduly/zamowienia/services/sync-sklep.js';
import { sprzatnijOdeslania, zakonczOdeslanie } from '../../../src/oms/db/odeslania-statusow.js';
import {
  createWysylkaStatusow,
  ROWNOLEGLE_NA_KANAL,
  ROWNOLEGLE_LACZNIE,
  MAKS_PROB_PRZECIAZENIA,
  PRZERWA_DOMYSLNA_S,
  PRZERWA_MAKS_S,
  KODY_PRZECIAZENIA,
} from '../../../src/moduly/zamowienia/services/wysylka-statusow.js';

// Kolejka odesłań statusu: sztuczny `syncSklep` ze sterowanymi obietnicami i wstrzykiwany zegar —
// test niczego naprawdę nie przeczekuje.

const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const SKLEP_A = 'woo_polcien';
const SKLEP_B = 'woo_cieniowka';
const KANAL_C = 'allegro_x';

let db;
let nr;
let zegar;
const teraz = () => new Date(zegar);
const iso = (ms) => new Date(ms).toISOString();

// Identyfikatory zamówień celowo inne niż identyfikatory wierszy kolejki (te liczą się od 1).
function zamowienie(sklep = SKLEP_A) {
  nr += 1;
  const id = 1000 + nr;
  db.prepare(
    "INSERT INTO zamowienia (id, sklep, zrodlo_id, numer, kwota_brutto, utworzone_at) VALUES (?, ?, ?, ?, '10.00', '2026-12-01T09:00:00Z')",
  ).run(id, sklep, 500 + nr, `PC-${500 + nr}`);
  return id;
}
const zamowienia = (n, sklep) => Array.from({ length: n }, () => zamowienie(sklep));

const wiersze = (id) =>
  db
    .prepare('SELECT * FROM odeslania_statusow WHERE zamowienie_id = ? ORDER BY id')
    .all(id)
    .map((w) => ({ ...w }));
const wiersz = (id) => {
  const w = wiersze(id);
  expect(w).toHaveLength(1);
  return w[0];
};
const liczbaWStanie = (stan) => db.prepare('SELECT COUNT(*) AS n FROM odeslania_statusow WHERE stan = ?').get(stan).n;

// Opróżnia kolejkę mikrozadań (wszystkie `await` usługi na rozwiązanych obietnicach), bez czekania na zegar.
const splucz = () => new Promise((r) => setImmediate(r));

/** `odeslijStatus` oddaje obietnicę, którą rozstrzyga test; liczy, ile leci naraz (łącznie i na kanał). */
function sterowanySync() {
  const wywolania = [];
  const wLocie = new Map();
  const maksNaKanal = new Map();
  let maksLacznie = 0;
  let lacznie = 0;
  const kanalZamowienia = (id) => db.prepare('SELECT sklep FROM zamowienia WHERE id = ?').get(id).sklep;
  const odeslijStatus = vi.fn((id) => {
    const kanal = kanalZamowienia(id);
    lacznie += 1;
    wLocie.set(kanal, (wLocie.get(kanal) ?? 0) + 1);
    maksLacznie = Math.max(maksLacznie, lacznie);
    maksNaKanal.set(kanal, Math.max(maksNaKanal.get(kanal) ?? 0, wLocie.get(kanal)));
    return new Promise((rozwiaz, odrzuc) => {
      const w = { id, kanal, otwarte: true };
      const zamknij = () => {
        w.otwarte = false;
        lacznie -= 1;
        wLocie.set(kanal, wLocie.get(kanal) - 1);
      };
      w.zwroc = (wynik = { wyslany: 'completed' }) => {
        zamknij();
        rozwiaz(wynik);
      };
      w.rzuc = (e) => {
        zamknij();
        odrzuc(e);
      };
      wywolania.push(w);
    });
  });
  return {
    syncSklep: { odeslijStatus },
    odeslijStatus,
    wywolania,
    otwarte: () => wywolania.filter((w) => w.otwarte),
    dla: (id) => wywolania.filter((w) => w.id === id),
    maksNaKanal,
    maksLacznie: () => maksLacznie,
  };
}

/** Rozwiązuje po kolei (najstarsze pierwsze) wszystko, co poleci, aż pętla skończy. */
async function przepusc(s, wynik = () => ({ wyslany: 'completed' })) {
  for (;;) {
    await splucz();
    const [w] = s.otwarte();
    if (!w) return;
    w.zwroc(wynik(w));
  }
}

beforeEach(() => {
  nr = 0;
  zegar = T0;
  db = openOmsDb(':memory:', {
    moduly: [modulRdzen, { nazwa: 'zamowienia', migracje: createModulZamowienia().migracje }],
  });
});

afterEach(() => db.close());

describe('stałe kolejki', () => {
  it('limity, próby i przerwy jak w decyzji', () => {
    expect([ROWNOLEGLE_NA_KANAL, ROWNOLEGLE_LACZNIE, MAKS_PROB_PRZECIAZENIA]).toEqual([3, 8, 5]);
    expect([PRZERWA_DOMYSLNA_S, PRZERWA_MAKS_S]).toEqual([30, 900]);
    expect(KODY_PRZECIAZENIA).toEqual([429, 503, 508]);
  });
});

describe('zlec', () => {
  it('a. 30 zamówień → 30 wierszy „czeka” w jednej partii; drugie zlecenie tego samego → jeden wiersz, zlecen 2, nowa partia', () => {
    const s = sterowanySync();
    const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log: vi.fn() });
    const ids = zamowienia(30, SKLEP_A);
    svc.zatrzymaj(); // samo zlecenie, bez wysyłki
    expect(svc.zlec(ids, { kto: 'ola', partia: 'p1' })).toEqual({ partia: 'p1', zlecone: 30 });
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM odeslania_statusow WHERE stan = 'czeka' AND partia = 'p1'").get().n,
    ).toBe(30);
    svc.zlec([ids[0]], { kto: 'ola', partia: 'p2' });
    expect(wiersz(ids[0])).toMatchObject({ stan: 'czeka', zlecen: 2, partia: 'p2' });
    expect(s.odeslijStatus).not.toHaveBeenCalled();
  });

  it('l. bez kanałów (`czynny` = false) i dla pustej listy → null, zero wierszy; zamówienie ręczne nie trafia do kolejki', async () => {
    const s = sterowanySync();
    const id = zamowienie(SKLEP_A);
    const reczne = zamowienie('reczne');
    let czynny = false;
    const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, czynny: () => czynny, teraz, log: vi.fn() });
    expect(svc.zlec([id], { kto: 'ola' })).toBeNull();
    expect(wiersze(id)).toEqual([]);
    czynny = true;
    expect(svc.zlec([], { kto: 'ola' })).toBeNull();
    expect(svc.zlec([reczne], { kto: 'ola' })).toBeNull();
    expect(wiersze(reczne)).toEqual([]);
    expect(svc.zlec([reczne, id], { kto: 'ola', partia: 'p1' })).toEqual({ partia: 'p1', zlecone: 1 });
    expect(wiersze(reczne)).toEqual([]);
    expect(wiersz(id)).toMatchObject({ stan: 'czeka', partia: 'p1', kto: 'ola' });
    await przepusc(s);
    expect(s.odeslijStatus.mock.calls).toEqual([[id]]);
  });
});

describe('pętla wysyłki', () => {
  it('b. trzy kanały po 12 — nigdy więcej niż 3 w locie na kanał ani 8 łącznie; wszystkie 36 wysłane', async () => {
    const s = sterowanySync();
    const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log: vi.fn() });
    const ids = [...zamowienia(12, SKLEP_A), ...zamowienia(12, SKLEP_B), ...zamowienia(12, KANAL_C)];
    svc.zlec(ids, { kto: 'ola', partia: 'p1' });
    const koniec = svc.przebieg();
    await splucz();
    // Pierwsza dobranka: 3 + 3 + 2 — limit łączny tnie trzeci kanał.
    expect(s.otwarte()).toHaveLength(8);
    await przepusc(s);
    await koniec;
    expect([...s.maksNaKanal.values()]).toEqual([3, 3, 3]);
    expect(s.maksLacznie()).toBe(8);
    expect(liczbaWStanie('wyslane')).toBe(36);
    expect(s.odeslijStatus).toHaveBeenCalledTimes(36);
    // Do kanału idzie numer zamówienia, nie numer wiersza kolejki.
    expect(s.odeslijStatus.mock.calls.map(([id]) => id).sort()).toEqual([...ids].sort());
  });

  it('c. 429 z Retry-After 7 → wiersz odłożony o 7 s, kanał stoi 7 s, inny kanał idzie dalej', async () => {
    const s = sterowanySync();
    const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log: vi.fn() });
    const a = zamowienia(5, SKLEP_A);
    const b = zamowienia(4, SKLEP_B);
    svc.zlec([...a, ...b], { kto: 'ola', partia: 'p1' });
    const pierwsza = svc.przebieg();
    await splucz();
    expect(s.otwarte().map((w) => w.id)).toEqual([a[0], a[1], a[2], b[0], b[1], b[2]]);

    s.dla(a[2])[0].zwroc({ wyslany: null, blad: 'Sklep odpowiedział 429: za dużo żądań', kod: 429, retryAfterS: 7 });
    await splucz();
    expect(wiersz(a[2])).toMatchObject({ stan: 'czeka', proby: 1, nastepna_proba_at: iso(T0 + 7000) });
    expect(svc.pauzy()).toEqual(new Map([[SKLEP_A, new Date(T0 + 7000)]]));

    // Wysyłki kanału A już w locie kończą się normalnie, ale nowa nie startuje.
    s.dla(a[0])[0].zwroc();
    s.dla(a[1])[0].zwroc();
    await splucz();
    expect(s.dla(a[3])).toEqual([]);
    // Kanał B idzie dalej.
    s.dla(b[0])[0].zwroc();
    await splucz();
    expect(s.dla(b[3])).toHaveLength(1);
    await przepusc(s);
    await pierwsza;
    expect(s.dla(a[3])).toEqual([]);
    expect(s.dla(a[4])).toEqual([]);
    expect(wiersz(a[3]).stan).toBe('czeka');
    expect(b.map((id) => wiersz(id).stan)).toEqual(['wyslane', 'wyslane', 'wyslane', 'wyslane']);

    zegar = T0 + 6999;
    await svc.przebieg();
    expect(s.otwarte()).toEqual([]);

    zegar = T0 + 7000;
    const druga = svc.przebieg();
    await przepusc(s);
    await druga;
    expect(a.map((id) => wiersz(id).stan)).toEqual(['wyslane', 'wyslane', 'wyslane', 'wyslane', 'wyslane']);
    expect(s.dla(a[2])).toHaveLength(2);
  });

  it('c2. przerwa bez Retry-After = 30 s, najmniej 5 s, najwyżej 900 s; 503 i 508 też zatrzymują kanał', async () => {
    const przypadki = [
      [{ kod: 503, retryAfterS: null }, 30],
      [{ kod: 508 }, 30],
      [{ kod: 429, retryAfterS: 1 }, 5],
      [{ kod: 429, retryAfterS: 3600 }, 900],
    ];
    for (const [r, s] of przypadki) {
      const sync = sterowanySync();
      const svc = createWysylkaStatusow({ db, syncSklep: sync.syncSklep, teraz, log: vi.fn() });
      const id = zamowienie(SKLEP_A);
      svc.zlec([id], { kto: 'ola' });
      const p = svc.przebieg();
      await przepusc(sync, () => ({ wyslany: null, blad: 'przeciążenie', ...r }));
      await p;
      expect(wiersz(id)).toMatchObject({ stan: 'czeka', proby: 1, nastepna_proba_at: iso(T0 + s * 1000) });
      expect(svc.pauzy().get(SKLEP_A)).toEqual(new Date(T0 + s * 1000));
    }
  });

  it('d. pięć kolejnych 429 → „blad” po piątej próbie (przed piątą proby = 4)', async () => {
    const s = sterowanySync();
    const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log: vi.fn() });
    const id = zamowienie(SKLEP_A);
    svc.zlec([id], { kto: 'ola' });
    const odp = () => ({ wyslany: null, blad: 'Sklep odpowiedział 429: za dużo żądań', kod: 429, retryAfterS: 5 });
    for (let proba = 1; proba <= 4; proba += 1) {
      const p = svc.przebieg();
      await przepusc(s, odp);
      await p;
      expect(wiersz(id)).toMatchObject({ stan: 'czeka', proby: proba });
      zegar += 5000;
    }
    const p = svc.przebieg();
    await przepusc(s, odp);
    await p;
    expect(wiersz(id)).toMatchObject({ stan: 'blad', proby: 4, wynik: 'Sklep odpowiedział 429: za dużo żądań' });
    expect(s.odeslijStatus).toHaveBeenCalledTimes(5);
  });

  it('e. odmowa (400) → od razu „blad”, wynik po polsku', async () => {
    const s = sterowanySync();
    const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log: vi.fn() });
    const odmowa = zamowienie(SKLEP_A);
    const siec = zamowienie(SKLEP_B);
    svc.zlec([odmowa, siec], { kto: 'ola' });
    const p = svc.przebieg();
    await przepusc(s, (w) =>
      w.id === odmowa
        ? { wyslany: null, blad: 'Sklep odpowiedział 400: zły status', kod: 400, retryAfterS: null }
        : { wyslany: null, blad: 'Sklep nieosiągalny: fetch failed', kod: null, retryAfterS: null },
    );
    await p;
    expect(wiersz(odmowa)).toMatchObject({
      stan: 'blad',
      proby: 0,
      wynik: 'Sklep odpowiedział 400: zły status',
      zakonczone_at: iso(T0),
    });
    expect(wiersz(siec)).toMatchObject({ stan: 'blad', wynik: 'Sklep nieosiągalny: połączenie nie doszło do skutku' });
    expect(svc.pauzy().size).toBe(0);
  });

  it('f. nic do wysłania → „pominiete”, wynik = powód; sukces → „wyslane”, wynik = status', async () => {
    const s = sterowanySync();
    const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log: vi.fn() });
    const nic = zamowienie(SKLEP_A);
    const jest = zamowienie(SKLEP_A);
    svc.zlec([nic, jest], { kto: 'ola' });
    const p = svc.przebieg();
    await przepusc(s, (w) =>
      w.id === nic ? { wyslany: null, powod: 'nie ma czego wysyłać' } : { wyslany: 'completed' },
    );
    await p;
    expect(wiersz(nic)).toMatchObject({ stan: 'pominiete', wynik: 'nie ma czego wysyłać' });
    expect(wiersz(jest)).toMatchObject({ stan: 'wyslane', wynik: 'completed', zakonczone_at: iso(T0) });
  });

  it('g. ponowne zlecenie w trakcie wysyłki → wiersz dalej czeka i idzie drugi raz, nigdy dwa naraz', async () => {
    const s = sterowanySync();
    const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log: vi.fn() });
    const id = zamowienie(SKLEP_A);
    svc.zlec([id], { kto: 'ola', partia: 'p1' });
    const p = svc.przebieg();
    await splucz();
    expect(s.otwarte()).toHaveLength(1);
    zegar = T0 + 1000;
    svc.zlec([id], { kto: 'jan', partia: 'p2' });
    await splucz();
    expect(s.dla(id)).toHaveLength(1);
    s.dla(id)[0].zwroc({ wyslany: 'completed' });
    await splucz();
    expect(wiersz(id)).toMatchObject({ stan: 'czeka', zlecen: 2, partia: 'p2' });
    expect(s.dla(id)).toHaveLength(2);
    expect(s.otwarte()).toHaveLength(1);
    await przepusc(s);
    await p;
    expect(wiersz(id)).toMatchObject({ stan: 'wyslane', zlecen: 2 });
    expect(s.dla(id)).toHaveLength(2);
    expect(s.maksNaKanal.get(SKLEP_A)).toBe(1);
  });

  it('h. zatrzymaj() czeka na wysyłki w locie i nie startuje nowych; niewysłane zostają „czeka”', async () => {
    const s = sterowanySync();
    const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log: vi.fn() });
    const ids = zamowienia(5, SKLEP_A);
    svc.zlec(ids, { kto: 'ola' });
    svc.przebieg();
    await splucz();
    expect(s.otwarte()).toHaveLength(3);
    let zatrzymana = false;
    const stop = svc.zatrzymaj().then(() => {
      zatrzymana = true;
    });
    await splucz();
    expect(zatrzymana).toBe(false);
    s.otwarte()[0].zwroc();
    await splucz();
    expect(zatrzymana).toBe(false);
    expect(s.odeslijStatus).toHaveBeenCalledTimes(3);
    for (const w of s.otwarte()) w.zwroc();
    await stop;
    expect(zatrzymana).toBe(true);
    expect(s.odeslijStatus).toHaveBeenCalledTimes(3);
    expect(ids.map((id) => wiersz(id).stan)).toEqual(['wyslane', 'wyslane', 'wyslane', 'czeka', 'czeka']);
    // Po zatrzymaniu zlecenie zapisuje wiersz, ale nic nie wysyła.
    svc.zlec([zamowienie(SKLEP_B)], { kto: 'ola' });
    await svc.przebieg();
    expect(s.odeslijStatus).toHaveBeenCalledTimes(3);
  });

  it('i. nowa instancja na tej samej bazie wysyła wiersze „czeka” (restart)', async () => {
    const stara = createWysylkaStatusow({ db, syncSklep: sterowanySync().syncSklep, teraz, log: vi.fn() });
    await stara.zatrzymaj();
    const ids = zamowienia(4, SKLEP_A);
    stara.zlec(ids, { kto: 'ola' });
    expect(liczbaWStanie('czeka')).toBe(4);

    const s = sterowanySync();
    const nowa = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log: vi.fn() });
    const p = nowa.przebieg();
    await przepusc(s);
    await p;
    expect(ids.map((id) => wiersz(id).stan)).toEqual(['wyslane', 'wyslane', 'wyslane', 'wyslane']);
  });

  it('j. sprzątanie usuwa zakończone starsze niż 7 dni, nie rusza „czeka” ani młodszych', () => {
    const svc = createWysylkaStatusow({ db, syncSklep: sterowanySync().syncSklep, teraz, log: vi.fn() });
    svc.zatrzymaj();
    const [stare, mlode, czeka] = zamowienia(3, SKLEP_A);
    zegar = T0 - 30 * 864e5;
    svc.zlec([stare, mlode, czeka], { kto: 'ola' });
    const zakoncz = (id, kiedy) =>
      zakonczOdeslanie(db, { id: wiersz(id).id, zlecen: 1, stan: 'wyslane', wynik: 'completed', teraz: iso(kiedy) });
    zakoncz(stare, T0 - 8 * 864e5);
    zakoncz(mlode, T0 - 6 * 864e5);
    db.prepare('UPDATE odeslania_statusow SET zakonczone_at = ? WHERE zamowienie_id = ?').run(
      iso(T0 - 20 * 864e5),
      czeka,
    );
    expect(sprzatnijOdeslania(db, { przed: new Date(T0 - 7 * 864e5) })).toBe(1);
    expect(wiersze(stare)).toEqual([]);
    expect(wiersz(mlode).stan).toBe('wyslane');
    expect(wiersz(czeka).stan).toBe('czeka');
  });

  it('k. budz() 50 razy w trakcie pętli → jedna pętla; przebieg() oddaje tę samą obietnicę', async () => {
    const s = sterowanySync();
    const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log: vi.fn() });
    const ids = zamowienia(4, SKLEP_A);
    svc.zlec(ids, { kto: 'ola' });
    const p1 = svc.przebieg();
    await splucz();
    for (let i = 0; i < 50; i += 1) svc.budz();
    const p2 = svc.przebieg();
    expect(p2).toBe(p1);
    await splucz();
    expect(svc.przebieg()).toBe(p1);
    expect(s.otwarte()).toHaveLength(3);
    await przepusc(s);
    await p1;
    expect(s.odeslijStatus).toHaveBeenCalledTimes(4);
    expect(svc.przebieg()).not.toBe(p1);
  });

  it('m. scalone: sukces głównego i błąd dołączonego naraz → „blad” (błąd przed sukcesem)', async () => {
    const s = sterowanySync();
    const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log: vi.fn() });
    const id = zamowienie(SKLEP_A);
    svc.zlec([id], { kto: 'ola' });
    const p = svc.przebieg();
    const blad = 'zamówienie dołączone PC-9: Allegro: HTTP 400 przy /order/checkout-forms/{id}/fulfillment';
    await przepusc(s, () => ({ wyslany: 'completed', blad }));
    await p;
    expect(wiersz(id)).toMatchObject({ stan: 'blad', wynik: blad });
  });

  it('n. odeslijStatus rzuca → wiersz „blad”, log, pętla żyje dalej, bez nieobsłużonego odrzucenia', async () => {
    const nieobsluzone = vi.fn();
    process.on('unhandledRejection', nieobsluzone);
    try {
      const s = sterowanySync();
      const log = vi.fn();
      const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log });
      const [zle, dobre] = zamowienia(2, SKLEP_A);
      svc.zlec([zle], { kto: 'ola' });
      const p = svc.przebieg();
      await splucz();
      s.dla(zle)[0].rzuc(new Error('nieoczekiwany wyjątek'));
      await splucz();
      expect(wiersz(zle)).toMatchObject({ stan: 'blad', wynik: 'nieoczekiwany wyjątek' });
      expect(log).toHaveBeenCalled();
      expect(log.mock.calls.flat().join(' ')).toContain('nieoczekiwany wyjątek');
      svc.zlec([dobre], { kto: 'ola' });
      await przepusc(s);
      await p;
      await svc.przebieg();
      expect(wiersz(dobre).stan).toBe('wyslane');
      await splucz();
      expect(nieobsluzone).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', nieobsluzone);
    }
  });

  it('o. budz() w chwili czekania na wysyłki → nowe zamówienie startuje od razu, bez czekania na lecące', async () => {
    const s = sterowanySync();
    const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log: vi.fn() });
    const pierwsze = zamowienie(SKLEP_A);
    svc.zlec([pierwsze], { kto: 'ola' });
    const p = svc.przebieg();
    await splucz();
    expect(s.otwarte().map((w) => w.id)).toEqual([pierwsze]);
    const drugie = zamowienie(SKLEP_B);
    svc.zlec([drugie], { kto: 'ola' });
    await splucz();
    expect(s.otwarte().map((w) => w.id)).toEqual([pierwsze, drugie]);
    expect(svc.przebieg()).toBe(p);
    await przepusc(s);
    await p;
  });
});

/** Jak `przepusc`, ale z sufitem — na kodzie, który wysyła w kółko, test kończy się czerwienią, a nie zawieszeniem. */
async function przepuscNajwyzej(s, ile, wynik = () => ({ wyslany: 'completed' })) {
  for (let i = 0; i < ile; i += 1) {
    await splucz();
    const [w] = s.otwarte();
    if (!w) return true;
    w.zwroc(wynik(w));
  }
  return false;
}
/** Zatrzymuje usługę i zwalnia, co jeszcze leci (sprzątanie po teście, także czerwonym). */
async function domknij(svc, s) {
  const stop = svc.zatrzymaj();
  for (let i = 0; i < 50 && s.otwarte().length; i += 1) {
    for (const w of s.otwarte()) w.zwroc();
    await splucz();
  }
  await stop;
}
const bazaOdmawia = (id, warunek = 'TRUE') =>
  db.exec(`CREATE TRIGGER odmowa_${id} BEFORE UPDATE ON odeslania_statusow
    WHEN OLD.zamowienie_id = ${id} AND (${warunek})
    BEGIN SELECT RAISE(ABORT, 'baza odmawia zapisu'); END`);

describe('odporność pętli', () => {
  it('p. zapis rozstrzygnięcia rzuca (baza dalej odmawia) → zamówienie nie wychodzi znowu przed przerwą, inne idą, błąd w logu', async () => {
    const s = sterowanySync();
    const log = vi.fn();
    const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log });
    const [zle, dobre] = zamowienia(2, SKLEP_A);
    bazaOdmawia(zle);
    svc.zlec([zle, dobre], { kto: 'ola' });
    const p = svc.przebieg();
    try {
      expect(await przepuscNajwyzej(s, 10)).toBe(true);
      await p;
      expect(s.dla(zle)).toHaveLength(1);
      expect(wiersz(dobre).stan).toBe('wyslane');
      expect(wiersz(zle).stan).toBe('czeka');
      expect(log.mock.calls.flat().join(' ')).toContain('baza odmawia zapisu');

      // Przed końcem przerwy ani zegar, ani nowe zlecenie innego zamówienia go nie wypuszczą.
      zegar = T0 + PRZERWA_DOMYSLNA_S * 1000 - 1;
      svc.zlec([zamowienie(SKLEP_A)], { kto: 'ola' });
      expect(await przepuscNajwyzej(s, 10)).toBe(true);
      await svc.przebieg();
      expect(s.dla(zle)).toHaveLength(1);

      // Po przerwie idzie znowu; gdy baza już przyjmuje zapis — kończy się normalnie.
      db.exec(`DROP TRIGGER odmowa_${zle}`);
      zegar = T0 + PRZERWA_DOMYSLNA_S * 1000;
      const druga = svc.przebieg();
      expect(await przepuscNajwyzej(s, 10)).toBe(true);
      await druga;
      expect(s.dla(zle)).toHaveLength(2);
      expect(wiersz(zle).stan).toBe('wyslane');
    } finally {
      await domknij(svc, s);
    }
  });

  it('p2. rzuca tylko zakończenie, odłożenie przechodzi → wiersz odłożony o przerwę w bazie', async () => {
    const s = sterowanySync();
    const log = vi.fn();
    const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log });
    const id = zamowienie(SKLEP_A);
    bazaOdmawia(id, "NEW.stan <> 'czeka'");
    svc.zlec([id], { kto: 'ola' });
    const p = svc.przebieg();
    try {
      expect(await przepuscNajwyzej(s, 10)).toBe(true);
      await p;
      expect(s.dla(id)).toHaveLength(1);
      expect(wiersz(id)).toMatchObject({ stan: 'czeka', nastepna_proba_at: iso(T0 + PRZERWA_DOMYSLNA_S * 1000) });
      expect(log.mock.calls.flat().join(' ')).toContain('baza odmawia zapisu');
    } finally {
      await domknij(svc, s);
    }
  });

  it('q. retryAfterS, które nie jest skończoną liczbą dodatnią → jak brak przerwy (30 s), bez Invalid Date', async () => {
    for (const retryAfterS of [Number.NaN, 0, -3, Number.POSITIVE_INFINITY, '7']) {
      const s = sterowanySync();
      const log = vi.fn();
      const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log });
      const id = zamowienie(SKLEP_A);
      svc.zlec([id], { kto: 'ola' });
      const p = svc.przebieg();
      try {
        expect(
          await przepuscNajwyzej(s, 5, () => ({ wyslany: null, blad: 'przeciążenie', kod: 429, retryAfterS })),
        ).toBe(true);
        await p;
        expect(s.dla(id)).toHaveLength(1);
        expect(wiersz(id)).toMatchObject({ stan: 'czeka', proby: 1, nastepna_proba_at: iso(T0 + 30_000) });
        expect(svc.pauzy().get(SKLEP_A)).toEqual(new Date(T0 + 30_000));
        expect(log).not.toHaveBeenCalled();
      } finally {
        await domknij(svc, s);
      }
    }
  });

  it('r. przebieg pętli rzuca (odczyt kolejki) → zatrzymaj() dalej czeka na wysyłki w locie', async () => {
    let psuj = false;
    const zepsuta = new Proxy(db, {
      get(cel, klucz) {
        if (klucz === 'prepare')
          return (sql) => {
            if (psuj && /nastepna_proba_at <= \?/.test(sql)) throw new Error('odczyt kolejki padł');
            return cel.prepare(sql);
          };
        const v = cel[klucz];
        return typeof v === 'function' ? v.bind(cel) : v;
      },
    });
    const s = sterowanySync();
    const log = vi.fn();
    const svc = createWysylkaStatusow({ db: zepsuta, syncSklep: s.syncSklep, teraz, log });
    const [a, b] = zamowienia(2, SKLEP_A);
    svc.zlec([a], { kto: 'ola' });
    const p = svc.przebieg();
    await splucz();
    expect(s.otwarte().map((w) => w.id)).toEqual([a]);
    psuj = true;
    svc.zlec([b], { kto: 'ola' });
    await p;
    expect(log.mock.calls.flat().join(' ')).toContain('odczyt kolejki padł');

    let zatrzymana = false;
    const stop = svc.zatrzymaj().then(() => {
      zatrzymana = true;
    });
    await splucz();
    expect(zatrzymana).toBe(false);
    s.dla(a)[0].zwroc();
    await stop;
    expect(zatrzymana).toBe(true);
    expect(wiersz(a).stan).toBe('wyslane');
  });

  it('s. nowa, krótsza przerwa kanału nie skraca dłuższej', async () => {
    const s = sterowanySync();
    const svc = createWysylkaStatusow({ db, syncSklep: s.syncSklep, teraz, log: vi.fn() });
    const [x, y] = zamowienia(2, SKLEP_A);
    svc.zlec([x, y], { kto: 'ola' });
    const p = svc.przebieg();
    await splucz();
    s.dla(x)[0].zwroc({ wyslany: null, blad: 'przeciążenie', kod: 429, retryAfterS: 60 });
    await splucz();
    s.dla(y)[0].zwroc({ wyslany: null, blad: 'przeciążenie', kod: 429, retryAfterS: 7 });
    await p;
    expect(svc.pauzy()).toEqual(new Map([[SKLEP_A, new Date(T0 + 60_000)]]));
    expect(wiersz(y).nastepna_proba_at).toBe(iso(T0 + 7000));
    // Wiersz y ma swój termin, ale kanał stoi do końca dłuższej przerwy.
    zegar = T0 + 7000;
    await svc.przebieg();
    expect(s.dla(y)).toHaveLength(1);
  });

  it('t. błąd bazy w zlec() nie rzuca wyjątku, loguje i zwraca null', () => {
    const zepsuta = new Proxy(db, {
      get(cel, klucz) {
        if (klucz === 'prepare')
          return (sql) => {
            if (/odeslania_statusow/.test(sql)) throw new Error('baza chwilowo zablokowana');
            return cel.prepare(sql);
          };
        const v = cel[klucz];
        return typeof v === 'function' ? v.bind(cel) : v;
      },
    });
    const log = vi.fn();
    const s = sterowanySync();
    const svc = createWysylkaStatusow({ db: zepsuta, syncSklep: s.syncSklep, teraz, log });
    const id = zamowienie(SKLEP_A);
    expect(svc.zlec([id], { kto: 'ola' })).toBeNull();
    expect(log.mock.calls.flat().join(' ')).toContain('baza chwilowo zablokowana');
  });

  it('u. Allegro: w obrębie jednego zamówienia odczyt stanu kończy się PRZED zapisem — także przy równoległości', async () => {
    const stan = new Map();
    const zdarzenia = [];
    let wTrakcie = 0;
    let maks = 0;
    const spij = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const owin =
      (nazwa, fn) =>
      async (...a) => {
        wTrakcie += 1;
        maks = Math.max(maks, wTrakcie);
        zdarzenia.push(`${nazwa}:${a[0]}:start`);
        try {
          await spij(25);
          return await fn(...a);
        } finally {
          wTrakcie -= 1;
          zdarzenia.push(`${nazwa}:${a[0]}:koniec`);
        }
      };
    const allegro = {
      pobierzStanRealizacji: vi.fn(owin('get', async (id) => stan.get(String(id)) ?? 'PROCESSING')),
      ustawStatusRealizacji: vi.fn(
        owin('put', async (id, st) => {
          stan.set(String(id), st);
          return null;
        }),
      ),
    };
    const ids = [];
    for (let i = 0; i < 6; i += 1) {
      nr += 1;
      const id = 2000 + nr;
      db.prepare(
        "INSERT INTO zamowienia (id, sklep, zrodlo_id, numer, status_woo, wyslane_at, kwota_brutto, utworzone_at) VALUES (?, ?, ?, ?, 'READY_FOR_PROCESSING', '2026-12-01T09:50:00Z', '10.00', '2026-12-01T09:00:00Z')",
      ).run(id, KANAL_C, String(9000 + i), `AL-${9000 + i}`);
      ids.push(id);
    }
    const syncSklep = createSyncSklep({ db, klienci: {}, klienciKanalow: { [KANAL_C]: allegro } });
    const svc = createWysylkaStatusow({ db, syncSklep, teraz, log: vi.fn() });
    svc.zlec(ids, { kto: 'ola' });
    await svc.przebieg();

    expect(allegro.ustawStatusRealizacji).toHaveBeenCalledTimes(6);
    expect(maks).toBeGreaterThan(1);
    expect(maks).toBeLessThanOrEqual(ROWNOLEGLE_NA_KANAL);
    for (let i = 0; i < 6; i += 1) {
      const zrodlo = String(9000 + i);
      const koniecOdczytu = zdarzenia.indexOf(`get:${zrodlo}:koniec`);
      const startZapisu = zdarzenia.indexOf(`put:${zrodlo}:start`);
      expect(koniecOdczytu).toBeGreaterThanOrEqual(0);
      expect(startZapisu).toBeGreaterThan(koniecOdczytu);
    }
  });
});
