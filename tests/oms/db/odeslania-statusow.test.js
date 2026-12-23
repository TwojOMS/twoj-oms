import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { modulRdzen } from '../../../src/moduly/rdzen/modul.ts';
import { createModulZamowienia } from '../../../src/moduly/zamowienia/modul.ts';
import {
  zlecOdeslania,
  doWyslania,
  zakonczOdeslanie,
  odlozOdeslanie,
  stanPartii,
  odeslanieZamowienia,
  sprzatnijOdeslania,
  zamowieniaZKanalem,
} from '../../../src/oms/db/odeslania-statusow.js';

const T0 = '2026-12-01T10:00:00.000Z';
const T1 = '2026-12-01T10:00:05.000Z';
const T2 = '2026-12-01T10:00:10.000Z';

let db;
let nr = 0;

function zamowienie(sklep = 'woo_polcien') {
  nr += 1;
  return Number(
    db
      .prepare(
        "INSERT INTO zamowienia (sklep, zrodlo_id, numer, kwota_brutto, utworzone_at) VALUES (?, ?, ?, '10.00', '2026-12-01T09:00:00Z')",
      )
      .run(sklep, 700 + nr, `PC-${700 + nr}`).lastInsertRowid,
  );
}

const wiersze = (id) =>
  db
    .prepare('SELECT * FROM odeslania_statusow WHERE zamowienie_id = ? ORDER BY id')
    .all(id)
    .map((w) => ({ ...w }));

beforeEach(() => {
  nr = 0;
  db = openOmsDb(':memory:', {
    moduly: [modulRdzen, { nazwa: 'zamowienia', migracje: createModulZamowienia().migracje }],
  });
});

afterEach(() => db.close());

describe('zlecOdeslania', () => {
  it('nowe zamówienia → wiersze „czeka” z partią i czasem zlecenia; zwraca liczbę nowych', () => {
    const a = zamowienie();
    const b = zamowienie();
    expect(zlecOdeslania(db, [a, b], { partia: 'p1', kto: 'ola', teraz: T0 })).toBe(2);
    expect(wiersze(a)).toEqual([
      expect.objectContaining({
        partia: 'p1',
        kto: 'ola',
        zlecone_at: T0,
        nastepna_proba_at: T0,
        proby: 0,
        zlecen: 1,
        stan: 'czeka',
        wynik: null,
        zakonczone_at: null,
      }),
    ]);
  });

  it('drugie zlecenie tego samego zamówienia → nadal jeden wiersz „czeka”, zlecen +1, nowa partia, próby od zera', () => {
    const a = zamowienie();
    zlecOdeslania(db, [a], { partia: 'p1', kto: 'ola', teraz: T0 });
    const [w] = wiersze(a);
    odlozOdeslanie(db, { id: w.id, zlecen: 1, nastepna: T2, teraz: T0 });
    expect(zlecOdeslania(db, [a], { partia: 'p2', kto: 'jan', teraz: T1 })).toBe(0);
    expect(wiersze(a)).toEqual([
      expect.objectContaining({
        id: w.id,
        partia: 'p2',
        kto: 'jan',
        zlecone_at: T0,
        nastepna_proba_at: T1,
        proby: 0,
        zlecen: 2,
        stan: 'czeka',
      }),
    ]);
  });

  it('`tylkoNowe` nie rusza istniejącego wiersza „czeka” (także jego przerwy), a nowe wstawia', () => {
    const a = zamowienie();
    const b = zamowienie();
    zlecOdeslania(db, [a], { partia: 'p1', kto: 'ola', teraz: T0 });
    const [w] = wiersze(a);
    odlozOdeslanie(db, { id: w.id, zlecen: 1, nastepna: T2, teraz: T0 });
    const przed = wiersze(a);
    expect(zlecOdeslania(db, [a, b], { partia: null, kto: 'automat', teraz: T1, tylkoNowe: true })).toBe(1);
    expect(wiersze(a)).toEqual(przed);
    expect(wiersze(b)).toEqual([expect.objectContaining({ kto: 'automat', partia: null, stan: 'czeka', zlecen: 1 })]);
  });

  it('po zakończeniu poprzedniego zamówienie dostaje nowy wiersz „czeka”', () => {
    const a = zamowienie();
    zlecOdeslania(db, [a], { partia: 'p1', kto: 'ola', teraz: T0 });
    const [w] = wiersze(a);
    zakonczOdeslanie(db, { id: w.id, zlecen: 1, stan: 'wyslane', wynik: 'completed', teraz: T1 });
    expect(zlecOdeslania(db, [a], { partia: 'p2', kto: 'ola', teraz: T2 })).toBe(1);
    expect(wiersze(a).map((x) => x.stan)).toEqual(['wyslane', 'czeka']);
  });

  it('powtórzony identyfikator w jednym zleceniu liczy się raz', () => {
    const a = zamowienie();
    expect(zlecOdeslania(db, [a, a], { partia: 'p1', kto: 'ola', teraz: T0 })).toBe(1);
    expect(wiersze(a)).toEqual([expect.objectContaining({ zlecen: 1 })]);
  });

  it('pusta lista → 0, zero wierszy', () => {
    expect(zlecOdeslania(db, [], { partia: 'p1', kto: 'ola', teraz: T0 })).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM odeslania_statusow').get().n).toBe(0);
  });
});

describe('doWyslania', () => {
  it('tylko „czeka” z terminem ≤ teraz, w kolejności terminu i id, z kanałem i numerem zamówienia', () => {
    const a = zamowienie('woo_polcien');
    const b = zamowienie('allegro_polcien');
    const c = zamowienie('woo_polcien');
    const d = zamowienie('woo_polcien');
    zlecOdeslania(db, [a, b, c, d], { partia: 'p1', kto: 'ola', teraz: T0 });
    const [wa] = wiersze(a);
    const [wc] = wiersze(c);
    const [wd] = wiersze(d);
    odlozOdeslanie(db, { id: wa.id, zlecen: 1, nastepna: T1, teraz: T0 });
    odlozOdeslanie(db, { id: wc.id, zlecen: 1, nastepna: T2, teraz: T0 });
    zakonczOdeslanie(db, { id: wd.id, zlecen: 1, stan: 'wyslane', wynik: 'completed', teraz: T0 });

    expect(doWyslania(db, { teraz: T0 }).map((w) => w.zamowienie_id)).toEqual([b]);
    const lista = doWyslania(db, { teraz: T1 });
    expect(lista.map((w) => w.zamowienie_id)).toEqual([b, a]);
    expect(lista[1]).toEqual(
      expect.objectContaining({
        id: wa.id,
        zamowienie_id: a,
        sklep: 'woo_polcien',
        numer: 'PC-701',
        proby: 1,
        zlecen: 1,
      }),
    );
    expect(doWyslania(db, { teraz: T2 }).map((w) => w.zamowienie_id)).toEqual([b, a, c]);
  });
});

describe('zakonczOdeslanie i odlozOdeslanie', () => {
  it('zakończenie tylko przy zgodnym `zlecen` i stanie „czeka”', () => {
    const a = zamowienie();
    zlecOdeslania(db, [a], { partia: 'p1', kto: 'ola', teraz: T0 });
    const [w] = wiersze(a);
    zlecOdeslania(db, [a], { partia: 'p2', kto: 'ola', teraz: T1 }); // zlecen = 2 w trakcie wysyłki

    expect(zakonczOdeslanie(db, { id: w.id, zlecen: 1, stan: 'wyslane', wynik: 'completed', teraz: T1 })).toBe(0);
    expect(wiersze(a)).toEqual([
      expect.objectContaining({ stan: 'czeka', zlecen: 2, wynik: null, zakonczone_at: null }),
    ]);

    expect(
      zakonczOdeslanie(db, { id: w.id, zlecen: 2, stan: 'blad', wynik: 'Sklep odrzucił status.', teraz: T2 }),
    ).toBe(1);
    expect(wiersze(a)).toEqual([
      expect.objectContaining({ stan: 'blad', wynik: 'Sklep odrzucił status.', zakonczone_at: T2 }),
    ]);
    // Zakończonego nie da się zakończyć drugi raz.
    expect(zakonczOdeslanie(db, { id: w.id, zlecen: 2, stan: 'wyslane', wynik: 'completed', teraz: T2 })).toBe(0);
    expect(wiersze(a)[0].stan).toBe('blad');
  });

  it('zakończenie przyjmuje tylko stan końcowy', () => {
    const a = zamowienie();
    zlecOdeslania(db, [a], { partia: 'p1', kto: 'ola', teraz: T0 });
    const [w] = wiersze(a);
    expect(() => zakonczOdeslanie(db, { id: w.id, zlecen: 1, stan: 'czeka', wynik: null, teraz: T1 })).toThrow();
    expect(wiersze(a)[0].zakonczone_at).toBeNull();
  });

  it('odłożenie: próby +1 i nowy termin — tylko przy zgodnym `zlecen`', () => {
    const a = zamowienie();
    zlecOdeslania(db, [a], { partia: 'p1', kto: 'ola', teraz: T0 });
    const [w] = wiersze(a);
    expect(odlozOdeslanie(db, { id: w.id, zlecen: 1, nastepna: T1, teraz: T0 })).toBe(1);
    expect(odlozOdeslanie(db, { id: w.id, zlecen: 1, nastepna: T2, teraz: T0 })).toBe(1);
    expect(wiersze(a)).toEqual([expect.objectContaining({ proby: 2, nastepna_proba_at: T2, stan: 'czeka' })]);
    expect(odlozOdeslanie(db, { id: w.id, zlecen: 5, nastepna: T0, teraz: T0 })).toBe(0);
    expect(wiersze(a)).toEqual([expect.objectContaining({ proby: 2, nastepna_proba_at: T2 })]);
  });
});

describe('stanPartii', () => {
  it('liczby w stanach, kanały z wierszami „czeka” i pierwsze 20 błędów z numerem', () => {
    const ids = Array.from({ length: 26 }, (_, i) => zamowienie(i === 25 ? 'allegro_polcien' : 'woo_polcien'));
    zlecOdeslania(db, ids, { partia: 'p1', kto: 'ola', teraz: T0 });
    const w = (id) => wiersze(id)[0];
    zakonczOdeslanie(db, { id: w(ids[0]).id, zlecen: 1, stan: 'wyslane', wynik: 'completed', teraz: T1 });
    zakonczOdeslanie(db, { id: w(ids[1]).id, zlecen: 1, stan: 'pominiete', wynik: null, teraz: T1 });
    for (const id of ids.slice(2, 24)) {
      zakonczOdeslanie(db, { id: w(id).id, zlecen: 1, stan: 'blad', wynik: `błąd ${id}`, teraz: T1 });
    }
    // ids[24] (woo) i ids[25] (allegro) czekają; zamówienie z innej partii się nie liczy.
    zlecOdeslania(db, [zamowienie('erli_polcien')], { partia: 'p2', kto: 'ola', teraz: T0 });

    const s = stanPartii(db, 'p1');
    expect(s).toEqual(
      expect.objectContaining({ partia: 'p1', razem: 26, czeka: 2, wyslane: 1, pominiete: 1, blad: 22, wiecej: 2 }),
    );
    expect([...s.kanalyCzeka].sort()).toEqual(['allegro_polcien', 'woo_polcien']);
    expect(s.bledy).toHaveLength(20);
    expect(s.bledy[0]).toEqual({ zamowienie_id: ids[2], numer: `PC-${700 + 3}`, wynik: `błąd ${ids[2]}` });
  });

  it('partia bez wierszy → null', () => {
    expect(stanPartii(db, 'nie-ma')).toBeNull();
  });
});

describe('odeslanieZamowienia', () => {
  it('wiersz „czeka”, a bez niego ostatni zakończony; bez wierszy → null', () => {
    const a = zamowienie();
    expect(odeslanieZamowienia(db, a)).toBeNull();
    zlecOdeslania(db, [a], { partia: 'p1', kto: 'ola', teraz: T0 });
    let [w] = wiersze(a);
    zakonczOdeslanie(db, { id: w.id, zlecen: 1, stan: 'blad', wynik: 'x', teraz: T0 });
    zlecOdeslania(db, [a], { partia: 'p2', kto: 'ola', teraz: T1 });
    [, w] = wiersze(a);
    zakonczOdeslanie(db, { id: w.id, zlecen: 1, stan: 'wyslane', wynik: 'completed', teraz: T1 });
    expect(odeslanieZamowienia(db, a)).toEqual(expect.objectContaining({ id: w.id, stan: 'wyslane' }));
    zlecOdeslania(db, [a], { partia: 'p3', kto: 'ola', teraz: T2 });
    expect(odeslanieZamowienia(db, a)).toEqual(expect.objectContaining({ partia: 'p3', stan: 'czeka' }));
  });
});

describe('sprzatnijOdeslania', () => {
  it('usuwa wyłącznie zakończone przed granicą; „czeka” zostaje nawet bardzo stare', () => {
    const stare = zamowienie();
    const mlode = zamowienie();
    const czekajace = zamowienie();
    zlecOdeslania(db, [stare, mlode, czekajace], { partia: 'p1', kto: 'ola', teraz: '2026-11-01T00:00:00.000Z' });
    zakonczOdeslanie(db, {
      id: wiersze(stare)[0].id,
      zlecen: 1,
      stan: 'wyslane',
      wynik: 'completed',
      teraz: '2026-11-20T00:00:00.000Z',
    });
    zakonczOdeslanie(db, {
      id: wiersze(mlode)[0].id,
      zlecen: 1,
      stan: 'blad',
      wynik: 'x',
      teraz: '2026-11-28T00:00:00.000Z',
    });
    // Wiersz „czeka” z zakonczone_at ustawionym ręcznie — warunek na stanie, nie tylko na dacie.
    db.prepare("UPDATE odeslania_statusow SET zakonczone_at = '2026-11-02T00:00:00.000Z' WHERE zamowienie_id = ?").run(
      czekajace,
    );

    expect(sprzatnijOdeslania(db, { przed: '2026-11-24T00:00:00.000Z' })).toBe(1);
    expect(wiersze(stare)).toEqual([]);
    expect(wiersze(mlode)).toHaveLength(1);
    expect(wiersze(czekajace)).toEqual([expect.objectContaining({ stan: 'czeka' })]);
  });
});

describe('brak czasu', () => {
  it('pusty `teraz`, `nastepna` albo `przed` → czytelny błąd, bez zapisu napisu „undefined”', () => {
    const a = zamowienie();
    for (const t of [undefined, null, '']) {
      expect(() => zlecOdeslania(db, [a], { partia: 'p1', kto: 'ola', teraz: t })).toThrow(/brak czasu „teraz”/);
    }
    expect(wiersze(a)).toEqual([]);
    zlecOdeslania(db, [a], { partia: 'p1', kto: 'ola', teraz: T0 });
    const w = wiersze(a)[0];
    expect(() => doWyslania(db, {})).toThrow(/brak czasu „teraz”/);
    expect(() => zakonczOdeslanie(db, { id: w.id, zlecen: 1, stan: 'wyslane', wynik: 'x' })).toThrow(
      /brak czasu „teraz”/,
    );
    expect(() => odlozOdeslanie(db, { id: w.id, zlecen: 1 })).toThrow(/brak czasu „nastepna”/);
    expect(() => sprzatnijOdeslania(db, {})).toThrow(/brak czasu „przed”/);
    expect(wiersze(a)).toEqual([expect.objectContaining({ stan: 'czeka', proby: 0, nastepna_proba_at: T0 })]);
  });
});

describe('zamowieniaZKanalem', () => {
  it('zostawia istniejące zamówienia spoza panelu, w kolejności zlecenia, bez powtórzeń', () => {
    const a = zamowienie();
    const r = zamowienie('reczne');
    const b = zamowienie('allegro_polcien');
    expect(zamowieniaZKanalem(db, [b, r, 99999, a, b])).toEqual([b, a]);
    expect(zamowieniaZKanalem(db, [])).toEqual([]);
  });
});
