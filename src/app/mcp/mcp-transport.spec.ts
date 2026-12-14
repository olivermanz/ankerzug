import { describe, expect, it, vi } from 'vitest';
import fixture from '../../../fixtures/workspace-v2.json';
import planningFixture from '../../../fixtures/mcp-planning.json';
import type { Snapshot } from '../models';
import {
  acceptPreview,
  generatePreview,
  generationBaseline,
  localDate,
  newCycle,
} from '../planning';
import { dispatchMcp, runMcpTool, type McpAccessMode, type McpReaders } from './mcp-transport';
import { PlanningPreviewStore } from './mcp-planning-previews';

const headers = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};

const readVersion = async () => '7.12.9-test';
const readFixture = async (): Promise<Snapshot> => ({
  revision: 1,
  workspace: structuredClone(fixture.workspace) as Snapshot['workspace'],
});
const readers: McpReaders = {
  readAppVersion: readVersion,
  readSnapshot: readFixture,
  planningPreviews: new PlanningPreviewStore(),
  savePlanningCandidate: vi.fn(),
  readRecentDiagnostics: () => [],
  requestImport: () => undefined,
  saveSessionPlan: vi.fn(),
  buildSessionPdf: vi.fn(),
};

function rpc(
  method: string,
  params?: object,
  mode: McpAccessMode = 'read',
  id: number | null = 1,
  overrides: Partial<McpReaders> = {},
  shareArcherNames = false,
  shareDiagnostics = false,
) {
  return dispatchMcp(
    {
      id: 'ipc',
      mode,
      shareArcherNames,
      shareDiagnostics,
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', ...(id !== null && { id }), method, params }),
    },
    { ...readers, ...overrides },
  );
}

function message(response: Awaited<ReturnType<typeof rpc>>) {
  expect(response.status).toBe(200);
  const payload = response.contentType?.startsWith('text/event-stream')
    ? response.body
        .split('\n')
        .reverse()
        .find((line) => line.startsWith('data: '))
        ?.slice(6)
    : response.body;
  return JSON.parse(payload!);
}

describe('MCP webview dispatcher', () => {
  it('advertises the version and read-only planning tools in both modes', async () => {
    const initialize = await rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    const initialized = message(initialize).result;
    expect(initialized).toMatchObject({
      serverInfo: { name: 'ankerzug-mcp-poc' },
      capabilities: { resources: expect.any(Object) },
      instructions: expect.stringContaining('als ersten Schritt die passende Ankerzug-Ressource'),
    });
    for (const resource of ['trainingsplanung', 'trainingseinheiten', 'belastungsplanung']) {
      expect(initialized.instructions).toContain(`ankerzug://domain/${resource}`);
    }
    expect(initialized.instructions).toContain(
      'preview_macrocycle, preview_mesocycles und preview_training_schedule in dieser Reihenfolge',
    );
    expect(initialized.instructions).toContain('ausdrücklich bestätigen');
    expect((await rpc('notifications/initialized', {}, 'read', null)).status).toBe(202);
    for (const mode of ['read', 'readWrite'] as const) {
      const readSnapshot = vi.fn(readFixture);
      expect(message(await rpc('tools/list', {}, mode, 1, { readSnapshot })).result.tools).toEqual([
        expect.objectContaining({
          name: 'get_version',
          description: expect.stringContaining('ankerzug://domain/trainingsplanung'),
          inputSchema: expect.objectContaining({ properties: {}, additionalProperties: false }),
        }),
        ...[
          'list_macrocycles',
          'list_mesocycles',
          'list_training_sessions',
          'list_training_templates',
          'list_competitions',
          'list_special_periods',
          'list_training_slots',
          'list_individual_training_plans',
          'list_individual_training_tasks',
        ].map((name) => expect.objectContaining({ name, annotations: { readOnlyHint: true } })),
        expect.objectContaining({
          name: 'preview_macrocycle',
          annotations: { readOnlyHint: true },
          inputSchema: expect.objectContaining({
            type: 'object',
            properties: expect.objectContaining({
              newCycle: expect.any(Object),
              changes: expect.any(Object),
            }),
            additionalProperties: false,
          }),
        }),
        expect.objectContaining({
          name: 'preview_mesocycles',
          annotations: { readOnlyHint: true },
        }),
        expect.objectContaining({
          name: 'preview_training_schedule',
          annotations: { readOnlyHint: true },
        }),
        expect.objectContaining({
          name: 'apply_planning_preview',
          annotations: expect.objectContaining({ readOnlyHint: false, idempotentHint: true }),
        }),
        expect.objectContaining({
          name: 'import_training_session',
          annotations: expect.objectContaining({ readOnlyHint: false }),
        }),
        expect.objectContaining({
          name: 'import_training_games',
          annotations: expect.objectContaining({ readOnlyHint: false }),
        }),
        expect.objectContaining({
          name: 'find_training_session_appointments',
          annotations: { readOnlyHint: true },
        }),
        expect.objectContaining({
          name: 'create_training_session',
          annotations: expect.objectContaining({ readOnlyHint: false, destructiveHint: true }),
        }),
        expect.objectContaining({
          name: 'export_training_session_pdf',
          annotations: { readOnlyHint: true },
          _meta: { ui: { resourceUri: 'ui://ankerzug/session-pdf.html' } },
        }),
        ...['create_individual_training_plan', 'create_individual_training_task'].map((name) =>
          expect.objectContaining({
            name,
            annotations: expect.objectContaining({ readOnlyHint: false, destructiveHint: false }),
          }),
        ),
        expect.objectContaining({
          name: 'list_recent_diagnostics',
          annotations: { readOnlyHint: true },
        }),
      ]);
      expect(readSnapshot).not.toHaveBeenCalled();
    }
  });

  it('previews, confirms once and reads a new cycle with references to new competitions and slots', async () => {
    let snapshot: Snapshot = { revision: 0, workspace: { cycles: [], templates: [] } };
    const planningPreviews = new PlanningPreviewStore();
    const savePlanningCandidate = vi.fn<McpReaders['savePlanningCandidate']>(
      async ({ cycle, create }, expectedRevision, signal, authorize) => {
        authorize();
        signal.throwIfAborted();
        expect(expectedRevision).toBe(snapshot.revision);
        const index = snapshot.workspace.cycles.findIndex(({ id }) => id === cycle.id);
        if (create) snapshot.workspace.cycles.push(cycle);
        else snapshot.workspace.cycles[index] = cycle;
        return ++snapshot.revision;
      },
    );
    const call = async (
      name: string,
      args: object,
      mode: McpAccessMode = 'readWrite',
      share = false,
    ) =>
      message(
        await rpc(
          'tools/call',
          { name, arguments: args },
          mode,
          1,
          {
            readSnapshot: async () => structuredClone(snapshot),
            planningPreviews,
            savePlanningCandidate,
          },
          share,
        ),
      ).result;
    const preview = (await call('preview_macrocycle', planningFixture)).structuredContent;
    expect(preview.errors).toEqual([]);
    expect(preview).toMatchObject({
      macrocycle: { startDate: '2027-01-04', endDate: '2027-03-03' },
      expectedRevision: 0,
      impact: { requiresSchedulePreview: true, affectedSessions: 0 },
      specialPeriods: [
        {
          trainingPolicy: 'reduced',
          durationPercent: 70,
          retainedSlotIds: [preview.references.slots[0].id],
        },
        { trainingPolicy: 'suspended', durationPercent: null, retainedSlotIds: null },
      ],
    });
    expect(preview.macrocycle.mainCompetitionId).toBe(preview.references.competitions[1].id);
    expect(JSON.stringify(preview)).not.toContain('Hallenmakrozyklus');
    expect(snapshot.workspace.cycles).toEqual([]);
    const apply = { previewId: preview.previewId, expectedRevision: 0, confirmed: true };
    expect((await call('apply_planning_preview', apply, 'read')).isError).toBe(true);
    expect((await call('apply_planning_preview', apply, 'readWrite', true)).isError).toBe(true);
    const [saved, retried] = await Promise.all([
      call('apply_planning_preview', apply),
      call('apply_planning_preview', apply),
    ]);
    expect(saved.structuredContent).toEqual(retried.structuredContent);
    expect(saved.structuredContent).toMatchObject({
      macrocycleId: preview.macrocycle.id,
      revision: 1,
      counts: { macrocycles: 1, competitions: 2, trainingSlots: 2, specialPeriods: 2 },
    });
    expect(savePlanningCandidate).toHaveBeenCalledTimes(1);
    const macrocycleId = preview.macrocycle.id;
    const first = (await call('list_training_slots', { macrocycleId, limit: 1 }, 'read'))
      .structuredContent;
    expect(first).toMatchObject({
      total: 2,
      nextOffset: 1,
      items: [
        { id: preview.references.slots[0].id, weekday: 2, startTime: '18:00', defaultDuration: 90 },
      ],
    });
    expect(first.items[0]).not.toHaveProperty('name');
    const second = (
      await call('list_training_slots', { macrocycleId, offset: first.nextOffset }, 'read', true)
    ).structuredContent;
    expect(second).toMatchObject({
      nextOffset: null,
      items: [{ name: 'Donnerstagstraining', weekday: 4 }],
    });
    const mesocycles = (await call('preview_mesocycles', { macrocycleId })).structuredContent;
    expect(mesocycles).toMatchObject({ canApply: true, expectedRevision: 1, retainedPhases: [] });
    expect(
      mesocycles.phases.map(({ type, endDate }: { type: string; endDate: string }) => [
        type,
        endDate,
      ]),
    ).toEqual([
      ['VP1', '2027-01-17'],
      ['VP2', '2027-02-07'],
      ['WP', '2027-02-21'],
      ['UWV', '2027-02-28'],
      ['UEP', '2027-03-03'],
    ]);
    expect(mesocycles.phases[3]).toMatchObject({
      targetCompetitionId: preview.macrocycle.mainCompetitionId,
    });
    const acceptedPhases = (
      await call('apply_planning_preview', {
        previewId: mesocycles.previewId,
        expectedRevision: mesocycles.expectedRevision,
        confirmed: true,
      })
    ).structuredContent;
    expect(acceptedPhases).toMatchObject({ revision: 2, counts: { mesocycles: 5 } });
    const savedPhases = (await call('list_mesocycles', { macrocycleId }, 'read')).structuredContent;
    expect(savedPhases.items.map(({ id }: { id: string }) => id)).toEqual(
      acceptedPhases.ids.mesocycles,
    );
    const dates = (await call('preview_training_schedule', { macrocycleId, limit: 9 }))
      .structuredContent;
    expect(dates).toMatchObject({
      mode: 'initial',
      expectedRevision: 2,
      canApply: true,
      counts: {
        total: 17,
        selected: 15,
        reduced: 1,
        skipped: 2,
        selectedMinutes: 1323,
        willPersistExclusions: 2,
      },
      nextOffset: 9,
    });
    const later = (
      await call('preview_training_schedule', {
        previewId: dates.previewId,
        offset: dates.nextOffset,
      })
    ).structuredContent;
    expect(later).toMatchObject({
      previewId: dates.previewId,
      nextOffset: null,
      counts: dates.counts,
    });
    const rows = [...dates.items, ...later.items];
    expect(new Set(rows.map(({ rowId }) => rowId)).size).toBe(17);
    expect(rows.find(({ date }) => date === '2027-02-09')).toMatchObject({
      selected: true,
      sourceDurationMinutes: 90,
      proposedDurationMinutes: 63,
      reasons: expect.arrayContaining([expect.objectContaining({ code: 'durationReduction' })]),
    });
    expect(rows.find(({ date }) => date === '2027-02-11')).toMatchObject({
      selected: false,
      willPersistExclusion: true,
      reasons: expect.arrayContaining([expect.objectContaining({ code: 'retainedSlotFilter' })]),
    });
    expect(rows.find(({ date }) => date === '2027-03-02')).toMatchObject({
      selected: false,
      willPersistExclusion: true,
      reasons: expect.arrayContaining([expect.objectContaining({ code: 'periodSuspended' })]),
    });
    expect(JSON.stringify(rows)).not.toMatch(/Dienstagstraining|Schulferien/);
    const savedDates = (
      await call('apply_planning_preview', {
        previewId: dates.previewId,
        expectedRevision: dates.expectedRevision,
        confirmed: true,
      })
    ).structuredContent;
    expect(savedDates).toMatchObject({ revision: 3, counts: { added: 15, addedExclusions: 2 } });
    expect(snapshot.workspace.cycles[0].sessions).toHaveLength(15);
    expect(snapshot.workspace.cycles[0].exclusions).toHaveLength(2);
  });

  it('requires explicit phase replacement, recalculates edited assignments and preserves legacy references', async () => {
    const snapshot = await readFixture();
    const [cycle] = snapshot.workspace.cycles;
    const [automatic] = cycle.sessions;
    automatic.generationBaseline = {
      ...generationBaseline(automatic),
      mesoCycleId: 'uwv-fixture-2',
    };
    const manual = {
      ...structuredClone(automatic),
      id: 'manual-editor',
      startTime: '21:00',
      occurrenceKey: 'manual:manual-editor',
      manuallyModified: true,
    };
    cycle.sessions.push(manual);
    cycle.goals.push({
      ...cycle.goals[0],
      id: 'legacy-phase-goal',
      scope: 'mesocycle',
      reference: 'uwv-fixture-1',
    });
    const planningPreviews = new PlanningPreviewStore();
    const savePlanningCandidate = vi.fn<McpReaders['savePlanningCandidate']>(
      async ({ cycle: projected }, expectedRevision, _signal, authorize) => {
        authorize();
        expect(expectedRevision).toBe(snapshot.revision);
        snapshot.workspace.cycles[0] = projected;
        return ++snapshot.revision;
      },
    );
    const call = async (name: string, args: object) =>
      message(
        await rpc('tools/call', { name, arguments: args }, 'readWrite', 1, {
          planningPreviews,
          readSnapshot: async () => structuredClone(snapshot),
          savePlanningCandidate,
        }),
      ).result;
    const apply = (previewId: string) =>
      call('apply_planning_preview', { previewId, expectedRevision: 1, confirmed: true });
    const initial = (await call('preview_mesocycles', { macrocycleId: cycle.id, limit: 1 }))
      .structuredContent;
    expect(initial).toMatchObject({
      canApply: false,
      requiresReplacementDecision: true,
      retainedPhases: [{ id: 'phase-fixture' }, { id: 'uwv-fixture-1' }],
      replacedPhaseIds: ['uwv-fixture-2'],
      assignments: {
        total: 2,
        nextOffset: 1,
        items: [
          {
            sessionId: automatic.id,
            previousMesocycleId: 'phase-fixture',
            proposedMesocycleId: null,
            state: 'ambiguous',
          },
        ],
      },
    });
    expect((await apply(initial.previewId)).content[0].text).toContain('Ersetzen');
    const secondPage = (
      await call('preview_mesocycles', { previewId: initial.previewId, offset: 1 })
    ).structuredContent;
    expect(secondPage).toMatchObject({
      previewId: initial.previewId,
      assignments: {
        nextOffset: null,
        items: [{ sessionId: manual.id, state: 'retained', proposedMesocycleId: 'phase-fixture' }],
      },
    });
    const phaseId = initial.phases[0].id;
    const invalid = (
      await call('preview_mesocycles', {
        previewId: initial.previewId,
        edits: [{ phaseId, targetCompetitionId: 'unknown-competition' }],
      })
    ).structuredContent;
    expect(invalid).toMatchObject({
      canApply: false,
      errors: [expect.stringContaining('Zielreferenz')],
    });
    const revised = (
      await call('preview_mesocycles', {
        previewId: invalid.previewId,
        replacement: 'replace',
        edits: [
          {
            phaseId,
            startDate: '2026-09-30',
            type: 'VP2',
            targetCompetitionId: null,
            volume: 5,
            intensity: null,
          },
        ],
      })
    ).structuredContent;
    expect(revised).toMatchObject({
      canApply: true,
      replacement: 'replace',
      phases: [
        { id: phaseId, startDate: '2026-09-30', type: 'VP2', volume: 5, intensity: null },
        ...revised.phases.slice(1),
      ],
      assignments: {
        items: [
          { sessionId: automatic.id, state: 'unique', proposedMesocycleId: 'phase-fixture' },
          { sessionId: manual.id, state: 'retained', proposedMesocycleId: 'phase-fixture' },
        ],
      },
    });
    expect(revised.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining('überlappende Mesozyklen')]),
    );
    expect(revised.previewId).not.toBe(initial.previewId);
    expect((await apply(initial.previewId)).isError).toBe(true);
    expect((await apply(invalid.previewId)).isError).toBe(true);
    expect(savePlanningCandidate).not.toHaveBeenCalled();
    expect((await apply(revised.previewId)).structuredContent).toMatchObject({ revision: 2 });
    expect(savePlanningCandidate).toHaveBeenCalledTimes(1);
    const accepted = snapshot.workspace.cycles[0];
    expect(accepted.mesocycles.find(({ id }) => id === 'phase-fixture')?.legacyArrowCount).toBe(80);
    expect(accepted.goals).toEqual(cycle.goals);
    expect(accepted.sessions).toEqual([automatic, manual]);
    expect(
      (await call('preview_mesocycles', { previewId: revised.previewId, replacement: 'replace' }))
        .isError,
    ).toBe(true);
  });

  it('pages and edits a multi-year schedule through the timed MCP dispatcher', async () => {
    const cycle = newCycle(undefined, '2027-01-04');
    cycle.name = 'Mehrjahresplan';
    cycle.endDate = '2035-01-05';
    cycle.competitions[0].name = 'Hauptwettkampf';
    cycle.competitions[0].date = '2034-12-17';
    cycle.slots = planningFixture.newCycle.slots.map(({ ref, ...values }) => ({
      ...values,
      id: ref,
      sessionType: 'ET',
      campOnly: false,
      location: '',
      validFrom: '',
      validUntil: '',
    }));
    const planningPreviews = new PlanningPreviewStore();
    const call = async (args: object) =>
      message(
        await rpc('tools/call', { name: 'preview_training_schedule', arguments: args }, 'read', 1, {
          planningPreviews,
          readSnapshot: async () => ({
            revision: 1,
            workspace: { cycles: [cycle], templates: [] },
          }),
        }),
      ).result.structuredContent;
    const page = await call({ macrocycleId: cycle.id, limit: 100 });
    expect(page.counts.total).toBeGreaterThan(800);
    const lastPage = await call({ previewId: page.previewId, offset: page.counts.total - 1 });
    expect(lastPage).toMatchObject({ counts: page.counts, nextOffset: null });
    expect(lastPage.items).toHaveLength(1);
    const { rowId } = lastPage.items[0];
    const args = {
      previewId: page.previewId,
      offset: page.counts.total - 1,
      overrides: [{ rowId, choice: 'keep' }],
    };
    expect(new TextEncoder().encode(JSON.stringify(args)).length).toBeLessThan(16 * 1024);
    const revised = await call(args);
    expect(revised.previewId).not.toBe(page.previewId);
    expect(revised.items).toEqual([
      expect.objectContaining({ rowId, selected: false, willPersistExclusion: true }),
    ]);
    expect(revised.counts.selected).toBe(page.counts.selected - 1);
    expect(cycle.sessions).toEqual([]);
  });

  it('surfaces period and schedule impacts without exposing saved planning text', async () => {
    const planningPreviews = new PlanningPreviewStore();
    let snapshot: Snapshot = { revision: 0, workspace: { cycles: [], templates: [] } };
    const readSnapshot = async () => structuredClone(snapshot);
    const call = async (args: object, share = false) =>
      message(
        await rpc(
          'tools/call',
          { name: 'preview_macrocycle', arguments: args },
          'read',
          1,
          { readSnapshot, planningPreviews },
          share,
        ),
      ).result;
    const initial = (await call(planningFixture)).structuredContent;
    const initialDraft = planningPreviews.read(
      initial.previewId,
      'macrocycle',
      0,
      { mode: 'read', shareArcherNames: false },
      planningPreviews.epoch,
    );
    const cycle = initialDraft.candidate!.cycle;
    acceptPreview(cycle, generatePreview(cycle));
    const other = structuredClone(cycle);
    other.id = 'overlap';
    snapshot = { revision: 1, workspace: { cycles: [cycle, other], templates: [] } };
    const changed = {
      macrocycleId: cycle.id,
      changes: {
        endDate: '2027-02-28',
        slots: { update: [{ id: cycle.slots[0].id, defaultDuration: 80 }] },
        specialPeriods: {
          add: [
            {
              ref: 'additional',
              name: 'Vertraulicher Sonderzeitraum',
              startDate: '2027-02-08',
              endDate: '2027-02-09',
              type: 'other',
              trainingPolicy: 'suspended',
            },
          ],
        },
      },
    };
    const hidden = (await call(changed)).structuredContent;
    expect(hidden.errors).toEqual([]);
    expect(hidden.impact).toMatchObject({ requiresSchedulePreview: true, affectedSessions: 8 });
    expect(hidden.overlappingMacrocycleIds).toEqual(['overlap']);
    expect(
      hidden.warnings.some((warning: string) => warning.includes('überlappende Sonderzeiträume')),
    ).toBe(true);
    expect(JSON.stringify(hidden)).not.toMatch(
      /Vertraulicher|Schulferien|Erholung|Dienstagstraining/,
    );
    const shared = (await call(changed, true)).structuredContent;
    expect(
      shared.warnings.some((warning: string) => warning.includes('Vertraulicher Sonderzeitraum')),
    ).toBe(true);
    expect(cycle.endDate).toBe('2027-03-03');
    expect(cycle.slots[0].defaultDuration).toBe(90);

    const invalid = (
      await call({
        macrocycleId: cycle.id,
        changes: { competitions: { update: [{ id: cycle.mainCompetitionId, priority: 'C' }] } },
      })
    ).structuredContent;
    expect(invalid).toMatchObject({
      previewId: null,
      errors: [expect.stringContaining('A-Wettkampf')],
    });
    const wrongRef = await call({
      macrocycleId: cycle.id,
      changes: { mainCompetition: { id: 'foreign' } },
    });
    expect(wrongRef.isError).toBe(true);
    const noChanges = (
      await call({
        macrocycleId: cycle.id,
        changes: {
          slots: {
            update: [{ id: cycle.slots[0].id, defaultDuration: 90 }],
          },
        },
      })
    ).structuredContent;
    expect(noChanges).toMatchObject({ previewId: null, unchanged: true });
  });

  it('finds an open slot, honors holidays, and only shows inactive entries for exact times', async () => {
    const find = async (from: string, to: string, startTime?: string) =>
      message(
        await rpc('tools/call', {
          name: 'find_training_session_appointments',
          arguments: { from, to, startTime },
        }),
      ).result.structuredContent;

    expect(await find('2026-10-05', '2026-10-11')).toMatchObject({
      expectedRevision: 1,
      appointments: [
        { kind: 'slot', slotId: 'slot-fixture', date: '2026-10-06', startTime: '18:00' },
      ],
    });
    expect((await find('2026-10-05', '2026-10-11')).appointments[0]).not.toHaveProperty('name');
    expect((await find('2026-10-12', '2026-10-18')).appointments).toEqual([]);
    expect((await find('2026-09-29', '2026-09-29')).appointments).toEqual([]);
    expect((await find('2026-09-29', '2026-09-29', '18:00')).appointments).toMatchObject([
      {
        kind: 'existing',
        sessionId: 'session-fixture',
        requiresOverwrite: true,
        status: 'completed',
      },
    ]);
  });

  it('rejects unauthorized writes and returns a PDF resource only with planning-text sharing', async () => {
    const saveSessionPlan = vi.fn();
    const write = {
      name: 'create_training_session',
      arguments: {
        macrocycleId: 'cycle-fixture',
        date: '2026-10-06',
        startTime: '17:00',
        target: { kind: 'manual', confirmWithoutSlot: true },
        expectedRevision: 1,
        name: 'Technik',
        sessionType: 'ET',
        plannedDuration: 60,
        blocks: [{ durationMinutes: 45, content: 'Schussablauf' }],
      },
    };
    expect(
      message(await rpc('tools/call', write, 'read', 1, { saveSessionPlan })).result.isError,
    ).toBe(true);
    expect(saveSessionPlan).not.toHaveBeenCalled();

    const buildSessionPdf = vi.fn().mockResolvedValue({
      filename: 'Training.pdf',
      bytes: new Uint8Array([37, 80, 68, 70, 45]),
    });
    const pdf = {
      name: 'export_training_session_pdf',
      arguments: { macrocycleId: 'cycle-fixture', sessionId: 'session-fixture' },
    };
    const exportPdf = async (orientation: 'portrait' | 'landscape', sharePlanningText: boolean) =>
      message(
        await rpc(
          'tools/call',
          { ...pdf, arguments: { ...pdf.arguments, orientation } },
          'read',
          1,
          { buildSessionPdf },
          sharePlanningText,
        ),
      ).result;
    expect((await exportPdf('portrait', false)).isError).toBe(true);
    const missingOrientation = message(
      await rpc('tools/call', pdf, 'read', 1, { buildSessionPdf }, true),
    );
    expect(missingOrientation.result?.isError ?? Boolean(missingOrientation.error)).toBe(true);
    expect(buildSessionPdf).not.toHaveBeenCalled();
    const uri = 'ui://ankerzug/session-pdf.html';
    const { contents } = message(await rpc('resources/read', { uri })).result;
    expect(contents).toEqual([
      {
        uri,
        mimeType: 'text/html;profile=mcp-app',
        text: expect.stringContaining('ui/download-file'),
      },
    ]);
    const { content } = await exportPdf('portrait', true);
    expect(buildSessionPdf).toHaveBeenLastCalledWith(
      'cycle-fixture',
      'session-fixture',
      'portrait',
    );
    const landscape = await exportPdf('landscape', true);
    expect(buildSessionPdf).toHaveBeenLastCalledWith(
      'cycle-fixture',
      'session-fixture',
      'landscape',
    );
    expect(landscape.content[1]).toMatchObject({ type: 'resource' });
    expect(content[1]).toMatchObject({
      type: 'resource',
      resource: {
        uri: 'ankerzug://export/trainingseinheit/session-fixture/Training.pdf',
        mimeType: 'application/pdf',
        blob: 'JVBERi0=',
      },
    });
  });

  it('serves error help without diagnostic consent and gates both diagnostic payloads', async () => {
    const uri = 'ankerzug://support/fehlerhilfe';
    expect(message(await rpc('resources/list')).result.resources).toContainEqual(
      expect.objectContaining({ uri }),
    );
    expect(message(await rpc('resources/read', { uri })).result.contents).toEqual([
      expect.objectContaining({ text: expect.stringContaining('MCP_PORT_BIND_FAILED') }),
    ]);

    const events = [
      { timestamp: '2026-12-08T09:00:00.000Z', operation: 'workspace-save', code: 'conflict' },
    ] as const;
    const readRecentDiagnostics = vi.fn(() => [...events]);
    const args = { name: 'list_recent_diagnostics', arguments: { limit: 1 } };
    expect(
      message(await rpc('tools/call', args, 'read', 1, { readRecentDiagnostics }, true)).result
        .isError,
    ).toBe(true);
    expect(readRecentDiagnostics).not.toHaveBeenCalled();

    for (const mode of ['read', 'readWrite'] as const) {
      const result = message(
        await rpc('tools/call', args, mode, 1, { readRecentDiagnostics }, false, true),
      ).result;
      expect(result.structuredContent).toEqual({ version: await readVersion(), events });
      expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
      expect(readRecentDiagnostics).toHaveBeenLastCalledWith(1);
    }
  });

  it('creates a confirmed individual plan and appends a confirmed task to that plan only', async () => {
    let snapshot = await readFixture();
    const [cycle] = snapshot.workspace.cycles;
    const readSnapshot = vi.fn(async () => structuredClone(snapshot));
    const savePlanningCandidate = vi.fn<McpReaders['savePlanningCandidate']>(
      async ({ cycle: candidate, create }, expectedRevision, signal, authorize) => {
        authorize();
        expect(signal.aborted).toBe(false);
        expect(create).toBe(false);
        expect(expectedRevision).toBe(snapshot.revision);
        snapshot = {
          revision: expectedRevision + 1,
          workspace: {
            ...snapshot.workspace,
            cycles: snapshot.workspace.cycles.map((stored) =>
              stored.id === candidate.id ? candidate : stored,
            ),
          },
        };
        return snapshot.revision;
      },
    );
    const call = async (
      name: string,
      args: object,
      mode: McpAccessMode = 'readWrite',
      share = true,
    ) =>
      message(
        await rpc(
          'tools/call',
          { name, arguments: args },
          mode,
          1,
          { readSnapshot, savePlanningCandidate },
          share,
        ),
      ).result;
    const profileTool = 'create_individual_training_plan';
    const taskTool = 'create_individual_training_task';
    const profile = {
      macrocycleId: cycle.id,
      name: ' Klaus ',
      bowClass: 'Blankbogen',
      ageClass: 'schuetze',
    };
    expect((await call(profileTool, profile)).isError).toBe(true);
    const confirmedProfile = { ...profile, confirmed: true };
    expect((await call(profileTool, confirmedProfile, 'read')).isError).toBe(true);
    expect((await call(profileTool, confirmedProfile, 'readWrite', false)).isError).toBe(true);
    expect(readSnapshot).not.toHaveBeenCalled();
    expect(savePlanningCandidate).not.toHaveBeenCalled();

    const { archerPlanId, revision } = (await call(profileTool, confirmedProfile))
      .structuredContent;
    expect(archerPlanId).toEqual(expect.any(String));
    expect(revision).toBe(2);
    expect((await call(profileTool, confirmedProfile)).isError).toBe(true);

    const task = {
      macrocycleId: cycle.id,
      archerPlanId,
      confirmed: true,
      title: 'Bogengriff und Druckpunkt',
      sessionType: 'ET',
      description: 'Bogenhand vor jedem Pfeil neu ansetzen.',
      startDate: '2026-12-11',
      endDate: '2026-12-11',
      plannedArrowCount: 18,
    };
    expect((await call(taskTool, { ...task, archerPlanId: 'missing' })).isError).toBe(true);
    expect((await call(taskTool, { ...task, endDate: '2026-12-10' })).isError).toBe(true);
    expect((await call(taskTool, { ...task, plannedArrowCount: 5001 })).isError).toBe(true);
    const created = (await call(taskTool, task)).structuredContent;
    expect(created).toMatchObject({
      archerPlanId,
      taskId: expect.any(String),
      revision: 3,
      status: 'open',
    });
    expect(savePlanningCandidate).toHaveBeenCalledTimes(2);
    expect(snapshot.workspace.cycles[0].sessions).toEqual(cycle.sessions);
    const plans = await call('list_individual_training_plans', { macrocycleId: cycle.id });
    expect(plans.structuredContent.items).toContainEqual(
      expect.objectContaining({
        archerPlanId,
        name: 'Klaus',
        bowClass: 'Blankbogen',
        taskCount: 1,
      }),
    );
    const tasks = await call('list_individual_training_tasks', {
      macrocycleId: cycle.id,
      archerPlanId,
    });
    expect(tasks.structuredContent.items).toEqual([
      expect.objectContaining({
        id: created.taskId,
        status: 'open',
        title: task.title,
        description: task.description,
        sessionType: 'ET',
        plannedArrowCount: 18,
        startDate: task.startDate,
        endDate: task.endDate,
      }),
    ]);
  });

  it.each(['read', 'readWrite'] as const)(
    'lists and reads the domain reference in %s mode',
    async (mode) => {
      const documents = [
        ['trainingsplanung', 'Trainingsplanung', '## Sonderzeiträume und Erholung'],
        ['trainingseinheiten', 'Trainingseinheiten', '## Individuelle Aufgaben'],
        ['belastungsplanung', 'Belastungsplanung', '## Geplante Pfeilzahlen'],
      ];
      const { resources } = message(await rpc('resources/list', {}, mode)).result;
      expect(
        resources.filter(({ uri }: { uri: string }) => uri.startsWith('ankerzug://domain/')),
      ).toEqual(
        documents.map(([name, title]) =>
          expect.objectContaining({
            name,
            title,
            uri: `ankerzug://domain/${name}`,
            mimeType: 'text/markdown',
            description: expect.any(String),
          }),
        ),
      );
      for (const [name, title, section] of documents) {
        const uri = `ankerzug://domain/${name}`;
        const { contents } = message(await rpc('resources/read', { uri }, mode)).result;
        expect(contents).toEqual([{ uri, mimeType: 'text/markdown', text: expect.any(String) }]);
        expect(contents[0].text).toContain(`# ${title} in Ankerzug`);
        expect(contents[0].text).toContain(section);
        const workflow = {
          trainingsplanung: [
            'preview_macrocycle',
            'preview_mesocycles',
            'preview_training_schedule',
            'apply_planning_preview',
            'assignments.nextOffset',
            'willPersistExclusion',
            'Neustart',
          ],
          trainingseinheiten: [
            'phaseAssignment',
            'acceptSuggestedProfile',
            'confirmWithoutSlot',
            'confirmOverwrite',
            'export_training_session_pdf',
            'portrait',
            'landscape',
          ],
          belastungsplanung: ['plannedProfile', 'suggestedProfile', 'plannedArrows.partial'],
        };
        for (const field of workflow[name as keyof typeof workflow])
          expect(contents[0].text).toContain(field);
      }
    },
  );

  it.each([
    ['trainingseinheit', 'ankerzug-templates'],
    ['trainingsspiele', 'ankerzug-games'],
  ])('publishes the installed conversion instructions for %s', async (name, kind) => {
    const { prompts } = message(await rpc('prompts/list', {})).result;
    expect(prompts).toContainEqual(expect.objectContaining({ name }));
    const { resources } = message(await rpc('resources/list', {})).result;
    const { messages } = message(await rpc('prompts/get', { name })).result;
    for (const document of ['skill', 'format']) {
      const uri = `ankerzug://import/${name}/${document}`;
      expect(resources).toContainEqual(expect.objectContaining({ uri }));
      const { contents } = message(await rpc('resources/read', { uri })).result;
      expect(contents[0].text).toContain(kind);
      expect(messages).toContainEqual({
        role: 'user',
        content: { type: 'resource', resource: contents[0] },
      });
    }
  });

  it('queues a session package only with write access and a scoped filename', async () => {
    const requestImport = vi.fn();
    const args = { filename: 'plan.vorlagen.json', macrocycleId: 'cycle', sessionId: 'session' };
    const call = (mode: McpAccessMode, argumentsValue = args) =>
      rpc('tools/call', { name: 'import_training_session', arguments: argumentsValue }, mode, 1, {
        requestImport,
      });
    expect(message(await call('read')).result.isError).toBe(true);
    expect(
      message(await call('readWrite', { ...args, filename: '../plan.vorlagen.json' })).result
        .isError,
    ).toBe(true);
    expect(
      message(await call('readWrite', { ...args, filename: 'plan.docx' })).result.isError,
    ).toBe(true);
    expect(requestImport).not.toHaveBeenCalled();
    expect(message(await call('readWrite')).result.content[0].text).toContain('Review');
    expect(requestImport).toHaveBeenCalledExactlyOnceWith({ kind: 'session', ...args });
  });

  it('queues a games package only with write access and a scoped filename', async () => {
    const requestImport = vi.fn();
    const call = (mode: McpAccessMode, filename: string) =>
      rpc('tools/call', { name: 'import_training_games', arguments: { filename } }, mode, 1, {
        requestImport,
      });
    expect(message(await call('read', 'games.spiele.json')).result.isError).toBe(true);
    expect(message(await call('readWrite', 'folder/games.spiele.json')).result.isError).toBe(true);
    expect(message(await call('readWrite', 'plan.vorlagen.json')).result.isError).toBe(true);
    expect(requestImport).not.toHaveBeenCalled();
    expect(message(await call('readWrite', 'games.spiele.json')).result.content[0].text).toContain(
      'Review',
    );
    expect(requestImport).toHaveBeenCalledExactlyOnceWith({
      kind: 'games',
      filename: 'games.spiele.json',
    });
  });

  it('rejects unregistered resource URIs', async () => {
    const reply = message(await rpc('resources/read', { uri: 'ankerzug://domain/unknown' }));
    expect(reply.error).toEqual(expect.objectContaining({ code: expect.any(Number) }));
  });

  it('supports per-request discovery with the 2026-07-28 envelope', async () => {
    const revision = '2026-07-28';
    const response = await dispatchMcp(
      {
        id: 'ipc',
        mode: 'read',
        shareArcherNames: false,
        shareDiagnostics: false,
        headers: { ...headers, 'mcp-protocol-version': revision, 'mcp-method': 'server/discover' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'server/discover',
          params: {
            _meta: {
              'io.modelcontextprotocol/protocolVersion': revision,
              'io.modelcontextprotocol/clientCapabilities': {},
              'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
            },
          },
        }),
      },
      readers,
    );
    expect(message(response).result).toMatchObject({
      supportedVersions: expect.arrayContaining([revision]),
      instructions: expect.stringContaining('ankerzug://domain/trainingsplanung'),
    });
  });

  it('returns only the runtime version for parallel parameterless calls in both modes', async () => {
    const modes = ['read', 'readWrite'] as const;
    await Promise.all(
      modes.map(async (mode, id) => {
        const getVersion = vi.fn(async () => `7.12.${id}-test`);
        const reply = message(
          await rpc('tools/call', { name: 'get_version' }, mode, id, {
            ...readers,
            readAppVersion: getVersion,
          }),
        );
        expect(reply.id).toBe(id);
        expect(reply.result.content).toEqual([]);
        expect(reply.result.structuredContent).toEqual({ version: `7.12.${id}-test` });
        expect(getVersion).toHaveBeenCalledOnce();
      }),
    );
  });

  it('rejects unexpected arguments and calls to unregistered tools', async () => {
    const getVersion = vi.fn(readVersion);
    for (const input of [
      { name: 'get_version', arguments: { unexpected: true } },
      { name: 'echo' },
      { name: 'write_probe' },
    ]) {
      const reply = message(
        await rpc('tools/call', input, 'readWrite', 1, { readAppVersion: getVersion }),
      );
      expect(reply.result?.isError ?? Boolean(reply.error)).toBe(true);
    }
    expect(getVersion).not.toHaveBeenCalled();
  });

  it('enforces write permissions with an internal handler double', async () => {
    const write = vi.fn(async () => ({ content: [] }));
    expect(await runMcpTool('read', 'write', write)).toMatchObject({ isError: true });
    expect(write).not.toHaveBeenCalled();
    expect(await runMcpTool('readWrite', 'write', write)).toEqual({ content: [] });
    expect(write).toHaveBeenCalledOnce();
  });

  it('returns defined protocol errors for malformed requests', async () => {
    const result = await dispatchMcp(
      {
        id: 'ipc',
        mode: 'read',
        shareArcherNames: false,
        shareDiagnostics: false,
        headers,
        body: '{',
      },
      readers,
    );
    expect(result.status).toBe(400);
    expect(JSON.parse(result.body).error.code).toBe(-32700);
  });
});

describe('MCP saved planning queries', () => {
  async function call(
    name: string,
    args: object,
    mode: McpAccessMode = 'read',
    readSnapshot = readFixture,
    shareArcherNames = false,
    shareDiagnostics = false,
  ) {
    return message(
      await rpc(
        'tools/call',
        { name, arguments: args },
        mode,
        1,
        { readSnapshot },
        shareArcherNames,
      ),
    );
  }

  it.each(['read', 'readWrite'] as const)(
    'queries dates, session status and contents in %s mode',
    async (mode) => {
      const snapshot = await readFixture();
      const [cycle] = snapshot.workspace.cycles;
      const [session] = cycle.sessions;
      session.sessionType = 'ET';
      session.contents[0].content = 'Griffdruck am Bogengriff';
      cycle.sessions.push(
        { ...session, id: 'more-recent', date: '2026-10-04' },
        { ...session, id: 'moved-origin', date: '2026-10-05', status: 'moved' },
        { ...session, id: 'cancelled', date: '2026-10-06', status: 'cancelled' },
        {
          ...session,
          id: 'planned',
          date: '2026-10-07',
          status: 'planned',
          individuallyPlanned: true,
        },
      );
      const readSnapshot = vi.fn(async () => snapshot);
      const latest = await call(
        'list_training_sessions',
        {
          search: 'ELEMENTETRAINING bogengriff',
          status: 'completed',
          to: '2026-10-07',
          order: 'desc',
          limit: 1,
        },
        mode,
        readSnapshot,
        true,
      );
      expect(latest.result.structuredContent).toEqual({
        today: localDate(),
        total: 2,
        nextOffset: 1,
        items: [
          expect.objectContaining({
            id: 'more-recent',
            macrocycleId: cycle.id,
            status: 'completed',
            individuallyPlanned: false,
            sessionTypeLabel: 'Elementetraining',
            contents: [expect.objectContaining({ content: 'Griffdruck am Bogengriff' })],
          }),
        ],
      });
      expect(JSON.parse(latest.result.content[0].text)).toEqual(latest.result.structuredContent);
      expect(latest.result.structuredContent.items[0]).not.toHaveProperty('actualArrowCount');

      const range = { from: '2026-10-05', to: '2026-10-07' };
      const week = await call('list_training_sessions', range, mode, readSnapshot);
      expect(week.result.structuredContent.items).toMatchObject([
        { id: 'moved-origin', status: 'moved' },
        { id: 'cancelled', status: 'cancelled' },
        { id: 'planned', status: 'planned', individuallyPlanned: true },
      ]);
      const day = await call(
        'list_training_sessions',
        { from: range.to, to: range.to },
        mode,
        readSnapshot,
      );
      expect(day.result.structuredContent.items).toMatchObject([{ id: 'planned' }]);

      cycle.sessions.push({
        ...session,
        id: 'needs-planning',
        date: '2026-10-08',
        status: 'planned',
        individuallyPlanned: false,
      });
      const plannedQuery = { from: range.from, status: 'planned', limit: 1 };
      for (const [individuallyPlanned, id] of [
        [false, 'needs-planning'],
        [true, 'planned'],
      ] as const) {
        const filtered = await call(
          'list_training_sessions',
          { ...plannedQuery, individuallyPlanned },
          mode,
          readSnapshot,
        );
        expect(filtered.result.structuredContent).toMatchObject({
          total: 1,
          nextOffset: null,
          items: [{ id, individuallyPlanned }],
        });
      }
      expect(readSnapshot).toHaveBeenCalledTimes(5);
    },
  );

  it.each(['read', 'readWrite'] as const)(
    'lists and filters saved templates in %s mode while gating planning text',
    async (mode) => {
      const snapshot = await readFixture();
      const [template] = snapshot.workspace.templates;
      const [block] = template.contents;
      template.name = 'Vorlage für Käthe';
      template.description = 'Persönliche Planung';
      block.content = 'Bogengriff üben';
      block.category = 'PRIVATE';
      block.attachment = { id: 'pdf', filename: 'Käthe.pdf', bytes: [37] };
      snapshot.workspace.templates.push(
        { ...template, id: 'second', contents: [] },
        { ...template, id: 'custom-type', sessionType: 'PRIVATE', contents: [] },
      );
      const readSnapshot = async () => snapshot;
      const query = { sessionType: 'bat', limit: 1 };
      const restricted = await call('list_training_templates', query, mode, readSnapshot);
      expect(restricted.result.structuredContent).toEqual({
        today: localDate(),
        total: 2,
        nextOffset: 1,
        items: [
          {
            id: template.id,
            sessionType: 'BAT',
            sessionTypeLabel: 'Bewegungsablauftraining',
            leadingTrainingAreas: [],
            defaultDuration: 90,
            contents: [
              {
                id: block.id,
                startOffsetMinutes: block.startOffsetMinutes,
                durationMinutes: block.durationMinutes,
                plannedArrowCount: block.plannedArrowCount,
              },
            ],
          },
        ],
      });
      expect(JSON.parse(restricted.result.content[0].text)).toEqual(
        restricted.result.structuredContent,
      );
      const next = await call(
        'list_training_templates',
        { ...query, offset: restricted.result.structuredContent.nextOffset },
        mode,
        readSnapshot,
      );
      expect(next.result.structuredContent).toMatchObject({
        nextOffset: null,
        items: [{ id: 'second', contents: [] }],
      });
      const customQuery = { sessionType: 'PRIVATE' };
      const hidden = await call('list_training_templates', customQuery, mode, readSnapshot);
      expect(hidden.result.structuredContent.items).toEqual([]);
      const shared = await call('list_training_templates', query, mode, readSnapshot, true);
      expect(shared.result.structuredContent.items).toMatchObject([
        {
          name: template.name,
          description: template.description,
          contents: [{ category: block.category, content: block.content }],
        },
      ]);
      expect(shared.result.structuredContent.items[0].contents[0]).not.toHaveProperty('attachment');
      expect(shared.result.content[0].text).not.toContain('Käthe.pdf');
    },
  );

  it.each(['read', 'readWrite'] as const)(
    'lists and filters individual plans and tasks in %s mode while gating identifying text',
    async (mode) => {
      const snapshot = await readFixture();
      const [cycle] = snapshot.workspace.cycles;
      const name = 'Käthe Testname';
      const task = {
        id: 'dated-task',
        title: `Aufgabe für ${name}`,
        description: `Griffdruck für ${name}`,
        sessionType: 'ET',
        startDate: '2026-10-04',
        endDate: '2026-10-08',
        arrowCount: 42,
        status: 'started',
      } as const;
      cycle.individualPlans = [
        {
          id: 'archer-a',
          name,
          bowClass: 'Recurve',
          ageClass: 'master',
          tasks: [
            task,
            { ...task, id: 'end-only', startDate: null },
            { ...task, id: 'undated', startDate: null, endDate: null },
          ],
        },
        { id: 'archer-b', name: 'Testperson B', bowClass: '', ageClass: 'jugend', tasks: [] },
      ];
      // The copy-to-session action stores ordinary text, which can outlive an archer plan.
      const [session] = cycle.sessions;
      session.contents[0].content = `${name}\n${task.title}\n${task.description}`;
      session.notes = 'Ehemaliger Schütze';
      const readSnapshot = async () => snapshot;
      const plansQuery = { macrocycleId: cycle.id, limit: 1 };
      const plans = await call('list_individual_training_plans', plansQuery, mode, readSnapshot);
      expect(plans.result.structuredContent).toEqual({
        today: localDate(),
        total: 2,
        nextOffset: 1,
        items: [
          { macrocycleId: cycle.id, archerPlanId: 'archer-a', ageClass: 'master', taskCount: 3 },
        ],
      });
      expect(plans.result.content[0].text).not.toContain(name);
      const next = await call(
        'list_individual_training_plans',
        { ...plansQuery, offset: 1 },
        mode,
        readSnapshot,
        true,
      );
      expect(next.result.structuredContent.items).toMatchObject([
        { archerPlanId: 'archer-b', name: 'Testperson B' },
      ]);

      const query = {
        archerPlanId: 'archer-a',
        status: 'started',
        from: '2026-10-08',
        to: '2026-10-08',
      };
      const tasks = await call('list_individual_training_tasks', query, mode, readSnapshot);
      expect(tasks.result.structuredContent).toMatchObject({
        total: 2,
        items: [
          { id: 'dated-task', archerPlanId: 'archer-a', status: 'started', plannedArrowCount: 42 },
          { id: 'end-only', startDate: null, endDate: '2026-10-08' },
        ],
      });
      expect(tasks.result.structuredContent.items[0]).not.toHaveProperty('title');
      expect(tasks.result.structuredContent.items[0]).not.toHaveProperty('description');
      expect(tasks.result.content[0].text).not.toContain(name);
      const shared = await call(
        'list_individual_training_tasks',
        { archerPlanId: 'archer-a' },
        mode,
        readSnapshot,
        true,
      );
      expect(shared.result.structuredContent.items).toMatchObject([
        { id: task.id, title: task.title, description: task.description },
        { id: 'end-only' },
        { id: 'undated' },
      ]);
      const named = await call(
        'list_individual_training_plans',
        plansQuery,
        mode,
        readSnapshot,
        true,
      );
      expect(named.result.structuredContent.items).toMatchObject([{ name, bowClass: 'Recurve' }]);

      const sessions = await call('list_training_sessions', {}, mode, readSnapshot);
      expect(JSON.stringify(sessions.result)).not.toContain(name);
      expect(JSON.stringify(sessions.result)).not.toContain(session.notes);
      expect(sessions.result.structuredContent.items[0].contents[0]).not.toHaveProperty('content');
      const search = await call('list_training_sessions', { search: name }, mode, readSnapshot);
      expect(search.result.isError).toBe(true);

      delete cycle.individualPlans;
      for (const tool of ['list_individual_training_plans', 'list_individual_training_tasks']) {
        const empty = await call(tool, {}, mode, readSnapshot);
        expect(empty.result.structuredContent).toMatchObject({ total: 0, items: [] });
      }
    },
  );

  it('rejects a name-sharing override in tool arguments', async () => {
    const readSnapshot = vi.fn(readFixture);
    const reply = await call(
      'list_individual_training_plans',
      { shareArcherNames: true },
      'read',
      readSnapshot,
    );
    expect(reply.result?.isError ?? Boolean(reply.error)).toBe(true);
    expect(readSnapshot).not.toHaveBeenCalled();
  });

  it('finds overlapping cycles, VP2 and school holidays, plus the next A competition', async () => {
    const cycle = { macrocycleId: 'cycle-fixture' };
    const macrocycles = await call('list_macrocycles', { from: '2026-12-27', to: '2026-12-27' });
    expect(macrocycles.result.structuredContent.items).toMatchObject([
      { id: 'cycle-fixture', endDate: '2026-12-27', mainCompetitionId: 'migrated-main-0' },
    ]);
    const phases = await call('list_mesocycles', {
      ...cycle,
      phaseType: 'vp2',
      from: '2026-12-06',
    });
    expect(phases.result.structuredContent.items).toMatchObject([
      { ...cycle, type: 'VP2', endDate: '2026-12-06' },
    ]);
    const periods = await call('list_special_periods', {
      ...cycle,
      type: 'school',
      from: '2026-10-25',
    });
    expect(periods.result.structuredContent.items).toMatchObject([
      {
        ...cycle,
        type: 'school',
        startDate: '2026-10-12',
        endDate: '2026-10-25',
        trainingPolicy: 'suspended',
      },
    ]);
    const competitions = await call('list_competitions', {
      priority: 'A',
      from: '2026-12-07',
      limit: 1,
    });
    expect(competitions.result.structuredContent.items).toMatchObject([
      {
        ...cycle,
        id: 'competition-second',
        priority: 'A',
        date: '2026-12-20',
        isMainCompetition: false,
      },
    ]);
    const noMatches = await call('list_training_sessions', { macrocycleId: 'unknown' });
    expect(noMatches.result.structuredContent).toMatchObject({
      items: [],
      total: 0,
      nextOffset: null,
    });
    const page = await call('list_competitions', { offset: 1, limit: 1 });
    expect(page.result.structuredContent).toMatchObject({
      items: [{ id: 'competition-second' }],
      total: 2,
      nextOffset: null,
    });
  });

  it('rejects invalid filters before storage access and reports load failures as tool errors', async () => {
    const readSnapshot = vi.fn(async () => {
      throw new Error('private storage detail');
    });
    for (const args of [
      { from: '2026-02-29' },
      { from: '0000-01-01' },
      { from: '2026-09-01', to: '2026-08-31' },
      { status: 'confirmed' },
      { unexpected: true },
    ]) {
      const reply = await call('list_training_sessions', args, 'read', readSnapshot);
      expect(reply.result?.isError ?? Boolean(reply.error)).toBe(true);
    }
    expect(readSnapshot).not.toHaveBeenCalled();
    const reply = await call('list_training_sessions', {}, 'read', readSnapshot);
    expect(reply.result).toMatchObject({
      isError: true,
      content: [
        { type: 'text', text: 'Der gespeicherte Ankerzug-Plan konnte nicht geladen werden.' },
      ],
    });
    expect(readSnapshot).toHaveBeenCalledOnce();
  });
});
