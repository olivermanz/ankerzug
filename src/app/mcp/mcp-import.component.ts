import { Component, inject, linkedSignal, signal } from '@angular/core';
import type { SessionImportMode, SessionImportPreview } from '../exports/session-import';
import { PlannerService } from '../planner.service';
import type { McpImportRequest } from './mcp-import-tools';
import { McpService } from './mcp.service';

@Component({
  selector: 'app-mcp-import',
  templateUrl: './mcp-import.component.html',
})
export class McpImportComponent {
  private readonly planner = inject(PlannerService);
  private readonly mcp = inject(McpService);
  protected readonly pending = this.mcp.pendingImport;
  protected readonly ready = this.planner.ready;
  protected readonly preview = linkedSignal<
    McpImportRequest | null,
    {
      request: McpImportRequest;
      session: SessionImportPreview;
    } | null
  >({ source: this.pending, computation: () => null });
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly notice = signal('');

  protected async review(request: McpImportRequest): Promise<void> {
    await this.run(async () => {
      const session = await this.planner.previewMcpSessionImport(
        request.filename,
        request.macrocycleId,
        request.sessionId,
      );
      if (this.pending() === request) this.preview.set({ request, session });
    });
  }

  protected cancel(): void {
    this.mcp.dismissImport();
    this.preview.set(null);
    this.error.set('');
    this.notice.set('');
  }

  protected async accept(mode: SessionImportMode): Promise<void> {
    const preview = this.preview();
    if (!preview || preview.request !== this.pending()) return;
    await this.run(async () => {
      try {
        await this.planner.importIntoSession(preview.session, mode);
        this.notice.set('Trainingsinhalte lokal gespeichert.');
      } finally {
        if (this.pending() === preview.request) this.mcp.dismissImport();
      }
    });
  }

  protected canReplace({ target }: SessionImportPreview): boolean {
    return target.contents.every(
      ({ actualArrowCount, actualDuration, actualLoad }) =>
        actualArrowCount === null && actualDuration === null && actualLoad === null,
    );
  }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      await action();
    } catch (error) {
      this.error.set((error as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
