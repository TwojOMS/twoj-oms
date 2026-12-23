// Odrzucona płatność przesyłki u kuriera (konto przedpłacone) — kod z odpowiedzi kuriera na napis dla operatora.
const OPISY = { debt_collection: 'brak środków na koncie' };

/** @param {unknown} kod */
export function opisOdrzuceniaPlatnosci(kod) {
  const k = kod == null ? '' : String(kod).trim();
  if (!k) return 'kod nieznany';
  return Object.hasOwn(OPISY, k) ? OPISY[k] : `kod ${k}`;
}
