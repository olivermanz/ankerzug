import { Injectable } from '@angular/core';
import type { AppError } from './models';

const retainedEvents = 25;

const operations = {
  load_workspace: 'workspace-load',
  save_workspace: 'workspace-save',
  recover_previous: 'workspace-recover',
  create_backup: 'backup-create',
  select_backup: 'backup-read',
  read_backup_pdf: 'backup-read',
  apply_zip_backup: 'backup-restore',
  restore_backup: 'backup-restore',
  read_template_package: 'template-package-read',
  read_game_package: 'game-package-read',
  read_macrocycle_package: 'macrocycle-package-read',
  validate_macrocycle_package: 'macrocycle-package-read',
} as const;

export type DiagnosticOperation =
  | (typeof operations)[keyof typeof operations]
  | 'mcp-session-import-review'
  | 'mcp-game-import-review'
  | 'mcp-session-import-apply'
  | 'mcp-game-import-apply';

export interface DiagnosticEvent {
  timestamp: string;
  operation: DiagnosticOperation;
  code: AppError['code'] | 'operationFailed';
}

function errorCode(error: unknown): DiagnosticEvent['code'] {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
  switch (code) {
    case 'invalidInput':
    case 'conflict':
    case 'storage':
    case 'invalidStoredValue':
      return code;
    default:
      return 'operationFailed';
  }
}

@Injectable({ providedIn: 'root' })
export class DiagnosticsService {
  private readonly events: DiagnosticEvent[] = [];

  recordCommandFailure(command: string, error: unknown): void {
    if (Object.hasOwn(operations, command)) {
      this.recordFailure(operations[command as keyof typeof operations], error);
    }
  }

  recordFailure(operation: DiagnosticOperation, error: unknown): void {
    // Store only fixed identifiers. Native errors can contain private text and file paths.
    this.events.unshift({ timestamp: new Date().toISOString(), operation, code: errorCode(error) });
    if (this.events.length > retainedEvents) this.events.pop();
  }

  recent(limit: number): DiagnosticEvent[] {
    return this.events.slice(0, limit);
  }
}
