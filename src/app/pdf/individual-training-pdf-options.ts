import type { IndividualTrainingPlan, IndividualTrainingTask } from '../models';

export interface IndividualTrainingPdfOptions {
  startDate: string | null;
  endDate: string | null;
  includeUndated: boolean;
  statuses: Record<IndividualTrainingTask['status'], boolean>;
}

export function defaultIndividualTrainingPdfOptions(
  plan: IndividualTrainingPlan,
): IndividualTrainingPdfOptions {
  const statuses = { open: true, started: true, completed: false };
  let startDate: string | null = null;
  let endDate: string | null = null;
  for (const task of plan.tasks) {
    if (!statuses[task.status]) continue;
    if (task.startDate && (!startDate || task.startDate < startDate)) startDate = task.startDate;
    if (task.endDate && (!endDate || task.endDate > endDate)) endDate = task.endDate;
  }
  return { startDate, endDate, includeUndated: true, statuses };
}

export function filterIndividualTrainingTasks(
  plan: IndividualTrainingPlan,
  options: IndividualTrainingPdfOptions,
): IndividualTrainingTask[] {
  return plan.tasks.filter((task) => {
    if (!options.statuses[task.status]) return false;
    const start = task.startDate ?? task.endDate;
    const end = task.endDate ?? task.startDate;
    if (start === null || end === null) return options.includeUndated;
    return (
      (!options.startDate || end >= options.startDate) &&
      (!options.endDate || start <= options.endDate)
    );
  });
}
