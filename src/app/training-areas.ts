import {
  Content,
  TRAINING_AREAS,
  TrainingArea,
  TrainingAreaTarget,
  UNASSIGNED_TRAINING_AREA,
  UNIT_TYPES,
  UnitType,
} from './models';

import retiredUnitTypes from './retired-unit-types.json';

export function currentUnitType(code: string): string {
  return Object.hasOwn(retiredUnitTypes, code)
    ? retiredUnitTypes[code as keyof typeof retiredUnitTypes]
    : code;
}

const unitCodes = new Map(UNIT_TYPES.map((type) => [type.code, type.trainingAreaId]));

function validTrainingAreaPercent(percent: number): boolean {
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return false;
  const hundredths = percent * 100;
  return Math.abs(hundredths - Math.round(hundredths)) < 1e-9;
}

export function trainingAreaTargetTotal(targets: readonly TrainingAreaTarget[]): number {
  return targets.reduce((sum, { percent }) => sum + Math.round(percent * 100), 0) / 100;
}

export function trainingAreaTargetError(targets: TrainingAreaTarget[] | undefined): string {
  if (targets === undefined) return '';
  if (
    !Array.isArray(targets) ||
    targets.some((target) => !target || !validTrainingAreaPercent(target.percent))
  )
    return 'Gib für jeden Trainingsbereich einen Zielwert von 0 bis 100 % mit höchstens zwei Nachkommastellen ein.';
  if (
    new Set(targets.map(({ trainingAreaId }) => trainingAreaId)).size !== targets.length ||
    targets.some(({ trainingAreaId }) => !TRAINING_AREAS.some(({ id }) => id === trainingAreaId))
  )
    return 'Jeder Trainingsbereich darf nur einmal ausgewählt werden.';
  if (trainingAreaTargetTotal(targets) > 100)
    return 'Die Zielwerte eines Mesozyklus dürfen zusammen höchstens 100 % ergeben.';
  return '';
}

export function contentComposition(
  contents: readonly Content[],
  areas: readonly TrainingArea[] = TRAINING_AREAS,
  types: readonly UnitType[] = UNIT_TYPES,
  { includeUnassigned = true } = {},
) {
  const assignments =
    types === UNIT_TYPES
      ? unitCodes
      : new Map(types.map((type) => [type.code, type.trainingAreaId]));
  const knownAreas = new Set(areas.map(({ id }) => id));
  const totals = new Map<string | null, number>();
  let total = 0;
  for (const { category, durationMinutes } of contents) {
    if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) continue;
    const assignment = assignments.get(category);
    const areaId = assignment && knownAreas.has(assignment) ? assignment : null;
    if (areaId === null && !includeUnassigned) continue;
    totals.set(areaId, (totals.get(areaId) ?? 0) + durationMinutes);
    total += durationMinutes;
  }
  return [...areas.map(({ id }) => id), null].flatMap((areaId) => {
    const minutes = totals.get(areaId);
    if (!minutes) return [];
    const share = minutes / total;
    return [{ areaId, minutes, share, percent: Math.round(share * 1000) / 10 }];
  });
}

export function leadingTrainingAreas(
  contents: readonly Content[],
  areas: readonly TrainingArea[] = TRAINING_AREAS,
  types: readonly UnitType[] = UNIT_TYPES,
): TrainingArea[] {
  const assigned = contentComposition(contents, areas, types).filter(
    ({ areaId }) => areaId !== null,
  );
  const max = Math.max(0, ...assigned.map(({ minutes }) => minutes));
  const leading = new Set(
    assigned.filter(({ minutes }) => minutes === max).map(({ areaId }) => areaId),
  );
  return areas.filter(({ id }) => leading.has(id));
}

export function unitTypeGroups(areas: readonly TrainingArea[], types: readonly UnitType[]) {
  return [
    ...areas.map(({ id, name }) => ({
      id,
      name,
      types: types.filter(({ trainingAreaId }) => trainingAreaId === id),
    })),
    {
      id: null,
      name: UNASSIGNED_TRAINING_AREA,
      types: types.filter(({ trainingAreaId }) => trainingAreaId === null),
    },
  ];
}
