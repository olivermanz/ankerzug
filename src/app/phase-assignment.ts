import type { MacroCycle, MesoCycle } from './models';

export function phaseAssignmentPreview(cycle: MacroCycle, proposed: MesoCycle[]) {
  const proposedIds = new Set(proposed.map(({ id }) => id));
  const retainedIds = new Set([
    ...cycle.sessions
      .filter((session) => session.manuallyModified && session.mesoCycleId)
      .map((session) => session.mesoCycleId),
    ...cycle.goals.filter((goal) => goal.scope === 'mesocycle').map((goal) => goal.reference),
  ]);
  const retained = cycle.mesocycles.filter(
    (phase) => retainedIds.has(phase.id) && !proposedIds.has(phase.id),
  );
  const phases = [...proposed, ...retained];
  return {
    phases,
    retained,
    assignments: cycle.sessions.map((session) => {
      const matches = phases
        .filter((phase) => session.date >= phase.startDate && session.date <= phase.endDate)
        .map(({ id }) => id);
      return {
        session,
        previous: session.mesoCycleId,
        next: session.manuallyModified
          ? session.mesoCycleId
          : matches.length === 1
            ? matches[0]
            : null,
        retained: session.manuallyModified,
        matches,
      };
    }),
  };
}

export function projectPhaseAssignments(
  cycle: MacroCycle,
  preview: ReturnType<typeof phaseAssignmentPreview>,
): MacroCycle {
  return {
    ...cycle,
    mesocycles: preview.phases,
    sessions: preview.assignments.map(({ session, next }) => ({ ...session, mesoCycleId: next })),
  };
}
