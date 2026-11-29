export const MAKS_ZNAKOW = 40_000;

export function opakujWynikMcp(structuredContent) {
  return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
}

export async function dopasujRozmiar({ ile, pobierz }) {
  while (true) {
    const wynik = await pobierz(ile);
    if (JSON.stringify(opakujWynikMcp(wynik)).length <= MAKS_ZNAKOW) return { wynik, ile };
    if (ile === undefined || ile <= 1) return { zaDuzy: true };
    ile = Math.max(1, Math.floor(ile / 2));
  }
}
