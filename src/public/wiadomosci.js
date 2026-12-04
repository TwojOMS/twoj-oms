// Widok dodaje wersję przez zasob(). Moduł wstawiania musi dostać tę samą wersję,
// bo po wydaniu pośrednik może podać z pamięci podręcznej stary plik spod adresu bez ?v=.
export const adresWstawiania = (adresSkryptu) =>
  new URL(`wstawianie-odpowiedzi.js${new URL(adresSkryptu).search}`, adresSkryptu).href;
const { zakresWstawienia } = await import(adresWstawiania(import.meta.url));

(() => {
  const search = document.querySelector('#szukaj-rozmowy');
  if (!search) return;

  const godzinaMs = 3_600_000;
  const minutyMs = 60_000;
  const { uwagaH, pilnaH, terminPilnyH } = document.body.dataset;
  const progi = {
    uwaga: Number(uwagaH) * godzinaMs,
    pilna: Number(pilnaH) * godzinaMs,
    termin: Number(terminPilnyH) * godzinaMs,
  };
  const lista = search.closest('.lista');

  // Te same jednostki i zaokrąglenie co w czasie wyrenderowanym przez serwer.
  function trwanie(minuty) {
    if (minuty < 60) return `${minuty} min`;
    const godziny = Math.floor(minuty / 60);
    if (godziny < 24) {
      const reszta = minuty % 60;
      return reszta && godziny < 10 ? `${godziny} h ${reszta} min` : `${godziny} h`;
    }
    const dni = Math.floor(godziny / 24);
    const reszta = godziny % 24;
    return reszta ? `${dni} d ${reszta} h` : `${dni} d`;
  }

  function odswiezCzasy() {
    const teraz = Date.now();
    for (const watek of lista.querySelectorAll('.watek')) {
      const czeka = teraz - Date.parse(watek.dataset.czekaOd);
      const pozostalo = Date.parse(watek.dataset.termin) - teraz;
      const pilnosc =
        czeka >= progi.pilna || pozostalo < progi.termin ? 'pilna' : czeka >= progi.uwaga ? 'uwaga' : 'zwykla';
      watek.dataset.pilnosc = pilnosc;
      const pigulka = watek.querySelector('.kiedy');
      if (pigulka) {
        pigulka.classList.toggle('pilna', pilnosc === 'pilna');
        pigulka.classList.toggle('uwaga', pilnosc === 'uwaga');
        pigulka.classList.toggle('zwykla', pilnosc === 'zwykla');
      }

      for (const czas of watek.querySelectorAll('time[data-czas]')) {
        const roznica = teraz - Date.parse(czas.dateTime);
        if (!Number.isFinite(roznica)) continue;
        const minuty = Math.floor(Math.abs(roznica) / minutyMs);
        const uplynelo = roznica < minutyMs ? 'przed chwilą' : trwanie(minuty) + ' temu';
        switch (czas.dataset.czas) {
          case 'czeka':
            czas.textContent = minuty < 1 || roznica < 0 ? 'czeka od chwili' : 'czeka ' + trwanie(minuty);
            break;
          case 'zamknieta':
            czas.textContent = 'zamknięta ' + uplynelo;
            break;
          case 'termin':
            czas.textContent =
              roznica > 0 ? 'po terminie' : minuty < 1 ? 'za mniej niż minutę' : 'za ' + trwanie(minuty);
            break;
          default:
            czas.textContent = uplynelo;
        }
      }
    }
  }

  window.setInterval(odswiezCzasy, 30_000);
  window.addEventListener('pageshow', odswiezCzasy);
  document.addEventListener('keydown', (event) => {
    if (
      event.key !== '/' ||
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.isComposing
    )
      return;
    if (document.activeElement?.closest('input, textarea, select, [contenteditable], [role="textbox"], dialog[open]'))
      return;
    event.preventDefault();
    search.focus();
  });
})();

(() => {
  const root = document.querySelector('.ekran-wiadomosci');
  if (!root) return;
  const form = root.querySelector('[data-message-compose]');
  const pole = form?.querySelector('textarea');
  const menuSkrotow = root.querySelector('#skroty');
  const historia = root.querySelector('#historia');
  if (historia && !historia.querySelector('[role="alert"]')) historia.scrollTop = historia.scrollHeight;
  root.querySelector('[data-otworz-skroty]')?.addEventListener('click', () => menuSkrotow.showModal());

  const pasekWysylki = root.querySelector('[data-wyslij-po]');
  if (pasekWysylki) {
    const koniec = Date.parse(pasekWysylki.dataset.wyslijPo);
    const czasSerwera = Date.parse(pasekWysylki.dataset.czasSerwera);
    const odpowiedz = performance.getEntriesByType('navigation')[0]?.responseStart || performance.now();
    const liczbaSekund = pasekWysylki.querySelector('[data-wysylka-sekundy]');
    const postep = pasekWysylki.querySelector('progress');
    const ograniczonyRuch = matchMedia('(prefers-reduced-motion: reduce)');
    let timer;
    function odlicz() {
      clearTimeout(timer);
      const pozostalo = koniec - czasSerwera - (performance.now() - odpowiedz);
      if (pozostalo <= 0) {
        const skupiona = pasekWysylki.contains(document.activeElement);
        pasekWysylki.closest('.toasty').hidden = true;
        if (skupiona) pole?.focus();
        return;
      }
      const sekundy = Math.ceil(pozostalo / 1000);
      liczbaSekund.textContent = String(sekundy);
      postep.value = ograniczonyRuch.matches ? sekundy : pozostalo / 1000;
      const doZmianySekundy = pozostalo - (sekundy - 1) * 1000;
      timer = setTimeout(odlicz, ograniczonyRuch.matches ? doZmianySekundy : Math.min(doZmianySekundy, 50));
    }
    odlicz();
    window.addEventListener('pageshow', odlicz);
    ograniczonyRuch.addEventListener('change', odlicz);
  }

  const podglad = root.querySelector('#podglad');
  const miniatury = [...root.querySelectorAll('[data-podglad]')];
  if (podglad) {
    let indeks = 0;
    const scena = podglad.querySelector('#podglad-plik');
    function pokaz(ktory) {
      indeks = (ktory + miniatury.length) % miniatury.length;
      const { podglad: url, nazwa, mime } = miniatury[indeks].dataset;
      podglad.querySelector('#podglad-nazwa').textContent = nazwa;
      podglad.querySelector('#podglad-info').textContent = indeks + 1 + ' z ' + miniatury.length;
      podglad.querySelector('#podglad-pobierz').href = url + '?pobierz=1';
      if (mime === 'application/pdf') {
        const pdf = document.createElement('iframe');
        pdf.src = url + '?podglad=1';
        pdf.title = nazwa;
        scena.replaceChildren(pdf);
      } else if (miniatury[indeks].querySelector('img')) {
        const img = document.createElement('img');
        img.src = url;
        img.alt = nazwa;
        scena.replaceChildren(img);
      } else {
        scena.textContent = 'Pobierz plik, aby go otworzyć.';
      }
    }

    miniatury.forEach((przycisk, i) =>
      przycisk.addEventListener('click', () => {
        pokaz(i);
        podglad.showModal();
      }),
    );
    podglad
      .querySelectorAll('[data-podglad-krok]')
      .forEach((przycisk) =>
        przycisk.addEventListener('click', () => pokaz(indeks + Number(przycisk.dataset.podgladKrok))),
      );
    podglad.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      pokaz(indeks + (event.key === 'ArrowLeft' ? -1 : 1));
    });
    podglad.addEventListener('close', () => scena.replaceChildren());
  }

  const uklad = root.querySelector('.uklad');
  const kontekst = root.querySelector('#kontekst');
  const waskiEkran = matchMedia('(max-width: 1280px)');
  const panelKontekstu = kontekst?.querySelector('#kontekst-panel');
  const szuflada = kontekst?.querySelector('.kontekst-szuflada');
  const przyciskiSchowania = [...(panelKontekstu?.querySelectorAll('[data-pasek-zamknij]') ?? [])];
  const przyciskiPaska = [...root.querySelectorAll('[data-pasek-otworz]')];
  const widocznyPrzycisk = (przyciski) => przyciski.find((przycisk) => przycisk.getClientRects().length);
  let otwierajacyPasek;
  let zapisPaska = Promise.resolve();
  let podswietlenie;
  let czasPodswietlenia;

  function zamknijSzuflade({ przywrocFokus = true } = {}) {
    if (!szuflada?.open) return;
    szuflada.close();
    kontekst.append(panelKontekstu);
    otwierajacyPasek?.setAttribute('aria-expanded', 'false');
    if (przywrocFokus) {
      const cel = otwierajacyPasek?.getClientRects().length
        ? otwierajacyPasek
        : (widocznyPrzycisk(przyciskiPaska) ?? widocznyPrzycisk(przyciskiSchowania));
      cel?.focus({ preventScroll: true });
    }
  }

  function przelaczPasek(przycisk = widocznyPrzycisk(przyciskiPaska)) {
    if (waskiEkran.matches && szuflada.open) {
      zamknijSzuflade();
      return;
    }

    if (waskiEkran.matches) {
      otwierajacyPasek = przycisk;
      przycisk?.setAttribute('aria-expanded', 'true');
      szuflada.append(panelKontekstu);
      szuflada.showModal();
    } else {
      const schowany = uklad.classList.toggle('bez-kontekstu');
      const stan = schowany ? 'schowany' : 'otwarty';
      zapisPaska = zapisPaska
        .then(() =>
          fetch('/wiadomosci/pasek', {
            method: 'POST',
            body: new URLSearchParams({ stan }),
            keepalive: true,
          }),
        )
        .catch(() => {});
      if (schowany) {
        widocznyPrzycisk(przyciskiPaska)?.focus({ preventScroll: true });
        return;
      }
    }

    const sekcja = przycisk?.dataset.sekcja && document.getElementById(przycisk.dataset.sekcja);
    (sekcja || widocznyPrzycisk(przyciskiSchowania))?.focus({ preventScroll: true });
    if (!sekcja) return;
    sekcja.scrollIntoView({ block: 'start', behavior: 'instant' });
    clearTimeout(czasPodswietlenia);
    podswietlenie?.classList.remove('kontekst-podswietlona');
    podswietlenie = sekcja;
    sekcja.classList.add('kontekst-podswietlona');
    czasPodswietlenia = setTimeout(() => sekcja.classList.remove('kontekst-podswietlona'), 1000);
  }

  if (kontekst) {
    for (const przycisk of przyciskiPaska) {
      przycisk.addEventListener('click', () => przelaczPasek(przycisk));
    }
    for (const przycisk of przyciskiSchowania) {
      przycisk.addEventListener('click', () => przelaczPasek());
    }
    szuflada.addEventListener('cancel', (event) => {
      event.preventDefault();
      zamknijSzuflade();
    });
    szuflada.addEventListener('click', (event) => {
      if (event.target === szuflada) zamknijSzuflade();
    });
    waskiEkran.addEventListener('change', () => zamknijSzuflade());
  }

  document.addEventListener('keydown', (event) => {
    const otwartyDialog = root.querySelector('dialog[open]');
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      (otwartyDialog && (otwartyDialog !== szuflada || event.key !== ']'))
    )
      return;
    if (event.key === 'Enter' && event.ctrlKey && !event.altKey && event.target === pole) {
      event.preventDefault();
      if (!form.querySelector('[type=submit]').disabled) form.requestSubmit();
      return;
    }
    if (
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.target.closest?.('input, textarea, select, [contenteditable], [role="textbox"], [popover]')
    )
      return;
    const klawisz = event.key.toLowerCase();
    if (klawisz === ']' && kontekst && !event.repeat) {
      event.preventDefault();
      przelaczPasek();
    } else if (klawisz === 'j' || klawisz === 'k') {
      const linki = [...root.querySelectorAll('.watek-link')];
      const indeks = linki.findIndex((a) => a.getAttribute('aria-current') === 'page');
      const cel = linki[indeks + (klawisz === 'j' ? 1 : -1)];
      if (cel) {
        event.preventDefault();
        cel.click();
      }
    } else if (klawisz === 'r' && pole) {
      event.preventDefault();
      pole.focus();
    } else if (klawisz === 'e' && !event.repeat) {
      root.querySelector('[data-zamknij-rozmowe]')?.requestSubmit();
    } else if (klawisz === 'a' && !event.repeat) {
      const biore = root.querySelector('[data-biore]');
      if (biore) {
        event.preventDefault();
        biore.form.requestSubmit(biore);
      }
    } else if (klawisz === '?' && menuSkrotow) {
      event.preventDefault();
      menuSkrotow.showModal();
    }
  });

  const kluczSzkicu = (id) => 'oms-message-draft:' + id;
  const przyjeta = root.querySelector('[data-przyjety-szkic]');
  if (przyjeta) {
    const klucz = kluczSzkicu(przyjeta.dataset.przyjetySzkic);
    const tresc = przyjeta.dataset.przyjetaTresc;
    try {
      // Po zapisaniu dowodu treść można odzyskać na serwerze. W innej karcie mógł już powstać nowy szkic.
      if (sessionStorage.getItem(klucz) === tresc) {
        if (localStorage.getItem(klucz) === tresc) localStorage.removeItem(klucz);
        sessionStorage.removeItem(klucz);
      }
    } catch {}
  }

  // Przypisanie idzie zwykłym POST-em z przeładowaniem, więc „Cofnij” musi przeżyć nawigację:
  // poprzednią wartość odkładamy w sessionStorage i pokazujemy toast na stronie, na którą wróciliśmy.
  const KLUCZ_PRZYPISANIA = 'oms-przypisanie-cofnij';
  const sciezka = (akcja) => new URL(akcja, location.href).pathname;
  root.addEventListener('submit', (event) => {
    const formularz = event.target.closest?.('[data-przypisz]');
    const przycisk = event.submitter;
    if (!formularz || !przycisk?.name) return;
    const poprzednie = formularz.dataset.poprzednie;
    if (poprzednie !== undefined && przycisk.value === poprzednie) {
      event.preventDefault();
      formularz.closest('[popover]')?.hidePopover();
      return;
    }
    try {
      sessionStorage.setItem(
        KLUCZ_PRZYPISANIA,
        JSON.stringify({
          adres: sciezka(formularz.action),
          poprzednie,
          komunikat: przycisk.dataset.komunikat,
          at: Date.now(),
        }),
      );
    } catch {}
  });
  const toastPrzypisania = root.querySelector('[data-toast-przypisania]');
  if (toastPrzypisania) {
    let wpis = null;
    try {
      wpis = JSON.parse(sessionStorage.getItem(KLUCZ_PRZYPISANIA) || 'null');
      sessionStorage.removeItem(KLUCZ_PRZYPISANIA);
    } catch {}
    const cofnij = toastPrzypisania.querySelector('form');
    if (wpis?.komunikat && wpis.adres === sciezka(cofnij.action) && Date.now() - wpis.at < 15000) {
      toastPrzypisania.querySelector('#przypisanie-opis').textContent = wpis.komunikat;
      // Do wyłączonego konta nie da się wrócić — wtedy sam komunikat, bez „Cofnij”.
      cofnij.hidden = wpis.poprzednie === undefined;
      cofnij.elements.konto.value = wpis.poprzednie ?? '';
      const postep = toastPrzypisania.querySelector('progress');
      const ograniczonyRuch = matchMedia('(prefers-reduced-motion: reduce)');
      const CZAS = 6000;
      let zostalo = CZAS;
      let ostatnio = performance.now();
      let wstrzymany = false;
      const tik = () => {
        const teraz = performance.now();
        if (!wstrzymany) zostalo -= teraz - ostatnio;
        ostatnio = teraz;
        if (zostalo <= 0) {
          clearInterval(zegarToastu);
          toastPrzypisania.hidePopover();
          toastPrzypisania.hidden = true;
          return;
        }
        postep.value = ograniczonyRuch.matches ? Math.ceil(zostalo / 1000) : zostalo / 1000;
      };
      // Czytający „Cofnij” z klawiatury nie może stracić przycisku w pół drogi.
      toastPrzypisania.addEventListener('focusin', () => (wstrzymany = true));
      toastPrzypisania.addEventListener('focusout', () => (wstrzymany = false));
      toastPrzypisania.addEventListener('pointerenter', () => (wstrzymany = true));
      toastPrzypisania.addEventListener(
        'pointerleave',
        () => (wstrzymany = toastPrzypisania.contains(document.activeElement)),
      );
      toastPrzypisania.hidden = false;
      toastPrzypisania.showPopover();
      const zegarToastu = setInterval(tik, 100);
    }
  }
  if (!form) return;

  const klucz = kluczSzkicu(form.dataset.draftKey);
  const stan = form.querySelector('#m-draft-status');
  const licznik = form.querySelector('#m-count');
  const wyslij = form.querySelector('[type=submit]');
  function zapiszSzkic() {
    try {
      if (pole.value) localStorage.setItem(klucz, pole.value);
      else localStorage.removeItem(klucz);
    } catch {
      stan.textContent = 'Przeglądarka blokuje zapis szkicu.';
    }
  }
  function znaki() {
    licznik.textContent = pole.value.length + ' / ' + pole.maxLength;
    licznik.classList.toggle('blisko', pole.value.length > pole.maxLength * 0.9);
    pole.setCustomValidity(
      pole.value.length > pole.maxLength ? 'Skróć odpowiedź do ' + pole.maxLength + ' znaków.' : '',
    );
  }
  try {
    if (!pole.value) pole.value = localStorage.getItem(klucz) ?? '';
  } catch {}
  znaki();
  let ustawionoKursor = document.activeElement === pole;
  pole.addEventListener('focus', () => {
    ustawionoKursor = true;
  });
  pole.addEventListener('input', () => {
    znaki();
    zapiszSzkic();
  });
  root.querySelector('[data-wstaw-szablon]')?.addEventListener('submit', (event) => {
    if (event.defaultPrevented) event.currentTarget.closest('[popover]').hidePopover?.();
  });
  const toast = root.querySelector('[data-toast-odpowiedzi]');
  let czasToastu;
  function pokazToast(komunikat) {
    clearTimeout(czasToastu);
    toast.hidden = false;
    toast.showPopover?.();
    toast.textContent = komunikat;
    czasToastu = setTimeout(() => {
      toast.hidePopover?.();
      toast.hidden = true;
      toast.textContent = '';
    }, 3500);
  }

  root.querySelectorAll('[data-wstaw]').forEach((przycisk) => {
    let czasPotwierdzenia;
    przycisk.addEventListener('click', () => {
      const { selectionStart, selectionEnd, value, maxLength } = pole;
      const { wstaw, wstawCo } = przycisk.dataset;
      const { od, do: koniec, tekst } = zakresWstawienia(value, wstaw, selectionStart, selectionEnd, ustawionoKursor);
      const szufladaOtwarta = szuflada?.open;
      if (value.length - (koniec - od) + tekst.length > maxLength) {
        zamknijSzuflade({ przywrocFokus: false });
        pole.focus();
        stan.textContent = 'Brak miejsca na wstawienie danych. Skróć odpowiedź.';
        return;
      }
      pole.setRangeText(tekst, od, koniec, 'end');
      zamknijSzuflade({ przywrocFokus: false });
      pole.focus();
      stan.textContent = '';
      pole.dispatchEvent(new Event('input'));
      if (szufladaOtwarta) {
        pokazToast('Wstawiono: ' + wstawCo);
      } else {
        clearTimeout(czasPotwierdzenia);
        przycisk.classList.add('wstawiono');
        czasPotwierdzenia = setTimeout(() => przycisk.classList.remove('wstawiono'), 1200);
      }
    });
  });
  form.addEventListener('submit', () => {
    zapiszSzkic();
    try {
      sessionStorage.setItem(klucz, pole.value);
    } catch {}
    wyslij.disabled = true;
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && wyslij.disabled) {
      try {
        if (sessionStorage.getItem(klucz) === null) {
          pole.value = localStorage.getItem(klucz) ?? '';
          ustawionoKursor = false;
        }
      } catch {}
      znaki();
    }
    wyslij.disabled = false;
  });

  const plikiInput = form.querySelector('#m-files');
  const zalacz = form.querySelector('[data-message-attach]');
  const listaPlikow = form.querySelector('#zal-wybrane');
  const ramka = form.querySelector('.ramka-pisz');
  let pliki = [];
  plikiInput.hidden = true;
  form.querySelector('label[for="m-files"]').hidden = true;
  zalacz.hidden = false;
  zalacz.addEventListener('click', () => plikiInput.click());
  function odswiezPliki() {
    const transfer = new DataTransfer();
    listaPlikow.replaceChildren();
    pliki.forEach((plik, i) => {
      transfer.items.add(plik);
      const li = document.createElement('li');
      const usun = document.createElement('button');
      usun.type = 'button';
      usun.textContent = '×';
      usun.setAttribute('aria-label', 'Usuń załącznik ' + plik.name);
      usun.addEventListener('click', () => {
        pliki.splice(i, 1);
        odswiezPliki();
        (listaPlikow.querySelectorAll('button')[Math.min(i, pliki.length - 1)] ?? zalacz).focus();
      });
      li.append(plik.name, usun);
      listaPlikow.append(li);
    });
    plikiInput.files = transfer.files;
  }
  function dodajPliki(wybrane) {
    const razem = pliki.slice();
    for (const plik of wybrane) {
      if (!razem.some((p) => p.name === plik.name && p.size === plik.size && p.lastModified === plik.lastModified))
        razem.push(plik);
    }
    if (
      razem.length > 5 ||
      razem.some((p) => !p.size || p.size > 5 * 1024 ** 2) ||
      razem.reduce((suma, p) => suma + p.size, 0) > 20 * 1024 ** 2
    ) {
      stan.textContent = 'Nie dodano plików. Sprawdź limity załączników. Puste pliki są niedozwolone.';
      odswiezPliki();
      return false;
    }
    pliki = razem;
    stan.textContent = '';
    odswiezPliki();
    return true;
  }

  const przyciskPdf = root.querySelector('[data-dolacz-pdf]');
  if (przyciskPdf) {
    const stanPdf = root.querySelector('[data-stan-pdf]');
    let dolaczonyPdf;
    przyciskPdf.addEventListener('click', async () => {
      if (pliki.includes(dolaczonyPdf)) {
        stanPdf.textContent = 'PDF tej faktury jest już dołączony.';
        return;
      }
      const { dolaczPdf, nazwaPdf } = przyciskPdf.dataset;
      przyciskPdf.disabled = true;
      stanPdf.textContent = '';
      try {
        const odpowiedz = await fetch(dolaczPdf);
        if (!odpowiedz.ok || !odpowiedz.headers.get('Content-Type')?.startsWith('application/pdf')) {
          throw new Error('Nie udało się pobrać PDF faktury.');
        }
        const pdf = new File([await odpowiedz.blob()], nazwaPdf, { type: 'application/pdf' });
        if (!dodajPliki([pdf])) {
          if (szuflada?.open) stanPdf.textContent = stan.textContent;
          return;
        }
        dolaczonyPdf = pdf;
        if (waskiEkran.matches) {
          zamknijSzuflade();
          pokazToast('Dołączono ' + nazwaPdf + ' do odpowiedzi');
        } else {
          stanPdf.textContent = 'Dołączono PDF faktury do odpowiedzi.';
        }
      } catch {
        stanPdf.textContent = 'Nie udało się pobrać PDF faktury.';
      } finally {
        przyciskPdf.disabled = false;
      }
    });
  }
  plikiInput.addEventListener('change', () => dodajPliki(plikiInput.files));
  ramka.addEventListener('dragover', (event) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    ramka.classList.add('upuszczanie');
  });
  ramka.addEventListener('dragleave', (event) => {
    if (!ramka.contains(event.relatedTarget)) ramka.classList.remove('upuszczanie');
  });
  ramka.addEventListener('drop', (event) => {
    ramka.classList.remove('upuszczanie');
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    dodajPliki(event.dataTransfer.files);
  });
})();
