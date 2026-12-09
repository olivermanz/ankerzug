import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { DiagnosticEvent } from '../diagnostics.service';
import errorHelp from './domain/fehlerhilfe.md';

const helpUri = 'ankerzug://support/fehlerhilfe';

export const diagnosticInstructions =
  `For Ankerzug error messages and troubleshooting, first read ${helpUri} via resources/read. ` +
  'If the error needs context, use list_recent_diagnostics when the user has enabled diagnostic sharing. ' +
  'Ask for the visible error message when the recorded code and operation do not establish the cause.';

export function registerDiagnosticTools(
  server: McpServer,
  shareDiagnostics: boolean,
  readVersion: () => Promise<string>,
  readRecent: (limit: number) => DiagnosticEvent[],
): void {
  server.registerResource(
    'fehlerhilfe',
    helpUri,
    {
      title: 'Fehlerhilfe',
      description:
        'Fehlercodes, MCP-Verbindung und Hilfe bei Planungsvorschauen oder verlorenen Speicherantworten.',
      mimeType: 'text/markdown',
    },
    () => ({ contents: [{ uri: helpUri, mimeType: 'text/markdown', text: errorHelp }] }),
  );
  server.registerTool(
    'list_recent_diagnostics',
    {
      description: `Lists selected local error events from the current Ankerzug window session, newest first. Requires saved diagnostic sharing and a valid token. See ${helpUri} for error help.`,
      annotations: { readOnlyHint: true },
      inputSchema: z.strictObject({ limit: z.number().int().min(1).max(25).optional() }),
      outputSchema: z.strictObject({
        version: z.string(),
        events: z.array(
          z.strictObject({ timestamp: z.iso.datetime(), operation: z.string(), code: z.string() }),
        ),
      }),
    },
    async ({ limit = 10 }) => {
      if (!shareDiagnostics) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: 'Enable diagnostic sharing in Ankerzug’s MCP settings and connect with a valid token.',
            },
          ],
        };
      }
      const result = { version: await readVersion(), events: readRecent(limit) };
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        structuredContent: result,
      };
    },
  );
}
