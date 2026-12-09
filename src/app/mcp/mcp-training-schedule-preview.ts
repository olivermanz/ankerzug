import { z } from 'zod';
import {
  MAX_INTEGER,
  PHASES,
  SCHEDULE_REASON_TEXT,
  SESSION_TYPES,
  id,
  type MacroCycle,
  type Occurrence,
  type PhaseProfile,
  type RegenerationRow,
  type Snapshot,
} from '../models';
import {
  acceptPreview,
  fillOpenProfile,
  generatePreview,
  sessionProfile,
  suggestedProfile,
  validDate,
  validateCycle,
} from '../planning';
import { PlanningPreviewError, samePlanValue } from '../planning-acceptance';
import { applyRegeneration, regenerationChoices, regenerationPreview } from '../regeneration';
import type { PlanningAccess, PlanningPreviewStore } from './mcp-planning-previews';

const modeSchema = z.enum(['initial', 'regeneration']);
const choice = z.enum(['apply', 'keep', 'remove']);
const rowOverride = z.strictObject({
  rowId: z.uuid(),
  choice: choice.optional(),
  mesocycleId: z.string().min(1).nullable().optional(),
  durationMinutes: z.int().min(1).max(MAX_INTEGER).optional(),
  sessionType: z.string().min(1).optional(),
});

export const trainingSchedulePreviewSchema = z
  .strictObject({
    macrocycleId: z.string().min(1).optional(),
    previewId: z.uuid().optional(),
    mode: modeSchema.optional(),
    acceptSuggestedProfile: z
      .boolean()
      .optional()
      .describe(
        'Offene Belastungsdimensionen ausgewählter neuer oder automatisch geänderter Termine aus dem Vorschlag übernehmen.',
      ),
    overrides: z.array(rowOverride).min(1).optional(),
    offset: z.int().nonnegative().optional(),
    limit: z.int().min(1).max(100).optional(),
  })
  .refine(
    ({ macrocycleId, previewId, mode, overrides }) =>
      previewId ? !macrocycleId && !mode : !!macrocycleId && !overrides,
    'Bitte macrocycleId für einen neuen Vorschlag oder previewId zum Fortsetzen angeben.',
  );

type Request = z.infer<typeof trainingSchedulePreviewSchema>;
type Decision = z.infer<typeof rowOverride>;
type Choice = z.infer<typeof choice>;
type Mode = z.infer<typeof modeSchema>;
type Entry = { rowId: string; key: string } & (
  { initial: Occurrence; change?: never } | { initial?: never; change: RegenerationRow }
);
interface Source {
  mode: Mode;
  rows: Entry[];
  fingerprint?: string;
}

function sourcePreview(cycle: MacroCycle, mode: Mode): Source {
  if (mode === 'initial') {
    return {
      mode,
      rows: generatePreview(cycle).map((initial) => ({ rowId: id(), key: initial.key, initial })),
    };
  }
  const preview = regenerationPreview(cycle);
  return {
    mode,
    rows: preview.rows.map((change) => ({ rowId: id(), key: change.key, change })),
    fingerprint: preview.source,
  };
}

function allowedChoices(entry: Entry): Choice[] {
  return entry.change ? regenerationChoices(entry.change) : ['apply', 'keep'];
}

function collectDecisions(
  cycle: MacroCycle,
  source: Source,
  current: Map<string, Decision>,
  overrides: Decision[],
  access: PlanningAccess,
): Map<string, Decision> {
  const entries = new Map(source.rows.map((entry) => [entry.rowId, entry]));
  const phases = new Map(cycle.mesocycles.map(({ id, type }) => [id, type]));
  const supplied = new Set<string>();
  for (const decision of overrides) {
    const { rowId, choice, mesocycleId, durationMinutes, sessionType } = decision;
    const entry = entries.get(rowId);
    if (!entry || supplied.has(rowId))
      throw new PlanningPreviewError(
        'Eine Zeilen-ID fehlt in der Vorschau oder wurde doppelt geändert.',
      );
    supplied.add(rowId);
    const allowed = allowedChoices(entry);
    if (choice && !allowed.includes(choice))
      throw new PlanningPreviewError('Diese Entscheidung ist für den Termin nicht zulässig.');
    if (
      mesocycleId !== undefined &&
      (!allowed.includes('apply') || (mesocycleId !== null && !phases.has(mesocycleId)))
    )
      throw new PlanningPreviewError('Diese Phasenzuordnung ist für den Termin nicht zulässig.');
    if (mesocycleId && !access.shareArcherNames && !Object.hasOwn(PHASES, phases.get(mesocycleId)!))
      throw new PlanningPreviewError(
        'Benutzerdefinierte Phasentypen erfordern die Freigabe der Planungstexte.',
      );
    if (entry.change && (durationMinutes !== undefined || sessionType !== undefined))
      throw new PlanningPreviewError(
        'Dauer und Einheitentyp können hier nur bei der ersten Erzeugung geändert werden.',
      );
    if (sessionType !== undefined && !SESSION_TYPES.includes(sessionType))
      throw new PlanningPreviewError(
        access.shareArcherNames
          ? 'Der Einheitentyp steht für Terminplanung nicht zur Verfügung.'
          : 'Benutzerdefinierte Einheitentypen erfordern die Freigabe der Planungstexte.',
      );
    const merged = { ...current.get(rowId), ...decision };
    if (entry.change && mesocycleId !== undefined) {
      if (choice && choice !== 'apply')
        throw new PlanningPreviewError(
          'Eine neue Phasenzuordnung erfordert das Übernehmen des Vorschlags.',
        );
      merged.choice = 'apply';
    }
    if (entry.change && choice && choice !== 'apply') delete merged.mesocycleId;
    current.set(rowId, merged);
  }
  return current;
}

const openProfile: PhaseProfile = { volume: null, intensity: null, competitionSpecificity: null };

function activeRow(
  entry: Entry,
  decision: Decision | undefined,
  profileAt: (mesocycleId: string | null, date: string) => PhaseProfile | null,
  acceptSuggestedProfile: boolean,
) {
  if (entry.initial) {
    const occurrence = entry.initial;
    const mesoCycleId =
      decision?.mesocycleId !== undefined ? decision.mesocycleId : occurrence.mesoCycleId;
    const suggested = profileAt(mesoCycleId, occurrence.date);
    return {
      entry,
      suggested,
      initial: {
        ...occurrence,
        selected: decision?.choice ? decision.choice === 'apply' : occurrence.selected,
        duration: decision?.durationMinutes ?? occurrence.duration,
        sessionType: decision?.sessionType ?? occurrence.sessionType,
        mesoCycleId,
        profile: suggested ?? openProfile,
        applyProfile: !!suggested && acceptSuggestedProfile,
      },
      change: null,
    };
  }
  const change = entry.change;
  const choice = decision?.choice ?? change.choice;
  let after =
    change.after && decision?.mesocycleId !== undefined
      ? { ...change.after, mesoCycleId: decision.mesocycleId }
      : change.after;
  const proposed = choice === 'keep' && change.before ? change.before : after;
  const suggested = proposed ? profileAt(proposed.mesoCycleId, proposed.date) : null;
  if (
    acceptSuggestedProfile &&
    choice === 'apply' &&
    change.kind !== 'conflict' &&
    suggested &&
    after
  ) {
    const profile = fillOpenProfile(after, suggested);
    after = {
      ...after,
      ...profile,
      generationBaseline: after.generationBaseline && {
        ...after.generationBaseline,
        ...profile,
      },
    };
  }
  return {
    entry,
    suggested,
    initial: null,
    change: {
      ...change,
      choice,
      after,
    },
  };
}

function originFromKey(key: string) {
  const match = /^(.+)@(\d{4}-\d{2}-\d{2})$/.exec(key);
  return match && validDate(match[2]) ? { slotId: match[1], date: match[2] } : null;
}

function projectRow(
  { entry, initial, change, suggested }: ReturnType<typeof activeRow>,
  slots: ReadonlyMap<string, MacroCycle['slots'][number]>,
  sharePlanningText: boolean,
) {
  const source = entry.initial ?? change?.sourceOccurrence;
  const before = change?.before;
  const after = change?.after;
  const origin = originFromKey(entry.key);
  const slotId =
    source?.slotId ?? before?.sourceTrainingSlotId ?? (before ? null : (origin?.slotId ?? null));
  const slot = slotId ? slots.get(slotId) : undefined;
  const date = source?.date ?? before?.date ?? origin?.date ?? null;
  const startTime = source?.startTime ?? before?.startTime ?? null;
  const choice = change?.choice ?? (initial?.selected ? 'apply' : 'keep');
  const selected =
    choice === 'apply' ||
    (choice === 'keep' && !!before && before.status !== 'cancelled' && before.status !== 'moved');
  const phaseId = initial?.mesoCycleId ?? after?.mesoCycleId ?? null;
  const phaseCandidateIds = source?.phaseCandidateIds ?? [];
  const sessionType =
    initial?.sessionType ?? after?.sessionType ?? before?.sessionType ?? source?.sessionType;
  const visibleType = (type: string | undefined) =>
    type && (sharePlanningText || SESSION_TYPES.includes(type)) ? type : undefined;
  const kept = choice === 'keep' ? before : null;
  const reasonCodes = change?.reasonCodes ?? [
    ...(source?.reasonCodes ?? []),
    'newOccurrence' as const,
  ];
  const willPersistExclusion = choice === 'keep' && (!!initial || change?.kind === 'add');
  return {
    rowId: entry.rowId,
    date,
    startTime,
    slotId,
    kind: change?.kind ?? 'add',
    choice,
    allowedChoices: allowedChoices(entry),
    canChooseMesocycle: allowedChoices(entry).includes('apply'),
    canEditDurationAndType: !!initial,
    selected,
    reduced: choice === 'keep' && before ? before.reduced : (source?.reduced ?? false),
    savedExclusion: reasonCodes.includes('savedExclusion'),
    willPersistExclusion,
    sourceDurationMinutes: source || before ? (slot?.defaultDuration ?? null) : null,
    originalDurationMinutes:
      before?.plannedDuration ?? (source ? (slot?.defaultDuration ?? null) : null),
    proposedDurationMinutes: initial?.duration ?? after?.plannedDuration ?? null,
    effectiveDate: kept?.date ?? (selected ? date : null),
    effectiveStartTime: kept?.startTime ?? (selected ? startTime : null),
    effectiveSessionType: visibleType(kept?.sessionType ?? (selected ? sessionType : undefined)),
    suggestedProfile: suggested,
    plannedProfile: kept
      ? sessionProfile(kept)
      : selected
        ? initial
          ? initial.applyProfile
            ? initial.profile
            : openProfile
          : after
            ? sessionProfile(after)
            : null
        : null,
    effectiveDurationMinutes: selected
      ? ((choice === 'keep'
          ? before?.plannedDuration
          : (initial?.duration ?? after?.plannedDuration)) ?? null)
      : null,
    proposedMesocycleId: phaseId,
    effectiveMesocycleId: selected
      ? choice === 'keep'
        ? (before?.mesoCycleId ?? null)
        : phaseId
      : null,
    phaseCandidateIds,
    ambiguousMesocycle: phaseCandidateIds.length > 1 && phaseId === null,
    ...(before
      ? {
          previous: {
            sessionId: before.id,
            date: before.date,
            startTime: before.startTime,
            status: before.status,
            sessionType: visibleType(before.sessionType),
            mesocycleId: before.mesoCycleId,
            plannedProfile: sessionProfile(before),
            ...(sharePlanningText ? { sessionName: before.name } : {}),
          },
        }
      : {}),
    ...(sharePlanningText ? { slotName: source?.slotName ?? slot?.name } : {}),
    sessionType: visibleType(sessionType),
    reasons: [...new Set(reasonCodes)].map((code) => ({ code, text: SCHEDULE_REASON_TEXT[code] })),
    ...(change ? { explanation: change.reason } : {}),
  };
}

function scheduleChanges(cycle: MacroCycle, candidate: MacroCycle | null) {
  const previous = new Map(cycle.sessions.map((session) => [session.id, session]));
  const added: string[] = [];
  const updated: string[] = [];
  const oldExclusions = new Set(cycle.exclusions);
  for (const session of candidate?.sessions ?? []) {
    const before = previous.get(session.id);
    if (!before) added.push(session.id);
    else if (!samePlanValue(before, session)) updated.push(session.id);
    previous.delete(session.id);
  }
  const removed = candidate ? [...previous.keys()] : [];
  return {
    counts: {
      added: added.length,
      updated: updated.length,
      removed: removed.length,
      addedExclusions: candidate?.exclusions.filter((key) => !oldExclusions.has(key)).length ?? 0,
    },
    ids: { added, updated, removed },
    lookup: ['list_training_sessions', 'list_training_slots'],
  };
}

function resolvedSchedule(
  cycle: MacroCycle,
  source: Source,
  decisions: Map<string, Decision>,
  access: PlanningAccess,
  acceptSuggestedProfile: boolean,
) {
  const phases = new Map(cycle.mesocycles.map((phase) => [phase.id, phase]));
  const profileAt = (phaseId: string | null, date: string) => {
    const phase = phaseId ? phases.get(phaseId) : undefined;
    return phase ? suggestedProfile(cycle, phase, date) : null;
  };
  const active = source.rows.map((entry) =>
    activeRow(entry, decisions.get(entry.rowId), profileAt, acceptSuggestedProfile),
  );
  const slots = new Map(cycle.slots.map((slot) => [slot.id, slot]));
  const rows = active
    .map((row) => projectRow(row, slots, access.shareArcherNames))
    .sort(
      (a, b) =>
        (a.date ?? '9999-12-31').localeCompare(b.date ?? '9999-12-31') ||
        (a.startTime ?? '').localeCompare(b.startTime ?? '') ||
        (a.slotId ?? '').localeCompare(b.slotId ?? '') ||
        a.rowId.localeCompare(b.rowId),
    );
  const unresolved = rows.filter(({ choice }) => choice === 'unresolved').length;
  const selected = rows.filter((row) => row.selected);
  let candidate: MacroCycle | null = null;
  let errors: string[] = [];
  if (!unresolved) {
    if (source.mode === 'initial') {
      candidate = structuredClone(cycle);
      acceptPreview(
        candidate,
        active.flatMap(({ initial }) => (initial ? [initial] : [])),
      );
    } else {
      candidate = applyRegeneration(cycle, {
        source: source.fingerprint!,
        rows: active.flatMap(({ change }) => (change ? [change] : [])),
      });
    }
    errors = [...new Set(validateCycle(candidate))];
  }
  const changes = scheduleChanges(cycle, candidate);
  const unchanged = !!candidate && Object.values(changes.counts).every((count) => count === 0);
  const canApply = !errors.length && !unchanged && candidate !== null;
  return {
    candidate: canApply ? { create: false, cycle: candidate! } : null,
    changes,
    view: {
      rows,
      acceptSuggestedProfile,
      changes: candidate ? changes.counts : null,
      counts: {
        total: rows.length,
        selected: selected.length,
        reduced: selected.filter((row) => row.reduced).length,
        skipped: rows.length - selected.length - unresolved,
        unresolved,
        selectedMinutes: selected.reduce(
          (total, row) => total + (row.effectiveDurationMinutes ?? 0),
          0,
        ),
        willPersistExclusions: rows.filter((row) => row.willPersistExclusion).length,
      },
      canApply,
      unchanged,
      errors,
    },
  };
}

interface ScheduleDraft {
  source: Source;
  decisions: Map<string, Decision>;
  view: ReturnType<typeof resolvedSchedule>['view'];
}

export function previewTrainingSchedule(
  snapshot: Snapshot,
  request: Request,
  store: PlanningPreviewStore,
  access: PlanningAccess,
  epoch: number,
) {
  const previewId = request.previewId;
  const revision = snapshot.revision;
  const previous = previewId
    ? store.read<ScheduleDraft>(previewId, 'trainingSchedule', revision, access, epoch)
    : undefined;
  const macrocycleId = previous?.macrocycleId ?? request.macrocycleId;
  const cycle = snapshot.workspace.cycles.find((cycle) => cycle.id === macrocycleId);
  if (!cycle) throw new PlanningPreviewError('Makrozyklus nicht gefunden.');

  const existingSchedule = cycle.sessions.length > 0 || cycle.exclusions.length > 0;
  const mode =
    previous?.state.source.mode ?? request.mode ?? (existingSchedule ? 'regeneration' : 'initial');
  if (mode === 'initial' && existingSchedule)
    throw new PlanningPreviewError(
      'Gespeicherte Einheiten oder Ausschlüsse erfordern eine Regenerierung.',
    );
  const errors = validateCycle(cycle);
  if (errors.length) throw new PlanningPreviewError(errors[0]);

  const resultPage = (
    view: ScheduleDraft['view'],
    confirmation: { previewId: string; expectedRevision: number },
  ) => {
    const { rows, ...summary } = view;
    const offset = request.offset ?? 0;
    const end = offset + (request.limit ?? 25);
    return {
      ...confirmation,
      ...summary,
      macrocycleId: cycle.id,
      mode,
      availableMesocycleIds: cycle.mesocycles
        .filter(({ type }) => access.shareArcherNames || Object.hasOwn(PHASES, type))
        .map(({ id }) => id),
      nextOffset: end < rows.length ? end : null,
      items: rows.slice(offset, end),
    };
  };
  if (previous && previewId && !request.overrides && request.acceptSuggestedProfile === undefined)
    return resultPage(previous.state.view, { previewId, expectedRevision: revision });

  const source = previous?.state.source ?? sourcePreview(cycle, mode);
  const decisions = collectDecisions(
    cycle,
    source,
    previous?.state.decisions ?? new Map(),
    request.overrides ?? [],
    access,
  );
  const acceptSuggestedProfile =
    request.acceptSuggestedProfile ?? previous?.state.view.acceptSuggestedProfile ?? false;
  const { candidate, changes, view } = resolvedSchedule(
    cycle,
    source,
    decisions,
    access,
    acceptSuggestedProfile,
  );
  const draft = {
    action: 'trainingSchedule' as const,
    macrocycleId: cycle.id,
    expectedRevision: revision,
    candidate,
    changes,
    state: { source, decisions, view },
  };
  const confirmation = previewId
    ? store.replace(previewId, draft, access, epoch)
    : store.add(draft, access, epoch);
  return resultPage(view, confirmation);
}
