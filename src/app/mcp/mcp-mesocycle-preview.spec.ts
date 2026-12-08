import { describe, expect, it, vi } from 'vitest';
import { defaultPlanning, type Snapshot } from '../models';
import { newCycle, phaseProposal } from '../planning';
import { previewMesocycles } from './mcp-mesocycle-preview';
import { PlanningPreviewStore, type PlanningAccess } from './mcp-planning-previews';

const access: PlanningAccess = { mode: 'readWrite', shareArcherNames: true };
const cycle = () => {
  const valid = newCycle(defaultPlanning(), '2027-01-04');
  valid.name = 'Hallensaison';
  valid.endDate = '2027-03-13';
  valid.mainCompetitionId = 'a-main';
  valid.competitions = [
    {
      id: 'a-main',
      name: 'Vertraulicher Höhepunkt',
      date: '2027-02-28',
      priority: 'A',
      location: '',
    },
    {
      id: 'b-same',
      name: 'Gleichzeitiger Höhepunkt',
      date: '2027-02-28',
      priority: 'A',
      location: '',
    },
    { id: 'c-near', name: 'Folge-Höhepunkt', date: '2027-03-07', priority: 'A', location: '' },
    { id: 'd-secondary', name: 'Testwettkampf', date: '2027-02-07', priority: 'C', location: '' },
  ];
  return valid;
};

describe('MCP mesocycle projections', () => {
  it('uses the saved phase order, thresholds, weights, limits and settings for nearby and same-day A events', async () => {
    const current = cycle();
    const config = current.planning;
    config.shortCycleDays = 60;
    config.closePeakDays = 8;
    const [, custom, work, peak] = config.phases!;
    Object.assign(custom, {
      code: 'PRIVATE-PHASE',
      label: 'Vertrauliche Phase',
      proposalOrder: 3,
      proposalWeight: 3,
    });
    custom.profile = { volume: 5, intensity: 1, competitionSpecificity: 2 };
    work.proposalOrder = 2;
    work.proposalWeight = 1;
    peak.maxDays = 3;
    const snapshot: Snapshot = { workspace: { cycles: [current], templates: [] }, revision: 1 };
    const store = new PlanningPreviewStore();
    const show = (permissions = access) =>
      previewMesocycles(snapshot, { macrocycleId: current.id }, store, permissions, store.epoch);
    const shared = show();
    const desktop = phaseProposal(current);
    expect(shared.canApply).toBe(true);
    expect(
      shared.phases.map(
        ({ type, startDate, endDate, volume, intensity, competitionSpecificity }) => [
          type,
          startDate,
          endDate,
          volume,
          intensity,
          competitionSpecificity,
        ],
      ),
    ).toEqual(
      desktop.map(({ type, startDate, endDate, volume, intensity, competitionSpecificity }) => [
        type,
        startDate,
        endDate,
        volume,
        intensity,
        competitionSpecificity,
      ]),
    );
    expect(shared.phases.map(({ type }) => type)).toEqual([
      'WP',
      'PRIVATE-PHASE',
      'UWV',
      'WP',
      'UWV',
      'UEP',
    ]);
    expect(shared.phases[1]).toMatchObject({ volume: 5, intensity: 1, competitionSpecificity: 2 });
    expect(shared.phases[2]).toMatchObject({
      startDate: '2027-02-26',
      endDate: '2027-02-28',
      targetCompetitionId: 'a-main',
      sameDayACompetitionIds: ['b-same'],
    });
    expect(shared.phases[4]).toMatchObject({
      targetCompetitionId: 'c-near',
      endDate: '2027-03-07',
    });
    expect(shared.phases[5].endDate).toBe(current.endDate);

    const restrictedAccess = { ...access, shareArcherNames: false };
    const restricted = show(restrictedAccess);
    expect(restricted).toMatchObject({ canApply: false, requiresPlanningText: true });
    expect(restricted.phases[1]).toMatchObject({ typeHidden: true });
    expect(JSON.stringify(restricted)).not.toMatch(
      /PRIVATE-PHASE|Vertrauliche Phase|Vertraulicher Höhepunkt/,
    );
    const save = vi.fn();
    await expect(
      store.apply(
        restricted.previewId,
        1,
        restrictedAccess,
        store.epoch,
        save,
        new AbortController().signal,
      ),
    ).rejects.toThrow('Freigabe');
    expect(save).not.toHaveBeenCalled();
    expect(() =>
      previewMesocycles(
        snapshot,
        {
          previewId: restricted.previewId,
          edits: [{ phaseId: restricted.phases[0].id, type: 'PRIVATE-PHASE' }],
        },
        store,
        restrictedAccess,
        store.epoch,
      ),
    ).toThrow('Freigabe');
  });

  it('anchors capped peaks to their competitions when the configured proposal has no earlier eligible phase', () => {
    const current = cycle();
    for (const phase of current.planning.phases!)
      phase.capabilities.proposal = phase.role === 'peak';
    current.planning.phases!.find(({ code }) => code === 'UWV')!.maxDays = 3;
    current.planning.phases = current.planning.phases!.filter(({ role }) => role !== 'transition');
    const snapshot: Snapshot = { workspace: { cycles: [current], templates: [] }, revision: 1 };
    const store = new PlanningPreviewStore();
    const preview = previewMesocycles(
      snapshot,
      { macrocycleId: current.id },
      store,
      access,
      store.epoch,
    );
    expect(
      preview.phases.map(({ type, startDate, endDate }) => [type, startDate, endDate]),
    ).toEqual([
      ['UWV', '2027-02-26', '2027-02-28'],
      ['UWV', '2027-03-05', '2027-03-07'],
    ]);
    expect(preview.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Ungeplante Lücke'),
        expect.stringContaining('noch Tage ohne Mesozyklus'),
      ]),
    );
    expect(preview.canApply).toBe(true);
  });

  it('keeps an eligible alternative peak and rejects changes to a stale preview', () => {
    const current = cycle();
    const [alternative, , , peak] = current.planning.phases!;
    alternative.capabilities.targetCompetition = true;
    alternative.maxDays = 2;
    peak.capabilities.proposal = false;
    current.planning.shortCycleDays = 60;
    const snapshot: Snapshot = { workspace: { cycles: [current], templates: [] }, revision: 1 };
    const store = new PlanningPreviewStore();
    const preview = previewMesocycles(
      snapshot,
      { macrocycleId: current.id },
      store,
      access,
      store.epoch,
    );
    expect(
      preview.phases.find(({ targetCompetitionId }) => targetCompetitionId === 'a-main'),
    ).toMatchObject({
      type: 'VP1',
      targetCompetitionId: 'a-main',
      startDate: '2027-02-27',
      endDate: '2027-02-28',
    });
    expect(() =>
      previewMesocycles(
        { ...snapshot, revision: 2 },
        { previewId: preview.previewId, edits: [{ phaseId: preview.phases[0].id, intensity: 1 }] },
        store,
        access,
        store.epoch,
      ),
    ).toThrow('geändert');
  });
});
