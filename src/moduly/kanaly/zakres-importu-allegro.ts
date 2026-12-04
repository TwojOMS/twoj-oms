import { poczatekDniaWarszawa } from '../../domena/format-daty.js';

export { poczatekDniaWarszawa };

const dzien = (d: Date) =>
  new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Warsaw',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
export const DATA_STARTU_USTALONA = 'Data startu jest już ustalona — zamówień sprzed niej OMS nie pobierze.';
export function zakresDatyStartu(teraz: Date): { min: string; max: string } {
  const max = dzien(teraz);
  const [y, m, d] = max.split('-').map(Number);
  const minD = Math.min(d, new Date(Date.UTC(y - 1, m, 0)).getUTCDate());
  const min = `${y - 1}-${String(m).padStart(2, '0')}-${String(minD).padStart(2, '0')}`;
  return { min, max };
}
export function poprawnaDataStartu(odUtc: string, teraz: Date): boolean {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(odUtc) || !Number.isFinite(Date.parse(odUtc))) return false;
  const data = dzien(new Date(odUtc)),
    { min, max } = zakresDatyStartu(teraz);
  return data >= min && data <= max && poczatekDniaWarszawa(data) === new Date(odUtc).toISOString();
}
