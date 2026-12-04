import { expect, it, vi } from 'vitest';
import { createAllegroClient } from '../../src/oms/allegro/client.js';

const ustawienia = { api: 'https://api.przyklad.invalid', userAgent: 'PrzykladowyPanel/1.0' };

function klient(fetchImpl, waznyToken = vi.fn(async () => 'atrapa')) {
  return createAllegroClient({ ustawienia, tokeny: { waznyToken }, fetchImpl });
}

it('czyta treść binarną z własnego zasobu załączników i bierze bieżący token', async () => {
  const bajty = Buffer.from([255, 216, 255, 0, 255, 217]);
  const waznyToken = vi.fn().mockResolvedValueOnce('pierwszy').mockResolvedValueOnce('drugi');
  const http = vi
    .fn()
    .mockImplementationOnce(async () => new Response(null, { status: 401 }))
    .mockImplementationOnce(async () => new Response(bajty, { headers: { 'Content-Type': 'image/jpeg' } }));
  const k = klient(http, waznyToken);
  await expect(k.pobierzZalacznikWiadomosci('plik_1-a')).rejects.toMatchObject({ status: 401 });
  await expect(k.pobierzZalacznikWiadomosci('plik_1-a')).resolves.toEqual({ bajty, mime: 'image/jpeg' });
  expect(waznyToken).toHaveBeenCalledTimes(2);
  expect(http).toHaveBeenLastCalledWith(
    `${ustawienia.api}/messaging/message-attachments/plik_1-a`,
    expect.objectContaining({
      method: 'GET',
      headers: { Authorization: 'Bearer drugi', Accept: '*/*', 'User-Agent': ustawienia.userAgent },
      signal: expect.any(AbortSignal),
    }),
  );
});

it.each(['..', 'a/b', 'a%2fb', 'a?b', 'a#b', 'a\n', '', null])('odrzuca ID %j przed żądaniem', async (id) => {
  const http = vi.fn();
  await expect(klient(http).pobierzZalacznikWiadomosci(id)).rejects.toThrow(/identyfikator/);
  expect(http).not.toHaveBeenCalled();
});

it('przyjmuje 20 MiB bez Content-Length i od razu anuluje strumień po przekroczeniu limitu', async () => {
  const porcje = new Uint8Array(1024 * 1024);
  function odpowiedz(ile) {
    let odczytano = 0;
    const cancel = vi.fn();
    const stream = new ReadableStream(
      {
        pull(controller) {
          if (odczytano === ile) controller.close();
          else {
            odczytano += 1;
            controller.enqueue(porcje);
          }
        },
        cancel,
      },
      { highWaterMark: 0 },
    );
    return { response: new Response(stream), cancel };
  }
  const wLimicie = odpowiedz(20);
  const zaDuzy = odpowiedz(21);
  expect(zaDuzy.response.headers.has('content-length')).toBe(false);
  await expect(klient(async () => wLimicie.response).pobierzZalacznikWiadomosci('plik')).resolves.toMatchObject({
    bajty: { length: 20 * 1024 * 1024 },
  });
  await expect(klient(async () => zaDuzy.response).pobierzZalacznikWiadomosci('plik')).rejects.toMatchObject({
    code: 'ZA_DUZY',
    message: expect.stringMatching(/za duży/i),
  });
  expect(zaDuzy.cancel).toHaveBeenCalledOnce();
});
