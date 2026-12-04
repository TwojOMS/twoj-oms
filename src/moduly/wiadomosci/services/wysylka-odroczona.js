import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  LIMIT_DEKLARACJI_ZALACZNIKA_MS,
  LIMIT_WGRANIA_ZALACZNIKA_MS,
  LIMIT_WYSYLKI_WIADOMOSCI_MS,
} from '../../../oms/allegro/client.js';
import { oznaczBlad, oznaczWyslane } from '../../../oms/db/allegro-watki.js';
import { tekstZAllegro } from '../../../domena/tekst-allegro.js';
import { katalogZalacznikow } from './pobieranie-zalacznikow.js';
import { MAKS_PLIKOW, sprawdzPlik } from '../zalaczniki.js';

export { zapiszPlik as zapiszPlikZalacznika } from './pobieranie-zalacznikow.js';

export const SEKUNDY_COFNIECIA = 3;
const PREFIKS_SPRAWY = 'sprawa:';
export const BRAK_POTWIERDZENIA = 'Brak potwierdzenia wysłania. Sprawdź wątek w Allegro przed ponownym wysłaniem.';
const ZAPAS_ROZNICY_ZEGAROW_MS = 2 * 60_000;
// Nadawca kolejno deklaruje i wgrywa każdy plik, a potem wysyła wiadomość. Zapas uwzględnia pracę między żądaniami.
const ZAPAS_NA_WYNIK_HTTP_MS = 60_000;
const CZAS_NA_WYNIK_HTTP_MS =
  MAKS_PLIKOW * (LIMIT_DEKLARACJI_ZALACZNIKA_MS + LIMIT_WGRANIA_ZALACZNIKA_MS) +
  LIMIT_WYSYLKI_WIADOMOSCI_MS +
  ZAPAS_NA_WYNIK_HTTP_MS;
// Lustro odświeża się co kilka minut, więc wynik może się pojawić dopiero w następnym odczycie.
const CZAS_NA_POTWIERDZENIE_MS = 15 * 60_000;
export const normalizujTrescWysylki = (tresc) => tresc?.trim().replace(/\s+/gu, ' ');

function zajmijWiadomosc(wiadomosci, od, pasujeData) {
  const indeks = wiadomosci.findIndex(({ utworzonaMs }) => utworzonaMs >= od && pasujeData(utworzonaMs));
  if (indeks >= 0) return wiadomosci.splice(indeks, 1)[0];
}

export function rozstrzygnijNiepotwierdzone(db, { teraz, kanalyOdswiezone, sprawyOdswiezone }) {
  // Poller może odświeżać lustro na schemacie rdzenia, jeszcze przed migracją modułu wiadomości.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('allegro_odpowiedzi') WHERE name = 'przejeta_at'").get()) return;
  const przejeteProby = db.prepare(`
    SELECT id, kanal, thread_id, tresc FROM allegro_odpowiedzi
    WHERE przejeta_at IS NOT NULL AND wyslany_at IS NULL AND (blad IS NULL OR blad = ?)
      AND julianday(przejeta_at) <= julianday(?)
    ORDER BY julianday(przejeta_at), id
  `);

  const wiadomosciWatku = db.prepare(`
    SELECT tresc, utworzona_at FROM allegro_wiadomosci
    WHERE kanal = ? AND thread_id = ? AND od_kupujacego = 0 AND tresc IS NOT NULL
      AND julianday(utworzona_at) >= julianday(?)
    ORDER BY julianday(utworzona_at), rowid
  `);
  const wiadomosciSprawy = db.prepare(`
    SELECT tresc, utworzona_at FROM allegro_sprawy_czat
    WHERE kanal = ? AND issue_id = ? AND rola = 'SELLER' AND tresc IS NOT NULL
      AND julianday(utworzona_at) >= julianday(?)
    ORDER BY julianday(utworzona_at), rowid
  `);

  const probyWatku = db.prepare(`
    SELECT id, tresc, przejeta_at, wyslany_at, blad FROM allegro_odpowiedzi
    WHERE kanal = ? AND thread_id = ? AND przejeta_at IS NOT NULL
    ORDER BY julianday(przejeta_at), id
  `);
  const potwierdzWyslanie = db.prepare(`
    UPDATE allegro_odpowiedzi SET wyslany_at = ?, blad = NULL
    WHERE id = ? AND wyslany_at IS NULL AND blad IS ?
  `);

  const terazMs = teraz.getTime();
  const najpozniejszePrzejecie = new Date(terazMs - CZAS_NA_WYNIK_HTTP_MS).toISOString();
  // Sprawdzenie zajętości i zapis wyniku muszą być atomowe również między procesami.
  db.exec('BEGIN IMMEDIATE');
  try {
    const kandydaci = przejeteProby.all(BRAK_POTWIERDZENIA, najpozniejszePrzejecie);
    const watki = Map.groupBy(kandydaci, ({ kanal, thread_id }) => JSON.stringify([kanal, thread_id]));
    for (const kandydaciWatku of watki.values()) {
      const { kanal, thread_id: threadId } = kandydaciWatku[0];
      const doRozstrzygniecia = new Set(kandydaciWatku.map(({ id }) => id));
      const tresci = new Set(kandydaciWatku.map(({ tresc }) => normalizujTrescWysylki(tresc)));
      const proby = probyWatku
        .all(kanal, threadId)
        .map((proba) => ({
          ...proba,
          tresc: normalizujTrescWysylki(proba.tresc),
          przejetaMs: Date.parse(proba.przejeta_at),
        }))
        .filter(({ tresc, przejetaMs }) => tresci.has(tresc) && Number.isFinite(przejetaMs));
      if (!proby.length) continue;

      const od = new Date(proby[0].przejetaMs - ZAPAS_ROZNICY_ZEGAROW_MS).toISOString();
      const issueId = threadId.startsWith(PREFIKS_SPRAWY) ? threadId.slice(PREFIKS_SPRAWY.length) : null;
      const odswiezone = issueId === null ? kanalyOdswiezone.has(kanal) : sprawyOdswiezone.get(kanal)?.has(issueId);
      const wiadomosciLustra =
        issueId === null ? wiadomosciWatku.all(kanal, threadId, od) : wiadomosciSprawy.all(kanal, issueId, od);
      const wiadomosciWedlugTresci = Map.groupBy(
        wiadomosciLustra.map((m) => ({ ...m, utworzonaMs: Date.parse(m.utworzona_at) })),
        ({ tresc }) => normalizujTrescWysylki(tekstZAllegro(tresc)),
      );

      for (const [tresc, grupa] of Map.groupBy(proby, (proba) => proba.tresc)) {
        const wiadomosci = wiadomosciWedlugTresci.get(tresc) ?? [];
        for (const { przejetaMs, wyslany_at } of grupa) {
          if (wyslany_at === null) continue;
          const doWyslania = Date.parse(wyslany_at) + ZAPAS_ROZNICY_ZEGAROW_MS;
          zajmijWiadomosc(wiadomosci, przejetaMs - ZAPAS_ROZNICY_ZEGAROW_MS, (dataMs) => dataMs <= doWyslania);
        }

        for (const [pozycja, { id, przejetaMs, blad }] of grupa.entries()) {
          if (!doRozstrzygniecia.has(id)) continue;
          // Wiadomość po ponownym wysłaniu należy do nowej próby. Bez pewności zostawiamy
          // „Sprawdź wątek w Allegro”, żeby nie potwierdzić wysyłki, która mogła nie dojść.
          const przedNastepna = grupa[pozycja + 1]?.przejetaMs ?? Infinity;
          const zgodna = zajmijWiadomosc(
            wiadomosci,
            przejetaMs - ZAPAS_ROZNICY_ZEGAROW_MS,
            (dataMs) => dataMs < przedNastepna,
          );
          if (zgodna) {
            potwierdzWyslanie.run(zgodna.utworzona_at, id, blad);
          } else if (blad === null && odswiezone && terazMs - przejetaMs > CZAS_NA_POTWIERDZENIE_MS) {
            oznaczBlad(db, id, BRAK_POTWIERDZENIA, { tylkoBezWyniku: true });
          }
        }
      }
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

async function odczytajZalaczniki(db, id, katalog) {
  // Trasa zapisuje bajty pod sha256 przed zatwierdzeniem dowodu z manifestem.
  const manifest = db.prepare('SELECT * FROM allegro_odpowiedzi_zalaczniki WHERE odpowiedz_id = ? ORDER BY id').all(id);
  const pliki = [];
  for (const p of manifest) {
    try {
      if (!/^[a-f0-9]{64}$/.test(p.sha256)) throw Error('Nieprawidłowy skrót');
      const bajty = await readFile(join(katalog, p.sha256));
      const plik = sprawdzPlik(p.nazwa, bajty);
      if (plik.sha256 !== p.sha256 || plik.rozmiar !== p.rozmiar || plik.mime !== p.mime) {
        throw Error('Rozbieżność z manifestem');
      }
      pliki.push({ ...plik, dowodId: p.id });
    } catch {
      const blad = 'Brak załącznika zgodnego z manifestem wysyłki.';
      db.prepare("UPDATE allegro_odpowiedzi_zalaczniki SET stan='blad',blad=? WHERE id=?").run(blad, p.id);
      throw Error(blad);
    }
  }
  return pliki;
}

export async function wyslijOdpowiedz(
  db,
  klienci,
  { id, kanal, thread_id: threadId, tresc },
  { katalog = katalogZalacznikow({}), teraz = () => new Date() } = {},
) {
  let wysylkaZalacznikowRozpoczeta = false;
  try {
    const klient = klienci[kanal];
    if (!klient) throw Error('Kanał Allegro nie jest skonfigurowany.');
    const pliki = await odczytajZalaczniki(db, id, katalog);
    if (threadId.startsWith(PREFIKS_SPRAWY)) {
      const wynik = await klient.wyslijWiadomoscWSprawie(threadId.slice(PREFIKS_SPRAWY.length), tresc, pliki);
      if (!wynik?.id) throw Error('Brak potwierdzenia wysłania odpowiedzi w sprawie.');
      if (pliki.length) {
        db.prepare("UPDATE allegro_odpowiedzi_zalaczniki SET stan='wgrany' WHERE odpowiedz_id=?").run(id);
      }
    } else {
      const ids = [];
      for (const p of pliki) {
        try {
          const d = await klient.deklarujZalacznikWiadomosci(p.nazwa, p.rozmiar);
          db.prepare("UPDATE allegro_odpowiedzi_zalaczniki SET allegro_id=?,stan='zadeklarowany' WHERE id=?").run(
            d.id,
            p.dowodId,
          );
          await klient.wgrajZalacznikWiadomosci(d.id, p.bajty, p.mime);
          db.prepare("UPDATE allegro_odpowiedzi_zalaczniki SET stan='wgrany' WHERE id=?").run(p.dowodId);
          ids.push(d.id);
        } catch (e) {
          db.prepare("UPDATE allegro_odpowiedzi_zalaczniki SET stan='blad',blad=? WHERE id=?").run(
            String(e.message),
            p.dowodId,
          );
          throw e;
        }
      }
      if (ids.length) {
        wysylkaZalacznikowRozpoczeta = true;
        const wynik = await klient.wyslijWiadomosc(threadId, tresc, ids);
        if (!wynik?.id) throw Error(BRAK_POTWIERDZENIA);
      } else {
        await klient.wyslijWiadomosc(threadId, tresc);
      }
    }
    oznaczWyslane(db, id, teraz().toISOString());
  } catch (e) {
    oznaczBlad(db, id, wysylkaZalacznikowRozpoczeta ? BRAK_POTWIERDZENIA : (e?.message ?? String(e)));
  }
}

export function createWysylkaOdroczona({
  db,
  klienci = {},
  teraz = () => new Date(),
  katalog = katalogZalacznikow({}),
  log = console.error,
}) {
  const timery = new Map();
  const wysylkiTimerow = new Set();
  let zatrzymana = false;

  function usunTimer(id) {
    clearTimeout(timery.get(id));
    timery.delete(id);
  }

  async function wyslij(id) {
    if (zatrzymana) return;
    const chwila = teraz().toISOString();
    // Znacznik zostaje również po błędzie lub awarii procesu. Allegro mogło przyjąć wiadomość.
    const wynik = db
      .prepare(
        `
      UPDATE allegro_odpowiedzi SET przejeta_at = ?
      WHERE id = ? AND wyslij_po <= ?
        AND wyslany_at IS NULL
        AND cofnieta_at IS NULL
        AND przejeta_at IS NULL
    `,
      )
      .run(chwila, id, chwila);
    if (wynik.changes === 0) return;
    const przejeta = db.prepare('SELECT * FROM allegro_odpowiedzi WHERE id = ?').get(id);
    await wyslijOdpowiedz(db, klienci, przejeta, { teraz, katalog });
  }

  function zaplanuj(id) {
    if (zatrzymana) return;
    const wiersz = db.prepare('SELECT wyslij_po FROM allegro_odpowiedzi WHERE id = ?').get(id);
    if (!wiersz?.wyslij_po) return;
    usunTimer(id);
    const uchwyt = setTimeout(
      () => {
        timery.delete(id);
        const wysylka = wyslij(id).catch((e) => log('wysyłka odroczona:', e.message));
        wysylkiTimerow.add(wysylka);
        void wysylka.finally(() => wysylkiTimerow.delete(wysylka));
      },
      Math.max(0, Date.parse(wiersz.wyslij_po) - teraz().getTime()),
    );
    timery.set(id, uchwyt);
    uchwyt.unref();
  }

  async function przebieg() {
    if (zatrzymana) return;
    const zalegle = db
      .prepare(
        `
      SELECT id FROM allegro_odpowiedzi
      WHERE wyslij_po <= ? AND wyslany_at IS NULL AND cofnieta_at IS NULL AND przejeta_at IS NULL
      ORDER BY wyslij_po, id
    `,
      )
      .all(teraz().toISOString());
    for (const { id } of zalegle) await wyslij(id);
  }

  function cofnij(id) {
    const chwila = teraz().toISOString();
    // Po restarcie termin może już minąć. Warunki obu UPDATE-ów rozstrzygają w SQLite,
    // czy pierwsze było cofnięcie, czy przejęcie do wysyłki.
    const wynik = db
      .prepare(
        `
      UPDATE allegro_odpowiedzi SET cofnieta_at = ?
      WHERE id = ? AND cofnieta_at IS NULL AND wyslany_at IS NULL AND przejeta_at IS NULL
    `,
      )
      .run(chwila, id);
    if (wynik.changes === 0) return false;
    usunTimer(id);
    return true;
  }

  async function zatrzymaj() {
    zatrzymana = true;
    for (const id of timery.keys()) usunTimer(id);
    await Promise.allSettled(wysylkiTimerow);
  }

  return { zaplanuj, przebieg, cofnij, zatrzymaj };
}
