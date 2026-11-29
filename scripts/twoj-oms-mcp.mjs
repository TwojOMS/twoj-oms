// Pomost stdio do MCP w Twoim OMS. Ustaw TWOJ_OMS_ADRES i TWOJ_OMS_KLUCZ w środowisku procesu.
import { createInterface } from 'node:readline';

function wypisz(wiadomosc) {
  process.stdout.write(`${JSON.stringify(wiadomosc)}\n`);
}

function bladRpc(id, code, message) {
  wypisz({ jsonrpc: '2.0', id, error: { code, message } });
}

function poprawnyAdresOms(adres) {
  if (!/^https?:\/\//i.test(adres)) return false;
  try {
    new URL(adres);
    return true;
  } catch {
    return false;
  }
}

async function pomost(adres, klucz) {
  const endpoint = `${adres.replace(/\/+$/, '')}/api/v1/mcp`;
  const wejscie = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const headers = {
    Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json',
    Authorization: `Bearer ${klucz}`,
  };

  for await (const linia of wejscie) {
    let wiadomosc;
    try {
      wiadomosc = JSON.parse(linia);
    } catch {
      bladRpc(null, -32700, 'Niepoprawna składnia JSON.');
      continue;
    }

    const id = wiadomosc?.id;
    try {
      const odpowiedz = await fetch(endpoint, { method: 'POST', headers, body: linia, redirect: 'manual' });
      if (odpowiedz.status === 202) continue;
      if (odpowiedz.status === 200) {
        const wynik = await odpowiedz.json();
        const wersja = wynik?.result?.protocolVersion;
        if (wiadomosc?.method === 'initialize' && typeof wersja === 'string' && wersja) {
          headers['MCP-Protocol-Version'] = wersja;
        }
        wypisz(wynik);
        continue;
      }

      const cialo = await odpowiedz.json().catch(() => null);
      console.error(`OMS odpowiedział ${odpowiedz.status}.`);
      if (id !== undefined) {
        const powod = typeof cialo?.powod === 'string' && cialo.powod ? cialo.powod : 'brak opisu błędu';
        bladRpc(id, -32603, `OMS odpowiedział ${odpowiedz.status}: ${powod.replaceAll(klucz, '[ukryto]')}`);
      }
    } catch {
      const komunikat = 'Nie udało się odebrać odpowiedzi OMS.';
      console.error(komunikat);
      if (id !== undefined) bladRpc(id, -32603, komunikat);
    }
  }
}

const adres = process.env.TWOJ_OMS_ADRES?.trim();
const klucz = process.env.TWOJ_OMS_KLUCZ?.trim();
if (process.argv.length > 2) {
  console.error('Pomost MCP nie przyjmuje argumentów wiersza poleceń.');
  process.exitCode = 2;
} else if (!adres || !klucz) {
  console.error('Ustaw TWOJ_OMS_ADRES i TWOJ_OMS_KLUCZ.');
  process.exitCode = 2;
} else if (!poprawnyAdresOms(adres)) {
  console.error('Nieprawidłowy adres OMS w TWOJ_OMS_ADRES.');
  process.exitCode = 2;
} else {
  await pomost(adres, klucz);
}
