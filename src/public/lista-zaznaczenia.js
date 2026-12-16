// Belka akcji masowych listy zamówień: licznik zaznaczonych, przygaszanie akcji przy pustym
// zaznaczeniu, pole „zaznacz wszystkie” w nagłówku tabeli. Bez tego skryptu belka działa jak
// zwykły formularz POST (wszystkie przyciski czynne, nagłówek ma odnośnik „zaznacz”).

/**
 * @param {{ zaznaczone: number, wszystkie: number, status?: string | null }} stan
 * @returns {{ licznik: string, aktywna: boolean, wylaczone: boolean, zastosujWylaczone: boolean,
 *   naglowek: 'zadne' | 'czesc' | 'wszystkie' }}
 */
export function stanBelki({ zaznaczone, wszystkie, status }) {
  const aktywna = zaznaczone > 0;
  return {
    licznik: aktywna ? `Zaznaczone: ${zaznaczone}` : 'Nic nie zaznaczono',
    aktywna,
    wylaczone: !aktywna,
    zastosujWylaczone: !aktywna || !status,
    naglowek: !aktywna ? 'zadne' : zaznaczone >= wszystkie ? 'wszystkie' : 'czesc',
  };
}

const AKCJE = ['status', 'scal', 'przesylki', 'faktury'];

/** @param {Document} dok */
export function podlaczBelke(dok) {
  const form = dok.querySelector('form.masowe');
  const belka = form?.querySelector('.belka-masowa');
  const licznik = form?.querySelector('.belka-licznik');
  if (!form || !belka || !licznik) return;

  const odznacz = /** @type {HTMLButtonElement | null} */ (form.querySelector('.belka-odznacz'));
  const status = /** @type {HTMLSelectElement | null} */ (form.querySelector('#masowy-status'));
  const zastosuj = /** @type {HTMLButtonElement | null} */ (form.querySelector('[data-belka-akcja="zastosuj"]'));
  const akcje = /** @type {HTMLButtonElement[]} */ (
    AKCJE.map((a) => form.querySelector(`[data-belka-akcja="${a}"]`)).filter(Boolean)
  );
  const wydruki = /** @type {HTMLElement | null} */ (form.querySelector('summary[data-belka-akcja="wydruki"]'));
  const naglowek = /** @type {HTMLInputElement | null} */ (form.querySelector('.zaznacz-wszystkie-pole'));
  const odnosnik = /** @type {HTMLElement | null} */ (form.querySelector('a.zaznacz-wszystkie'));

  /** @returns {HTMLInputElement[]} */
  const pola = () => [...form.querySelectorAll('input[type="checkbox"][name="id"]')];

  function odswiez() {
    const wszystkie = pola();
    const zaznaczone = wszystkie.filter((p) => p.checked);
    const s = stanBelki({ zaznaczone: zaznaczone.length, wszystkie: wszystkie.length, status: status?.value });
    licznik.textContent = s.licznik;
    licznik.hidden = false;
    if (odznacz) odznacz.hidden = !s.aktywna;
    belka.classList.toggle('belka-masowa--aktywna', s.aktywna);
    for (const a of akcje) a.disabled = s.wylaczone;
    if (zastosuj) zastosuj.disabled = s.zastosujWylaczone;
    if (wydruki) {
      if (s.wylaczone) wydruki.setAttribute('aria-disabled', 'true');
      else wydruki.removeAttribute('aria-disabled');
      wydruki.classList.toggle('wydruki--wylaczone', s.wylaczone);
      const menu = wydruki.parentElement;
      if (s.wylaczone && menu instanceof HTMLDetailsElement) menu.open = false;
    }
    for (const p of wszystkie) p.closest('tr')?.classList.toggle('wiersz--zaznaczony', p.checked);
    if (naglowek) {
      naglowek.checked = s.naglowek === 'wszystkie';
      naglowek.indeterminate = s.naglowek === 'czesc';
    }
  }

  function zaznaczWszystkie(/** @type {boolean} */ zaznacz) {
    for (const p of pola()) p.checked = zaznacz;
    odswiez();
  }

  if (naglowek) {
    if (odnosnik) odnosnik.hidden = true;
    naglowek.hidden = false;
    naglowek.addEventListener('change', () => zaznaczWszystkie(naglowek.checked));
  }
  odznacz?.addEventListener('click', () => {
    zaznaczWszystkie(false);
    naglowek?.focus();
  });
  wydruki?.addEventListener('click', (e) => {
    if (wydruki.getAttribute('aria-disabled') === 'true') e.preventDefault();
  });
  form.addEventListener('change', (e) => {
    if (e.target !== naglowek) odswiez();
  });
  // Przeglądarka przy powrocie wstecz odtwarza zaznaczenia pól po załadowaniu skryptu.
  globalThis.addEventListener?.('pageshow', odswiez);
  odswiez();
}

if (typeof document !== 'undefined') podlaczBelke(document);
