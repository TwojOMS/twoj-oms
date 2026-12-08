import { poprawneSekcje } from '../../../domena/opis-sekcje.js';
import { oczyscOpis, opisDoZapisu } from '../opis.js';

// Szablony opisów Allegro (tabela `szablony_opisow`, migracja magazyn/0009).
//
// Sekcje mają format opisu karty: `[{ elementy: [{ typ: 'tekst', html }, { typ: 'zdjecie', adres }] }]`,
// 1–2 elementy na sekcję. `sekcje_json` zapisujemy jak `karty_produktow.opis_sekcje_json` — obiekt
// `{"sekcje":[…]}` — żeby szablon i opis karty czytało się tym samym kodem. W szablonie zdjęcie nie ma
// adresu: `adres` to wyłącznie pusty slot `""` albo `karta:N` (N-te zdjęcie galerii karty, 1–20);
// na prawdziwe adresy zamienia je dopiero `zastosujSzablonDoZdjecKarty`.

const MAKS_NAZWA = 120;
const MAKS_OPIS_KROTKI = 200;
const MAKS_SEKCJI = 30;
const SLOT = /^karta:([1-9][0-9]?)$/;
const MAKS_SLOT = 20;

const numerSlotu = (adres) => {
  const m = typeof adres === 'string' ? SLOT.exec(adres) : null;
  const n = m ? Number(m[1]) : 0;
  return n >= 1 && n <= MAKS_SLOT ? n : null;
};
const poprawnySlot = (adres) => adres === '' || numerSlotu(adres) !== null;
const znaki = (tekst) => [...tekst].length;

/**
 * Sanitacja tekstu (jak opis karty: tylko h1, h2, p, b, ul, ol, li bez atrybutów) i walidacja struktury
 * oraz slotów zdjęć. Zachowuje układ formularza (także pusty tekst), żeby operacje edytora działały
 * jak na karcie; puste sekcje odpadają dopiero w `zapiszSzablonOpisu`. Nie mutuje wejścia.
 * @param {unknown} sekcje
 * @returns {{ sekcje: { elementy: ({ typ: 'tekst', html: string } | { typ: 'zdjecie', adres: string })[] }[] } | { blad: string }}
 */
export function walidujSekcjeSzablonu(sekcje) {
  if (!Array.isArray(sekcje) || sekcje.length === 0) return { blad: 'Szablon musi mieć co najmniej jedną sekcję.' };
  if (sekcje.length > MAKS_SEKCJI) return { blad: `Szablon może mieć najwyżej ${MAKS_SEKCJI} sekcji.` };
  let czysty;
  try {
    czysty = oczyscOpis({ sekcje });
  } catch {
    return { blad: 'Nieprawidłowe sekcje szablonu. Sprawdź listę sekcji i elementów.' };
  }
  const walidacja = poprawneSekcje(czysty);
  if (!walidacja.ok) return { blad: walidacja.bledy.join(' ') };
  const zlySlot = czysty.sekcje.findIndex((s) => s.elementy.some((e) => e.typ === 'zdjecie' && !poprawnySlot(e.adres)));
  if (zlySlot >= 0)
    return {
      blad: `Sekcja ${zlySlot + 1}: zdjęcie w szablonie to pusty slot albo zdjęcie karty od 1 do ${MAKS_SLOT}.`,
    };
  return {
    sekcje: czysty.sekcje.map((s) => ({
      elementy: s.elementy.map((e) =>
        e.typ === 'zdjecie' ? { typ: 'zdjecie', adres: e.adres } : { typ: 'tekst', html: e.html },
      ),
    })),
  };
}

function zWiersza(w) {
  let sekcje;
  try {
    sekcje = JSON.parse(w.sekcje_json)?.sekcje;
  } catch {
    sekcje = null;
  }
  if (!Array.isArray(sekcje)) sekcje = [];
  return {
    id: w.id,
    nazwa: w.nazwa,
    opisKrotki: w.opis_krotki,
    sekcje,
    liczbaSekcji: sekcje.length,
    utworzyl: w.utworzyl,
    utworzonoAt: w.utworzono_at,
    zmienil: w.zmienil,
    zmienionoAt: w.zmieniono_at,
  };
}

const poprawneId = (id) => {
  const n = typeof id === 'string' && id.trim() !== '' ? Number(id) : id;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/** Szablony posortowane po nazwie (kolejność polska). */
export function listaSzablonowOpisow(db) {
  return db
    .prepare('SELECT * FROM szablony_opisow ORDER BY id')
    .all()
    .map(zWiersza)
    .sort((a, b) => a.nazwa.localeCompare(b.nazwa, 'pl') || a.id - b.id)
    .map(({ id, nazwa, opisKrotki, sekcje, liczbaSekcji, zmienionoAt }) => ({
      id,
      nazwa,
      opisKrotki,
      sekcje,
      liczbaSekcji,
      zmienionoAt,
    }));
}

export function szablonOpisuPoId(db, id) {
  const n = poprawneId(id);
  if (n === null) return null;
  const w = db.prepare('SELECT * FROM szablony_opisow WHERE id = ?').get(n);
  return w ? zWiersza(w) : null;
}

/**
 * Tworzy (bez `id`) albo poprawia szablon. Zwraca `{ szablon }` albo `{ blad }` (błąd domenowy, nic nie zapisano).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ id?: number | string | null, nazwa: unknown, opisKrotki?: unknown, sekcje: unknown, aktor?: string | null, teraz?: string | Date }} dane
 */
export function zapiszSzablonOpisu(db, { id = null, nazwa, opisKrotki = '', sekcje, aktor = null, teraz } = {}) {
  const czystaNazwa = typeof nazwa === 'string' ? nazwa.trim() : '';
  if (znaki(czystaNazwa) < 1 || znaki(czystaNazwa) > MAKS_NAZWA)
    return { blad: `Podaj nazwę szablonu (od 1 do ${MAKS_NAZWA} znaków).` };
  const opis = opisKrotki == null ? '' : opisKrotki;
  if (typeof opis !== 'string' || znaki(opis.trim()) > MAKS_OPIS_KROTKI)
    return { blad: `Krótki opis może mieć najwyżej ${MAKS_OPIS_KROTKI} znaków.` };
  const walidacja = walidujSekcjeSzablonu(sekcje);
  if ('blad' in walidacja) return walidacja;
  const doZapisu = opisDoZapisu({ sekcje: walidacja.sekcje });
  if (doZapisu.sekcje.length === 0) return { blad: 'Szablon musi mieć co najmniej jedną niepustą sekcję.' };

  const chwila = teraz instanceof Date ? teraz.toISOString() : (teraz ?? new Date().toISOString());
  const json = JSON.stringify(doZapisu);
  const kto = aktor ?? null;
  if (id === null || id === undefined || id === '') {
    const wynik = db
      .prepare(
        `INSERT INTO szablony_opisow (nazwa, opis_krotki, sekcje_json, utworzyl, utworzono_at, zmienil, zmieniono_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(czystaNazwa, opis.trim(), json, kto, chwila, kto, chwila);
    return { szablon: szablonOpisuPoId(db, Number(wynik.lastInsertRowid)) };
  }
  const n = poprawneId(id);
  const wynik =
    n === null
      ? { changes: 0 }
      : db
          .prepare(
            `UPDATE szablony_opisow SET nazwa = ?, opis_krotki = ?, sekcje_json = ?, zmienil = ?, zmieniono_at = ?
            WHERE id = ?`,
          )
          .run(czystaNazwa, opis.trim(), json, kto, chwila, n);
  if (Number(wynik.changes) === 0) return { blad: 'Nie ma takiego szablonu — mógł zostać usunięty.' };
  return { szablon: szablonOpisuPoId(db, n) };
}

export function usunSzablonOpisu(db, id) {
  const n = poprawneId(id);
  if (n === null) return false;
  return Number(db.prepare('DELETE FROM szablony_opisow WHERE id = ?').run(n).changes) > 0;
}

/**
 * Podstawia zdjęcia karty pod sloty szablonu: `karta:N` → `zdjeciaKarty[N-1].adres` (kolejność galerii,
 * kształt jak `daneOpisu().zdjecia`). Brak N-tego zdjęcia albo adres spoza wzorca → pusty slot `""`.
 * Czysta funkcja: zwraca nowe sekcje, nie mutuje wejścia.
 */
export function zastosujSzablonDoZdjecKarty(sekcjeSzablonu, zdjeciaKarty) {
  const zdjecia = Array.isArray(zdjeciaKarty) ? zdjeciaKarty : [];
  return (Array.isArray(sekcjeSzablonu) ? sekcjeSzablonu : []).map((s) => ({
    elementy: (Array.isArray(s?.elementy) ? s.elementy : []).map((e) => {
      if (e?.typ !== 'zdjecie') return { ...e };
      const n = numerSlotu(e.adres);
      const adres = n === null ? undefined : zdjecia[n - 1]?.adres;
      return { typ: 'zdjecie', adres: typeof adres === 'string' ? adres : '' };
    }),
  }));
}
