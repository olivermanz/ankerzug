import type { MacroCycle } from './models';

export interface PlanningCandidate {
  cycle: MacroCycle;
  create: boolean;
}

/** A planning error safe to display in MCP without access to planning text. */
export class PlanningPreviewError extends Error {}

export const samePlanValue = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

type PlanningRecord = { id: string };

function identifiedList(value: unknown): value is PlanningRecord[] {
  return (
    Array.isArray(value) &&
    value.every((record) => record && typeof record === 'object' && typeof record.id === 'string')
  );
}

/**
 * Publish the accepted changes in place, retaining open editor bindings and any
 * newer edits to the same fields that the desktop autosave still has to write.
 */
export function publishPlanningChanges(
  current: MacroCycle,
  previous: MacroCycle,
  next: MacroCycle,
) {
  function mergeFields<T extends object>(
    live: T,
    before: T,
    accepted: T,
    mergeLists = false,
  ): void {
    for (const key of Object.keys(accepted) as Array<keyof T>) {
      if (samePlanValue(before[key], accepted[key])) continue;
      const liveValue = live[key];
      const oldValue = before[key];
      const savedValue = accepted[key];
      if (
        mergeLists &&
        identifiedList(liveValue) &&
        identifiedList(oldValue) &&
        identifiedList(savedValue)
      ) {
        const beforeById = new Map(oldValue.map((record) => [record.id, record]));
        const currentById = new Map(liveValue.map((record) => [record.id, record]));
        const candidateIds = new Set(savedValue.map(({ id }) => id));
        const retained = savedValue.flatMap((record) => {
          const oldRecord = beforeById.get(record.id);
          const liveRecord = currentById.get(record.id);
          if (!liveRecord) return oldRecord ? [] : [record];
          if (oldRecord) mergeFields(liveRecord, oldRecord, record);
          return [liveRecord];
        });
        const desktopChanges = liveValue.filter(
          (record) =>
            !candidateIds.has(record.id) && !samePlanValue(record, beforeById.get(record.id)),
        );
        liveValue.length = 0;
        for (const record of [...retained, ...desktopChanges]) liveValue.push(record);
      } else if (samePlanValue(liveValue, oldValue)) {
        live[key] = savedValue;
      }
    }
  }

  mergeFields(current, previous, next, true);
}
