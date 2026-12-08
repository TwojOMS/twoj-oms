import { describe, expect, it } from 'vitest';
import { czyDzienRoboczy, czySwieto, dniRoboczeMiedzy, dodajDniRobocze } from '../../src/domena/dni-robocze.ts';

describe('polski kalendarz dni roboczych', () => {
  it.each(['01-01', '01-06', '05-01', '05-03', '08-15', '11-01', '11-11', '12-25', '12-26'])(
    'uwzględnia święto stałe %s',
    (data) => {
      expect(czySwieto(`2026-${data}`)).toBe(true);
      expect(czyDzienRoboczy(`2026-${data}`)).toBe(false);
    },
  );

  it('uwzględnia Wigilię od 2025 roku', () => {
    expect(czySwieto('2024-12-24')).toBe(false);
    expect(czyDzienRoboczy('2024-12-24')).toBe(true);
    expect(czySwieto('2025-12-24')).toBe(true);
    expect(czyDzienRoboczy('2025-12-24')).toBe(false);
  });

  it('dodaje siedem dni roboczych przez Wigilię, Boże Narodzenie i weekendy', () => {
    expect(czyDzienRoboczy('2026-12-24')).toBe(false);
    expect(czyDzienRoboczy('2026-12-25')).toBe(false);
    expect(czyDzienRoboczy('2026-12-26')).toBe(false);
    expect(dodajDniRobocze('2026-12-18', 7)).toBe('2026-12-31');
    expect(dniRoboczeMiedzy('2026-12-18', '2026-12-31')).toBe(7);
  });

  it('wyznacza Wielkanoc i Poniedziałek Wielkanocny', () => {
    expect(czySwieto('2027-03-28')).toBe(true);
    expect(czySwieto('2027-03-29')).toBe(true);
    expect(czyDzienRoboczy('2027-03-29')).toBe(false);
    expect(czySwieto('2027-04-04')).toBe(false);
    expect(dodajDniRobocze('2027-03-26', 1)).toBe('2027-03-30');
  });

  it('wyznacza Zielone Świątki i Boże Ciało', () => {
    expect(czySwieto('2027-05-16')).toBe(true);
    expect(czySwieto('2027-05-27')).toBe(true);
    expect(czyDzienRoboczy('2027-05-27')).toBe(false);
  });

  it('pomija niedzielne święto bez przenoszenia go na poniedziałek', () => {
    expect(czySwieto('2026-05-03')).toBe(true);
    expect(dodajDniRobocze('2026-04-30', 1)).toBe('2026-05-04');
    expect(dniRoboczeMiedzy('2026-04-30', '2026-05-04')).toBe(1);
  });

  it('liczy dni warszawskie przy przejściu na czas letni', () => {
    const piatekWieczor = '2026-03-27T22:30:00Z';
    expect(dniRoboczeMiedzy(piatekWieczor, '2026-03-29T21:59:59Z')).toBe(0);
    expect(dniRoboczeMiedzy(piatekWieczor, '2026-03-29T22:00:00Z')).toBe(1);
    expect(dodajDniRobocze('2026-03-27', 1)).toBe('2026-03-30');
  });

  it('zachowuje granice przedziału przy tym samym dniu, odwrotnej kolejności i braku daty', () => {
    expect(dniRoboczeMiedzy('2026-08-20 08:00:00', '2026-08-20 18:00:00')).toBe(0);
    expect(dniRoboczeMiedzy('2026-08-24', '2026-08-21')).toBe(0);
    expect(dniRoboczeMiedzy(null, '2026-08-21')).toBe(0);
    expect(dodajDniRobocze('2026-08-22', 0)).toBe('2026-08-22');
  });
});
