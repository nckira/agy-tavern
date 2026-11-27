import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import { injectBootScript, resolveUiHtmlFromDisk, startLoopbackServer } from './loopbackHttp.ts';
import { registerAuthoringTools } from './mcpAuthoringTools.ts';
import { commitDirectorTurnNarrative } from './hooks/directorState.ts';
import { TavernService } from './tavernService.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_URI = 'ui://agy-tavern/app.html';

function parseCliArgs(argv: string[]): {
  dataDir?: string;
  uiHtml?: string;
  standalone: boolean;
} {
  let dataDir = process.env.PLUGIN_DATA || process.env.AGY_TAVERN_DATA_DIR;
  let uiHtml = process.env.AGY_TAVERN_UI_HTML;
  let standalone = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (a.startsWith('--data-dir=')) {
      dataDir = a.slice('--data-dir='.length);
    } else if (a === '--ui-html' && argv[i + 1]) {
      uiHtml = argv[++i];
    } else if (a.startsWith('--ui-html=')) {
      uiHtml = a.slice('--ui-html='.length);
    } else if (a === '--standalone') {
      standalone = true;
    }
  }
  return { dataDir, uiHtml, standalone };
}

function getUiHtmlCandidates(overridePath?: string): string[] {
  return [
    overridePath || '',
    join(__dirname, '../ui/index.html'),
    join(__dirname, '../../dist/ui/index.html'),
    join(process.cwd(), 'dist/ui/index.html'),
  ].filter(Boolean);
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const service = new TavernService(args.dataDir);
  const uiCandidates = getUiHtmlCandidates(args.uiHtml);

  const loopback = await startLoopbackServer(service, {
    resolveUiHtml: () => resolveUiHtmlFromDisk(uiCandidates),
    standalone: args.standalone,
  });

  if (args.standalone) {
    console.error(`[agy-tavern] Standalone UI running at ${loopback.apiBase}/`);
    console.error(`[agy-tavern] Data directory: ${service.store.dataDir}`);
    return;
  }

  const server = new McpServer({
    name: 'agy-tavern',
    version: '1.0.0',
  });

  const uiMeta = {
    prefersBorder: false,
    csp: {
      connectDomains: [loopback.apiBase],
      resourceDomains: [
        loopback.apiBase,
        'https://files.catbox.moe',
        'https://litter.catbox.moe',
        'https://i.postimg.cc',
        'https://i.imgur.com',
        'https://imgur.com',
        'https://i.ibb.co',
        'https://ibb.co',
        'https://s2.loli.net',
        'https://i.loli.net',
        'https://sm.ms',
        'https://p.sda1.dev',
        'https://pic.imgdb.cn',
        'https://img.picui.cn',
        'https://raw.githubusercontent.com',
        'https://github.com',
        'https://user-images.githubusercontent.com',
        'https://avatars.githubusercontent.com',
        'https://cdn.discordapp.com',
        'https://media.discordapp.net',
        'https://upload.wikimedia.org',
        'https://images.unsplash.com',
        'https://pbs.twimg.com',
        'https://i.pximg.net',
        'https://cdn.jsdelivr.net',
        'https://fastly.jsdelivr.net',
        'https://gcore.jsdelivr.net',
        'https://unpkg.com',
        'https://cdnjs.cloudflare.com',
        'https://cdn.bootcdn.net',
        'https://esm.sh',
        'https://cdn.tailwindcss.com',
        'https://fonts.googleapis.com',
        'https://fonts.gstatic.com',
        'https://fonts.loli.net',
        'https://gstatic.loli.net',
        'https://img.alicdn.com',
        'https://i0.hdslb.com',
        'https://i1.hdslb.com',
        'https://i2.hdslb.com',
      ],
    },
  };

  registerAppResource(
    server,
    'AgyTavern UI',
    APP_URI,
    {
      description: 'AgyTavern SillyTavern-compatible roleplay workstation',
      _meta: { ui: uiMeta },
    },
    async () => {
      const html =
        resolveUiHtmlFromDisk(uiCandidates) ||
        '<!doctype html><html><head></head><body><h1>AgyTavern UI bundle missing. Run npm run build.</h1></body></html>';
      const injectedHtml = injectBootScript(html, {
        apiBase: loopback.apiBase,
        token: loopback.sessionToken,
        dataDir: service.store.dataDir,
      });

      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: injectedHtml,
            _meta: { ui: uiMeta },
          },
        ],
      };
    },
  );

  registerAppTool(
    server,
    'open_tavern',
    {
      title: 'AgyTavern',
      description:
        'Open the AgyTavern roleplay & SillyTavern character card workstation UI.',
      inputSchema: {
        cardId: z.string().optional().describe('Optional character card ID to focus'),
        view: z
          .string()
          .optional()
          .describe('Optional initial panel tab: chat | settings | lorebook | regex'),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'global', title: 'AgyTavern' },
            { type: 'aux_pane', title: 'AgyTavern' },
          ],
        },
      },
    },
    async (toolArgs) => {
      const settings = service.store.getSettings();
      const targetCardId = toolArgs?.cardId || settings.activeCardId;
      if (toolArgs?.cardId && service.store.getCard(toolArgs.cardId)) {
        service.store.saveSettings({ ...settings, activeCardId: toolArgs.cardId });
      }
      const card = targetCardId ? service.store.getCard(targetCardId) : null;
      return {
        content: [
          {
            type: 'text',
            text: card
              ? `AgyTavern 已就绪，当前角色：${card.name}`
              : 'AgyTavern 工作台已就绪。',
          },
        ],
        structuredContent: {
          opened: true,
          activeCardId: targetCardId,
          activeCardName: card?.name || null,
          view: toolArgs?.view || 'chat',
          apiBase: loopback.apiBase,
          token: loopback.sessionToken,
          dataDir: service.store.dataDir,
        },
      };
    },
  );

  // App-only RPC fallback tool (hidden from model; callable by UI iframe via app.callServerTool)
  registerAppTool(
    server,
    'tavern_rpc',
    {
      title: 'AgyTavern Internal RPC',
      description: 'Internal state and CRUD dispatch for the AgyTavern UI app.',
      inputSchema: {
        action: z.string(),
        payload: z.record(z.unknown()).optional(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (toolArgs) => {
      try {
        const result = await service.dispatchAction(
          toolArgs.action,
          (toolArgs.payload || {}) as Record<string, unknown>,
        );
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: { ok: true, result },
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: err instanceof Error ? err.message : String(err),
            },
          ],
        };
      }
    },
  );

  // Model-visible authoring & inspection tools for creating/editing cards, lorebooks, regex, assets, and chats
  registerAuthoringTools(server, service);

  // Model-visible tool for tavern-writer to submit completed turns in tool-commit delivery mode
  server.registerTool(
    'tavern_commit_turn',
    {
      title: 'Commit AgyTavern Story Turn',
      description:
        'Submit a completed roleplay story turn from tavern-writer to the AgyTavern side pane when operating in tool-commit delivery mode.',
      inputSchema: {
        narrative: z
          .string()
          .min(1)
          .describe('Complete story turn text including all required preset/card tags'),
        turnToken: z
          .string()
          .optional()
          .describe('Turn token from the [AT-WRITER:<token>] dispatch prompt'),
        thinking: z
          .string()
          .optional()
          .describe('Optional reasoning or thinking trace'),
      },
    },
    async (toolArgs) => {
      const committed = commitDirectorTurnNarrative(
        service.store.dataDir,
        toolArgs.turnToken || '',
        toolArgs.narrative,
        toolArgs.thinking,
      );
      if (!committed) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: '未找到待提交的 AgyTavern 导演回合，请检查 turnToken 或重新触发生成。',
            },
          ],
        };
      }
      return {
        content: [
          {
            type: 'text',
            text: `✦ 本轮剧情已提交至 AgyTavern 侧边栏（${committed.charName} · ${committed.turnToken}）`,
          },
        ],
        structuredContent: {
          ok: true,
          turnToken: committed.turnToken,
          charName: committed.charName,
        },
      };
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);

  const shutdown = async () => {
    await loopback.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[agy-tavern] Fatal startup error:', err);
  process.exit(1);
});
