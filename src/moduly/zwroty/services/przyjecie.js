import { bladOperatora } from '../../../domena/bledy.js';
import { kluczPozycji } from '../../../domena/pozycje-reczne.js';
import { kartaPozycji } from '../../../domena/stany-magazynowe.js';
import { dodajRuch, kartyLustraZ, przelacznikStanow } from '../../../oms/db/stany-magazynowe.js';
import { zwrot } from '../../../oms/db/zwroty.js';

/** Ocena zwróconej sztuki. Na stan (ruch „przyjecie”) wraca tylko towar do sprzedaży. */
export const OCENY_PRZYJECIA = Object.freeze({ do_sprzedazy: 'Do sprzedaży', uszkodzone: 'Uszkodzone' });

const BEZ_KARTY = 'Pozycja bez karty produktu';

const lista = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const tekst = (v) => String(v ?? '').trim();
const calkowita = (v) => (/^\d+$/.test(tekst(v)) ? Number(tekst(v)) : null);

/**
 * Wiersze formularza przyjęcia: tablice `klucz`, `numer`, `ilosc`, `ocena` w tej samej kolejności.
 * Wiersz z pustą albo zerową ilością jest pomijany; żaden wiersz z ilością → odmowa.
 */
export function wierszePrzyjecia(cialo) {
  const klucze = lista(cialo?.klucz);
  const numery = lista(cialo?.numer);
  const ilosci = lista(cialo?.ilosc);
  const oceny = lista(cialo?.ocena);
  const wiersze = [];
  klucze.forEach((k, i) => {
    const surowa = tekst(ilosci[i]);
    if (surowa === '' || surowa === '0') return;
    const ilosc = calkowita(surowa);
    if (!ilosc) throw bladOperatora('Ilość przyjęta musi być liczbą całkowitą większą od zera.');
    const numer = calkowita(numery[i]);
    if (!numer) throw bladOperatora('Formularz przyjęcia jest nieaktualny.');
    const ocena = tekst(oceny[i]);
    if (!Object.hasOwn(OCENY_PRZYJECIA, ocena)) throw bladOperatora('Nieznana ocena zwróconego towaru.');
    wiersze.push({ klucz: tekst(k), numer, ilosc, ocena });
  });
  if (!wiersze.length) throw bladOperatora('Nie podano ilości przyjętego towaru.');
  return wiersze;
}

/**
 * Przyjęcie zwróconego towaru na stan magazynowy. `zdarzenie` = `<zwrot>:<klucz pozycji>:<numer kolejny>`, gdzie
 * numer to liczba przyjęć tej pozycji w chwili renderu ekranu + 1 — ponowne wysłanie tego samego formularza
 * (dwuklik, odświeżenie) ma ten sam numer i trafia na `UNIQUE(zdarzenie)`.
 */
export function createPrzyjecie({ db }) {
  const przyjetePozycji = (zwrotId, klucz) =>
    db
      .prepare(
        'SELECT COUNT(*) AS ile, COALESCE(SUM(ilosc), 0) AS sztuk FROM zwroty_przyjecia WHERE zwrot_id = ? AND klucz_pozycji = ?',
      )
      .get(zwrotId, klucz);

  // Pozycja zamówienia pod kluczem pozycji zwrotu — ten sam klucz, który zapisuje formularz zwrotu.
  const pozycjaZamowienia = (z, klucz) => (z.pozycje ?? []).find((p, i) => (p.klucz ?? kluczPozycji(p, i)) === klucz);

  const kartaDla = (z, klucz, lustro) => {
    const p = pozycjaZamowienia(z, klucz);
    return p ? (kartaPozycji(p, z.sklep, lustro)?.kartaId ?? null) : null;
  };

  /** Czy do zwrotu jest choć jedno przyjęcie (niezależnie od przełącznika stanów) — takiego zwrotu baza nie kasuje. */
  const maPrzyjecia = (zwrotId) =>
    Boolean(db.prepare('SELECT 1 FROM zwroty_przyjecia WHERE zwrot_id = ? LIMIT 1').get(zwrotId));

  /** Dane wierszy przyjęcia dla ekranu zwrotu; `null` = bez formularza (stany wyłączone, zwrot bez pozycji). */
  const stan = (z, w) => {
    if (!w?.pozycje?.length || !przelacznikStanow(db).wlaczone) return null;
    const lustro = kartyLustraZ(db);
    const pozycje = w.pozycje.map((p) => {
      const { ile, sztuk } = przyjetePozycji(w.id, p.klucz_pozycji);
      return {
        klucz: p.klucz_pozycji,
        nazwa: p.nazwa,
        zwrocono: Number(p.ilosc),
        przyjeto: Number(sztuk),
        zostalo: Math.max(0, Number(p.ilosc) - Number(sztuk)),
        numer: Number(ile) + 1,
        blad: kartaDla(z, p.klucz_pozycji, lustro) == null ? BEZ_KARTY : null,
      };
    });
    return { pozycje, mozna: pozycje.some((p) => p.zostalo > 0 && !p.blad) };
  };

  /** Zapis w jednej transakcji: wszystkie wiersze albo żaden. Zwraca zapisane wiersze (do śladu w logu). */
  const przyjmij = ({ z, zwrotId, cialo, kto, konto = null, at = new Date().toISOString() }) => {
    const wiersze = wierszePrzyjecia(cialo);
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!przelacznikStanow(db).wlaczone) throw bladOperatora('Stany magazynowe są wyłączone.');
      const w = zwrot(db, z.id, zwrotId);
      if (!w) throw bladOperatora('Nie ma takiego zwrotu przy tym zamówieniu.');
      const lustro = kartyLustraZ(db);
      const zapisane = [];
      for (const r of wiersze) {
        const pz = w.pozycje.find((p) => p.klucz_pozycji === r.klucz);
        if (!pz) throw bladOperatora('Tej pozycji nie ma w zwrocie.');
        const zdarzenie = `${w.id}:${r.klucz}:${r.numer}`;
        if (db.prepare('SELECT 1 FROM zwroty_przyjecia WHERE zdarzenie = ?').get(zdarzenie))
          throw bladOperatora('To przyjęcie jest już zapisane.');
        const zostalo = Number(pz.ilosc) - Number(przyjetePozycji(w.id, r.klucz).sztuk);
        if (r.ilosc > zostalo)
          throw bladOperatora(
            `${pz.nazwa}: przyjęto więcej sztuk, niż zostało do przyjęcia (${Math.max(0, zostalo)}).`,
          );
        const kartaId = kartaDla(z, r.klucz, lustro);
        if (kartaId == null) throw bladOperatora(`${BEZ_KARTY}: ${pz.nazwa}.`);
        const id = Number(
          db
            .prepare(
              `INSERT INTO zwroty_przyjecia (zwrot_id, klucz_pozycji, ilosc, ocena, ruch_id, zdarzenie, kto, at)
               VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`,
            )
            .run(w.id, r.klucz, r.ilosc, r.ocena, zdarzenie, kto, at).lastInsertRowid,
        );
        if (r.ocena === 'do_sprzedazy') {
          const klucz = `zwrot:${zdarzenie}`;
          dodajRuch(db, {
            kartaId,
            rodzaj: 'przyjecie',
            ilosc: r.ilosc,
            powod: `Zwrot z zamówienia ${z.numer}`,
            klucz,
            konto,
            at,
          });
          const ruch = db.prepare('SELECT id FROM ruchy_magazynowe WHERE klucz = ?').get(klucz);
          db.prepare('UPDATE zwroty_przyjecia SET ruch_id = ? WHERE id = ?').run(ruch.id, id);
        }
        zapisane.push({ ...r, nazwa: pz.nazwa });
      }
      db.exec('COMMIT');
      return { zwrot: w, zapisane };
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };

  return { stan, przyjmij, maPrzyjecia };
}
