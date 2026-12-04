import { expect, it, vi } from 'vitest';
import { createAllegroClient } from '../../src/oms/allegro/client.js';
import { chat } from '../fixtures/allegro-issues/issues-czat.json';
import { issues } from '../fixtures/allegro-issues/issues-lista.json';

const api = 'https://api.allegro.pl';
const beta = 'application/vnd.allegro.beta.v1+json';
const issueId = issues[0].id;

function klient(baza = api) {
  const fetchImpl = vi.fn();
  const k = createAllegroClient({
    ustawienia: { api: baza, userAgent: 'Panel/0.0.0 (+https://przyklad.invalid)' },
    tokeny: { waznyToken: async () => 'atrapa' },
    fetchImpl,
  });
  return { k, fetchImpl };
}

it('pobiera czat w wersji beta i sortuje go według createdAt', async () => {
  const { k, fetchImpl } = klient();
  fetchImpl.mockResolvedValueOnce(Response.json({ chat }));
  expect(await k.pobierzCzatSprawy(issueId)).toEqual(chat.toReversed());
  expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
    api + '/sale/issues/' + issueId + '/chat',
    expect.objectContaining({ method: 'GET', headers: expect.objectContaining({ Accept: beta }) }),
  );
});

it('odrzuca identyfikator spoza formatu UUID przed żądaniem', async () => {
  const { k, fetchImpl } = klient();
  await expect(k.pobierzCzatSprawy('../issues')).rejects.toThrow(/identyfikator/i);
  await expect(k.wyslijWiadomoscWSprawie(issueId + '/', 'Odpowiedź')).rejects.toThrow(/identyfikator/i);
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('wysyła odpowiedź REGULAR bez pola attachments, gdy nie ma plików', async () => {
  const { k, fetchImpl } = klient();
  fetchImpl.mockResolvedValueOnce(Response.json({ id: 'm1' }, { status: 201 }));
  await expect(k.wyslijWiadomoscWSprawie(issueId, 'Doślemy rozetę.')).resolves.toEqual({ id: 'm1' });
  expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
    api + '/sale/issues/' + issueId + '/message',
    expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ Accept: beta, 'Content-Type': beta }),
      body: JSON.stringify({ text: 'Doślemy rozetę.', type: 'REGULAR' }),
    }),
  );
});

it.each(['allegro.pl', 'allegro.pl.allegrosandbox.pl'])(
  'deklaruje plik, wgrywa bajty na Location i używa ID w treści żądania dla %s',
  async (domena) => {
    const baza = 'https://api.' + domena;
    const { k, fetchImpl } = klient(baza);
    const location = 'https://upload.' + domena + '/dowolna/sciezka?uchwyt=atrapa';
    const id = '33333333-aaaa-4bbb-8ccc-dddddddddddd';
    const bajty = Buffer.from('%PDF-1.4');
    fetchImpl
      .mockResolvedValueOnce(Response.json({ id }, { status: 201, headers: { Location: location } }))
      .mockResolvedValueOnce(Response.json({ id }))
      .mockResolvedValueOnce(Response.json({ id: 'm1' }, { status: 201 }));

    await k.wyslijWiadomoscWSprawie(issueId, 'Instrukcja w załączniku.', [{ nazwa: 'instrukcja.pdf', bajty }]);

    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      baza + '/sale/issues/attachments',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Accept: beta, 'Content-Type': beta }),
        body: JSON.stringify({ fileName: 'instrukcja.pdf', size: bajty.length }),
      }),
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      location,
      expect.objectContaining({
        method: 'PUT',
        headers: {
          Authorization: 'Bearer atrapa',
          Accept: beta,
          'Content-Type': 'application/pdf',
          'User-Agent': 'Panel/0.0.0 (+https://przyklad.invalid)',
        },
        body: bajty,
        redirect: 'error',
      }),
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      3,
      baza + '/sale/issues/' + issueId + '/message',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Accept: beta, 'Content-Type': beta }),
        body: JSON.stringify({ text: 'Instrukcja w załączniku.', type: 'REGULAR', attachments: [{ id }] }),
      }),
    );
  },
);

it.each([
  'https://upload.przyklad.invalid/plik?uchwyt=atrapa',
  'https://upload.allegro.pl.przyklad.invalid/plik',
  'https://upload-allegro.pl/plik',
  'https://upload.allegro.pl.allegrosandbox.pl/plik',
  'http://upload.allegro.pl/plik',
])('odrzuca niedozwolone Location bez drugiego żądania (%s)', async (location) => {
  const { k, fetchImpl } = klient();
  const id = '33333333-aaaa-4bbb-8ccc-dddddddddddd';
  fetchImpl.mockResolvedValueOnce(Response.json({ id }, { status: 201, headers: { Location: location } }));
  await expect(
    k.wyslijWiadomoscWSprawie(issueId, 'Instrukcja.', [{ nazwa: 'instrukcja.pdf', bajty: Buffer.from('%PDF-1.4') }]),
  ).rejects.toThrow(/^Allegro nie potwierdziło deklaracji załącznika sprawy\.$/);
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it('po błędzie PUT nie wysyła wiadomości', async () => {
  const { k, fetchImpl } = klient();
  const id = '33333333-aaaa-4bbb-8ccc-dddddddddddd';
  fetchImpl
    .mockResolvedValueOnce(
      Response.json({ id }, { status: 201, headers: { Location: 'https://upload.allegro.pl/plik' } }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 415 }));
  await expect(
    k.wyslijWiadomoscWSprawie(issueId, 'Instrukcja.', [{ nazwa: 'instrukcja.pdf', bajty: Buffer.from('%PDF-1.4') }]),
  ).rejects.toThrow(/HTTP 415/);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});
