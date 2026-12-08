import { Component, inject, linkedSignal, signal } from '@angular/core';
import { DiagnosticsService, type DiagnosticOperation } from '../diagnostics.service';
import type { SessionImportMode, SessionImportPreview } from '../exports/session-import';
import { GameImportPreviewComponent } from '../games/game-import-preview.component';
import type { GameImportPreview } from '../games/games';
import { PlannerService } from '../planner.service';
import type { McpImportRequest } from './mcp-import-tools';
import { McpService } from './mcp.service';

type ImportReview = { request: McpImportRequest } & (
  { kind: 'session'; session: SessionImportPreview } | { kind: 'games'; games: GameImportPreview }
);

@Component({
  selector: 'app-mcp-import',
  templateUrl: './mcp-import.component.html',
  imports: [GameImportPreviewComponent],
})
export class McpImportComponent {
  private readonly planner = inject(PlannerService);
  private readonly mcp = inject(McpService);
  private readonly diagnostics = inject(DiagnosticsService);
  protected readonly pending = this.mcp.pendingImport;
  protected readonly ready = this.planner.ready;
  protected readonly preview = linkedSignal<McpImportRequest | null, ImportReview | null>({
    source: this.pending,
    computation: () => null,
  });
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly notice = signal('');

  protected async review(request: McpImportRequest): Promise<void> {
    await this.run(
      request.kind === 'session' ? 'mcp-session-import-review' : 'mcp-game-import-review',
      async () => {
        const preview: ImportReview =
          request.kind === 'session'
            ? {
                request,
                kind: 'session',
                session: await this.planner.previewMcpSessionImport(
                  request.filename,
                  request.macrocycleId,
                  request.sessionId,
                ),
              }
            : {
                request,
                kind: 'games',
                games: await this.planner.previewMcpGameImport(request.filename),
              };
        if (this.pending() === request) this.preview.set(preview);
      },
    );
  }

  protected cancel(): void {
    this.mcp.dismissImport();
    this.preview.set(null);
    this.error.set('');
    this.notice.set('');
  }

  protected async acceptSession(mode: SessionImportMode): Promise<void> {
    const preview = this.preview();
    if (preview?.kind !== 'session') return;
    await this.accept(preview, async () => {
      await this.planner.importIntoSession(preview.session, mode);
      this.notice.set('Trainingsinhalte lokal gespeichert.');
    });
  }

  protected async acceptGames(): Promise<void> {
    const preview = this.preview();
    if (preview?.kind !== 'games') return;
    await this.accept(preview, async () => {
      await this.planner.importGames(preview.games);
      this.notice.set(`${preview.games.games.length} Trainingsspiele lokal gespeichert.`);
    });
  }

  private async accept(preview: ImportReview, apply: () => Promise<void>): Promise<void> {
    if (preview.request !== this.pending()) return;
    await this.run(
      preview.kind === 'session' ? 'mcp-session-import-apply' : 'mcp-game-import-apply',
      async () => {
        try {
          await apply();
        } finally {
          if (this.pending() === preview.request) this.mcp.dismissImport();
        }
      },
    );
  }

  protected canReplace({ target }: SessionImportPreview): boolean {
    return target.contents.every(
      ({ actualArrowCount, actualDuration, actualLoad }) =>
        actualArrowCount === null && actualDuration === null && actualLoad === null,
    );
  }

  private async run(operation: DiagnosticOperation, action: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      await action();
    } catch (error) {
      this.diagnostics.recordFailure(operation, error);
      this.error.set((error as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
