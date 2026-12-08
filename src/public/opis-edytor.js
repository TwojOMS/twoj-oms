// Wizualny edytor opisu oferty (jak w Allegro): sekcje w 5 układach (także obok siebie), pasek formatowania
// pod polem tekstu, zdjęcia z galerii karty i wstawianie szablonów. Progresywne ulepszenie formularza serwerowego
// (_karta-opis-edytor.ejs): bez JS działa formularz z polami `opis_liczba`, `s0_liczba`…, a ten skrypt chowa go,
// wyłącza jego pola i wysyła cały opis jednym polem `opis_sekcje_json` w tym samym formacie
// (`{ sekcje: [{ elementy: [{ typ: 'tekst', html } | { typ: 'zdjecie', adres }] }] }`).
//
// Sanitacja tutaj jest wygodą (czysty podgląd i wklejanie) — granicą jest serwer (opis.js), który sanituje
// i waliduje każdy zapis. Czyste funkcje są eksportowane, żeby testować je bez przeglądarki.

/** Pięć układów sekcji Allegro; klucz to typy elementów od lewej. */
export const UKLADY = ['tekst', 'zdjecie', 'zdjecie+tekst', 'tekst+zdjecie', 'zdjecie+zdjecie'];

// ——— Sanitacja do h1, h2, p, b, ul, ol, li bez atrybutów ———————————————————————————————

/** Elementy wycinane razem z treścią (kod, style, osadzenia, kontrolki). */
const WYCINANE = new Set([
  'script',
  'style',
  'iframe',
  'noscript',
  'textarea',
  'template',
  'svg',
  'math',
  'object',
  'video',
  'audio',
  'canvas',
  'select',
  'button',
  'title',
  'head',
  'xml',
]);
/** Elementy blokowe, które poza listą kończą akapit. */
const BLOKI = new Set(
  'p div section article header footer main aside nav address blockquote pre figure figcaption table thead tbody tfoot tr td th dl dt dd hr'.split(
    ' ',
  ),
);
const ENCJE = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  bull: '•',
  laquo: '«',
  raquo: '»',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  euro: '€',
  copy: '©',
  reg: '®',
  trade: '™',
  times: '×',
  deg: '°',
};

const zakoduj = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function dekoduj(t) {
  return t.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (calosc, kod) => {
    if (kod[0] !== '#') return ENCJE[kod.toLowerCase()] ?? calosc;
    const n = kod[1] === 'x' || kod[1] === 'X' ? parseInt(kod.slice(2), 16) : Number(kod.slice(1));
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
  });
}

/** Tokeny HTML: `{ tekst }` albo `{ tag, zamkniecie }`. Komentarze i deklaracje odpadają. */
function* tokeny(html) {
  const male = html.toLowerCase();
  let i = 0;
  while (i < html.length) {
    if (html.startsWith('<!--', i)) {
      const k = html.indexOf('-->', i + 4);
      i = k === -1 ? html.length : k + 3;
      continue;
    }
    if (html[i] === '<' && /[!?]/.test(html[i + 1] ?? '')) {
      const k = html.indexOf('>', i);
      i = k === -1 ? html.length : k + 1;
      continue;
    }
    if (html[i] === '<' && /[a-z/]/i.test(html[i + 1] ?? '')) {
      let j = i + 1;
      let cytat = '';
      for (; j < html.length; j++) {
        const z = html[j];
        if (cytat) {
          if (z === cytat) cytat = '';
        } else if (z === '"' || z === "'") cytat = z;
        else if (z === '>') break;
      }
      const m = /^<(\/?)([a-z][a-z0-9:-]*)/i.exec(html.slice(i, j + 1));
      i = j + 1;
      if (!m) continue;
      const tag = m[2].toLowerCase();
      const zamkniecie = m[1] === '/';
      if (!zamkniecie && WYCINANE.has(tag) && html[j - 1] !== '/') {
        const k = male.indexOf(`</${tag}`, i);
        const koniec = k === -1 ? -1 : html.indexOf('>', k);
        i = koniec === -1 ? html.length : koniec + 1;
        continue;
      }
      yield { tag, zamkniecie };
      continue;
    }
    const k = html.indexOf('<', i + 1);
    const koniec = k === -1 ? html.length : k;
    yield { tekst: html.slice(i, koniec) };
    i = koniec;
  }
}

/** Fragmenty tekstu bloku → HTML z `<b>`; białe znaki zwinięte, pusty blok = ''. */
function fragmentyDoHtml(fragmenty) {
  const czesci = [];
  for (const f of fragmenty) {
    let t = f.t.replace(/[\s ]+/g, ' ');
    if (!t) continue;
    const poprzednia = czesci.at(-1);
    if ((!poprzednia || poprzednia.t.endsWith(' ')) && t.startsWith(' ')) t = t.slice(1);
    if (!t) continue;
    const b = f.b && t.trim() !== '';
    if (poprzednia && poprzednia.b === b) poprzednia.t += t;
    else czesci.push({ b, t });
  }
  while (czesci.length && !czesci.at(-1).t.trimEnd()) czesci.pop();
  if (!czesci.length) return '';
  const ostatnia = czesci.at(-1);
  ostatnia.t = ostatnia.t.trimEnd();
  return czesci.map((c) => (c.b ? `<b>${zakoduj(c.t)}</b>` : zakoduj(c.t))).join('');
}

/**
 * Dowolny HTML (pole edytora, schowek z Worda, strona WWW) → wyłącznie h1, h2, p, b, ul, ol, li bez atrybutów,
 * w strukturze, którą przyjmuje serwer: akapity i nagłówki z tekstem i `<b>`, listy z pozycjami.
 * `strong` → `b`, `h3`–`h6` → `h2`, `div`/`br` → nowy akapit, reszta znaczników znika (tekst zostaje),
 * skrypty, style, osadzenia i komentarze znikają z treścią.
 * @param {string} html
 */
export function oczyscHtml(html) {
  if (typeof html !== 'string' || !html) return '';
  /** @type {({ tag: 'p' | 'h1' | 'h2', fragmenty: { b: boolean, t: string }[] } | { tag: 'ul' | 'ol', pozycje: { fragmenty: { b: boolean, t: string }[] }[] })[]} */
  const bloki = [];
  let blok = null;
  let lista = null;
  let glebokoscListy = 0;
  let naglowek = null;
  let pogrubienie = 0;
  const zamknij = () => {
    blok = null;
  };
  const dodajTekst = (t) => {
    if (!t) return;
    if (!blok) {
      if (!t.trim()) return;
      blok = { tag: naglowek ?? 'p', fragmenty: [] };
      if (lista) lista.pozycje.push(blok);
      else bloki.push(blok);
    }
    blok.fragmenty.push({ b: pogrubienie > 0, t });
  };
  for (const t of tokeny(html)) {
    if ('tekst' in t) {
      dodajTekst(dekoduj(t.tekst));
      continue;
    }
    const { tag, zamkniecie } = t;
    if (tag === 'b' || tag === 'strong') pogrubienie = Math.max(0, pogrubienie + (zamkniecie ? -1 : 1));
    else if (tag === 'br') {
      if (lista && blok) dodajTekst(' ');
      else if (!lista) zamknij();
    } else if (/^h[1-6]$/.test(tag)) {
      if (lista) continue;
      zamknij();
      naglowek = zamkniecie ? null : tag === 'h1' ? 'h1' : 'h2';
    } else if (tag === 'ul' || tag === 'ol') {
      zamknij();
      if (zamkniecie) {
        glebokoscListy = Math.max(0, glebokoscListy - 1);
        if (!glebokoscListy) lista = null;
      } else {
        if (!lista) {
          lista = { tag, pozycje: [] };
          bloki.push(lista);
        }
        glebokoscListy++;
      }
    } else if (tag === 'li') {
      zamknij();
      if (lista && !zamkniecie) {
        blok = { tag: 'li', fragmenty: [] };
        lista.pozycje.push(blok);
      }
    } else if (BLOKI.has(tag) && !lista) zamknij();
  }
  return bloki
    .map((b) => {
      if ('pozycje' in b) {
        const pozycje = b.pozycje.map((p) => fragmentyDoHtml(p.fragmenty)).filter(Boolean);
        return pozycje.length ? `<${b.tag}>${pozycje.map((p) => `<li>${p}</li>`).join('')}</${b.tag}>` : '';
      }
      const srodek = fragmentyDoHtml(b.fragmenty);
      return srodek ? `<${b.tag}>${srodek}</${b.tag}>` : '';
    })
    .join('');
}

/** Czysty tekst ze schowka → akapity (każda niepusta linia osobno), znaki HTML zakodowane. */
export function tekstNaHtml(tekst) {
  return String(tekst ?? '')
    .split(/\r?\n|\r/)
    .map((linia) => linia.replace(/[\s ]+/g, ' ').trim())
    .filter(Boolean)
    .map((linia) => `<p>${zakoduj(linia)}</p>`)
    .join('');
}

// ——— Sekcje, układy, serializacja ————————————————————————————————————————————————————

/** Układ sekcji z typów elementów, np. `tekst+zdjecie`; nietypowy (np. `tekst+tekst`) nie ma ikony. */
export function ukladSekcji(sekcja) {
  const typy = (sekcja?.elementy ?? []).map((e) => (e?.typ === 'zdjecie' ? 'zdjecie' : 'tekst'));
  return typy.length ? typy.join('+') : 'tekst';
}

/**
 * Nowy układ sekcji bez utraty treści: teksty trafiają do slotu tekstu (kilka — sklejone), zdjęcia po kolei do
 * slotów zdjęć; to, na co w nowym układzie nie ma miejsca, czeka w `schowek` (poza zapisem) i wraca przy
 * następnej zmianie układu. Brak zdjęcia = pusty slot `''`. Nie mutuje wejścia.
 */
export function zmienUklad(sekcja, uklad) {
  const elementy = Array.isArray(sekcja?.elementy) ? sekcja.elementy : [];
  if (!UKLADY.includes(uklad)) return { ...sekcja, elementy: elementy.map((e) => ({ ...e })) };
  let teksty = [
    ...elementy.filter((e) => e?.typ !== 'zdjecie').map((e) => String(e?.html ?? '')),
    ...(sekcja?.schowek?.teksty ?? []),
  ].filter((h) => h.trim() !== '');
  const zdjecia = [
    ...elementy.filter((e) => e?.typ === 'zdjecie').map((e) => String(e?.adres ?? '')),
    ...(sekcja?.schowek?.zdjecia ?? []),
  ].filter((a) => a !== '');
  const nowe = uklad.split('+').map((typ) => {
    if (typ === 'zdjecie') return { typ: 'zdjecie', adres: zdjecia.shift() ?? '' };
    const html = teksty.join('');
    teksty = [];
    return { typ: 'tekst', html };
  });
  const wynik = { elementy: nowe };
  if (teksty.length || zdjecia.length) wynik.schowek = { teksty, zdjecia };
  return wynik;
}

/**
 * Sekcje edytora → wartość pola `opis_sekcje_json`. Tekst przechodzi sanitację, `schowek` odpada.
 * Na karcie pusty slot zdjęcia odpada (serwer przyjmuje tylko zdjęcia z galerii), w szablonie zostaje (`""`).
 * Sekcja bez elementów odpada.
 */
export function serializujOpis(sekcje, { trybSzablonu = false } = {}) {
  return JSON.stringify({
    sekcje: (Array.isArray(sekcje) ? sekcje : [])
      .map((s) => ({
        elementy: (s?.elementy ?? [])
          .filter((e) => trybSzablonu || e?.typ !== 'zdjecie' || e.adres)
          .map((e) =>
            e?.typ === 'zdjecie'
              ? { typ: 'zdjecie', adres: String(e.adres ?? '') }
              : { typ: 'tekst', html: oczyscHtml(e?.html ?? '') },
          ),
      }))
      .filter((s) => s.elementy.length > 0),
  });
}

const kopiaSekcji = (s) => ({ elementy: (s?.elementy ?? []).map((e) => ({ ...e })) });

/** Szablon na karcie: `dodaj` — sekcje szablonu za obecnymi, `zastap` — zamiast nich. Zwraca nowe kopie. */
export function wstawSekcjeSzablonu(obecne, szablonowe, tryb) {
  const nowe = (szablonowe ?? []).map(kopiaSekcji);
  return tryb === 'zastap' ? nowe : [...(obecne ?? []).map((s) => ({ ...s })), ...nowe];
}

/** Opis bez żadnej treści (pusty tekst i puste sloty się nie liczą). */
export function pustyOpis(sekcje) {
  return !(sekcje ?? []).some((s) =>
    (s?.elementy ?? []).some((e) => (e?.typ === 'zdjecie' ? Boolean(e.adres) : oczyscHtml(e?.html ?? '') !== '')),
  );
}

// ——— Historia Cofnij / Ponów (własny stos, nie `execCommand('undo')`) ——————————————————————

const MAKS_HISTORII = 100;

export function nowaHistoria(stan) {
  return { stany: [stan], pozycja: 0 };
}

/** Nowy stan za bieżącym (kasuje „Ponów”); `scal` zastępuje ostatni wpis (ciągłe pisanie = jeden krok). */
export function zapamietaj(historia, stan, { scal = false } = {}) {
  if (historia.stany[historia.pozycja] === stan) return historia;
  const stany = historia.stany.slice(0, historia.pozycja + 1);
  if (scal && stany.length > 1) stany[stany.length - 1] = stan;
  else stany.push(stan);
  while (stany.length > MAKS_HISTORII) stany.shift();
  return { stany, pozycja: stany.length - 1 };
}

/** `{ historia, stan }`; `stan === null`, gdy nie ma czego cofnąć. */
export function cofnij(historia) {
  if (historia.pozycja === 0) return { historia, stan: null };
  const pozycja = historia.pozycja - 1;
  return { historia: { ...historia, pozycja }, stan: historia.stany[pozycja] };
}

export function ponow(historia) {
  if (historia.pozycja >= historia.stany.length - 1) return { historia, stan: null };
  const pozycja = historia.pozycja + 1;
  return { historia: { ...historia, pozycja }, stan: historia.stany[pozycja] };
}

// ——— Fokus po przebudowie listy sekcji (WCAG 2.4.3) ————————————————————————————————————

/**
 * Gdzie postawić fokus po akcji na sekcji, skoro lista rysuje się od nowa: odpowiednik klikniętego przycisku
 * w sekcji na jej nowym miejscu. Wyłączony przycisk nie przyjmie fokusu, więc na krańcu „w górę” ↔ „w dół”;
 * po usunięciu — sekcja, która weszła na to miejsce (albo poprzednia), a bez sekcji — „+ Dodaj sekcję”.
 * @param {string} akcja `uklad:<układ>`, `gora`, `dol`, `duplikuj`, `usun` albo `zdjecie:<element>`
 * @param {number} s indeks sekcji przed akcją
 * @param {number} liczba liczba sekcji po akcji
 * @returns {{ sekcja: number, cel: string } | { cel: 'dodaj' }}
 */
export function celFokusu(akcja, s, liczba) {
  if (akcja === 'usun') return liczba ? { sekcja: Math.min(s, liczba - 1), cel: 'usun' } : { cel: 'dodaj' };
  if (akcja === 'duplikuj') return { sekcja: s + 1, cel: 'duplikuj' };
  if (akcja === 'gora') return { sekcja: s - 1, cel: s - 1 === 0 ? 'dol' : 'gora' };
  if (akcja === 'dol') return { sekcja: s + 1, cel: s + 1 === liczba - 1 ? 'gora' : 'dol' };
  return { sekcja: s, cel: akcja };
}

// ——— Interfejs w przeglądarce ————————————————————————————————————————————————————————

const SVG = (wnetrze, w = 20, h = 20) =>
  `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true" focusable="false">${wnetrze}</svg>`;
const KRESKA = 'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';
const IKONY_UKLADOW = {
  tekst: { etykieta: 'Układ: tekst', svg: SVG(`<path ${KRESKA} d="M3 4h18M3 8h18M3 12h18M3 16h12"/>`, 24) },
  zdjecie: {
    etykieta: 'Układ: zdjęcie',
    svg: SVG(
      `<rect ${KRESKA} x="3" y="2.5" width="18" height="15" rx="2"/><circle cx="8.5" cy="7.5" r="1.5" fill="currentColor"/><path ${KRESKA} d="M4 15l5-4.5 3.5 3 3-2.5L20 15"/>`,
      24,
    ),
  },
  'zdjecie+tekst': {
    etykieta: 'Układ: zdjęcie po lewej, tekst po prawej',
    svg: SVG(
      `<rect ${KRESKA} x="2" y="3" width="9" height="14" rx="1.5"/><path ${KRESKA} d="M3.5 14l2.5-2.5 2 1.8 1.5-1.3M14 5h8M14 9h8M14 13h8M14 16.5h5.5"/>`,
      24,
    ),
  },
  'tekst+zdjecie': {
    etykieta: 'Układ: tekst po lewej, zdjęcie po prawej',
    svg: SVG(
      `<path ${KRESKA} d="M2 5h8M2 9h8M2 13h8M2 16.5h5.5"/><rect ${KRESKA} x="13" y="3" width="9" height="14" rx="1.5"/><path ${KRESKA} d="M14.5 14l2.5-2.5 2 1.8 1.5-1.3"/>`,
      24,
    ),
  },
  'zdjecie+zdjecie': {
    etykieta: 'Układ: dwa zdjęcia obok siebie',
    svg: SVG(
      `<rect ${KRESKA} x="2" y="3" width="9" height="14" rx="1.5"/><rect ${KRESKA} x="13" y="3" width="9" height="14" rx="1.5"/><path ${KRESKA} d="M3.5 14l2.5-2.5 3.5 2.5M14.5 14l2.5-2.5 3.5 2.5"/>`,
      24,
    ),
  },
};
const IKONY = {
  usun: SVG(
    `<path ${KRESKA} d="M3.5 5.5h13M8 8.5v5.5M12 8.5v5.5M5 5.5l.8 10a1.5 1.5 0 0 0 1.5 1.4h5.4a1.5 1.5 0 0 0 1.5-1.4l.8-10M7.5 5.5v-2h5v2"/>`,
  ),
  duplikuj: SVG(
    `<rect ${KRESKA} x="7" y="7" width="9" height="9" rx="1.5"/><path ${KRESKA} d="M13 7V5.5A1.5 1.5 0 0 0 11.5 4h-6A1.5 1.5 0 0 0 4 5.5v6A1.5 1.5 0 0 0 5.5 13H7"/>`,
  ),
  gora: SVG(`<path ${KRESKA} d="M10 15.5V4.5M5.5 9L10 4.5 14.5 9"/>`),
  dol: SVG(`<path ${KRESKA} d="M10 4.5v11M5.5 11L10 15.5 14.5 11"/>`),
  cofnij: SVG(`<path ${KRESKA} d="M7.5 6.5L4 10l3.5 3.5M4.5 10H12a3.5 3.5 0 1 1 0 7h-2"/>`),
  ponow: SVG(`<path ${KRESKA} d="M12.5 6.5L16 10l-3.5 3.5M15.5 10H8a3.5 3.5 0 1 0 0 7h2"/>`),
  ul: SVG(
    `<circle cx="4" cy="5.5" r="1.2" fill="currentColor"/><circle cx="4" cy="10" r="1.2" fill="currentColor"/><circle cx="4" cy="14.5" r="1.2" fill="currentColor"/><path ${KRESKA} d="M8 5.5h9M8 10h9M8 14.5h9"/>`,
  ),
  ol: SVG(
    `<path ${KRESKA} d="M3 4.5l1.2-.8v3.6M2.8 9.6c.3-.6 1.9-.7 1.9.3 0 .8-1.9 1.4-1.9 2.2h2M2.8 13.9h1.9l-1 1.1c1 0 1.2.5 1.1 1-.1.8-1.5.9-2 .3M8 5.5h9M8 10h9M8 14.5h9"/>`,
  ),
};

/** Element z klasą, atrybutami i dziećmi (tekst przez textContent — nigdy innerHTML z danych). */
function el(tag, atrybuty = {}, ...dzieci) {
  const w = document.createElement(tag);
  for (const [k, v] of Object.entries(atrybuty)) {
    if (v === false || v == null) continue;
    if (k === 'tekst') w.textContent = v;
    else if (k === 'ikona') w.innerHTML = v;
    else w.setAttribute(k, v === true ? '' : String(v));
  }
  w.append(...dzieci.filter(Boolean));
  return w;
}

function przycisk(klasa, etykieta, ikona, akcja) {
  const b = el('button', { type: 'button', class: klasa, 'aria-label': etykieta, title: etykieta, ikona });
  b.addEventListener('click', akcja);
  return b;
}

/** Kursor na koniec pola (po Cofnij/Ponów i wklejeniu). */
function kursorNaKoniec(pole) {
  const zakres = document.createRange();
  zakres.selectNodeContents(pole);
  zakres.collapse(false);
  const zaznaczenie = window.getSelection();
  zaznaczenie?.removeAllRanges();
  zaznaczenie?.addRange(zakres);
}

function uruchomEdytor(root) {
  const form = root.closest('form');
  const wizualny = root.querySelector('[data-opis-wizualny]');
  const lista = root.querySelector('[data-opis-lista]');
  const status = root.querySelector('[data-opis-status]');
  const serwerowy = form?.querySelector('[data-opis-serwerowy]');
  let dane;
  try {
    dane = JSON.parse(root.querySelector('[data-opis-dane]')?.textContent ?? '');
  } catch {
    return; // Bez danych zostaje formularz serwerowy.
  }
  if (!form || !wizualny || !lista) return;
  const trybSzablonu = dane.trybSzablonu === true;
  const zdjecia = Array.isArray(dane.zdjecia) ? dane.zdjecia : [];
  const szablony = Array.isArray(dane.szablony) ? dane.szablony : [];
  const poczatkowe = (Array.isArray(dane.sekcje) ? dane.sekcje : []).map((s) => ({
    elementy: (s?.elementy ?? []).map((e) =>
      e?.typ === 'zdjecie'
        ? { typ: 'zdjecie', adres: String(e.adres ?? '') }
        : { typ: 'tekst', html: oczyscHtml(e?.html ?? '') },
    ),
  }));
  let sekcje = poczatkowe.map(kopiaSekcji);
  let cofniecieWstawienia = null;

  // Formularz serwerowy znika i nie wysyła pól; opis idzie jednym polem JSON.
  if (serwerowy) {
    serwerowy.hidden = true;
    for (const p of serwerowy.querySelectorAll('input, select, textarea, button')) p.disabled = true;
  }
  const poleJson = el('input', { type: 'hidden', name: 'opis_sekcje_json' });
  root.append(poleJson);
  wizualny.hidden = false;

  const pokazStatus = (tekst, cofnijAkcja = null) => {
    if (!status) return;
    status.replaceChildren(tekst);
    if (cofnijAkcja) {
      const b = el('button', { type: 'button', class: 'btn btn--maly', tekst: 'Cofnij' });
      b.addEventListener('click', cofnijAkcja);
      status.append(' ', b);
    }
  };

  /** Treść pól tekstowych z DOM do stanu (przed każdą zmianą struktury i przed wysłaniem). */
  function zbierz() {
    for (const pole of lista.querySelectorAll('[data-oe-pole]')) {
      const [s, e] = pole.dataset.oePole.split(':').map(Number);
      const element = sekcje[s]?.elementy[e];
      if (element?.typ === 'tekst') element.html = oczyscHtml(pole.innerHTML);
    }
  }
  /** Zmiana struktury; `akcja` i `s` mówią, gdzie po przerysowaniu postawić fokus (celFokusu). */
  const zmien = (fn, akcja = null, s = 0) => {
    zbierz();
    fn();
    renderuj();
    if (akcja) ustawFokus(celFokusu(akcja, s, sekcje.length));
  };
  const FOKUSOWALNE = 'button:not(:disabled), select:not(:disabled), [contenteditable="true"]';
  function ustawFokus(cel) {
    const sekcja = 'sekcja' in cel ? lista.querySelectorAll(':scope > .oe-sekcja')[cel.sekcja] : null;
    const kandydaci = sekcja
      ? [sekcja.querySelector(`[data-oe-fokus="${cel.cel}"]`), sekcja]
      : [root.querySelector('[data-oe-dodaj]')];
    for (const k of kandydaci) {
      const cos = k?.matches(FOKUSOWALNE) ? k : k?.querySelector(FOKUSOWALNE);
      if (cos) {
        cos.focus();
        return;
      }
    }
  }

  function poleTekstu(s, e, element) {
    const pole = el('div', {
      class: 'oe-tekst-pole',
      contenteditable: 'true',
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-label': `Tekst sekcji ${s + 1}`,
      'data-oe-pole': `${s}:${e}`,
      'data-placeholder': 'Wpisz tekst tej sekcji…',
    });
    pole.innerHTML = oczyscHtml(element.html) || '<p><br></p>';
    let historia = nowaHistoria(pole.innerHTML);
    let ostatniWpis = 0;
    const zapiszKrok = (scal = false) => {
      historia = zapamietaj(historia, pole.innerHTML, { scal });
      odswiez();
    };
    const przywroc = (wynik) => {
      if (wynik.stan === null) return;
      historia = wynik.historia;
      pole.innerHTML = wynik.stan;
      pole.focus();
      kursorNaKoniec(pole);
      odswiez();
    };
    const polecenie = (nazwa, wartosc = null) => {
      pole.focus();
      document.execCommand(nazwa, false, wartosc);
      zapiszKrok();
    };

    pole.addEventListener('input', (ev) => {
      const pisanie = ev.inputType === 'insertText' || ev.inputType === 'deleteContentBackward';
      const teraz = Date.now();
      zapiszKrok(pisanie && teraz - ostatniWpis < 1000);
      ostatniWpis = pisanie ? teraz : 0;
    });
    pole.addEventListener('keydown', (ev) => {
      if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
      const klawisz = ev.key.toLowerCase();
      if (klawisz === 'z' && !ev.shiftKey) {
        ev.preventDefault();
        przywroc(cofnij(historia));
      } else if (klawisz === 'y' || (klawisz === 'z' && ev.shiftKey)) {
        ev.preventDefault();
        przywroc(ponow(historia));
      }
    });
    // Wklejanie: tylko dozwolone znaczniki albo czysty tekst — nigdy style, klasy, span, div, img ani skrypty z Worda.
    pole.addEventListener('paste', (ev) => {
      ev.preventDefault();
      const schowek = ev.clipboardData;
      const html = schowek?.getData('text/html') ? oczyscHtml(schowek.getData('text/html')) : '';
      const czysty = html || tekstNaHtml(schowek?.getData('text/plain') ?? '');
      if (!czysty) return;
      const zaznaczenie = window.getSelection();
      if (!zaznaczenie?.rangeCount || !pole.contains(zaznaczenie.anchorNode)) {
        pole.focus();
        kursorNaKoniec(pole);
      }
      const zakres = window.getSelection().getRangeAt(0);
      zakres.deleteContents();
      const fragment = zakres.createContextualFragment(czysty);
      const ostatni = fragment.lastChild;
      zakres.insertNode(fragment);
      if (ostatni) {
        zakres.setStartAfter(ostatni);
        zakres.collapse(true);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(zakres);
      }
      zapiszKrok();
    });

    const btnCofnij = przycisk('oe-tb-btn', 'Cofnij (Ctrl+Z)', IKONY.cofnij, () => przywroc(cofnij(historia)));
    const btnPonow = przycisk('oe-tb-btn', 'Ponów (Ctrl+Y)', IKONY.ponow, () => przywroc(ponow(historia)));
    const styl = el(
      'select',
      { class: 'oe-tb-select', id: `oe-styl-${s}-${e}`, 'aria-label': 'Styl tekstu', title: 'Styl tekstu' },
      el('option', { value: 'p', tekst: 'Zwykły tekst' }),
      el('option', { value: 'h1', tekst: 'Nagłówek 1' }),
      el('option', { value: 'h2', tekst: 'Nagłówek 2' }),
    );
    styl.addEventListener('change', () => polecenie('formatBlock', `<${styl.value}>`));
    const btnB = przycisk('oe-tb-btn oe-tb-bold', 'Pogrubienie (Ctrl+B)', '<b aria-hidden="true">B</b>', () =>
      polecenie('bold'),
    );
    const btnUl = przycisk('oe-tb-btn', 'Lista punktowana', IKONY.ul, () => polecenie('insertUnorderedList'));
    const btnOl = przycisk('oe-tb-btn', 'Lista numerowana', IKONY.ol, () => polecenie('insertOrderedList'));
    for (const b of [btnCofnij, btnPonow, btnB, btnUl, btnOl])
      b.addEventListener('mousedown', (ev) => ev.preventDefault());

    function odswiez() {
      btnCofnij.disabled = historia.pozycja === 0;
      btnPonow.disabled = historia.pozycja >= historia.stany.length - 1;
      if (document.activeElement !== pole) return;
      btnB.setAttribute('aria-pressed', String(document.queryCommandState('bold')));
      btnUl.setAttribute('aria-pressed', String(document.queryCommandState('insertUnorderedList')));
      btnOl.setAttribute('aria-pressed', String(document.queryCommandState('insertOrderedList')));
      const blok = String(document.queryCommandValue('formatBlock') || '').toLowerCase();
      styl.value = blok === 'h1' || blok === 'h2' ? blok : 'p';
    }
    for (const zdarzenie of ['keyup', 'mouseup', 'focus']) pole.addEventListener(zdarzenie, odswiez);
    odswiez();

    const pasek = el(
      'div',
      { class: 'oe-toolbar', role: 'toolbar', 'aria-label': `Formatowanie tekstu sekcji ${s + 1}` },
      btnCofnij,
      btnPonow,
      el('span', { class: 'oe-tb-sep', 'aria-hidden': 'true' }),
      styl,
      btnB,
      el('span', { class: 'oe-tb-sep', 'aria-hidden': 'true' }),
      btnUl,
      btnOl,
    );
    return el('div', { class: 'oe-tekst-box' }, pole, pasek);
  }

  function slotZdjecia(s, e, element) {
    const ustaw = (adres) =>
      zmien(
        () => {
          sekcje[s].elementy[e].adres = adres;
        },
        `zdjecie:${e}`,
        s,
      );
    if (trybSzablonu) {
      const wybor = el('select', {
        class: 'oe-slot-wybor',
        id: `oe-slot-${s}-${e}`,
        'aria-label': `Zdjęcie w sekcji ${s + 1}`,
      });
      for (const z of zdjecia)
        wybor.append(el('option', { value: z.adres, selected: z.adres === element.adres, tekst: z.etykieta }));
      wybor.addEventListener('change', () => ustaw(wybor.value));
      const etykieta = zdjecia.find((z) => z.adres === element.adres)?.etykieta ?? 'Pusty slot';
      return el(
        'div',
        { class: 'oe-zdjecie-box oe-zdjecie-slot-szablon', 'data-oe-fokus': `zdjecie:${e}` },
        el('span', { class: 'oe-zdjecie-slot-ikona', ikona: IKONY_UKLADOW.zdjecie.svg }),
        el('strong', { tekst: etykieta }),
        el('span', {
          class: 'oe-cichy',
          tekst: element.adres
            ? 'Przy wstawieniu szablonu na karcie podstawi się zdjęcie z galerii produktu.'
            : 'Wybierz numer zdjęcia z karty — pusty slot nie wstawi zdjęcia.',
        }),
        wybor,
      );
    }
    const wybrane = zdjecia.findIndex((z) => z.adres === element.adres);
    const box = el('div', { class: 'oe-zdjecie-box', 'data-oe-fokus': `zdjecie:${e}` });
    if (!zdjecia.length) {
      box.append(
        el('p', { class: 'oe-zdjecie-puste', tekst: 'Karta nie ma zdjęć. Dodaj je w galerii (zakładka Podstawowe).' }),
      );
      return box;
    }
    const galeria = el('div', {
      class: 'oe-galeria',
      role: 'group',
      'aria-label': `Zdjęcia karty do sekcji ${s + 1}`,
      hidden: wybrane >= 0,
    });
    zdjecia.forEach((z, n) => {
      const kafel = el(
        'button',
        {
          type: 'button',
          class: `oe-galeria-kafel${n === wybrane ? ' oe-galeria-kafel--wybrany' : ''}`,
          'aria-label': `Zdjęcie ${n + 1}`,
          title: `Zdjęcie ${n + 1}`,
          'aria-pressed': String(n === wybrane),
        },
        el('img', { src: z.podglad, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }),
        el('span', { tekst: String(n + 1) }),
      );
      kafel.addEventListener('click', () => ustaw(z.adres));
      galeria.append(kafel);
    });
    if (wybrane >= 0) {
      const slot = el(
        'button',
        {
          type: 'button',
          class: 'oe-zdjecie-slot',
          'aria-label': `Zmień zdjęcie sekcji ${s + 1} (teraz zdjęcie ${wybrane + 1})`,
          title: 'Zmień zdjęcie',
          'aria-expanded': 'false',
        },
        el('img', { src: zdjecia[wybrane].podglad, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }),
      );
      slot.addEventListener('click', () => {
        galeria.hidden = !galeria.hidden;
        slot.setAttribute('aria-expanded', String(!galeria.hidden));
      });
      const wyczysc = el('button', { type: 'button', class: 'btn btn--maly', tekst: 'Wyczyść zdjęcie' });
      wyczysc.addEventListener('click', () => ustaw(''));
      box.append(slot, el('div', { class: 'oe-zdjecie-akcje' }, wyczysc), galeria);
    } else {
      box.append(el('p', { class: 'oe-zdjecie-puste', tekst: 'Wybierz zdjęcie z galerii karty:' }), galeria);
    }
    return box;
  }

  function renderuj() {
    lista.replaceChildren();
    if (!sekcje.length) {
      lista.append(
        el('p', {
          class: 'oe-pusto',
          tekst: trybSzablonu
            ? 'Szablon nie ma jeszcze sekcji. Dodaj pierwszą sekcję.'
            : 'Opis nie ma jeszcze sekcji. Dodaj pierwszą sekcję albo wstaw szablon.',
        }),
      );
    }
    sekcje.forEach((sekcja, s) => {
      const aktywny = ukladSekcji(sekcja);
      const uklady = el('div', { class: 'oe-uklady', role: 'group', 'aria-label': `Układ sekcji ${s + 1}` });
      /** Przycisk akcji sekcji; `akcja` (np. `dol`) znaczy go `data-oe-fokus` i wskazuje fokus po przerysowaniu. */
      const akcjaSekcji = (klasa, etykieta, ikona, akcja, fn) => {
        const b = przycisk(klasa, etykieta, ikona, () => zmien(fn, akcja, s));
        b.dataset.oeFokus = akcja;
        return b;
      };
      for (const uklad of UKLADY) {
        const b = akcjaSekcji(
          `oe-uklad-btn${uklad === aktywny ? ' oe-uklad-btn--aktywny' : ''}`,
          IKONY_UKLADOW[uklad].etykieta,
          IKONY_UKLADOW[uklad].svg,
          `uklad:${uklad}`,
          () => {
            sekcje[s] = zmienUklad(sekcje[s], uklad);
          },
        );
        b.setAttribute('aria-pressed', String(uklad === aktywny));
        uklady.append(b);
      }
      const gora = akcjaSekcji('oe-akcja-btn', 'Przesuń w górę', IKONY.gora, 'gora', () =>
        sekcje.splice(s - 1, 2, sekcje[s], sekcje[s - 1]),
      );
      gora.disabled = s === 0;
      const dol = akcjaSekcji('oe-akcja-btn', 'Przesuń w dół', IKONY.dol, 'dol', () =>
        sekcje.splice(s, 2, sekcje[s + 1], sekcje[s]),
      );
      dol.disabled = s === sekcje.length - 1;
      const akcje = el(
        'div',
        { class: 'oe-akcje', role: 'group', 'aria-label': `Sekcja ${s + 1}` },
        akcjaSekcji('oe-akcja-btn', 'Usuń sekcję', IKONY.usun, 'usun', () => sekcje.splice(s, 1)),
        akcjaSekcji('oe-akcja-btn', 'Duplikuj sekcję', IKONY.duplikuj, 'duplikuj', () =>
          sekcje.splice(s + 1, 0, structuredClone(sekcje[s])),
        ),
        gora,
        dol,
      );
      const cialo = el('div', {
        class: `oe-sekcja-cialo oe-sekcja-cialo--${sekcja.elementy.length >= 2 ? '2' : '1'}`,
      });
      sekcja.elementy.forEach((element, e) =>
        cialo.append(element.typ === 'zdjecie' ? slotZdjecia(s, e, element) : poleTekstu(s, e, element)),
      );
      lista.append(
        el(
          'section',
          { class: 'oe-sekcja', 'aria-label': `Sekcja ${s + 1}` },
          el('div', { class: 'oe-sekcja-pasek' }, uklady, akcje),
          cialo,
        ),
      );
    });
  }

  for (const b of root.querySelectorAll('[data-oe-dodaj]'))
    b.addEventListener('click', () => {
      zmien(() => sekcje.push(zmienUklad({ elementy: [] }, b.dataset.oeDodaj)));
      lista.lastElementChild?.querySelector('[contenteditable]')?.focus();
    });

  // Szablony: lista z sekcjami już po podstawieniu zdjęć tej karty (karta.js); nic nie zapisuje się do „Zapisz opis”.
  const pasekSzablonow = root.querySelector('[data-oe-szablony]');
  if (pasekSzablonow) {
    pasekSzablonow.hidden = false;
    const wybor = pasekSzablonow.querySelector('[data-oe-szablon-wybor]');
    for (const b of pasekSzablonow.querySelectorAll('[data-oe-wstaw]'))
      b.addEventListener('click', () => {
        const szablon = szablony.find((x) => String(x.id) === wybor?.value);
        if (!szablon) return;
        zbierz();
        const przed = sekcje.map(kopiaSekcji);
        const tryb = b.dataset.oeWstaw === 'zastap' ? 'zastap' : 'dodaj';
        sekcje = wstawSekcjeSzablonu(sekcje, szablon.sekcje, tryb);
        renderuj();
        cofniecieWstawienia = () => {
          sekcje = przed;
          renderuj();
          pokazStatus('Przywrócono opis sprzed wstawienia szablonu.');
          wybor?.focus(); // „Cofnij” znika razem ze starym statusem — fokus wraca do wyboru szablonu.
        };
        // „Zastąp” przy niepustym opisie: potwierdzeniem jest „Cofnij” na stronie, a nic nie zapisze się bez „Zapisz opis”.
        pokazStatus(
          tryb === 'zastap'
            ? `Opis zastąpiono szablonem „${szablon.nazwa}”. Zapisze się dopiero po „Zapisz opis”.`
            : `Dodano sekcje szablonu „${szablon.nazwa}” na końcu. Zapisze się dopiero po „Zapisz opis”.`,
          pustyOpis(przed) ? null : cofniecieWstawienia,
        );
      });
  }

  // „Anuluj” (zamyka panel przez magazyn-karta.js) porzuca niezapisane zmiany.
  for (const b of root.querySelectorAll('[data-oe-anuluj]'))
    b.addEventListener('click', () => {
      sekcje = poczatkowe.map(kopiaSekcji);
      cofniecieWstawienia = null;
      pokazStatus('');
      renderuj();
    });

  // Stan edytora dla podglądu oferty (opis-podglad.js): te same sekcje, które poszłyby w `opis_sekcje_json`.
  root.sekcjeOpisu = () => {
    zbierz();
    return JSON.parse(serializujOpis(sekcje, { trybSzablonu })).sekcje;
  };

  form.addEventListener('submit', () => {
    zbierz();
    poleJson.value = serializujOpis(sekcje, { trybSzablonu });
  });

  try {
    document.execCommand('defaultParagraphSeparator', false, 'p');
  } catch {
    // Starsza przeglądarka — Enter zrobi <div>, sanitacja zamieni go na akapit.
  }
  renderuj();
}

if (typeof document !== 'undefined') {
  for (const root of document.querySelectorAll('[data-opis-edytor]')) uruchomEdytor(root);
}
