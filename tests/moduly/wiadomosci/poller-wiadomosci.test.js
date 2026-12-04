import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zapiszWatek, listaWatkow, watek, wiadomosciWatku } from '../../../src/oms/db/allegro-watki.js';
import { modulRdzen } from '../../../src/moduly/rdzen/modul.ts';
import { modulWiadomosci } from '../../../src/moduly/wiadomosci/modul.ts';
import { createPollerWiadomosci } from '../../../src/moduly/wiadomosci/services/poller-wiadomosci.js';
import { createOdswiezanieSpraw } from '../../../src/moduly/wiadomosci/services/dyskusje.js';
import { BRAK_POTWIERDZENIA } from '../../../src/moduly/wiadomosci/services/wysylka-odroczona.js';

const TERAZ = () => new Date('2026-08-28T22:00:00Z');

function klientAtrapa({ strony = [], wiadomosci = {} } = {}) {
  const zapytaneOWiadomosci = [];
  return {
    zapytaneOWiadomosci,
    pobierzWatki: async ({ offset }) => strony[offset / 20] ?? { watki: [], razem: 0 },
    pobierzWiadomosci: async (id) => {
      zapytaneOWiadomosci.push(id);
      return { wiadomosci: wiadomosci[id] ?? [] };
    },
  };
}

const strona = (watki, razem) => ({ watki, razem });
const w = (id, data, extra = {}) => ({
  id,
  lastMessageDateTime: data,
  read: false,
  type: 'COMMON',
  interlocutor: { login: `kup_${id}` },
  ...extra,
});
// ⚠️ `createdAt` JEST OBOWIAZKOWE W ATRAPIE (domyslne, zeby nie przepisywac wszystkich
// wywolan). Do 29.08.2026 atrapa NIE MIALA DATY W OGOLE, wiec zaden test nie mogl zauwazyc,
// ze poller wybiera wiadomosc po POZYCJI w tablicy — a Allegro oddaje OD NAJNOWSZEJ.
const msg = (tresc, odKupujacego, createdAt = '2026-08-28T19:00:00.000Z') => ({
  id: `m_${tresc}`,
  text: tresc,
  createdAt,
  author: { isInterlocutor: odKupujacego },
});

describe('poller wiadomosci Allegro', () => {
  let db;
  beforeEach(() => {
    db = openOmsDb(':memory:', { moduly: [modulRdzen, modulWiadomosci] });
  });
  afterEach(() => db.close());

  it('zapisuje nowe watki z obu kanalow', async () => {
    const p = createPollerWiadomosci({
      db,
      klienci: {
        allegro_swietlik: klientAtrapa({
          strony: [strona([w('a', '2026-08-28T20:00:00Z')], 1)],
          wiadomosci: { a: [msg('pytanie', true)] },
        }),
        allegro_polcien2: klientAtrapa({
          strony: [strona([w('b', '2026-08-28T19:00:00Z')], 1)],
          wiadomosci: { b: [msg('inne', true)] },
        }),
      },
      teraz: TERAZ,
    });

    await p.przebieg();

    expect(listaWatkow(db).map((x) => `${x.kanal}:${x.thread_id}`)).toEqual([
      'allegro_swietlik:a',
      'allegro_polcien2:b',
    ]);
  });

  it('NIE zatrzymuje sie na pierwszym znanym watku — kolejnosc nie jest zagwarantowana', async () => {
    zapiszWatek(db, {
      kanal: 'allegro_swietlik',
      threadId: 'znany',
      lastMessageDateTime: '2026-08-28T20:00:00Z',
      typ: 'COMMON',
      przeczytany: 0,
      ostatniaOdKupujacego: 1,
      ostatniaTresc: 'stare',
      pobranyAt: '2026-08-28T20:01:00Z',
    });
    const klient = klientAtrapa({
      strony: [
        strona([w('znany', '2026-08-28T20:00:00Z')], 2), // strona 1: bez zmian
        strona([w('nowy', '2026-08-28T21:00:00Z')], 2), // strona 2: NOWY, za znanym
      ],
      wiadomosci: { nowy: [msg('swieze', true)] },
    });
    const p = createPollerWiadomosci({ db, klienci: { allegro_swietlik: klient }, teraz: TERAZ });

    await p.przebieg();

    expect(watek(db, 'allegro_swietlik', 'nowy')).toBeTruthy();
  });

  it('nie dociaga wiadomosci watku, ktorego lastMessageDateTime sie nie zmienil', async () => {
    zapiszWatek(db, {
      kanal: 'allegro_swietlik',
      threadId: 'a',
      lastMessageDateTime: '2026-08-28T20:00:00Z',
      typ: 'COMMON',
      przeczytany: 0,
      ostatniaOdKupujacego: 1,
      ostatniaTresc: 'stare',
      pobranyAt: '2026-08-28T20:01:00Z',
    });
    const klient = klientAtrapa({ strony: [strona([w('a', '2026-08-28T20:00:00Z')], 1)] });
    const p = createPollerWiadomosci({ db, klienci: { allegro_swietlik: klient }, teraz: TERAZ });

    await p.przebieg();

    expect(klient.zapytaneOWiadomosci).toEqual([]);
  });

  it('zapisuje, czy OSTATNIA wiadomosc jest od kupujacego', async () => {
    const klient = klientAtrapa({
      strony: [strona([w('a', '2026-08-28T20:00:00Z')], 1)],
      // ⚠️ KOLEJNOSC JAK W ALLEGRO: OD NAJNOWSZEJ. Poprzednio fixture szedl
      // rosnaco i test przechodzil PRZYPADKIEM — brany element [-1] byl wtedy nasza
      // odpowiedzia. W Allegro [-1] to najstarszy wpis, czyli pytanie kupujacego.
      wiadomosci: {
        a: [
          msg('nasza odpowiedz', false, '2026-08-07T07:14:04.265Z'),
          msg('pytanie', true, '2026-08-06T18:22:05.982Z'),
        ],
      },
    });
    const p = createPollerWiadomosci({ db, klienci: { allegro_swietlik: klient }, teraz: TERAZ });

    await p.przebieg();

    const zapisany = watek(db, 'allegro_swietlik', 'a');
    expect(zapisany.ostatnia_od_kupujacego).toBe(0);
    expect(zapisany.ostatnia_tresc).toBe('nasza odpowiedz');
  });

  it('przenosi CALA korespondencje do lustra, nie sama ostatnia wiadomosc', async () => {
    const klient = klientAtrapa({
      strony: [strona([w('a', '2026-08-28T20:00:00Z')], 1)],
      wiadomosci: {
        a: [msg('odpowiedz', false, '2026-08-07T07:14:04.265Z'), msg('pytanie', true, '2026-08-06T18:22:05.982Z')],
      },
    });
    const p = createPollerWiadomosci({ db, klienci: { allegro_swietlik: klient }, teraz: TERAZ });

    await p.przebieg();

    expect(wiadomosciWatku(db, 'allegro_swietlik', 'a').map((m) => m.tresc)).toEqual(['pytanie', 'odpowiedz']);
  });

  it('awaria jednego kanalu NIE zabija drugiego', async () => {
    const p = createPollerWiadomosci({
      db,
      klienci: {
        allegro_swietlik: {
          pobierzWatki: async () => {
            throw new Error('Allegro: HTTP 500 przy /messaging/threads');
          },
        },
        allegro_polcien2: klientAtrapa({
          strony: [strona([w('b', '2026-08-28T19:00:00Z')], 1)],
          wiadomosci: { b: [msg('ok', true)] },
        }),
      },
      teraz: TERAZ,
    });

    const wynik = await p.przebieg();

    expect(watek(db, 'allegro_polcien2', 'b')).toBeTruthy();
    expect(wynik.bledy).toHaveLength(1);
    expect(wynik.bledy[0]).toContain('HTTP 500');
  });

  it('drugi przebieg w trakcie pierwszego jest POMINIETY, nie rownolegly', async () => {
    let zwolnij;
    const klient = {
      pobierzWatki: () =>
        new Promise((res) => {
          zwolnij = () => res({ watki: [], razem: 0 });
        }),
      pobierzWiadomosci: async () => ({ wiadomosci: [] }),
    };
    const p = createPollerWiadomosci({ db, klienci: { allegro_swietlik: klient }, teraz: TERAZ });

    const pierwszy = p.przebieg();
    const drugi = await p.przebieg();
    expect(drugi).toEqual({ pominiety: true });
    zwolnij();
    await pierwszy;
  });

  it('zatrzymuje sie na suficie stron, zamiast zapetlic sie na blednej odpowiedzi', async () => {
    let stron = 0;
    const klient = {
      // Allegro w kolko oddaje pelna strone i totalCount w nieskonczonosc.
      pobierzWatki: async () => {
        stron += 1;
        return {
          watki: Array.from({ length: 20 }, (_, i) => w(`x${stron}_${i}`, '2026-08-28T20:00:00Z')),
          razem: 999999,
        };
      },
      pobierzWiadomosci: async () => ({ wiadomosci: [msg('t', true)] }),
    };
    const p = createPollerWiadomosci({ db, klienci: { allegro_swietlik: klient }, teraz: TERAZ });

    await p.przebieg();

    expect(stron).toBeLessThanOrEqual(50);
  });
});

describe('rozstrzyganie wysyłki z lustra', () => {
  const kanal = 'allegro_polcien';
  const threadId = 'abazur';
  const tresc = 'Abażur będzie gotów jutro.';
  const data = (minuty) => new Date(TERAZ().getTime() + minuty * 60_000).toISOString();
  let db, wyslijWiadomosc, wyslijWiadomoscWSprawie;

  beforeEach(() => {
    db = openOmsDb(':memory:', { moduly: [modulRdzen, modulWiadomosci] });
    wyslijWiadomosc = vi.fn();
    wyslijWiadomoscWSprawie = vi.fn();
  });
  afterEach(() => {
    expect(wyslijWiadomosc).not.toHaveBeenCalled();
    expect(wyslijWiadomoscWSprawie).not.toHaveBeenCalled();
    db.close();
  });

  function przejmij(
    minuty,
    idWatku = threadId,
    { trescProby = tresc, wyslanyAt = null, blad = null, zZalacznikiem = false } = {},
  ) {
    const { lastInsertRowid: id } = db
      .prepare(
        `
      INSERT INTO allegro_odpowiedzi
        (kanal, thread_id, rodzaj, tresc, zapisany_at, wyslij_po, przejeta_at, wyslany_at, blad)
      VALUES (?, ?, 'reczna', ?, ?, ?, ?, ?, ?)
    `,
      )
      .run(kanal, idWatku, trescProby, data(minuty - 1), data(minuty), data(minuty), wyslanyAt, blad);
    if (zZalacznikiem) {
      db.prepare(
        `
        INSERT INTO allegro_odpowiedzi_zalaczniki (odpowiedz_id, nazwa, mime, rozmiar, sha256)
        VALUES (?, 'faktura.pdf', 'application/pdf', 128, ?)
      `,
      ).run(id, 'a'.repeat(64));
    }
    return () => db.prepare('SELECT wyslany_at, blad FROM allegro_odpowiedzi WHERE id = ?').get(id);
  }

  function przebieg(klient, brakiKanalu) {
    const klienci = { [kanal]: { ...klient, wyslijWiadomosc, wyslijWiadomoscWSprawie } };
    const opcje = { db, klienci, teraz: TERAZ, brakiKanalu };
    const sprawy = klient.pobierzSprawy && createOdswiezanieSpraw(opcje);
    return createPollerWiadomosci({ ...opcje, sprawy }).przebieg();
  }

  function watekZ(...wiadomosci) {
    return klientAtrapa({ strony: [strona([w(threadId, data(-1))], 1)], wiadomosci: { [threadId]: wiadomosci } });
  }

  it('potwierdza wysłanie w wątku po treści sprzedawcy i zachowuje datę z lustra', async () => {
    const wynik = przejmij(-7);
    await przebieg(watekZ(msg('  Abażur\n będzie  got&oacute;w jutro. ', false, data(-4))));
    expect(wynik()).toEqual({ wyslany_at: data(-4), blad: null });
  });

  it('jedną wiadomością potwierdza tylko najstarszą próbę tej samej treści', async () => {
    const mlodsza = przejmij(-7);
    const starsza = przejmij(-8);
    await przebieg(watekZ(msg(tresc, false, data(-7.5))));
    expect(starsza()).toEqual({ wyslany_at: data(-7.5), blad: null });
    expect(mlodsza()).toEqual({ wyslany_at: null, blad: null });
  });

  it('pomija wiadomość przypisaną już do wysłanej próby o tej samej treści', async () => {
    przejmij(-8, threadId, { wyslanyAt: data(-7.5), trescProby: `  ${tresc}\n` });
    const mlodsza = przejmij(-7);
    await przebieg(watekZ(msg(tresc, false, data(-7.5))));
    expect(mlodsza()).toEqual({ wyslany_at: null, blad: null });
  });

  it('wysłana próba bez własnej wiadomości w lustrze nie zajmuje wiadomości sprzedawcy wysłanej dużo później', async () => {
    przejmij(-40, threadId, { wyslanyAt: data(-39.9) });
    const mlodsza = przejmij(-20);
    const dataWiadomosci = data(-19.9);

    await przebieg(watekZ(msg(tresc, false, dataWiadomosci)));

    expect(mlodsza()).toEqual({ wyslany_at: dataWiadomosci, blad: null });
  });

  it.each([5, 7])('zachowuje drugą próbę w locie od %s min mimo wiadomości z pierwszej wysyłki', async (minuty) => {
    const trescProby = 'W załączniku faktura.';
    const wyslanyAt = data(-minuty - 0.9);
    const wyslana = przejmij(-minuty - 1, threadId, { trescProby, wyslanyAt });
    const wLocie = przejmij(-minuty, threadId, { trescProby, zZalacznikiem: true });

    await przebieg(watekZ(msg(trescProby, false, data(-minuty - 0.95))));

    expect(wyslana()).toEqual({ wyslany_at: wyslanyAt, blad: null });
    expect(wLocie()).toEqual({ wyslany_at: null, blad: null });
  });

  it.each([
    ['z jedną wiadomością', []],
    ['z wolną wiadomością z chwili przejęcia nowej próby', [data(-10.05), data(-10)]],
  ])('zachowuje brak potwierdzenia starej próby po ponownej wysyłce %s', async (_opis, dodatkoweDaty) => {
    const trescProby = 'W załączniku faktura.';
    const stara = przejmij(-60, threadId, { trescProby, blad: BRAK_POTWIERDZENIA });
    const wyslanyAt = data(-9.9);
    const nowa = przejmij(-10, threadId, { trescProby, wyslanyAt });
    const wiadomosci = [data(-9.95), ...dodatkoweDaty].map((utworzonaAt) => ({
      ...msg(trescProby, false, utworzonaAt),
      id: utworzonaAt,
    }));

    await przebieg(watekZ(...wiadomosci));

    expect(stara()).toEqual({ wyslany_at: null, blad: BRAK_POTWIERDZENIA });
    expect(nowa()).toEqual({ wyslany_at: wyslanyAt, blad: null });
  });

  it('zachowuje brak potwierdzenia starej próby, gdy kolejna wciąż czeka na wynik HTTP', async () => {
    const stara = przejmij(-60, threadId, { blad: BRAK_POTWIERDZENIA });
    const wLocie = przejmij(-5);

    await przebieg(watekZ(msg(tresc, false, data(-4.9))));

    expect(stara()).toEqual({ wyslany_at: null, blad: BRAK_POTWIERDZENIA });
    expect(wLocie()).toEqual({ wyslany_at: null, blad: null });
  });

  it.each([
    [2, null],
    [3, data(-7.9)],
  ])('przy dwóch wysłanych próbach rozstrzyga trzecią na podstawie %s wiadomości', async (ile, wyslanyAt) => {
    przejmij(-12, threadId, { wyslanyAt: data(-11.8) });
    przejmij(-10, threadId, { wyslanyAt: data(-9.8) });
    const wLocie = przejmij(-8);
    const wiadomosci = [-11.9, -9.9, -7.9].slice(0, ile).map((minuty) => ({
      ...msg(tresc, false, data(minuty)),
      id: data(minuty),
    }));

    await przebieg(watekZ(...wiadomosci));

    expect(wLocie()).toEqual({ wyslany_at: wyslanyAt, blad: null });
  });

  it('pozostawia próbę z załącznikiem przejętą trzy minuty temu mimo pasującej wiadomości', async () => {
    const wLocie = przejmij(-3, threadId, { zZalacznikiem: true });
    await przebieg(watekZ(msg(tresc, false, data(-2.5))));
    expect(wLocie()).toEqual({ wyslany_at: null, blad: null });
  });

  it('przypisuje wolne wiadomości od najstarszej daty do najstarszych prób', async () => {
    const mlodsza = przejmij(-7);
    const starsza = przejmij(-8);
    przejmij(-9, 'inny-watek', { wyslanyAt: data(-7.5) });
    przejmij(-9, threadId, { wyslanyAt: data(-7.5), trescProby: 'Inny abażur.' });
    await przebieg(watekZ(msg(tresc, false, data(-4)), { ...msg(tresc, false, data(-7.5)), id: 'starsza-odpowiedz' }));
    expect(starsza()).toEqual({ wyslany_at: data(-7.5), blad: null });
    expect(mlodsza()).toEqual({ wyslany_at: data(-4), blad: null });
  });

  it('pozostawia próbę przejętą pół minuty temu mimo pasującej wiadomości w lustrze', async () => {
    const wynik = przejmij(-0.5);
    await przebieg(watekZ(msg(tresc, false, data(-0.25))));
    expect(wynik()).toEqual({ wyslany_at: null, blad: null });
  });

  it('potwierdza wysłanie po wcześniejszym braku potwierdzenia, gdy wiadomość pojawi się w lustrze', async () => {
    const wynik = przejmij(-16);
    await przebieg(klientAtrapa());
    expect(wynik()).toEqual({ wyslany_at: null, blad: expect.stringContaining('Brak potwierdzenia') });

    await przebieg(watekZ(msg(tresc, false, data(-4))));
    expect(wynik()).toEqual({ wyslany_at: data(-4), blad: null });
  });

  it('zachowuje inny błąd mimo pasującej wiadomości w lustrze', async () => {
    const blad = 'Allegro: HTTP 500';
    const wynik = przejmij(-16, threadId, { blad });
    await przebieg(watekZ(msg(tresc, false, data(-4))));
    expect(wynik()).toEqual({ wyslany_at: null, blad });
  });

  it('potwierdza wysłanie w sprawie po treści sprzedawcy z zapasem na różnicę zegarów', async () => {
    const wynik = przejmij(-7, 'sprawa:reklamacja');
    await przebieg({
      ...klientAtrapa(),
      pobierzSprawy: async () => ({
        sprawy: [
          {
            id: 'reklamacja',
            currentState: { status: 'DISPUTE_ONGOING' },
            chat: { lastMessage: { createdAt: data(-6) } },
          },
        ],
      }),
      pobierzCzatSprawy: async () => [
        {
          id: 'sprzedawca',
          author: { role: 'SELLER' },
          text: 'Abażur będzie got&oacute;w\tjutro. ',
          createdAt: data(-8),
        },
        { id: 'kupujacy', author: { role: 'BUYER' }, text: tresc, createdAt: data(-9) },
      ],
    });
    expect(wynik()).toEqual({ wyslany_at: data(-8), blad: null });
  });

  it('oznacza brak potwierdzenia po 16 minutach, gdy kanał odświeżył się bez błędu', async () => {
    const wynik = przejmij(-16);
    await przebieg(watekZ());
    expect(wynik()).toEqual({
      wyslany_at: null,
      blad: 'Brak potwierdzenia wysłania. Sprawdź wątek w Allegro przed ponownym wysłaniem.',
    });
  });

  it('po 5 minutach wciąż czeka na wynik wysyłki mimo odświeżenia kanału', async () => {
    const wynik = przejmij(-5);
    await przebieg(watekZ());
    expect(wynik()).toEqual({ wyslany_at: null, blad: null });
  });

  it('pozostawia zaległą próbę bez zmian, gdy odświeżenie jej kanału się nie powiodło', async () => {
    const wynik = przejmij(-16);
    const odswiezenie = await przebieg({
      ...watekZ(),
      pobierzWiadomosci: async () => {
        throw Error('HTTP 503');
      },
    });
    expect(odswiezenie.bledy).toEqual([`${kanal}: HTTP 503`]);
    expect(wynik()).toEqual({ wyslany_at: null, blad: null });
  });

  it('pozostawia zaległą próbę bez zmian, gdy zabrakło uprawnienia do odświeżenia kanału', async () => {
    const wynik = przejmij(-16);
    await przebieg(watekZ(), () => ['allegro:api:messaging']);
    expect(wynik()).toEqual({ wyslany_at: null, blad: null });
  });

  it.each([
    ['pusta strona przed końcem listy', true],
    ['sufit stron przed końcem listy', false],
  ])('pozostawia zaległą próbę bez zmian, gdy odświeżanie kanału przerywa %s', async (_opis, pustaStrona) => {
    const wynik = przejmij(-16);
    await przebieg({
      ...watekZ(),
      pobierzWatki: async ({ offset }) => strona(pustaStrona && offset > 0 ? [] : [w(threadId, data(-1))], 999999),
    });
    expect(wynik()).toEqual({ wyslany_at: null, blad: null });
  });

  it.each([false, true])(
    'rozstrzyga brak wiadomości w sprawie tylko po odświeżeniu jej czatu (błąd: %s)',
    async (blad) => {
      const wynik = przejmij(-16, 'sprawa:reklamacja');
      await przebieg({
        ...klientAtrapa(),
        pobierzSprawy: async () => ({
          sprawy: [
            {
              id: 'reklamacja',
              currentState: { status: 'DISPUTE_ONGOING' },
              chat: { lastMessage: { createdAt: data(-4) } },
            },
          ],
        }),
        pobierzCzatSprawy: async () => {
          if (blad) throw Error('HTTP 503');
          return [{ id: 'kupujacy', author: { role: 'BUYER' }, text: tresc, createdAt: data(-4) }];
        },
      });
      expect(wynik()).toEqual({ wyslany_at: null, blad: blad ? null : expect.stringContaining('Brak potwierdzenia') });
    },
  );

  it.each([
    ['inna treść', msg('Inny abażur.', false, data(-4))],
    ['starsza wiadomość', msg(tresc, false, data(-10))],
    ['wiadomość kupującego', msg(tresc, true, data(-4))],
  ])('nie potwierdza wysłania, gdy w lustrze jest %s', async (_opis, wiadomosc) => {
    const wynik = przejmij(-7);
    await przebieg(watekZ(wiadomosc));
    expect(wynik()).toEqual({ wyslany_at: null, blad: null });
  });
});
