import {
  MacroCycle,
  RegenerationPreview,
  RegenerationRow,
  SCHEDULE_REASON_TEXT,
  Session,
} from './models';
import {
  acceptPreview,
  generatePreview,
  generationBaseline,
  isManualSession,
  sessionProfile,
  validateCycle,
} from './planning';

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function recorded(session: Session): boolean {
  return (
    session.status !== 'planned' ||
    session.originalPlan !== null ||
    session.actualDuration !== null ||
    session.actualArrowCount !== null ||
    session.subjectiveLoad !== null ||
    session.contents.some(
      (b) => b.actualDuration !== null || b.actualArrowCount !== null || b.actualLoad !== null,
    )
  );
}

export function protectedSession(cycle: MacroCycle, session: Session): boolean {
  const baseline = session.generationBaseline && structuredClone(session.generationBaseline);
  // Phase deletion clears the live reference; historical baseline references remain metadata.
  if (baseline?.mesoCycleId && !cycle.mesocycles.some((m) => m.id === baseline.mesoCycleId))
    baseline.mesoCycleId = null;
  return (
    !session.generationBaseline ||
    session.manuallyModified ||
    session.individuallyPlanned ||
    recorded(session) ||
    !!session.notes ||
    session.areas.length > 0 ||
    session.plannedArrowCount !== null ||
    session.suggestionDecision !== null ||
    cycle.goals.some((g) => g.scope === 'session' && g.reference === session.id) ||
    !same(generationBaseline(session), baseline)
  );
}

/** Only scheduling fields are offered for an explicitly approved manual conflict. */
function scheduling(before: Session, source: Session): Session {
  return {
    ...structuredClone(before),
    date: source.date,
    startTime: source.startTime,
    plannedDuration: source.plannedDuration,
    name: source.name,
    mesoCycleId: source.mesoCycleId,
    reduced: source.reduced,
  };
}

export function regenerationPreview(cycle: MacroCycle): RegenerationPreview {
  const source = JSON.stringify(cycle);
  const occurrences = generatePreview(cycle, true);
  const existing = new Map(cycle.sessions.map((s) => [s.occurrenceKey, s]));
  const exclusions = new Set(cycle.exclusions);
  const rows: RegenerationRow[] = [];
  for (const occurrence of occurrences) {
    const before = existing.get(occurrence.key) ?? null;
    existing.delete(occurrence.key);
    if (exclusions.has(occurrence.key)) {
      rows.push({
        key: occurrence.key,
        sourceOccurrence: occurrence,
        reasonCodes: ['savedExclusion', ...occurrence.reasonCodes],
        kind: 'excluded',
        before: null,
        after: null,
        reason: SCHEDULE_REASON_TEXT.savedExclusion,
        choice: 'keep',
        canApply: false,
      });
      exclusions.delete(occurrence.key);
      continue;
    }
    // Ambiguous phases require an explicit assignment in the preview.
    const draft: MacroCycle = { ...cycle, sessions: [], exclusions: [] };
    acceptPreview(draft, [{ ...occurrence, selected: true, applyProfile: false }]);
    const generated = draft.sessions[0];
    if (!before) {
      rows.push({
        key: occurrence.key,
        sourceOccurrence: occurrence,
        reasonCodes: [
          ...occurrence.reasonCodes,
          occurrence.selected ? 'newOccurrence' : 'temporarySuppression',
        ],
        kind: occurrence.selected ? 'add' : 'excluded',
        before: null,
        after: generated,
        reason: occurrence.selected
          ? occurrence.ambiguous
            ? 'Mehrere Mesozyklen: Zuordnung auswählen oder unzugeordnet lassen.'
            : SCHEDULE_REASON_TEXT.newOccurrence
          : SCHEDULE_REASON_TEXT.temporarySuppression,
        choice: occurrence.selected ? 'apply' : 'keep',
        canApply: true,
      });
      continue;
    }
    const protectedValue = protectedSession(cycle, before);
    if (!occurrence.selected) {
      rows.push({
        key: occurrence.key,
        sourceOccurrence: occurrence,
        reasonCodes: [
          ...occurrence.reasonCodes,
          'temporarySuppression',
          ...(protectedValue ? ['protectedSession' as const] : []),
        ],
        kind: protectedValue ? 'conflict' : 'remove',
        before: structuredClone(before),
        after: null,
        reason:
          'Sonderzeitraum deaktiviert diesen Termin.' +
          (protectedValue ? ' ' + SCHEDULE_REASON_TEXT.protectedSession : ''),
        choice: protectedValue ? 'unresolved' : 'remove',
        canApply: false,
      });
      continue;
    }
    let after: Session;
    if (protectedValue) after = scheduling(before, generated);
    else {
      after = {
        ...structuredClone(before),
        ...generationBaseline(generated),
        ...sessionProfile(before),
      };
      // Retain content IDs unless changing to/from a non-archery default.
      if (before.contents.length === generated.contents.length)
        after.contents = structuredClone(before.contents);
    }
    const changed = !same(generationBaseline(before), generationBaseline(after));
    const typeConflict = protectedValue && before.sessionType !== generated.sessionType;
    after.generationBaseline = generationBaseline(after);
    rows.push({
      key: occurrence.key,
      sourceOccurrence: occurrence,
      reasonCodes: [
        ...occurrence.reasonCodes,
        changed || typeConflict
          ? protectedValue
            ? 'protectedSession'
            : 'sourceChanged'
          : 'unchanged',
      ],
      kind: changed || typeConflict ? (protectedValue ? 'conflict' : 'update') : 'unchanged',
      before: structuredClone(before),
      after,
      reason:
        changed || typeConflict
          ? protectedValue
            ? 'Trainerentscheidung, Durchführungsdaten, Ziel oder fehlender Generierungsstand: bewusst beibehalten. Nur Termin und Zuordnung können übernommen werden; Inhalte und Schwerpunkt bleiben erhalten.'
            : SCHEDULE_REASON_TEXT.sourceChanged
          : SCHEDULE_REASON_TEXT.unchanged,
      choice: changed || typeConflict ? (protectedValue ? 'unresolved' : 'apply') : 'keep',
      canApply: !recorded(before),
    });
  }
  for (const before of existing.values()) {
    const detached = before.sourceTrainingSlotId === null;
    const protectedValue = protectedSession(cycle, before);
    rows.push({
      key: before.occurrenceKey,
      sourceOccurrence: null,
      reasonCodes: detached
        ? [isManualSession(before) ? 'manualSession' : 'detachedSession']
        : ['sourceUnavailable', ...(protectedValue ? ['protectedSession' as const] : [])],
      kind: detached ? 'unchanged' : protectedValue ? 'conflict' : 'remove',
      before: structuredClone(before),
      after: null,
      reason: detached
        ? SCHEDULE_REASON_TEXT.detachedSession
        : SCHEDULE_REASON_TEXT.sourceUnavailable +
          (protectedValue ? ' ' + SCHEDULE_REASON_TEXT.protectedSession : ''),
      choice: detached ? 'keep' : protectedValue ? 'unresolved' : 'remove',
      canApply: false,
    });
  }
  for (const key of exclusions)
    rows.push({
      key,
      sourceOccurrence: null,
      reasonCodes: ['savedExclusion'],
      kind: 'excluded',
      before: null,
      after: null,
      reason: 'Gespeicherter Lösch-Ausschluss bleibt erhalten.',
      choice: 'keep',
      canApply: false,
    });
  return { source, rows };
}

export function regenerationChoices(
  row: RegenerationRow,
): Exclude<RegenerationRow['choice'], 'unresolved'>[] {
  if (row.kind === 'unchanged') return ['keep'];
  if (row.kind === 'remove') return ['keep', 'remove'];
  return row.canApply ? ['keep', 'apply'] : ['keep'];
}

export function applyRegeneration(cycle: MacroCycle, preview: RegenerationPreview): MacroCycle {
  if (preview.source !== JSON.stringify(cycle))
    throw new Error('Planung wurde verändert. Regenerierungsvorschau erneut erstellen.');
  const candidate = structuredClone(cycle);
  const sessions = new Map(candidate.sessions.map((session) => [session.occurrenceKey, session]));
  const exclusions = new Set(candidate.exclusions);
  for (const row of preview.rows) {
    if (row.choice === 'unresolved')
      throw new Error('Alle Konflikte zuerst ausdrücklich entscheiden.');
    if (row.choice === 'keep') {
      if (row.before && (row.kind === 'update' || row.kind === 'remove')) {
        const retained = sessions.get(row.key)!;
        retained.manuallyModified = true;
      }
      // Declining a new occurrence is a deliberate exclusion; source exclusions are not.
      if (row.kind === 'add') exclusions.add(row.key);
      continue;
    }
    if (row.choice === 'remove') {
      if (row.kind !== 'remove')
        throw new Error('Geschützte Einheit darf nicht durch Regenerierung gelöscht werden.');
      sessions.delete(row.key);
      continue;
    }
    if (!regenerationChoices(row).includes('apply') || !row.after)
      throw new Error('Diese Änderung kann nicht übernommen werden.');
    const next = structuredClone(row.after);
    if (
      row.kind === 'conflict' ||
      row.kind === 'excluded' ||
      !same(generationBaseline(next), next.generationBaseline)
    )
      next.manuallyModified = true;
    next.generationBaseline = generationBaseline(next);
    sessions.set(row.key, next);
  }
  candidate.exclusions = [...exclusions];
  candidate.sessions = [...sessions.values()].sort(
    (a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime),
  );
  const errors = validateCycle(candidate);
  if (errors.length) throw new Error(errors[0]);
  return candidate;
}
