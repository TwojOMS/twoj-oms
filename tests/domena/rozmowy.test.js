import { describe, expect, it } from 'vitest';
import {
  czekaOd,
  filtruj,
  medianaPierwszejOdpowiedzi,
  pasTerminu,
  pilnosc,
  PROGI,
  rodzaj,
  RODZAJE,
  sortuj,
  trwanie,
  zakladka,
  ZAKLADKI,
} from '../../src/domena/rozmowy.js';

it('filtr Moje porównuje osobę prowadzącą, a nie osobę zapisującą przypisanie', () => {
  const moja = { przypisanie: { kontoId: 1, czynne: true, przypisal: { kontoId: 2 } } };
  const cudza = { przypisanie: { kontoId: 2, czynne: true, przypisal: { kontoId: 1 } } };
  expect(filtruj([moja, cudza], { kto: 'moje', kontoId: 1 })).toEqual([moja]);
});

it('filtr Nieprzypisane uwzględnia brak wiersza i zdjęcie przypisania', () => {
  const brak = { przypisanie: null };
  const zdjete = { przypisanie: { kontoId: null, czynne: false } };
  const przypisana = { przypisanie: { kontoId: 1, czynne: true } };
  expect(filtruj([brak, zdjete, przypisana], { kto: 'nieprzypisane' })).toEqual([brak, zdjete]);
});

it('rozmowa z wyłączonym kontem jest w Nieprzypisane i znika z Moje', () => {
  const wylaczona = { przypisanie: { kontoId: 1, czynne: false } };
  const czynna = { przypisanie: { kontoId: 1, czynne: true } };
  expect(filtruj([wylaczona, czynna], { kto: 'nieprzypisane' })).toEqual([wylaczona]);
  expect(filtruj([wylaczona, czynna], { kto: 'moje', kontoId: 1 })).toEqual([czynna]);
});

const godzina = 3_600_000;
const minuta = 60_000;
const teraz = new Date('2026-01-15T00:00:00Z');
const za = (ms) => new Date(teraz.getTime() + ms).toISOString();
const at = (czas) => `2026-01-15T${czas}:00Z`;
const kup = (czas) => ({ odKupujacego: true, at: at(czas) });
const my = (czas) => ({ odKupujacego: false, at: at(czas) });

describe('pas terminu sprawy', () => {
  const dyskusja = { rodzaj: 'dyskusja', termin: za(28 * godzina), terminOd: za(-28 * godzina) };

  it('pokazuje termin dyskusji w Warszawie, pozostały czas, postęp i opis', () => {
    expect(pasTerminu(dyskusja, teraz)).toEqual({
      doKiedy: '16.01, 05:00',
      zostalo: '1 dzień 4 godz.',
      procent: 50,
      opis: 'Allegro rozstrzygnie dyskusję, jeśli nie odpowiesz',
      lagodny: false,
    });
  });

  it('pokazuje łagodny pas reklamacji i odmienia dni', () => {
    expect(pasTerminu({ ...dyskusja, rodzaj: 'reklamacja', termin: za(50 * godzina) }, teraz)).toMatchObject({
      zostalo: '2 dni 2 godz.',
      opis: 'termin ustawowy na odpowiedź na reklamację: 14 dni',
      lagodny: true,
    });
  });

  it('pomija postęp bez daty rozpoczęcia sprawy', () => {
    expect(pasTerminu({ rodzaj: 'dyskusja', termin: dyskusja.termin }, teraz)?.procent).toBeNull();
  });

  it.each([
    [35 * minuta, '35 min'],
    [4 * godzina + 5 * minuta, '4 godz. 5 min'],
    [12 * godzina, '12 godz.'],
  ])('pokazuje krótki czas do terminu (%s ms)', (ms, zostalo) => {
    expect(pasTerminu({ ...dyskusja, termin: za(ms) }, teraz)?.zostalo).toBe(zostalo);
  });

  it('utrzymuje postęp w przedziale od początku do upływu terminu', () => {
    expect(pasTerminu(dyskusja, new Date(za(-30 * godzina)))?.procent).toBe(0);
    expect(pasTerminu(dyskusja, new Date(za(30 * godzina)))).toMatchObject({
      zostalo: 'termin minął',
      procent: 100,
    });
  });

  it('zwraca null bez terminu', () => {
    expect(pasTerminu({ ...dyskusja, termin: null }, teraz)).toBeNull();
  });
});

describe('zakładka i rodzaj rozmowy', () => {
  it('udostępnia zakładki i ich etykiety w kolejności ekranu', () => {
    expect(ZAKLADKI).toEqual([
      ['do-odpowiedzi', 'Do odpowiedzi'],
      ['po-autoresponderze', 'Po autoresponderze'],
      ['zalatwione', 'Załatwione'],
    ]);
  });

  it.each([
    ['czeka', 'do-odpowiedzi'],
    ['formulka', 'po-autoresponderze'],
    ['zalatwione', 'zalatwione'],
  ])('mapuje stan %s na %s', (stan, wynik) => {
    expect(zakladka(stan)).toBe(wynik);
  });

  it('udostępnia rodzaje rozmów w kolejności filtra', () => {
    expect(RODZAJE).toEqual(['wiadomosc', 'pytanie', 'dyskusja', 'reklamacja']);
  });

  it.each([
    [{ typWiadomosci: 'MESSAGE' }, 'wiadomosc'],
    [{ typWiadomosci: 'ASK_QUESTION' }, 'pytanie'],
    [{ typSprawy: 'DISPUTE' }, 'dyskusja'],
    [{ typSprawy: 'CLAIM' }, 'reklamacja'],
    [{ typWiadomosci: 'NIEZNANY_TYP' }, 'wiadomosc'],
  ])('mapuje typ %j na %s', (typ, wynik) => {
    expect(rodzaj(typ)).toBe(wynik);
  });
});

describe('oczekiwanie na odpowiedź', () => {
  it('liczy czas od pierwszej wiadomości kupującego w rozmowie bez odpowiedzi', () => {
    expect(czekaOd([kup('10:00'), kup('10:05')])).toBe(at('10:00'));
  });

  it('liczy czas od pierwszej wiadomości kupującego po naszej ostatniej odpowiedzi', () => {
    expect(czekaOd([kup('10:00'), my('11:00'), kup('12:00'), kup('12:30')])).toBe(at('12:00'));
  });

  it('zwraca null, gdy ostatnia wiadomość jest nasza lub nie ma wiadomości', () => {
    expect(czekaOd([kup('10:00'), my('11:00')])).toBeNull();
    expect(czekaOd([])).toBeNull();
  });
});

describe('pilność rozmowy', () => {
  it('zamknięta rozmowa ma zwykłą pilność nawet po terminie', () => {
    expect(pilnosc(null, za(-minuta), teraz, true)).toBe('zwykla');
  });

  it('udostępnia progi dla ekranu', () => {
    expect(PROGI).toEqual({ uwagaH: 4, pilnaH: 24, terminPilnyH: 36 });
  });

  it.each([
    ['czeka 3 h 59 min', za(-4 * godzina + minuta), null, 'zwykla'],
    ['czeka 4 h', za(-4 * godzina), null, 'uwaga'],
    ['czeka 23 h 59 min', za(-24 * godzina + minuta), null, 'uwaga'],
    ['czeka 24 h', za(-24 * godzina), null, 'pilna'],
    ['czeka 1 h, termin za 35 h', za(-godzina), za(35 * godzina), 'pilna'],
    ['czeka 1 h, termin za 36 h', za(-godzina), za(36 * godzina), 'zwykla'],
    ['czeka 1 h, termin za 37 h', za(-godzina), za(37 * godzina), 'zwykla'],
    ['brak oczekiwania i terminu', null, null, 'zwykla'],
    ['termin minął', za(-godzina), za(-minuta), 'pilna'],
  ])('ocenia pilność, gdy %s', (_opis, czekaOdIso, terminIso, wynik) => {
    expect(pilnosc(czekaOdIso, terminIso, teraz)).toBe(wynik);
  });
});

describe('filtrowanie rozmów', () => {
  const zalatwiona = {
    zakladka: 'zalatwione',
    kanal: 'email',
    rodzaj: 'pytanie',
    rozmowca: 'Łucja',
    ostatniaTresc: 'Abażur lniany',
    zamowienieId: 'ZAM-FIKCYJNE',
    maZalaczniki: true,
  };
  const oczekujaca = {
    zakladka: 'do-odpowiedzi',
    kanal: 'erli',
    rodzaj: 'wiadomosc',
    rozmowca: 'lampa-cma-fan',
    ostatniaTresc: 'Klosz opalowy',
    zamowienieId: null,
    maZalaczniki: false,
  };
  const rozmowy = [zalatwiona, oczekujaca];

  it.each(['abażur', 'ŁUCJA', 'zam-fikcyjne'])('szuka %s również poza wybraną zakładką', (q) => {
    expect(filtruj(rozmowy, { zakladka: 'do-odpowiedzi', q })).toEqual([zalatwiona]);
  });

  it('filtruje po kanale i rodzaju także podczas wyszukiwania', () => {
    expect(filtruj(rozmowy, { kanal: 'email' })).toEqual([zalatwiona]);
    expect(filtruj(rozmowy, { rodzaj: 'wiadomosc' })).toEqual([oczekujaca]);
    expect(filtruj(rozmowy, { kanal: 'erli', rodzaj: 'pytanie', q: 'abażur' })).toEqual([]);
  });

  it('filtruje po zakładce i obecności załączników', () => {
    expect(filtruj(rozmowy, { zakladka: 'do-odpowiedzi', q: '' })).toEqual([oczekujaca]);
    expect(filtruj(rozmowy, { zalaczniki: true })).toEqual([zalatwiona]);
  });

  it('pomija puste i niepodane filtry', () => {
    expect(filtruj(rozmowy)).toEqual(rozmowy);
    expect(filtruj(rozmowy, { zakladka: '', kanal: '', rodzaj: '', zalaczniki: false, q: ' ' })).toEqual(rozmowy);
  });
});

describe('sortowanie rozmów', () => {
  const najblizszy = { czekaOd: null, ostatniaAt: at('10:00'), termin: at('15:00') };
  const pozniejszy = { czekaOd: at('08:00'), ostatniaAt: at('11:00'), termin: at('16:00') };
  const czekaDluzej = { czekaOd: at('09:00'), ostatniaAt: at('09:00'), termin: null };
  const czekaKrocej = { czekaOd: at('10:00'), ostatniaAt: at('10:00'), termin: null };
  const nowsza = { czekaOd: null, ostatniaAt: at('14:00'), termin: null };
  const starsza = { czekaOd: null, ostatniaAt: at('13:00'), termin: null };
  const rozmowy = Object.freeze([starsza, pozniejszy, czekaKrocej, nowsza, najblizszy, czekaDluzej]);

  it('sortuje po terminie, a rozmowy bez terminu umieszcza na końcu według oczekiwania', () => {
    expect(sortuj(rozmowy, 'termin')).toEqual([najblizszy, pozniejszy, czekaDluzej, czekaKrocej, nowsza, starsza]);
  });

  it('sortuje według oczekiwania, a rozmowy bez oczekiwania według ostatniej wiadomości', () => {
    expect(sortuj(rozmowy, 'najdluzej')).toEqual([pozniejszy, czekaDluzej, czekaKrocej, nowsza, starsza, najblizszy]);
  });

  it('sortuje od najnowszej wiadomości bez zmiany wejścia', () => {
    expect(sortuj(rozmowy, 'najnowsze')).toEqual([nowsza, starsza, pozniejszy, czekaKrocej, najblizszy, czekaDluzej]);
    expect(rozmowy).toEqual([starsza, pozniejszy, czekaKrocej, nowsza, najblizszy, czekaDluzej]);
  });
});

describe('mediana pierwszej odpowiedzi', () => {
  const odIso = at('08:00');
  const watek = (id, ...wiadomosci) =>
    wiadomosci.map((wiadomosc) => ({ watek: id, autoresponder: false, ...wiadomosc }));

  it('zwraca 2 h dla odpowiedzi po 1 h, 2 h i 10 h', () => {
    expect(
      medianaPierwszejOdpowiedzi(
        [
          ...watek('a', kup('08:00'), my('09:00')),
          ...watek('b', kup('08:00'), my('10:00')),
          ...watek('c', kup('08:00'), my('18:00')),
        ],
        odIso,
      ),
    ).toBe('2 h');
  });

  it('pomija wątek bez odpowiedzi', () => {
    expect(
      medianaPierwszejOdpowiedzi([...watek('a', kup('08:00')), ...watek('b', kup('08:00'), my('09:00'))], odIso),
    ).toBe('1 h');
  });

  it('pomija odpowiedź autorespondera', () => {
    expect(
      medianaPierwszejOdpowiedzi(watek('a', kup('08:00'), { ...my('08:05'), autoresponder: true }, my('08:35')), odIso),
    ).toBe('35 min');
  });

  it('liczy od pierwszej wiadomości kupującego w oknie do pierwszej późniejszej odpowiedzi', () => {
    expect(
      medianaPierwszejOdpowiedzi(
        watek('a', my('15:00'), kup('07:00'), kup('08:30'), my('08:10'), my('09:30'), kup('09:00')),
        odIso,
      ),
    ).toBe('1 h');
  });

  it('uśrednia dwie środkowe wartości przy parzystej liczbie odpowiedzi', () => {
    expect(
      medianaPierwszejOdpowiedzi(
        [...watek('a', kup('08:00'), my('08:30')), ...watek('b', kup('08:00'), my('08:40'))],
        odIso,
      ),
    ).toBe('35 min');
  });

  it('zwraca kreskę przy braku danych', () => {
    expect(medianaPierwszejOdpowiedzi([], odIso)).toBe('—');
    expect(medianaPierwszejOdpowiedzi(watek('a', kup('07:00'), my('09:00')), odIso)).toBe('—');
  });
});

it.each([
  [59_000, 'przed chwilą'],
  [59 * minuta, '59 min'],
  [25 * godzina, '1 d 1 h'],
])('formatuje %d ms jako %s', (ms, wynik) => {
  expect(trwanie(ms)).toBe(wynik);
});
