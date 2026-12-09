// Okno „Podgląd na Allegro” w edytorze opisu (karta i szablon). Sekcje bierze ze stanu edytora
// (`root.sekcjeOpisu()` z opis-edytor.js), więc widać też niezapisane zmiany. Niczego nie zapisuje:
// pyta trasę podglądu i wstawia zwrócony fragment HTML do ramki okna.

/** Ostatni produkt wybrany w podglądzie szablonu: `{ id, nazwa }` karty, bez danych osób. */
export const KLUCZ_PRODUKTU = 'oms.podglad-opisu.produkt';

function czytajProdukt(magazyn) {
  try {
    const dane = JSON.parse(magazyn()?.getItem(KLUCZ_PRODUKTU) ?? 'null');
    const id = Number(dane?.id);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    return { id, nazwa: typeof dane.nazwa === 'string' ? dane.nazwa : '' };
  } catch {
    return null; // Przeglądarka bez dostępu do pamięci albo zły wpis — po prostu bez produktu.
  }
}

function zapiszProdukt(magazyn, produkt) {
  try {
    magazyn()?.setItem(KLUCZ_PRODUKTU, JSON.stringify(produkt));
  } catch {
    // Pamięć niedostępna lub pełna — następne otwarcie zacznie bez produktu.
  }
}

/** Dodatnie id karty z atrybutu albo null. */
function idZAtrybutu(el) {
  const id = Number(el?.getAttribute('data-opa-karta'));
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * @param {Element} root `[data-opis-edytor]` z przyciskiem `[data-opa-otworz]` i oknem `[data-opa-okno]` albo
 *   `[data-podglad-ofert]` (ekran wystawiania): przycisk przy każdej karcie (`data-opa-karta`), jedno okno
 *   z kontem wystawiania (`data-opa-konto-oferty`) — opis bierze trasa z karty, nie z edytora.
 * @param {{ pobierz?: typeof fetch, magazyn?: () => Storage | undefined }} [opcje]
 */
export function podlaczPodglad(root, { pobierz = globalThis.fetch, magazyn = () => globalThis.localStorage } = {}) {
  const przyciski = [...root.querySelectorAll('[data-opa-otworz]')];
  const okno = root.querySelector('[data-opa-okno]');
  const ramka = okno?.querySelector('[data-opa-ramka]');
  if (!przyciski.length || !okno || !ramka) return;
  // Przycisk, który otworzył okno — dostaje fokus po zamknięciu.
  let przycisk = przyciski[0];
  // Krótki stan w `role="status"`: czytnik słyszy „Ładuję podgląd…” i wynik, a nie całą treść ramki.
  const stan = okno.querySelector('[data-opa-stan]');
  const ustawStan = (tekst) => {
    if (stan) stan.textContent = tekst;
  };
  const rodzajOkna = okno.getAttribute('data-opa-rodzaj');
  const rodzaj = rodzajOkna === 'szablon' || rodzajOkna === 'oferta' ? rodzajOkna : 'karta';
  const adres = okno.getAttribute('data-opa-adres') ?? '/magazyn/oferty/podglad-opisu';
  const produkt = rodzaj === 'szablon' ? okno.querySelector('[data-wybor-karty]') : null;
  const pole = produkt?.querySelector('[role="combobox"]');
  const poleId = produkt?.querySelector('input[type="hidden"]');

  let kartaId = rodzaj === 'karta' ? idZAtrybutu(okno) : null;
  let konto = rodzaj === 'oferta' ? okno.getAttribute('data-opa-konto-oferty') || null : null;
  let kontroler = null;

  function komunikat(tekst) {
    const p = root.ownerDocument.createElement('p');
    p.className = 'opa-okno-komunikat';
    p.textContent = tekst;
    ramka.replaceChildren(p);
    ustawStan(tekst);
  }

  async function zapytaj({ fokusNaKonto = false } = {}) {
    // Oferta: opis z karty (ten sam, który pójdzie na Allegro), więc bez sekcji edytora.
    const sekcje = rodzaj === 'oferta' ? undefined : typeof root.sekcjeOpisu === 'function' ? root.sekcjeOpisu() : null;
    if (rodzaj !== 'oferta' && !Array.isArray(sekcje)) {
      komunikat('Edytor opisu nie jest gotowy — odśwież stronę.');
      return;
    }
    kontroler?.abort();
    const moj = new AbortController();
    kontroler = moj;
    ramka.setAttribute('aria-busy', 'true');
    ustawStan('Ładuję podgląd…');
    try {
      const odpowiedz = await pobierz(adres, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'text/html' },
        body: JSON.stringify({ rodzaj, kartaId, konto, sekcje }),
        signal: moj.signal,
      });
      const html = await odpowiedz.text();
      if (kontroler !== moj) return;
      // 400 też niesie fragment (z opisem błędu); inne kody — krótki komunikat.
      if (odpowiedz.ok || odpowiedz.status === 400) {
        ramka.innerHTML = html;
        ustawStan(odpowiedz.ok ? 'Podgląd gotowy.' : 'Nie da się pokazać podglądu — powód jest w oknie.');
        if (fokusNaKonto) ramka.querySelector('[data-opa-konto]')?.focus();
      } else
        komunikat(
          odpowiedz.status === 403
            ? 'Nie masz dostępu do podglądu oferty.'
            : `Nie udało się przygotować podglądu (błąd ${odpowiedz.status}).`,
        );
    } catch {
      if (kontroler === moj) komunikat('Brak połączenia z panelem — podgląd nie został pobrany.');
    } finally {
      if (kontroler === moj) {
        kontroler = null;
        ramka.removeAttribute('aria-busy');
      }
    }
  }

  for (const b of przyciski) b.addEventListener('click', () => otworz(b));

  function otworz(b) {
    przycisk = b;
    if (rodzaj === 'oferta') kartaId = idZAtrybutu(b);
    if (produkt && kartaId === null) {
      const zapamietany = czytajProdukt(magazyn);
      if (zapamietany) {
        kartaId = zapamietany.id;
        if (pole) pole.value = zapamietany.nazwa;
        if (poleId) poleId.value = String(zapamietany.id);
      }
    }
    if (!okno.open) okno.showModal();
    zapytaj();
  }

  okno.querySelector('[data-opa-zamknij]')?.addEventListener('click', () => okno.close());

  // Esc i „Zamknij”: przerwane zapytanie, pusta ramka i stan, fokus z powrotem na przycisku.
  okno.addEventListener('close', () => {
    kontroler?.abort();
    kontroler = null;
    ramka.removeAttribute('aria-busy');
    ramka.replaceChildren();
    ustawStan('');
    przycisk.focus();
  });

  const przelaczniki = [...okno.querySelectorAll('[data-opa-przelacz]')];
  for (const b of przelaczniki)
    b.addEventListener('click', () => {
      const widok = b.getAttribute('data-opa-przelacz') === 'telefon' ? 'telefon' : 'komputer';
      ramka.setAttribute('data-opa-widok', widok);
      for (const inny of przelaczniki)
        inny.setAttribute('aria-pressed', String(inny.getAttribute('data-opa-przelacz') === widok));
    });

  ramka.addEventListener('change', (zdarzenie) => {
    if (!zdarzenie.target?.matches?.('[data-opa-konto]')) return;
    konto = zdarzenie.target.value || null;
    zapytaj({ fokusNaKonto: true });
  });

  if (produkt && poleId) {
    // wybor-karty.js wpisuje id do ukrytego pola po kliknięciu podpowiedzi albo Enterze; jego słuchacze
    // na polu i liście działają przed tymi na kontenerze, więc tu id jest już ustawione.
    const poWyborze = () => {
      const id = Number(poleId.value);
      if (!Number.isSafeInteger(id) || id <= 0 || id === kartaId) return;
      kartaId = id;
      zapiszProdukt(magazyn, { id, nazwa: pole?.value ?? '' });
      zapytaj();
    };
    produkt.addEventListener('click', poWyborze);
    produkt.addEventListener('keydown', (zdarzenie) => {
      if (zdarzenie.key !== 'Enter') return;
      zdarzenie.preventDefault(); // Okno stoi w formularzu edytora — Enter nie może go wysłać.
      poWyborze();
    });
  }
}

if (typeof document !== 'undefined') {
  for (const root of document.querySelectorAll('[data-opis-edytor], [data-podglad-ofert]')) podlaczPodglad(root);
}
