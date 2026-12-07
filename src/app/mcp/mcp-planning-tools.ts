import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { DEFAULT_CATEGORY_CATALOG, PERIOD_TYPES, phaseFor, POLICIES } from '../models';
import type { MacroCycle, Snapshot } from '../models';
import { localDate, validDate } from '../planning';

const date = z.iso.date().refine(validDate, 'Expected a real calendar date in YYYY-MM-DD format.');
const querySchema = z.strictObject({
  macrocycleId: z.string().min(1).optional().describe('Makrozyklus-ID. Ohne ID alle Makrozyklen.'),
  from: date.optional().describe('Inklusiver Beginn im Format YYYY-MM-DD.'),
  to: date.optional().describe('Inklusives Ende im Format YYYY-MM-DD.'),
  order: z
    .enum(['asc', 'desc'])
    .optional()
    .describe('Sortierung nach Termin oder Beginn. Standard: asc.'),
  limit: z.number().int().min(1).max(100).optional().describe('Treffer pro Seite. Standard: 25.'),
  offset: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Für weitere Treffer nextOffset aus der Antwort verwenden.'),
});
type Query = z.infer<typeof querySchema>;

type DatedEntry = { id: string } & (
  { date: string; startTime?: string } | { startDate: string; endDate: string }
);

function listEntries<Entry extends DatedEntry>(
  snapshot: Snapshot,
  query: Query,
  entries: (cycle: MacroCycle) => Entry[],
  project: (entry: Entry, cycle: MacroCycle) => object,
) {
  const matches = snapshot.workspace.cycles
    .filter((cycle) => query.macrocycleId === undefined || cycle.id === query.macrocycleId)
    .flatMap((cycle) =>
      entries(cycle).flatMap((entry) => {
        const start = 'date' in entry ? entry.date : entry.startDate;
        const end = 'date' in entry ? entry.date : entry.endDate;
        if ((query.from && end < query.from) || (query.to && start > query.to)) return [];
        const time = 'date' in entry ? (entry.startTime ?? '') : '';
        return [{ cycle, entry, start, time }];
      }),
    );
  const direction = query.order === 'desc' ? -1 : 1;
  matches.sort(
    (a, b) =>
      direction *
      (a.start.localeCompare(b.start) ||
        a.time.localeCompare(b.time) ||
        a.cycle.id.localeCompare(b.cycle.id) ||
        a.entry.id.localeCompare(b.entry.id)),
  );
  const offset = query.offset ?? 0;
  const end = offset + (query.limit ?? 25);
  return {
    today: localDate(),
    total: matches.length,
    nextOffset: end < matches.length ? end : null,
    items: matches.slice(offset, end).map(({ cycle, entry }) => project(entry, cycle)),
  };
}

function cycleReference(cycle: MacroCycle) {
  return { macrocycleId: cycle.id, macrocycleName: cycle.name };
}

function searchText(text: string): string {
  return text.normalize('NFC').toLocaleLowerCase('de');
}

export function registerPlanningTools(
  server: McpServer,
  readSnapshot: () => Promise<Snapshot>,
  runRead: (run: () => Promise<CallToolResult>) => Promise<CallToolResult>,
): void {
  function register<Args extends Query>(
    name: string,
    description: string,
    inputSchema: z.ZodType<Args>,
    select: (snapshot: Snapshot, query: Args) => ReturnType<typeof listEntries>,
  ) {
    server.registerTool(
      name,
      {
        description:
          description +
          ' Die Antwort enthält das lokale Datum (today), die Trefferzahl (total), items und nextOffset.',
        annotations: { readOnlyHint: true },
        inputSchema,
      },
      (query) =>
        runRead(async () => {
          if (query.from && query.to && query.from > query.to) {
            return {
              isError: true,
              content: [{ type: 'text', text: 'Der Beginn darf nicht nach dem Ende liegen.' }],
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
          name: cycle.name,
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
            (phase) => !query.phaseType || searchText(phase.type) === searchText(query.phaseType),
          ),
        (phase, cycle) => ({
          ...cycleReference(cycle),
          id: phase.id,
          name: phase.name,
          type: phase.type,
          typeLabel: phaseFor(cycle.planning, phase.type)?.label ?? phase.type,
          startDate: phase.startDate,
          endDate: phase.endDate,
          sequenceNumber: phase.sequenceNumber,
          targetCompetitionId: phase.targetCompetitionId,
          volume: phase.volume,
          intensity: phase.intensity,
          competitionSpecificity: phase.competitionSpecificity,
          description: phase.description,
          technicalPriority: phase.technicalPriority,
          physicalPriority: phase.physicalPriority,
          mentalPriority: phase.mentalPriority,
        }),
      ),
  );

  register(
    'list_training_sessions',
    'Liest gespeicherte Trainingseinheiten mit Termin, Status, Inhaltsplanung und Trainingsblöcken. planned bedeutet terminlich geplant, individuallyPlanned beschreibt die Inhaltsplanung. cancelled ist ausgefallen, moved ist der verschobene Ursprungstermin. Für die letzte durchgeführte Einheit status=completed, order=desc und limit=1 verwenden.',
    querySchema.extend({
      status: z.enum(['planned', 'completed', 'cancelled', 'moved']).optional(),
      sessionType: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe('Kürzel des Einheitentyps, z. B. ET für Elementetraining.'),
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
      const categories = new Map(
        (snapshot.sessionTypes ?? DEFAULT_CATEGORY_CATALOG).map(({ code, name }) => [code, name]),
      );
      const games = new Map(snapshot.workspace.games?.map(({ id, name }) => [id, name]));
      const terms = query.search ? searchText(query.search).split(/\s+/) : [];
      return listEntries(
        snapshot,
        query,
        (cycle) =>
          cycle.sessions.filter((session) => {
            if (query.status && session.status !== query.status) return false;
            if (
              query.sessionType &&
              searchText(session.sessionType) !== searchText(query.sessionType)
            )
              return false;
            if (!terms.length) return true;
            const text = searchText(
              [
                session.name,
                session.sessionType,
                categories.get(session.sessionType),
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
          name: session.name,
          date: session.date,
          startTime: session.startTime,
          plannedDuration: session.plannedDuration,
          slotLocation:
            cycle.slots.find((slot) => slot.id === session.sourceTrainingSlotId)?.location ?? null,
          mesocycleId: session.mesoCycleId,
          status: session.status,
          individuallyPlanned: session.individuallyPlanned,
          sessionType: session.sessionType,
          sessionTypeLabel: categories.get(session.sessionType) ?? session.sessionType,
          reduced: session.reduced,
          volume: session.volume,
          intensity: session.intensity,
          competitionSpecificity: session.competitionSpecificity,
          plannedArrowCount: session.plannedArrowCount,
          notes: session.notes,
          contents: session.contents.map((block) => ({
            id: block.id,
            startOffsetMinutes: block.startOffsetMinutes,
            durationMinutes: block.durationMinutes,
            category: block.category,
            categoryLabel: categories.get(block.category) ?? block.category,
            subcategory: block.subcategory,
            goals: block.goals,
            content: block.content,
            material: block.material,
            exerciseReference: block.exerciseReference,
            gameName: block.gameId ? (games.get(block.gameId) ?? null) : null,
            plannedArrowCount: block.plannedArrowCount,
            notes: block.notes,
          })),
        }),
      );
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
          ...competition,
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
          name: period.name,
          startDate: period.startDate,
          endDate: period.endDate,
          type: period.type,
          typeLabel: PERIOD_TYPES[period.type],
          trainingPolicy: period.trainingPolicy,
          trainingPolicyLabel: POLICIES[period.trainingPolicy],
          durationPercent: period.durationPercent,
        }),
      ),
  );
}
