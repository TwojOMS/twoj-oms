import { dzienWarszawa } from '../../../domena/format-daty.js';
import { DNI_DO_ARCHIWUM, terminDecyzji, terminZwrotuAutomatycznego } from '../../../domena/zwrot-kanalu.js';
import { modulZamowienia } from '../../../domena/moduly-kanalow.ts';
import { opisStatusuZwrotuPieniedzy } from '../../../domena/zwrot-pieniedzy.js';

// Lista zwrotów: wiersz to zgłoszenie z kanału (`zwroty_kanalu`) albo zwrot w OMS (`zwroty`) bez zgłoszenia.
// Dla zgłoszenia powiązanego ze zwrotem stan zwrotu (pieniądze, korekta, zlecenie zwrotu pieniędzy) czytamy
// z powiązanego wiersza `zwroty`. Kolejki są widokami — wiersz może być w kilku naraz (poza „Bez zamówienia”).

export const NA_STRONE = 50;

export const KOLEJKI_ZWROTOW = Object.freeze([
  { klucz: 'do-decyzji', etykieta: 'Do decyzji' },
  { klucz: 'w-drodze', etykieta: 'W drodze' },
  { klucz: 'do-rozliczenia', etykieta: 'Do rozliczenia' },
  { klucz: 'do-korekty', etykieta: 'Do korekty' },
  { klucz: 'zamkniete', etykieta: 'Zamknięte' },
  { klucz: 'archiwalne', etykieta: 'Archiwalne' },
  { klucz: 'bez-zamowienia', etykieta: 'Bez zamówienia' },
  { klucz: 'wszystkie', etykieta: 'Wszystkie' },
]);

// Kolumna flagi w zapytaniu dla każdej kolejki — stałe nazwy, nigdy tekst od klienta.
const KOLUMNA = new Map([
  ['do-decyzji', 'k_do_decyzji'],
  ['w-drodze', 'k_w_drodze'],
  ['do-rozliczenia', 'k_do_rozliczenia'],
  ['do-korekty', 'k_do_korekty'],
  ['zamkniete', 'k_zamkniete'],
  ['archiwalne', 'k_archiwalne'],
  ['bez-zamowienia', 'k_bez_zamowienia'],
  ['wszystkie', 'k_wszystkie'],
]);

// „Do decyzji” najpierw najstarsze doręczenie (najkrótszy termin); reszta od najnowszych.
const PORZADEK = new Map([['do-decyzji', 'doreczono_at IS NULL, doreczono_at, data, klucz']]);
const PORZADEK_DOMYSLNY = 'data DESC, klucz DESC';

// Zlecenie zwrotu pieniędzy, którego wyniku jeszcze nie ma — zwrot czeka na kanał, nie na człowieka.
const W_TOKU = "('zarezerwowany','wyslany','wynik_nieznany','NEW','VALIDATED','IN_PROGRESS','WAITING')";
// Ostatnie zlecenie skończone bez zwrotu całej kwoty albo bez wiadomego wyniku — decyzja człowieka.
const DO_DECYZJI_PIENIADZE = "('CANCELED','PARTIAL','VALIDATE_FAILED','odrzucony','wynik_nieznany')";

// Zamknięty zwrot w SQL = `zwrotRozliczony` (domena/zwrot.js): pieniądze oddane i korekta, gdy zamówienie ma fakturę.
const SQL_WIERSZE = `
WITH baza AS (
  SELECT 'zg-' || zk.id AS klucz, zk.id AS zgloszenie_id, zk.zwrot_id, zk.zamowienie_id, zk.kanal,
         zk.zewnetrzne_zamowienie_id, zk.status, zk.status_kanalu, zk.utworzono_w_kanale_at AS data,
         coalesce(zk.zmieniono_w_kanale_at, zk.utworzono_w_kanale_at) AS zmiana, zk.doreczono_at,
         zk.przewoznik, zk.numer_nadania, zk.powod, zk.pozycje_json
    FROM zwroty_kanalu zk
  UNION ALL
  SELECT 'zw-' || w.id, NULL, w.id, w.zamowienie_id, NULL, NULL, NULL, NULL, w.data, NULL, NULL,
         NULL, NULL, w.powod, NULL
    FROM zwroty w
   WHERE NOT EXISTS (SELECT 1 FROM zwroty_kanalu zk WHERE zk.zwrot_id = w.id)
),
stan AS (
  SELECT b.*, z.numer, z.sklep, w.id AS zwrot_istnieje, w.pieniadze_oddane_at, w.korekta_numer,
         (SELECT zp.status FROM zwroty_pieniedzy zp WHERE zp.zwrot_id = w.id ORDER BY zp.id DESC LIMIT 1)
           AS status_pieniedzy,
         EXISTS (SELECT 1 FROM zwroty_pieniedzy zp WHERE zp.zwrot_id = w.id AND zp.status IN ${W_TOKU}) AS w_toku,
         EXISTS (SELECT 1 FROM faktury f WHERE f.zamowienie_id = w.zamowienie_id) AS ma_fakture,
         (SELECT SUM(r.kwota_gr) FROM zwroty_rabaty r WHERE r.zamowienie_id = b.zamowienie_id AND r.status = 'GRANTED')
           AS prowizja_zwrocona_gr,
         (b.zgloszenie_id IS NOT NULL AND b.status IN ('zgloszony','w_drodze','doreczony') AND b.zwrot_id IS NULL
           AND julianday(b.zmiana) < julianday(:granica)) AS archiwalne
    FROM baza b
    LEFT JOIN zamowienia z ON z.id = b.zamowienie_id
    LEFT JOIN zwroty w ON w.id = b.zwrot_id
),
decyzja AS (
  SELECT s.*,
         -- coalesce: brak zlecenia (NULL) nie może zamienić całego warunku w NULL.
         (s.zamowienie_id IS NOT NULL AND (
            (s.zgloszenie_id IS NOT NULL AND s.status = 'doreczony' AND s.zwrot_id IS NULL AND NOT s.archiwalne)
            OR (s.zgloszenie_id IS NOT NULL AND s.status = 'nieznany')
            OR (s.zwrot_istnieje IS NOT NULL AND coalesce(s.status_pieniedzy IN ${DO_DECYZJI_PIENIADZE}, 0))
         )) AS k_do_decyzji
    FROM stan s
)
SELECT d.*,
       (d.zamowienie_id IS NOT NULL AND d.zgloszenie_id IS NOT NULL AND d.status IN ('zgloszony','w_drodze')
         AND NOT d.archiwalne) AS k_w_drodze,
       (d.zamowienie_id IS NOT NULL AND (
          (d.zgloszenie_id IS NOT NULL AND d.status = 'pieniadze_oddane' AND d.zwrot_id IS NULL)
          OR (d.zwrot_istnieje IS NOT NULL AND d.pieniadze_oddane_at IS NULL AND NOT d.w_toku AND NOT d.k_do_decyzji)
       )) AS k_do_rozliczenia,
       (d.zamowienie_id IS NOT NULL AND d.zwrot_istnieje IS NOT NULL AND d.korekta_numer IS NULL AND d.ma_fakture)
         AS k_do_korekty,
       (d.zamowienie_id IS NOT NULL AND (
          (d.zwrot_istnieje IS NOT NULL AND d.pieniadze_oddane_at IS NOT NULL
            AND (d.korekta_numer IS NOT NULL OR NOT d.ma_fakture))
          OR (d.zgloszenie_id IS NOT NULL AND d.status = 'odrzucony')
       )) AS k_zamkniete,
       (d.zamowienie_id IS NOT NULL AND d.archiwalne) AS k_archiwalne,
       (d.zamowienie_id IS NULL) AS k_bez_zamowienia,
       1 AS k_wszystkie
  FROM decyzja d`;

const iso = (teraz) => (teraz instanceof Date ? teraz : new Date(teraz)).toISOString();
const granicaArchiwum = (teraz) =>
  new Date(Date.parse(iso(teraz)) - DNI_DO_ARCHIWUM * 24 * 60 * 60 * 1000).toISOString();

/** Liczba wierszy w każdej kolejce: `{ 'do-decyzji': n, … }`. */
export function licznikiKolejek(db, { teraz = new Date() } = {}) {
  const sumy = [...KOLUMNA].map(([klucz, kol]) => `coalesce(SUM(${kol}), 0) AS "${klucz}"`).join(', ');
  const w = db.prepare(`SELECT ${sumy} FROM (${SQL_WIERSZE})`).get({ granica: granicaArchiwum(teraz) });
  return Object.fromEntries(KOLEJKI_ZWROTOW.map((k) => [k.klucz, Number(w[k.klucz])]));
}

/** Licznik pozycji „Zwroty” w menu: wiersze kolejki „Do decyzji”. */
export function liczbaDoDecyzji(db, teraz = new Date()) {
  return db
    .prepare(`SELECT count(*) AS n FROM (${SQL_WIERSZE}) WHERE k_do_decyzji`)
    .get({ granica: granicaArchiwum(teraz) }).n;
}

const STATUS_ZGLOSZENIA = new Map(
  Object.entries({
    zgloszony: 'Zgłoszony',
    w_drodze: 'W drodze',
    doreczony: 'Doręczony',
    pieniadze_oddane: 'Pieniądze oddane',
    odrzucony: 'Odrzucony',
  }),
);

function statusZwrotu(w) {
  if (!w.pieniadze_oddane_at) return 'Zarejestrowany';
  if (w.ma_fakture && !w.korekta_numer) return 'Pieniądze oddane';
  return 'Rozliczony';
}

const dzienMs = (dzien) => Date.parse(`${dzien}T00:00:00Z`);

/** „za N dni” / „za 1 dzień” / „dziś” / „po terminie” — dzień terminu wobec dzisiejszego dnia w Warszawie. */
export function opisTerminu(termin, teraz = new Date()) {
  if (!termin) return null;
  const dni = Math.round((dzienMs(termin) - dzienMs(dzienWarszawa(iso(teraz)))) / 86400000);
  if (!Number.isFinite(dni)) return null;
  if (dni < 0) return 'po terminie';
  if (dni === 0) return 'dziś';
  return dni === 1 ? 'za 1 dzień' : `za ${dni} dni`;
}

function pozycjeZgloszenia(json) {
  try {
    const lista = JSON.parse(json);
    return Array.isArray(lista) ? lista.map((p) => ({ nazwa: p?.nazwa ?? p?.offerId ?? '', ilosc: p?.ilosc })) : [];
  } catch {
    return [];
  }
}

function zwrotyKanaluApi(kanal) {
  try {
    return modulZamowienia({ sklep: kanal }).umiejetnosci?.zwroty === 'api';
  } catch {
    return false;
  }
}

/**
 * Jedna strona kolejki: `{ kolejka, strona, stron, lacznie, wiersze }`. Strona spoza zakresu = najbliższa istniejąca.
 * Wiersze mają gotowe dane kolumn; nazwę kanału i odnośnik karty dokłada trasa.
 */
export function stronaKolejki(db, { kolejka, strona = 1, teraz = new Date() }) {
  const kolumna = KOLUMNA.get(kolejka);
  if (!kolumna) throw new Error(`Nieznana kolejka zwrotów: ${String(kolejka)}`);
  const parametry = { granica: granicaArchiwum(teraz) };
  const lacznie = db.prepare(`SELECT count(*) AS n FROM (${SQL_WIERSZE}) WHERE ${kolumna}`).get(parametry).n;
  const stron = Math.max(1, Math.ceil(lacznie / NA_STRONE));
  const numer = Math.min(Math.max(1, Math.trunc(Number(strona)) || 1), stron);
  const surowe = db
    .prepare(
      `SELECT * FROM (${SQL_WIERSZE}) WHERE ${kolumna}
        ORDER BY ${PORZADEK.get(kolejka) ?? PORZADEK_DOMYSLNY} LIMIT :limit OFFSET :offset`,
    )
    .all({ ...parametry, limit: NA_STRONE, offset: (numer - 1) * NA_STRONE });

  const zwrotyBezZgloszen = surowe.filter((w) => w.zgloszenie_id == null).map((w) => w.zwrot_id);
  const pozycjeZwrotow = new Map();
  if (zwrotyBezZgloszen.length) {
    const rzad = db
      .prepare(
        `SELECT zwrot_id, nazwa, ilosc FROM zwroty_pozycje
          WHERE zwrot_id IN (SELECT value FROM json_each(?)) ORDER BY id`,
      )
      .all(JSON.stringify(zwrotyBezZgloszen));
    for (const p of rzad) {
      if (!pozycjeZwrotow.has(p.zwrot_id)) pozycjeZwrotow.set(p.zwrot_id, []);
      pozycjeZwrotow.get(p.zwrot_id).push({ nazwa: p.nazwa, ilosc: p.ilosc });
    }
  }

  const wiersze = surowe.map((w) => {
    const zgloszenie = w.zgloszenie_id != null;
    // Termin ma sens tylko przed decyzją: zgłoszenie doręczone, jeszcze bez zwrotu w OMS.
    const czekaNaDecyzje = zgloszenie && w.status === 'doreczony' && w.zwrot_id == null;
    const termin = czekaNaDecyzje ? terminDecyzji(w.doreczono_at) : null;
    const kanal = w.sklep ?? w.kanal ?? null;
    let akcja = null;
    if (w.zamowienie_id != null && w.zwrot_id != null) {
      akcja = { etykieta: 'Zwrot', href: `/zamowienia/${encodeURIComponent(String(w.zamowienie_id))}/zwrot` };
    } else if (w.zamowienie_id != null) {
      const pytanie = new URLSearchParams({ zgloszenie: String(w.zgloszenie_id) });
      akcja = {
        etykieta: 'Rozlicz',
        href: `/zamowienia/${encodeURIComponent(String(w.zamowienie_id))}/zwrot?${pytanie.toString()}`,
      };
    }
    return {
      klucz: w.klucz,
      zgloszenieId: w.zgloszenie_id,
      zwrotId: w.zwrot_id,
      zamowienieId: w.zamowienie_id,
      numer: w.numer ?? w.zewnetrzne_zamowienie_id ?? null,
      kanal,
      data: w.data,
      pozycje: zgloszenie ? pozycjeZgloszenia(w.pozycje_json) : (pozycjeZwrotow.get(w.zwrot_id) ?? []),
      powod: w.powod,
      status: zgloszenie ? (STATUS_ZGLOSZENIA.get(w.status) ?? w.status_kanalu) : statusZwrotu(w),
      // Ostatnie zlecenie zwrotu pieniędzy przez kanał, po polsku; bez zlecenia → null.
      statusPieniedzy: w.status_pieniedzy == null ? null : opisStatusuZwrotuPieniedzy(w.status_pieniedzy),
      doreczono: w.doreczono_at,
      termin,
      terminOpis: opisTerminu(termin, teraz),
      zwrotAutomatyczny: czekaNaDecyzje && zwrotyKanaluApi(w.kanal) ? terminZwrotuAutomatycznego(w.doreczono_at) : null,
      przesylka: [w.przewoznik, w.numer_nadania].filter(Boolean).join(' '),
      // Prowizja zwrócona przez kanał (rabaty przyznane) za całe zamówienie; brak przyznanych rabatów → null.
      prowizjaZwroconaGr: w.prowizja_zwrocona_gr ?? null,
      akcja,
    };
  });
  return { kolejka, strona: numer, stron, lacznie, wiersze };
}
