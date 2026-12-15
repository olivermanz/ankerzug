import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { individualTrainingProfileError } from '../individual-training/individual-training';
import {
  id,
  INDIVIDUAL_TRAINING_AGE_CLASS_LABELS,
  SESSION_TYPES,
  UNIT_TYPE_CODES,
  type IndividualTrainingPlan,
  type IndividualTrainingTask,
  type MacroCycle,
} from '../models';
import { individualTrainingTaskError, validDate } from '../planning';
import { PlanningPreviewError } from '../planning-acceptance';
import { planningResult, type McpPreviewTools } from './mcp-preview-tools';

const resource = 'ankerzug://domain/trainingseinheiten';
const identifier = z.string().min(1);
const date = z.iso.date().refine(validDate);
const confirmedTarget = { macrocycleId: identifier, confirmed: z.literal(true) };
const annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false };

import { currentUnitType } from '../training-areas';

export function registerIndividualTrainingTools(
  server: McpServer,
  { planningPreviews, readSnapshot, savePlanningCandidate }: McpPreviewTools,
  sharePlanningText: boolean,
  runWrite: (run: () => Promise<CallToolResult>) => Promise<CallToolResult>,
  signal: AbortSignal,
): void {
  const epoch = planningPreviews.epoch;
  const authorize = () => planningPreviews.assertActive(epoch);

  function create(
    macrocycleId: string,
    project: (cycle: MacroCycle) => {
      individualPlans: IndividualTrainingPlan[];
      result: Record<string, unknown>;
    },
  ): Promise<CallToolResult> {
    return runWrite(() =>
      planningResult(async () => {
        if (!sharePlanningText)
          throw new PlanningPreviewError(
            'Bitte in Ankerzug „Schützennamen und Planungstexte für MCP freigeben“ aktivieren.',
          );
        authorize();
        const snapshot = await readSnapshot().catch(() => {
          throw new PlanningPreviewError(
            'Der gespeicherte Ankerzug-Plan konnte nicht geladen werden.',
          );
        });
        signal.throwIfAborted();
        authorize();
        const cycle = snapshot.workspace.cycles.find(({ id }) => id === macrocycleId);
        if (!cycle) throw new PlanningPreviewError('Makrozyklus fehlt.');
        const { individualPlans, result } = project(cycle);
        const revision = await savePlanningCandidate(
          { cycle: { ...cycle, individualPlans }, create: false },
          snapshot.revision,
          signal,
          authorize,
        );
        return { macrocycleId, revision, ...result };
      }),
    );
  }

  server.registerTool(
    'create_individual_training_plan',
    {
      description: `Legt einen neuen Individualplan im gewählten Makrozyklus an. Lies zuerst ${resource}. Prüfe vorhandene Pläne mit list_individual_training_plans und lasse Name, Bogenklasse und Altersklasse ausdrücklich bestätigen. Liefert archerPlanId für die Aufgabenplanung. Erfordert die Freigabe für Planungstexte und Schützennamen.`,
      annotations,
      inputSchema: z.strictObject({
        ...confirmedTarget,
        name: z.string().trim().min(1),
        bowClass: z.string().trim().optional(),
        ageClass: z.enum(
          Object.keys(INDIVIDUAL_TRAINING_AGE_CLASS_LABELS) as IndividualTrainingPlan['ageClass'][],
        ),
      }),
    },
    ({ macrocycleId, name, bowClass = '', ageClass }) =>
      create(macrocycleId, (cycle) => {
        const plans = cycle.individualPlans ?? [];
        const plan = { id: id(), name, bowClass, ageClass, tasks: [] };
        const error = individualTrainingProfileError(plan, plans);
        if (error) throw new PlanningPreviewError(error);
        return { individualPlans: [...plans, plan], result: { archerPlanId: plan.id } };
      }),
  );

  server.registerTool(
    'create_individual_training_task',
    {
      description: `Ergänzt eine neue offene Aufgabe im ausgewählten Individualplan. Lies zuerst ${resource}. Verwende die archerPlanId aus list_individual_training_plans oder create_individual_training_plan. Lass die vollständige Aufgabe ausdrücklich bestätigen. Erfordert die Freigabe für Planungstexte und Schützennamen.`,
      annotations,
      inputSchema: z.strictObject({
        ...confirmedTarget,
        archerPlanId: identifier,
        title: z.string().trim().min(1),
        sessionType: z.enum([...new Set([...UNIT_TYPE_CODES, ...SESSION_TYPES])]),
        description: z.string().optional(),
        startDate: date.optional(),
        endDate: date.optional(),
        plannedArrowCount: z.int().min(0).max(5000).optional(),
      }),
    },
    ({
      macrocycleId,
      archerPlanId,
      title,
      sessionType,
      description,
      startDate,
      endDate,
      plannedArrowCount,
    }) =>
      create(macrocycleId, (cycle) => {
        const plans = cycle.individualPlans ?? [];
        const plan = plans.find(({ id }) => id === archerPlanId);
        if (!plan) throw new PlanningPreviewError('Individualplan fehlt.');
        const task: IndividualTrainingTask = {
          id: id(),
          title,
          sessionType: currentUnitType(sessionType),
          description: description ?? '',
          startDate: startDate ?? null,
          endDate: endDate ?? null,
          arrowCount: plannedArrowCount ?? null,
          status: 'open',
        };
        const error = individualTrainingTaskError(task);
        if (error) throw new PlanningPreviewError(error);
        return {
          individualPlans: plans.map((entry) =>
            entry === plan ? { ...plan, tasks: [...plan.tasks, task] } : entry,
          ),
          result: { archerPlanId, taskId: task.id, status: task.status },
        };
      }),
  );
}
