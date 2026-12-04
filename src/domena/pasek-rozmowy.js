function nazwaCiasteczka(kontoId) {
  return kontoId == null ? 'oms_pasek_rozmowy' : `oms_pasek_rozmowy_${kontoId}`;
}

export function pasekSchowanyZNaglowka(cookie, kontoId) {
  const wpisSchowanego = `${nazwaCiasteczka(kontoId)}=schowany`;
  return String(cookie ?? '')
    .split(';')
    .some((wpis) => wpis.trim() === wpisSchowanego);
}

/** @param {'schowany' | 'otwarty'} stan */
export function ciasteczkoPaskaRozmowy(stan, kontoId) {
  return `${nazwaCiasteczka(kontoId)}=${stan}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`;
}
