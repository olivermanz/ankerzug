import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import cycleFixture from '../../../fixtures/mcp-planning.json';
import sessionFixture from '../../../fixtures/mcp-training-session.json';
import { DataAccessService } from '../data-access.service';
import type { SaveInput, Snapshot } from '../models';
import { createManualSession, phaseProposal } from '../planning';
import { PlannerService } from '../planner.service';
import { findSessionAppointments, projectSessionPlan, type SessionPlan } from '../session-planning';
import { macrocyclePreviewSchema, previewMacrocycle } from './mcp-macrocycle-preview';
import { PlanningPreviewStore } from './mcp-planning-previews';
import { dispatchMcp, type McpReaders } from './mcp-transport';

const snapshotForFixture = (): Snapshot => {
  const snapshot: Snapshot = { revision: 1, workspace: { cycles: [], templates: [] } };
  const cycle = previewMacrocycle(snapshot, macrocyclePreviewSchema.parse(cycleFixture), true)
    .candidate.cycle;
  cycle.mesocycles = phaseProposal(cycle);
  snapshot.workspace.cycles.push(cycle);
  return snapshot;
};
const exactDate = {
  from: sessionFixture.date,
  to: sessionFixture.date,
  startTime: sessionFixture.startTime,
};
const loadProfile = { volume: 1, intensity: 2, competitionSpecificity: 5 };

describe('session phase and profile planning', () => {
  it('finds the UWV slot, accepts only the exact appointment and re-reads complete and partial arrow totals', async () => {
    let stored = snapshotForFixture();
    const [cycle] = stored.workspace.cycles;
    const readSnapshot = async () => structuredClone(stored);
    const save = vi.fn(async ({ workspace, expectedRevision }: SaveInput) => {
      expect(expectedRevision).toBe(stored.revision);
      stored = structuredClone({ workspace, revision: expectedRevision + 1 });
      return stored;
    });
    TestBed.configureTestingModule({
      providers: [{ provide: DataAccessService, useValue: { load: readSnapshot, save } }],
    });
    try {
      const planner = TestBed.inject(PlannerService);
      await planner.load();
      const readers: McpReaders = {
        readSnapshot,
        planningPreviews: new PlanningPreviewStore(),
        savePlanningCandidate: vi.fn(),
        saveSessionPlan: (plan, signal, sharing) => planner.saveSessionPlan(plan, signal, sharing),
        buildSessionPdf: vi.fn(),
        readAppVersion: vi.fn(),
        readRecentDiagnostics: () => [],
        requestImport: vi.fn(),
      };
      const call = async (name: string, args: object) => {
        const response = await dispatchMcp(
          {
            id: 'ipc',
            mode: 'readWrite',
            shareArcherNames: false,
            shareDiagnostics: false,
            headers: {
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: { name, arguments: args },
            }),
          },
          readers,
        );
        expect(response.status).toBe(200);
        const body = response.contentType?.startsWith('text/event-stream')
          ? response.body
              .split('\n')
              .find((line) => line.startsWith('data: '))!
              .slice(6)
          : response.body;
        return JSON.parse(body).result;
      };

      const query = { macrocycleId: cycle.id, from: exactDate.from, to: exactDate.to };
      const find = () =>
        call('find_training_session_appointments', { ...query, startTime: exactDate.startTime });
      const found = (await find()).structuredContent;
      expect(found.appointments).toHaveLength(1);
      const [appointment] = found.appointments;
      expect(appointment).toMatchObject({
        kind: 'slot',
        plannedProfile: null,
        phaseAssignment: 'suggested',
        mesocycleId: null,
        mesocycle: { type: 'UWV' },
        suggestedProfile: loadProfile,
      });

      const plan = {
        ...sessionFixture,
        macrocycleId: cycle.id,
        expectedRevision: found.expectedRevision,
        target: { kind: 'slot', slotId: appointment.slotId },
      };
      expect((await call('create_training_session', { ...plan, startTime: '18:01' })).isError).toBe(
        true,
      );
      const overflow = await call('create_training_session', { ...plan, plannedDuration: 89 });
      expect(overflow.content[0].text).toContain('überschreitet die geplante Dauer');
      expect(save).not.toHaveBeenCalled();
      const created = (await call('create_training_session', plan)).structuredContent;
      expect(created).toMatchObject({
        plannedDuration: 90,
        mesocycleId: appointment.mesocycle.id,
        plannedProfile: loadProfile,
        plannedArrows: { total: 48, partial: 48 },
      });
      const persisted = (await call('list_training_sessions', query)).structuredContent.items;
      expect(persisted).toMatchObject([
        {
          id: created.sessionId,
          plannedDuration: 90,
          mesocycleId: appointment.mesocycle.id,
          plannedProfile: loadProfile,
          plannedArrowCount: null,
          plannedArrows: { total: 48, partial: 48 },
        },
      ]);
      const afterSave = (await find()).structuredContent;
      expect(afterSave.appointments).toMatchObject([
        {
          kind: 'existing',
          sessionId: created.sessionId,
          phaseAssignment: 'saved',
          plannedProfile: loadProfile,
          suggestedProfile: loadProfile,
          requiresOverwrite: true,
        },
      ]);

      const { plannedArrowCount: _zero, ...pauseWithoutZero } = sessionFixture.blocks.find(
        ({ category }) => category === 'Pause',
      )!;
      const revised = {
        ...plan,
        expectedRevision: afterSave.expectedRevision,
        target: { kind: 'existing', sessionId: created.sessionId },
        blocks: sessionFixture.blocks.map((block) =>
          block.category === 'Pause' ? pauseWithoutZero : block,
        ),
      };
      const editorSession = planner.workspace().cycles[0].sessions[0];
      expect((await call('create_training_session', revised)).isError).toBe(true);
      expect(save).toHaveBeenCalledTimes(1);
      const changed = (
        await call('create_training_session', {
          ...revised,
          target: { ...revised.target, confirmOverwrite: true },
        })
      ).structuredContent;
      expect(changed).toMatchObject({
        sessionId: created.sessionId,
        plannedProfile: loadProfile,
        plannedArrows: { total: null, partial: 48 },
      });
      expect(save).toHaveBeenCalledTimes(2);
      expect(planner.workspace().cycles[0].sessions[0]).toBe(editorSession);
      await planner.load();
      expect(planner.workspace().cycles[0].sessions[0].contents[3].plannedArrowCount).toBeNull();
      expect(
        (await call('list_training_sessions', query)).structuredContent.items[0],
      ).toMatchObject({
        id: created.sessionId,
        mesocycleId: appointment.mesocycle.id,
        plannedProfile: loadProfile,
        plannedArrows: { total: null, partial: 48 },
      });
    } finally {
      TestBed.resetTestingModule();
    }
  });

  it('uses the saved phase before date matches and preserves already set profile dimensions', () => {
    const snapshot = snapshotForFixture();
    const [cycle] = snapshot.workspace.cycles;
    const work = cycle.mesocycles.find(({ type }) => type === 'WP')!;
    const peak = cycle.mesocycles.find(({ type }) => type === 'UWV')!;
    cycle.weeks.push({ monday: '2027-02-22', profile: 'RECOVERY' });
    cycle.planning.phases!.find(({ role }) => role === 'transition')!.profile.volume = 2;
    work.intensity = 5;
    const initial = createManualSession(cycle, sessionFixture);
    initial.mesoCycleId = work.id;
    initial.volume = 4;
    cycle.sessions.push(initial);
    const appointment = () => findSessionAppointments(snapshot, exactDate, false).appointments[0];
    const plan: SessionPlan = {
      ...sessionFixture,
      macrocycleId: cycle.id,
      expectedRevision: snapshot.revision,
      target: { kind: 'existing', sessionId: initial.id, confirmOverwrite: true },
    };
    expect(appointment()).toMatchObject({
      phaseAssignment: 'saved',
      mesocycleId: work.id,
      candidateMesocycleIds: [peak.id],
      plannedProfile: { volume: 4, intensity: null, competitionSpecificity: null },
      suggestedProfile: { volume: 2, intensity: 3, competitionSpecificity: 4 },
    });
    expect(projectSessionPlan(cycle, plan, ['ZPT'], ['ZPT', 'Pause']).session).toMatchObject({
      mesoCycleId: work.id,
      volume: 4,
      intensity: 3,
      competitionSpecificity: 4,
    });

    initial.mesoCycleId = null;
    expect(appointment()).toMatchObject({ phaseAssignment: 'suggested', mesocycleId: null });
    expect(projectSessionPlan(cycle, plan, ['ZPT'], ['ZPT', 'Pause']).session).toMatchObject({
      mesoCycleId: null,
      volume: 4,
      intensity: 2,
      competitionSpecificity: 5,
    });
    work.endDate = peak.endDate;
    expect(appointment()).toMatchObject({
      phaseAssignment: 'ambiguous',
      mesocycle: null,
      suggestedProfile: null,
    });
    expect(() => projectSessionPlan(cycle, plan, ['ZPT'], ['ZPT', 'Pause'])).toThrow(
      'Mesozyklus zuordnen',
    );
    expect(
      projectSessionPlan(cycle, { ...plan, mesocycleId: peak.id }, ['ZPT'], ['ZPT', 'Pause'])
        .session,
    ).toMatchObject({ mesoCycleId: peak.id, volume: 4, intensity: 2, competitionSpecificity: 5 });
    expect(() =>
      projectSessionPlan(cycle, { ...plan, mesocycleId: 'foreign' }, ['ZPT'], ['ZPT', 'Pause']),
    ).toThrow('gewählten Makrozyklus');
    cycle.mesocycles = [];
    expect(appointment()).toMatchObject({
      phaseAssignment: 'unassigned',
      mesocycle: null,
      suggestedProfile: null,
    });
    expect(
      projectSessionPlan(
        cycle,
        { ...plan, acceptSuggestedProfile: false },
        ['ZPT'],
        ['ZPT', 'Pause'],
      ).session,
    ).toMatchObject({
      mesoCycleId: null,
      volume: 4,
      intensity: null,
      competitionSpecificity: null,
    });
  });

  it('redacts a saved custom phase and still uses its profile while restricting explicit selection', () => {
    const snapshot = snapshotForFixture();
    const [cycle] = snapshot.workspace.cycles;
    const definition = cycle.planning.phases!.find(({ code }) => code === 'UWV')!;
    const phase = cycle.mesocycles.find(({ type }) => type === 'UWV')!;
    cycle.planning.phases!.push({
      ...structuredClone(definition),
      code: 'PRIVATE-PHASE',
      label: 'Vertraulicher Phasentyp',
    });
    phase.type = 'PRIVATE-PHASE';
    phase.name = 'Vertraulicher Phasenname';
    const session = createManualSession(cycle, sessionFixture);
    cycle.sessions.push(session);
    const found = findSessionAppointments(snapshot, exactDate, false);
    expect(found.appointments[0]).toMatchObject({
      phaseAssignment: 'saved',
      mesocycleId: phase.id,
      mesocycle: { id: phase.id, typeHidden: true },
      suggestedProfile: loadProfile,
    });
    expect(found.macrocycles[0].availableMesocycleIds).not.toContain(phase.id);
    expect(JSON.stringify(found)).not.toMatch(/PRIVATE-PHASE|Vertraulicher Phase/);
    const plan: SessionPlan = {
      ...sessionFixture,
      macrocycleId: cycle.id,
      expectedRevision: snapshot.revision,
      target: { kind: 'existing', sessionId: session.id, confirmOverwrite: true },
    };
    expect(projectSessionPlan(cycle, plan, ['ZPT'], ['ZPT', 'Pause']).session).toMatchObject(
      loadProfile,
    );
    expect(() =>
      projectSessionPlan(cycle, { ...plan, mesocycleId: phase.id }, ['ZPT'], ['ZPT', 'Pause']),
    ).toThrow('Freigabe');
  });
});
