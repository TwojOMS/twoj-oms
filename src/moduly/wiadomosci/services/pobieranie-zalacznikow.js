import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { MAKS_PRZYCHODZACY, rozpoznajTyp } from '../zalaczniki.js';

export { MAKS_PRZYCHODZACY };
export const MAKS_NA_PRZEBIEG = 20;
export const MAKS_PROB = 3;

export function katalogZalacznikow(env) {
  return (
    env.OMS_KATALOG_ZALACZNIKOW || join(dirname(env.OMS_DB_PATH || '/data-oms/oms.sqlite'), 'zalaczniki-wiadomosci')
  );
}

export async function zapiszPlik(katalog, sha256, bajty) {
  await mkdir(katalog, { recursive: true, mode: 0o700 });
  const tmp = join(katalog, `.${randomUUID()}.tmp`);
  try {
    await writeFile(tmp, bajty, { flag: 'wx', mode: 0o600, flush: true });
    await rename(tmp, join(katalog, sha256));
  } finally {
    await unlink(tmp).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
  }
}

export function createPobieranieZalacznikow({ db, klienci, katalog, teraz = () => new Date() }) {
  async function przebieg() {
    const wynik = { pobrane: 0, bledy: [] };
    const kanaly = Object.keys(klienci).filter(
      (kanal) => typeof klienci[kanal]?.pobierzZalacznikWiadomosci === 'function',
    );
    const oczekujace = db
      .prepare(
        `SELECT id, kanal, allegro_id, status_allegro, proby
        FROM allegro_wiadomosci_zalaczniki
        WHERE stan = 'czeka' AND proby < ?
          AND (status_allegro IN ('UNSAFE', 'EXPIRED')
            OR (status_allegro = 'SAFE' AND kanal IN (SELECT value FROM json_each(?))))
        ORDER BY id LIMIT ?`,
      )
      .all(MAKS_PROB, JSON.stringify(kanaly), MAKS_NA_PRZEBIEG);
    const oznaczBlad = db.prepare(`UPDATE allegro_wiadomosci_zalaczniki SET stan = ?, proby = ?, blad = ?
      WHERE id = ? AND stan = 'czeka' AND proby = ? AND status_allegro = ?`);
    const oznaczPobrany = db.prepare(`UPDATE allegro_wiadomosci_zalaczniki
      SET stan = 'pobrany', proby = proby + 1, blad = NULL, sha256 = ?, rozmiar = ?, mime = ?, pobrany_at = ?
      WHERE id = ? AND stan = 'czeka' AND proby = ? AND status_allegro = 'SAFE'`);

    for (const wiersz of oczekujace) {
      const { id, kanal, allegro_id, status_allegro, proby } = wiersz;
      const zglos = (stan, kod, liczbaProb = proby + 1) => {
        if (oznaczBlad.run(stan, liczbaProb, kod, id, proby, status_allegro).changes) wynik.bledy.push(`${id}: ${kod}`);
      };
      if (status_allegro !== 'SAFE') {
        zglos('odrzucony', 'STATUS_ALLEGRO', proby);
        continue;
      }

      const stanBledu = proby + 1 >= MAKS_PROB ? 'blad' : 'czeka';
      let bajty;
      try {
        ({ bajty } = await klienci[kanal].pobierzZalacznikWiadomosci(allegro_id));
      } catch (e) {
        if (e?.code === 'ZA_DUZY') zglos('odrzucony', 'ZA_DUZY');
        else {
          const kod =
            Number.isInteger(e?.status) && e.status >= 400 && e.status <= 599 ? `HTTP_${e.status}` : 'POBRANIE';
          zglos(stanBledu, kod);
        }
        continue;
      }
      if (bajty?.length > MAKS_PRZYCHODZACY) {
        zglos('odrzucony', 'ZA_DUZY');
        continue;
      }
      const typ = Buffer.isBuffer(bajty) ? rozpoznajTyp(bajty) : null;
      if (!typ) {
        zglos('odrzucony', 'TYP_PLIKU');
        continue;
      }

      const sha256 = createHash('sha256').update(bajty).digest('hex');
      try {
        await zapiszPlik(katalog, sha256, bajty);
      } catch {
        zglos(stanBledu, 'ZAPIS_PLIKU');
        continue;
      }
      if (oznaczPobrany.run(sha256, bajty.length, typ.mime, teraz().toISOString(), id, proby).changes)
        wynik.pobrane += 1;
    }
    return wynik;
  }
  return { przebieg };
}
