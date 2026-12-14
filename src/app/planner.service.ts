import { validateContentAttachment } from './attachments/content-attachment';
import { BackupCounts, Game, GameAttachment, Snapshot } from './models';
import {
  GameImportPreview,
  GamePackage,
  newGame,
  gamePackage,
  gameImportPreview,
  projectedGameImport,
  workspaceBlocks,
} from './games/games';
import { GamePdfValidationService } from './games/attachment-validation';
import {
  TemplateImportPreview,
  templatePackage,
  templateImportPreview,
  projectedTemplateImport,
} from './exports/exchange';
import {
  ImportPreview,
  importPreview,
  projectedImport,
  macroCyclePackage,
} from './exports/exchange';
import {
  previewSessionImport,
  projectSessionImport,
  type SessionImportMode,
  type SessionImportPreview,
} from './exports/session-import';
import { calendarPlan, csvPlan, markdownPlan, exportFilename } from './exports/readable';
import { computed, inject, Injectable, signal } from '@angular/core';
import {
  AppError,
  mainCompetition,
  Competition,
  Content,
  id,
  IndividualTrainingPlan,
  IndividualTrainingTask,
  MacroCycle,
  MesoCycle,
  Occurrence,
  RegenerationPreview,
  Session,
  Template,
  Workspace,
  normalizePlanning,
  defaultPlanning,
  defaultSessionTypeColors,
  normalizeSessionTypeColors,
  TRAINING_AREAS,
  SESSION_TYPES,
  UNIT_TYPES,
  UNASSIGNED_TRAINING_AREA,
  UNASSIGNED_TRAINING_COLOR,
  defaultTrainingAreaColors,
  sessionTypeLabels,
} from './models';
import {
  contextKey,
  createManualSession,
  isManualSession,
  ManualSessionDraft,
  acceptPreview,
  captureOriginalPlan,
  applyTemplate,
  generatePreview,
  individualTrainingTaskError,
  newContent,
  newCycle,
  nextOffset,
  sequenceContents,
  sequenceWorkspace,
  phaseProposal,
  validateCycle,
  validateWorkspace,
} from './planning';
import { ContentPreview } from './content-planning';
import { DataAccessService } from './data-access.service';
import { projectedTimeline, TimelinePreview } from './timeline';
import { applyRegeneration, regenerationPreview } from './regeneration';
import {
  individualTrainingProfileError,
  nextIndividualTrainingCycle,
  projectIndividualTrainingTransfer,
  reorderIndividualTrainingTasks,
} from './individual-training/individual-training';
import type { IndividualTrainingPdfOptions } from './pdf/individual-training-pdf-options';
import type { SessionPdfOrientation } from './pdf/session-pdf-orientation';
import { projectSessionPlan, type SessionPlan } from './session-planning';
import { phaseAssignmentPreview, projectPhaseAssignments } from './phase-assignment';
import {
  PlanningPreviewError,
  publishPlanningChanges,
  type PlanningCandidate,
} from './planning-acceptance';
import { leadingTrainingAreas, unitTypeGroups } from './training-areas';

@Injectable({ providedIn: 'root' })
export class PlannerService {
  private readonly access = inject(DataAccessService);
  private readonly pdfValidator = inject(GamePdfValidationService);
  readonly trainingAreas = signal(TRAINING_AREAS);
  readonly unitTypes = signal(UNIT_TYPES);
  readonly sessionTypes = computed(() => this.unitTypes().map(({ code }) => code));
  readonly sessionTypeLabels = computed(() => sessionTypeLabels(this.unitTypes()));
  readonly contentCategories = this.sessionTypes;
  readonly typeGroups = computed(() => unitTypeGroups(this.trainingAreas(), this.unitTypes()));
  private readonly contentCategoryLabels = computed(() =>
    Object.fromEntries(
      this.unitTypes().map(({ code, name }) => [code, code === name ? name : `${code} · ${name}`]),
    ),
  );
  contentTypeLabel(category: string): string {
    const labels = this.contentCategoryLabels();
    return Object.hasOwn(labels, category) ? labels[category] : category;
  }
  leadingAreas(contents: readonly Content[]) {
    return leadingTrainingAreas(contents, this.trainingAreas(), this.unitTypes());
  }
  trainingAreaLabel(id: string | null): string {
    return this.trainingAreas().find((area) => area.id === id)?.name ?? UNASSIGNED_TRAINING_AREA;
  }
  trainingAreaColor(id: string | null): string {
    if (id === null) return UNASSIGNED_TRAINING_COLOR;
    return this.workspace().trainingAreaColors?.[id] ?? UNASSIGNED_TRAINING_COLOR;
  }
  setTrainingAreaColor(id: string, color: string): void {
    this.workspace().trainingAreaColors![id] = color;
    this.changed();
  }
  private loadTrainingCatalog(snapshot: Snapshot): void {
    this.trainingAreas.set(snapshot.trainingAreas ?? TRAINING_AREAS);
    this.unitTypes.set(snapshot.unitTypes ?? UNIT_TYPES);
    snapshot.workspace.trainingAreaColors ??= defaultTrainingAreaColors();
  }
  readonly workspace = signal<Workspace>({
    cycles: [],
    templates: [],
    planningTemplate: defaultPlanning(),
    sessionTypeColors: defaultSessionTypeColors(),
    trainingAreaColors: defaultTrainingAreaColors(),
  });
  readonly ready = signal(false);
  readonly status = signal<'loading' | 'pending' | 'saving' | 'saved' | 'failed' | 'invalid'>(
    'loading',
  );
  readonly error = signal('');
  private readonly acceptedPlanningCycle = signal<{ macrocycleId: string } | null>(null);
  readonly planningAccepted = this.acceptedPlanningCycle.asReadonly();
  revision = 0;
  private changeVersion = 0;
  private savedVersion = 0;
  private writing = false;
  private timer?: ReturnType<typeof setTimeout>;
  private waiters: Array<{ version: number; resolve: () => void; reject: (error: Error) => void }> =
    [];
  private pendingAttachmentBytes = new Map<string, number[]>();

  private readonly draftAttachmentBytes = new WeakMap<GameAttachment, number[]>();

  setContentAttachment(content: Content, file: { filename: string; bytes: number[] } | null): void {
    if (!file) {
      delete content.attachment;
      return;
    }
    const attachment = { id: id(), filename: file.filename };
    content.attachment = attachment;
    if (workspaceBlocks(this.workspace()).includes(content)) {
      this.pendingAttachmentBytes.set(attachment.id, file.bytes);
    } else {
      this.draftAttachmentBytes.set(attachment, file.bytes);
    }
  }

  async contentAttachmentBytes(content: Content): Promise<number[]> {
    const attachment = content.attachment;
    if (!attachment) throw new Error('Dieser Trainingsinhalt hat keine Anlage.');
    const pending =
      this.pendingAttachmentBytes.get(attachment.id) ?? this.draftAttachmentBytes.get(attachment);
    if (pending) return pending;
    const [stored] = await this.access.readGameAttachments([attachment.id]);
    if (!stored || stored.id !== attachment.id)
      throw new Error('Anlage fehlt im lokalen Speicher.');
    return stored.bytes;
  }

  openHelp(): Promise<void> {
    return this.access.openHelp();
  }

  addCompetition(cycle: MacroCycle): void {
    cycle.competitions.push({
      id: id(),
      name: 'Neuer Wettkampf',
      date: mainCompetition(cycle).date,
      priority: 'B',
      location: '',
    });
    this.changed();
  }
  setMainCompetition(cycle: MacroCycle, competitionId: string): void {
    const competition = cycle.competitions.find((c) => c.id === competitionId);
    if (!competition || competition.priority !== 'A')
      throw new Error('Nur ein A-Wettkampf kann Hauptwettkampf sein.');
    cycle.mainCompetitionId = competitionId;
    this.changed();
  }
  removeCompetition(cycle: MacroCycle, competition: Competition): void {
    if (cycle.mainCompetitionId === competition.id)
      throw new Error('Zuerst einen anderen A-Hauptwettkampf auswählen.');
    cycle.competitions = cycle.competitions.filter((c) => c.id !== competition.id);
    for (const phase of cycle.mesocycles)
      if (phase.targetCompetitionId === competition.id) phase.targetCompetitionId = null;
    this.changed();
  }
  acknowledgeWarning(cycle: MacroCycle, context: string): void {
    if (!cycle.warningDecisions.includes(context)) cycle.warningDecisions.push(context);
    this.changed();
  }
  newCycleDraft(): MacroCycle {
    const { cycles, planningTemplate } = this.workspace();
    const latestEnd = cycles.reduce<string | undefined>(
      (latest, cycle) => (latest === undefined || cycle.endDate > latest ? cycle.endDate : latest),
      undefined,
    );
    return newCycle(planningTemplate, latestEnd);
  }
  createCycle(cycle: MacroCycle): void {
    const errors = validateCycle(cycle);
    if (errors.length) throw new Error(errors[0]);
    this.workspace().cycles.push(cycle);
    this.changed();
  }
  deleteCycle(cycle: MacroCycle): void {
    this.workspace().cycles = this.workspace().cycles.filter((c) => c.id !== cycle.id);
    this.changed();
  }
  proposal(cycle: MacroCycle): MesoCycle[] {
    return phaseProposal(cycle);
  }
  readonly phaseAssignmentPreview = phaseAssignmentPreview;
  acceptPhases(cycle: MacroCycle, phases: MesoCycle[], replace = false): void {
    if (cycle.mesocycles.length && !replace)
      throw new Error('Vorhandene Phasen nur nach bewusster Bestätigung ersetzen.');
    const preview = this.phaseAssignmentPreview(cycle, phases);
    const errors = validateCycle(projectPhaseAssignments(cycle, preview));
    if (errors.length) throw new Error(errors[0]);
    cycle.mesocycles = preview.phases;
    for (const assignment of preview.assignments) assignment.session.mesoCycleId = assignment.next;
    this.changed();
  }
  applyTimeline(cycle: MacroCycle, preview: TimelinePreview): void {
    const projected = projectedTimeline(cycle, preview);
    cycle.mesocycles = projected.mesocycles;
    cycle.goals = projected.goals;
    for (const session of cycle.sessions) {
      const next = projected.sessions.find((s) => s.id === session.id)!;
      session.mesoCycleId = next.mesoCycleId;
      session.manuallyModified = next.manuallyModified;
    }
    this.changed();
  }
  addPhase(cycle: MacroCycle): void {
    cycle.mesocycles.push({
      id: id(),
      name: 'Neuer Mesozyklus',
      startDate: cycle.startDate,
      endDate: cycle.endDate,
      type: 'VP1',
      color: 'grey',
      legacyArrowCount: null,
      sequenceNumber: null,
      targetCompetitionId: null,
      volume: null,
      intensity: null,
      competitionSpecificity: null,
      description: '',
      technicalPriority: '',
      physicalPriority: '',
      mentalPriority: '',
    });
    this.changed();
  }
  removePhase(cycle: MacroCycle, phase: MesoCycle): void {
    cycle.mesocycles = cycle.mesocycles.filter((m) => m.id !== phase.id);
    for (const goal of cycle.goals)
      if (goal.scope === 'mesocycle' && goal.reference === phase.id) {
        goal.scope = 'macrocycle';
        goal.reference = cycle.id;
      }
    for (const session of cycle.sessions)
      if (session.mesoCycleId === phase.id) session.mesoCycleId = null;
    this.changed();
  }
  addPeriod(cycle: MacroCycle): void {
    cycle.periods.push({
      id: id(),
      name: 'Schulferien',
      startDate: cycle.startDate,
      endDate: cycle.startDate,
      type: 'school',
      trainingPolicy: 'normal',
      retainedSlotIds: null,
      durationPercent: null,
    });
    this.changed();
  }
  removePeriod(cycle: MacroCycle, index: number): void {
    cycle.periods.splice(index, 1);
    this.changed();
  }
  addSlot(cycle: MacroCycle): void {
    cycle.slots.push({
      id: id(),
      name: 'Vereinstraining',
      sessionType: 'BAT',
      campOnly: false,
      weekday: 2,
      startTime: '18:00',
      defaultDuration: 120,
      location: '',
      validFrom: '',
      validUntil: '',
    });
    this.changed();
  }
  removeSlot(cycle: MacroCycle, slotId: string, removeUntouched: boolean): void {
    cycle.slots = cycle.slots.filter((s) => s.id !== slotId);
    for (const period of cycle.periods)
      if (period.retainedSlotIds)
        period.retainedSlotIds = period.retainedSlotIds.filter((id) => id !== slotId);
    if (removeUntouched)
      cycle.sessions = cycle.sessions.filter(
        (s) =>
          s.sourceTrainingSlotId !== slotId ||
          s.manuallyModified ||
          s.status !== 'planned' ||
          s.originalPlan !== null ||
          s.actualDuration !== null ||
          s.actualArrowCount !== null ||
          s.subjectiveLoad !== null ||
          s.contents.some(
            (b) =>
              b.actualDuration !== null || b.actualArrowCount !== null || b.actualLoad !== null,
          ),
      );
    cycle.goals = cycle.goals.filter(
      (g) => g.scope !== 'session' || cycle.sessions.some((s) => s.id === g.reference),
    );
    for (const session of cycle.sessions)
      if (session.sourceTrainingSlotId === slotId) session.sourceTrainingSlotId = null;
    this.changed();
  }
  preview(cycle: MacroCycle): Occurrence[] {
    return generatePreview(cycle);
  }
  regenerationPreview(cycle: MacroCycle): RegenerationPreview {
    return regenerationPreview(cycle);
  }
  regenerate(cycle: MacroCycle, preview: RegenerationPreview): void {
    const candidate = applyRegeneration(cycle, preview);
    cycle.sessions = candidate.sessions;
    cycle.exclusions = candidate.exclusions;
    this.changed();
  }
  generate(cycle: MacroCycle, rows: Occurrence[]): void {
    const candidate = structuredClone(cycle);
    acceptPreview(candidate, rows);
    const errors = validateCycle(candidate);
    if (errors.length) throw new Error(errors[0]);
    cycle.sessions = candidate.sessions;
    cycle.exclusions = candidate.exclusions;
    this.changed();
  }
  async addManualSession(cycle: MacroCycle, draft: ManualSessionDraft): Promise<Session> {
    // Retry unrelated pending edits first, then write the new session through autosave.
    if (this.status() === 'failed') await this.flush();
    await this.settled();
    if (!this.workspace().cycles.includes(cycle))
      throw new Error('Der Makrozyklus ist nicht mehr verfügbar.');
    const session = createManualSession(cycle, draft);
    return this.saveSession(cycle, session);
  }

  async saveSessionPlan(
    plan: SessionPlan,
    signal: AbortSignal,
    sharePlanningText = false,
    authorize = () => {},
  ): Promise<Session> {
    await this.settlePlanningWrites(signal);
    if (!this.ready() || this.revision !== plan.expectedRevision)
      throw new Error('Die Planung wurde geändert. Bitte den Termin erneut prüfen.');
    const workspace = this.workspace();
    const cycle = workspace.cycles.find(({ id }) => id === plan.macrocycleId);
    if (!cycle) throw new Error('Der Makrozyklus ist nicht mehr verfügbar.');
    const { session, previous } = projectSessionPlan(
      cycle,
      plan,
      SESSION_TYPES,
      this.contentCategories(),
      sharePlanningText,
    );
    const sessions = previous
      ? cycle.sessions.map((entry) => (entry === previous ? session : entry))
      : [...cycle.sessions, session];
    await this.savePlanningCandidate(
      { cycle: { ...cycle, sessions }, create: false },
      plan.expectedRevision,
      signal,
      authorize,
    );
    return session;
  }

  private async settlePlanningWrites(signal: AbortSignal): Promise<void> {
    try {
      do {
        await this.settled();
        signal.throwIfAborted();
      } while (this.writing || this.savedVersion !== this.changeVersion);
    } catch (error) {
      signal.throwIfAborted();
      throw new PlanningPreviewError('Die offenen Änderungen konnten nicht gespeichert werden.', {
        cause: error,
      });
    }
  }

  async savePlanningCandidate(
    proposal: PlanningCandidate,
    expectedRevision: number,
    signal: AbortSignal,
    authorize: () => void,
  ): Promise<number> {
    await this.settlePlanningWrites(signal);
    while (this.writing || this.savedVersion !== this.changeVersion)
      await this.settlePlanningWrites(signal);
    if (!this.ready() || this.revision !== expectedRevision)
      throw new PlanningPreviewError(
        'Die Planung wurde geändert. Bitte eine neue Vorschau erstellen und bestätigen.',
      );
    const workspace = this.workspace();
    const current = workspace.cycles.find(({ id }) => id === proposal.cycle.id);
    if (proposal.create === Boolean(current))
      throw new PlanningPreviewError(
        'Der Makrozyklus wurde geändert. Bitte eine neue Vorschau erstellen.',
      );
    const previous = current && structuredClone(current);
    const candidate = structuredClone({
      ...workspace,
      cycles: current
        ? workspace.cycles.map((cycle) => (cycle === current ? proposal.cycle : cycle))
        : [...workspace.cycles, proposal.cycle],
      games: workspace.games?.map((game) => ({
        ...game,
        attachments: game.attachments.map(({ bytes: _bytes, ...attachment }) => attachment),
      })),
    });
    sequenceWorkspace(candidate);
    if (validateWorkspace(candidate).length)
      throw new PlanningPreviewError(
        'Die vorgeschlagene Planung ist ungültig. Bitte eine neue Vorschau erstellen.',
      );
    const accepted = candidate.cycles.find(({ id }) => id === proposal.cycle.id)!;
    signal.throwIfAborted();
    authorize();
    this.writing = true;
    this.status.set('saving');
    this.error.set('');
    try {
      const { revision } = await this.access.save({ workspace: candidate, expectedRevision });
      this.revision = revision;
      const live = this.workspace();
      const liveCycle = live.cycles.find(({ id }) => id === accepted.id);
      if (liveCycle && previous) publishPlanningChanges(liveCycle, previous, accepted);
      if (proposal.create) live.cycles.push(accepted);
      // Refresh signal consumers without orphaning an open cycle or session editor.
      this.workspace.set({ ...live });
      this.acceptedPlanningCycle.set({ macrocycleId: accepted.id });
      return revision;
    } catch (error) {
      if ((error as AppError)?.code === 'conflict')
        throw new PlanningPreviewError(
          'Die Planung wurde geändert. Bitte eine neue Vorschau erstellen und bestätigen.',
        );
      throw new PlanningPreviewError(
        'Die vorgeschlagene Planung konnte nicht gespeichert werden.',
        { cause: error },
      );
    } finally {
      this.writing = false;
      this.status.set(this.savedVersion === this.changeVersion ? 'saved' : 'pending');
      this.finishWaiters();
      if (this.savedVersion !== this.changeVersion) void this.flush();
    }
  }

  private async saveSession(
    cycle: MacroCycle,
    session: Session,
    previous?: Session,
  ): Promise<Session> {
    if (previous)
      cycle.sessions = cycle.sessions.map((entry) => (entry === previous ? session : entry));
    else cycle.sessions.push(session);
    this.changed();
    const version = this.changeVersion;
    try {
      await this.waitForSave(version);
      return session;
    } catch (error) {
      cycle.sessions = cycle.sessions.flatMap((entry) =>
        entry !== session ? [entry] : previous ? [previous] : [],
      );
      // Leave other edits pending for retry.
      if (this.changeVersion === version) {
        this.changeVersion = this.savedVersion;
        this.status.set('saved');
        this.error.set('');
      }
      throw error;
    }
  }
  removeSession(cycle: MacroCycle, session: Session): void {
    cycle.sessions = cycle.sessions.filter((s) => s.id !== session.id);
    cycle.goals = cycle.goals.filter((g) => g.scope !== 'session' || g.reference !== session.id);
    if (!isManualSession(session) && !cycle.exclusions.includes(session.occurrenceKey))
      cycle.exclusions.push(session.occurrenceKey);
    this.changed();
  }
  sessionChanged(session: Session, content = false): void {
    captureOriginalPlan(session);
    session.manuallyModified = true;
    if (content) session.individuallyPlanned = true;
    this.changed();
  }
  addContent(session: Session): void {
    session.contents.push(newContent(nextOffset(session.contents), 30, 'Neuer Trainingsinhalt'));
    this.sessionChanged(session, true);
  }
  removeContent(session: Session, index: number): void {
    if (
      session.contents[index].actualArrowCount !== null ||
      session.contents[index].actualDuration !== null ||
      session.contents[index].actualLoad !== null
    )
      throw new Error('Blöcke mit Durchführungsdaten bleiben erhalten.');
    session.contents.splice(index, 1);
    this.sessionChanged(session, true);
  }
  moveContents(owner: Session | Template, index: number, direction: number): void {
    const { contents } = owner;
    const target = index + direction;
    if (target < 0 || target >= contents.length) return;
    [contents[index], contents[target]] = [contents[target], contents[index]];
    if ('defaultDuration' in owner) this.templateChanged(owner);
    else this.sessionChanged(owner, true);
  }
  saveTemplate(session: Session, name: string): void {
    if (!name.trim()) throw new Error('Bitte einen Vorlagennamen eingeben.');
    this.workspace().templates.push({
      id: id(),
      name,
      description: '',
      sessionType: session.sessionType,
      areas: [...session.areas],
      volume: session.volume,
      intensity: session.intensity,
      competitionSpecificity: session.competitionSpecificity,
      defaultDuration: session.plannedDuration,
      contents: session.contents.map((c) => ({
        ...structuredClone(c),
        actualArrowCount: null,
        actualDuration: null,
        actualLoad: null,
        id: id(),
      })),
    });
    this.changed();
  }
  templateTargets(
    cycle: MacroCycle,
    scope: 'selected' | 'slot' | 'mesocycle' | 'unplanned',
    targetId: string,
    selection: Set<string>,
  ): Session[] {
    return cycle.sessions.filter((s) =>
      scope === 'selected'
        ? selection.has(s.id)
        : scope === 'slot'
          ? s.sourceTrainingSlotId === targetId
          : s.mesoCycleId === targetId && (scope !== 'unplanned' || !s.individuallyPlanned),
    );
  }
  templateProjection(
    targets: Session[],
    template: Template,
    mode: 'replace' | 'empty' | 'append',
  ): Session[] {
    const projected = structuredClone(targets);
    applyTemplate(projected, template, mode);
    return projected;
  }
  applyTemplate(
    targets: Session[],
    template: Template,
    mode: 'replace' | 'empty' | 'append',
  ): void {
    applyTemplate(targets, template, mode);
    this.changed();
  }
  applyContentPreview(cycle: MacroCycle, preview: ContentPreview): void {
    if (preview.source !== contextKey([cycle, this.workspace().templates]))
      throw new Error(
        'Der Plan oder die Vorlagen wurden geändert. Bitte eine neue Vorschau erstellen.',
      );
    const candidate = structuredClone(this.workspace());
    const projectedCycle = candidate.cycles.find((c) => c.id === cycle.id);
    if (!projectedCycle) throw new Error('Makrozyklus fehlt.');
    for (const next of preview.projected) {
      const target = projectedCycle.sessions.find((s) => s.id === next.id);
      if (!target) throw new Error('Zieleinheit fehlt.');
      Object.assign(target, structuredClone(next));
    }
    const errors = validateWorkspace(candidate);
    if (errors.length) throw new Error(errors[0]);
    for (const next of preview.projected)
      Object.assign(
        cycle.sessions.find((s) => s.id === next.id)!,
        structuredClone(next),
      );
    this.changed();
  }
  createTemplate(template: Template): void {
    const errors = validateWorkspace({
      ...this.workspace(),
      templates: [...this.workspace().templates, template],
    });
    if (errors.length) throw new Error(errors[0]);
    for (const { attachment } of template.contents) {
      if (attachment) {
        const bytes = this.draftAttachmentBytes.get(attachment);
        if (bytes) this.pendingAttachmentBytes.set(attachment.id, bytes);
      }
    }
    this.workspace().templates.push(structuredClone(template));
    this.changed();
  }
  templateChanged(template: Template): void {
    if (this.workspace().templates.includes(template)) this.changed();
    else sequenceContents(template.contents);
  }
  duplicateTemplate(template: Template): void {
    this.workspace().templates.push({
      ...structuredClone(template),
      id: id(),
      name: template.name + ' (Kopie)',
      contents: template.contents.map((c) => ({ ...structuredClone(c), id: id() })),
    });
    this.changed();
  }
  deleteTemplate(template: Template): void {
    this.workspace().templates = this.workspace().templates.filter((t) => t.id !== template.id);
    for (const cycle of this.workspace().cycles)
      for (const phase of cycle.mesocycles)
        if (phase.defaultTemplateId === template.id) phase.defaultTemplateId = null;
    this.changed();
  }
  addTemplateContent(template: Template): void {
    template.contents.push(newContent(nextOffset(template.contents), 30, 'Neuer Trainingsinhalt'));
    this.templateChanged(template);
  }
  removeTemplateContent(template: Template, index: number): void {
    template.contents.splice(index, 1);
    this.templateChanged(template);
  }

  async load(): Promise<void> {
    try {
      const snapshot = await this.access.load();
      this.loadTrainingCatalog(snapshot);
      snapshot.workspace.cycles.forEach(
        (cycle) => (cycle.planning = normalizePlanning(cycle.planning)),
      );
      snapshot.workspace.planningTemplate = normalizePlanning(
        snapshot.workspace.planningTemplate ??
          snapshot.workspace.cycles[0]?.planning ??
          defaultPlanning(),
      );
      snapshot.workspace.sessionTypeColors = normalizeSessionTypeColors(
        snapshot.workspace.sessionTypeColors,
      );
      sequenceWorkspace(snapshot.workspace);
      this.workspace.set(snapshot.workspace);
      this.revision = snapshot.revision;
      this.ready.set(true);
      this.status.set('saved');
      this.error.set('');
    } catch (e) {
      this.fail(e);
    }
  }
  changed(): void {
    sequenceWorkspace(this.workspace());
    this.changeVersion++;
    this.status.set('pending');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 450);
  }
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    if (this.writing || !this.ready() || this.savedVersion === this.changeVersion) return;
    const errors = validateWorkspace(this.workspace());
    if (errors.length) {
      this.error.set(errors[0]);
      this.status.set('invalid');
      this.finishWaiters(new Error(errors[0]));
      return;
    }
    const version = this.changeVersion;
    const workspace = structuredClone({
      ...this.workspace(),
      games: this.workspace().games?.map((game) => ({
        ...game,
        attachments: game.attachments.map(({ bytes: _bytes, ...attachment }) => attachment),
      })),
    });
    if (this.pendingAttachmentBytes.size) {
      const referenced = new Set(allAttachments(workspace).map((a) => a.id));
      for (const key of this.pendingAttachmentBytes.keys()) {
        if (!referenced.has(key)) this.pendingAttachmentBytes.delete(key);
      }
    }
    const attachments = [...this.pendingAttachmentBytes].map(([id, bytes]) => ({ id, bytes }));
    this.writing = true;
    this.status.set('saving');
    this.error.set('');
    try {
      const result = await this.access.save({
        workspace,
        expectedRevision: this.revision,
        attachments,
      });
      this.revision = result.revision;
      this.savedVersion = version;
      for (const attachment of attachments) this.pendingAttachmentBytes.delete(attachment.id);
      this.status.set(this.savedVersion === this.changeVersion ? 'saved' : 'pending');
      this.finishWaiters();
    } catch (e) {
      this.fail(e);
      this.finishWaiters(new Error(this.error()));
    } finally {
      this.writing = false;
    }
    if (this.status() !== 'failed' && this.savedVersion !== this.changeVersion) await this.flush();
  }
  async settled(): Promise<void> {
    if (this.status() === 'failed') throw new Error(this.error());
    if (this.savedVersion === this.changeVersion && !this.writing) return;
    await this.waitForSave(this.changeVersion);
    if (this.savedVersion !== this.changeVersion) await this.settled();
  }
  private waitForSave(version: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.waiters.push({ version, resolve, reject });
      void this.flush();
    });
  }
  createGame(game: Game): void {
    const errors = validateWorkspace({
      ...this.workspace(),
      games: [...(this.workspace().games ?? []), game],
    });
    if (errors.length) throw new Error(errors[0]);
    this.workspace().games ??= [];
    this.workspace().games!.push(structuredClone(game));
    this.changed();
  }
  deleteGames(gameIds: string[]): void {
    const ids = new Set(gameIds);
    const workspace = this.workspace();
    const removed = (workspace.games ?? []).filter((game) => ids.has(game.id));
    if (!removed.length) return;
    workspace.games = (workspace.games ?? []).filter((game) => !ids.has(game.id));
    for (const block of workspaceBlocks(workspace)) {
      if (block.gameId && ids.has(block.gameId)) block.gameId = null;
    }
    for (const game of removed)
      for (const attachment of game.attachments) this.pendingAttachmentBytes.delete(attachment.id);
    this.changed();
  }
  private individualTrainingCycle(cycleId: string): MacroCycle {
    const cycle = this.workspace().cycles.find((candidate) => candidate.id === cycleId);
    if (!cycle) throw new Error('Makrozyklus fehlt.');
    return cycle;
  }
  private individualTrainingPlan(cycleId: string, planId: string): IndividualTrainingPlan {
    const plan = this.individualTrainingCycle(cycleId).individualPlans?.find(
      (candidate) => candidate.id === planId,
    );
    if (!plan) throw new Error('Individualplan fehlt.');
    return plan;
  }
  saveIndividualTrainingProfile(
    cycleId: string,
    profile: Omit<IndividualTrainingPlan, 'tasks'>,
  ): void {
    const cycle = this.individualTrainingCycle(cycleId);
    const plans = cycle.individualPlans ?? [];
    const error = individualTrainingProfileError(profile, plans);
    if (error) throw new Error(error);
    const normalized = { ...profile, name: profile.name.trim() };
    const existing = plans.find((plan) => plan.id === profile.id);
    if (existing) {
      if (
        existing.name === normalized.name &&
        existing.bowClass === normalized.bowClass &&
        existing.ageClass === normalized.ageClass
      )
        return;
      Object.assign(existing, normalized);
    } else {
      cycle.individualPlans = [...plans, { ...normalized, tasks: [] }];
    }
    this.saveIndividualTrainingChange();
  }
  deleteIndividualTrainingPlan(cycleId: string, planId: string): void {
    const cycle = this.individualTrainingCycle(cycleId);
    const plans = cycle.individualPlans ?? [];
    const remaining = plans.filter((plan) => plan.id !== planId);
    if (remaining.length === plans.length) return;
    if (remaining.length) cycle.individualPlans = remaining;
    else delete cycle.individualPlans;
    this.saveIndividualTrainingChange();
  }
  saveIndividualTrainingTask(cycleId: string, planId: string, task: IndividualTrainingTask): void {
    const plan = this.individualTrainingPlan(cycleId, planId);
    const error = individualTrainingTaskError(task);
    if (error) throw new Error(error);
    const index = plan.tasks.findIndex((candidate) => candidate.id === task.id);
    if (index < 0) plan.tasks.push({ ...task });
    else plan.tasks[index] = { ...task };
    this.saveIndividualTrainingChange();
  }
  deleteIndividualTrainingTask(cycleId: string, planId: string, taskId: string): void {
    const plan = this.individualTrainingPlan(cycleId, planId);
    const tasks = plan.tasks.filter((task) => task.id !== taskId);
    if (tasks.length === plan.tasks.length) return;
    plan.tasks = tasks;
    this.saveIndividualTrainingChange();
  }
  reorderIndividualTrainingTask(
    cycleId: string,
    planId: string,
    taskId: string,
    index: number,
  ): void {
    const plan = this.individualTrainingPlan(cycleId, planId);
    const reordered = reorderIndividualTrainingTasks(plan.tasks, taskId, index);
    if (!reordered) return;
    plan.tasks = reordered;
    this.saveIndividualTrainingChange();
  }
  async transferIndividualTrainingTasks(cycleId: string, destinationId: string): Promise<number> {
    const cycle = this.individualTrainingCycle(cycleId);
    const destination = nextIndividualTrainingCycle(cycle, this.workspace().cycles);
    if (destination?.id !== destinationId)
      throw new Error('Der nächste Makrozyklus hat sich geändert. Bitte erneut prüfen.');
    const { sourcePlans, destinationPlans, moved } = projectIndividualTrainingTransfer(
      cycle,
      destination,
    );
    if (!moved) return 0;
    cycle.individualPlans = sourcePlans;
    destination.individualPlans = destinationPlans;
    this.changed();
    await this.settled();
    return moved;
  }
  async exportIndividualTrainingPdf(
    cycleId: string,
    planId: string,
    options: IndividualTrainingPdfOptions,
  ): Promise<void> {
    await this.settled();
    const plan = structuredClone(this.individualTrainingPlan(cycleId, planId));
    const { createIndividualTrainingPdf, individualTrainingPdfFilename } =
      await import('./pdf/individual-training-pdf');
    const document = createIndividualTrainingPdf(plan, options, this.sessionTypeLabels());
    const bytes = Array.from(new Uint8Array(document.output('arraybuffer')));
    await this.access.exportSessionPdf(individualTrainingPdfFilename(plan), bytes);
  }
  private saveIndividualTrainingChange(): void {
    this.changed();
    void this.flush();
  }
  async attachGamePdfs(game: Game): Promise<void> {
    await this.settled();
    const selected = await this.access.pickGamePdfs();
    if (!selected) return;
    const attachments: GameAttachment[] = selected.map((a) => ({ ...a, id: id() }));
    await this.pdfValidator.validate([{ ...game, attachments }]);
    if (!this.workspace().games?.includes(game))
      throw new Error('Spiel seit der Auswahl geändert. Bitte erneut öffnen.');
    for (const attachment of attachments) {
      this.pendingAttachmentBytes.set(attachment.id, attachment.bytes!);
      const { bytes: _bytes, ...metadata } = attachment;
      game.attachments.push(metadata);
    }
    this.changed();
    await this.settled();
  }
  async openGameAttachment(game: Game, attachment: GameAttachment): Promise<void> {
    await this.settled();
    const [stored] = await this.access.readGameAttachments([attachment.id]);
    if (!stored) throw new Error('PDF-Anhang fehlt im lokalen Speicher.');
    await this.access.exportSessionPdf(
      attachment.filename.replace(/\.pdf$/i, '.pdf'),
      stored.bytes,
    );
  }
  async exportGamePdf(game: Game): Promise<void> {
    await this.settled();
    const { createGamePdf } = await import('./pdf/game-pdf');
    const doc = createGamePdf(structuredClone(game));
    await this.access.exportSessionPdf(
      exportFilename(game, 'pdf'),
      Array.from(new Uint8Array(doc.output('arraybuffer'))),
    );
  }
  async exportGames(gameIds: string[]): Promise<string | null> {
    await this.settled();
    const games = gameIds.map((value) => {
      const game = this.workspace().games?.find((g) => g.id === value);
      if (!game) throw new Error('Spiel nicht mehr vorhanden.');
      return game;
    });
    const attachments = await this.access.readGameAttachments(
      games.flatMap((game) => game.attachments.map((attachment) => attachment.id)),
    );
    const bytes = new Map(attachments.map((attachment) => [attachment.id, attachment.bytes]));
    const packet = gamePackage(
      games.map((game) => ({
        ...game,
        attachments: game.attachments.map((attachment) => ({
          ...attachment,
          bytes: bytes.get(attachment.id) ?? [],
        })),
      })),
    );
    return this.access.exportPlanFile(
      'games',
      exportFilename(
        { name: games.length === 1 ? games[0].name : 'Trainingsspiele' },
        'spiele.json',
      ),
      Array.from(new TextEncoder().encode(JSON.stringify(packet))),
    );
  }
  async previewGameImport(): Promise<GameImportPreview | null> {
    await this.settled();
    const packet = await this.access.readGamePackage();
    return packet ? this.prepareGameImport(packet) : null;
  }
  async previewMcpGameImport(filename: string): Promise<GameImportPreview> {
    await this.settled();
    return this.prepareGameImport(await this.access.readMcpGamePackage(filename));
  }
  private async prepareGameImport(packet: GamePackage): Promise<GameImportPreview> {
    await this.pdfValidator.validate(packet.games);
    return gameImportPreview(this.workspace(), packet);
  }
  async importGames(preview: GameImportPreview): Promise<void> {
    await this.settled();
    const projected = projectedGameImport(this.workspace(), preview);
    for (const game of projected.games ?? [])
      for (const attachment of game.attachments) {
        if (attachment.bytes) {
          this.pendingAttachmentBytes.set(attachment.id, attachment.bytes);
          delete attachment.bytes;
        }
      }
    this.workspace.set(projected);
    this.changed();
    await this.settled();
  }
  exportSessionPdf(cycle: MacroCycle, session: Session, useGoals = true): Promise<void> {
    return this.openSessionPdf(cycle, session, useGoals, 'portrait');
  }
  exportSessionLandscapePdf(cycle: MacroCycle, session: Session, useGoals = true): Promise<void> {
    return this.openSessionPdf(cycle, session, useGoals, 'landscape');
  }
  private async openSessionPdf(
    cycle: MacroCycle,
    session: Session,
    useGoals: boolean,
    orientation: SessionPdfOrientation,
  ): Promise<void> {
    await this.settled();
    const cycleCopy = structuredClone(cycle);
    const sessionCopy = structuredClone(session);
    const { buildSessionPdf } = await import('./pdf/session-pdf');
    const { filename, bytes } = await buildSessionPdf(
      cycleCopy,
      sessionCopy,
      structuredClone(this.workspace().games ?? []),
      useGoals,
      orientation,
      (content) => this.contentAttachmentBytes(content),
    );
    return this.access.exportSessionPdf(filename, Array.from(bytes));
  }
  private async packageBytes(packet: {
    cycle?: MacroCycle;
    templates: Template[];
    games?: Game[];
  }) {
    const attachments = allAttachments({
      cycles: packet.cycle ? [packet.cycle] : [],
      templates: packet.templates,
      games: packet.games,
    });
    if (attachments.length) {
      const stored = await this.access.readGameAttachments([
        ...new Set(attachments.map((a) => a.id)),
      ]);
      const bytes = new Map(stored.map((a) => [a.id, a.bytes]));
      for (const attachment of attachments) {
        const data = bytes.get(attachment.id);
        if (!data) throw new Error('PDF-Anlage fehlt im lokalen Speicher.');
        attachment.bytes = data;
      }
    }
    return JSON.stringify(packet, null, attachments.length ? undefined : 2);
  }

  private async validatePackageAttachments(workspace: Workspace) {
    await this.pdfValidator.validate(workspace.games ?? []);
    const unique = new Map<string, { filename: string; bytes: number[] }>();
    for (const { attachment } of workspaceBlocks(workspace)) {
      if (!attachment) continue;
      const { id, filename, bytes } = attachment;
      if (!bytes) throw new Error('PDF-Daten der Anlage fehlen.');
      const previous = unique.get(id);
      if (
        previous &&
        (filename !== previous.filename ||
          bytes.length !== previous.bytes.length ||
          bytes.some((byte, i) => byte !== previous.bytes[i]))
      ) {
        throw new Error('Widersprüchliche Daten für dieselbe Anlage.');
      }
      unique.set(id, { filename, bytes });
    }
    for (const file of unique.values()) await validateContentAttachment(file);
  }

  private stageImportedBytes(workspace: Workspace) {
    for (const attachment of allAttachments(workspace)) {
      if (attachment.bytes) {
        this.pendingAttachmentBytes.set(attachment.id, attachment.bytes);
        delete attachment.bytes;
      }
    }
  }

  async previewMcpSessionImport(
    filename: string,
    macrocycleId: string,
    sessionId: string,
  ): Promise<SessionImportPreview> {
    await this.settled();
    const packet = await this.access.readMcpSessionPackage(filename);
    await this.validatePackageAttachments({
      cycles: [],
      templates: packet.templates,
      games: packet.games,
    });
    return previewSessionImport(this.workspace(), packet, { macrocycleId, sessionId });
  }

  async importIntoSession(preview: SessionImportPreview, mode: SessionImportMode): Promise<void> {
    await this.settled();
    const workspace = this.workspace();
    const projected = projectSessionImport(workspace, preview, mode);
    const target = workspace.cycles
      .find(({ id }) => id === preview.macrocycleId)
      ?.sessions.find(({ id }) => id === preview.sessionId);
    if (!target) throw new Error('Zieleinheit im Makrozyklus nicht gefunden.');
    this.stageImportedBytes(projected.workspace);
    Object.assign(target, projected.target);
    if (preview.games) workspace.games = projected.workspace.games;
    this.changed();
    await this.settled();
  }

  async previewTemplateImport(): Promise<TemplateImportPreview | null> {
    await this.settled();
    const packet = await this.access.readTemplatePackage();
    if (packet)
      await this.validatePackageAttachments({
        cycles: [],
        templates: packet.templates,
        games: packet.games,
      });
    return packet ? templateImportPreview(this.workspace(), packet) : null;
  }
  async importTemplates(preview: TemplateImportPreview): Promise<void> {
    await this.settled();
    const workspace = projectedTemplateImport(this.workspace(), preview);
    this.stageImportedBytes(workspace);
    this.workspace.set(workspace);
    this.changed();
    await this.settled();
  }
  async exportTemplates(templateIds: string[]): Promise<string | null> {
    await this.settled();
    const templates = templateIds.map((id) => {
      const template = this.workspace().templates.find((value) => value.id === id);
      if (!template) throw new Error('Vorlage nicht mehr vorhanden. Auswahl erneut öffnen.');
      return template;
    });
    const packet = templatePackage(templates, this.workspace().games ?? []);
    const filename = exportFilename(
      { name: templates.length === 1 ? templates[0].name : 'Trainingseinheit-Vorlagen' },
      'vorlagen.json',
    );
    return this.access.exportPlanFile(
      'templates',
      filename,
      Array.from(new TextEncoder().encode(await this.packageBytes(packet))),
    );
  }
  async previewImport(): Promise<ImportPreview | null> {
    await this.settled();
    const packet = await this.access.readMacroCyclePackage();
    if (packet)
      await this.validatePackageAttachments({
        cycles: [packet.cycle],
        templates: packet.templates,
        games: packet.games,
      });
    return packet ? importPreview(this.workspace(), packet) : null;
  }
  async importMacroCycle(preview: ImportPreview): Promise<MacroCycle> {
    await this.settled();
    const workspace = projectedImport(this.workspace(), preview);
    this.stageImportedBytes(workspace);
    this.workspace.set(workspace);
    this.changed();
    await this.settled();
    return workspace.cycles[workspace.cycles.length - 1];
  }
  async exportPlan(
    cycle: MacroCycle,
    format: 'package' | 'markdown' | 'csv' | 'ics' | 'pdf',
  ): Promise<string | null> {
    await this.settled();
    const copy = structuredClone(cycle);
    let bytes: number[];
    if (format === 'pdf') {
      const { createPlanPdf } = await import('./pdf/plan-pdf');
      bytes = Array.from(
        new Uint8Array(
          createPlanPdf(copy, structuredClone(this.workspace().games ?? [])).output('arraybuffer'),
        ),
      );
    } else {
      const text =
        format === 'package'
          ? await this.packageBytes(
              macroCyclePackage(copy, this.workspace().templates, this.workspace().games ?? []),
            )
          : format === 'markdown'
            ? markdownPlan(copy, this.workspace().games ?? [])
            : format === 'csv'
              ? csvPlan(copy)
              : calendarPlan(copy);
      bytes = Array.from(new TextEncoder().encode(text));
    }
    const extension =
      format === 'package' ? 'ankerzug.json' : format === 'markdown' ? 'md' : format;
    return this.access.exportPlanFile(format, exportFilename(copy, extension), bytes);
  }
  async backup(): Promise<string | null> {
    await this.settled();
    return this.access.backup();
  }
  async recover(): Promise<void> {
    await this.settled();
    const snapshot = await this.access.recover(this.revision);
    this.acceptRestore(snapshot);
  }
  async restoreSelected(confirm: (counts: BackupCounts) => Promise<boolean>): Promise<boolean> {
    const selected = await this.access.selectBackup();
    if (!selected) return false;
    if (selected.kind === 'legacy') {
      const parsed = JSON.parse(selected.contents);
      if (
        ![1, 2].includes(parsed.formatVersion) ||
        !Array.isArray(parsed.workspace?.cycles) ||
        !Array.isArray(parsed.workspace?.templates)
      ) {
        throw new Error('Ungültiges oder inkompatibles Backup.');
      }
      if (
        !(await confirm({
          cycles: parsed.workspace.cycles.length,
          templates: parsed.workspace.templates.length,
          games: parsed.workspace.games?.length ?? 0,
        }))
      )
        return false;
      await this.restore(selected.contents);
      return true;
    }
    let applied = false;
    try {
      if (!(await confirm(selected))) return false;
      for (const pdf of selected.pdfs) {
        const bytes = await this.access.readBackupPdf(selected.token, pdf.id);
        const attachment = { filename: pdf.filename, bytes };
        if (pdf.content) {
          await validateContentAttachment(attachment);
        } else {
          await this.pdfValidator.validateAttachment(attachment);
        }
      }
      await this.settled();
      const snapshot = await this.access.applyZipBackup(selected.token, this.revision);
      applied = true;
      this.acceptRestore(snapshot);
      return true;
    } finally {
      if (!applied) await this.access.discardZipBackup(selected.token).catch(() => undefined);
    }
  }
  async restore(contents: string): Promise<void> {
    await this.settled();
    const envelope = JSON.parse(contents);
    if (envelope.formatVersion === 2) await this.validatePackageAttachments(envelope.workspace);
    const snapshot = await this.access.restore(contents, this.revision);
    this.acceptRestore(snapshot);
  }
  private acceptRestore(snapshot: Snapshot): void {
    this.loadTrainingCatalog(snapshot);
    snapshot.workspace.cycles.forEach(
      (cycle) => (cycle.planning = normalizePlanning(cycle.planning)),
    );
    sequenceWorkspace(snapshot.workspace);
    this.workspace.set(snapshot.workspace);
    this.revision = snapshot.revision;
    this.changeVersion = 0;
    this.savedVersion = 0;
    this.status.set('saved');
    this.error.set('');
  }
  private finishWaiters(error?: Error): void {
    this.waiters = this.waiters.filter((waiter) => {
      if (error) waiter.reject(error);
      else if (waiter.version <= this.savedVersion) waiter.resolve();
      else return true;
      return false;
    });
  }
  private fail(error: unknown): void {
    this.status.set('failed');
    this.error.set(
      (error as AppError)?.message ||
        'Lokale Speicherung fehlgeschlagen. Änderungen bleiben für einen erneuten Versuch erhalten.',
    );
  }
}

function allAttachments(workspace: Workspace): GameAttachment[] {
  return [
    ...workspaceBlocks(workspace).flatMap((content) =>
      content.attachment ? [content.attachment] : [],
    ),
    ...(workspace.games ?? []).flatMap((game) => game.attachments),
  ];
}
