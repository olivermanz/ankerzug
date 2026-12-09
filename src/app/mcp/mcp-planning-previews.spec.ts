import { describe, expect, it, vi } from 'vitest';
import { newCycle } from '../planning';
import { PlanningPreviewStore, type PlanningAccess } from './mcp-planning-previews';

const access: PlanningAccess = { mode: 'readWrite', shareArcherNames: true };
const draft = (revision: number) => ({
  action: 'macrocycle' as const,
  macrocycleId: 'macrocycleId',
  expectedRevision: revision,
  candidate: { create: true, cycle: newCycle() },
  changes: { counts: { macrocycles: 1 }, lookup: ['list_macrocycles'] },
  state: { sample: 'retained' },
});

describe('planning preview store', () => {
  it('only reads matching action, access and revision and expires and evicts old previews', () => {
    let time = 0;
    const store = new PlanningPreviewStore(() => time, 30, 2);
    const epoch = store.epoch;
    const { previewId } = store.add(draft(7), access, epoch);
    const read = () => store.read(previewId, 'macrocycle', 7, access, epoch);
    expect(read().state).toEqual({ sample: 'retained' });
    expect(() => store.read(previewId, 'mesocycles', 7, access, epoch)).toThrow('nicht mehr');
    expect(() =>
      store.read(previewId, 'macrocycle', 7, { ...access, shareArcherNames: false }, epoch),
    ).toThrow('nicht mehr');
    expect(() => store.read(previewId, 'macrocycle', 8, access, epoch)).toThrow('geändert');
    const second = store.add(draft(7), access, epoch);
    store.add(draft(7), access, epoch);
    expect(read).toThrow('nicht mehr');
    time = 30;
    expect(() => store.read(second.previewId, 'macrocycle', 7, access, epoch)).toThrow(
      'nicht mehr',
    );
  });

  it('invalidates pending permissions and rejects reservation during settings changes', async () => {
    const store = new PlanningPreviewStore();
    const epoch = store.epoch;
    const { previewId } = store.add(draft(2), access, epoch);
    const resume = store.suspend();
    const save = vi.fn();
    const signal = new AbortController().signal;
    expect(() => store.add(draft(2), access, store.epoch)).toThrow('nicht mehr');
    await expect(store.apply(previewId, 2, access, epoch, save, signal)).rejects.toThrow(
      'nicht mehr',
    );
    resume();
    await expect(store.apply(previewId, 2, access, store.epoch, save, signal)).rejects.toThrow(
      'nicht mehr',
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('leaves a failed or aborted preview available and remembers a committed result after a lost reply', async () => {
    const store = new PlanningPreviewStore();
    const epoch = store.epoch;
    const controller = new AbortController();
    const abort = new AbortController();
    const { previewId } = store.add(draft(2), access, epoch);
    const save = vi
      .fn()
      .mockRejectedValueOnce(new Error('storage failed'))
      .mockImplementation(async (_candidate, _rev, _signal, authorize) => {
        authorize();
        controller.abort();
        return 3;
      });
    abort.abort();
    await expect(store.apply(previewId, 2, access, epoch, save, abort.signal)).rejects.toThrow();
    expect(save).not.toHaveBeenCalled();
    await expect(store.apply(previewId, 2, access, epoch, save, controller.signal)).rejects.toThrow(
      'storage failed',
    );
    const result = await store.apply(previewId, 2, access, epoch, save, controller.signal);
    expect(result.revision).toBe(3);
    await expect(
      store.apply(previewId, 2, access, epoch, save, new AbortController().signal),
    ).resolves.toEqual(result);
    expect(save).toHaveBeenCalledTimes(2);
  });
});
