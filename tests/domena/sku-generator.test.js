import { describe, expect, it } from 'vitest';
import { proponujSku } from '../../src/domena/sku-generator.js';

const karta = (id, nazwa, kategoria_glowna) => ({ id, nazwa, kategoria_glowna });
const numery = (karty, wzorzec, zajete) => proponujSku(karty, wzorzec, zajete).map((p) => p.sku);

describe('pola wzorca SKU', () => {
  it.each([
    ['Klosze i abażury', 'KLO'],
    ['Lampy sufitowe', 'LAM'],
    ['Ał', 'AL'],
    ['Ż Ł Ć', 'ZLC'],
    [null, 'BEZ'],
  ])('skraca znormalizowaną kategorię %s do %s', (kategoria, oczekiwany) => {
    expect(numery([karta(1, 'Lampa wisząca Orbis', kategoria)], '{kat}')).toEqual([oczekiwany]);
  });

  it.each([
    ['Lampa wisząca Orbis', 'LAMPA'],
    ['Abażur lniany 30 cm', 'ABAZU'],
    ['Kos', 'KOS'],
    ['A4 ramka', 'A4RAM'],
    ['Łąka', 'LAKA'],
    ['☀☁', 'KARTA'],
    ['', 'KARTA'],
  ])('skraca znormalizowaną nazwę %s do %s', (nazwa, oczekiwany) => {
    expect(numery([karta(1, nazwa, 'Lampy sufitowe')], '{nazwa}')).toEqual([oczekiwany]);
  });

  it('odmawia dla pola zapisanego wielkimi literami i wymienia wszystkie dostępne pola', () => {
    expect(() => proponujSku([], '{KAT}-{nnn}')).toThrow(
      /Wzorzec zna wyłącznie .*\{kategoria\}.*\{kat\}.*\{nazwa\}.*\{nnn\}.*\{KAT\}.*nie znam/u,
    );
  });

  it('odmawia wielu kartom, gdy we wzorcu z nazwą brakuje licznika', () => {
    const karty = [karta(1, 'Lampa sufitowa'), karta(2, 'Lampa wisząca Orbis')];
    expect(() => proponujSku(karty, '{nazwa}')).toThrow(/Wzorzec bez \{nnn\}/u);
  });

  it('odmawia dla wzorca, który po normalizacji nie daje żadnego znaku SKU', () => {
    expect(() => proponujSku([], '###')).toThrow(/nie daje ani jednego znaku/u);
  });
});

describe('liczniki SKU', () => {
  it('łączy kategorie o tym samym skrócie w jeden ciąg w kolejności nazw', () => {
    const karty = [
      karta(3, 'Klosz szklany', 'Klosze'),
      karta(2, 'Klosz mleczny', 'Kloszowe lampy'),
      karta(1, 'Abażur lniany 30 cm', 'Klosze'),
    ];
    const propozycje = proponujSku(karty, '{kat}-{nnn}');
    expect(propozycje.map(({ id, sku }) => [id, sku])).toEqual([
      [1, 'KLO-001'],
      [2, 'KLO-002'],
      [3, 'KLO-003'],
    ]);
  });

  it('dzieli jedną kategorię na ciągi według skrótu nazwy i pomija zajęte numery', () => {
    const karty = [
      karta(3, 'Lampa wisząca Orbis', 'Lampy sufitowe'),
      karta(2, 'Lampa sufitowa', 'Lampy sufitowe'),
      karta(1, 'Abażur lniany 30 cm', 'Lampy sufitowe'),
    ];
    expect(numery(karty, 'LMP-{nazwa}-{nnn}')).toEqual(['LMP-ABAZU-001', 'LMP-LAMPA-001', 'LMP-LAMPA-002']);
    expect(numery(karty, 'LMP-{nazwa}-{nnn}', ['lmp-lampa-001'])).toEqual([
      'LMP-ABAZU-001',
      'LMP-LAMPA-002',
      'LMP-LAMPA-003',
    ]);
  });
});
