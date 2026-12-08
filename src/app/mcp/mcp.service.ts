import { Injectable, inject, signal } from '@angular/core';
import { getVersion } from '@tauri-apps/api/app';
import { Channel, isTauri } from '@tauri-apps/api/core';
import { DataAccessService } from '../data-access.service';
import { DiagnosticsService } from '../diagnostics.service';
import { PlannerService } from '../planner.service';
import type { McpImportRequest } from './mcp-import-tools';
import { PlanningPreviewStore } from './mcp-planning-previews';
import type { McpAccessMode, McpRequest } from './mcp-transport';

export interface McpSettings {
  enabled: boolean;
  mode: McpAccessMode;
  authentication: boolean;
  shareArcherNames: boolean;
  shareDiagnostics: boolean;
  token: string;
}

interface McpStatus {
  settings: McpSettings;
  endpoint: string | null;
  importDirectory: string | null;
  error: string | null;
}

export function mcpError(error: unknown): string {
  return typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
    ? error.message
    : 'Die MCP-Einstellungen sind nicht verfügbar.';
}

@Injectable({ providedIn: 'root' })
export class McpService {
  private readonly data = inject(DataAccessService);
  private readonly diagnostics = inject(DiagnosticsService);
  private readonly planner = inject(PlannerService);
  private readonly planningPreviews = new PlanningPreviewStore();
  private readonly pending = signal<McpImportRequest | null>(null);
  readonly pendingImport = this.pending.asReadonly();

  dismissImport(): void {
    this.pending.set(null);
  }

  private readonly current = signal<McpStatus | null>(null);
  readonly status = this.current.asReadonly();
  private readonly startupError = signal('');
  readonly error = this.startupError.asReadonly();

  async attach(): Promise<void> {
    this.startupError.set('');
    if (!isTauri()) {
      this.startupError.set('MCP ist in der Desktop-Anwendung verfügbar.');
      return;
    }
    try {
      const { dispatchMcp } = await import('./mcp-transport');
      const channel = new Channel<McpRequest>((request) => {
        void this.respond(request, dispatchMcp);
      });
      this.current.set(await this.data.call<McpStatus>('mcp_attach', { channel }));
    } catch (error) {
      this.startupError.set(mcpError(error));
    }
  }

  private async respond(
    request: McpRequest,
    dispatch: typeof import('./mcp-transport').dispatchMcp,
  ): Promise<void> {
    const planningAccessEpoch = this.planningPreviews.epoch;
    const response = await dispatch(request, {
      readAppVersion: getVersion,
      readSnapshot: () => this.data.load(),
      planningPreviews: this.planningPreviews,
      savePlanningCandidate: (candidate, revision, signal, authorize) =>
        this.planner.savePlanningCandidate(candidate, revision, signal, () => {
          this.planningPreviews.assertActive(planningAccessEpoch);
          authorize();
        }),
      saveSessionPlan: (plan, signal, sharePlanningText) =>
        this.planner.saveSessionPlan(plan, signal, sharePlanningText, () =>
          this.planningPreviews.assertActive(planningAccessEpoch),
        ),
      buildSessionPdf: async (macrocycleId, sessionId, orientation) => {
        const { workspace } = await this.data.load();
        const cycle = workspace.cycles.find(({ id }) => id === macrocycleId);
        const session = cycle?.sessions.find(({ id }) => id === sessionId);
        if (!cycle || !session) throw new Error('Trainingseinheit nicht gefunden.');
        const [{ buildSessionPdf }, useGoals] = await Promise.all([
          import('../pdf/session-pdf'),
          this.data.loadUseGoals(),
        ]);
        return buildSessionPdf(
          cycle,
          session,
          workspace.games ?? [],
          useGoals,
          orientation,
          (content) => this.planner.contentAttachmentBytes(content),
        );
      },
      readRecentDiagnostics: (limit) => this.diagnostics.recent(limit),
      requestImport: (importRequest) => {
        if (this.pending()) throw new Error('Review or cancel the pending import in Ankerzug.');
        this.pending.set(importRequest);
      },
    }).catch(() => ({ status: 502, contentType: null, body: 'MCP webview request failed' }));
    // A lost IPC reply is reported to the HTTP caller by the native timeout.
    await this.data.call('mcp_reply', { id: request.id, response }).catch(() => undefined);
  }

  async save(settings: McpSettings): Promise<void> {
    const resumePreviews = this.planningPreviews.suspend();
    try {
      this.current.set(await this.data.call<McpStatus>('mcp_save', { settings }));
      this.dismissImport();
    } finally {
      resumePreviews();
    }
  }

  async rotate(): Promise<void> {
    const resumePreviews = this.planningPreviews.suspend();
    try {
      this.current.set(await this.data.call<McpStatus>('mcp_rotate'));
      this.dismissImport();
    } finally {
      resumePreviews();
    }
  }

  prepareImportDirectory(): Promise<void> {
    return this.data.call('mcp_prepare_import_directory');
  }

  copyToken(): Promise<void> {
    return this.data.call('mcp_copy');
  }
}
