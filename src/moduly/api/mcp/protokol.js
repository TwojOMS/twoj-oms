export const WERSJE_MCP = ['2025-11-25', '2025-06-18', '2025-03-26'];
export const WERSJA_DOMYSLNA = WERSJE_MCP[0];

export const KODY_RPC = {
  NIEPOPRAWNE_ZADANIE: -32600,
  NIEZNANA_METODA: -32601,
  ZLE_PARAMETRY: -32602,
  BLAD_WEWNETRZNY: -32603,
};

export function wybierzWersje(zadana) {
  return WERSJE_MCP.includes(zadana) ? zadana : WERSJA_DOMYSLNA;
}

export function rozbierzWiadomosc(body) {
  if (Array.isArray(body)) return { rodzaj: 'tablica' };
  if (body === null || typeof body !== 'object') return { rodzaj: 'niepoprawne', id: null };

  const maId = Object.hasOwn(body, 'id');
  const { id, method: metoda } = body;
  const poprawneId = maId && (typeof id === 'string' || Number.isFinite(id));
  if (
    body.jsonrpc === '2.0' &&
    poprawneId &&
    !Object.hasOwn(body, 'method') &&
    Object.hasOwn(body, 'result') !== Object.hasOwn(body, 'error')
  ) {
    // Odpowiedź klienta, tak jak powiadomienie, nie wymaga odpowiedzi JSON-RPC.
    return { rodzaj: 'powiadomienie', metoda };
  }
  if (body.jsonrpc !== '2.0' || typeof metoda !== 'string' || (maId && !poprawneId)) {
    return { rodzaj: 'niepoprawne', id: poprawneId ? id : null };
  }
  if (!maId) return { rodzaj: 'powiadomienie', metoda };
  return { rodzaj: 'zadanie', id, metoda, params: Object.hasOwn(body, 'params') ? body.params : {} };
}

export function wynikRpc(id, result) {
  return { jsonrpc: '2.0', id, result };
}

export function bladRpc(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

export function acceptDopuszczaJson(naglowek) {
  if (naglowek === undefined) return true;
  return naglowek.split(',').some((zakres) => {
    const [typ, ...parametry] = zakres.toLowerCase().split(';');
    if (!['application/json', 'application/*', '*/*'].includes(typ.trim())) return false;

    const waga = parametry.map((parametr) => /^\s*q\s*=\s*(.*?)\s*$/.exec(parametr)).find(Boolean);
    if (!waga) return true;

    const q = Number(waga[1]);
    return q > 0 && q <= 1;
  });
}

export function originDozwolony(origin, host) {
  if (origin === undefined || origin === '') return true;
  try {
    const adres = new URL(origin);
    const nazwaHosta = host.toLowerCase();
    const hostOrigin = adres.host.toLowerCase();
    if (hostOrigin === nazwaHosta) return true;

    const portDomyslny = adres.protocol === 'https:' ? '443' : adres.protocol === 'http:' ? '80' : '';
    return portDomyslny !== '' && adres.port === '' && `${hostOrigin}:${portDomyslny}` === nazwaHosta;
  } catch {
    return false;
  }
}
