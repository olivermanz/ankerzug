import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  DEFAULT_SESSION_TYPES,
  TRAINING_AREAS,
  UNIT_TYPES,
  PERIOD_TYPES,
  PHASES,
  phaseFor,
  POLICIES,
} from '../models';
import type { Content, MacroCycle, Snapshot } from '../models';
import { localDate, plannedArrowTotals, sessionProfile, validDate } from '../planning';
import { leadingTrainingAreas } from '../training-areas';
import { projectTrainingSlot } from './mcp-macrocycle-preview';

const date = z.iso.date().refine(validDate, 'Expected a real calendar date in YYYY-MM-DD format.');
const paginationSchema = z.strictObject({
  limit: z.number().int().min(1).max(100).optional().describe('Treffer pro Seite. Standard: 25.'),
  offset: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Für weitere Treffer nextOffset aus der Antwort verwenden.'),
});
const pageSchema = paginationSchema.extend({
  macrocycleId: z.string().min(1).optional().describe('Makrozyklus-ID. Ohne ID alle Makrozyklen.'),
});
const querySchema = pageSchema.extend({
  from: date.optional().describe('Inklusiver Beginn im Format YYYY-MM-DD.'),
  to: date.optional().describe('Inklusives Ende im Format YYYY-MM-DD.'),
  order: z
    .enum(['asc', 'desc'])
    .optional()
    .describe('Sortierung nach Termin oder Beginn. Standard: asc.'),
});
type Query = z.infer<typeof querySchema>;

type DatedEntry = { id: string } & (
  { date: string; startTime?: string } | { startDate: string | null; endDate: string | null }
);

function selectedCycles(snapshot: Snapshot, query: Query): MacroCycle[] {
  return snapshot.workspace.cycles.filter(
    (cycle) => query.macrocycleId === undefined || cycle.id === query.macrocycleId,
  );
}

function page<Entry>(
  matches: Entry[],
  query: z.infer<typeof paginationSchema>,
  project: (entry: Entry) => object,
) {
  const offset = query.offset ?? 0;
  const end = offset + (query.limit ?? 25);
  return {
    today: localDate(),
    total: matches.length,
    nextOffset: end < matches.length ? end : null,
    items: matches.slice(offset, end).map(project),
  };
}

function listEntries<Entry extends DatedEntry>(
  snapshot: Snapshot,
  query: Query,
  entries: (cycle: MacroCycle) => Entry[],
  project: (entry: Entry, cycle: MacroCycle) => object,
) {
  const matches = selectedCycles(snapshot, query).flatMap((cycle) =>
    entries(cycle).flatMap((entry) => {
      const start = 'date' in entry ? entry.date : (entry.startDate ?? entry.endDate);
      const end = 'date' in entry ? entry.date : (entry.endDate ?? entry.startDate);
      if (query.from && (!end || end < query.from)) return [];
      if (query.to && (!start || start > query.to)) return [];
      const time = 'date' in entry ? (entry.startTime ?? '') : '';
      return [{ cycle, entry, start, time }];
    }),
  );
  const direction = query.order === 'desc' ? -1 : 1;
  matches.sort(
    (a, b) =>
      Number(a.start === null) - Number(b.start === null) ||
      direction *
        ((a.start ?? '').localeCompare(b.start ?? '') ||
          a.time.localeCompare(b.time) ||
          a.cycle.id.localeCompare(b.cycle.id) ||
          a.entry.id.localeCompare(b.entry.id)),
  );
  return page(matches, query, ({ cycle, entry }) => project(entry, cycle));
}

function searchText(text: string): string {
  return text.normalize('NFC').toLocaleLowerCase('de');
}

export function registerPlanningTools(
  server: McpServer,
  readSnapshot: () => Promise<Snapshot>,
  shareArcherNames: boolean,
  runRead: (run: () => Promise<CallToolResult>) => Promise<CallToolResult>,
): void {
  // Names may be copied into shared training blocks or entered in any free-text field.
  const privateFields = <Fields extends object>(fields: Fields) => (shareArcherNames ? fields : {});
  const cycleReference = (cycle: MacroCycle) => ({
    macrocycleId: cycle.id,
    ...privateFields({ macrocycleName: cycle.name }),
  });
  const publicCategories = new Map(UNIT_TYPES.map(({ code, name }) => [code, name]));
  const visiblePhase = (type: string) =>
    shareArcherNames || Object.hasOwn(PHASES, type) ? type : undefined;
  const sessionTypeFilter = z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Veralteter Filter nach dem gespeicherten historischen Typ.');
  const trainingAreaFilter = z
    .string()
    .uuid()
    .optional()
    .describe('UUID eines führenden Trainingsbereichs.');
  const legacyNames = new Map(DEFAULT_SESSION_TYPES.map(({ code, name }) => [code, name]));

  function contentProjection(snapshot: Snapshot) {
    const types = shareArcherNames ? (snapshot.unitTypes ?? UNIT_TYPES) : UNIT_TYPES;
    const areas = shareArcherNames ? (snapshot.trainingAreas ?? TRAINING_AREAS) : TRAINING_AREAS;
    const categories = new Map(types.map(({ code, name }) => [code, name]));
    const leading = (contents: readonly Content[]) =>
      leadingTrainingAreas(contents, areas, types).map(({ id, name }) => ({ id, name }));
    const visibleLegacyCode = (code: string) =>
      shareArcherNames || legacyNames.has(code) ? code : undefined;
    const visibleCode = (code: string) =>
      shareArcherNames || publicCategories.has(code) ? code : undefined;
    const games = new Map(
      shareArcherNames ? snapshot.workspace.games?.map(({ id, name }) => [id, name]) : undefined,
    );
    const projectBlock = (block: Content) => ({
      id: block.id,
      startOffsetMinutes: block.startOffsetMinutes,
      durationMinutes: block.durationMinutes,
      category: visibleCode(block.category),
      categoryLabel: categories.get(block.category) ?? visibleCode(block.category),
      plannedArrowCount: block.plannedArrowCount,
      ...privateFields({
        subcategory: block.subcategory,
        goals: block.goals,
        content: block.content,
        material: block.material,
        exerciseReference: block.exerciseReference,
        gameName: block.gameId ? (games.get(block.gameId) ?? null) : null,
        notes: block.notes,
      }),
    });
    return { categories, visibleLegacyCode, games, projectBlock, leading };
  }

  function register<Args extends Query>(
    name: string,
    description: string,
    inputSchema: z.ZodType<Args>,
    select: (snapshot: Snapshot, query: Args) => ReturnType<typeof listEntries>,
    validate?: (query: Args) => string | undefined,
  ) {
    server.registerTool(
      name,
      {
        description:
          description +
          ' Freitexte und Schützennamen erfordern die Freigabe in den MCP-Einstellungen.' +
          ' Die Antwort enthält das lokale Datum (today), die Trefferzahl (total), items und nextOffset.',
        annotations: { readOnlyHint: true },
        inputSchema,
      },
      (query) =>
        runRead(async () => {
          const error =
            query.from && query.to && query.from > query.to
              ? 'Der Beginn darf nicht nach dem Ende liegen.'
              : validate?.(query);
          if (error) {
            return {
              isError: true,
              content: [{ type: 'text', text: error }],
            };
          }
          let snapshot: Snapshot;
          try {
            snapshot = await readSnapshot();
          } catch {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: 'Der gespeicherte Ankerzug-Plan konnte nicht geladen werden.',
                },
              ],
            };
          }
          const result = select(snapshot, query);
          return {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            structuredContent: result,
          };
        }),
    );
  }

  register(
    'list_macrocycles',
    'Liest gespeicherte Makrozyklen mit Beginn, Ende und Hauptwettkampf-ID. Filtert nach Überschneidung mit dem Zeitraum. Für den aktuellen Makrozyklus from und to auf today setzen. Ohne Filter und mit limit=1 lässt sich today ermitteln.',
    querySchema,
    (snapshot, query) =>
      listEntries(
        snapshot,
        query,
        (cycle) => [cycle],
        (cycle) => ({
          id: cycle.id,
          ...privateFields({ name: cycle.name }),
          startDate: cycle.startDate,
          endDate: cycle.endDate,
          mainCompetitionId: cycle.mainCompetitionId,
        }),
      ),
  );

  register(
    'list_mesocycles',
    'Liest gespeicherte Mesozyklen (Trainingsphasen) mit Beginn, Ende und Belastungsprofil. Filtert nach Überschneidung mit dem Zeitraum.',
    querySchema.extend({
      phaseType: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe('Phasenkürzel, z. B. VP2, einschließlich benutzerdefinierter Kürzel.'),
    }),
    (snapshot, query) =>
      listEntries(
        snapshot,
        query,
        (cycle) =>
          cycle.mesocycles.filter(
            (phase) =>
              !query.phaseType ||
              searchText(visiblePhase(phase.type) ?? '') === searchText(query.phaseType),
          ),
        (phase, cycle) => ({
          ...cycleReference(cycle),
          id: phase.id,
          type: visiblePhase(phase.type),
          typeLabel: shareArcherNames
            ? (phaseFor(cycle.planning, phase.type)?.label ?? phase.type)
            : Object.hasOwn(PHASES, phase.type)
              ? PHASES[phase.type]
              : undefined,
          startDate: phase.startDate,
          endDate: phase.endDate,
          sequenceNumber: phase.sequenceNumber,
          targetCompetitionId: phase.targetCompetitionId,
          volume: phase.volume,
          intensity: phase.intensity,
          competitionSpecificity: phase.competitionSpecificity,
          ...privateFields({
            name: phase.name,
            description: phase.description,
            technicalPriority: phase.technicalPriority,
            physicalPriority: phase.physicalPriority,
            mentalPriority: phase.mentalPriority,
          }),
        }),
      ),
  );

  register(
    'list_training_sessions',
    'Liest gespeicherte Trainingseinheiten mit Termin, Status, Inhaltsplanung und Trainingsblöcken. planned bedeutet terminlich geplant, individuallyPlanned beschreibt die Inhaltsplanung. cancelled ist ausgefallen, moved ist der verschobene Ursprungstermin. Für die letzte durchgeführte Einheit status=completed, order=desc und limit=1 verwenden.',
    querySchema.extend({
      status: z.enum(['planned', 'completed', 'cancelled', 'moved']).optional(),
      sessionType: sessionTypeFilter,
      trainingAreaId: trainingAreaFilter,
      individuallyPlanned: z
        .boolean()
        .optional()
        .describe(
          'false: Inhalte noch nicht individuell geplant. Mit status=planned für anstehende Termine kombinieren.',
        ),
      search: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe(
          'Suchwörter, z. B. Bogengriff. Alle Wörter müssen in Name, Einheitentyp, Notizen oder Trainingsblöcken vorkommen.',
        ),
    }),
    (snapshot, query) => {
      const { categories, visibleLegacyCode, games, projectBlock, leading } =
        contentProjection(snapshot);
      const terms = query.search ? searchText(query.search).split(/\s+/) : [];
      return listEntries(
        snapshot,
        query,
        (cycle) =>
          cycle.sessions.filter((session) => {
            if (query.status && session.status !== query.status) return false;
            if (
              query.individuallyPlanned !== undefined &&
              session.individuallyPlanned !== query.individuallyPlanned
            )
              return false;
            if (
              query.sessionType &&
              searchText(visibleLegacyCode(session.sessionType) ?? '') !==
                searchText(query.sessionType)
            )
              return false;
            const areas = leading(session.contents);
            if (query.trainingAreaId && !areas.some(({ id }) => id === query.trainingAreaId))
              return false;
            if (!terms.length) return true;
            const text = searchText(
              [
                session.name,
                session.sessionType,
                legacyNames.get(session.sessionType),
                ...areas.map(({ name }) => name),
                session.notes,
                ...session.contents.flatMap((block) => [
                  block.category,
                  categories.get(block.category),
                  block.subcategory,
                  block.goals,
                  block.content,
                  block.material,
                  block.exerciseReference,
                  block.notes,
                  block.gameId ? games.get(block.gameId) : '',
                ]),
              ].join(' '),
            );
            return terms.every((term) => text.includes(term));
          }),
        (session, cycle) => ({
          ...cycleReference(cycle),
          id: session.id,
          date: session.date,
          startTime: session.startTime,
          plannedDuration: session.plannedDuration,
          mesocycleId: session.mesoCycleId,
          status: session.status,
          individuallyPlanned: session.individuallyPlanned,
          sessionType: visibleLegacyCode(session.sessionType),
          leadingTrainingAreas: leading(session.contents),
          sessionTypeLabel:
            legacyNames.get(session.sessionType) ?? visibleLegacyCode(session.sessionType),
          reduced: session.reduced,
          volume: session.volume,
          intensity: session.intensity,
          competitionSpecificity: session.competitionSpecificity,
          plannedProfile: sessionProfile(session),
          plannedArrowCount: session.plannedArrowCount,
          plannedArrows: plannedArrowTotals(session),
          ...privateFields({
            name: session.name,
            notes: session.notes,
            slotLocation:
              cycle.slots.find((slot) => slot.id === session.sourceTrainingSlotId)?.location ??
              null,
          }),
          contents: session.contents.map(projectBlock),
        }),
      );
    },
    (query) =>
      query.search && !shareArcherNames
        ? 'Die Freitextsuche erfordert die Freigabe in den MCP-Einstellungen.'
        : undefined,
  );

  register(
    'list_training_templates',
    'Liest gespeicherte Trainingseinheit-Vorlagen in Bibliotheksreihenfolge mit führenden Trainingsbereichen, Standarddauer in Minuten und Trainingsblöcken. Die Vorlagenbibliothek gilt für alle Makrozyklen.',
    paginationSchema.extend({ sessionType: sessionTypeFilter, trainingAreaId: trainingAreaFilter }),
    (snapshot, query) => {
      const { visibleLegacyCode, projectBlock, leading } = contentProjection(snapshot);
      const type = query.sessionType ? searchText(query.sessionType) : undefined;
      const templates = snapshot.workspace.templates.filter(
        (template) =>
          (type === undefined ||
            searchText(visibleLegacyCode(template.sessionType) ?? '') === type) &&
          (!query.trainingAreaId ||
            leading(template.contents).some(({ id }) => id === query.trainingAreaId)),
      );
      return page(templates, query, (template) => ({
        id: template.id,
        sessionType: visibleLegacyCode(template.sessionType),
        leadingTrainingAreas: leading(template.contents),
        sessionTypeLabel:
          legacyNames.get(template.sessionType) ?? visibleLegacyCode(template.sessionType),
        defaultDuration: template.defaultDuration,
        ...privateFields({ name: template.name, description: template.description }),
        contents: template.contents.map(projectBlock),
      }));
    },
  );

  register(
    'list_competitions',
    'Liest gespeicherte Wettkämpfe mit Datum, A/B/C-Priorität, Ort und Kennzeichnung des Hauptwettkampfs. Für den nächsten A-Wettkampf priority=A, from=today und limit=1 verwenden.',
    querySchema.extend({ priority: z.enum(['A', 'B', 'C']).optional() }),
    (snapshot, query) =>
      listEntries(
        snapshot,
        query,
        (cycle) =>
          cycle.competitions.filter(
            (competition) => !query.priority || competition.priority === query.priority,
          ),
        (competition, cycle) => ({
          ...cycleReference(cycle),
          id: competition.id,
          date: competition.date,
          priority: competition.priority,
          ...privateFields({ name: competition.name, location: competition.location }),
          isMainCompetition: competition.id === cycle.mainCompetitionId,
        }),
      ),
  );

  register(
    'list_special_periods',
    'Liest gespeicherte Sonderzeiträume mit Beginn, Ende und Trainingsregel. Filtert nach Überschneidung mit dem Zeitraum. Für Schulferien type=school verwenden. Mit from=today sind laufende und zukünftige Zeiträume enthalten.',
    querySchema.extend({
      type: z
        .enum(['school', 'holiday', 'camp', 'unavailable', 'reduced', 'other'])
        .optional()
        .describe(
          'school: Schulferien, holiday: Urlaub, camp: Trainingslager, unavailable: Kein Training möglich, reduced: Reduziertes Training.',
        ),
    }),
    (snapshot, query) =>
      listEntries(
        snapshot,
        query,
        (cycle) => cycle.periods.filter((period) => !query.type || period.type === query.type),
        (period, cycle) => ({
          ...cycleReference(cycle),
          id: period.id,
          ...privateFields({ name: period.name }),
          startDate: period.startDate,
          endDate: period.endDate,
          type: period.type,
          typeLabel: PERIOD_TYPES[period.type],
          trainingPolicy: period.trainingPolicy,
          trainingPolicyLabel: POLICIES[period.trainingPolicy],
          durationPercent: period.durationPercent,
          retainedSlotIds: period.retainedSlotIds,
        }),
      ),
  );

  register(
    'list_training_slots',
    'Liest gespeicherte wiederkehrende Trainingsslots eines Makrozyklus in Planreihenfolge.',
    pageSchema.required({ macrocycleId: true }),
    (snapshot, query) =>
      page(
        selectedCycles(snapshot, query).flatMap((cycle) =>
          cycle.slots.map((slot) => ({ cycle, slot })),
        ),
        query,
        ({ cycle, slot }) => ({
          ...cycleReference(cycle),
          ...projectTrainingSlot(slot, shareArcherNames),
        }),
      ),
  );

  register(
    'list_individual_training_plans',
    'Liest gespeicherte Individualtrainingspläne in Planreihenfolge mit Plan-ID (archerPlanId), Altersklasse und Aufgabenanzahl. Bei Freigabe enthält die Antwort auch Namen und Bogenklasse.',
    pageSchema,
    (snapshot, query) =>
      page(
        selectedCycles(snapshot, query).flatMap((cycle) =>
          (cycle.individualPlans ?? []).map((plan) => ({ cycle, plan })),
        ),
        query,
        ({ cycle, plan }) => ({
          ...cycleReference(cycle),
          archerPlanId: plan.id,
          ageClass: plan.ageClass,
          taskCount: plan.tasks.length,
          ...privateFields({ name: plan.name, bowClass: plan.bowClass }),
        }),
      ),
  );

  register(
    'list_individual_training_tasks',
    'Liest gespeicherte individuelle Aufgaben mit Status, Datumsgrenzen und geplanter Pfeilzahl. Eine einzelne Datumsgrenze gilt als Termin. Aufgaben ohne Datum erscheinen nur ohne Datumsfilter. Titel und Beschreibung erscheinen bei Freigabe.',
    querySchema.extend({
      archerPlanId: z
        .string()
        .min(1)
        .optional()
        .describe('Plan-ID aus list_individual_training_plans.'),
      status: z.enum(['open', 'started', 'completed']).optional(),
    }),
    (snapshot, query) =>
      listEntries(
        snapshot,
        query,
        (cycle) =>
          (cycle.individualPlans ?? [])
            .filter((plan) => query.archerPlanId === undefined || plan.id === query.archerPlanId)
            .flatMap((plan) =>
              plan.tasks
                .filter((task) => query.status === undefined || task.status === query.status)
                .map((task) => ({ ...task, archerPlanId: plan.id })),
            ),
        (task, cycle) => ({
          ...cycleReference(cycle),
          archerPlanId: task.archerPlanId,
          id: task.id,
          startDate: task.startDate,
          endDate: task.endDate,
          status: task.status,
          sessionType:
            shareArcherNames || publicCategories.has(task.sessionType)
              ? task.sessionType
              : undefined,
          plannedArrowCount: task.arrowCount,
          ...privateFields({ title: task.title, description: task.description }),
        }),
      ),
  );
}
