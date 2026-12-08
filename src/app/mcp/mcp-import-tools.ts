import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

export interface SessionImportRequest {
  filename: string;
  macrocycleId: string;
  sessionId: string;
}

export type McpImportRequest = { kind: 'session' } & SessionImportRequest;

const filename = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);

export function registerImportTools(
  server: McpServer,
  requestImport: (request: McpImportRequest) => void,
  write: (run: () => Promise<CallToolResult>) => Promise<CallToolResult>,
): void {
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
    (input) =>
      write(async () => {
        try {
          requestImport({ kind: 'session', ...input });
          return { content: [{ type: 'text', text: 'Import requested. Review it in Ankerzug.' }] };
        } catch (error) {
          return {
            isError: true,
            content: [{ type: 'text', text: (error as Error).message }],
          };
        }
      }),
  );
}
