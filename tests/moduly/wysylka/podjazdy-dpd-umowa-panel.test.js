// Podjazd DPD z umowy własnej przez prawdziwy panel: kurier DPD z Ustawień, bez kont Allegro, parametry paczek
// z formularza zlecenia. Fabryka klienta DPD jest podmieniona — żadne żądanie nie wychodzi do DPD.
import { describe, it, expect, vi } from 'vitest';
import { zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { dzienWarszawa } from '../../../src/domena/format-daty.js';
import { nowyPanel, jako, post } from '../../pomoc/panel-konta-testowe.js';
import { modulRdzen } from '../../../src/moduly/rdzen/modul.ts';
import { modulWeb } from '../../../src/core/web/modul.ts';
import { modulKanaly } from '../../../src/moduly/kanaly/modul.ts';
import { modulFaktury } from '../../../src/moduly/faktury/modul.ts';
import { modulWiadomosci } from '../../../src/moduly/wiadomosci/modul.ts';
import { createModulZamowienia } from '../../../src/moduly/zamowienia/modul.ts';
import { createModulWysylka } from '../../../src/moduly/wysylka/modul.ts';
import { modulMagazyn } from '../../../src/moduly/magazyn/modul.ts';
import { modulUstawienia } from '../../../src/moduly/ustawienia/modul.ts';
import { modulMarketing } from '../../../src/moduly/marketing/modul.ts';
import { modulZdrowie } from '../../../src/moduly/zdrowie/modul.ts';

const NADAWCA = {
  DPD_NADAWCA_NAZWA: 'Pracownia Półcień',
  DPD_NADAWCA_ULICA: 'Abażurowa 7',
  DPD_NADAWCA_KOD: '30-001',
  DPD_NADAWCA_MIASTO: 'Kraków',
};
const ADRES = {
  name: 'Pracownia Półcień',
  street: 'Abażurowa 7',
  postalCode: '30-001',
  city: 'Kraków',
  countryCode: 'PL',
  email: 'biuro@polcien.example',
  phone: '500600700',
};

describe('podjazd DPD z umowy własnej w panelu bez Allegro', () => {
  it('DPD z Ustawień: podgląd i zamówienie z parametrami paczek z formularza', async () => {
    const terminyOdbioru = vi.fn(async () => ({
      status: 'OK',
      przedzialy: [{ od: '10:00', do: '13:00', range: '10:00-13:00', offset: '0' }],
      nieparsowalne: [],
    }));
    const zamowKuriera = vi.fn(async () => ({ stan: 'potwierdzony', numer: 'ZL-9001', status: 'OK', bledy: [] }));
    const createDpd = vi.fn(() => ({
      nadaj: vi.fn(),
      statusPrzesylki: vi.fn(),
      sprawdzPolaczenie: vi.fn(),
      terminyOdbioru,
      zamowKuriera,
    }));
    const moduly = [
      modulRdzen,
      modulWeb,
      modulKanaly,
      modulFaktury,
      modulWiadomosci,
      createModulZamowienia({ zWiadomosciami: true }),
      createModulWysylka({ fabryki: { createDpd } }),
      modulMagazyn,
      modulUstawienia,
      modulMarketing,
      modulZdrowie,
    ];
    const { app, db } = nowyPanel({ moduly, env: NADAWCA });
    zalozKonto(db, { login: 'ola', imie: 'Ola', haslo: 'h', rola: 'administrator', admin: true });
    const admin = jako(db, 'ola');
    const zapis = await post(app, '/ustawienia/integracje/dpd', admin, {
      nazwa: 'DPD',
      login: '11112222',
      fid: '333444',
      haslo: 'Zmyslone-Haslo-1',
      typEtykiety: 'A4',
      kanal: '',
    });
    expect(zapis.statusCode, zapis.body).toBe(303);
    const zid = Number(
      db
        .prepare(
          `INSERT INTO zamowienia (sklep,zrodlo_id,numer,utworzone_at,kwota_brutto)
          VALUES ('sklep_polcien',1,'S-300','2026-09-22T08:00:00Z','0')`,
        )
        .run().lastInsertRowid,
    );
    const pid = Number(
      db
        .prepare(
          `INSERT INTO przesylki (zamowienie_id,kurier,status,numer_listu,etykieta_sciezka,utworzona_at)
          VALUES (?,'dpd','nadana','0000333333333U','etykieta.pdf','2026-09-22T08:00:00Z')`,
        )
        .run(zid).lastInsertRowid,
    );
    const data = dzienWarszawa(new Date().toISOString());
    try {
      const podglad = await post(app, '/przesylki/podjazdy/podglad', admin, { ids: String(pid), data, ...ADRES });
      expect(podglad.statusCode, podglad.body).toBe(200);
      const podgladId = db.prepare('SELECT id FROM podjazdy_podglady').get().id;
      const zlec = await post(app, '/przesylki/podjazdy/zlec', admin, {
        podgladId,
        grupaId: 'dpd_umowa',
        termin: JSON.stringify({ date: data, minTime: '10:00', maxTime: '13:00' }),
        liczba: '1',
        wagaLaczna: '2.5',
        wagaMax: '2.5',
        dlugoscMax: '40',
        szerokoscMax: '30',
        wysokoscMax: '20',
      });
      expect(zlec.statusCode, zlec.body).toBe(302);
      expect(zamowKuriera).toHaveBeenCalledTimes(1);
      expect(zamowKuriera.mock.calls[0][0].paczki).toEqual({
        liczba: 1,
        wagaLaczna: 2.5,
        wagaMax: 2.5,
        dlugoscMax: 40,
        szerokoscMax: 30,
        wysokoscMax: 20,
      });
      expect(db.prepare('SELECT przewoznik, kanal, stan, pickup_id FROM podjazdy').get()).toEqual({
        przewoznik: 'dpd_umowa',
        kanal: 'dpd',
        stan: 'potwierdzony',
        pickup_id: 'ZL-9001',
      });
    } finally {
      await app.close();
      db.close();
    }
  });
});
