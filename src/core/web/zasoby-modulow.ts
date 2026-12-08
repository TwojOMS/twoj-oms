import type { FastifyInstance } from 'fastify';
import { realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const katalogModulow = fileURLToPath(new URL('../../moduly/', import.meta.url));
export const TRASA_ZASOBOW_MODULOW = '/moduly/:modul/*';

export function zarejestrujZasobyModulow(app: FastifyInstance, nazwyModulow: readonly string[] = []) {
  const zaladowane = new Set(nazwyModulow);
  app.get<{ Params: { modul: string; '*': string } }>(TRASA_ZASOBOW_MODULOW, async (req, reply) => {
    const { modul, '*': sciezka } = req.params;
    if (!zaladowane.has(modul) || !sciezka || /[\\\0]/.test(sciezka) || sciezka.split('/').includes('..')) {
      return reply.code(404).send();
    }

    // realpath sprawdza również dowiązania, zanim @fastify/static otworzy plik.
    const katalog = join(katalogModulow, modul, 'zasoby');
    const prawdziwyKatalog = await realpath(katalog).catch(() => null);
    if (prawdziwyKatalog !== katalog) return reply.code(404).send();
    const plik = await realpath(join(katalog, sciezka)).catch(() => null);
    if (!plik) return reply.code(404).send();
    const wzgledna = relative(katalog, plik);
    if (!wzgledna || wzgledna === '..' || wzgledna.startsWith(`..${sep}`) || isAbsolute(wzgledna)) {
      return reply.code(404).send();
    }
    return reply.sendFile(wzgledna.split(sep).map(encodeURIComponent).join('/'), katalog, { index: false });
  });
}
