import { expect, it } from 'vitest';
import { nowyPanel, jako, get } from '../../pomoc/panel-konta-testowe.js';
import { zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { createErliAdapter, stanErliWPamieci } from '../../../src/oms/erli/adapter.js';
import { createPoller } from '../../../src/moduly/kanaly/services/poller.js';
import { createAtrapaErli } from '../../../deploy/proba/atrapy/erli.mjs';
import { zapiszZamowienie } from '../../../src/oms/db/zamowienia.js';
import { fmtDataCzas, fmtDzienKrotko } from '../../../src/domena/format-daty.js';

// Karta pokazuje zgłoszenia zwrotu wyłącznie z tabeli `zwroty_kanalu` (zapisuje je odczyt zgłoszeń z kanału),
// a nie z surowych danych zamówienia. Wiersz wstawiany wprost — tak, jak zapisuje go odczyt zgłoszeń.
function wstawZgloszenie(db, w) {
  const teraz = '2026-11-11T12:00:00Z';
  return Number(
    db
      .prepare(
        `INSERT INTO zwroty_kanalu
        (kanal, zewnetrzne_id, zamowienie_id, zewnetrzne_zamowienie_id, status_kanalu, status, utworzono_w_kanale_at,
         doreczono_at, przewoznik, numer_nadania, powod, komentarz_kupujacego, pozycje_json, zwrot_id, pobrano_at, aktualizacja_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        w.kanal,
        w.zewnetrzne_id,
        w.zamowienie_id ?? null,
        w.zewnetrzne_zamowienie_id ?? 'zam-1',
        w.status_kanalu,
        w.status,
        w.utworzono_w_kanale_at ?? teraz,
        w.doreczono_at ?? null,
        w.przewoznik ?? null,
        w.numer_nadania ?? null,
        w.powod ?? null,
        w.komentarz_kupujacego ?? null,
        JSON.stringify(w.pozycje ?? []),
        w.zwrot_id ?? null,
        teraz,
        teraz,
      ).lastInsertRowid,
  );
}

const sekcje = (html) => html.match(/<div class="zgloszenie-zwrotu">[\s\S]*?<\/div>/g) ?? [];

it('ERLI: zgłoszenie na karcie z tabeli zgłoszeń, bez numeru konta w bazie i HTML, „Rozlicz” do czasu rozliczenia', async () => {
  const p = nowyPanel();
  try {
    zalozKonto(p.db, { login: 'operator', imie: 'Operator', haslo: 'h', rola: 'administrator', admin: true });
    const admin = jako(p.db, 'operator');
    p.db
      .prepare(
        `INSERT INTO kanaly_sprzedazy
      (klucz,typ,nazwa,srodowisko,zrodlo,raport,autoryzacja,pobieranie,od_utc,wersja,generacja,generacja_importu,utworzono_at,zmieniono_at,aktor_id,aktor_login)
      VALUES ('nietypowy','erli','Test','produkcja','panel','TEST','polaczone','wlaczone','2026-11-01',1,1,1,'2026-11-11','2026-11-11',0,'test')`,
      )
      .run();
    const teraz = () => new Date('2026-11-11T12:00:00Z');
    const klient = createAtrapaErli({ db: p.db, kanal: 'nietypowy', env: { OMS_TRYB: 'proba' }, teraz });
    // Surowy transport atrapy omija dodatkową redakcję klienta HTTP: sprawdzamy sam import.
    const dane = await (
      await klient.fetchImpl('https://sklep.polcien.example/orders/_search', {
        method: 'POST',
        body: JSON.stringify({ pagination: { limit: 200 } }),
      })
    ).json();
    const zgloszone = dane.filter((z) => z.returns?.length);
    expect(zgloszone).toHaveLength(1);
    const surowe = zgloszone[0];
    const numerKonta = surowe.returns[0].bankAccount.number;
    const kanal = createErliAdapter({
      klient: {
        ...klient,
        zmianyZamowien: async () => dane.map((payload, i) => ({ id: String(i), payload: structuredClone(payload) })),
        szukajZamowien: async () => [],
      },
      stan: stanErliWPamieci(),
      teraz,
    });
    const poller = createPoller({ db: p.db, sklep: 'nietypowy', kanal });
    await poller.przebieg();
    const wiersze = p.db.prepare('SELECT * FROM zamowienia WHERE sklep=?').all('nietypowy');
    expect(JSON.stringify(wiersze)).not.toContain(numerKonta);
    expect(JSON.stringify(wiersze)).not.toContain('bankAccount');
    const z = wiersze.find((w) => w.zrodlo_id === surowe.id);
    expect(JSON.parse(z.surowe_json).returns).toHaveLength(1);

    // Same `returns` w danych zamówienia nie dają sekcji — źródłem jest tabela zgłoszeń.
    const przed = await get(p.app, `/zamowienia/${z.id}`, admin);
    expect(przed.statusCode).toBe(200);
    expect(sekcje(przed.body)).toHaveLength(0);
    expect(przed.body).not.toContain('Zgłoszenie zwrotu z ERLI');

    const created = surowe.returns[0].created;
    const id = wstawZgloszenie(p.db, {
      kanal: 'nietypowy',
      zewnetrzne_id: `${surowe.id}:${created}:0`,
      zamowienie_id: z.id,
      zewnetrzne_zamowienie_id: String(surowe.id),
      status_kanalu: 'zgloszony',
      status: 'zgloszony',
      utworzono_w_kanale_at: created,
      powod: 'Kupujący zrezygnował z zakupu',
      komentarz_kupujacego: 'Wybieram inny wzór',
      pozycje: [{ offerId: null, nazwa: surowe.items[0].name, ilosc: 1, cenaGr: null, klucz: null }],
    });
    const karta = await get(p.app, `/zamowienia/${z.id}`, admin);
    expect(karta.statusCode).toBe(200);
    expect(karta.body).not.toContain(numerKonta);
    expect(karta.body).not.toContain('bankAccount');
    expect(sekcje(karta.body)).toHaveLength(1);
    const sekcja = sekcje(karta.body)[0];
    expect(sekcja).toContain('Zgłoszony');
    expect(sekcja).toContain(fmtDataCzas(created));
    expect(sekcja).toContain('Kupujący zrezygnował z zakupu');
    expect(sekcja).toContain('Wybieram inny wzór');
    expect(sekcja).toContain(`${surowe.items[0].name} — 1 szt.`);
    expect(sekcja).toContain(`href="/zamowienia/${z.id}/zwrot?zgloszenie=${id}"`);
    expect(sekcja).toContain('>Rozlicz</a>');

    // Rozliczone zgłoszenie zostaje na karcie, ale bez „Rozlicz”.
    const zwrotId = p.db
      .prepare("INSERT INTO zwroty (zamowienie_id, data, kwota, utworzony_at) VALUES (?, '2026-11-12', '0.00', ?)")
      .run(z.id, '2026-11-12T10:00:00Z').lastInsertRowid;
    p.db.prepare('UPDATE zwroty_kanalu SET zwrot_id=? WHERE id=?').run(zwrotId, id);
    const rozliczone = sekcje((await get(p.app, `/zamowienia/${z.id}`, admin)).body);
    expect(rozliczone).toHaveLength(1);
    expect(rozliczone[0]).not.toContain('Rozlicz');
    expect(rozliczone[0]).not.toContain('zgloszenie=');

    // Treść z kanału jest escapowana.
    p.db
      .prepare('UPDATE zwroty_kanalu SET komentarz_kupujacego=?, powod=?, pozycje_json=? WHERE id=?')
      .run(
        '<script>zwrotXss()</script>',
        '<b>nowyPowod</b>',
        JSON.stringify([{ offerId: null, nazwa: '<i>abażur</i>', ilosc: 2, cenaGr: null, klucz: null }]),
        id,
      );
    const xss = (await get(p.app, `/zamowienia/${z.id}`, admin)).body;
    expect(xss).toContain('&lt;script&gt;zwrotXss()&lt;/script&gt;');
    expect(xss).not.toContain('<script>zwrotXss()');
    expect(xss).toContain('&lt;b&gt;nowyPowod&lt;/b&gt;');
    expect(xss).toContain('&lt;i&gt;abażur&lt;/i&gt; — 2 szt.');

    const bez = p.db
      .prepare('SELECT id FROM zamowienia WHERE sklep=? AND zrodlo_id<>? LIMIT 1')
      .get('nietypowy', surowe.id);
    expect(sekcje((await get(p.app, `/zamowienia/${bez.id}`, admin)).body)).toHaveLength(0);
    expect(p.db.prepare('SELECT COUNT(*) AS n FROM zwroty_pozycje').get().n).toBe(0);
  } finally {
    await p.app.close();
    p.db.close();
  }
});

const zamowienieAllegro = (nr) => ({
  zrodlo_id: nr,
  numer: `AL-${nr}`,
  klient: { first_name: 'Anna', last_name: 'Półcień', address_1: 'Lampowa 1', postcode: '00-950', city: 'Warszawa' },
  dostawa: {},
  metoda_wysylki: 'allegro_kurier',
  kwota_pobrania: null,
  chce_fakture: 0,
  nip: null,
  kwota_brutto: '258.00',
  koszt_dostawy_brutto: '0.00',
  anulowane: 0,
  status_woo: 'processing',
  oplacone_at: '2026-11-01T10:00:00Z',
  utworzone_at: '2026-11-01T10:00:00Z',
  pozycje: [{ nazwa: 'Lampa wisząca Półcień', sku: 'LAMPA-W1', ilosc: 2, cena_brutto: '129.00', vat: null }],
});

it('Allegro: status po polsku, doręczono, termin decyzji, przewoźnik, numer nadania, pozycje i powód; kilka zgłoszeń', async () => {
  const p = nowyPanel();
  try {
    zalozKonto(p.db, { login: 'operator', imie: 'Operator', haslo: 'h', rola: 'administrator', admin: true });
    const admin = jako(p.db, 'operator');
    const id = zapiszZamowienie(p.db, 'allegro_polcien', zamowienieAllegro(7101), {});
    const inne = zapiszZamowienie(p.db, 'allegro_polcien', zamowienieAllegro(7102), {});
    const doreczono = '2026-11-20T09:15:00Z';
    const pierwsze = wstawZgloszenie(p.db, {
      kanal: 'allegro_polcien',
      zewnetrzne_id: 'a1b2c3d4-0000-4000-8000-000000000001',
      zamowienie_id: id,
      status_kanalu: 'DELIVERED',
      status: 'doreczony',
      utworzono_w_kanale_at: '2026-11-15T08:00:00Z',
      doreczono_at: doreczono,
      przewoznik: 'INPOST',
      numer_nadania: '620000000000000000000001',
      powod: 'Niezgodny z opisem',
      pozycje: [{ offerId: '1700000001', nazwa: 'Abażur lniany Półcień', ilosc: 1, cenaGr: 12900, klucz: 's1' }],
    });
    const drugie = wstawZgloszenie(p.db, {
      kanal: 'allegro_polcien',
      zewnetrzne_id: 'a1b2c3d4-0000-4000-8000-000000000002',
      zamowienie_id: id,
      status_kanalu: 'SOME_NEW_STATUS',
      status: 'nieznany',
      utworzono_w_kanale_at: '2026-11-16T08:00:00Z',
      pozycje: [{ offerId: '1700000002', nazwa: null, ilosc: 3, cenaGr: 100, klucz: null }],
    });
    // Zgłoszenie innego zamówienia nie trafia na tę kartę.
    wstawZgloszenie(p.db, {
      kanal: 'allegro_polcien',
      zewnetrzne_id: 'a1b2c3d4-0000-4000-8000-000000000003',
      zamowienie_id: inne,
      status_kanalu: 'IN_TRANSIT',
      status: 'w_drodze',
      powod: 'Powód cudzego zamówienia',
    });
    const karta = await get(p.app, `/zamowienia/${id}`, admin);
    expect(karta.statusCode).toBe(200);
    expect(karta.body).not.toContain('Powód cudzego zamówienia');
    const [a, b] = sekcje(karta.body);
    expect(sekcje(karta.body)).toHaveLength(2);
    expect(a).toContain('Doręczony');
    expect(a).toContain(fmtDataCzas(doreczono));
    expect(a).toContain(fmtDzienKrotko('2026-11-27'));
    expect(a).toContain('INPOST');
    expect(a).toContain('620000000000000000000001');
    expect(a).toContain('Abażur lniany Półcień — 1 szt.');
    expect(a).toContain('Niezgodny z opisem');
    expect(a).toContain(`href="/zamowienia/${id}/zwrot?zgloszenie=${pierwsze}"`);
    expect(b).toContain('SOME_NEW_STATUS');
    expect(b).toContain('1700000002 — 3 szt.');
    expect(b).not.toContain('Termin');
    expect(b).toContain(`href="/zamowienia/${id}/zwrot?zgloszenie=${drugie}"`);
    expect(p.db.prepare('SELECT COUNT(*) AS n FROM zwroty').get().n).toBe(0);
  } finally {
    await p.app.close();
    p.db.close();
  }
});

it('Allegro: wiersz „Prowizja zwrócona” = suma rabatów GRANTED zamówienia; bez takich rabatów wiersza nie ma', async () => {
  const p = nowyPanel();
  try {
    zalozKonto(p.db, { login: 'operator', imie: 'Operator', haslo: 'h', rola: 'administrator', admin: true });
    const admin = jako(p.db, 'operator');
    const id = zapiszZamowienie(p.db, 'allegro_polcien', zamowienieAllegro(7201), {});
    const inne = zapiszZamowienie(p.db, 'allegro_polcien', zamowienieAllegro(7202), {});
    const odrzucone = zapiszZamowienie(p.db, 'allegro_polcien', zamowienieAllegro(7203), {});
    let n = 0;
    const rabat = (zamowienieId, kwotaGr, status = 'GRANTED') => {
      n += 1;
      p.db
        .prepare(
          `INSERT INTO zwroty_rabaty (kanal, zewnetrzne_id, zamowienie_id, line_item_id, ilosc, kwota_gr, status, typ,
             utworzono_w_kanale_at) VALUES ('allegro_polcien', ?, ?, ?, 1, ?, ?, 'AUTOMATIC', '2026-11-26T10:00:00Z')`,
        )
        .run(`rabat-${n}`, zamowienieId, `linia-${n}`, kwotaGr, status);
    };
    rabat(id, 624);
    rabat(id, 2117);
    rabat(id, 5000, 'REJECTED');
    rabat(inne, 300);
    rabat(odrzucone, 900, 'REJECTED');
    const wiersz = (html) => html.match(/<div class="prowizja-zwrocona">[\s\S]*?<\/div>/g) ?? [];
    const karta = await get(p.app, `/zamowienia/${id}`, admin);
    expect(karta.statusCode).toBe(200);
    expect(wiersz(karta.body)).toEqual([
      '<div class="prowizja-zwrocona"><span>Prowizja zwrócona</span><span>27,41 zł</span></div>',
    ]);
    expect(wiersz((await get(p.app, `/zamowienia/${odrzucone}`, admin)).body)).toEqual([]);
  } finally {
    await p.app.close();
    p.db.close();
  }
});
