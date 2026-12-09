// Podjazd kuriera DPD z umowy własnej w serwisie podjazdów: grupa obok grup Allegro, ta sama ochrona
// (rezerwacja przed wysłaniem, podgląd, świeże przedziały tuż przed zamówieniem, jedno wywołanie).
// Klient DPD to atrapa wstrzyknięta do serwisu — żadne żądanie nie wychodzi do DPD ani do Allegro.
import { describe, expect, it, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { createPodjazdy } from '../../../src/moduly/wysylka/services/podjazdy.js';
import { createCzuwaczPodjazdow } from '../../../src/moduly/wysylka/services/czuwacz-podjazdow.js';

const adres = {
  name: 'Pracownia Półcień',
  street: 'Abażurowa 7',
  postalCode: '30-001',
  city: 'Kraków',
  countryCode: 'PL',
  email: 'biuro@polcien.example',
  phone: '500600700',
};
const DZIEN = '2026-09-23';
const zegar = () => new Date('2026-09-22T12:00:00Z');
const DPD_WZA = '03f26351-f683-4db2-8895-f2c599280e3c';
const RANO = { date: DZIEN, minTime: '10:00', maxTime: '13:00' };
const POPOLUDNIE = { date: DZIEN, minTime: '13:00', maxTime: '16:00' };

function dane() {
  const db = openOmsDb();
  const zamowienie = db.prepare(
    `INSERT INTO zamowienia (sklep,zrodlo_id,numer,utworzone_at,kwota_brutto) VALUES (?,?,?,'2026-09-22T08:00:00Z','0')`,
  );
  const a = Number(zamowienie.run('allegro_polcien', 1, 'A-100').lastInsertRowid);
  const s1 = Number(zamowienie.run('sklep_polcien', 2, 'S-200').lastInsertRowid);
  const s2 = Number(zamowienie.run('sklep_polcien', 3, 'S-201').lastInsertRowid);
  const wza = Number(
    db
      .prepare(
        `INSERT INTO przesylki (zamowienie_id,kurier,status,numer_listu,id_przesylki_kuriera,etykieta_sciezka,utworzona_at)
      VALUES (?,'allegro_wza','nadana','AD-1','shipment-1','etykieta.pdf','2026-09-22T08:00:00Z')`,
      )
      .run(a).lastInsertRowid,
  );
  const dpd = db.prepare(
    `INSERT INTO przesylki (zamowienie_id,kurier,status,numer_listu,etykieta_sciezka,utworzona_at)
    VALUES (?,'dpd','nadana',?,'etykieta.pdf','2026-09-22T08:00:00Z')`,
  );
  const d1 = Number(dpd.run(s1, '0000111111111U').lastInsertRowid);
  const d2 = Number(dpd.run(s2, '0000222222222U').lastInsertRowid);
  return { db, wza, d1, d2, s1, s2 };
}

function allegroKlient() {
  return {
    pobierzPrzesylkeWza: vi.fn(async (id) => ({
      id,
      deliveryMethodId: DPD_WZA,
      transport: ['DPD'],
      pickupAvailable: true,
      packages: [{ waybill: 'AD-1' }],
    })),
    pobierzPropozycjePodjazdu: vi.fn(async ({ shipmentIds }) => [
      { proposals: shipmentIds.map((shipmentId) => ({ shipmentId, pickupTimes: [RANO] })), address: adres },
    ]),
    zlecPodjazd: vi.fn(async () => ({ status: 'IN_PROGRESS' })),
    stanZleceniaPodjazdu: vi.fn(async () => ({ status: 'IN_PROGRESS' })),
  };
}

const przedzial = (od, doG) => ({ od, do: doG, range: `${od}-${doG}`, offset: '0' });
const POTWIERDZONY = { stan: 'potwierdzony', numer: 'ZL-7001', status: 'OK', opis: null, bledy: [] };

function dpdKlient({ przedzialy = [przedzial('10:00', '13:00'), przedzial('13:00', '16:00')], wynik } = {}) {
  return {
    terminyOdbioru: vi.fn(async () => ({ status: 'OK', przedzialy, nieparsowalne: [] })),
    zamowKuriera: vi.fn(async () => wynik ?? POTWIERDZONY),
  };
}

function usluga({ db, allegro = allegroKlient(), dpd = dpdKlient(), ...reszta }) {
  let nr = 0;
  const allegroDla = vi.fn(() => allegro);
  const podjazdy = createPodjazdy({
    db,
    teraz: zegar,
    allegroDla,
    dpdDla: () => dpd,
    uuid: () => `uuid-${++nr}`,
    moznaZlecac: true,
    ...reszta,
  });
  return { podjazdy, allegro, allegroDla, dpd };
}

const grupaDpd = (podglad) => podglad.grupy.find((g) => g.id === 'dpd_umowa');
const rezerwacje = (db, id) =>
  db.prepare('SELECT aktywna_rezerwacja FROM podjazdy_przesylki WHERE przesylka_id=?').all(id);

describe('serwis podjazdów — grupa DPD z umowy własnej', () => {
  it('grupa DPD z umowy obok grupy Allegro DPD — obie zamawialne niezależnie', async () => {
    const { db, wza, d1, d2, s1 } = dane();
    const { podjazdy, allegro, dpd } = usluga({ db });
    const podglad = await podjazdy.przygotuj({ ids: [wza, d1, d2], data: DZIEN, adres, kto: 'ola' });

    expect(podglad.grupy).toHaveLength(2);
    const g = grupaDpd(podglad);
    expect(g).toMatchObject({ kanal: 'dpd', etykieta: 'DPD — umowa własna', moznaZlecac: true });
    expect(g.terminy).toEqual([RANO, POPOLUDNIE]);
    expect(g.przesylki.map((p) => p.shipmentId)).toEqual(['0000111111111U', '0000222222222U']);
    expect(dpd.terminyOdbioru).toHaveBeenCalledWith({ kod: '30-001', kraj: 'PL' });
    // Parametry paczek z domyślnego szablonu zapisane w podglądzie (30 min).
    const domyslne = { liczba: 2, wagaLaczna: 2, wagaMax: 1, dlugoscMax: 110, szerokoscMax: 75, wysokoscMax: 1 };
    expect(g.paczki).toEqual(domyslne);
    const snapshot = JSON.parse(
      db.prepare('SELECT snapshot_json FROM podjazdy_podglady WHERE id=?').get(podglad.id).snapshot_json,
    );
    expect(snapshot.grupy.find((x) => x.id === 'dpd_umowa').paczki).toEqual(domyslne);
    expect(Date.parse(podglad.wygasaAt) - zegar().getTime()).toBe(30 * 60 * 1000);

    const wynikDpd = await podjazdy.zlec({ podgladId: podglad.id, grupaId: 'dpd_umowa', termin: RANO, kto: 'ola' });
    expect(dpd.zamowKuriera).toHaveBeenCalledTimes(1);
    expect(dpd.zamowKuriera.mock.calls[0][0]).toMatchObject({
      dzien: DZIEN,
      od: '10:00',
      do: '13:00',
      nadawca: { name: 'Pracownia Półcień', postalCode: '30-001', city: 'Kraków' },
      paczki: domyslne,
    });
    expect(wynikDpd).toMatchObject({
      przewoznik: 'dpd_umowa',
      kanal: 'dpd',
      stan: 'potwierdzony',
      pickup_id: 'ZL-7001',
    });
    expect(JSON.parse(wynikDpd.termin_json)).toEqual(RANO);
    expect(
      db
        .prepare('SELECT shipment_id, aktywna_rezerwacja FROM podjazdy_przesylki WHERE podjazd_id=? ORDER BY 1')
        .all(wynikDpd.id),
    ).toEqual([
      { shipment_id: '0000111111111U', aktywna_rezerwacja: 1 },
      { shipment_id: '0000222222222U', aktywna_rezerwacja: 1 },
    ]);
    const wpis = db.prepare("SELECT wynik FROM log WHERE zamowienie_id=? AND akcja='podjazd.zlecenie'").get(s1);
    expect(wpis.wynik).toContain('DPD — umowa własna');
    expect(wpis.wynik).toContain('paczek: 2');
    expect(wpis.wynik).toContain('łączna waga 2 kg');
    expect(wpis.wynik).toContain('110×75×1 cm');
    expect(allegro.zlecPodjazd).not.toHaveBeenCalled();

    const allegroGrupa = podglad.grupy.find((x) => x.id !== 'dpd_umowa');
    const wynikAllegro = await podjazdy.zlec({ podgladId: podglad.id, grupaId: allegroGrupa.id, termin: RANO });
    expect(allegro.zlecPodjazd).toHaveBeenCalledTimes(1);
    expect(wynikAllegro.przewoznik).toBe(DPD_WZA);
    expect(dpd.zamowKuriera).toHaveBeenCalledTimes(1);
  });

  it('parametry paczek z formularza zastępują szablon; wartość ≤ 0 odrzucona bez wywołania', async () => {
    const { db, d1 } = dane();
    const { podjazdy, dpd } = usluga({ db });
    const podglad = await podjazdy.przygotuj({ ids: [d1], data: DZIEN, adres });
    const blad = await podjazdy
      .zlec({ podgladId: podglad.id, grupaId: 'dpd_umowa', termin: RANO, paczki: { wagaLaczna: '0' } })
      .catch((e) => e);
    expect(blad).toBeInstanceOf(Error);
    expect(blad.pola).toEqual(['wagaLaczna']);
    expect(dpd.zamowKuriera).not.toHaveBeenCalled();
    expect(db.prepare('SELECT COUNT(*) AS n FROM podjazdy').get().n).toBe(0);

    await podjazdy.zlec({
      podgladId: podglad.id,
      grupaId: 'dpd_umowa',
      termin: RANO,
      paczki: { liczba: '3', wagaLaczna: '7,5', wagaMax: '4', dlugoscMax: '60', szerokoscMax: '40', wysokoscMax: '30' },
    });
    expect(dpd.zamowKuriera.mock.calls[0][0].paczki).toEqual({
      liczba: 3,
      wagaLaczna: 7.5,
      wagaMax: 4,
      dlugoscMax: 60,
      szerokoscMax: 40,
      wysokoscMax: 30,
    });
  });

  it('termin spoza świeżej listy przedziałów odrzucony bez zamówienia i bez rezerwacji', async () => {
    const { db, d1 } = dane();
    const { podjazdy, dpd } = usluga({ db });
    const podglad = await podjazdy.przygotuj({ ids: [d1], data: DZIEN, adres });
    dpd.terminyOdbioru.mockResolvedValueOnce({
      status: 'OK',
      przedzialy: [przedzial('13:00', '16:00')],
      nieparsowalne: [],
    });
    await expect(podjazdy.zlec({ podgladId: podglad.id, grupaId: 'dpd_umowa', termin: RANO })).rejects.toThrow(
      'zniknął',
    );
    expect(dpd.terminyOdbioru).toHaveBeenCalledTimes(2);
    expect(dpd.zamowKuriera).not.toHaveBeenCalled();
    expect(db.prepare('SELECT COUNT(*) AS n FROM podjazdy').get().n).toBe(0);
    expect(rezerwacje(db, d1)).toEqual([]);
  });

  it('termin spoza podglądu odrzucony bez zamówienia', async () => {
    const { db, d1 } = dane();
    const { podjazdy, dpd } = usluga({ db });
    const podglad = await podjazdy.przygotuj({ ids: [d1], data: DZIEN, adres });
    await expect(
      podjazdy.zlec({ podgladId: podglad.id, grupaId: 'dpd_umowa', termin: { ...RANO, maxTime: '17:00' } }),
    ).rejects.toThrow('nie pochodzi z aktualnego podglądu');
    expect(dpd.zamowKuriera).not.toHaveBeenCalled();
  });

  it('podwójne kliknięcie = jedno wywołanie zamówienia', async () => {
    const { db, d1 } = dane();
    const { podjazdy, dpd } = usluga({ db });
    const podglad = await podjazdy.przygotuj({ ids: [d1], data: DZIEN, adres });
    const klik = () => podjazdy.zlec({ podgladId: podglad.id, grupaId: 'dpd_umowa', termin: RANO });
    const wyniki = await Promise.allSettled([klik(), klik()]);
    expect(wyniki.some((w) => w.status === 'fulfilled')).toBe(true);
    const ponownie = await klik();
    expect(ponownie.pickup_id).toBe('ZL-7001');
    expect(dpd.zamowKuriera).toHaveBeenCalledTimes(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM podjazdy').get().n).toBe(1);
  });

  it('limit czasu → „nieznany”, bez drugiego wywołania, paczki zostają zarezerwowane, sprawdz nie woła Allegro', async () => {
    const { db, d1 } = dane();
    const { podjazdy, dpd, allegroDla } = usluga({
      db,
      dpd: dpdKlient({
        wynik: {
          stan: 'nieustalony',
          powod: 'limit_czasu',
          numer: null,
          status: null,
          opis: 'The operation was aborted due to timeout',
          bledy: [],
        },
      }),
    });
    const podglad = await podjazdy.przygotuj({ ids: [d1], data: DZIEN, adres });
    const wynik = await podjazdy.zlec({ podgladId: podglad.id, grupaId: 'dpd_umowa', termin: RANO });
    expect(wynik.stan).toBe('nieznany');
    expect(wynik.blad_opis).toContain('limit_czasu');
    expect(dpd.zamowKuriera).toHaveBeenCalledTimes(1);
    expect(rezerwacje(db, d1)).toEqual([{ aktywna_rezerwacja: 1 }]);

    const ponownie = await podjazdy.zlec({ podgladId: podglad.id, grupaId: 'dpd_umowa', termin: RANO });
    expect(ponownie.id).toBe(wynik.id);
    expect(dpd.zamowKuriera).toHaveBeenCalledTimes(1);
    await expect(podjazdy.przygotuj({ ids: [d1], data: DZIEN, adres })).rejects.toThrow('trwa już zlecenie');

    allegroDla.mockClear();
    const sprawdzony = await podjazdy.sprawdz({ id: wynik.id });
    expect(sprawdzony).toEqual(wynik);
    expect(allegroDla).not.toHaveBeenCalled();
    expect(dpd.zamowKuriera).toHaveBeenCalledTimes(1);
  });

  it('wyjątek klienta przy zamówieniu → „nieznany”, bez ponowienia, z rezerwacją', async () => {
    const { db, d1 } = dane();
    const dpd = dpdKlient();
    dpd.zamowKuriera.mockRejectedValue(Object.assign(new Error('przerwane'), { name: 'TimeoutError' }));
    const { podjazdy } = usluga({ db, dpd });
    const podglad = await podjazdy.przygotuj({ ids: [d1], data: DZIEN, adres });
    const wynik = await podjazdy.zlec({ podgladId: podglad.id, grupaId: 'dpd_umowa', termin: RANO });
    expect(wynik.stan).toBe('nieznany');
    expect(dpd.zamowKuriera).toHaveBeenCalledTimes(1);
    expect(rezerwacje(db, d1)).toEqual([{ aktywna_rezerwacja: 1 }]);
  });

  it('numer zlecenia bez statusu OK → „nieznany” z numerem, nie „potwierdzony”', async () => {
    const { db, d1 } = dane();
    const { podjazdy } = usluga({
      db,
      dpd: dpdKlient({
        wynik: { stan: 'nieustalony', powod: 'bez_potwierdzenia', numer: 'ZL-7002', status: 'WARN', opis: 'WARN' },
      }),
    });
    const podglad = await podjazdy.przygotuj({ ids: [d1], data: DZIEN, adres });
    const wynik = await podjazdy.zlec({ podgladId: podglad.id, grupaId: 'dpd_umowa', termin: RANO });
    expect(wynik).toMatchObject({ stan: 'nieznany', pickup_id: 'ZL-7002' });
    expect(rezerwacje(db, d1)).toEqual([{ aktywna_rezerwacja: 1 }]);
  });

  it('„odrzucony” zwalnia rezerwację i zapisuje opis DPD', async () => {
    const { db, d1 } = dane();
    const { podjazdy } = usluga({
      db,
      dpd: dpdKlient({
        wynik: {
          stan: 'odrzucony',
          numer: null,
          status: 'ERROR',
          opis: 'PICKUP_TIME_TOO_LATE: Za późno na zamówienie',
          bledy: [{ code: 'PICKUP_TIME_TOO_LATE', description: 'Za późno na zamówienie', fields: '' }],
        },
      }),
    });
    const podglad = await podjazdy.przygotuj({ ids: [d1], data: DZIEN, adres });
    const wynik = await podjazdy.zlec({ podgladId: podglad.id, grupaId: 'dpd_umowa', termin: RANO });
    expect(wynik.stan).toBe('odrzucony');
    expect(wynik.blad_opis).toContain('PICKUP_TIME_TOO_LATE: Za późno na zamówienie');
    expect(rezerwacje(db, d1)).toEqual([{ aktywna_rezerwacja: 0 }]);
    expect(grupaDpd(await podjazdy.przygotuj({ ids: [d1], data: DZIEN, adres })).przesylki).toHaveLength(1);
  });

  it('paczka DPD przejęta, ukryta albo nienadana nie wchodzi do grupy', async () => {
    const { db, d1, d2 } = dane();
    const { podjazdy } = usluga({ db });
    db.prepare("UPDATE przesylki SET przejeta_at='2026-09-22T09:00:00Z' WHERE id=?").run(d1);
    await expect(podjazdy.przygotuj({ ids: [d1], data: DZIEN, adres })).rejects.toThrow(`Przesyłka ${d1}`);
    db.prepare("UPDATE przesylki SET ukryta_at='2026-09-22T09:00:00Z' WHERE id=?").run(d2);
    await expect(podjazdy.przygotuj({ ids: [d2], data: DZIEN, adres })).rejects.toThrow(`Przesyłka ${d2}`);
    db.prepare("UPDATE przesylki SET ukryta_at=NULL, status='utworzona' WHERE id=?").run(d2);
    await expect(podjazdy.przygotuj({ ids: [d2], data: DZIEN, adres })).rejects.toThrow(`Przesyłka ${d2}`);
  });

  it('serwis działa w instalacji z samym DPD (bez kont Allegro)', async () => {
    const { db, d1, d2 } = dane();
    const dpd = dpdKlient();
    const podjazdy = createPodjazdy({ db, teraz: zegar, allegroDla: () => null, dpdDla: () => dpd });
    const podglad = await podjazdy.przygotuj({ ids: [d1, d2], data: DZIEN, adres });
    expect(podglad.grupy.map((g) => g.id)).toEqual(['dpd_umowa']);
    expect(podjazdy.pobierzPodglad({ id: podglad.id }).grupy[0].moznaZlecac).toBe(true);
    const wynik = await podjazdy.zlec({ podgladId: podglad.id, grupaId: 'dpd_umowa', termin: POPOLUDNIE });
    expect(wynik.stan).toBe('potwierdzony');
    expect(podjazdy.pobierzPodglad({ id: podglad.id }).grupy[0].moznaZlecac).toBe(false);
  });

  it('bez skonfigurowanego kuriera DPD paczka DPD nie dostaje podglądu', async () => {
    const { db, d1 } = dane();
    const podjazdy = createPodjazdy({ db, teraz: zegar, allegroDla: () => null, dpdDla: () => null });
    await expect(podjazdy.przygotuj({ ids: [d1], data: DZIEN, adres })).rejects.toThrow('DPD');
  });

  it('adres odbioru spoza Polski odrzucony dla grupy DPD bez wywołań i bez podglądu', async () => {
    const { db, wza, d1 } = dane();
    const { podjazdy, allegro, dpd } = usluga({ db });
    const zagranica = { ...adres, postalCode: '602 00', city: 'Brno', countryCode: 'CZ' };
    await expect(podjazdy.przygotuj({ ids: [wza, d1], data: DZIEN, adres: zagranica })).rejects.toThrow(
      'DPD — umowa własna: odbiór tylko z adresu w Polsce.',
    );
    expect(dpd.terminyOdbioru).not.toHaveBeenCalled();
    expect(dpd.zamowKuriera).not.toHaveBeenCalled();
    expect(allegro.pobierzPropozycjePodjazdu).not.toHaveBeenCalled();
    expect(db.prepare('SELECT COUNT(*) AS n FROM podjazdy_podglady').get().n).toBe(0);
  });
});

describe('czuwacz podjazdów', () => {
  it('pomija zlecenia DPD z umowy własnej', async () => {
    const db = openOmsDb();
    db.prepare(
      `INSERT INTO podjazdy_podglady (id,snapshot_json,wygasa_at,utworzony_at)
      VALUES ('pg','{}','2026-09-22T13:00:00Z','2026-09-22T10:00:00Z')`,
    ).run();
    const wiersz = db.prepare(
      `INSERT INTO podjazdy (podglad_id,grupa_id,command_id,kanal,przewoznik,adres_json,termin_json,stan,utworzony_at)
      VALUES ('pg',?,?,?,?,'{}','{}','nieznany','2026-09-22T10:00:00Z')`,
    );
    wiersz.run('dpd_umowa', 'uuid-dpd', 'dpd', 'dpd_umowa');
    const allegroId = Number(wiersz.run('allegro', 'uuid-allegro', 'allegro_polcien', DPD_WZA).lastInsertRowid);
    const sprawdz = vi.fn(async () => ({}));
    const czuwacz = createCzuwaczPodjazdow({ db, podjazdy: { sprawdz }, teraz: zegar });
    const wynik = await czuwacz.przebieg();
    expect(sprawdz.mock.calls).toEqual([[{ id: allegroId }]]);
    expect(wynik.zlecenia).toBe(1);
  });
});
