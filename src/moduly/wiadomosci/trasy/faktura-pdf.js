import { idDokumentuDla } from '../../../domena/dokument-programu.js';
import { nazwaPlikuPdf } from '../../../domena/pliki.js';
import { maPdfFaktury, pobierzZamowienieRozmowy } from '../services/kontekst-rozmowy.js';
import { zrodlaRozmow } from '../services/zrodla-rozmow.js';

export function registerFakturaPdfRoutes(app, { db, program, teraz }) {
  app.get('/wiadomosci/:kanal/:threadId/faktura.pdf', { exposeHeadRoute: false }, async (req, reply) => {
    const { kanal, threadId } = req.params;
    const rozmowa = zrodlaRozmow(db, { teraz: teraz() }).find((r) => r.kanal === kanal && r.id === threadId);
    if (!rozmowa) return reply.code(404).send('Nie znaleziono rozmowy.');
    const zamowienie = pobierzZamowienieRozmowy(db, rozmowa);
    if (!zamowienie) return reply.code(404).send('Rozmowa nie ma powiązanego zamówienia.');
    const faktura = zamowienie.faktura;
    if (!faktura?.numer) return reply.code(404).send('Zamówienie nie ma wystawionej faktury.');
    if (!maPdfFaktury(faktura)) return reply.code(409).send('Faktura nie ma jeszcze numeru KSeF.');
    if (!program) return reply.code(409).send('Brak programu fakturowego do pobrania PDF.');

    let pdf;
    try {
      const id = idDokumentuDla(faktura, program);
      if (!id) return reply.code(409).send('Faktura nie ma identyfikatora dokumentu w programie fakturowym.');
      pdf =
        program.opis.id === 'twojefaktury'
          ? await program.pobierzPdf(id, { bezWydania: true })
          : await program.pobierzPdf(id);
    } catch (e) {
      if (e?.dlaOperatora && [404, 409].includes(e.status)) return reply.code(e.status).send(e.message);
      throw e;
    }

    const nazwa = nazwaPlikuPdf('Faktura', faktura.numer);
    const ascii = nazwa.replace(/[^\x20-\x7e]/g, '_');
    const dyspozycja = `attachment; filename="${ascii}"`;
    return reply
      .type('application/pdf')
      .header(
        'Content-Disposition',
        ascii === nazwa ? dyspozycja : `${dyspozycja}; filename*=UTF-8''${encodeURIComponent(nazwa)}`,
      )
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .send(pdf);
  });
}
