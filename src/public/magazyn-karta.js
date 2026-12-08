// Karta produktu (/magazyn/:id): zakładki, kotwice, okno „Wystaw ofertę”, przełączanie odczyt ↔ edycja paneli
// i wyszukiwarka kategorii Allegro (także na ekranie przypisania kategorii — tam bez zakładek i okna).
// Ulepszenie postępowe: bez tego pliku <noscript> w widoku pokazuje wszystkie panele, a formularze działają.
// Otwartą zakładkę po przeładowaniu wybiera serwer (karta.js → aktywnaZakladka); tu tylko przełączanie na miejscu.

const kontener = globalThis.document?.querySelector('[data-kp-zakladki]');
const pasek = kontener?.querySelector('[role="tablist"]');
const zakladki = [...(pasek?.querySelectorAll('[role="tab"]') ?? [])];
const panele = [...(kontener?.querySelectorAll('[role="tabpanel"]') ?? [])];

// hidden="until-found" (Ctrl+F i kotwice odkrywają panel) tam, gdzie przeglądarka go zna; gdzie indziej zwykłe
// hidden — przełączanie zakładek i kotwice obsługuje wtedy ten plik.
const znaUntilFound = typeof HTMLElement !== 'undefined' && 'onbeforematch' in HTMLElement.prototype;

function aktywujZakladke(klucz, { fokus = false } = {}) {
  const docelowa = zakladki.find((t) => t.dataset.kpTab === klucz);
  if (!docelowa) return false;
  for (const tab of zakladki) {
    const wybrana = tab === docelowa;
    tab.setAttribute('aria-selected', wybrana ? 'true' : 'false');
    tab.tabIndex = wybrana ? 0 : -1;
  }
  for (const panel of panele) {
    const otwarty = panel.dataset.kpPanel === klucz;
    // Ukryty panel zostaje w układzie (until-found) — bez tabindex="-1" Tab stawałby na nim, poza widokiem.
    panel.tabIndex = otwarty ? 0 : -1;
    if (otwarty) panel.removeAttribute('hidden');
    else if (znaUntilFound) panel.setAttribute('hidden', 'until-found');
    else panel.hidden = true;
  }
  if (fokus) docelowa.focus();
  return true;
}

const zakladkaElementu = (el) => el?.closest?.('[data-kp-panel]')?.dataset.kpPanel ?? null;

// Kotwica (#allegro-karty, #opis-karty, #cenniki-karty, #gpsr-karty, #produkty-karty, #dopisz-oferte, #stan-karty…)
// otwiera zakładkę, w której leży jej cel.
function pokazKotwice(hash) {
  if (!hash || hash === '#') return;
  let cel = null;
  try {
    cel = document.getElementById(decodeURIComponent(hash.slice(1)));
  } catch {
    return;
  }
  const klucz = zakladkaElementu(cel);
  if (klucz && aktywujZakladke(klucz)) cel.scrollIntoView({ block: 'start' });
}

if (pasek && zakladki.length) {
  pasek.addEventListener('click', (e) => {
    const tab = e.target.closest('[role="tab"]');
    if (tab) aktywujZakladke(tab.dataset.kpTab);
  });

  // WAI-ARIA Tabs z automatycznym wyborem: strzałki, Home i End przenoszą fokus i od razu pokazują panel.
  pasek.addEventListener('keydown', (e) => {
    const i = zakladki.indexOf(document.activeElement);
    if (i < 0) return;
    const ile = zakladki.length;
    const nastepna = { ArrowRight: (i + 1) % ile, ArrowLeft: (i - 1 + ile) % ile, Home: 0, End: ile - 1 }[e.key];
    if (nastepna === undefined) return;
    e.preventDefault();
    aktywujZakladke(zakladki[nastepna].dataset.kpTab, { fokus: true });
  });

  // Ctrl+F albo kotwica trafia w ukryty panel: przeglądarka odkrywa go sama, tu zgrywamy z tym zakładki.
  kontener.addEventListener('beforematch', (e) => {
    const klucz = zakladkaElementu(e.target);
    if (klucz) aktywujZakladke(klucz);
  });

  pokazKotwice(location.hash);
  window.addEventListener('hashchange', () => pokazKotwice(location.hash));
}

// ——— Kliknięcia na całej stronie ——————————————————————————————————————————————————
globalThis.document?.addEventListener('click', (e) => {
  // Odnośnik do tej samej kotwicy, co w adresie, nie wywoła hashchange — zakładkę przełączamy przed przewinięciem.
  const kotwica = e.target.closest('a[href^="#"]');
  if (kotwica) {
    const cel = document.getElementById(kotwica.getAttribute('href').slice(1));
    const klucz = zakladkaElementu(cel);
    if (klucz) aktywujZakladke(klucz);
  }

  const skok = e.target.closest('[data-kp-skocz-zakladka]');
  if (skok && aktywujZakladke(skok.dataset.kpSkoczZakladka)) {
    kontener.scrollIntoView({ block: 'start' });
  }

  const zamknij = e.target.closest('[data-kp-zamknij-dialog]');
  if (zamknij) zamknij.closest('dialog')?.close();

  // Ogólny przełącznik panelu: [data-kp-przelacz="<klucz>"] przełącza [data-kp-sekcja="<klucz>"] między
  // [data-kp-odczyt-cialo] a [data-kp-edycja-cialo]; panel w edycji dostaje .panel--edycja, przycisk „Zamknij”.
  const przelacz = e.target.closest('[data-kp-przelacz]');
  if (przelacz) {
    const klucz = CSS.escape(przelacz.dataset.kpPrzelacz);
    const sekcja = document.querySelector(`[data-kp-sekcja="${klucz}"]`);
    const edycja = sekcja?.querySelector(`[data-kp-edycja-cialo="${klucz}"]`);
    if (!edycja) return;
    e.preventDefault();
    const otwieramy = edycja.hidden;
    edycja.hidden = !otwieramy;
    const odczyt = sekcja.querySelector(`[data-kp-odczyt-cialo="${klucz}"]`);
    if (odczyt) odczyt.hidden = otwieramy;
    sekcja.classList.toggle('panel--edycja', otwieramy);
    for (const przycisk of sekcja.querySelectorAll(`[data-kp-przelacz="${klucz}"][aria-expanded]`)) {
      przycisk.dataset.kpEtykieta ??= przycisk.textContent.trim();
      przycisk.setAttribute('aria-expanded', otwieramy ? 'true' : 'false');
      przycisk.textContent = otwieramy ? 'Zamknij' : przycisk.dataset.kpEtykieta;
    }
    // „Wybierz kategorię” (data-kat-fokus) otwiera edycję od razu w wyszukiwarce kategorii.
    const celFokusu = przelacz.hasAttribute('data-kat-fokus') ? edycja.querySelector('[data-kat-szukaj]') : null;
    if (otwieramy) (celFokusu ?? edycja.querySelector('input:not([type="hidden"]), select, textarea'))?.focus();
  }
});

// == Panele read-first ==
// Miejsce na zachowanie odczytowych paneli (Podstawowe, Kanały) — wypełnia je osobne zadanie przebudowy wnętrz
// paneli; ogólny przełącznik [data-kp-przelacz] jest wyżej.

// ——— Okno „Wystaw ofertę” ————————————————————————————————————————————————————————
const okno = globalThis.document?.getElementById('kp-dialog-wystaw');
if (okno) {
  const aktywujSzkic = okno.querySelector('[data-kp-aktywuj-szkic]');
  // „Aktywuj szkic” tylko przy koncie, na którym karta ma szkic (data-kp-ma-szkic niepuste).
  const odswiezSzkic = () => {
    if (!aktywujSzkic) return;
    const wybrane = okno.querySelector('input[name="konto"]:checked');
    aktywujSzkic.hidden = !wybrane?.dataset.kpMaSzkic;
  };
  okno.addEventListener('change', (e) => {
    if (e.target.matches('input[name="konto"]')) odswiezSzkic();
  });

  const otworz = (klucz) => {
    if (klucz) {
      const radio = okno.querySelector(`input[name="konto"][value="${CSS.escape(klucz)}"]`);
      if (radio && !radio.disabled) radio.checked = true;
    }
    odswiezSzkic();
    if (!okno.open) okno.showModal();
  };

  const znaPolecenia = 'commandForElement' in HTMLButtonElement.prototype;
  document.addEventListener('click', (e) => {
    const zKonta = e.target.closest('[data-kp-otworz-wystaw]');
    if (zKonta) {
      e.preventDefault();
      otworz(zKonta.dataset.kpOtworzWystaw);
      return;
    }
    // Przeglądarka bez command/commandfor: przycisk „+ Wystaw ofertę” otwiera okno tutaj.
    if (!znaPolecenia && e.target.closest('button[command="show-modal"][commandfor="kp-dialog-wystaw"]')) otworz(null);
  });
  // Przy natywnym command="show-modal" stan przycisku szkicu odświeża zdarzenie command.
  okno.addEventListener('command', odswiezSzkic);

  // closedby="any" (zamknięcie kliknięciem w tło) — zamiennik dla przeglądarek, które go nie znają.
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const poza = (e) => {
      const r = okno.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let wcisnietoPoza = false;
    okno.addEventListener('pointerdown', (e) => {
      wcisnietoPoza = e.target === okno && poza(e);
    });
    okno.addEventListener('pointerup', (e) => {
      if (wcisnietoPoza && e.target === okno && poza(e)) okno.close();
    });
  }
}

// == Wyszukiwarka kategorii Allegro ==
// Komponent [data-kat-allegro]: panel Allegro na karcie (pole `kategoria`) i ekran przypisania kategorii
// (pole `kategoria_reczna`, radio `kategoria_id`). Wartość do wysłania trzyma ukryte [data-kat-wartosc]; pole
// tekstowe służy tylko do szukania. Logika w czystych funkcjach (testy bez przeglądarki), DOM w podlaczKategorie.

const ADRES_SZUKANIA_KATEGORII = '/magazyn/allegro/kategorie-szukaj';
const SAM_NUMER_KATEGORII = /^\d{1,12}$/;
const OPOZNIENIE_SZUKANIA_MS = 200;

/**
 * Wartość ukrytego pola po wpisaniu tekstu: sam numer zostaje, każdy inny tekst czyści stary wybór. Numer odznacza
 * podpowiedzi radio (ekran przypisania) — serwer i tak bierze `kategoria_reczna` przed radiem, widok ma to pokazać.
 */
export function wartoscPoWpisaniu(tekst, radia = []) {
  const t = String(tekst ?? '').trim();
  if (!SAM_NUMER_KATEGORII.test(t)) return '';
  for (const r of radia) r.checked = false;
  return t;
}

export function adresSzukaniaKategorii(q, srodowisko) {
  const sr = srodowisko ? `&srodowisko=${encodeURIComponent(srodowisko)}` : '';
  return `${ADRES_SZUKANIA_KATEGORII}?q=${encodeURIComponent(q)}${sr}`;
}

/** Fraza przycisku „Podpowiedz”: pierwsze słowo nazwy karty albo kategorii. */
export function frazaPodpowiedzi(nazwa) {
  return (
    String(nazwa ?? '')
      .trim()
      .split(/[\s,;/&–—-]+/)[0] ?? ''
  );
}

/**
 * Szukanie z licznikiem zapytań: pokazuje tylko odpowiedź na ostatnie zapytanie — spóźniona starsza (np. z focus
 * przed input) nie nadpisuje nowszych wyników. Błąd sieci i odpowiedź nie-OK są ciche (pisanie trwa dalej).
 */
export function utworzSzukanieKategorii({ pobierz, pokaz, srodowisko = '' }) {
  let ostatnieZapytanie = 0;
  return async (q) => {
    const nr = ++ostatnieZapytanie;
    try {
      const odp = await pobierz(adresSzukaniaKategorii(q, srodowisko), { headers: { Accept: 'application/json' } });
      if (!odp.ok || nr !== ostatnieZapytanie) return;
      const dane = await odp.json();
      if (nr !== ostatnieZapytanie) return;
      pokaz(Array.isArray(dane?.wyniki) ? dane.wyniki : [], q);
    } catch {
      // sieć albo przerwane zapytanie — lista zostaje, jaka była
    }
  };
}

/**
 * Co robi Enter w polu wyszukiwarki. Wpisany tekst (nie sam numer) czyści ukrytą wartość, więc wysłanie formularza
 * skasowałoby po cichu ustawioną kategorię — taki Enter najwyżej szuka. Wysyła tylko puste pole, sam numer albo
 * tekst dokładnie z ostatniego wyboru; przy otwartej liście Enter wybiera podświetloną pozycję albo nic nie robi.
 * @param {{ tekst: string, listaOtwarta: boolean, podswietlona: boolean, etykietaWyboru: string }} stan
 * @returns {'wybierz' | 'nic' | 'wyslij' | 'szukaj'}
 */
export function decyzjaEnter({ tekst, listaOtwarta, podswietlona, etykietaWyboru }) {
  if (listaOtwarta) return podswietlona ? 'wybierz' : 'nic';
  const t = String(tekst ?? '').trim();
  if (!t || SAM_NUMER_KATEGORII.test(t) || (etykietaWyboru && t === etykietaWyboru.trim())) return 'wyslij';
  return 'szukaj';
}

/**
 * Czy wysłać formularz z wyszukiwarką. Tekst bez wyboru zostawia ukrytą wartość pustą, a pusta wartość na serwerze
 * znaczy „usuń wyjątek” — taki zapis wstrzymujemy. Wysyła: puste pole (świadome „Wyczyść”), sam numer, tekst
 * z ostatniego wyboru albo zaznaczona podpowiedź radio.
 * @param {{ tekst: string, etykietaWyboru: string, radioZaznaczone: boolean }} stan
 * @returns {'wyslij' | 'wstrzymaj'}
 */
export function decyzjaZapisu({ tekst, etykietaWyboru, radioZaznaczone }) {
  const t = String(tekst ?? '').trim();
  if (radioZaznaczone || !t || SAM_NUMER_KATEGORII.test(t)) return 'wyslij';
  return etykietaWyboru && t === etykietaWyboru.trim() ? 'wyslij' : 'wstrzymaj';
}

/** Wybór z wyszukiwarki: wartość = numer kategorii; podpowiedzi radio (ekran przypisania) przestają obowiązywać. */
export function wyborKategorii(kat, radia = []) {
  for (const r of radia) r.checked = false;
  return { wartosc: String(kat.id), tekst: `${kat.nazwa} (${kat.id})` };
}

/** Zaznaczenie podpowiedzi radio czyści wyszukiwarkę — inaczej `kategoria_reczna` wygrałaby z radiem. */
export function wyborRadia() {
  return { wartosc: '', tekst: '' };
}

let licznikKomponentow = 0;

export function podlaczKategorie(korzen, { pobierz = globalThis.fetch } = {}) {
  const dok = korzen.ownerDocument;
  const pole = korzen.querySelector('[data-kat-szukaj]');
  const wartosc = korzen.querySelector('[data-kat-wartosc]');
  const lista = korzen.querySelector('[data-kat-lista]');
  const wybrana = korzen.querySelector('[data-kat-wybrana]');
  const wybranaTekst = korzen.querySelector('[data-kat-wybrana-tekst]');
  const blad = korzen.querySelector('[data-kat-blad]');
  if (!pole || !wartosc || !lista) return;
  const prefiks = `kat-opcja-${++licznikKomponentow}`;
  const formularz = korzen.closest('form');
  const radia = () => [...(formularz?.querySelectorAll('input[type="radio"][name="kategoria_id"]') ?? [])];
  let wyniki = [];
  let aktywny = -1;
  let zegar = null;
  // Tekst pola po ostatnim wyborze (także wyjątek z serwera) — Enter z takim tekstem wysyła, nie szuka.
  let etykietaWyboru = wartosc.value ? pole.value : '';

  const zamknij = () => {
    lista.hidden = true;
    pole.setAttribute('aria-expanded', 'false');
    pole.removeAttribute('aria-activedescendant');
    aktywny = -1;
  };

  // Komunikat przy polu: aria-describedby wskazuje go tylko wtedy, gdy jest widoczny (ukryty opis też bywa czytany).
  const pokazBlad = (widoczny) => {
    if (!blad) return;
    blad.hidden = !widoczny;
    const opis = (pole.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((id) => id && id !== blad.id);
    if (widoczny) opis.push(blad.id);
    if (opis.length) pole.setAttribute('aria-describedby', opis.join(' '));
    else pole.removeAttribute('aria-describedby');
    pole.setAttribute('aria-invalid', widoczny ? 'true' : 'false');
  };

  const pokazChip = (kat) => {
    if (!wybrana || !wybranaTekst) return;
    wybrana.hidden = !kat;
    if (!kat) return;
    const nazwa = dok.createElement('strong');
    nazwa.textContent = kat.nazwa;
    const id = dok.createElement('span');
    id.className = 'kp-mono';
    id.textContent = kat.id;
    wybranaTekst.replaceChildren('Wybrano: ', nazwa, ' ', id);
  };

  const oznacz = () => {
    const opcje = lista.querySelectorAll('[role="option"]');
    opcje.forEach((op, i) => op.setAttribute('aria-selected', i === aktywny ? 'true' : 'false'));
    const op = opcje[aktywny];
    if (op) {
      pole.setAttribute('aria-activedescendant', op.id);
      op.scrollIntoView({ block: 'nearest' });
    } else pole.removeAttribute('aria-activedescendant');
  };

  const wybierz = (kat) => {
    const w = wyborKategorii(kat, radia());
    wartosc.value = w.wartosc;
    pole.value = w.tekst;
    etykietaWyboru = w.tekst;
    pokazChip(kat);
    pokazBlad(false);
    zamknij();
  };

  const pokaz = (znalezione, q) => {
    wyniki = znalezione;
    aktywny = -1;
    const elementy = znalezione.map((kat, i) => {
      const op = dok.createElement('li');
      op.id = `${prefiks}-${i}`;
      op.className = 'kat-opcja';
      op.setAttribute('role', 'option');
      op.setAttribute('aria-selected', 'false');
      const gora = dok.createElement('span');
      gora.className = 'kat-opcja-gora';
      const nazwa = dok.createElement('strong');
      nazwa.textContent = kat.nazwa;
      const id = dok.createElement('span');
      id.className = 'kp-mono';
      id.textContent = kat.id;
      gora.append(nazwa, id);
      const sciezka = dok.createElement('span');
      sciezka.className = 'kat-opcja-sciezka';
      sciezka.textContent = kat.sciezka ?? '';
      op.append(gora, sciezka);
      return op;
    });
    if (!elementy.length) {
      const pusto = dok.createElement('li');
      pusto.className = 'kat-pusto';
      pusto.setAttribute('role', 'presentation');
      pusto.textContent = `Brak kategorii pasujących do „${q}”. Możesz też wpisać sam numer kategorii Allegro.`;
      elementy.push(pusto);
    }
    lista.replaceChildren(...elementy);
    lista.hidden = false;
    pole.setAttribute('aria-expanded', 'true');
    pole.removeAttribute('aria-activedescendant');
  };

  const szukaj = utworzSzukanieKategorii({ pobierz, pokaz, srodowisko: korzen.dataset.srodowisko ?? '' });

  pole.addEventListener('input', () => {
    const q = pole.value.trim();
    wartosc.value = wartoscPoWpisaniu(q, radia());
    etykietaWyboru = '';
    pokazChip(null);
    pokazBlad(false);
    clearTimeout(zegar);
    if (!q) return zamknij();
    zegar = setTimeout(() => szukaj(q), OPOZNIENIE_SZUKANIA_MS);
  });

  pole.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!lista.hidden) {
        e.preventDefault();
        zamknij();
      }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (lista.hidden) {
        const q = pole.value.replace(/\s*\(\d+\)\s*$/, '').trim();
        if (q) szukaj(q);
        return;
      }
      if (!wyniki.length) return;
      const krok = e.key === 'ArrowDown' ? 1 : -1;
      aktywny = aktywny < 0 && krok < 0 ? wyniki.length - 1 : (aktywny + krok + wyniki.length) % wyniki.length;
      oznacz();
      return;
    }
    if (e.key !== 'Enter') return;
    const decyzja = decyzjaEnter({
      tekst: pole.value,
      listaOtwarta: !lista.hidden,
      podswietlona: Boolean(wyniki[aktywny]),
      etykietaWyboru,
    });
    if (decyzja === 'wyslij') return;
    e.preventDefault();
    if (decyzja === 'wybierz') wybierz(wyniki[aktywny]);
    else if (decyzja === 'szukaj') {
      clearTimeout(zegar);
      szukaj(pole.value.trim());
    }
  });

  // mousedown bez utraty fokusu z pola, klik wybiera.
  lista.addEventListener('mousedown', (e) => e.preventDefault());
  lista.addEventListener('click', (e) => {
    const op = e.target.closest('[role="option"]');
    if (!op) return;
    const kat = wyniki[[...lista.querySelectorAll('[role="option"]')].indexOf(op)];
    if (kat) wybierz(kat);
  });
  lista.addEventListener('pointermove', (e) => {
    const op = e.target.closest('[role="option"]');
    const i = op ? [...lista.querySelectorAll('[role="option"]')].indexOf(op) : -1;
    if (i >= 0 && i !== aktywny) {
      aktywny = i;
      oznacz();
    }
  });

  dok.addEventListener('click', (e) => {
    if (!korzen.contains(e.target)) zamknij();
  });
  korzen.addEventListener('focusout', (e) => {
    if (!korzen.contains(e.relatedTarget)) zamknij();
  });

  korzen.querySelector('[data-kat-wyczysc]')?.addEventListener('click', () => {
    wartosc.value = '';
    pole.value = '';
    pokazChip(null);
    pokazBlad(false);
    zamknij();
    pole.focus();
  });

  korzen.querySelector('[data-kat-podpowiedz]')?.addEventListener('click', () => {
    const fraza = frazaPodpowiedzi(korzen.dataset.nazwaKarty);
    if (!fraza) return;
    pole.value = fraza;
    wartosc.value = wartoscPoWpisaniu(fraza, radia());
    etykietaWyboru = '';
    pokazChip(null);
    pokazBlad(false);
    pole.focus();
    szukaj(fraza);
  });

  formularz?.addEventListener('change', (e) => {
    if (!e.target.matches('input[type="radio"][name="kategoria_id"]') || !e.target.checked) return;
    const w = wyborRadia();
    wartosc.value = w.wartosc;
    pole.value = w.tekst;
    etykietaWyboru = w.tekst;
    pokazChip(null);
    pokazBlad(false);
    zamknij();
  });

  // Bez JS formularz wysyła jak dawniej; tu wstrzymujemy tylko zapis, który po cichu skasowałby kategorię.
  formularz?.addEventListener('submit', (e) => {
    const decyzja = decyzjaZapisu({
      tekst: pole.value,
      etykietaWyboru,
      radioZaznaczone: radia().some((r) => r.checked),
    });
    if (decyzja === 'wyslij') return;
    e.preventDefault();
    zamknij();
    pokazBlad(true);
    pole.focus();
  });
}

// Długość nazwy oferty Allegro jak na serwerze (src/domena/allegro-oferta-z-karty.js): `&` zajmuje 5 miejsc.
const LIMIT_NAZWY = 75;
export function dlugoscNazwyAllegro(tekst) {
  let n = 0;
  for (const znak of tekst) n += znak === '&' ? 5 : 1;
  return n;
}

// Licznik znaków: input[data-licznik-znakow="<id licznika>"] (limit w data-limit, domyślnie 75).
export function podlaczLicznikiZnakow(dok) {
  for (const pole of dok?.querySelectorAll('input[data-licznik-znakow]') ?? []) {
    const licznik = dok.getElementById(pole.getAttribute('data-licznik-znakow'));
    if (!licznik) continue;
    const limit = Number(pole.getAttribute('data-limit')) || LIMIT_NAZWY;
    const odswiez = () => {
      const n = dlugoscNazwyAllegro(pole.value);
      const ponad = n > limit;
      licznik.textContent = `${n} / ${limit} znaków (znak & liczy się jak 5)`;
      licznik.classList.toggle('blad-pola', ponad);
      pole.setAttribute('aria-invalid', ponad ? 'true' : 'false');
    };
    pole.addEventListener('input', odswiez);
    // Puste pole (podgląd): serwer już narysował długość obecnej nazwy — nie zamieniamy jej na „0 / N”.
    if (pole.value !== '') odswiez();
  }
}

if (typeof document !== 'undefined') {
  for (const korzen of document.querySelectorAll('[data-kat-allegro]')) podlaczKategorie(korzen);
  podlaczLicznikiZnakow(document);
}
