import {
  id,
  INDIVIDUAL_TRAINING_AGE_CLASS_LABELS,
  IndividualTrainingPlan,
  IndividualTrainingTask,
  MacroCycle,
} from '../models';

export type IndividualTrainingProfileDraft = Pick<
  IndividualTrainingPlan,
  'id' | 'name' | 'bowClass'
> & {
  ageClass: IndividualTrainingPlan['ageClass'] | '';
};
export type IndividualTrainingTaskDraft = Omit<IndividualTrainingTask, 'sessionType'> & {
  sessionType: IndividualTrainingTask['sessionType'] | '';
};

export const MAX_BOW_CLASS_LENGTH = 120;

export function validIndividualTrainingId(value: string): boolean {
  return value.length > 0 && new TextEncoder().encode(value).length <= 128;
}

export function individualTrainingProfileError(
  profile: IndividualTrainingProfileDraft,
  plans: readonly IndividualTrainingPlan[],
): string | null {
  if (!validIndividualTrainingId(profile.id)) return 'Ungültige Kennung des Individualplans.';
  const name = profile.name.trim();
  if (!name) return 'Bitte einen Namen eingeben.';
  if (plans.some((plan) => plan.id !== profile.id && plan.name.trim() === name))
    return 'Dieser Name ist im Makrozyklus bereits vergeben.';
  if (Array.from(profile.bowClass).length > MAX_BOW_CLASS_LENGTH)
    return `Die Bogenklasse darf höchstens ${MAX_BOW_CLASS_LENGTH} Zeichen enthalten.`;
  if (!Object.hasOwn(INDIVIDUAL_TRAINING_AGE_CLASS_LABELS, profile.ageClass))
    return 'Bitte eine Altersklasse auswählen.';
  return null;
}

export function individualTrainingSummary(cycle: MacroCycle, plan: IndividualTrainingPlan) {
  let startDate: string | null = null;
  let endDate: string | null = null;
  let pending = 0;
  let early = 0;
  let late = 0;
  for (const task of plan.tasks) {
    if (task.startDate !== null) {
      if (startDate === null || task.startDate < startDate) startDate = task.startDate;
      if (task.startDate < cycle.startDate) early++;
    }
    if (task.endDate !== null) {
      if (endDate === null || task.endDate > endDate) endDate = task.endDate;
      if (task.endDate > cycle.endDate) late++;
    }
    if (task.status !== 'completed') pending++;
  }
  return { startDate, endDate, pending, early, late };
}

export function individualTrainingContent(cycle: MacroCycle): string {
  return [...(cycle.individualPlans ?? [])]
    .sort((a, b) => a.name.localeCompare(b.name, 'de'))
    .flatMap(({ name, tasks }) => {
      const task = tasks.find(({ status }) => status === 'open' || status === 'started');
      return task ? [[name, task.title, task.description].join('\n')] : [];
    })
    .join('\n\n');
}

export function nextIndividualTrainingCycle(
  cycle: MacroCycle,
  cycles: readonly MacroCycle[],
): MacroCycle | undefined {
  return cycles
    .filter((candidate) => candidate.id !== cycle.id && candidate.startDate >= cycle.endDate)
    .sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
}

export function reorderIndividualTrainingTasks(
  tasks: readonly IndividualTrainingTask[],
  taskId: string,
  index: number,
): IndividualTrainingTask[] | null {
  const from = tasks.findIndex((task) => task.id === taskId);
  if (from < 0 || !Number.isInteger(index) || index < 0 || index >= tasks.length || from === index)
    return null;
  const reordered = [...tasks];
  const [task] = reordered.splice(from, 1);
  reordered.splice(index, 0, task);
  return reordered;
}

export function projectIndividualTrainingTransfer(
  source: MacroCycle,
  destination: MacroCycle,
  newId = id,
) {
  const destinationPlans = [...(destination.individualPlans ?? [])];
  let moved = 0;
  const sourcePlans = (source.individualPlans ?? []).map((plan) => {
    const tasks = plan.tasks.filter((task) => task.status !== 'completed');
    if (tasks.length === 0) return plan;

    moved += tasks.length;
    const index = destinationPlans.findIndex(
      (candidate) => candidate.name.trim() === plan.name.trim(),
    );
    if (index >= 0) {
      const existing = destinationPlans[index];
      destinationPlans[index] = { ...existing, tasks: [...existing.tasks, ...tasks] };
    } else {
      destinationPlans.push({ ...plan, id: newId(), tasks });
    }
    return { ...plan, tasks: plan.tasks.filter((task) => task.status === 'completed') };
  });
  return { sourcePlans, destinationPlans, moved };
}
