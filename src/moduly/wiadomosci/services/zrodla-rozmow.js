import { rozmowyAllegro } from './rozmowy-allegro.js';
import { rozmowySpraw } from './rozmowy-spraw.js';

const ZRODLA_ROZMOW = [rozmowyAllegro, rozmowySpraw];

/** @type {[string, string][]} */
export const KANALY_WKROTCE = [
  ['email', 'E-mail sklepu'],
  ['erli', 'ERLI'],
];

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{teraz: Date}} opcje
 * @returns {import('../../../domena/rozmowy.js').Rozmowa[]}
 */
export function zrodlaRozmow(db, opcje) {
  return ZRODLA_ROZMOW.flatMap((zrodlo) => zrodlo(db, opcje));
}
