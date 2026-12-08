import { describe, expect, it, vi } from 'vitest';
import fixture from '../../../fixtures/mcp-planning.json';
import { id, type Snapshot } from '../models';
import { acceptPreview, createManualSession, generatePreview, phaseProposal } from '../planning';
import { applyRegeneration, protectedSession, regenerationPreview } from '../regeneration';
import { macrocyclePreviewSchema, previewMacrocycle } from './mcp-macrocycle-preview';
import { PlanningPreviewStore, type PlanningAccess } from './mcp-planning-previews';
import { previewTrainingSchedule } from './mcp-training-schedule-preview';

const access: PlanningAccess = { mode: 'readWrite', shareArcherNames: false };
function fixtureCycle() {
  const snapshot = { revision: 1, workspace: { cycles: [], templates: [] } };
  const draft = previewMacrocycle(snapshot, macrocyclePreviewSchema.parse(fixture), true).candidate
    .cycle;
  draft.mesocycles = phaseProposal(draft);
  return draft;
}

describe('MCP training schedule preview', () => {
  it('keeps edited choices and stable page references and protects a deliberate initial override', async () => {
    const cycle = fixtureCycle();
    const snapshot: Snapshot = { revision: 1, workspace: { cycles: [cycle], templates: [] } };
    const store = new PlanningPreviewStore();
    const show = (request: Parameters<typeof previewTrainingSchedule>[1]) =>
      previewTrainingSchedule(snapshot, request, store, access, store.epoch);
    const initial = show({ macrocycleId: cycle.id });
    const defaults = store.read(initial.previewId, 'trainingSchedule', 1, access, store.epoch)
      .candidate!.cycle;
    const desktop = structuredClone(cycle);
    acceptPreview(desktop, generatePreview(cycle));
    const plans = (plan: typeof cycle) =>
      plan.sessions.map(
        ({ occurrenceKey, startTime, plannedDuration, sessionType, mesoCycleId }) => [
          occurrenceKey,
          startTime,
          plannedDuration,
          sessionType,
          mesoCycleId,
        ],
      );
    expect(plans(defaults)).toEqual(plans(desktop));
    expect(defaults.exclusions).toEqual(desktop.exclusions);
    const first = initial.items[0];
    const suppressed = initial.items.find(({ date }) => date === '2027-03-02')!;
    const early = show({
      previewId: initial.previewId,
      overrides: [
        { rowId: first.rowId, choice: 'keep' },
        { rowId: suppressed.rowId, choice: 'apply', durationMinutes: 45, mesocycleId: null },
      ],
    });
    const next = show({
      previewId: early.previewId,
      overrides: [{ rowId: early.items[1].rowId, sessionType: 'AT' }],
    });
    expect(next.previewId).not.toBe(early.previewId);
    expect(next.items.map(({ rowId }) => rowId)).toEqual(initial.items.map(({ rowId }) => rowId));
    expect(next.items[0]).toMatchObject({ choice: 'keep', willPersistExclusion: true });
    expect(next.items.find(({ rowId }) => rowId === suppressed.rowId)).toMatchObject({
      selected: true,
      proposedDurationMinutes: 45,
      effectiveMesocycleId: null,
      willPersistExclusion: false,
    });
    const later = show({ previewId: next.previewId, offset: 15, limit: 1 });
    expect(later.items[0]).toEqual(next.items[15]);
    const save = vi.fn();
    const signal = new AbortController().signal;
    await expect(
      store.apply(early.previewId, 1, access, store.epoch, save, signal),
    ).rejects.toThrow('nicht mehr');
    const accepted = store.read(next.previewId, 'trainingSchedule', 1, access, store.epoch)
      .candidate!.cycle;
    const overridden = accepted.sessions.find(({ date }) => date === '2027-03-02')!;
    expect(overridden).toMatchObject({
      plannedDuration: 45,
      mesoCycleId: null,
      manuallyModified: true,
    });
    expect(protectedSession(accepted, overridden)).toBe(true);
    expect(
      regenerationPreview(accepted).rows.find(({ before }) => before?.id === overridden.id)?.choice,
    ).toBe('unresolved');
    expect(accepted.sessions[0].sessionType).toBe('AT');
    expect(cycle.sessions).toEqual([]);

    expect(() => store.read(initial.previewId, 'trainingSchedule', 1, access, store.epoch)).toThrow(
      'nicht mehr',
    );
  });

  it('matches desktop regeneration and preserves protected records and distinct exclusion choices', () => {
    const cycle = fixtureCycle();
    acceptPreview(cycle, generatePreview(cycle));
    const edited = cycle.sessions[0];
    const cancelled = cycle.sessions[1];
    const moved = cycle.sessions[2];
    edited.contents[0].content = 'Vertraulicher Trainerinhalt';
    moved.status = 'moved';
    cancelled.status = 'cancelled';
    const manual = createManualSession(cycle, {
      name: 'Vertraulicher Ersatztermin',
      date: '2027-01-08',
      startTime: '19:30',
      sessionType: 'ET',
      plannedDuration: 60,
    });
    cycle.sessions.push(manual);
    cycle.slots[0].startTime = '20:00';
    cycle.slots[1].startTime = '20:00';
    cycle.slots.push({ ...cycle.slots[0], id: id(), name: 'Zusätzlicher Freitag', weekday: 5 });
    cycle.periods.push({
      ...cycle.periods[1],
      id: id(),
      name: 'Zusätzliche Pause',
      startDate: '2027-02-08',
      endDate: '2027-02-09',
    });
    const snapshot: Snapshot = { revision: 1, workspace: { cycles: [cycle], templates: [] } };
    const store = new PlanningPreviewStore();
    const show = (request: Parameters<typeof previewTrainingSchedule>[1]) =>
      previewTrainingSchedule(snapshot, { limit: 100, ...request }, store, access, store.epoch);
    const plan = show({ macrocycleId: cycle.id });
    expect(plan).toMatchObject({
      mode: 'regeneration',
      canApply: false,
      counts: { unresolved: 3 },
    });
    expect(JSON.stringify(plan)).not.toMatch(
      /Vertraulicher|Zusätzlicher Freitag|Zusätzliche Pause/,
    );
    const rowsBySession = new Map(plan.items.map((row) => [row.previous?.sessionId, row]));
    const editedRow = rowsBySession.get(edited.id)!;
    const cancelledRow = rowsBySession.get(cancelled.id)!;
    const movedRow = rowsBySession.get(moved.id)!;
    const manualRow = rowsBySession.get(manual.id)!;
    expect(editedRow.allowedChoices).toEqual(['keep', 'apply']);
    expect(cancelledRow.allowedChoices).toEqual(['keep']);
    expect(movedRow.allowedChoices).toEqual(['keep']);
    expect(manualRow.allowedChoices).toEqual(['keep']);
    expect(() =>
      show({
        previewId: plan.previewId,
        overrides: [{ rowId: cancelledRow.rowId, choice: 'apply' }],
      }),
    ).toThrow('nicht zulässig');
    expect(plan.items.filter(({ savedExclusion }) => savedExclusion)).toHaveLength(2);
    const temporary = plan.items.find(
      (row) =>
        row.reasons.some(({ code }) => code === 'temporarySuppression') && row.kind === 'excluded',
    )!;
    expect(temporary).toMatchObject({
      selected: false,
      savedExclusion: false,
      willPersistExclusion: false,
    });
    const removed = plan.items.find(({ kind }) => kind === 'remove')!;
    expect(removed).toMatchObject({ choice: 'remove', willPersistExclusion: false });
    const declined = plan.items.find(({ kind }) => kind === 'add')!;
    const revised = show({
      previewId: plan.previewId,
      overrides: [
        { rowId: editedRow.rowId, choice: 'apply' },
        { rowId: cancelledRow.rowId, choice: 'keep' },
        { rowId: movedRow.rowId, choice: 'keep' },
        { rowId: declined.rowId, choice: 'keep' },
      ],
    });
    expect(revised.canApply).toBe(true);
    expect(revised.counts).toMatchObject({ unresolved: 0, willPersistExclusions: 1 });
    expect(revised.changes).toMatchObject({ removed: 1, addedExclusions: 1 });
    expect(revised.items.find(({ rowId }) => rowId === movedRow.rowId)).toMatchObject({
      startTime: '20:00',
      effectiveStartTime: moved.startTime,
      selected: false,
    });

    const accepted = store.read(revised.previewId, 'trainingSchedule', 1, access, store.epoch)
      .candidate!.cycle;
    const desktop = regenerationPreview(cycle);
    const changedKeys = new Map([
      [edited.occurrenceKey, 'apply'],
      [cancelled.occurrenceKey, 'keep'],
      [moved.occurrenceKey, 'keep'],
      [`${declined.slotId}@${declined.date}`, 'keep'],
    ] as const);
    for (const row of desktop.rows) row.choice = changedKeys.get(row.key) ?? row.choice;
    const desktopApplied = applyRegeneration(cycle, desktop);
    const stableFields = (plan: typeof cycle) =>
      plan.sessions.map(({ occurrenceKey, startTime, plannedDuration, status, mesoCycleId }) => [
        occurrenceKey,
        startTime,
        plannedDuration,
        status,
        mesoCycleId,
      ]);
    expect(stableFields(accepted)).toEqual(stableFields(desktopApplied));
    expect(accepted.exclusions).toEqual(desktopApplied.exclusions);
    expect(accepted.sessions.find(({ id }) => id === edited.id)?.contents).toEqual(edited.contents);
    for (const retained of [manual, moved, cancelled])
      expect(accepted.sessions.find(({ id }) => id === retained.id)).toEqual(retained);
  });

  it('keeps empty regeneration temporary and allows large cycles to page without writes', () => {
    const cycle = fixtureCycle();
    cycle.periods = [{ ...cycle.periods[1], startDate: cycle.startDate, endDate: cycle.endDate }];
    const snapshot: Snapshot = { revision: 1, workspace: { cycles: [cycle], templates: [] } };
    const store = new PlanningPreviewStore();
    const show = (request: Parameters<typeof previewTrainingSchedule>[1]) =>
      previewTrainingSchedule(snapshot, request, store, access, store.epoch);
    const suspended = show({ macrocycleId: cycle.id, mode: 'regeneration' });
    expect(suspended).toMatchObject({
      mode: 'regeneration',
      unchanged: true,
      canApply: false,
      counts: { selected: 0, willPersistExclusions: 0 },
    });

    cycle.endDate = '2035-01-05';
    cycle.periods = [];
    const start = performance.now();
    const first = show({ macrocycleId: cycle.id, limit: 100 });
    const last = show({ previewId: first.previewId, offset: first.counts.total - 1 });
    expect(first.counts.total).toBeGreaterThan(800);
    expect(last).toMatchObject({ counts: first.counts, nextOffset: null });
    expect(last.items).toHaveLength(1);
    expect(performance.now() - start).toBeLessThan(4000);
    expect(cycle.sessions).toEqual([]);
  });
});
