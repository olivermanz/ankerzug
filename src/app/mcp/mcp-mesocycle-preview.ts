import { z } from 'zod';
import { PHASES, phaseFor, type MacroCycle, type MesoCycle, type Snapshot } from '../models';
import { phaseAssignmentPreview, projectPhaseAssignments } from '../phase-assignment';
import { phaseProposal, validDate, validateCycle } from '../planning';
import { PlanningPreviewError } from '../planning-acceptance';
import { visibleCycleWarnings } from './mcp-macrocycle-preview';
import type { PlanningAccess, PlanningPreviewStore } from './mcp-planning-previews';

const id = z.string().min(1);
const date = z.iso.date().refine(validDate);
const dimension = z.int().min(1).max(5).nullable().optional();
const phaseEdit = z.strictObject({
  phaseId: id,
  startDate: date.optional(),
  endDate: date.optional(),
  type: id.optional(),
  targetCompetitionId: id.nullable().optional(),
  volume: dimension,
  intensity: dimension,
  competitionSpecificity: dimension,
});

export const mesocyclePreviewSchema = z
  .strictObject({
    macrocycleId: id.optional().describe('Makrozyklus-ID für eine neue Phasenvorschau.'),
    previewId: z
      .uuid()
      .optional()
      .describe('Ausgangsvorschau für Änderungen oder weitere Zuordnungen.'),
    replacement: z
      .literal('replace')
      .optional()
      .describe('Bewusstes Ersetzen der gespeicherten Phasen.'),
    edits: z.array(phaseEdit).min(1).optional(),
    offset: z
      .int()
      .nonnegative()
      .optional()
      .describe('Für weitere Zuordnungen nextOffset verwenden.'),
    limit: z.int().min(1).max(100).optional().describe('Zuordnungen pro Seite. Standard: 25.'),
  })
  .refine(
    ({ macrocycleId, previewId, replacement, edits }) =>
      previewId ? !macrocycleId : !!macrocycleId && !replacement && !edits,
    'Bitte macrocycleId für einen neuen Vorschlag oder previewId zum Fortsetzen angeben.',
  );

type MesocycleRequest = z.infer<typeof mesocyclePreviewSchema>;
interface MesocycleDraft {
  phases: MesoCycle[];
  replaceExisting: boolean;
}

function editPhases(
  cycle: MacroCycle,
  phases: MesoCycle[],
  edits: NonNullable<MesocycleRequest['edits']>,
  sharePlanningText: boolean,
): MesoCycle[] {
  const byId = new Map(phases.map((phase) => [phase.id, phase]));
  const edited = new Set<string>();
  for (const { phaseId, ...values } of edits) {
    const phase = byId.get(phaseId);
    if (!phase || edited.has(phaseId))
      throw new PlanningPreviewError(
        'Eine Phasenkennung fehlt in der Vorschau oder wurde doppelt geändert.',
      );
    edited.add(phaseId);
    if (values.type !== undefined) {
      if (!sharePlanningText && !Object.hasOwn(PHASES, values.type))
        throw new PlanningPreviewError(
          'Benutzerdefinierte Phasentypen erfordern die Freigabe der Planungstexte.',
        );
      const definition = phaseFor(cycle.planning, values.type);
      if (!definition)
        throw new PlanningPreviewError(
          'Der Phasentyp gehört nicht zur Planungskonfiguration des Makrozyklus.',
        );
      byId.set(phaseId, { ...phase, ...values, name: definition.label });
    } else {
      byId.set(phaseId, { ...phase, ...values });
    }
  }
  return [...byId.values()];
}

export function previewMesocycles(
  snapshot: Snapshot,
  request: MesocycleRequest,
  store: PlanningPreviewStore,
  access: PlanningAccess,
  epoch: number,
) {
  const id = request.previewId;
  const revision = snapshot.revision;
  const previous = id
    ? store.read<MesocycleDraft>(id, 'mesocycles', revision, access, epoch)
    : undefined;
  const macrocycleId = previous?.macrocycleId ?? request.macrocycleId;
  const cycle = snapshot.workspace.cycles.find((cycle) => cycle.id === macrocycleId);
  if (!cycle) throw new PlanningPreviewError('Makrozyklus nicht gefunden.');

  const currentErrors = validateCycle(cycle);
  if (currentErrors.length) throw new PlanningPreviewError(currentErrors[0]);
  let calculated: MesoCycle[];
  try {
    calculated = previous ? previous.state.phases : phaseProposal(cycle);
  } catch {
    throw new PlanningPreviewError(
      'Aus der Planungskonfiguration konnte kein Phasenvorschlag berechnet werden.',
    );
  }
  const phases = request.edits
    ? editPhases(cycle, calculated, request.edits, access.shareArcherNames)
    : calculated;
  const replaceExisting = request.replacement === 'replace' || !!previous?.state.replaceExisting;
  const requiresReplacementDecision = cycle.mesocycles.length > 0 && !replaceExisting;

  const preview = phaseAssignmentPreview(cycle, phases);
  const projected = projectPhaseAssignments(cycle, preview);
  const errors = [...new Set(validateCycle(projected))];
  const warnings = visibleCycleWarnings(projected, access.shareArcherNames);
  const ambiguous = preview.assignments.filter(
    ({ retained, matches }) => !retained && matches.length > 1,
  ).length;
  if (ambiguous)
    warnings.push(
      'Mehrere Mesozyklen: Bei überlappenden Phasen bleibt die automatische Zuordnung offen.',
    );
  const visibleType = (type: string) => access.shareArcherNames || Object.hasOwn(PHASES, type);
  const requiresPlanningText = phases.some(({ type }) => !visibleType(type));
  const canApply = !errors.length && !requiresReplacementDecision && !requiresPlanningText;
  const retainedIds = new Set(preview.retained.map(({ id }) => id));
  const replacedPhaseIds = cycle.mesocycles
    .filter(({ id }) => !retainedIds.has(id))
    .map(({ id }) => id);
  const changedSessions = preview.assignments.filter(
    ({ previous, next }) => previous !== next,
  ).length;
  const draft = {
    action: 'mesocycles' as const,
    macrocycleId: cycle.id,
    expectedRevision: revision,
    candidate: canApply ? { create: false, cycle: projected } : null,
    blockedBy: requiresPlanningText
      ? ('planningText' as const)
      : requiresReplacementDecision
        ? ('phaseReplacement' as const)
        : undefined,
    changes: {
      counts: {
        mesocycles: phases.length,
        retainedMesocycles: retainedIds.size,
        replacedMesocycles: replacedPhaseIds.length,
        changedSessionAssignments: changedSessions,
      },
      ids: { mesocycles: phases.map(({ id }) => id), retainedMesocycles: [...retainedIds] },
      lookup: ['list_mesocycles', 'list_training_sessions'],
    },
    state: { phases, replaceExisting },
  };
  const confirmation = !id
    ? store.add(draft, access, epoch)
    : request.edits || request.replacement
      ? store.replace(id, draft, access, epoch)
      : { previewId: id, expectedRevision: revision };

  const competitions = new Map(cycle.competitions.map((event) => [event.id, event]));
  const aPeakIds = new Map<string, string[]>();
  for (const { id, priority, date } of cycle.competitions) {
    if (priority !== 'A') continue;
    const ids = aPeakIds.get(date) ?? [];
    ids.push(id);
    aPeakIds.set(date, ids);
  }
  const phaseFields = (phase: MesoCycle) => {
    const target = phase.targetCompetitionId
      ? competitions.get(phase.targetCompetitionId)
      : undefined;
    const typeVisible = visibleType(phase.type);
    return {
      id: phase.id,
      startDate: phase.startDate,
      endDate: phase.endDate,
      sequenceNumber: phase.sequenceNumber,
      targetCompetitionId: phase.targetCompetitionId,
      sameDayACompetitionIds:
        target?.priority === 'A'
          ? (aPeakIds.get(target.date) ?? []).filter((id) => id !== target.id).sort()
          : [],
      volume: phase.volume,
      intensity: phase.intensity,
      competitionSpecificity: phase.competitionSpecificity,
      type: typeVisible ? phase.type : undefined,
      ...(!typeVisible ? { typeHidden: true } : {}),
      ...(access.shareArcherNames ? { name: phase.name, description: phase.description } : {}),
    };
  };
  const offset = request.offset ?? 0;
  const total = preview.assignments.length;
  const end = offset + (request.limit ?? 25);
  const assignmentRows = [...preview.assignments].sort(
    (a, b) =>
      a.session.date.localeCompare(b.session.date) ||
      a.session.startTime.localeCompare(b.session.startTime) ||
      a.session.id.localeCompare(b.session.id),
  );
  return {
    ...confirmation,
    macrocycleId: cycle.id,
    canApply,
    requiresReplacementDecision,
    requiresPlanningText,
    replacement: replaceExisting ? 'replace' : null,
    phaseTypes: (cycle.planning.phases ?? [])
      .filter(({ code }) => visibleType(code))
      .map(({ code, label }) => ({
        type: code,
        label: access.shareArcherNames ? label : PHASES[code],
      })),
    phases: phases.map(phaseFields),
    retainedPhases: preview.retained.map(phaseFields),
    replacedPhaseIds,
    assignments: {
      total,
      nextOffset: end < total ? end : null,
      items: assignmentRows
        .slice(offset, end)
        .map(({ session, previous, next, retained, matches }) => ({
          sessionId: session.id,
          date: session.date,
          startTime: session.startTime,
          previousMesocycleId: previous,
          proposedMesocycleId: next,
          candidateMesocycleIds: matches,
          state: retained
            ? 'retained'
            : matches.length > 1
              ? 'ambiguous'
              : next
                ? 'unique'
                : 'unassigned',
          ...(access.shareArcherNames ? { sessionName: session.name } : {}),
        })),
    },
    assignmentCounts: { changed: changedSessions, ambiguous },
    warnings,
    errors,
  };
}
