// Odczyt i zapis nadpisań Allegro karty (`karty_allegro`) — wspólne dla karty i podglądu ofert.
import { dlugoscNazwyAllegro, LIMIT_NAZWY } from '../../domena/allegro-oferta-z-karty.js';
import { WERSJA_OPISU_KATEGORII } from '../../domena/tresc-oferty-allegro.js';

export const napis = (s) => (typeof s === 'string' && s.trim() ? s.trim() : null);
export function pole(body, klucz) {
  if (!body || !Object.hasOwn(body, klucz)) return null;
  const wartosc = body[klucz];
  return typeof wartosc === 'string' ? wartosc : null;
}

const ID_KATEGORII_ALLEGRO = /^[0-9A-Za-z-]{1,64}$/;
const PRZEDROSTEK_PARAMETRU = 'parametr:';
export const idTekst = (v) => (v == null ? null : napis(String(v)));
const TYPY_LICZBOWE = new Set(['integer', 'float']);

export function jsonLubNull(surowe) {
  if (typeof surowe !== 'string' || !surowe) return null;
  try {
    return JSON.parse(surowe);
  } catch {
    return null;
  }
}

function kontaSrodowiskaAllegro(db, srodowisko) {
  try {
    return db
      .prepare("SELECT klucz FROM kanaly_sprzedazy WHERE typ = 'allegro' AND srodowisko = ?")
      .all(srodowisko)
      .map((w) => String(w.klucz));
  } catch {
    return [];
  } // baza bez modułu kanałów
}

/** Najświeższy opis kategorii wersji 2 z pamięci kont środowiska (ten sam zapis, który czyta `ofertaAllegroKarty`). */
export function opisKategoriiAllegro(db, kategoria, konta) {
  if (!kategoria) return null;
  const wiersze = db
    .prepare(
      'SELECT polaczenie, sciezka_json, parametry_json FROM kanaly_kategorie WHERE kategoria_id = ? ORDER BY pobrano_at DESC',
    )
    .all(kategoria);
  for (const w of wiersze) {
    if (konta.length && !konta.includes(String(w.polaczenie))) continue;
    const zapis = jsonLubNull(w.parametry_json);
    if (!zapis || Array.isArray(zapis) || zapis.wersja !== WERSJA_OPISU_KATEGORII) continue;
    const sciezka = jsonLubNull(w.sciezka_json);
    return {
      lisc: zapis.lisc ?? null,
      nazwa: Array.isArray(sciezka) ? napis(sciezka.at(-1)?.nazwa) : null,
      parametry: Array.isArray(zapis.parametry) ? zapis.parametry.filter((p) => idTekst(p?.id)) : [],
    };
  }
  return null;
}

/** Stan Allegro karty z bazy: nadpisania, import i kategoria skuteczna (kolejność: nadpisanie → import → mapa). */
export function stanAllegroKarty(db, karta, srodowisko) {
  const konta = kontaSrodowiskaAllegro(db, srodowisko);
  const ka =
    db
      .prepare('SELECT nazwa, kategoria_id, parametry_json, produkt_id FROM karty_allegro WHERE karta_id = ?')
      .get(karta.id) ?? null;
  const imp = db
    .prepare(
      "SELECT polaczenie, kategoria_id, parametry_json FROM karty_dane_kanalu WHERE karta_id = ? AND typ_kanalu = 'allegro'",
    )
    .get(karta.id);
  const zImportu = imp && (!konta.length || konta.includes(String(imp.polaczenie))) ? imp : null;
  const zMapy = napisMapy(db, karta, srodowisko);
  const kategoriaZImportu = idTekst(zImportu?.kategoria_id);
  const [kategoria, skad] = idTekst(ka?.kategoria_id)
    ? [idTekst(ka.kategoria_id), 'nadpisanie']
    : kategoriaZImportu
      ? [kategoriaZImportu, 'import']
      : zMapy
        ? [zMapy, 'mapa']
        : [null, null];
  const parametry = jsonLubNull(ka?.parametry_json);
  return {
    ka,
    konta,
    kategoria,
    skad,
    kategoriaZImportu,
    zImportu,
    nadpisane: Array.isArray(parametry) ? parametry : [],
  };
}

export function zapiszKarteAllegro(db, kartaId, zmiany, pola, teraz) {
  db.prepare(`INSERT INTO karty_allegro (karta_id, zmieniono_at) VALUES (?, ?) ON CONFLICT (karta_id) DO NOTHING`).run(
    kartaId,
    teraz,
  );
  for (const [kolumna, wartosc] of Object.entries(zmiany)) {
    db.prepare(`UPDATE karty_allegro SET ${kolumna} = ?, zmieniono_at = ? WHERE karta_id = ?`).run(
      wartosc,
      teraz,
      kartaId,
    );
  }
  for (const pole of pola) {
    db.prepare(
      `INSERT INTO karty_zrodla_pol (karta_id, pole, zrodlo, reczne, zmieniono_at) VALUES (?, ?, 'reczne', 1, ?)
      ON CONFLICT (karta_id, pole) DO UPDATE SET zrodlo = 'reczne', reczne = 1, zmieniono_at = excluded.zmieniono_at`,
    ).run(kartaId, pole, teraz);
  }
}

/** Formularz sekcji → zmiany `karty_allegro` albo tekst odmowy. Pole nieobecne w formularzu zostaje bez zmian. */
export function zmianyAllegroZFormularza(db, karta, body, srodowisko) {
  const s = stanAllegroKarty(db, karta, srodowisko);
  const zmiany = {};
  const pola = [];
  const nazwaWpisana = pole(body, 'nazwa');
  if (nazwaWpisana !== null) {
    const nazwa = napis(nazwaWpisana);
    const dlugosc = nazwa ? dlugoscNazwyAllegro(nazwa) : 0;
    if (dlugosc > LIMIT_NAZWY) {
      return {
        blad: `Nazwa dla Allegro ma ${dlugosc} znaków po zamianie encji (& liczy się jak 5) — dozwolone najwyżej ${LIMIT_NAZWY}.`,
      };
    }
    if (nazwa !== idTekst(s.ka?.nazwa)) {
      zmiany.nazwa = nazwa;
      pola.push('allegro:nazwa');
    }
  }
  let kategoria = s.kategoria;
  const kategoriaWpisana = pole(body, 'kategoria');
  if (kategoriaWpisana !== null) {
    const wyjatek = napis(kategoriaWpisana);
    if (wyjatek !== null && !ID_KATEGORII_ALLEGRO.test(wyjatek)) {
      return { blad: `„${wyjatek}” nie jest numerem kategorii Allegro — wpisz sam numer, np. 257.` };
    }
    if (wyjatek !== idTekst(s.ka?.kategoria_id)) {
      zmiany.kategoria_id = wyjatek;
      pola.push('allegro:kategoria');
      kategoria = wyjatek ?? (s.kategoriaZImportu || napisMapy(db, karta, srodowisko));
    }
  }
  const wpisane = Object.keys(body ?? {}).filter((k) => k.startsWith(PRZEDROSTEK_PARAMETRU));
  if (wpisane.length || 'kategoria_id' in zmiany) {
    const opis = opisKategoriiAllegro(db, kategoria, s.konta);
    // Formularz wysyła też puste pola parametrów starej kategorii — pusta wartość tylko zdejmuje nadpisanie.
    if (wpisane.some((k) => napis(pole(body, k)) !== null) && !opis) {
      return {
        blad: `Nie ma pobranego opisu kategorii Allegro ${kategoria ?? '(brak kategorii)'} — pobierz go w Magazyn → Kategorie, potem uzupełnij parametry.`,
      };
    }
    const wKategorii = new Map((opis?.parametry ?? []).map((p) => [idTekst(p.id), p]));
    const nowe = new Map(
      (opis ? s.nadpisane.filter((p) => wKategorii.has(idTekst(p?.id))) : s.nadpisane).map((p) => [idTekst(p?.id), p]),
    );
    for (const klucz of wpisane) {
      const id = klucz.slice(PRZEDROSTEK_PARAMETRU.length);
      const wartosc = napis(pole(body, klucz));
      if (wartosc === null) {
        nowe.delete(id);
        continue;
      }
      const p = wKategorii.get(id);
      if (!p)
        return {
          blad: `Parametr ${id} nie należy do kategorii Allegro ${kategoria} — odśwież kartę i wybierz parametr z listy.`,
        };
      if (Array.isArray(p.slownik) && p.slownik.length) {
        if (!p.slownik.some((w) => String(w?.id) === wartosc))
          return { blad: `Wartość spoza listy Allegro dla parametru „${napis(p.nazwa) || id}”.` };
        nowe.set(id, { id, valuesIds: [wartosc] });
      } else {
        if (TYPY_LICZBOWE.has(p.typ) && !Number.isFinite(Number(wartosc.replace(',', '.')))) {
          return { blad: `Parametr „${napis(p.nazwa) || id}” przyjmuje liczbę.` };
        }
        nowe.set(id, { id, values: [TYPY_LICZBOWE.has(p.typ) ? wartosc.replace(',', '.') : wartosc] });
      }
    }
    const json = JSON.stringify([...nowe.values()]);
    if (json !== JSON.stringify(s.nadpisane)) {
      zmiany.parametry_json = json;
      pola.push('allegro:parametry');
    }
  }
  return { zmiany, pola };
}
function napisMapy(db, karta, srodowisko) {
  const glowna = napis(karta.kategoria_glowna);
  return glowna
    ? idTekst(
        db
          .prepare(
            'SELECT kategoria_allegro_id FROM allegro_mapa_kategorii WHERE srodowisko = ? AND kategoria_karty = ?',
          )
          .get(srodowisko, glowna)?.kategoria_allegro_id,
      )
    : null;
}
