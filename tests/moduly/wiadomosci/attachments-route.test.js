import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zapiszWatek, dowody } from '../../../src/oms/db/allegro-watki.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const auth = { authorization: `Basic ${Buffer.from('tester:x').toString('base64')}`, origin: 'http://localhost' };
let db, app, k, katalog;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  katalog = await mkdtemp(join(tmpdir(), 'odpowiedz-'));
  db = openOmsDb(':memory:');
  k = {
    deklarujZalacznikWiadomosci: vi.fn(async () => ({ id: 'file-1' })),
    wgrajZalacznikWiadomosci: vi.fn(async () => ({ id: 'file-1' })),
    wyslijWiadomosc: vi.fn(async () => ({ id: 'message-1' })),
  };
  app = buildOmsServer({
    db,
    config: { auth: { user: 'tester', pass: 'x' }, klienciZbiorczy: [] },
    env: { OMS_KATALOG_ZALACZNIKOW: katalog },
    klienciWiadomosci: { test: k },
  });
  for (const id of ['normal', 'issue'])
    zapiszWatek(db, {
      kanal: 'test',
      threadId: id,
      typ: id === 'issue' ? 'POST_PURCHASE_ISSUE' : 'COMMON',
      interlocutorLogin: 'demo',
      ostatniaOdKupujacego: 1,
      lastMessageDateTime: '2026-10-13T08:00:00Z',
    });
});
afterEach(async () => {
  await app.close();
  db.close();
  vi.useRealTimers();
  await rm(katalog, { recursive: true, force: true });
});
async function poTerminie() {
  vi.setSystemTime(new Date(Date.now() + 3_000));
  await (await app.usluga('wiadomosci', 'wysylkaOdroczona')).przebieg();
}
const get = (url) => app.inject({ url, headers: auth });
async function post({
  thread = 'normal',
  files = [{ name: 'Zażółć.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.7\nfixture') }],
  text = 'Dokument',
} = {}) {
  const form = new FormData();
  form.set('tresc', text);
  for (const f of files) form.append('zalaczniki', new Blob([f.data], { type: f.type }), f.name);
  const request = new Request('http://localhost', { method: 'POST', body: form });
  return app.inject({
    method: 'POST',
    url: '/wiadomosci/test/' + thread + '/odpowiedz',
    headers: { ...auth, 'content-type': request.headers.get('content-type') },
    payload: Buffer.from(await request.arrayBuffer()),
  });
}
describe('realne załączniki formularza', () => {
  it('odmawia niezalogowanemu GET i multipart POST oraz obcemu Origin bez API', async () => {
    const form = new FormData();
    form.set('tresc', 'test');
    form.append('zalaczniki', new Blob(['%PDF-1.7']), 'a.pdf');
    const r = new Request('http://localhost', { method: 'POST', body: form });
    const payload = Buffer.from(await r.arrayBuffer());
    const type = r.headers.get('content-type');
    expect((await app.inject({ url: '/wiadomosci/test/normal' })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/wiadomosci/test/normal/odpowiedz',
          headers: { 'content-type': type },
          payload,
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/wiadomosci/test/normal/odpowiedz',
          headers: { ...auth, origin: 'https://evil.invalid', 'content-type': type },
          payload,
        })
      ).statusCode,
    ).toBe(403);
    expect(k.deklarujZalacznikWiadomosci).not.toHaveBeenCalled();
    expect(k.wgrajZalacznikWiadomosci).not.toHaveBeenCalled();
    expect(k.wyslijWiadomosc).not.toHaveBeenCalled();
  });
  it('zachowuje treść po błędnym pliku', async () => {
    const r = await post({
      text: 'Szkic żółć <bez utraty>',
      files: [{ name: 'bad.pdf', type: 'application/pdf', data: Buffer.from('not pdf') }],
    });
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain('Szkic żółć &lt;bez utraty&gt;</textarea>');
    expect(r.body).toContain('Nie wysłano:');
    expect(dowody(db, 'test', 'normal')).toHaveLength(0);
  });
  it('timeout po POST ma niepewny wynik i nie zamyka wątku', async () => {
    k.wyslijWiadomosc.mockRejectedValueOnce(new Error('timeout'));
    const przekierowanie = await post();
    expect(przekierowanie.statusCode).toBe(302);
    await poTerminie();
    const r = await get(przekierowanie.headers.location);
    expect(r.statusCode).toBe(502);
    expect(r.body).toContain('Brak potwierdzenia wysłania');
    expect(r.body).not.toContain('<strong>Nie wysłano:</strong>');
    expect(dowody(db, 'test', 'normal')[0].wyslany_at).toBe(null);
    expect(k.wyslijWiadomosc).toHaveBeenCalledTimes(1);
  });
  it('zapisuje manifest przed siecią i wysyła wiadomość dopiero po uploadzie', async () => {
    k.deklarujZalacznikWiadomosci.mockImplementation(async () => {
      expect(dowody(db, 'test', 'normal')).toHaveLength(1);
      expect(db.prepare('SELECT nazwa, stan FROM allegro_odpowiedzi_zalaczniki').get()).toEqual({
        nazwa: 'Zażółć.pdf',
        stan: 'przygotowany',
      });
      return { id: 'file-1' };
    });
    const r = await post();
    expect(r.statusCode).toBe(302);
    expect(k.deklarujZalacznikWiadomosci).not.toHaveBeenCalled();
    expect(k.wyslijWiadomosc).not.toHaveBeenCalled();
    await poTerminie();
    expect(k.wyslijWiadomosc).toHaveBeenCalledWith('normal', 'Dokument', ['file-1']);
    const a = db.prepare('SELECT * FROM allegro_odpowiedzi_zalaczniki').get();
    expect(a.stan).toBe('wgrany');
    expect(a.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(dowody(db, 'test', 'normal')[0].wyslany_at).toBeTruthy();
  });
  it('odmawia odpowiedzi w wątku problemu z zakupem przed każdym API', async () => {
    const r = await post({ thread: 'issue' });
    expect(r.statusCode).toBe(400);
    expect(k.deklarujZalacznikWiadomosci).not.toHaveBeenCalled();
    expect(k.wgrajZalacznikWiadomosci).not.toHaveBeenCalled();
    expect(k.wyslijWiadomosc).not.toHaveBeenCalled();
  });
  it('partial upload failure zatrzymuje send i zachowuje dowód błędu', async () => {
    k.deklarujZalacznikWiadomosci.mockResolvedValueOnce({ id: 'one' }).mockResolvedValueOnce({ id: 'two' });
    k.wgrajZalacznikWiadomosci
      .mockResolvedValueOnce({ id: 'one' })
      .mockRejectedValueOnce(new Error('Awaria transferu'));
    const przekierowanie = await post({
      files: ['a.pdf', 'b.pdf'].map((name) => ({ name, type: 'application/pdf', data: Buffer.from('%PDF-1.7') })),
    });
    expect(przekierowanie.statusCode).toBe(302);
    await poTerminie();
    const r = await get(przekierowanie.headers.location);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('<strong>Nie wysłano:</strong> Awaria transferu');
    expect(k.wyslijWiadomosc).not.toHaveBeenCalled();
    expect(dowody(db, 'test', 'normal')[0].wyslany_at).toBe(null);
    expect(
      db
        .prepare('SELECT stan FROM allegro_odpowiedzi_zalaczniki ORDER BY id')
        .all()
        .map((r) => r.stan),
    ).toEqual(['wgrany', 'blad']);
    expect(r.body).not.toContain('Brak potwierdzenia wysłania');
  });
  it('odrzuca ponad 5 MiB i udawany PDF przed API', async () => {
    for (const data of [Buffer.alloc(5242881), Buffer.from('<script>fake PDF</script>')]) {
      const r = await post({ files: [{ name: 'x.pdf', type: 'application/pdf', data }] });
      expect([400, 413]).toContain(r.statusCode);
    }
    expect(k.deklarujZalacznikWiadomosci).not.toHaveBeenCalled();
    expect(k.wyslijWiadomosc).not.toHaveBeenCalled();
  });
  it('odrzuca szósty plik, brak tekstu i ucięty multipart bez API', async () => {
    expect(
      (
        await post({
          files: Array.from({ length: 6 }, (_, i) => ({
            name: i + '.pdf',
            type: 'application/pdf',
            data: Buffer.from('%PDF-1.7'),
          })),
        })
      ).statusCode,
    ).toBe(400);
    expect((await post({ text: '' })).statusCode).toBe(400);
    const r = await app.inject({
      method: 'POST',
      url: '/wiadomosci/test/normal/odpowiedz',
      headers: { ...auth, 'content-type': 'multipart/form-data; boundary=broken' },
      payload:
        '--broken\r\nContent-Disposition: form-data; name="zalaczniki"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7',
    });
    expect(r.statusCode).toBe(400);
    expect(k.deklarujZalacznikWiadomosci).not.toHaveBeenCalled();
  });
  it('rozpoznaje MIME z bajtów, nie z nagłówka, i escapuje nazwę w historii', async () => {
    const r = await post({
      files: [{ name: '<b>załącznik</b>.pdf', type: 'image/png', data: Buffer.from('%PDF-1.7') }],
    });
    expect(r.statusCode).toBe(400);
    const ok = await post({ files: [{ name: '<b>załącznik.pdf', type: 'image/png', data: Buffer.from('%PDF-1.7') }] });
    expect(ok.statusCode).toBe(302);
    await poTerminie();
    expect(k.wgrajZalacznikWiadomosci).toHaveBeenCalledWith('file-1', expect.any(Buffer), 'application/pdf');
    const view = await app.inject({ url: '/wiadomosci/test/normal', headers: auth });
    expect(view.body).toContain('&lt;b&gt;załącznik.pdf');
  });
  it('odrzuca sumę ponad 20 MiB i ścieżkę w nazwie przed siecią', async () => {
    const bytes = Buffer.alloc(5 * 1024 * 1024);
    bytes.write('%PDF-1.7');
    const r = await post({
      files: Array.from({ length: 5 }, (_, i) => ({ name: i + '.pdf', type: 'application/pdf', data: bytes })),
    });
    expect(r.statusCode).toBe(400);
    expect(
      (await post({ files: [{ name: '../plik.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.7') }] }))
        .statusCode,
    ).toBe(400);
    expect(k.deklarujZalacznikWiadomosci).not.toHaveBeenCalled();
  });
  it('brak potwierdzenia id wysłanej wiadomości nie staje się sukcesem', async () => {
    k.wyslijWiadomosc.mockResolvedValueOnce(null);
    const przekierowanie = await post();
    expect(przekierowanie.statusCode).toBe(302);
    await poTerminie();
    const r = await get(przekierowanie.headers.location);
    expect(r.statusCode).toBe(502);
    expect(dowody(db, 'test', 'normal')[0].wyslany_at).toBe(null);
    expect(r.body).toContain('Sprawdź wątek w Allegro przed ponownym wysłaniem');
  });
});
