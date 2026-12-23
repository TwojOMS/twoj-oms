import {
  zlecOdeslania,
  doWyslania,
  zakonczOdeslanie,
  odlozOdeslanie,
  zamowieniaZKanalem,
} from '../../../oms/db/odeslania-statusow.js';
import { poPolsku } from '../../../domena/blad-po-polsku.js';

/**
 * Wysyłka statusów do kanałów w tle, z kolejki `odeslania_statusow`.
 *
 * Status w panelu zapisuje trasa od razu; tutaj idzie wyłącznie odesłanie go tam, skąd zamówienie przyszło.
 * Kolejka jest w bazie, więc przeżywa restart: wiersz „czeka” zostaje do skutku, a nowa instancja usługi
 * podejmuje go przy pierwszym przebiegu. Proces zabity w trakcie wysyłki zostawia wiersz „czeka” — zamówienie
 * pójdzie jeszcze raz (zapis statusu w kanale jest powtarzalny: ten sam status drugi raz niczego nie zmienia).
 *
 * Pętla działa na slotach: wolne miejsce na kanale od razu dobiera następne zamówienie tego kanału; wolny
 * kanał nie czeka na wolny. Przeciążenie kanału (429/503/508) odkłada wiersz i zatrzymuje CAŁY kanał w
 * pamięci procesu do tej samej chwili — po restarcie przerwa znika, a odłożone wiersze dalej czekają na
 * swój termin.
 */

export const ROWNOLEGLE_NA_KANAL = 3;
export const ROWNOLEGLE_LACZNIE = 8;
export const MAKS_PROB_PRZECIAZENIA = 5;
export const PRZERWA_DOMYSLNA_S = 30;
export const PRZERWA_MAKS_S = 900;
export const KODY_PRZECIAZENIA = [429, 503, 508];
const PRZERWA_MIN_S = 5;

const opisBledu = (e) => (e instanceof Error ? e.message : String(e));

export function createWysylkaStatusow({
  db,
  syncSklep,
  czynny = () => true,
  teraz = () => new Date(),
  log = (...a) => console.error(...a),
}) {
  /** zamowienie_id → { kanal, obietnica }; obietnica nigdy nie odrzuca. */
  const wLocie = new Map();
  /** kanał → koniec przerwy (Date). */
  const przerwy = new Map();
  /**
   * zamowienie_id → koniec wstrzymania (Date). Gdy po wysyłce nie dało się zapisać rozstrzygnięcia, wiersz
   * zostaje „czeka” z dawnym terminem — bez tej mapy pętla wzięłaby go od razu znowu i wysyłała w kółko.
   * Trzymane w pamięci, bo baza właśnie odmówiła zapisu i odłożenie wiersza też może się nie udać.
   */
  const wstrzymane = new Map();
  let zatrzymana = false;
  // `trwa` przestawia sama pętla w swoim ostatnim synchronicznym odcinku — zlecenie z następnej chwili
  // startuje nową pętlę, zamiast budzić taką, która już nie słucha.
  let trwa = false;
  let petla = null;
  let zbudz = () => {};
  let sygnal = Promise.resolve();

  function zlec(ids, { kto = null, partia = null, tylkoNowe = false } = {}) {
    if (!czynny() || !ids?.length) return null;
    try {
      const doKolejki = zamowieniaZKanalem(db, ids);
      if (!doKolejki.length) return null;
      const zlecone = zlecOdeslania(db, doKolejki, { partia, kto, teraz: teraz(), tylkoNowe });
      budz();
      return { partia, zlecone };
    } catch (e) {
      log('wysyłka statusów (zlec):', opisBledu(e));
      return null;
    }
  }

  function budz() {
    if (zatrzymana) return;
    if (trwa) {
      zbudz();
      return;
    }
    trwa = true;
    const ta = przebiegPetli()
      .catch((e) => log('wysyłka statusów:', opisBledu(e)))
      .finally(() => {
        if (petla === ta) petla = null;
      });
    petla = ta;
  }

  function przebieg() {
    budz();
    return petla ?? Promise.resolve();
  }

  async function zatrzymaj() {
    zatrzymana = true;
    zbudz();
    await petla;
    // Pętla mogła paść przed końcem wysyłek — i tak czekamy na każdą, która jeszcze leci.
    await Promise.all([...wLocie.values()].map((l) => l.obietnica));
  }

  function pauzy() {
    const t = teraz().getTime();
    return new Map([...przerwy].filter(([, koniec]) => koniec.getTime() > t));
  }

  function kanalStoi(kanal, t) {
    const koniec = przerwy.get(kanal);
    if (!koniec) return false;
    if (koniec.getTime() > t) return true;
    przerwy.delete(kanal);
    return false;
  }

  function wstrzymaneDo(id, t) {
    const koniec = wstrzymane.get(id);
    if (!koniec) return false;
    if (koniec.getTime() > t) return true;
    wstrzymane.delete(id);
    return false;
  }

  function dobierz() {
    const t = teraz();
    const naKanal = new Map();
    for (const { kanal } of wLocie.values()) naKanal.set(kanal, (naKanal.get(kanal) ?? 0) + 1);
    const wybrane = [];
    for (const w of doWyslania(db, { teraz: t })) {
      if (wLocie.size + wybrane.length >= ROWNOLEGLE_LACZNIE) break;
      if (wLocie.has(w.zamowienie_id)) continue;
      if (wstrzymaneDo(w.zamowienie_id, t.getTime())) continue;
      if (kanalStoi(w.sklep, t.getTime())) continue;
      const ile = naKanal.get(w.sklep) ?? 0;
      if (ile >= ROWNOLEGLE_NA_KANAL) continue;
      naKanal.set(w.sklep, ile + 1);
      wybrane.push(w);
    }
    return wybrane;
  }

  async function przebiegPetli() {
    try {
      for (;;) {
        sygnal = new Promise((r) => {
          zbudz = r;
        });
        if (!zatrzymana) for (const w of dobierz()) uruchom(w);
        if (!wLocie.size) return;
        // eslint-disable-next-line no-await-in-loop -- pętla czeka na pierwszą wolną wysyłkę albo zlecenie
        await Promise.race([...[...wLocie.values()].map((l) => l.obietnica), sygnal]);
      }
    } finally {
      trwa = false;
      zbudz = () => {};
    }
  }

  function uruchom(w) {
    const obietnica = wyslij(w)
      .catch((e) => wstrzymaj(w, e))
      .finally(() => wLocie.delete(w.zamowienie_id));
    wLocie.set(w.zamowienie_id, { kanal: w.sklep, obietnica });
  }

  // Zapis rozstrzygnięcia rzucił: zamówienie czeka przerwę domyślną w pamięci, a wiersz — jeśli baza pozwoli.
  function wstrzymaj(w, e) {
    log('wysyłka statusów:', `zamówienie ${w.numer ?? w.zamowienie_id}:`, opisBledu(e));
    const nastepna = new Date(teraz().getTime() + PRZERWA_DOMYSLNA_S * 1000);
    wstrzymane.set(w.zamowienie_id, nastepna);
    try {
      odlozOdeslanie(db, { id: w.id, zlecen: w.zlecen, nastepna });
    } catch (e2) {
      log('wysyłka statusów:', `zamówienie ${w.numer ?? w.zamowienie_id}:`, opisBledu(e2));
    }
  }

  async function wyslij(w) {
    let r;
    try {
      r = await syncSklep.odeslijStatus(w.zamowienie_id);
    } catch (e) {
      log('wysyłka statusów:', `zamówienie ${w.numer ?? w.zamowienie_id}:`, opisBledu(e));
      zakonczOdeslanie(db, { id: w.id, zlecen: w.zlecen, stan: 'blad', wynik: opisBledu(e), teraz: teraz() });
      return;
    }
    rozstrzygnij(w, r ?? {});
  }

  // Kolejność ma znaczenie: zamówienie scalone oddaje naraz `wyslany` (główne) i `blad` (dołączone) —
  // błąd wygrywa, żeby nie zgubić niedoslanego dołączonego.
  function rozstrzygnij(w, r) {
    const t = teraz();
    const zakoncz = (stan, wynik) => zakonczOdeslanie(db, { id: w.id, zlecen: w.zlecen, stan, wynik, teraz: t });
    if (r.blad) {
      if (KODY_PRZECIAZENIA.includes(r.kod) && w.proby + 1 < MAKS_PROB_PRZECIAZENIA) {
        const podana = Number.isFinite(r.retryAfterS) && r.retryAfterS > 0 ? r.retryAfterS : PRZERWA_DOMYSLNA_S;
        const s = Math.min(PRZERWA_MAKS_S, Math.max(PRZERWA_MIN_S, podana));
        const nastepna = new Date(t.getTime() + s * 1000);
        odlozOdeslanie(db, { id: w.id, zlecen: w.zlecen, nastepna });
        const dotad = przerwy.get(w.sklep);
        if (!dotad || dotad.getTime() < nastepna.getTime()) przerwy.set(w.sklep, nastepna);
        return;
      }
      zakoncz('blad', poPolsku(String(r.blad)));
      return;
    }
    if (r.wyslany) {
      zakoncz('wyslane', String(r.wyslany));
      return;
    }
    zakoncz('pominiete', r.powod ?? null);
  }

  return { zlec, budz, przebieg, pauzy, zatrzymaj };
}
