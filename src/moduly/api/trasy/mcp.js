import { readFileSync } from 'node:fs';
import { zapiszWywolanieMcp } from '../mcp/dziennik.js';
import * as rejestrNarzedzi from '../mcp/narzedzia.js';
import {
  KODY_RPC,
  WERSJE_MCP,
  acceptDopuszczaJson,
  bladRpc,
  originDozwolony,
  rozbierzWiadomosc,
  wybierzWersje,
  wynikRpc,
} from '../mcp/protokol.js';
import { blad } from '../odpowiedzi.js';
import { wymagajZakresu } from '../zakres.js';

const { version } = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8'));
const INSTRUKCJE =
  'Serwer udostępnia odczyt zamówień, produktów, stanów magazynowych i sprzedaży jednej firmy. ' +
  'Serwer nie zawiera danych osobowych klientów. Poinformuj o tym, gdy użytkownik o nie pyta. ' +
  'Kwoty są podawane w groszach. Listy mają kursor nastepny. Serwer niczego nie zmienia.';

function inicjalizuj(ctx, params) {
  const protocolVersion = wybierzWersje(params?.protocolVersion);
  const klient = params?.clientInfo?.name;
  const nazwa =
    typeof klient === 'string' ? [...klient.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, '')].slice(0, 100).join('') : '';
  ctx.log(`mcp: initialize wersja=${protocolVersion} klient=${nazwa}`);
  return {
    protocolVersion,
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: 'twoj-oms', title: 'Twój OMS', version },
    instructions: INSTRUKCJE,
  };
}

function jestObiektem(wartosc) {
  return wartosc !== null && typeof wartosc === 'object' && !Array.isArray(wartosc);
}

async function wywolaj(app, ctx, narzedzia, req, id, params) {
  // Specyfikacja MCP pozwala pominąć `arguments`; klienci robią tak przy narzędziach bez parametrów.
  if (
    !jestObiektem(params) ||
    typeof params.name !== 'string' ||
    (params.arguments !== undefined && !jestObiektem(params.arguments))
  ) {
    return bladRpc(id, KODY_RPC.ZLE_PARAMETRY, 'Wymagane są nazwa narzędzia i obiekt argumentów.');
  }

  const nazwa = params.name;
  const argumenty = params.arguments ?? {};
  const start = performance.now();
  let rodzaj, pozycji;
  try {
    const wykonanie = await narzedzia.wywolajNarzedzie({ app, req, nazwa, argumenty });
    ({ rodzaj, pozycji } = wykonanie);
    return wynikRpc(id, wykonanie.wynik);
  } catch (error) {
    if (error instanceof rejestrNarzedzi.NieznaneNarzedzie) {
      return bladRpc(id, KODY_RPC.ZLE_PARAMETRY, error.message);
    }
    if (error instanceof rejestrNarzedzi.ZleArgumenty) {
      rodzaj = 'BLAD_ARGUMENTU';
      return bladRpc(id, KODY_RPC.ZLE_PARAMETRY, error.message);
    }
    rodzaj = 'BLAD';
    req.log.error({ klasa: error?.constructor?.name }, 'Błąd narzędzia MCP');
    return bladRpc(id, KODY_RPC.BLAD_WEWNETRZNY, 'Błąd wewnętrzny serwera.');
  } finally {
    if (rodzaj) {
      try {
        const pola = narzedzia.NARZEDZIA.find(({ name }) => name === nazwa)?.inputSchema.properties ?? {};
        zapiszWywolanieMcp(ctx.db, {
          kluczId: req.kluczApi.id,
          at: ctx.teraz().toISOString(),
          narzedzie: nazwa,
          wynik: rodzaj,
          czasMs: Math.round(performance.now() - start),
          pozycji,
          parametry: Object.keys(argumenty).filter((pole) => Object.hasOwn(pola, pole)),
        });
      } catch (error) {
        ctx.log(`Dziennik MCP nie zapisał wywołania (${error?.constructor?.name ?? 'Error'})`);
      }
    }
  }
}

async function naglowkiMcp(req, reply, payload) {
  reply.header('Cache-Control', 'no-store');
  if (reply.statusCode === 401) reply.header('WWW-Authenticate', 'Bearer realm="Twoj OMS"');
  if (req.method === 'POST' && reply.statusCode < 400) req.bezWpisuDoDziennikaApi = true;
  return payload;
}

export function trasyMcp(app, ctx, { narzedzia = rejestrNarzedzi } = {}) {
  app.post(
    '/mcp',
    {
      bodyLimit: 65_536,
      preHandler: wymagajZakresu('mcp:odczyt'),
      onSend: naglowkiMcp,
    },
    async (req, reply) => {
      if (!acceptDopuszczaJson(req.headers.accept)) {
        return blad(reply, 406, 'typ', 'Serwer MCP odpowiada w formacie application/json.');
      }
      const { origin, host } = req.headers;
      if (origin === '' || !originDozwolony(origin, host)) {
        return blad(reply, 403, 'origin', 'Niedozwolony Origin.');
      }
      const typ = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
      if (typ && typ !== 'application/json') {
        return blad(reply, 415, 'typ', 'Serwer MCP przyjmuje treść application/json.');
      }

      const wiadomosc = rozbierzWiadomosc(req.body);
      if (wiadomosc.rodzaj === 'tablica') {
        return blad(reply, 400, 'zadanie', 'Serwer MCP przyjmuje jedną wiadomość JSON-RPC.');
      }
      if (wiadomosc.rodzaj === 'powiadomienie') return reply.code(202).type('application/json').send();
      if (wiadomosc.rodzaj === 'niepoprawne') {
        return bladRpc(wiadomosc.id, KODY_RPC.NIEPOPRAWNE_ZADANIE, 'Niepoprawne żądanie JSON-RPC.');
      }

      const { id, metoda, params } = wiadomosc;
      const wersja = req.headers['mcp-protocol-version'];
      if (metoda !== 'initialize' && wersja !== undefined && !WERSJE_MCP.includes(wersja)) {
        return blad(reply, 400, 'wersja', `Obsługiwane wersje MCP: ${WERSJE_MCP.join(', ')}.`);
      }
      switch (metoda) {
        case 'initialize':
          return wynikRpc(id, inicjalizuj(ctx, params));
        case 'ping':
          return wynikRpc(id, {});
        case 'tools/list':
          return wynikRpc(id, { tools: narzedzia.narzedziaDlaZakresow(req.kluczApi.zakresy) });
        case 'tools/call':
          return wywolaj(app, ctx, narzedzia, req, id, params);
        default:
          return bladRpc(id, KODY_RPC.NIEZNANA_METODA, 'Nieznana metoda JSON-RPC.');
      }
    },
  );

  app.get('/mcp', { exposeHeadRoute: false, onSend: naglowkiMcp }, async (_req, reply) => {
    reply.header('Allow', 'POST');
    return blad(reply, 405, 'metoda', 'Serwer MCP przyjmuje tylko POST.');
  });
}
