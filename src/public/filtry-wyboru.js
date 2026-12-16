// Listy wielokrotnego wyboru nad tabelą zamówień (lista.ejs). Bez tego skryptu wszystko działa —
// to zwykłe pola wyboru w formularzu GET, a podsumowanie listy składa serwer po „Zastosuj”.
// Skrypt dokłada tylko wygodę: lista zamyka się kliknięciem obok albo klawiszem Escape,
// a klawisz „/” przenosi fokus do pola szukania.

// Ta sama odmiana, co w podsumowaniu składanym przez serwer (domena/filtry-listy.js).
export function ileWybranych(n) {
  const d = n % 10;
  const s = n % 100;
  return `${n} ${d >= 2 && d <= 4 && !(s >= 12 && s <= 14) ? 'wybrane' : 'wybranych'}`;
}

const POLA_EDYCJI = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/**
 * Czy naciśnięcie klawisza ma przenieść fokus do pola szukania: „/” bez Ctrl, Cmd i Alt,
 * poza polami formularza i edytowalną treścią (tam „/” jest zwykłym znakiem).
 * @param {{ key: string, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, isComposing?: boolean,
 *   target?: { tagName?: string, isContentEditable?: boolean } | null }} e
 */
export function czyFokusSzukania(e) {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return false;
  const cel = e.target;
  if (!cel) return true;
  return !POLA_EDYCJI.has(String(cel.tagName || '').toUpperCase()) && !cel.isContentEditable;
}

if (typeof document !== 'undefined') {
  const pola = /** @type {HTMLDetailsElement[]} */ ([...document.querySelectorAll('details.wybor-filtra')]);

  if (pola.length) {
    document.addEventListener('click', (e) => {
      for (const pole of pola) if (pole.open && !pole.contains(/** @type {Node} */ (e.target))) pole.open = false;
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const otwarte = pola.find((p) => p.open);
      if (!otwarte) return;
      otwarte.open = false;
      otwarte.querySelector('summary')?.focus();
      return;
    }
    if (e.defaultPrevented || !czyFokusSzukania(/** @type {any} */ (e))) return;
    const szukaj = /** @type {HTMLInputElement | null} */ (
      document.querySelector('.lista-zamowien input[type="search"]')
    );
    if (!szukaj) return;
    e.preventDefault();
    szukaj.focus();
  });
}
