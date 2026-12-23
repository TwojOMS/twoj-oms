// Oczekujący podjazd kuriera sam dopytuje o status: najwyżej cztery próby w rosnących odstępach,
// potem zostaje napis „czeka na potwierdzenie” (ręczne sprawdzenie nadal działa). Nic nie blokuje
// strony; aktualizacje DOM tylko przez textContent i createElement.

export const ODSTEPY_MS = [2000, 5000, 10000, 20000];
const TEKST_PO_LIMICIE = 'Wysłano do Allegro — czeka na potwierdzenie';

/**
 * @param {Document} dok
 * @param {{ pobierz?: typeof fetch, ustawCzas?: (fn: () => void, ms: number) => unknown }} [srodowisko]
 */
export function podlaczOdswiezanie(dok, { pobierz = globalThis.fetch?.bind(globalThis), ustawCzas = setTimeout } = {}) {
  for (const kontener of dok.querySelectorAll('[data-podjazd-odswiez]')) odswiezaj(kontener, dok, pobierz, ustawCzas);
}

function odswiezaj(kontener, dok, pobierz, ustawCzas) {
  const id = kontener.getAttribute('data-podjazd-odswiez');
  const tryb = kontener.getAttribute('data-podjazd-tryb');
  const stanEl = kontener.querySelector('[data-podjazd-stan]');
  const tekstEl = kontener.querySelector('[data-podjazd-tekst]');
  if (!id || !stanEl || !tekstEl) return;
  let wykonane = 0;

  const zakoncz = (tekst, klasa) => {
    stanEl.querySelector('.wir')?.remove();
    tekstEl.textContent = tekst;
    if (klasa) stanEl.classList.add(klasa);
  };
  const pokaz = (el, tekst) => {
    if (!el) return;
    el.textContent = tekst;
    el.hidden = false;
  };
  const pokazBlad = (opis) => {
    if (!opis) return;
    const miejsce = kontener.querySelector('[data-podjazd-blad]');
    if (miejsce) return pokaz(miejsce, opis);
    const el = dok.createElement('span');
    el.className = 'stan-zle';
    el.textContent = ` · ${opis}`;
    kontener.append(el);
  };
  const dopiszSzczegol = (lista, nazwa, wartosc) => {
    if (!lista || !wartosc) return;
    const dt = dok.createElement('dt');
    dt.textContent = nazwa;
    const dd = dok.createElement('dd');
    dd.textContent = String(wartosc);
    lista.append(dt, dd);
  };

  const zastosuj = (dane) => {
    if (dane?.stan === 'potwierdzony') {
      zakoncz('Potwierdzony', 'stan-ok');
      if (tryb === 'wynik') {
        if (dane.nazwaKuriera) pokaz(kontener.querySelector('[data-podjazd-kurier]'), `Odbierze: ${dane.nazwaKuriera}`);
        const lista = kontener.querySelector('[data-podjazd-szczegoly-lista]');
        dopiszSzczegol(lista, 'ID podjazdu', dane.pickupId);
        dopiszSzczegol(lista, 'ID u przewoźnika', dane.carrierPickupId);
      }
      for (const el of kontener.querySelectorAll('[data-podjazd-ponow]')) el.hidden = true;
    } else if (dane?.stan === 'odrzucony') {
      zakoncz('Odrzucony', 'stan-zle');
      pokazBlad(dane.bladOpis);
      for (const el of kontener.querySelectorAll('[data-podjazd-ponow]')) el.hidden = true;
    } else if (dane?.stan === 'nieznany') {
      zakoncz('Nieustalony');
      pokazBlad(dane.bladOpis);
    } else if (wykonane >= ODSTEPY_MS.length) {
      zakoncz(TEKST_PO_LIMICIE);
    } else {
      zaplanuj();
    }
  };

  const proba = async () => {
    // Ukryta karta nie odpytuje serwera; ta sama próba rusza po powrocie na kartę.
    if (dok.hidden) {
      dok.addEventListener('visibilitychange', proba, { once: true });
      return;
    }
    wykonane += 1;
    let dane = null;
    try {
      const odpowiedz = await pobierz(`/przesylki/podjazdy/${encodeURIComponent(id)}/stan`, {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      });
      if (odpowiedz.status === 200) dane = await odpowiedz.json();
    } catch {
      dane = null;
    }
    if (!dane) return zakoncz(TEKST_PO_LIMICIE);
    zastosuj(dane);
  };
  const zaplanuj = () => ustawCzas(proba, ODSTEPY_MS[wykonane]);
  zaplanuj();
}

if (typeof document !== 'undefined') podlaczOdswiezanie(document);
