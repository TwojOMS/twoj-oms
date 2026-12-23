import { describe, it, expect, vi } from 'vitest';
import { kurierInpostZUstawien } from '../../../src/moduly/wysylka/kurierzy.ts';

// Nakładka kuriera InPost z Ustawień: „Opłać ponownie” i „Anuluj u kuriera” idą do bieżącego klienta ShipX
// z tymi samymi argumentami; klient bez metody daje odmowę dla operatora, nie TypeError.
const ZAPIS = { ustawienia: { organizacja: '1' }, sekrety: { token: 'eyJTESTOWY' } };
const NADAWCA = {
  nazwa: 'Pracownia Półcień',
  ulica: 'ul. Przykładowa 1',
  kod: '00-001',
  miasto: 'Lampowo',
  phone: '600000000',
  email: 'sklep@example.com',
};
const nakladka = (klient) =>
  kurierInpostZUstawien({ wczytaj: () => ZAPIS, nadawca: () => NADAWCA, fabryka: () => klient });

describe('kurierInpostZUstawien — opłata i anulowanie nieopłaconej przesyłki', () => {
  it('oplacPonownie przekazuje identyfikator i zamówienie, oddaje wynik klienta', async () => {
    const wynik = { numerListu: '620000000000000000000001' };
    const klient = { nadaj: vi.fn(), oplacPonownie: vi.fn().mockResolvedValue(wynik) };
    const zamowienie = { id: 7, sklep: 'allegro_polcien' };
    expect(await nakladka(klient).oplacPonownie('3100000001', zamowienie)).toBe(wynik);
    expect(klient.oplacPonownie).toHaveBeenCalledWith('3100000001', zamowienie);
  });

  it('anulujNieoplacona przekazuje identyfikator, oddaje wynik klienta', async () => {
    const wynik = { anulowana: true, status: 'brak' };
    const klient = { nadaj: vi.fn(), anulujNieoplacona: vi.fn().mockResolvedValue(wynik) };
    expect(await nakladka(klient).anulujNieoplacona('3100000001')).toBe(wynik);
    expect(klient.anulujNieoplacona).toHaveBeenCalledWith('3100000001');
  });

  it('klient bez metod → odmowa dla operatora, nie TypeError', async () => {
    const k = nakladka({ nadaj: vi.fn() });
    await expect(k.oplacPonownie('3100000001', { id: 7, sklep: 'pro' })).rejects.toMatchObject({
      message: 'Kurier InPost nie obsługuje ponownej opłaty.',
      dlaOperatora: true,
    });
    await expect(k.anulujNieoplacona('3100000001')).rejects.toMatchObject({
      message: 'Kurier InPost nie obsługuje anulowania nieopłaconej przesyłki.',
      dlaOperatora: true,
    });
  });

  it('bez zapisu w Ustawieniach → ta sama odmowa co przy nadaniu, klient niebudowany', async () => {
    const fabryka = vi.fn();
    const k = kurierInpostZUstawien({ wczytaj: () => null, nadawca: () => NADAWCA, fabryka });
    await expect(k.oplacPonownie('3100000001')).rejects.toThrow(/nie jest skonfigurowany/);
    await expect(k.anulujNieoplacona('3100000001')).rejects.toThrow(/nie jest skonfigurowany/);
    expect(fabryka).not.toHaveBeenCalled();
  });
});
