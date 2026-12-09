import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

export interface SessionImportRequest {
  filename: string;
  macrocycleId: string;
  sessionId: string;
}

export type McpImportRequest =
  ({ kind: 'session' } & SessionImportRequest) | { kind: 'games'; filename: string };

const filename = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);

export function registerImportTools(
  server: McpServer,
  requestImport: (request: McpImportRequest) => void,
  write: (run: () => Promise<CallToolResult>) => Promise<CallToolResult>,
): void {
  const queue = (request: McpImportRequest) =>
    write(async () => {
      try {
        requestImport(request);
        return { content: [{ type: 'text', text: 'Import requested. Review it in Ankerzug.' }] };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: 'text', text: (error as Error).message }],
        };
      }
    });
  server.registerTool(
    'import_training_session',
    {
      description:
        'Request local review of a .vorlagen.json package for an existing training session. ' +
        'Use list_training_sessions for the IDs. The file must contain one template and already be in the local MCP import folder shown in Ankerzug settings. ' +
        'Send only its filename. Ankerzug applies the blocks after the user confirms in the desktop app.',
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      inputSchema: z.strictObject({
        filename: filename.endsWith('.vorlagen.json'),
        macrocycleId: z.string().min(1),
        sessionId: z.string().min(1),
      }),
    },
    (input) => queue({ kind: 'session', ...input }),
  );
  server.registerTool(
    'import_training_games',
    {
      description:
        'Request local review of a .spiele.json package already in the local MCP import folder shown in Ankerzug settings. ' +
        'Send only its filename. Ankerzug adds independent copies after the user confirms in the desktop app.',
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      inputSchema: z.strictObject({ filename: filename.endsWith('.spiele.json') }),
    },
    (input) => queue({ kind: 'games', ...input }),
  );
}
