import type { Session, Template, Workspace } from '../models';
import { applyTemplate, validateWorkspace } from '../planning';
import {
  templateImportPreview,
  type TemplateImportPreview,
  type TemplatePackage,
} from './exchange';

export type SessionImportMode = 'append' | 'replace';

interface SessionDestination {
  macrocycleId: string;
  sessionId: string;
}

export interface SessionImportPreview extends TemplateImportPreview, SessionDestination {
  cycleName: string;
  target: Session;
  template: Template;
}

function destination(workspace: Workspace, { macrocycleId, sessionId }: SessionDestination) {
  const cycle = workspace.cycles.find(({ id }) => id === macrocycleId);
  const target = cycle?.sessions.find(({ id }) => id === sessionId);
  if (!cycle || !target) throw new Error('Zieleinheit im Makrozyklus nicht gefunden.');
  return { cycle, target };
}

export function previewSessionImport(
  workspace: Workspace,
  packet: TemplatePackage,
  target: SessionDestination,
): SessionImportPreview {
  if (packet.templates.length !== 1)
    throw new Error(
      'Für den Import in eine Trainingseinheit muss das Paket genau eine Vorlage enthalten.',
    );
  const result = templateImportPreview(workspace, packet);
  const entry = destination(workspace, target);
  return {
    ...result,
    ...target,
    cycleName: entry.cycle.name,
    target: structuredClone(entry.target),
    template: result.templates[0],
  };
}

export function projectSessionImport(
  workspace: Workspace,
  preview: SessionImportPreview,
  mode: SessionImportMode,
): { workspace: Workspace; target: Session } {
  if (JSON.stringify(workspace) !== preview.source)
    throw new Error('Plan seit der Vorschau geändert. Import erneut öffnen.');
  const projected = structuredClone(workspace);
  if (preview.games)
    projected.games = [...(projected.games ?? []), ...structuredClone(preview.games)];
  const { target } = destination(projected, preview);
  applyTemplate([target], preview.template, mode);
  const errors = validateWorkspace(projected);
  if (errors.length) throw new Error(errors[0]);
  return { workspace: projected, target };
}
