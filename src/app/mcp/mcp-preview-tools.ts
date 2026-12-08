import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Snapshot } from '../models';
import { validateCycle } from '../planning';
import { PlanningPreviewError, samePlanValue } from '../planning-acceptance';
import {
  macrocyclePreviewSchema,
  macrocycleScheduleImpact,
  previewMacrocycle,
  visibleCycleWarnings,
} from './mcp-macrocycle-preview';
import { mesocyclePreviewSchema, previewMesocycles } from './mcp-mesocycle-preview';
import {
  previewTrainingSchedule,
  trainingSchedulePreviewSchema,
} from './mcp-training-schedule-preview';
import type {
  PlanningAccess,
  PlanningPreviewStore,
  SavePlanningCandidate,
} from './mcp-planning-previews';

const planningResource = 'ankerzug://domain/trainingsplanung';

export interface McpPreviewTools {
  readSnapshot: () => Promise<Snapshot>;
  planningPreviews: PlanningPreviewStore;
  savePlanningCandidate: SavePlanningCandidate;
}

export async function planningResult(
  run: () => Promise<Record<string, unknown>>,
): Promise<CallToolResult> {
  try {
    const result = await run();
    return {
      content: [{ type: 'text', text: JSON.stringify(result) }],
      structuredContent: result,
    };
  } catch (error) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text:
            error instanceof PlanningPreviewError
              ? error.message
              : 'Die Vorschau konnte nicht verarbeitet werden.',
        },
      ],
    };
  }
}

export function registerPlanningPreviewTools(
  server: McpServer,
  tools: McpPreviewTools,
  access: PlanningAccess,
  runWrite: (run: () => Promise<CallToolResult>) => Promise<CallToolResult>,
  signal: AbortSignal,
): void {
  const { planningPreviews, readSnapshot, savePlanningCandidate } = tools;
  const epoch = planningPreviews.epoch;
  const loadSnapshot = async () => {
    planningPreviews.assertActive(epoch);
    const snapshot = await readSnapshot().catch(() => {
      throw new PlanningPreviewError('Der gespeicherte Ankerzug-Plan konnte nicht geladen werden.');
    });
    signal.throwIfAborted();
    planningPreviews.assertActive(epoch);
    return snapshot;
  };

  server.registerTool(
    'preview_macrocycle',
    {
      description:
        'Prüft einen neuen Makrozyklus (newCycle) oder gezielte Änderungen (macrocycleId und changes). ' +
        'Neue Wettkämpfe und Slots erhalten ein ref für Verweise im selben Entwurf. Bestehende Einträge per id ändern. ' +
        `Zeigt Auswirkungen auf vorhandene Termine. Terminänderungen im Anschluss separat vorschlagen und bestätigen. Ablauf unter ${planningResource}.`,
      annotations: { readOnlyHint: true },
      inputSchema: macrocyclePreviewSchema,
    },
    (request) =>
      planningResult(async () => {
        const snapshot = await loadSnapshot();
        const { candidate, previous, summary } = previewMacrocycle(
          snapshot,
          request,
          access.shareArcherNames,
        );
        const errors = [...new Set(validateCycle(candidate.cycle))];
        const warnings = visibleCycleWarnings(candidate.cycle, access.shareArcherNames);
        if (summary.overlappingMacrocycleIds.length)
          warnings.push('Der Zeitraum überschneidet sich mit einem anderen Makrozyklus.');
        const unchanged = samePlanValue(previous, candidate.cycle);
        const expectedRevision = snapshot.revision;
        const impact = errors.length ? null : macrocycleScheduleImpact(previous, candidate.cycle);
        const confirmation =
          !errors.length && !unchanged
            ? planningPreviews.add(
                {
                  action: 'macrocycle',
                  macrocycleId: candidate.cycle.id,
                  expectedRevision,
                  candidate,
                  changes: {
                    counts: {
                      macrocycles: 1,
                      competitions: summary.competitions.length,
                      trainingSlots: summary.slots.length,
                      specialPeriods: summary.specialPeriods.length,
                    },
                    ids: {
                      competitions: summary.competitions.map(({ id }) => id),
                      trainingSlots: summary.slots.map(({ id }) => id),
                      specialPeriods: summary.specialPeriods.map(({ id }) => id),
                    },
                    lookup: [
                      'list_macrocycles',
                      'list_competitions',
                      'list_training_slots',
                      'list_special_periods',
                    ],
                  },
                  state: null,
                },
                access,
                epoch,
              )
            : { previewId: null, expectedRevision };
        return { ...confirmation, ...summary, errors, warnings, impact, unchanged };
      }),
  );

  server.registerTool(
    'preview_mesocycles',
    {
      description:
        'Berechnet die Mesozyklen und die daraus folgenden Zuordnungen gespeicherter Einheiten. ' +
        'Mit previewId weitere Zuordnungen lesen oder gezielte edits nach phaseId vornehmen. ' +
        `Vorhandene Phasen erst nach einer bewussten Entscheidung mit replacement=replace zum Ersetzen vormerken. Ablauf unter ${planningResource}.`,
      annotations: { readOnlyHint: true },
      inputSchema: mesocyclePreviewSchema,
    },
    (request) =>
      planningResult(async () =>
        previewMesocycles(await loadSnapshot(), request, planningPreviews, access, epoch),
      ),
  );

  server.registerTool(
    'preview_training_schedule',
    {
      description:
        'Vorschau der Trainingstermine für den ganzen Makrozyklus. Zeigt Auswahl, Dauer, Phasen, Gründe und gespeicherte Ausschlüsse. ' +
        'Für die nächste Seite previewId und offset aus nextOffset verwenden. Mit overrides nach rowId Entscheidungen überarbeiten und vor der Zustimmung alle Konflikte klären. ' +
        `Optional acceptSuggestedProfile für offene Belastungsdimensionen auswählen. Ablauf unter ${planningResource}.`,
      annotations: { readOnlyHint: true },
      inputSchema: trainingSchedulePreviewSchema,
    },
    (request) =>
      planningResult(async () =>
        previewTrainingSchedule(await loadSnapshot(), request, planningPreviews, access, epoch),
      ),
  );

  server.registerTool(
    'apply_planning_preview',
    {
      description:
        'Übernimmt die exakt geprüfte Planung. Erst nach ausdrücklicher Bestätigung des Nutzers mit ' +
        'previewId, expectedRevision und confirmed=true für die finale Vorschau aufrufen. Bei einer verlorenen Antwort denselben bestätigten Aufruf im laufenden Ankerzug wiederholen. ' +
        `Bei abgelaufener oder veralteter Vorschau neu prüfen und bestätigen. Ablauf unter ${planningResource}.`,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      inputSchema: z.strictObject({
        previewId: z.uuid(),
        expectedRevision: z.int().nonnegative(),
        confirmed: z.literal(true),
      }),
    },
    ({ previewId, expectedRevision }) =>
      runWrite(() =>
        planningResult(async () => ({
          ...(await planningPreviews.apply(
            previewId,
            expectedRevision,
            access,
            epoch,
            savePlanningCandidate,
            signal,
          )),
        })),
      ),
  );
}
