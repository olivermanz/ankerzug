import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataAccessService } from './data-access.service';
import { PlannerService } from './planner.service';
import { manualSessionDraft, newCycle, newContent } from './planning';
import compatibilityBackup from '../../fixtures/workspace-v2.json';
import { newGame, workspaceBlocks } from './games/games';
import { timelinePreview } from './timeline';
import { Backup, SaveInput, Snapshot } from './models';
import type { SessionPlan } from './session-planning';
const valid = () => {
  const c = newCycle();
  c.name = 'Saison';
  c.competitions[0].name = 'Wettkampf';
  return c;
};
describe('serialized autosave', () => {
  let service: PlannerService;
  let access: {
    load: ReturnType<typeof vi.fn>;
    save: ReturnType<typeof vi.fn>;
    backup: ReturnType<typeof vi.fn>;
    exportSessionPdf: ReturnType<typeof vi.fn>;
  };
  beforeEach(async () => {
    vi.useFakeTimers();
    access = {
      load: vi
        .fn()
        .mockResolvedValue({ revision: 1, workspace: { cycles: [valid()], templates: [] } }),
      save: vi.fn().mockImplementation(async (input: SaveInput) => ({
        revision: input.expectedRevision + 1,
        workspace: input.workspace,
      })),
      backup: vi.fn().mockResolvedValue('backup.json'),
      exportSessionPdf: vi.fn().mockResolvedValue(undefined),
    };
    TestBed.configureTestingModule({
      providers: [{ provide: DataAccessService, useValue: access }],
    });
    service = TestBed.inject(PlannerService);
    await service.load();
  });
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('checks revision and cancellation after settling desktop edits, before saving a detached planning proposal', async () => {
    const cycle = service.workspace().cycles[0];
    const proposal = {
      cycle: { ...structuredClone(cycle), name: 'Verbindlicher Entwurf' },
      create: false,
    };
    const authorize = vi.fn();
    const abort = new AbortController();
    cycle.name = 'Desktop-Änderung';
    service.changed();
    await expect(
      service.savePlanningCandidate(proposal, 1, abort.signal, authorize),
    ).rejects.toThrow('geändert');
    expect(access.save).toHaveBeenCalledTimes(1);
    expect(access.save.mock.lastCall![0].workspace.cycles[0].name).toBe('Desktop-Änderung');
    abort.abort();
    await expect(
      service.savePlanningCandidate(proposal, 2, abort.signal, authorize),
    ).rejects.toThrow();
    expect(access.save).toHaveBeenCalledTimes(1);
    expect(authorize).not.toHaveBeenCalled();
  });

  it('publishes the accepted fields while retaining object identity, replaced desktop workspace and legacy references', async () => {
    service.workspace.set(structuredClone((compatibilityBackup as Backup).workspace));
    const [cycle] = service.workspace().cycles;
    const firstSession = cycle.sessions[0];
    const proposal = {
      cycle: { ...structuredClone(cycle), name: 'Verbindlicher Entwurf' },
      create: false,
    };
    let finish!: () => void;
    let writing!: () => void;
    const writeStarted = new Promise<void>((resolve) => (writing = resolve));
    access.save.mockImplementationOnce(
      (input: SaveInput) =>
        new Promise<Snapshot>((resolve) => {
          finish = () => resolve({ revision: 2, workspace: input.workspace });
          writing();
        }),
    );
    const signal = new AbortController().signal;
    const applying = service.savePlanningCandidate(proposal, 1, signal, () => undefined);
    await writeStarted;
    expect(cycle.name).not.toBe(proposal.cycle.name);
    const unrelated = valid();
    service.workspace.set({ ...service.workspace(), cycles: [cycle, unrelated] });
    service.changed();
    finish();
    await expect(applying).resolves.toBe(2);
    await service.settled();
    expect(service.revision).toBe(3);
    expect(service.workspace().cycles).toEqual([proposal.cycle, unrelated]);
    expect(service.workspace().cycles[0]).toBe(cycle);
    expect(service.workspace().cycles[0].sessions[0]).toBe(firstSession);
    expect(access.save.mock.calls[0][0].workspace.cycles).toEqual([proposal.cycle]);
    expect(access.save.mock.calls[1][0].workspace.cycles).toEqual([proposal.cycle, unrelated]);
  });

  it('never sends a rejected planning candidate through unrelated desktop autosave', async () => {
    const [cycle] = service.workspace().cycles;
    const proposal = {
      cycle: { ...structuredClone(cycle), name: 'Nicht gespeichert' },
      create: false,
    };
    let reject!: () => void;
    let writing!: () => void;
    const writeStarted = new Promise<void>((resolve) => (writing = resolve));
    access.save.mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = () => fail({ code: 'storage', message: 'A private database path' });
          writing();
        }),
    );
    const applying = service.savePlanningCandidate(
      proposal,
      1,
      new AbortController().signal,
      () => undefined,
    );
    await writeStarted;
    cycle.competitions[0].name = 'Desktop-Wettkampf';
    service.changed();
    reject();
    await expect(applying).rejects.toThrow('konnte nicht gespeichert werden');
    await service.settled();
    expect(service.revision).toBe(2);
    expect(access.save.mock.calls[1][0].workspace.cycles[0]).toMatchObject({
      name: cycle.name,
      competitions: [{ name: 'Desktop-Wettkampf' }],
    });
    expect(cycle.name).not.toBe(proposal.cycle.name);
  });

  it('retains individual tasks added from MCP and the desktop during the same save', async () => {
    const [cycle] = service.workspace().cycles;
    const profile = {
      id: 'archer',
      name: 'Klaus',
      bowClass: 'Blankbogen',
      ageClass: 'schuetze',
    } as const;
    service.saveIndividualTrainingProfile(cycle.id, profile);
    await service.settled();
    const plan = cycle.individualPlans![0];
    const task = {
      id: 'mcp-task',
      title: 'Bogengriff',
      sessionType: 'ET',
      description: '',
      startDate: null,
      endDate: null,
      arrowCount: 18,
      status: 'open',
    } as const;
    const desktopTask = { ...task, id: 'desktop-task', title: 'Anker' };
    let finish!: () => void;
    let writing!: () => void;
    const writeStarted = new Promise<void>((resolve) => (writing = resolve));
    access.save.mockImplementationOnce(
      (input: SaveInput) =>
        new Promise<Snapshot>((resolve) => {
          finish = () => resolve({ revision: 3, workspace: input.workspace });
          writing();
        }),
    );
    const applying = service.savePlanningCandidate(
      { cycle: { ...cycle, individualPlans: [{ ...plan, tasks: [task] }] }, create: false },
      2,
      new AbortController().signal,
      () => undefined,
    );
    await writeStarted;
    service.saveIndividualTrainingTask(cycle.id, plan.id, desktopTask);
    finish();
    await expect(applying).resolves.toBe(3);
    await service.settled();
    expect(cycle.individualPlans![0]).toBe(plan);
    expect(plan.tasks).toEqual([desktopTask, task]);
    expect(access.save.mock.lastCall![0].workspace.cycles[0].individualPlans[0].tasks).toEqual([
      desktopTask,
      task,
    ]);
  });

  it('only accepts one of two detached planning candidates at the same revision', async () => {
    const [cycle] = service.workspace().cycles;
    const accept = (name: string) =>
      service.savePlanningCandidate(
        { cycle: { ...structuredClone(cycle), name }, create: false },
        1,
        new AbortController().signal,
        () => undefined,
      );
    const [first, second] = await Promise.allSettled([accept('Bestätigt'), accept('Veraltet')]);
    expect(first).toEqual({ status: 'fulfilled', value: 2 });
    expect(second).toMatchObject({
      status: 'rejected',
      reason: { message: expect.stringContaining('geändert') },
    });
    expect(cycle.name).toBe('Bestätigt');
    expect(access.save).toHaveBeenCalledTimes(1);
  });
  it('only writes new referenced content PDFs, retries failed saves and reads persisted bytes on demand', async () => {
    const workspace = structuredClone((compatibilityBackup as Backup).workspace);
    service.workspace.set(workspace);
    const [content] = workspace.templates[0].contents;
    service.setContentAttachment(content, { filename: 'old.pdf', bytes: [1] });
    service.setContentAttachment(content, { filename: 'new.pdf', bytes: [2] });
    service.changed();
    const attachment = { ...content.attachment! };
    expect(await service.contentAttachmentBytes(content)).toEqual([2]);
    access.save.mockRejectedValueOnce(new Error('Storage unavailable'));
    await service.flush();
    expect(service.status()).toBe('failed');
    await service.flush();
    expect(access.save.mock.calls[1][0]).toEqual(access.save.mock.calls[0][0]);
    expect(access.save.mock.calls[1][0].attachments).toEqual([{ id: attachment.id, bytes: [2] }]);
    expect(attachment).not.toHaveProperty('bytes');
    const read = vi.fn().mockResolvedValue([{ id: attachment.id, bytes: [2] }]);
    Object.assign(access, { readGameAttachments: read });
    service.changed();
    await service.settled();
    expect(access.save.mock.lastCall![0].attachments).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    expect(await service.contentAttachmentBytes(content)).toEqual([2]);
    expect(read).toHaveBeenCalledWith([attachment.id]);
    service.setContentAttachment(content, null);
    expect(content.attachment).toBeUndefined();
  });

  it('rejects conflicting copies of an attachment before package preview', async () => {
    const template = structuredClone((compatibilityBackup as Backup).workspace.templates[0]);
    const block = template.contents[0];
    block.attachment = { id: 'shared', filename: 'shared.pdf', bytes: [1] };
    template.contents.push({
      ...block,
      id: 'other',
      attachment: { ...block.attachment, bytes: [2] },
    });
    Object.assign(access, {
      readTemplatePackage: vi.fn().mockResolvedValue({ templates: [template] }),
    });
    const before = structuredClone(service.workspace());
    await expect(service.previewTemplateImport()).rejects.toThrow('Widersprüchliche Daten');
    expect(service.workspace()).toEqual(before);
    expect(access.save).not.toHaveBeenCalled();
  });

  it('keeps unsaved template PDF selections outside unrelated saves until the draft is created', async () => {
    const template = structuredClone((compatibilityBackup as Backup).workspace.templates[0]);
    const content = template.contents[0];
    service.setContentAttachment(content, { filename: 'draft.pdf', bytes: [3] });
    service.changed();
    await service.settled();
    expect(access.save.mock.lastCall![0].attachments).toEqual([]);
    expect(await service.contentAttachmentBytes(content)).toEqual([3]);
    service.createTemplate(template);
    await service.settled();
    expect(access.save.mock.lastCall![0].attachments).toEqual([
      { id: content.attachment!.id, bytes: [3] },
    ]);
  });

  it('saves a session plan atomically and guards stale, unconfirmed and failed overwrites', async () => {
    const cycle = service.workspace().cycles[0];
    const signal = new AbortController().signal;
    const plan: SessionPlan = {
      macrocycleId: cycle.id,
      expectedRevision: 1,
      date: cycle.startDate,
      startTime: '19:00',
      target: { kind: 'manual', confirmWithoutSlot: true },
      name: 'Technik',
      sessionType: 'ET',
      plannedDuration: 60,
      blocks: [
        { durationMinutes: 30, content: 'Schussablauf' },
        { category: 'Pause', durationMinutes: 5, content: 'Pause' },
        { durationMinutes: 25, content: 'Wiederholung' },
      ],
    };
    const session = await service.saveSessionPlan(plan, signal);
    expect(session.contents.map(({ startOffsetMinutes }) => startOffsetMinutes)).toEqual([
      0, 30, 35,
    ]);
    expect(access.save).toHaveBeenCalledTimes(1);
    expect(access.save.mock.lastCall![0].workspace.cycles[0].sessions).toEqual([session]);
    await expect(service.saveSessionPlan(plan, signal)).rejects.toThrow('erneut prüfen');

    const update: SessionPlan = {
      ...plan,
      expectedRevision: 2,
      name: 'Neuer Plan',
      target: { kind: 'existing', sessionId: session.id },
    };
    await expect(service.saveSessionPlan(update, signal)).rejects.toThrow('Überschreiben');
    update.target = { kind: 'existing', sessionId: session.id, confirmOverwrite: true };
    access.save.mockRejectedValueOnce(new Error('Storage unavailable'));
    await expect(service.saveSessionPlan(update, signal)).rejects.toThrow(
      'konnte nicht gespeichert werden',
    );
    expect(cycle.sessions).toEqual([session]);

    const updated = await service.saveSessionPlan(update, signal);
    expect(updated).toMatchObject({
      id: session.id,
      startTime: session.startTime,
      status: 'planned',
      name: 'Neuer Plan',
    });
    expect(cycle.sessions).toEqual([updated]);
  });

  it('keeps manual schedules independent from slot generation and historical exclusions', async () => {
    const cycle = service.workspace().cycles[0];
    service.addSlot(cycle);
    service.addPhase(cycle);
    const occurrence = service.preview(cycle)[0];
    const draft = {
      name: 'Zusatztraining',
      date: occurrence.date,
      startTime: occurrence.startTime,
      plannedDuration: 75,
      sessionType: 'ET' as const,
    };
    expect(manualSessionDraft(cycle, cycle.endDate).date).toBe(cycle.endDate);
    expect(manualSessionDraft(cycle, '2030-01-01').date).toBe(cycle.startDate);
    const manual = await service.addManualSession(cycle, draft);
    expect(manual.mesoCycleId).toBe(cycle.mesocycles[0].id);

    service.addPhase(cycle);
    const overlapping = await service.addManualSession(cycle, draft);
    expect(overlapping.mesoCycleId).toBeNull();
    service.removeSession(cycle, overlapping);
    expect(cycle.exclusions).toEqual([]);

    service.generate(
      cycle,
      service.preview(cycle).filter((row) => row.key === occurrence.key),
    );
    const generated = cycle.sessions.find((session) => session.occurrenceKey === occurrence.key)!;
    expect(cycle.sessions).toHaveLength(2);
    expect(generated.startTime).toBe(manual.startTime);
    const regeneration = service.regenerationPreview(cycle);
    expect(regeneration.rows.find((row) => row.key === manual.occurrenceKey)?.choice).toBe('keep');
    service.regenerate(cycle, regeneration);
    expect(cycle.sessions.find((session) => session.id === manual.id)).toEqual(manual);

    service.removeSlot(cycle, cycle.slots[0].id, false);
    const detached = cycle.sessions.find((session) => session.id === generated.id)!;
    expect(detached.sourceTrainingSlotId).toBeNull();
    service.removeSession(cycle, detached);
    service.removeSession(cycle, manual);
    await service.settled();
    expect(cycle.exclusions).toEqual([occurrence.key]);
    expect(access.save.mock.lastCall![0].workspace.cycles[0].exclusions).toEqual([occurrence.key]);
  });

  it('deletes games and all references atomically while preserving older planning data', async () => {
    const workspace = structuredClone((compatibilityBackup as Backup).workspace);
    const removed = newGame(),
      retained = newGame();
    removed.name = 'Entfernen';
    removed.description = 'Regeln';
    retained.name = 'Behalten';
    retained.description = 'Regeln';
    service.workspace.set(workspace);
    service.createGame(removed);
    service.createGame(retained);
    const blocks = workspaceBlocks(workspace);
    expect(blocks.length).toBeGreaterThan(1);
    for (const block of blocks) {
      block.category = 'Spiel';
      block.gameId = removed.id;
    }
    blocks[0].gameId = retained.id;
    const session = workspace.cycles[0].sessions[0];
    session.generationBaseline = {
      ...structuredClone(session),
      contents: structuredClone(session.contents),
    };
    const expected = structuredClone(workspace);
    expected.games = [structuredClone(retained)];
    for (const block of workspaceBlocks(expected))
      if (block.gameId === removed.id) block.gameId = null;
    access.save.mockClear();
    service.deleteGames([removed.id]);
    await service.settled();
    expect(access.save).toHaveBeenCalledTimes(1);
    expect(access.save.mock.calls[0][0].workspace).toEqual(expected);
    expect(service.workspace()).toEqual(expected);
    service.deleteGames([]);
    service.deleteGames(['missing']);
    await service.settled();
    expect(access.save).toHaveBeenCalledTimes(1);
  });

  it('loads a new workspace without seeding templates or triggering autosave', async () => {
    access.load.mockResolvedValueOnce({
      revision: 0,
      workspace: { cycles: [], templates: [] },
    });
    await service.load();
    expect(service.workspace().templates).toEqual([]);
    expect(service.ready()).toBe(true);
    expect(service.status()).toBe('saved');
    await vi.advanceTimersByTimeAsync(1000);
    expect(access.save).not.toHaveBeenCalled();
  });

  it('saves a timeline transformation as one aggregate, preserves session objects, and retains failed edits for retry', async () => {
    const cycle = service.workspace().cycles[0];
    service.addPhase(cycle);
    service.addSlot(cycle);
    service.generate(cycle, service.preview(cycle));
    cycle.goals.push({
      id: 'legacy-goal',
      scope: 'macrocycle',
      reference: cycle.id,
      description: 'Stored training goal',
      category: 'SCHIESSTECHNIK',
      targetValue: null,
      unit: '',
      status: 'open',
    });
    cycle.goals[0].scope = 'mesocycle';
    cycle.goals[0].reference = cycle.mesocycles[0].id;
    await service.flush();
    const original = structuredClone(cycle);
    const session = cycle.sessions[0];
    const preview = timelinePreview(cycle, {
      kind: 'split',
      phaseId: cycle.mesocycles[0].id,
      date: '2026-10-05',
    });
    service.applyTimeline(cycle, preview);
    expect(cycle.sessions[0]).toBe(session);
    expect(() => service.applyTimeline(cycle, preview)).toThrow('geändert');
    access.save.mockRejectedValueOnce({ code: 'storage', message: 'Disk full' });
    await service.flush();
    expect(service.status()).toBe('failed');
    expect(cycle.mesocycles).toHaveLength(2);
    expect(original.mesocycles).toHaveLength(1);
    await service.flush();
    expect(service.status()).toBe('saved');
    const saved = structuredClone(access.save.mock.calls.at(-1)![0].workspace);
    expect(saved.cycles[0]).toEqual(cycle);
    access.load.mockResolvedValueOnce({ revision: service.revision, workspace: saved });
    await service.load();
    expect(service.workspace().cycles[0]).toEqual(cycle);
  });
  it('opens a saved snapshot in the viewer and blocks export after autosave failure', async () => {
    const cycle = service.workspace().cycles[0];
    service.addSlot(cycle);
    service.generate(cycle, service.preview(cycle));
    const session = cycle.sessions[0];
    session.name = 'Überprüfung';
    service.sessionChanged(session);
    const before = structuredClone(cycle);
    expect(await service.exportSessionPdf(cycle, session)).toBeUndefined();
    expect(service.status()).toBe('saved');
    expect(access.exportSessionPdf).toHaveBeenCalledWith(
      expect.stringContaining('Überprüfung.pdf'),
      expect.any(Array),
    );
    const bytes = access.exportSessionPdf.mock.calls[0][1] as number[];
    expect(String.fromCharCode(...bytes.slice(0, 5))).toBe('%PDF-');
    expect(cycle).toEqual(before);
    session.name = 'Letzte Änderung';
    service.sessionChanged(session);
    access.save.mockRejectedValueOnce({ code: 'storage', message: 'Speicherfehler' });
    await expect(service.exportSessionPdf(cycle, session)).rejects.toThrow('Speicherfehler');
    expect(access.exportSessionPdf).toHaveBeenCalledTimes(1);
  });
  it('retains newer edits while an older request is in flight', async () => {
    let resolve!: (s: Snapshot) => void;
    access.save.mockImplementationOnce(
      () =>
        new Promise<Snapshot>((r) => {
          resolve = r;
        }),
    );
    service.workspace().cycles[0].name = 'First';
    service.changed();
    const pending = service.flush();
    service.workspace().cycles[0].name = 'Newest';
    service.changed();
    expect(access.save.mock.calls[0][0].workspace.cycles[0].name).toBe('First');
    resolve({ revision: 2, workspace: access.save.mock.calls[0][0].workspace });
    await pending;
    expect(access.save).toHaveBeenCalledTimes(2);
    expect(access.save.mock.calls[1][0].expectedRevision).toBe(2);
    expect(service.workspace().cycles[0].name).toBe('Newest');
    expect(service.status()).toBe('saved');
  });

  it('recalculates consecutive session and template blocks after edits, moves, removal and reload', async () => {
    const cycle = service.workspace().cycles[0];
    service.addSlot(cycle);
    service.generate(cycle, service.preview(cycle));
    const session = cycle.sessions[0];
    session.contents = [
      newContent(20, 30, 'Technik'),
      newContent(90, 10, 'Pause'),
      newContent(5, 20, 'Scoring'),
    ];
    session.contents[1].category = 'Pause';
    session.contents[1].areas = [];
    const template = structuredClone((compatibilityBackup as Backup).workspace.templates[0]);
    template.contents = session.contents.map((b) => ({
      ...structuredClone(b),
      id: crypto.randomUUID(),
    }));
    service.workspace().templates = [template];
    service.sessionChanged(session, true);
    expect(session.contents.map((b) => b.startOffsetMinutes)).toEqual([0, 30, 40]);
    expect(template.contents.map((b) => b.startOffsetMinutes)).toEqual([0, 30, 40]);
    session.contents[0].durationMinutes = 45;
    service.sessionChanged(session, true);
    expect(session.contents.map((b) => b.startOffsetMinutes)).toEqual([0, 45, 55]);
    service.moveContents(session, 2, -1);
    expect(session.contents.map((b) => b.startOffsetMinutes)).toEqual([0, 45, 65]);
    service.removeContent(session, 0);
    expect(session.contents.map((b) => b.startOffsetMinutes)).toEqual([0, 20]);
    service.addContent(session);
    expect(session.contents.map((b) => b.startOffsetMinutes)).toEqual([0, 20, 30]);
    template.contents[0].durationMinutes = 15;
    service.changed();
    expect(template.contents.map((b) => b.startOffsetMinutes)).toEqual([0, 15, 25]);
    service.moveContents(template, 1, -1);
    expect(template.contents.map((b) => b.startOffsetMinutes)).toEqual([0, 10, 25]);
    service.removeTemplateContent(template, 0);
    service.addTemplateContent(template);
    expect(template.contents.map((b) => b.startOffsetMinutes)).toEqual([0, 15, 35]);
    await service.flush();
    const stored = structuredClone(access.save.mock.calls.at(-1)![0].workspace);
    expect(stored.cycles[0].sessions[0].contents[1].category).toBe('Pause');
    stored.cycles[0].sessions[0].contents[0].startOffsetMinutes = 99;
    stored.templates[0].contents[1].startOffsetMinutes = 99;
    access.load.mockResolvedValue({ revision: service.revision, workspace: stored });
    await service.load();
    expect(
      service.workspace().cycles[0].sessions[0].contents.map((b) => b.startOffsetMinutes),
    ).toEqual([0, 20, 30]);
    expect(service.workspace().templates[0].contents.map((b) => b.startOffsetMinutes)).toEqual([
      0, 15, 35,
    ]);
  });

  it('preserves newer competition and observation edits during an in-flight aggregate save', async () => {
    const c = service.workspace().cycles[0];
    service.addPhase(c);
    service.addSlot(c);
    service.generate(c, service.preview(c));
    const s = c.sessions[0];
    let resolve!: (value: Snapshot) => void;
    access.save.mockImplementationOnce(() => new Promise<Snapshot>((r) => (resolve = r)));
    s.plannedArrowCount = 180;
    service.sessionChanged(s);
    const pending = service.flush();
    s.actualArrowCount = 150;
    s.actualDuration = 100;
    s.status = 'completed';
    service.sessionChanged(s);
    service.addCompetition(c);
    resolve({ revision: 2, workspace: access.save.mock.calls[0][0].workspace });
    await pending;
    expect(access.save).toHaveBeenCalledTimes(2);
    expect(access.save.mock.calls[1][0].workspace.cycles[0].sessions[0].actualArrowCount).toBe(150);
    expect(service.workspace().cycles[0].competitions).toHaveLength(2);
    expect(s.originalPlan?.arrows).toBe(180);
    expect(service.status()).toBe('saved');
  });
  it('retains failed input and supports explicit retry without reporting saved', async () => {
    access.save.mockRejectedValueOnce({ code: 'storage', message: 'Disk full' });
    service.workspace().cycles[0].name = 'Kept';
    service.changed();
    await service.flush();
    expect(service.status()).toBe('failed');
    expect(service.workspace().cycles[0].name).toBe('Kept');
    expect(service.revision).toBe(1);
    await service.flush();
    expect(service.status()).toBe('saved');
  });
  it('does not persist malformed edits and does not export a stale backup', async () => {
    service.workspace().cycles[0].name = '';
    service.changed();
    await expect(service.backup()).rejects.toThrow();
    expect(service.status()).toBe('invalid');
    expect(access.save).not.toHaveBeenCalled();
    expect(access.backup).not.toHaveBeenCalled();
  });
  it('returns native backup cancellation after pending autosave settles', async () => {
    service.workspace().cycles[0].name = 'Gespeicherte Saison';
    service.changed();
    access.backup.mockResolvedValueOnce(null);
    await expect(service.backup()).resolves.toBeNull();
    expect(access.save).toHaveBeenCalledTimes(1);
    expect(access.backup).toHaveBeenCalledTimes(1);
  });
  it('saves a regeneration aggregate once and retains its intended changes on failed persistence', async () => {
    const cycle = service.workspace().cycles[0];
    service.addSlot(cycle);
    service.generate(cycle, service.preview(cycle));
    await service.flush();
    access.save.mockClear();
    cycle.slots[0].startTime = '20:00';
    const preview = service.regenerationPreview(cycle);
    const identities = cycle.sessions.map((s) => s.id);
    service.regenerate(cycle, preview);
    access.save.mockRejectedValueOnce({ code: 'storage', message: 'Disk full' });
    await service.flush();
    expect(service.status()).toBe('failed');
    expect(cycle.sessions.every((s) => s.startTime === '20:00')).toBe(true);
    expect(access.save).toHaveBeenCalledTimes(1);
    const attempted = structuredClone(access.save.mock.calls[0][0]);
    await service.flush();
    expect(service.status()).toBe('saved');
    expect(access.save.mock.calls[1][0]).toEqual(attempted);
    expect(cycle.sessions.map((s) => s.id)).toEqual(identities);
    const saved = access.save.mock.calls[1][0].workspace;
    access.load.mockResolvedValue({ revision: service.revision, workspace: saved });
    await service.load();
    expect(service.workspace().cycles[0].sessions).toEqual(cycle.sessions);
  });
});

describe('aggregate deletion and template target policies', () => {
  let service: PlannerService;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [{ provide: DataAccessService, useValue: {} }] });
    service = TestBed.inject(PlannerService);
  });
  afterEach(() => TestBed.resetTestingModule());
  it('phase deletion retains sessions and clears only that phase reference', () => {
    const c = valid();
    service.addPhase(c);
    service.addSlot(c);
    service.generate(c, service.preview(c));
    const count = c.sessions.length;
    service.removePhase(c, c.mesocycles[0]);
    expect(c.sessions).toHaveLength(count);
    expect(c.sessions.every((s) => s.mesoCycleId === null)).toBe(true);
  });
  it('slot deletion optionally removes only untouched sessions and preserves edited origins', () => {
    const c = valid();
    service.addSlot(c);
    const slot = c.slots[0];
    service.generate(c, service.preview(c));
    const edited = c.sessions[0];
    edited.manuallyModified = true;
    service.removeSlot(c, slot.id, true);
    expect(c.sessions).toEqual([edited]);
    expect(edited.sourceTrainingSlotId).toBeNull();
    expect(edited.occurrenceKey).toContain(slot.id);
    const other = valid();
    service.addSlot(other);
    service.generate(other, service.preview(other));
    const count = other.sessions.length;
    service.removeSlot(other, other.slots[0].id, false);
    expect(other.sessions).toHaveLength(count);
    expect(other.sessions.every((s) => s.sourceTrainingSlotId === null)).toBe(true);
  });
  it('all template scopes distinguish unplanned defaults and preserve untargeted sessions', () => {
    const c = valid();
    service.addPhase(c);
    service.addSlot(c);
    service.generate(c, service.preview(c));
    const first = c.sessions[0];
    first.individuallyPlanned = true;
    expect(service.templateTargets(c, 'selected', '', new Set([first.id]))).toEqual([first]);
    expect(service.templateTargets(c, 'slot', c.slots[0].id, new Set())).toHaveLength(
      c.sessions.length,
    );
    expect(service.templateTargets(c, 'mesocycle', c.mesocycles[0].id, new Set())).toHaveLength(
      c.sessions.length,
    );
    expect(service.templateTargets(c, 'unplanned', c.mesocycles[0].id, new Set())).toHaveLength(
      c.sessions.length - 1,
    );
  });
});

describe('revised use cases preserve trainer decisions', () => {
  let service: PlannerService;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [{ provide: DataAccessService, useValue: {} }] });
    service = TestBed.inject(PlannerService);
  });
  afterEach(() => TestBed.resetTestingModule());
  it('requires deliberate phase replacement and retains manual references, identities, contents and observations', () => {
    const c = valid();
    service.acceptPhases(c, service.proposal(c));
    service.addSlot(c);
    service.generate(c, service.preview(c));
    const s = c.sessions[0];
    s.manuallyModified = true;
    s.actualDuration = 100;
    s.actualArrowCount = 150;
    s.status = 'completed';
    c.goals.push({
      id: 'legacy-goal',
      scope: 'macrocycle',
      reference: c.id,
      description: 'Stored training goal',
      category: 'SCHIESSTECHNIK',
      targetValue: null,
      unit: '',
      status: 'open',
    });
    const goal = c.goals[0];
    goal.scope = 'mesocycle';
    goal.reference = c.mesocycles[0].id;
    const previous = structuredClone(s);
    const phases = service.proposal(c);
    expect(() => service.acceptPhases(c, phases)).toThrow('Bestätigung');
    const preview = service.phaseAssignmentPreview(c, phases);
    expect(preview.retained.map((m) => m.id)).toContain(s.mesoCycleId);
    service.acceptPhases(c, phases, true);
    expect(s).toEqual(previous);
    expect(c.goals[0].reference).toBe(previous.mesoCycleId);
  });
  it('rejects deleting the main competition and clears a removed secondary target without losing a phase', () => {
    const c = valid();
    service.addCompetition(c);
    service.addPhase(c);
    c.mesocycles[0].type = 'UWV';
    c.mesocycles[0].targetCompetitionId = c.competitions[1].id;
    expect(() => service.removeCompetition(c, c.competitions[0])).toThrow();
    service.removeCompetition(c, c.competitions[1]);
    expect(c.mesocycles[0].targetCompetitionId).toBeNull();
  });
  it('captures the original plan on observation entry, clears observations in templates and preserves actuals on application', () => {
    const c = valid();
    service.addPhase(c);
    service.addSlot(c);
    service.generate(c, service.preview(c));
    const s = c.sessions[0];
    s.plannedArrowCount = 180;
    s.actualDuration = 100;
    s.actualArrowCount = 150;
    s.status = 'completed';
    service.sessionChanged(s);
    expect(s.originalPlan).toEqual({ duration: 120, arrows: 180, partialArrows: 180 });
    s.contents[0].actualArrowCount = 40;
    s.contents[0].actualDuration = 25;
    service.saveTemplate(s, 'Kopie');
    const t = service.workspace().templates[0];
    expect(t.contents[0].actualArrowCount).toBeNull();
    expect(t.contents[0].id).not.toBe(s.contents[0].id);
    expect(t.contents[0].areas).not.toBe(s.contents[0].areas);
    expect(() => service.applyTemplate([s], t, 'replace')).toThrow('Durchführungsdaten');
    service.applyTemplate([s], t, 'append');
    expect(s.actualArrowCount).toBe(150);
    expect(s.originalPlan).toEqual({ duration: 120, arrows: 180, partialArrows: 180 });
    expect(s.contents[0].actualArrowCount).toBe(40);
  });
});
