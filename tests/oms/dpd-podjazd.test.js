// Podjazd kuriera DPD z umowy własnej: terminy odbioru (getCourierOrderAvailabilityV1) i zamówienie kuriera
// (packagesPickupCallV4). Fikstury podjazd-*.xml i terminy-*.xml mają kształt ze schematu XSD usługi, nie
// z żywego serwera. Żadne żądanie nie wychodzi do sieci.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createDpdClient, kodPocztowy, LIMIT_NADANIA_MS } from '../../src/oms/kurierzy/dpd.js';

const __dir = dirname(fileURLToPath(import.meta.url));
const fixture = (n) => readFileSync(join(__dir, 'fixtures', 'dpd', n), 'utf8');
const odp = (status, tekst) => ({ status, ok: status >= 200 && status < 300, text: async () => tekst });

const LOGIN = '99999999';
const HASLO = 'SEKRETNE-HASLO';
const FID = '876543';
const nadawcaKonfiguracji = {
  nazwa: 'Pracownia Półcień Anna Wzorcowa',
  ulica: 'ul. Abażurowa 7',
  kod: '00-950',
  miasto: 'Warszawa',
  kraj: 'PL',
};

function klient(odpowiedzi, override = {}) {
  const fetchImpl = vi.fn();
  odpowiedzi.forEach((o) =>
    o instanceof Error ? fetchImpl.mockRejectedValueOnce(o) : fetchImpl.mockResolvedValueOnce(o),
  );
  return {
    c: createDpdClient({
      url: 'https://dpd/api',
      login: LOGIN,
      haslo: HASLO,
      fid: FID,
      nadawca: nadawcaKonfiguracji,
      fetchImpl,
      ...override,
    }),
    fetchImpl,
  };
}
const cialo = (fetchImpl, i = 0) => fetchImpl.mock.calls[i][1].body;
const element = (xml, nazwa) => new RegExp(`<${nazwa}>([\\s\\S]*?)</${nazwa}>`).exec(xml)?.[1] ?? null;

// Adres odbioru z ekranu podjazdu (te same klucze co formularz podjazdu Allegro).
const ADRES = {
  name: 'Pracownia Półcień',
  street: 'ul. Lampowa 12/3',
  postalCode: '02-345',
  city: 'Warszawa',
  countryCode: 'PL',
  phone: '+48 500 600 700',
  email: 'odbior@polcien.example',
};
const PACZKI = { liczba: 3, wagaLaczna: 7.5, wagaMax: 3, dlugoscMax: 60, szerokoscMax: 40, wysokoscMax: 30 };
const ZLECENIE = { dzien: '2026-12-10', od: '10:00', do: '13:00', nadawca: ADRES, paczki: PACZKI };

describe('kodPocztowy', () => {
  it('same cyfry — DPD odrzuca kod z myślnikiem', () => {
    expect(kodPocztowy('02-345')).toBe('02345');
    expect(kodPocztowy(' 02 345 ')).toBe('02345');
    expect(kodPocztowy(null)).toBe('');
  });
});

describe('createDpdClient.terminyOdbioru', () => {
  it('koperta getCourierOrderAvailabilityV1: kraj, kod bez myślnika, authDataV1 jak w nadaniu', async () => {
    const { c, fetchImpl } = klient([odp(200, fixture('terminy-ok.xml'))]);
    await c.terminyOdbioru({ kod: '02-345', kraj: 'PL' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const x = cialo(fetchImpl);
    expect(x).toContain('<dpd:getCourierOrderAvailabilityV1>');
    expect(element(x, 'senderPlaceV1')).toBe('<countryCode>PL</countryCode><zipCode>02345</zipCode>');
    expect(element(x, 'authDataV1')).toBe(
      `<login>${LOGIN}</login><masterFid>${FID}</masterFid><password>${HASLO}</password>`,
    );
  });

  it('przedziały „GG:MM-GG:MM” tolerancyjnie (spacje, półpauza, godzina jednocyfrowa); offset bez interpretacji', async () => {
    const { c } = klient([odp(200, fixture('terminy-ok.xml'))]);
    const w = await c.terminyOdbioru({ kod: '02-345', kraj: 'PL' });
    expect(w.status).toBe('OK');
    expect(w.przedzialy).toEqual([
      { od: '09:00', do: '13:00', range: '09:00-13:00', offset: '60' },
      { od: '13:00', do: '17:00', range: '13:00 – 17:00', offset: '60' },
      { od: '09:00', do: '17:00', range: '9:00-17:00', offset: '120' },
    ]);
    expect(w.nieparsowalne).toEqual([]);
    expect(w.surowa).toContain('getCourierOrderAvailabilityV1Response');
  });

  it('przedział, który się nie parsuje, nie trafia do wyboru — zostaje surowy w nieparsowalnych', async () => {
    const { c } = klient([odp(200, fixture('terminy-nieparsowalne.xml'))]);
    const w = await c.terminyOdbioru({ kod: '02345', kraj: 'PL' });
    expect(w.przedzialy).toEqual([{ od: '10:00', do: '13:00', range: '10:00-13:00', offset: '60' }]);
    expect(w.nieparsowalne).toEqual([
      { range: 'po południu', offset: '0' },
      { range: '17:00-13:00', offset: '0' },
      { range: '25:00-26:00', offset: '0' },
    ]);
  });

  it('bez kraju: PL', async () => {
    const { c, fetchImpl } = klient([odp(200, fixture('terminy-ok.xml'))]);
    await c.terminyOdbioru({ kod: '02-345' });
    expect(cialo(fetchImpl)).toContain('<countryCode>PL</countryCode>');
  });

  it('HTTP 200 ze statusem innym niż OK → błąd z tym statusem, nie pusta lista', async () => {
    const { c } = klient([odp(200, fixture('terminy-status-blad.xml'))]);
    const e = await c.terminyOdbioru({ kod: '02-345', kraj: 'PL' }).catch((x) => x);
    expect(e.dlaOperatora).toBe(true);
    expect(e.message).toContain('NO_COURIER_AVAILABLE');
  });

  it('odpowiedź bez <return> → błąd, nie pusta lista', async () => {
    const { c } = klient([odp(200, '<html>Brama</html>')]);
    await expect(c.terminyOdbioru({ kod: '02-345', kraj: 'PL' })).rejects.toThrow('nie rozpoznaję');
  });

  it('pusty kod pocztowy → odmowa bez wywołania DPD', async () => {
    const { c, fetchImpl } = klient([]);
    await expect(c.terminyOdbioru({ kod: '--', kraj: 'PL' })).rejects.toThrow('kodu pocztowego');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('ma twardy limit czasu, jak nadanie', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const { c, fetchImpl } = klient([odp(200, fixture('terminy-ok.xml'))]);
    await c.terminyOdbioru({ kod: '02-345', kraj: 'PL' });
    expect(fetchImpl.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(timeout).toHaveBeenCalledWith(LIMIT_NADANIA_MS);
    timeout.mockRestore();
  });

  it('błąd DPD (fault) bez loginu, hasła i FID-u w komunikacie', async () => {
    const fault =
      '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><soap:Fault>' +
      `<faultcode>soap:Server</faultcode><faultstring>Login failed for login: ${LOGIN} password ${HASLO} fid ${FID}</faultstring>` +
      '</soap:Fault></soap:Body></soap:Envelope>';
    const { c } = klient([odp(500, fault)]);
    const e = await c.terminyOdbioru({ kod: '02-345', kraj: 'PL' }).catch((x) => x);
    expect(e.message).toContain('DPD odrzuciło żądanie');
    for (const sekret of [LOGIN, HASLO, FID]) expect(e.message).not.toContain(sekret);
  });
});

describe('createDpdClient.zamowKuriera — koperta packagesPickupCallV4', () => {
  it('pola z tabeli planu: INSERT, DOMESTIC, dzień, godziny, listy gotowe', async () => {
    const { c, fetchImpl } = klient([odp(200, fixture('podjazd-ok.xml'))]);
    await c.zamowKuriera(ZLECENIE);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const x = cialo(fetchImpl);
    expect(x).toContain('<dpd:packagesPickupCallV4>');
    const p = element(x, 'dpdPickupParamsV3');
    expect(element(p, 'operationType')).toBe('INSERT');
    expect(element(p, 'orderType')).toBe('DOMESTIC');
    expect(element(p, 'pickupDate')).toBe('2026-12-10');
    expect(element(p, 'pickupTimeFrom')).toBe('10:00');
    expect(element(p, 'pickupTimeTo')).toBe('13:00');
    expect(element(p, 'waybillsReady')).toBe('true');
    expect(element(x, 'authDataV1')).toBe(
      `<login>${LOGIN}</login><masterFid>${FID}</masterFid><password>${HASLO}</password>`,
    );
  });

  it('bez standardParcel, checkSum, orderNumber i updateMode', async () => {
    const { c, fetchImpl } = klient([odp(200, fixture('podjazd-ok.xml'))]);
    await c.zamowKuriera(ZLECENIE);
    for (const pole of ['standardParcel', 'checkSum', 'orderNumber', 'updateMode'])
      expect(cialo(fetchImpl)).not.toContain(`<${pole}>`);
  });

  it('płatnik: FID z konfiguracji, nazwa nadawcy z konfiguracji; bez centrum kosztowego — bez payerCostCenter', async () => {
    const { c, fetchImpl } = klient([odp(200, fixture('podjazd-ok.xml'))]);
    await c.zamowKuriera(ZLECENIE);
    expect(element(cialo(fetchImpl), 'pickupPayer')).toBe(
      `<payerName>Pracownia Półcień Anna Wzorcowa</payerName><payerNumber>${FID}</payerNumber>`,
    );
  });

  it('puste albo białe centrum kosztowe → bez payerCostCenter', async () => {
    const { c, fetchImpl } = klient([odp(200, fixture('podjazd-ok.xml'))], { centrumKosztowe: '   ' });
    await c.zamowKuriera(ZLECENIE);
    expect(cialo(fetchImpl)).not.toContain('payerCostCenter');
  });

  it('centrum kosztowe z konfiguracji → payerCostCenter (przycięte)', async () => {
    const { c, fetchImpl } = klient([odp(200, fixture('podjazd-ok.xml'))], { centrumKosztowe: ' MPK-07 ' });
    await c.zamowKuriera(ZLECENIE);
    expect(element(cialo(fetchImpl), 'pickupPayer')).toBe(
      `<payerCostCenter>MPK-07</payerCostCenter><payerName>Pracownia Półcień Anna Wzorcowa</payerName><payerNumber>${FID}</payerNumber>`,
    );
  });

  it('nazwa płatnika podana przez wołającego wygrywa z konfiguracją; numer płatnika zawsze FID', async () => {
    const { c, fetchImpl } = klient([odp(200, fixture('podjazd-ok.xml'))]);
    await c.zamowKuriera({ ...ZLECENIE, platnik: { nazwa: 'Półcień & Syn' } });
    expect(element(cialo(fetchImpl), 'pickupPayer')).toBe(
      `<payerName>Półcień &amp; Syn</payerName><payerNumber>${FID}</payerNumber>`,
    );
  });

  it('zleceniodawca i miejsce nadania = adres odbioru; kod pocztowy bez myślnika w senderPostalCode', async () => {
    const { c, fetchImpl } = klient([odp(200, fixture('podjazd-ok.xml'))]);
    await c.zamowKuriera(ZLECENIE);
    const x = cialo(fetchImpl);
    expect(element(x, 'pickupCustomer')).toBe(
      '<customerFullName>Pracownia Półcień</customerFullName><customerName>Pracownia Półcień</customerName>' +
        '<customerPhone>+48 500 600 700</customerPhone>',
    );
    expect(element(x, 'pickupSender')).toBe(
      '<senderAddress>ul. Lampowa 12/3</senderAddress><senderCity>Warszawa</senderCity>' +
        '<senderFullName>Pracownia Półcień</senderFullName><senderName>Pracownia Półcień</senderName>' +
        '<senderPhone>+48 500 600 700</senderPhone><senderPostalCode>02345</senderPostalCode>',
    );
    expect(x).not.toContain('02-345');
  });

  it('adres odbioru także z polskimi kluczami (nazwa, ulica, kod, miasto, telefon)', async () => {
    const { c, fetchImpl } = klient([odp(200, fixture('podjazd-ok.xml'))]);
    await c.zamowKuriera({
      ...ZLECENIE,
      nadawca: { nazwa: 'Pracownia', ulica: 'Kloszowa 1', kod: '01-234', miasto: 'Łódź', telefon: '500600700' },
    });
    expect(element(cialo(fetchImpl), 'senderPostalCode')).toBe('01234');
    expect(element(cialo(fetchImpl), 'senderCity')).toBe('Łódź');
  });

  it('parametry paczek: liczba, łączna waga, maksima; dox i pallet = false', async () => {
    const { c, fetchImpl } = klient([odp(200, fixture('podjazd-ok.xml'))]);
    await c.zamowKuriera(ZLECENIE);
    expect(element(cialo(fetchImpl), 'packagesParams')).toBe(
      '<dox>false</dox><pallet>false</pallet><parcelMaxDepth>60</parcelMaxDepth><parcelMaxHeight>30</parcelMaxHeight>' +
        '<parcelMaxWeight>3</parcelMaxWeight><parcelMaxWidth>40</parcelMaxWidth><parcelsCount>3</parcelsCount>' +
        '<parcelsWeight>7.5</parcelsWeight>',
    );
  });

  it('ma twardy limit czasu, jak nadanie', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const { c, fetchImpl } = klient([odp(200, fixture('podjazd-ok.xml'))]);
    await c.zamowKuriera(ZLECENIE);
    expect(fetchImpl.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(timeout).toHaveBeenCalledWith(LIMIT_NADANIA_MS);
    timeout.mockRestore();
  });

  it.each([
    ['dzień spoza formatu', { dzien: '10.12.2026' }],
    ['godzina od spoza formatu', { od: '10' }],
    ['godzina do spoza formatu', { do: '25:00' }],
    ['od nie przed do', { od: '13:00', do: '10:00' }],
    ['brak telefonu', { nadawca: { ...ADRES, phone: '' } }],
    ['brak ulicy', { nadawca: { ...ADRES, street: ' ' } }],
    ['kod bez cyfr', { nadawca: { ...ADRES, postalCode: '--' } }],
    ['kraj inny niż PL', { nadawca: { ...ADRES, countryCode: 'DE' } }],
    ['liczba paczek 0', { paczki: { ...PACZKI, liczba: 0 } }],
    ['liczba paczek ułamkowa', { paczki: { ...PACZKI, liczba: 1.5 } }],
    ['waga łączna ujemna', { paczki: { ...PACZKI, wagaLaczna: -1 } }],
    ['wymiar nieliczbowy', { paczki: { ...PACZKI, dlugoscMax: 'duża' } }],
    ['brak paczek', { paczki: undefined }],
  ])('%s → odmowa bez wywołania DPD', async (_opis, zmiana) => {
    const { c, fetchImpl } = klient([odp(200, fixture('podjazd-ok.xml'))]);
    const e = await c.zamowKuriera({ ...ZLECENIE, ...zmiana }).catch((x) => x);
    expect(e).toBeInstanceOf(Error);
    expect(e.dlaOperatora).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('createDpdClient.zamowKuriera — wynik', () => {
  it('numer zlecenia i status OK → potwierdzony', async () => {
    const { c } = klient([odp(200, fixture('podjazd-ok.xml'))]);
    const w = await c.zamowKuriera(ZLECENIE);
    expect(w).toMatchObject({ stan: 'potwierdzony', numer: '731500042', status: 'OK', opis: null, bledy: [] });
    expect(w.surowa).toContain('<orderNumber>731500042</orderNumber>');
  });

  it('errorDetails bez numeru → odrzucony z „kod: opis”, bez loginu', async () => {
    const { c } = klient([odp(200, fixture('podjazd-blad.xml'))]);
    const w = await c.zamowKuriera(ZLECENIE);
    expect(w.stan).toBe('odrzucony');
    expect(w.numer).toBeNull();
    expect(w.status).toBe('ERROR');
    expect(w.opis).toBe(
      'PICKUP_TIME_TOO_LATE: Godzina odbioru niedostępna dla zleceniodawcy ***; INVALID_PHONE: Nieprawidłowy telefon',
    );
    expect(w.bledy).toEqual([
      {
        code: 'PICKUP_TIME_TOO_LATE',
        description: 'Godzina odbioru niedostępna dla zleceniodawcy ***',
        fields: 'pickupTimeFrom',
      },
      { code: 'INVALID_PHONE', description: 'Nieprawidłowy telefon', fields: 'senderPhone' },
    ]);
    for (const sekret of [LOGIN, HASLO]) {
      expect(w.opis).not.toContain(sekret);
      expect(w.surowa).not.toContain(sekret);
    }
  });

  it('status inny niż OK bez numeru i bez errorDetails → odrzucony z samym statusem', async () => {
    const xml = fixture('podjazd-blad.xml').replace(/<errorDetails>[\s\S]*?<\/errorDetails>/g, '');
    const { c } = klient([odp(200, xml)]);
    expect(await c.zamowKuriera(ZLECENIE)).toMatchObject({ stan: 'odrzucony', numer: null, opis: 'ERROR' });
  });

  it('numer bez statusu OK → nieustalony (nie potwierdzony), numer zachowany', async () => {
    const { c } = klient([odp(200, fixture('podjazd-bez-ok.xml'))]);
    const w = await c.zamowKuriera(ZLECENIE);
    expect(w).toMatchObject({ stan: 'nieustalony', powod: 'bez_potwierdzenia', numer: '731500043', status: 'WARNING' });
  });

  it('numer przy errorDetails i statusie ERROR → nieustalony, nie odrzucony', async () => {
    const xml = fixture('podjazd-bez-ok.xml').replace(
      '<status>WARNING</status>',
      '<errorDetails><code>X</code><description>uwaga</description><fields></fields></errorDetails><status>ERROR</status>',
    );
    const { c } = klient([odp(200, xml)]);
    expect(await c.zamowKuriera(ZLECENIE)).toMatchObject({ stan: 'nieustalony', numer: '731500043' });
  });

  it('odpowiedź nieczytelna (brak <return>) → nieustalony', async () => {
    const { c } = klient([odp(200, '<html>Brama</html>')]);
    expect(await c.zamowKuriera(ZLECENIE)).toMatchObject({
      stan: 'nieustalony',
      powod: 'odpowiedz_nieczytelna',
      numer: null,
    });
  });

  it('status OK bez numeru → nieustalony, nie potwierdzony', async () => {
    const xml = fixture('podjazd-ok.xml').replace('<orderNumber>731500042</orderNumber>', '');
    const { c } = klient([odp(200, xml)]);
    expect(await c.zamowKuriera(ZLECENIE)).toMatchObject({ stan: 'nieustalony', numer: null });
  });

  it('timeout → nieustalony z powodem limit_czasu, odróżnialny od odrzucenia; jedno wywołanie, bez ponowienia', async () => {
    const przerwanie = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    const { c, fetchImpl } = klient([przerwanie, odp(200, fixture('podjazd-ok.xml'))]);
    const w = await c.zamowKuriera(ZLECENIE);
    expect(w).toMatchObject({ stan: 'nieustalony', powod: 'limit_czasu', numer: null });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('awaria sieci → nieustalony (błąd wywołania), komunikat bez poświadczeń', async () => {
    const { c, fetchImpl } = klient([new Error(`socket hang up ${LOGIN}:${HASLO}`)]);
    const w = await c.zamowKuriera(ZLECENIE);
    expect(w).toMatchObject({ stan: 'nieustalony', powod: 'blad_wywolania', numer: null });
    expect(w.opis).toContain('DPD nieosiągalne');
    for (const sekret of [LOGIN, HASLO]) expect(w.opis).not.toContain(sekret);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('fault SOAP → nieustalony, komunikat bez loginu, hasła i FID-u', async () => {
    const fault =
      '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><soap:Fault>' +
      `<faultcode>soap:Server</faultcode><faultstring>Login failed for login: ${LOGIN} fid ${FID} pass ${HASLO}</faultstring>` +
      '</soap:Fault></soap:Body></soap:Envelope>';
    const { c } = klient([odp(500, fault)]);
    const w = await c.zamowKuriera(ZLECENIE);
    expect(w).toMatchObject({ stan: 'nieustalony', powod: 'blad_wywolania' });
    for (const sekret of [LOGIN, HASLO, FID]) expect(w.opis).not.toContain(sekret);
  });
});
