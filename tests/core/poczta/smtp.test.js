import nodemailer from 'nodemailer';
import { describe, it, expect, vi } from 'vitest';
import { createMailer } from '../../../src/core/poczta/smtp.js';

const smtp = { host: 'h', port: 465, user: 'u', pass: 'secret' };

describe('Message-ID w zbudowanej wiadomości', () => {
  const mailer = createMailer({
    mailFrom: 'poczta@przyklad.invalid',
    transportFactory: () => nodemailer.createTransport({ streamTransport: true, buffer: true }),
  });
  const list = { to: 'klient@przyklad.invalid', subject: 'Wycena', text: 'Treść wyceny' };

  it.each(['<wycena@przyklad.invalid>', 'wycena@przyklad.invalid'])(
    'używa przekazanego identyfikatora %s',
    async (messageId) => {
      const wynik = await mailer.sendMail({ ...list, messageId });

      expect(wynik.message.toString()).toMatch(/^Message-ID: <wycena@przyklad\.invalid>\r?$/m);
      expect(wynik.messageId).toBe('<wycena@przyklad.invalid>');
    },
  );

  it('generuje identyfikator, gdy wołający go nie podał', async () => {
    const wynik = await mailer.sendMail(list);

    expect(wynik.messageId).toMatch(/^<[^<>\s@]+@przyklad\.invalid>$/);
    expect(wynik.message.toString().split(/\r?\n/)).toContain(`Message-ID: ${wynik.messageId}`);
  });

  it('dodaje nagłówek Content-Language: pl do budowanej wiadomości', async () => {
    const wynik = await mailer.sendMail(list);

    expect(wynik.message.toString()).toMatch(/^Content-Language: pl\r?$/m);
  });
});

describe('mailer', () => {
  it('zachowuje wyłącznie kod i nazwę komendy, bez response i oryginalnej treści nodemailera', async () => {
    const oryginal = Object.assign(new Error('535 sklep-login@przyklad.invalid'), {
      code: 'EAUTH',
      response: '535 5.7.8 sklep-login@przyklad.invalid',
      command: 'AUTH PLAIN',
    });
    const mailer = createMailer({
      smtp,
      mailFrom: 'poczta@przyklad.invalid',
      transportFactory: () => ({
        sendMail: async () => {
          throw oryginal;
        },
      }),
    });
    const blad = await mailer
      .sendMail({ to: 'kupujacy@przyklad.invalid', subject: 'Lampa', text: 'Test' })
      .catch((e) => e);
    expect(blad).toBeInstanceOf(Error);
    expect(blad).not.toBe(oryginal);
    expect(blad.message).toBe('SMTP error');
    expect(blad.code).toBe('EAUTH');
    expect(blad).not.toHaveProperty('response');
    expect(blad.command).toBe('AUTH PLAIN');
    expect(blad).not.toHaveProperty('cause');
  });
  it('sends from the configured address', async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: '<id>' });
    const mailer = createMailer({
      smtp,
      mailFrom: 'indywidualne@swietlik.example.test',
      transportFactory: () => ({ sendMail }),
    });
    await mailer.sendMail({ to: 'k@x.pl', subject: 'Wycena', text: 'treść' });
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ from: 'indywidualne@swietlik.example.test', to: 'k@x.pl' }),
    );
  });
  it('przekazuje html do transportu (multipart: text zostaje fallbackiem)', async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: '<id>' });
    const mailer = createMailer({
      smtp,
      mailFrom: 'indywidualne@swietlik.example.test',
      transportFactory: () => ({ sendMail }),
    });
    await mailer.sendMail({ to: 'k@x.pl', subject: 'Wycena', text: 'treść', html: '<p>treść</p>' });
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ text: 'treść', html: '<p>treść</p>' }));
  });
  // DW („do wiadomości"). Testy trasy sprawdzają, że panel podaje `cc` swojemu mailerowi —
  // to jest ostatni odcinek: czy mailer dokłada je do koperty nodemailera.
  it('przekazuje `cc` do transportu — adres w kopii dojeżdża do koperty', async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: '<id>' });
    const mailer = createMailer({
      smtp,
      mailFrom: 'indywidualne@swietlik.example.test',
      transportFactory: () => ({ sendMail }),
    });
    await mailer.sendMail({ to: 'k@x.pl', cc: ['d@x.pl', 'e@x.pl'], subject: 's', text: 't' });
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'k@x.pl', cc: ['d@x.pl', 'e@x.pl'] }));
  });
  it('przyjmuje `cc` także tekstem', async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: '<id>' });
    const mailer = createMailer({
      smtp,
      mailFrom: 'indywidualne@swietlik.example.test',
      transportFactory: () => ({ sendMail }),
    });
    await mailer.sendMail({ to: 'k@x.pl', cc: 'd@x.pl', subject: 's', text: 't' });
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ cc: 'd@x.pl' }));
  });
  // ⚠️ Pusty nagłówek `Cc:` to nagłówek USZKODZONY — klienty poczty potrafią się o niego
  // wyłożyć. Ta sama zasada, co przy pustym In-Reply-To (patrz services/wysylka.js).
  it('PUSTE `cc` w ogóle nie wchodzi do koperty', async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: '<id>' });
    const mailer = createMailer({
      smtp,
      mailFrom: 'indywidualne@swietlik.example.test',
      transportFactory: () => ({ sendMail }),
    });
    for (const cc of [undefined, null, '', '   ', []]) {
      await mailer.sendMail({ to: 'k@x.pl', cc, subject: 's', text: 't' });
      expect(sendMail.mock.calls.at(-1)[0]).not.toHaveProperty('cc');
    }
  });
  it('refuses a from that is not mailFrom', async () => {
    const mailer = createMailer({
      smtp,
      mailFrom: 'indywidualne@swietlik.example.test',
      transportFactory: () => ({ sendMail: vi.fn() }),
    });
    await expect(
      mailer.sendMail({ to: 'k@x.pl', subject: 's', text: 't', from: 'anna.wzorcowa@example.test' }),
    ).rejects.toThrow(/from address/i);
  });
  it('wraps transport errors without leaking the password', async () => {
    const sendMail = vi.fn().mockRejectedValue(new Error('auth failed for u:secret'));
    const mailer = createMailer({
      smtp,
      mailFrom: 'indywidualne@swietlik.example.test',
      transportFactory: () => ({ sendMail }),
    });
    await expect(mailer.sendMail({ to: 'k@x.pl', subject: 's', text: 't' })).rejects.toThrow('SMTP error');
  });
});
