import { readFile } from 'node:fs/promises';
import { ostatnieWywolaniaMcp } from '../../api/mcp/dziennik.js';
import { NARZEDZIA } from '../../api/mcp/narzedzia.js';
import { adresPaneluZZadania } from '../adres-panelu.ts';
import { nawigacjaUstawien } from '../nawigacja.js';
import { tylkoAdmin } from './klucze-api.js';

const ADRES = '/ustawienia/agenci-ai';
const POMOST = new URL('../../../../scripts/twoj-oms-mcp.mjs', import.meta.url);

function konfiguracjeKlientow(adresPanelu, adresSerwera) {
  const json = (konfiguracja) => JSON.stringify(konfiguracja, null, 2);
  const mcpServers = (serwer) => json({ mcpServers: { 'twoj-oms': serwer } });
  const naglowki = (klucz) => ({ Authorization: `Bearer ${klucz}` });
  const adresWPowloce = `'${adresSerwera.replaceAll("'", "'\"'\"'")}'`;
  return [
    {
      nazwa: 'Claude Code',
      kod: `claude mcp add --transport http --scope user twoj-oms ${adresWPowloce} --header "Authorization: Bearer $TWOJ_OMS_KLUCZ"`,
    },
    {
      nazwa: 'Codex CLI',
      plik: 'config.toml',
      kod: `[mcp_servers.twoj-oms]\nurl = ${json(adresSerwera)}\nbearer_token_env_var = "TWOJ_OMS_KLUCZ"`,
    },
    {
      nazwa: 'Cursor',
      plik: 'mcp.json',
      kod: mcpServers({ url: adresSerwera, headers: naglowki('${env:TWOJ_OMS_KLUCZ}') }),
    },
    {
      nazwa: 'VS Code',
      plik: '.vscode/mcp.json',
      kod: json({
        inputs: [{ type: 'promptString', id: 'TWOJ_OMS_KLUCZ', description: 'Klucz agenta Twój OMS', password: true }],
        servers: {
          'twoj-oms': { type: 'http', url: adresSerwera, headers: naglowki('${input:TWOJ_OMS_KLUCZ}') },
        },
      }),
    },
    {
      nazwa: 'Gemini CLI',
      plik: 'settings.json',
      kod: mcpServers({ httpUrl: adresSerwera, headers: naglowki('${TWOJ_OMS_KLUCZ}') }),
    },
    {
      nazwa: 'Claude Desktop',
      plik: 'claude_desktop_config.json',
      kod: mcpServers({
        command: 'node',
        args: ['/ścieżka/twoj-oms-mcp.mjs'],
        env: { TWOJ_OMS_ADRES: adresPanelu, TWOJ_OMS_KLUCZ: 'TWOJ_OMS_KLUCZ' },
      }),
    },
  ];
}

export function registerAgenciAiRoutes(app, { db }) {
  app.get(ADRES, async (req, reply) => {
    const odmowa = tylkoAdmin(req, reply);
    if (odmowa) return odmowa;
    const adresPanelu = adresPaneluZZadania(req);
    const adresSerwera = adresPanelu ? `${adresPanelu}/api/v1/mcp` : null;
    return reply.header('Cache-Control', 'no-store').view('agenci-ai.ejs', {
      title: 'Agenci AI',
      nawigacja: nawigacjaUstawien(req, reply),
      adresSerwera,
      konfiguracje: adresSerwera ? konfiguracjeKlientow(adresPanelu, adresSerwera) : [],
      narzedzia: NARZEDZIA,
      wywolania: ostatnieWywolaniaMcp(db),
    });
  });

  app.get(`${ADRES}/pomost.mjs`, async (req, reply) => {
    const odmowa = tylkoAdmin(req, reply);
    if (odmowa) return odmowa;
    const plik = await readFile(POMOST);
    return reply
      .type('text/javascript; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="twoj-oms-mcp.mjs"')
      .send(plik);
  });
}
