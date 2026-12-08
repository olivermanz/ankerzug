import { z } from 'zod';
import {
  DEFAULT_SESSION_TYPES,
  MAX_INTEGER,
  PERIOD_TYPES,
  POLICIES,
  id,
  normalizePlanning,
  type Competition,
  type MacroCycle,
  type Snapshot,
  type SpecialPeriod,
  type TrainingSlot,
} from '../models';
import { cycleWarnings, generatePreview, newCycle, validDate } from '../planning';
import { PlanningPreviewError, samePlanValue } from '../planning-acceptance';

const key = z.string().min(1);
const name = z.string().trim().min(1);
const date = z.iso.date().refine(validDate);
const ref = z.strictObject({ ref: key });
const saved = z.strictObject({ id: key });
const reference = z.union([saved, ref]);
const cycleFields = z.strictObject({ name, startDate: date, endDate: date });
const competition = z.strictObject({
  name,
  date,
  priority: z.enum(['A', 'B', 'C']),
  location: z.string().optional(),
});
const slot = z.strictObject({
  name,
  weekday: z.number().int().min(0).max(6).describe('Sonntag = 0, Samstag = 6.'),
  startTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  defaultDuration: z.number().int().min(1).max(MAX_INTEGER),
  sessionType: key.optional(),
  campOnly: z.boolean().optional(),
  location: z.string().optional(),
  validFrom: date.nullable().optional(),
  validUntil: date.nullable().optional(),
});
const period = z.strictObject({
  name,
  startDate: date,
  endDate: date,
  type: z.enum(Object.keys(PERIOD_TYPES) as [SpecialPeriod['type'], ...SpecialPeriod['type'][]]),
  trainingPolicy: z.enum(
    Object.keys(POLICIES) as [
      SpecialPeriod['trainingPolicy'],
      ...SpecialPeriod['trainingPolicy'][],
    ],
  ),
  durationPercent: z.number().int().min(1).max(100).nullable().optional(),
  retainedSlots: z.array(reference).nullable().optional(),
});

function inputChanges<T extends z.ZodRawShape>(schema: z.ZodObject<T>) {
  return z
    .strictObject({
      add: z.array(schema.extend(ref.shape)).optional(),
      update: z.array(schema.partial().extend(saved.shape)).optional(),
    })
    .optional();
}

export const macrocyclePreviewSchema = z
  .strictObject({
    newCycle: cycleFields
      .extend({
        competitions: z.array(competition.extend(ref.shape)).min(1),
        mainCompetition: ref,
        slots: z.array(slot.extend(ref.shape)).optional(),
        specialPeriods: z.array(period.extend(ref.shape)).optional(),
      })
      .optional(),
    macrocycleId: key.optional(),
    changes: cycleFields
      .partial()
      .extend({
        competitions: inputChanges(competition),
        mainCompetition: reference.optional(),
        slots: inputChanges(slot),
        specialPeriods: inputChanges(period),
      })
      .optional(),
  })
  .refine(
    ({ newCycle, macrocycleId, changes }) =>
      newCycle ? !macrocycleId && !changes : Boolean(macrocycleId && changes),
    'Bitte newCycle oder macrocycleId mit changes angeben.',
  );

type PreviewRequest = z.infer<typeof macrocyclePreviewSchema>;
type Reference = z.infer<typeof reference>;

function projectRecords<RecordType extends { id: string }, Values>(
  previous: RecordType[],
  changes:
    | { add?: (Values & { ref: string })[]; update?: (Partial<Values> & { id: string })[] }
    | undefined,
  apply: (original: RecordType | undefined, fields: Partial<Values>, id: string) => RecordType,
) {
  const refs = new Map<string, string>();
  const updates = new Map<string, RecordType>();
  const additions: RecordType[] = [];
  for (const fields of changes?.update ?? []) {
    const original = previous.find(({ id }) => id === fields.id);
    if (!original)
      throw new PlanningPreviewError('Eine Kennung für die Änderung gehört nicht zum Makrozyklus.');
    if (updates.has(fields.id))
      throw new PlanningPreviewError('Eine Kennung für die Änderung ist doppelt.');
    const updated = apply(original, fields, fields.id);
    updates.set(
      fields.id,
      (Object.keys(updated) as Array<keyof RecordType>).every((key) =>
        samePlanValue(updated[key], original[key]),
      )
        ? original
        : updated,
    );
  }
  for (const fields of changes?.add ?? []) {
    if (refs.has(fields.ref))
      throw new PlanningPreviewError('Eine Referenz für einen neuen Eintrag ist doppelt.');
    const record = apply(undefined, fields, id());
    additions.push(record);
    refs.set(fields.ref, record.id);
  }
  const records = [...previous.map((record) => updates.get(record.id) ?? record), ...additions];
  const changed = [
    ...previous.flatMap((record) => {
      const updated = updates.get(record.id);
      return updated && !samePlanValue(updated, record)
        ? [{ operation: 'update', record: updated }]
        : [];
    }),
    ...additions.map((record) => ({ operation: 'add', record })),
  ];
  return {
    records,
    refs: [...refs].map(([ref, id]) => ({ ref, id })),
    changed,
    resolve(reference: Reference): string {
      const resolved = 'ref' in reference ? refs.get(reference.ref) : reference.id;
      if (!records.some(({ id }) => id === resolved))
        throw new PlanningPreviewError(
          'Eine Referenz kann in diesem Makrozyklus nicht aufgelöst werden.',
        );
      return resolved!;
    },
  };
}

export function previewMacrocycle(
  snapshot: Snapshot,
  request: PreviewRequest,
  shareArcherNames: boolean,
) {
  const { newCycle: draft, changes } = request;
  const before = draft
    ? undefined
    : snapshot.workspace.cycles.find(({ id }) => id === request.macrocycleId);
  if (!draft && !before) throw new PlanningPreviewError('Makrozyklus nicht gefunden.');
  const fields = draft ?? changes!;
  const cycle =
    structuredClone(before) ??
    newCycle(
      normalizePlanning(
        structuredClone(
          snapshot.workspace.planningTemplate ?? snapshot.workspace.cycles[0]?.planning,
        ),
      ),
      fields.startDate,
    );

  cycle.name = fields.name ?? cycle.name;
  cycle.startDate = fields.startDate ?? cycle.startDate;
  cycle.endDate = fields.endDate ?? cycle.endDate;

  const competitions = projectRecords<Competition, z.infer<typeof competition>>(
    before ? cycle.competitions : [],
    draft ? { add: draft.competitions } : changes?.competitions,
    (base, values, id) => ({
      id,
      name: values.name ?? base!.name,
      date: values.date ?? base!.date,
      priority: values.priority ?? base!.priority,
      location: values.location ?? base?.location ?? '',
    }),
  );
  cycle.competitions = competitions.records;
  if (fields.mainCompetition)
    cycle.mainCompetitionId = competitions.resolve(fields.mainCompetition);

  const publicTypes = new Set(DEFAULT_SESSION_TYPES.map(({ code }) => code));
  const slots = projectRecords<TrainingSlot, z.infer<typeof slot>>(
    cycle.slots,
    draft ? { add: draft.slots } : changes?.slots,
    (base, values, id) => {
      if (!shareArcherNames && values.sessionType && !publicTypes.has(values.sessionType))
        throw new PlanningPreviewError(
          'Benutzerdefinierte Einheitentypen erfordern die Freigabe der Planungstexte.',
        );
      return {
        id,
        name: values.name ?? base!.name,
        weekday: values.weekday ?? base!.weekday,
        startTime: values.startTime ?? base!.startTime,
        defaultDuration: values.defaultDuration ?? base!.defaultDuration,
        sessionType: values.sessionType ?? base?.sessionType ?? 'BAT',
        campOnly: values.campOnly ?? base?.campOnly ?? false,
        location: values.location ?? base?.location ?? '',
        validFrom: values.validFrom === null ? '' : (values.validFrom ?? base?.validFrom ?? ''),
        validUntil: values.validUntil === null ? '' : (values.validUntil ?? base?.validUntil ?? ''),
      };
    },
  );
  cycle.slots = slots.records;

  const periods = projectRecords<SpecialPeriod, z.infer<typeof period>>(
    cycle.periods,
    draft ? { add: draft.specialPeriods } : changes?.specialPeriods,
    (base, values, id) => ({
      id,
      name: values.name ?? base!.name,
      startDate: values.startDate ?? base!.startDate,
      endDate: values.endDate ?? base!.endDate,
      type: values.type ?? base!.type,
      trainingPolicy: values.trainingPolicy ?? base!.trainingPolicy,
      durationPercent:
        values.durationPercent === undefined
          ? (base?.durationPercent ?? null)
          : values.durationPercent,
      retainedSlotIds:
        values.retainedSlots === undefined
          ? (base?.retainedSlotIds ?? null)
          : (values.retainedSlots?.map(slots.resolve) ?? null),
    }),
  );
  cycle.periods = periods.records;

  const privateFields = <T extends object>(fields: T) => (shareArcherNames ? fields : {});
  return {
    candidate: { create: !!draft, cycle },
    previous: before,
    summary: {
      macrocycle: {
        id: cycle.id,
        startDate: cycle.startDate,
        endDate: cycle.endDate,
        mainCompetitionId: cycle.mainCompetitionId,
        ...privateFields({ name: cycle.name }),
      },
      competitions: competitions.changed.map(
        ({ operation, record: { name, location, ...data } }) => ({
          operation,
          ...data,
          ...privateFields({ name, location }),
        }),
      ),
      slots: slots.changed.map(({ operation, record }) => ({
        operation,
        ...projectTrainingSlot(record, shareArcherNames),
      })),
      specialPeriods: periods.changed.map(({ operation, record: { name, ...data } }) => ({
        operation,
        ...data,
        ...privateFields({ name }),
      })),
      references: {
        competitions: competitions.refs,
        slots: slots.refs,
        specialPeriods: periods.refs,
      },
      overlappingMacrocycleIds: snapshot.workspace.cycles
        .filter(
          (other) =>
            other.id !== cycle.id &&
            other.startDate <= cycle.endDate &&
            other.endDate >= cycle.startDate,
        )
        .map(({ id }) => id),
    },
  };
}

export function projectTrainingSlot(slot: TrainingSlot, shareArcherNames: boolean) {
  const { name, location, sessionType, ...data } = slot;
  return {
    ...data,
    validFrom: slot.validFrom || null,
    validUntil: slot.validUntil || null,
    ...(shareArcherNames || DEFAULT_SESSION_TYPES.some(({ code }) => code === sessionType)
      ? { sessionType }
      : {}),
    ...(shareArcherNames ? { name, location } : {}),
  };
}

export function visibleCycleWarnings(cycle: MacroCycle, shareArcherNames: boolean): string[] {
  return cycleWarnings(
    shareArcherNames
      ? cycle
      : {
          ...cycle,
          mesocycles: cycle.mesocycles.map((phase) => ({ ...phase, name: 'Mesozyklus' })),
          competitions: cycle.competitions.map((competition) => ({
            ...competition,
            name: 'Wettkampf',
          })),
          periods: cycle.periods.map((period) => ({ ...period, name: 'Sonderzeitraum' })),
        },
  );
}

export function macrocycleScheduleImpact(previous: MacroCycle | undefined, cycle: MacroCycle) {
  const sourceChanged =
    !previous ||
    previous.startDate !== cycle.startDate ||
    previous.endDate !== cycle.endDate ||
    !samePlanValue(previous.slots, cycle.slots) ||
    !samePlanValue(previous.periods, cycle.periods);
  if (!sourceChanged) return { requiresSchedulePreview: false, affectedSessions: 0 };
  if (!previous?.sessions.length)
    return { requiresSchedulePreview: cycle.slots.length > 0, affectedSessions: 0 };
  const relevantValues = (row: ReturnType<typeof generatePreview>[number]) => [
    row.date,
    row.startTime,
    row.duration,
    row.sessionType,
    row.mesoCycleId,
    row.selected,
    row.reduced,
    row.slotName,
    row.location,
  ];
  const before = new Map(
    generatePreview(previous, true).map((row) => [row.key, relevantValues(row)]),
  );
  const next = new Map(generatePreview(cycle, true).map((row) => [row.key, relevantValues(row)]));
  const affected = previous.sessions.filter(
    (session) =>
      ((session.date < cycle.startDate || session.date > cycle.endDate) &&
        session.date >= previous.startDate &&
        session.date <= previous.endDate) ||
      !samePlanValue(before.get(session.occurrenceKey), next.get(session.occurrenceKey)),
  );
  return {
    requiresSchedulePreview: true,
    affectedSessions: affected.length,
    affectedSessionSample: affected
      .slice(0, 25)
      .map(({ id, date, startTime }) => ({ id, date, startTime })),
  };
}
