import { createMcpHandler, McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { DiagnosticEvent } from '../diagnostics.service';
import { diagnosticInstructions, registerDiagnosticTools } from './mcp-diagnostics';
import {
  domainDiscoveryHint,
  domainInstructions,
  registerDomainResources,
} from './mcp-domain-resources';
import { importInstructions, registerImportResources } from './mcp-import-resources';
import { registerImportTools, type McpImportRequest } from './mcp-import-tools';
import { registerIndividualTrainingTools } from './mcp-individual-training-tools';
import { registerPlanningTools } from './mcp-planning-tools';
import { registerPlanningPreviewTools, type McpPreviewTools } from './mcp-preview-tools';
import { registerSessionTools, type McpSessionTools } from './mcp-session-tools';

export type McpAccessMode = 'read' | 'readWrite';

export interface McpRequest {
  id: string;
  mode: McpAccessMode;
  shareArcherNames: boolean;
  shareDiagnostics: boolean;
  headers: Record<string, string>;
  body: string;
}

export interface McpResponse {
  status: number;
  contentType: string | null;
  body: string;
}

export interface McpReaders extends McpSessionTools, McpPreviewTools {
  readAppVersion: () => Promise<string>;
  readRecentDiagnostics: (limit: number) => DiagnosticEvent[];
  requestImport: (request: McpImportRequest) => void;
}

export async function runMcpTool(
  mode: McpAccessMode,
  access: 'read' | 'write',
  run: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
  if (access === 'write' && mode !== 'readWrite') {
    return {
      isError: true,
      content: [{ type: 'text', text: 'MCP access mode is read-only.' }],
    };
  }
  return run();
}

function createServer(request: McpRequest, readers: McpReaders, signal: AbortSignal): McpServer {
  const { mode, shareArcherNames } = request;
  const server = new McpServer(
    { name: 'ankerzug-mcp-poc', version: '1.0.0' },
    { instructions: [domainInstructions, importInstructions, diagnosticInstructions].join('\n') },
  );
  registerDomainResources(server);
  registerImportResources(server);
  server.registerTool(
    'get_version',
    {
      description: `Liest die Version der laufenden Ankerzug-Desktop-App. ${domainDiscoveryHint}`,
      annotations: { readOnlyHint: true },
      inputSchema: z.strictObject({}),
      outputSchema: z.strictObject({ version: z.string() }),
    },
    () =>
      runMcpTool(mode, 'read', async () => ({
        content: [],
        structuredContent: { version: await readers.readAppVersion() },
      })),
  );
  registerPlanningTools(server, readers.readSnapshot, shareArcherNames === true, (run) =>
    runMcpTool(mode, 'read', run),
  );
  registerPlanningPreviewTools(
    server,
    readers,
    { mode, shareArcherNames: shareArcherNames === true },
    (run) => runMcpTool(mode, 'write', run),
    signal,
  );
  registerImportTools(server, readers.requestImport, (run) => runMcpTool(mode, 'write', run));
  registerSessionTools(
    server,
    readers,
    shareArcherNames === true,
    (run) => runMcpTool(mode, 'write', run),
    signal,
  );
  registerIndividualTrainingTools(
    server,
    readers,
    shareArcherNames === true,
    (run) => runMcpTool(mode, 'write', run),
    signal,
  );
  registerDiagnosticTools(
    server,
    request.shareDiagnostics === true,
    readers.readAppVersion,
    readers.readRecentDiagnostics,
  );
  return server;
}

export async function dispatchMcp(request: McpRequest, readers: McpReaders): Promise<McpResponse> {
  // Rust supplies the access mode and saved sharing permissions.
  const controller = new AbortController();
  const transport = createMcpHandler(() => createServer(request, readers, controller.signal));
  const timer = setTimeout(() => controller.abort(), 4_000);
  try {
    const response = await transport.fetch(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: request.headers,
        body: new TextEncoder().encode(request.body),
        signal: controller.signal,
      }),
    );
    const body = await response.text();
    if (controller.signal.aborted) {
      return { status: 504, contentType: null, body: 'MCP webview timed out' };
    }
    return { status: response.status, contentType: response.headers.get('content-type'), body };
  } catch {
    return controller.signal.aborted
      ? { status: 504, contentType: null, body: 'MCP webview timed out' }
      : { status: 502, contentType: null, body: 'MCP webview request failed' };
  } finally {
    clearTimeout(timer);
    await transport.close();
  }
}
