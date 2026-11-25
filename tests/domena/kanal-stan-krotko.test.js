import { expect, it } from 'vitest';
import { stanKanalu } from '../../src/domena/kanal-stan.js';
import { ostrzezeniaKanalow } from '../../src/domena/ostrzezenia.js';

const kanal = { kanal: 'allegro-lampy', polaczony: true };
const skutki = 'nie pobiera zamówień, nie odsyła statusów i nie nada paczki ani nie wyśle faktury';
const przypadki = [
  {
    stan: 'połączony z błędem',
    wejscie: { ...kanal, ostatniBlad: 'invalid_grant' },
    powod: `Kanał allegro-lampy ${skutki}. Połączenie z Allegro wygasło i panel sam z tego nie wyjdzie.`,
    krotko: 'Kanał allegro-lampy nie działa — połączenie z Allegro wygasło. Połącz kanał ponownie.',
    oPolowe: true,
  },
  {
    stan: 'niepołączony',
    wejscie: { ...kanal, polaczony: false },
    powod: `Kanał allegro-lampy nie jest połączony z Allegro, więc ${skutki}.`,
    krotko: 'Kanał allegro-lampy nie działa — nie jest połączony z Allegro. Połącz kanał.',
    oPolowe: true,
  },
  {
    stan: 'brak wejścia',
    wejscie: null,
    powod: 'Panel nie zna stanu tego kanału — połącz go z Allegro.',
    krotko: 'Kanał Allegro nie działa — panel nie zna jego stanu. Połącz kanał.',
    oPolowe: false,
  },
  {
    stan: 'kolizja kont',
    wejscie: { ...kanal, kolizjaKonta: true, kontoAllegro: '123' },
    powod:
      'Kanał allegro-lampy jest powiązany z kontem Allegro 123, ' +
      'a na tym samym koncie wisi już inny kanał — dwa kanały to mają być dwa konta. ' +
      'Dopóki tak jest, panel ściąga CUDZE zamówienia pod tą nazwą: dubluje je razem ' +
      'z płatnościami i przesuwa kursor, przez co prawdziwe zamówienia zostają pominięte. ' +
      'Zanim przewiążesz: wyloguj się z Allegro w przeglądarce, bo inaczej powiążesz go ' +
      'z tym samym kontem jeszcze raz.',
    krotko:
      'Kanał allegro-lampy pobiera cudze zamówienia — to samo konto Allegro ma inny kanał. ' +
      'Przed ponownym połączeniem wyloguj się z Allegro.',
    oPolowe: true,
  },
  {
    stan: 'uprzedzenie',
    wejscie: { ...kanal, zostaloDni: 7, refreshWygasaAt: '2026-11-27T09:00:00.000Z' },
    powod:
      'Kanał allegro-lampy: połączenie z Allegro wygasa 2026-11-27 (za 7 dni) — po tym terminie przestanie działać.',
    krotko:
      'Kanał allegro-lampy: połączenie z Allegro wygasa 27.11.2026 (za 7 dni). Połącz kanał ponownie przed tym dniem.',
    oPolowe: false,
  },
];

it.each(przypadki)('$stan zachowuje pełny powód i ma osobny krótki tekst', ({ wejscie, powod, krotko }) => {
  expect(stanKanalu(wejscie)).toMatchObject({ powod, krotko });
});

it.each(przypadki)('$stan skraca tekst powiadomienia', ({ wejscie, krotko, oPolowe }) => {
  const stan = stanKanalu(wejscie);
  const przedrostek = stan.pilne ? 'Kanał nie działa' : 'Kanał wkrótce przestanie działać';
  const naprawa = stan.wolnoWiazac ? ' Naprawa: połączenie kanału z Allegro na nowo.' : '';
  const poprzedni = `${przedrostek}: ${stan.powod}${naprawa}`;
  const [wiersz] = ostrzezeniaKanalow({ kanaly: [stan] });
  // Dla pozostałych przypadków dosłowne teksty wyznaczają osiągalny limit.
  const limit = Math.min(Math.max(120, krotko.length), oPolowe ? poprzedni.length / 2 : poprzedni.length - 1);
  expect(wiersz.tekst.length).toBeLessThanOrEqual(limit);
  expect(wiersz.tekst).toBe(krotko);
});
