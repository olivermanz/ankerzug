import {
  DEFAULT_SESSION_TYPES,
  TRAINING_AREAS,
  UNIT_TYPES,
  PHASES,
  phaseFor,
  type MacroCycle,
  type MesoCycle,
  type Session,
  type Snapshot,
} from './models';
import {
  acceptPreview,
  captureOriginalPlan,
  createManualSession,
  fillOpenProfile,
  generatePreview,
  localDate,
  newContent,
  sessionProfile,
  suggestedProfile,
} from './planning';
import { currentUnitType, leadingTrainingAreas } from './training-areas';
import { protectedSession } from './regeneration';

export interface SessionAppointmentQuery {
  from: string;
  to: string;
  startTime?: string;
  macrocycleId?: string;
}

export interface SessionPlan {
  macrocycleId: string;
  expectedRevision: number;
  date: string;
  startTime: string;
  target:
    | { kind: 'slot'; slotId: string }
    | { kind: 'manual'; confirmWithoutSlot: true }
    | { kind: 'existing'; sessionId: string; confirmOverwrite?: true };
  name: string;
  /** Deprecated compatibility input. */
  sessionType?: string;
  plannedDuration: number;
  mesocycleId?: string | null;
  acceptSuggestedProfile?: boolean;
  blocks: Array<{
    category?: string;
    durationMinutes: number;
    content: string;
    material?: string;
    notes?: string;
    plannedArrowCount?: number;
  }>;
}

function availableSlots(cycle: MacroCycle, from: string, to: string, startTime?: string) {
  return generatePreview(cycle, false, { from, to }).filter(
    (row) => row.selected && (startTime === undefined || row.startTime === startTime),
  );
}

function phaseAtAppointment(cycle: MacroCycle, date: string, savedMesocycleId: string | null) {
  const candidates = cycle.mesocycles.filter(
    (phase) => phase.startDate <= date && date <= phase.endDate,
  );
  const saved = cycle.mesocycles.find(({ id }) => id === savedMesocycleId);
  return { candidates, saved, phase: saved ?? (candidates.length === 1 ? candidates[0] : null) };
}

function sharedPhaseType(phase: MesoCycle, sharePlanningText: boolean): boolean {
  return sharePlanningText || Object.hasOwn(PHASES, phase.type);
}

function appointmentPhaseContext(
  cycle: MacroCycle,
  date: string,
  mesocycleId: string | null,
  sharePlanningText: boolean,
) {
  const { candidates, saved, phase } = phaseAtAppointment(cycle, date, mesocycleId);
  const phaseAssignment = saved
    ? 'saved'
    : phase
      ? 'suggested'
      : candidates.length > 1
        ? 'ambiguous'
        : 'unassigned';
  return {
    mesocycleId,
    phaseAssignment,
    candidateMesocycleIds: candidates.map(({ id }) => id),
    mesocycle: phase
      ? {
          id: phase.id,
          startDate: phase.startDate,
          endDate: phase.endDate,
          ...(sharedPhaseType(phase, sharePlanningText)
            ? { type: phase.type }
            : { typeHidden: true }),
          ...(sharePlanningText
            ? {
                name: phase.name,
                typeLabel: phaseFor(cycle.planning, phase.type)?.label,
              }
            : {}),
        }
      : null,
    suggestedProfile: phase ? suggestedProfile(cycle, phase, date) : null,
  };
}

export function findSessionAppointments(
  snapshot: Snapshot,
  { from, to, startTime, macrocycleId }: SessionAppointmentQuery,
  sharePlanningText: boolean,
) {
  const exact = from === to && startTime !== undefined;
  const cycles = snapshot.workspace.cycles.filter(
    (cycle) =>
      (!macrocycleId || cycle.id === macrocycleId) &&
      ((cycle.startDate <= to && cycle.endDate >= from) ||
        cycle.sessions.some((session) => session.date >= from && session.date <= to)),
  );
  const categories = sharePlanningText ? (snapshot.unitTypes ?? UNIT_TYPES) : UNIT_TYPES;
  const areas = sharePlanningText ? (snapshot.trainingAreas ?? TRAINING_AREAS) : TRAINING_AREAS;
  const legacyTypes = sharePlanningText
    ? (snapshot.sessionTypes ?? DEFAULT_SESSION_TYPES)
    : DEFAULT_SESSION_TYPES;
  const knownTypes = new Set(legacyTypes.map(({ code }) => code));
  const appointments = cycles.flatMap((cycle) => {
    const existing = cycle.sessions.filter(
      (session) =>
        session.date >= from &&
        session.date <= to &&
        (!startTime || startTime === session.startTime) &&
        (exact || session.status === 'planned'),
    );
    return [
      ...existing.map((session) => ({
        kind: 'existing' as const,
        macrocycleId: cycle.id,
        sessionId: session.id,
        date: session.date,
        startTime: session.startTime,
        plannedDuration: session.plannedDuration,
        sessionType: knownTypes.has(session.sessionType) ? session.sessionType : undefined,
        leadingTrainingAreas: leadingTrainingAreas(session.contents, areas, categories).map(
          ({ id, name }) => ({ id, name }),
        ),
        status: session.status,
        requiresOverwrite: protectedSession(cycle, session),
        ...appointmentPhaseContext(cycle, session.date, session.mesoCycleId, sharePlanningText),
        plannedProfile: sessionProfile(session),
        ...(sharePlanningText ? { name: session.name } : {}),
      })),
      ...availableSlots(cycle, from, to, startTime)
        .filter(
          (row) =>
            !cycle.sessions.some(
              (session) => session.date === row.date && session.startTime === row.startTime,
            ),
        )
        .map((row) => ({
          kind: 'slot' as const,
          macrocycleId: cycle.id,
          slotId: row.slotId,
          date: row.date,
          startTime: row.startTime,
          plannedDuration: row.duration,
          leadingTrainingAreas: [],
          reduced: row.reduced,
          ...appointmentPhaseContext(cycle, row.date, null, sharePlanningText),
          plannedProfile: null,
          ...(sharePlanningText ? { name: row.slotName } : {}),
        })),
    ];
  });
  return {
    today: localDate(),
    expectedRevision: snapshot.revision,
    macrocycles: cycles.map((cycle) => ({
      macrocycleId: cycle.id,
      from: cycle.startDate,
      to: cycle.endDate,
      availableMesocycleIds: cycle.mesocycles
        .filter((phase) => sharedPhaseType(phase, sharePlanningText))
        .map(({ id }) => id),
      ...(exact && from >= cycle.startDate && from <= cycle.endDate
        ? { phaseAtDate: appointmentPhaseContext(cycle, from, null, sharePlanningText) }
        : {}),
      ...(sharePlanningText ? { name: cycle.name } : {}),
    })),
    sessionTypes: legacyTypes.map(({ code, name }) => ({ code, name })),
    trainingAreas: areas.map(({ id, name }) => ({ id, name })),
    blockTypes: categories.map(({ code, name, trainingAreaId }) => ({
      code,
      name,
      trainingAreaId,
    })),
    appointments: appointments.sort(
      (a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime),
    ),
  };
}

export function projectSessionPlan(
  cycle: MacroCycle,
  plan: SessionPlan,
  sessionTypes: readonly string[],
  contentCategories: readonly string[],
  sharePlanningText = false,
): { session: Session; previous?: Session } {
  const { target, date, startTime, name, sessionType, plannedDuration } = plan;
  const matches = cycle.sessions.filter(
    (session) => session.date === date && session.startTime === startTime,
  );
  const draft = { date, startTime, name, plannedDuration };
  let previous: Session | undefined;
  let session: Session;
  if (target.kind === 'existing') {
    previous = matches.find(({ id }) => id === target.sessionId);
    if (!previous) throw new Error('Die Trainingseinheit passt nicht mehr zum Termin.');
    if (protectedSession(cycle, previous) && target.confirmOverwrite !== true)
      throw new Error('Bitte das Überschreiben der bestehenden Trainingseinheit bestätigen.');
    if (
      previous.contents.some(
        (block) =>
          block.actualArrowCount !== null ||
          block.actualDuration !== null ||
          block.actualLoad !== null,
      )
    )
      throw new Error('Blöcke mit Durchführungsdaten bleiben erhalten.');
    session = structuredClone(previous);
    captureOriginalPlan(session);
  } else {
    if (matches.length) throw new Error('Am Termin existiert bereits eine Trainingseinheit.');
    if (date < cycle.startDate || date > cycle.endDate)
      throw new Error('Der Termin liegt außerhalb des Makrozyklus.');
    const slots = availableSlots(cycle, date, date, startTime);
    if (target.kind === 'slot') {
      const row = slots.find(({ slotId }) => slotId === target.slotId);
      if (!row) throw new Error('Für den Termin ist dieser Trainingsslot nicht verfügbar.');
      const projection = { ...cycle, sessions: [], exclusions: [] };
      acceptPreview(projection, [row]);
      session = projection.sessions[0];
    } else {
      if (slots.length) throw new Error('Für den Termin ist ein Trainingsslot verfügbar.');
      session = createManualSession(cycle, draft);
    }
  }

  if (!name.trim()) throw new Error('Bitte einen Namen für die Trainingseinheit eingeben.');
  if (sessionType !== undefined && !sessionTypes.includes(sessionType))
    throw new Error('Unbekannter historischer Einheitentyp.');
  if (plan.mesocycleId !== undefined) {
    const phase = cycle.mesocycles.find(({ id }) => id === plan.mesocycleId);
    if (plan.mesocycleId !== null && !phase)
      throw new Error('Der Mesozyklus gehört nicht zum gewählten Makrozyklus.');
    if (phase && !sharedPhaseType(phase, sharePlanningText))
      throw new Error('Benutzerdefinierte Phasentypen erfordern die Freigabe der Planungstexte.');
    session.mesoCycleId = plan.mesocycleId;
  }
  if (plan.acceptSuggestedProfile) {
    const { phase } = phaseAtAppointment(cycle, date, session.mesoCycleId);
    if (!phase || plan.mesocycleId === null)
      throw new Error('Für ein Vorschlagsprofil bitte einen Mesozyklus zuordnen.');
    Object.assign(session, fillOpenProfile(session, suggestedProfile(cycle, phase, date)));
  }
  let offset = 0;
  const contents = plan.blocks.map((block) => {
    const category = currentUnitType(block.category ?? '');
    if (category && !contentCategories.includes(category))
      throw new Error('Unbekannter Trainingsblocktyp.');
    const content = {
      ...newContent(offset, block.durationMinutes, block.content.trim()),
      category,
      material: block.material?.trim() ?? '',
      notes: block.notes?.trim() ?? '',
      plannedArrowCount: block.plannedArrowCount ?? null,
    };
    offset += block.durationMinutes;
    return content;
  });
  if (offset > plannedDuration)
    throw new Error('Die Gesamtdauer der Trainingsblöcke überschreitet die geplante Dauer.');
  Object.assign(session, {
    name: name.trim(),
    plannedDuration,
    contents,
    manuallyModified: true,
    individuallyPlanned: true,
  });
  return { session, previous };
}
