// Reguły formularza kuriera DPD w Ustawieniach (czyste funkcje).
import { describe, it, expect } from 'vitest';
import { sprawdzFormularzDpd, opcjeKlientaDpd, ADRESY_DPD } from '../../src/domena/konfiguracja-dpd.js';
import { sledzeniePrzesylki } from '../../src/domena/sledzenie-przesylki.js';
import { wczytajKurierow } from '../../src/moduly/wysylka/kurierzy.ts';

const OK = { nazwa: 'DPD', login: '11112222', fid: '333444', haslo: 'h', typEtykiety: 'LBL_PRINTER' };

describe('sprawdzFormularzDpd', () => {
  it('poprawny formularz: bez błędów, przycięte pola, hasło dosłownie (spacje w środku hasła zostają)', () => {
    const w = sprawdzFormularzDpd({ ...OK, login: ' 11112222 ', haslo: 'a b ' });
    expect(w.bledy).toEqual([]);
    expect(w.ustawienia).toEqual({
      nazwa: 'DPD',
      login: '11112222',
      fid: '333444',
      typEtykiety: 'LBL_PRINTER',
      centrumKosztowe: '',
    });
    expect(w.sekrety).toEqual({ haslo: 'a b ', kanal: '' });
  });

  it('centrum kosztowe: opcjonalne, przycięte, najwyżej 64 znaki', () => {
    expect(sprawdzFormularzDpd({ ...OK, centrumKosztowe: ' MPK-07 ' }).ustawienia.centrumKosztowe).toBe('MPK-07');
    expect(sprawdzFormularzDpd({ ...OK, centrumKosztowe: 'x'.repeat(65) }).bledy).toEqual([
      'Centrum kosztowe może mieć najwyżej 64 znaki.',
    ]);
  });

  it('każde pole wymagane ma własny powód', () => {
    const w = sprawdzFormularzDpd({});
    expect(w.bledy).toEqual([
      'Podaj nazwę — dowolną, np. „DPD”.',
      'Podaj login od DPD.',
      'Podaj główny numer klienta DPD (Master FID).',
      'Wybierz typ etykiety.',
      'Podaj hasło od DPD.',
    ]);
  });

  it('Master FID tylko cyfry; nieznany typ etykiety odrzucony; za długa nazwa', () => {
    expect(sprawdzFormularzDpd({ ...OK, fid: '12-34' }).bledy).toEqual([
      'Główny numer klienta DPD (Master FID) to same cyfry.',
    ]);
    expect(sprawdzFormularzDpd({ ...OK, typEtykiety: 'A6' }).bledy).toEqual(['Wybierz typ etykiety.']);
    expect(sprawdzFormularzDpd({ ...OK, nazwa: 'x'.repeat(61) }).bledy).toEqual([
      'Nazwa może mieć najwyżej 60 znaków.',
    ]);
  });

  it('puste hasło i kanał przy istniejącym zapisie = zostaw zapisane; samo białe hasło też', () => {
    const zapisane = { ustawienia: {}, sekrety: { haslo: 'stare', kanal: 'K1' } };
    const w = sprawdzFormularzDpd({ ...OK, haslo: '   ', kanal: '' }, zapisane);
    expect(w.bledy).toEqual([]);
    expect(w.sekrety).toEqual({ haslo: 'stare', kanal: 'K1' });
    expect(sprawdzFormularzDpd({ ...OK, haslo: 'nowe', kanal: 'K2' }, zapisane).sekrety).toEqual({
      haslo: 'nowe',
      kanal: 'K2',
    });
  });
});

describe('opcjeKlientaDpd', () => {
  const zapis = { ustawienia: { login: 'l', fid: '1', typEtykiety: 'A4' }, sekrety: { haslo: 'h', kanal: '' } };
  it('bez kanału: brak usługi zdarzeń (OMS nadaje, nie śledzi)', () => {
    expect(opcjeKlientaDpd(zapis, { nazwa: 'N' })).toEqual({
      url: ADRESY_DPD.url,
      login: 'l',
      haslo: 'h',
      fid: '1',
      infoUrl: '',
      channel: '',
      formatEtykiety: 'A4',
      centrumKosztowe: '',
      nadawca: { nazwa: 'N' },
    });
  });
  it('centrum kosztowe z Ustawień; DPD_CENTRUM_KOSZTOWE z pliku wygrywa, puste w pliku nie przykrywa', () => {
    const z = { ...zapis, ustawienia: { ...zapis.ustawienia, centrumKosztowe: 'MPK-FORM' } };
    expect(opcjeKlientaDpd(z, null).centrumKosztowe).toBe('MPK-FORM');
    expect(opcjeKlientaDpd(z, null, ' MPK-ENV ').centrumKosztowe).toBe('MPK-ENV');
    expect(opcjeKlientaDpd(z, null, '  ').centrumKosztowe).toBe('MPK-FORM');
    expect(opcjeKlientaDpd(zapis, null).centrumKosztowe).toBe('');
  });
  it('z kanałem: adres usługi zdarzeń DPD Info', () => {
    const o = opcjeKlientaDpd({ ...zapis, sekrety: { haslo: 'h', kanal: 'K' } }, null);
    expect(o).toMatchObject({ infoUrl: ADRESY_DPD.infoUrl, channel: 'K' });
  });
});

describe('DPD_CENTRUM_KOSZTOWE w pliku konfiguracji', () => {
  const env = {
    DPD_URL: 'https://dpd.example/api',
    DPD_LOGIN: 'l',
    DPD_PASSWORD: 'h',
    DPD_FID: '1',
    DPD_INFO_URL: 'https://dpd.example/info',
    DPD_INFO_CHANNEL: 'k',
    DPD_NADAWCA_NAZWA: 'Pracownia Półcień',
    DPD_NADAWCA_ULICA: 'Lampowa 1',
    DPD_NADAWCA_KOD: '00-950',
    DPD_NADAWCA_MIASTO: 'Warszawa',
  };
  it('DPD z pliku: centrum kosztowe przycięte trafia do opcji klienta; brak = puste', () => {
    expect(wczytajKurierow({ ...env, DPD_CENTRUM_KOSZTOWE: ' MPK-ENV ' }).dpd.centrumKosztowe).toBe('MPK-ENV');
    expect(wczytajKurierow(env).dpd.centrumKosztowe).toBe('');
  });
  it('DPD z Ustawień: wartość z pliku jest dostępna dla klienta z Ustawień', () => {
    expect(wczytajKurierow({ DPD_CENTRUM_KOSZTOWE: ' MPK-ENV ' }).centrumKosztoweDpd).toBe('MPK-ENV');
    expect(wczytajKurierow({}).centrumKosztoweDpd).toBe('');
  });
});

// DPD z Ustawień bez kanału DPD Info ma `bezSledzenia: true`. Paczka WzA jadąca DPD nie może
// wtedy trafić do naszego klienta DPD (stałby błąd „brak konfiguracji usługi zdarzeń”) — śledzi ją Allegro, jak dotąd.
describe('śledzenie WzA a DPD bez kanału DPD Info', () => {
  const surowa = JSON.stringify({
    carrier: 'DPD',
    carrierTrackingData: { carrierId: 'DPD', carrierWaybill: '1000000000103U' },
    packages: [{ waybill: 'AD0WZA1' }],
  });
  const paczka = { kurier: 'allegro_wza', numer_listu: 'AD0WZA1', odpowiedz_surowa: surowa };
  const allegro = { statusPrzesylki: () => {} };
  it('DPD bez śledzenia → Allegro; DPD ze śledzeniem → DPD numerem podwykonawcy', () => {
    expect(
      sledzeniePrzesylki(paczka, { dpd: { bezSledzenia: true }, allegro, allegro_wza: { bezSledzenia: true } }),
    ).toMatchObject({ klient: allegro, numer: 'AD0WZA1' });
    const dpd = { bezSledzenia: false, statusPrzesylki: () => {} };
    expect(sledzeniePrzesylki(paczka, { dpd, allegro, allegro_wza: { bezSledzenia: true } })).toMatchObject({
      klient: dpd,
      numer: '1000000000103U',
    });
  });
});
