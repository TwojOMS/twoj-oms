// Numer zamówienia w tytule karty: długi identyfikator (np. UUID ze sklepu) skrócony
// do początku z wielokropkiem; pełny numer zostaje do skopiowania obok tytułu.
const NAJDLUZSZY = 12;
const POCZATEK = 8;

export function numerKrotki(numer) {
  const tekst = String(numer ?? '');
  return tekst.length > NAJDLUZSZY ? `${tekst.slice(0, POCZATEK)}…` : tekst;
}
