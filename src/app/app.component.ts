import { ContentAttachmentComponent } from './attachments/content-attachment.component';
import { WelcomeComponent } from './welcome/welcome.component';
import { gameForms } from './games/games';
import { GamesComponent } from './games/games.component';
import { TemplatesComponent } from './templates/templates.component';
import { ExportsComponent } from './exports/exports.component';
import { InfoComponent } from './info/info.component';
import { IndividualTrainingComponent } from './individual-training/individual-training.component';
import { individualTrainingContent } from './individual-training/individual-training';
import { McpImportComponent } from './mcp/mcp-import.component';
import { McpSettingsComponent } from './mcp/mcp-settings.component';
import { McpService } from './mcp/mcp.service';
import { DataAccessService } from './data-access.service';
import {
  afterNextRender,
  Component,
  ElementRef,
  effect,
  HostListener,
  inject,
  Injector,
  OnInit,
  signal,
  untracked,
  ChangeDetectionStrategy,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DateFieldComponent } from './shared/date-field.component';
import {
  MESOCYCLE_COLORS,
  mainCompetition,
  SpecialPeriod,
  Content,
  MacroCycle,
  MesoCycle,
  Occurrence,
  RegenerationPreview,
  PERIOD_TYPES,
  POLICIES,
  Session,
  Template,
  TrainingAreaTarget,
  WEEKDAYS,
} from './models';
import {
  contentWarnings,
  cycleWarnings,
  formatOffset,
  dayCount,
  detailedWarnings,
  ManualSessionDraft,
  manualSessionDraft,
  manualSessionErrors,
  manualSessionWarnings,
} from './planning';
import {
  timelinePreview,
  projectedTimeline,
  TimelinePreview,
  TimelineOperation,
  orderedPhases,
  timelineDefaults,
} from './timeline';
import { ContentPreview, previousPreview, previousSession } from './content-planning';
import { PlannerService } from './planner.service';
import { PlanningViewsComponent } from './planning-views.component';
import {
  contentComposition,
  emptySessionFilters,
  filterSessions,
  mesocycleCompositions,
  SESSION_STATUS_LABELS,
} from './planning-views';
import { trainingAreaTargetError, trainingAreaTargetTotal } from './training-areas';

interface TrainingAreaTargetDraft {
  trainingAreaId: string;
  value: string;
}

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    ContentAttachmentComponent,
    WelcomeComponent,
    GamesComponent,
    TemplatesComponent,
    FormsModule,
    DateFieldComponent,
    PlanningViewsComponent,
    ExportsComponent,
    InfoComponent,
    IndividualTrainingComponent,
    McpSettingsComponent,
    McpImportComponent,
  ],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './app.component.html',
})
export class AppComponent implements OnInit {
  async openHelp(): Promise<void> {
    try {
      await this.planner.openHelp();
    } catch (error) {
      this.message.set((error as Error).message || 'Hilfe konnte nicht geöffnet werden.');
    }
  }
  readonly gameForms = gameForms;
  readonly planner = inject(PlannerService);
  private readonly injector = inject(Injector);
  private readonly exportView = viewChild(ExportsComponent);
  private readonly mcp = inject(McpService);
  private readonly dataAccess = inject(DataAccessService);
  readonly settingsSection = signal<'general' | 'mesocycles' | 'training-types' | 'mcp'>('general');
  protected readonly useGoals = signal<boolean | null>(null);
  protected readonly useGoalsBusy = signal(false);
  protected readonly useGoalsError = signal('');

  protected openImportSkills(): void {
    this.tab.set('exports');
    this.selectedSession.set(null);
    afterNextRender(() => this.exportView()?.focusImportSkills(), { injector: this.injector });
  }

  protected openSettings(): void {
    if (!this.finishTrainingAreaEdit()) return;
    this.settingsSection.set('general');
    this.tab.set('planning-template');
    this.selectedSession.set(null);
    void this.loadUseGoals();
  }

  protected async loadUseGoals(): Promise<void> {
    if (this.useGoals() !== null || this.useGoalsBusy()) return;
    this.useGoalsBusy.set(true);
    this.useGoalsError.set('');
    try {
      this.useGoals.set(await this.dataAccess.loadUseGoals());
    } catch (error) {
      this.useGoalsError.set(
        (error as Error).message || 'Die Einstellung konnte nicht geladen werden.',
      );
    } finally {
      this.useGoalsBusy.set(false);
    }
  }

  protected async saveUseGoals(checkbox: HTMLInputElement): Promise<void> {
    const previous = this.useGoals();
    if (previous === null || this.useGoalsBusy()) return;
    const useGoals = checkbox.checked;
    this.useGoalsBusy.set(true);
    this.useGoalsError.set('');
    try {
      await this.dataAccess.saveUseGoals(useGoals);
      this.useGoals.set(useGoals);
    } catch (error) {
      checkbox.checked = previous;
      this.useGoalsError.set(
        (error as Error).message || 'Die Einstellung konnte nicht gespeichert werden.',
      );
    } finally {
      this.useGoalsBusy.set(false);
    }
  }

  readonly appVersion = signal('In der Browser-Vorschau nicht verfügbar');
  readonly exportingPdf = signal(false);
  readonly creatingBackup = signal(false);
  readonly restoringBackup = signal(false);
  async exportSessionPdf(cycle: MacroCycle, session: Session): Promise<void> {
    if (this.exportingPdf()) return;
    this.exportingPdf.set(true);
    this.message.set('');
    try {
      await this.planner.exportSessionPdf(cycle, session, this.useGoals() === true);
      this.message.set('PDF im Viewer geöffnet.');
    } catch (error) {
      this.message.set((error as Error).message || 'PDF konnte nicht exportiert werden.');
    } finally {
      this.exportingPdf.set(false);
    }
  }
  async exportSessionLandscapePdf(cycle: MacroCycle, session: Session): Promise<void> {
    if (this.exportingPdf()) return;
    this.exportingPdf.set(true);
    this.message.set('');
    try {
      await this.planner.exportSessionLandscapePdf(cycle, session, this.useGoals() === true);
      this.message.set('PDF im Viewer geöffnet.');
    } catch (error) {
      this.message.set((error as Error).message || 'PDF konnte nicht exportiert werden.');
    } finally {
      this.exportingPdf.set(false);
    }
  }
  changeBlockType(block: Content, session: Session): void {
    if (block.category !== 'Spiel') delete block.gameId;
    this.contentChanged(session);
  }
  readonly mesocycleColors = Object.entries(MESOCYCLE_COLORS);
  phaseOptions(c: MacroCycle): Array<[string, string]> {
    return [...(c.planning.phases ?? [])]
      .sort((a, b) => a.displayOrder - b.displayOrder || a.code.localeCompare(b.code))
      .map((phase) => [phase.code, phase.label]);
  }
  readonly policies = Object.entries(POLICIES);
  readonly periodTypes = Object.entries(PERIOD_TYPES);
  get categories() {
    return this.planner.contentCategories();
  }
  contentTypeLabel(category: string): string {
    return this.planner.contentTypeLabel(category);
  }
  contentComposition(contents: readonly Content[]) {
    return contentComposition(contents, this.planner.trainingAreas(), this.planner.unitTypes());
  }
  readonly highlightedContentArea = signal<string | null | undefined>(undefined);
  readonly highlightedPhaseArea = signal<string | null | undefined>(undefined);
  readonly detailedWarnings = detailedWarnings;
  mesocycleCompositions(cycle: MacroCycle) {
    return mesocycleCompositions(cycle, this.planner.trainingAreas(), this.planner.unitTypes());
  }
  phaseLegendIds(): (string | null)[] {
    return [...this.planner.trainingAreas().map(({ id }) => id), null];
  }
  configureReduction(c: MacroCycle, p: SpecialPeriod, enabled: boolean): void {
    p.retainedSlotIds = enabled ? c.slots.map((s) => s.id) : null;
    this.changed();
  }
  toggleRetainedSlot(p: SpecialPeriod, slotId: string): void {
    if (!p.retainedSlotIds) return;
    const i = p.retainedSlotIds.indexOf(slotId);
    if (i < 0) p.retainedSlotIds.push(slotId);
    else p.retainedSlotIds.splice(i, 1);
    this.changed();
  }
  changeMainDate(c: MacroCycle, value: string): void {
    const previous = mainCompetition(c).date;
    mainCompetition(c).date = value;
    this.targetDateChanged(c, previous);
  }
  readonly mainCompetition = mainCompetition;
  readonly previousSession = previousSession;
  contentPreview = signal<ContentPreview | null>(null);
  previewPrevious(session: Session): void {
    const cycle = this.cycle();
    if (!cycle) return;
    try {
      this.contentPreview.set(previousPreview(cycle, session, this.planner.workspace().templates));
    } catch (e) {
      this.message.set((e as Error).message);
    }
  }
  acceptContent(): void {
    const cycle = this.cycle(),
      preview = this.contentPreview();
    if (!cycle || !preview) return;
    try {
      this.planner.applyContentPreview(cycle, preview);
      this.contentPreview.set(null);
    } catch (e) {
      this.message.set((e as Error).message);
      this.contentPreview.set(null);
    }
  }
  tryAction(action: () => void): void {
    try {
      action();
      this.message.set('');
    } catch (e) {
      this.message.set((e as Error).message);
    }
  }
  removeCompetition(c: MacroCycle, index: number): void {
    this.tryAction(() => this.planner.removeCompetition(c, c.competitions[index]));
  }
  setMainCompetition(c: MacroCycle, id: string): void {
    this.tryAction(() => this.planner.setMainCompetition(c, id));
  }
  targetDateChanged(c: MacroCycle, previousDate: string): void {
    if (c.endDate === previousDate) c.endDate = mainCompetition(c).date;
    this.changed();
  }
  readonly weekdays = WEEKDAYS;
  readonly statusLabels = {
    loading: 'Daten werden geladen …',
    pending: 'Änderungen ausstehend',
    saving: 'Wird gespeichert …',
    saved: 'Lokal gespeichert',
    failed: 'Nicht gespeichert',
    invalid: 'Eingaben prüfen',
  };
  selectedId = signal<string | null>(null);
  tab = signal('overview');
  selectedPhaseId = signal('');
  filters = emptySessionFilters();
  readonly sessionFiltersExpanded = signal(false);
  readonly sessionStatuses = Object.entries(SESSION_STATUS_LABELS);
  readonly sessionStatusLabels = SESSION_STATUS_LABELS;
  filteredSessions(c: MacroCycle): Session[] {
    return filterSessions(c, this.filters, this.planner.trainingAreas(), this.planner.unitTypes());
  }
  openPhaseDetail(phase: MesoCycle): void {
    if (!this.finishTrainingAreaEdit()) return;
    this.selectedPhaseId.set(phase.id);
    this.selectedSession.set(null);
    this.tab.set('phase-detail');
  }
  navigate(tab: string): void {
    if (!this.finishTrainingAreaEdit()) return;
    this.tab.set(tab);
    this.selectedSession.set(null);
  }

  private readonly trainingAreaDrafts = new Map<
    string,
    {
      rows: TrainingAreaTargetDraft[];
      error: string;
    }
  >();
  private readonly percentFormat = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 });
  formatTargetPercent(value: number): string {
    return this.percentFormat.format(value);
  }
  trainingAreaRows(phase: MesoCycle): TrainingAreaTargetDraft[] {
    return (
      this.trainingAreaDrafts.get(phase.id)?.rows ??
      (phase.trainingAreaTargets ?? []).map(({ trainingAreaId, percent }) => ({
        trainingAreaId,
        value: this.formatTargetPercent(percent),
      }))
    );
  }
  availableTargetAreas(phase: MesoCycle) {
    const assigned = new Set(
      this.trainingAreaRows(phase).map(({ trainingAreaId }) => trainingAreaId),
    );
    return this.planner.trainingAreas().filter(({ id }) => !assigned.has(id));
  }
  trainingAreaError(phase: MesoCycle): string {
    return this.trainingAreaDrafts.get(phase.id)?.error ?? '';
  }
  targetTotal(phase: MesoCycle): number {
    return trainingAreaTargetTotal(this.parseTrainingAreaRows(this.trainingAreaRows(phase)));
  }
  addTrainingAreaTarget(phase: MesoCycle, select: HTMLSelectElement): void {
    const trainingAreaId = select.value;
    select.value = '';
    if (!this.availableTargetAreas(phase).some(({ id }) => id === trainingAreaId)) return;
    this.commitTrainingAreaRows(phase, [
      ...this.trainingAreaRows(phase),
      { trainingAreaId, value: '0' },
    ]);
  }
  removeTrainingAreaTarget(phase: MesoCycle, areaId: string): void {
    this.commitTrainingAreaRows(
      phase,
      this.trainingAreaRows(phase).filter(({ trainingAreaId }) => trainingAreaId !== areaId),
    );
  }
  updateTrainingAreaTarget(phase: MesoCycle, areaId: string, input: HTMLInputElement): void {
    const rows = this.trainingAreaRows(phase).map((row) =>
      row.trainingAreaId === areaId ? { ...row, value: input.value.trim() } : row,
    );
    this.commitTrainingAreaRows(phase, rows);
    // Restore the normalized text even when the committed value did not change.
    input.value =
      this.trainingAreaRows(phase).find(({ trainingAreaId }) => trainingAreaId === areaId)?.value ??
      '';
  }
  private parseTrainingAreaRows(rows: TrainingAreaTargetDraft[]): TrainingAreaTarget[] {
    return rows.map(({ trainingAreaId, value }) => ({
      trainingAreaId,
      percent: /^\d+(?:[,.]\d{1,2})?$/.test(value) ? Number(value.replace(',', '.')) : NaN,
    }));
  }
  private commitTrainingAreaRows(phase: MesoCycle, rows: TrainingAreaTargetDraft[]): void {
    const targets = this.parseTrainingAreaRows(rows);
    const error = trainingAreaTargetError(targets);
    if (error) {
      this.trainingAreaDrafts.set(phase.id, { rows, error });
      return;
    }
    this.trainingAreaDrafts.delete(phase.id);
    const previous = phase.trainingAreaTargets ?? [];
    if (
      previous.length === targets.length &&
      previous.every(
        (target, index) =>
          target.trainingAreaId === targets[index].trainingAreaId &&
          target.percent === targets[index].percent,
      )
    )
      return;
    phase.trainingAreaTargets = targets;
    if (!this.proposal()) this.changed();
  }
  finishTrainingAreaEdit(): boolean {
    const active = document.activeElement;
    if (
      active instanceof HTMLInputElement &&
      active.classList.contains('training-area-target-input')
    )
      active.blur();
    return !this.trainingAreaDrafts.size;
  }
  openSessionEditor(session: Session): void {
    this.selectedSession.set(session);
  }
  resetFilters(): void {
    this.filters = emptySessionFilters();
  }
  draft = signal<MacroCycle | null>(null);
  proposal = signal<MesoCycle[] | null>(null);
  preview = signal<Occurrence[] | null>(null);
  regeneration = signal<RegenerationPreview | null>(null);
  readonly regenerationLabels = {
    add: 'Hinzufügen',
    update: 'Aktualisieren',
    remove: 'Entfernen',
    unchanged: 'Unverändert',
    excluded: 'Ausgeschlossen',
    conflict: 'Konflikt',
  };
  showRegeneration(): void {
    const cycle = this.cycle();
    if (!cycle) return;
    try {
      this.regeneration.set(this.planner.regenerationPreview(cycle));
      this.preview.set(null);
      this.message.set('');
    } catch (error) {
      this.message.set((error as Error).message);
    }
  }
  regenerate(): void {
    const cycle = this.cycle();
    const preview = this.regeneration();
    if (!cycle || !preview) return;
    if (preview.rows.some((row) => row.choice === 'unresolved')) {
      this.message.set('Alle Konflikte zuerst ausdrücklich entscheiden.');
      return;
    }
    if (
      preview.rows.some((row) => row.choice === 'remove') &&
      !confirm('Die in der Vorschau ausgewählten unveränderten Einheiten entfernen?')
    )
      return;
    try {
      this.planner.regenerate(cycle, preview);
      this.selectedSession.set(null);
      this.selectedSessions.clear();
      this.regeneration.set(null);
      this.message.set('Regenerierung übernommen. Speicherstatus beachten.');
      this.tab.set('sessions');
    } catch (error) {
      this.message.set((error as Error).message);
    }
  }
  manualDraft: ManualSessionDraft = {
    name: '',
    date: '',
    startTime: '',
    plannedDuration: null,
  };
  readonly savingManualSession = signal(false);
  readonly manualSaveError = signal('');
  manualSubmitAttempted = false;
  readonly manualSessionWarnings = manualSessionWarnings;

  openManualSession(cycle: MacroCycle, dialog: HTMLDialogElement): void {
    this.manualDraft = manualSessionDraft(cycle);
    this.manualSubmitAttempted = false;
    this.manualSaveError.set('');
    dialog.showModal();
  }
  cancelManualSession(dialog: HTMLDialogElement, event?: Event): void {
    event?.preventDefault();
    if (!this.savingManualSession()) dialog.close();
  }
  manualFieldErrors(): ReturnType<typeof manualSessionErrors> {
    return this.manualSubmitAttempted ? manualSessionErrors(this.manualDraft) : {};
  }
  async saveManualSession(cycle: MacroCycle, dialog: HTMLDialogElement): Promise<void> {
    if (this.savingManualSession()) return;
    this.manualSubmitAttempted = true;
    this.manualSaveError.set('');
    const [firstInvalid] = Object.keys(this.manualFieldErrors());
    if (firstInvalid) {
      dialog
        .querySelector(`[data-field="${firstInvalid}"]`)
        ?.querySelector<HTMLElement>('input, select')
        ?.focus();
      return;
    }
    this.savingManualSession.set(true);
    try {
      const session = await this.planner.addManualSession(cycle, { ...this.manualDraft });
      dialog.close();
      this.preview.set(null);
      this.regeneration.set(null);
      this.templatePreview.set(null);
      this.openSessionEditor(session);
    } catch (error) {
      this.manualSaveError.set((error as Error).message);
    } finally {
      this.savingManualSession.set(false);
    }
  }
  selectedSession = signal<Session | null>(null);
  selectedSessions = new Set<string>();
  templatePreview = signal<{
    template: Template;
    targets: Session[];
    projected: Session[];
    mode: 'replace' | 'empty' | 'append';
  } | null>(null);
  templateId = '';
  applyMode: 'replace' | 'empty' | 'append' = 'replace';
  applyScope: 'selected' | 'slot' | 'mesocycle' | 'unplanned' = 'selected';
  targetId = '';
  templateName = '';
  message = signal('');
  readonly workspaceConfirmation = signal<string | null>(null);
  private readonly workspaceDialog =
    viewChild.required<ElementRef<HTMLDialogElement>>('workspaceDialog');
  readonly nav = [
    ['overview', 'Übersicht'],
    ['calendar', 'Kalender'],
    ['competitions', 'Wettkämpfe'],
    ['phases', 'Mesozyklen'],
    ['periods', 'Ferien & Sonderzeiträume'],
    ['slots', 'Trainingsslots'],
    ['sessions', 'Trainingseinheiten'],
    ['individual-training', 'Individualtraining'],
  ];
  ngOnInit(): void {
    void this.loadUseGoals();
    void this.planner.load();
    void this.mcp.attach();
    void this.protectNativeClose();
    void this.loadNativeVersion();
  }
  private readonly refreshAcceptedPlanning = effect(() => {
    const accepted = this.planner.planningAccepted();
    if (!accepted) return;
    untracked(() => {
      const cycle = this.cycle();
      if (cycle?.id !== accepted.macrocycleId) return;
      this.preview.set(null);
      this.regeneration.set(null);
      if (!this.trainingAreaDrafts.size) this.proposal.set(null);
      const livePhaseIds = new Set((this.proposal() ?? cycle.mesocycles).map(({ id }) => id));
      for (const id of this.trainingAreaDrafts.keys())
        if (!livePhaseIds.has(id)) this.trainingAreaDrafts.delete(id);
      this.timeline.set(null);
      const liveSessions = new Map(cycle.sessions.map((session) => [session.id, session]));
      const selected = this.selectedSession();
      if (selected) {
        const current = liveSessions.get(selected.id) ?? null;
        this.selectedSession.set(current);
        if (!current) this.contentPreview.set(null);
      }
      for (const id of this.selectedSessions)
        if (!liveSessions.has(id)) this.selectedSessions.delete(id);
    });
  });
  private async loadNativeVersion(): Promise<void> {
    if (!('__TAURI_INTERNALS__' in window)) return;
    try {
      const { isTauri } = await import('@tauri-apps/api/core');
      if (!isTauri()) return;
      const { getVersion } = await import('@tauri-apps/api/app');
      this.appVersion.set(await getVersion());
    } catch {
      this.appVersion.set('In dieser Anwendung nicht verfügbar');
    }
  }
  private async protectNativeClose(): Promise<void> {
    const { isTauri } = await import('@tauri-apps/api/core');
    if (!isTauri()) return;
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const appWindow = getCurrentWindow();
    await appWindow.onCloseRequested(async (event) => {
      event.preventDefault();
      if (!this.finishTrainingAreaEdit()) return;
      try {
        await this.planner.settled();
        await appWindow.destroy();
      } catch {
        if (
          confirm(
            'Änderungen konnten nicht gespeichert werden. Anwendung schließen und ungespeicherte Änderungen verwerfen?',
          )
        )
          await appWindow.destroy();
      }
    });
  }
  @HostListener('window:beforeunload', ['$event']) beforeUnload(event: BeforeUnloadEvent): void {
    if (
      !this.finishTrainingAreaEdit() ||
      (this.planner.ready() && this.planner.status() !== 'saved')
    ) {
      event.preventDefault();
      event.returnValue = '';
    }
  }
  cycle(): MacroCycle | undefined {
    return this.planner.workspace().cycles.find((c) => c.id === this.selectedId());
  }
  edit(): MacroCycle | undefined {
    return this.draft() ?? this.cycle();
  }
  changed(): void {
    if (!this.draft()) this.planner.changed();
    this.preview.set(null);
    this.templatePreview.set(null);
  }
  open(c: MacroCycle): void {
    if (!this.finishTrainingAreaEdit()) return;
    this.contentPreview.set(null);
    this.regeneration.set(null);
    this.timeline.set(null);
    this.timelinePhaseId = '';
    this.selectedId.set(c.id);
    this.resetFilters();
    this.selectedPhaseId.set('');
    this.draft.set(null);
    this.proposal.set(null);
    this.preview.set(null);
    this.selectedSession.set(null);
    this.tab.set('overview');
    this.selectedSessions.clear();
    this.templatePreview.set(null);
  }
  create(): void {
    if (!this.finishTrainingAreaEdit()) return;
    this.timeline.set(null);
    this.timelinePhaseId = '';
    this.regeneration.set(null);
    this.draft.set(this.planner.newCycleDraft());
    this.selectedId.set(null);
    this.tab.set('overview');
    this.message.set('');
  }
  commitDraft(): void {
    const c = this.draft();
    if (!c) return;
    try {
      this.planner.createCycle(c);
      this.draft.set(null);
      this.selectedId.set(c.id);
      this.message.set('');
    } catch (e) {
      this.message.set((e as Error).message);
    }
  }
  async deleteCycle(): Promise<void> {
    const c = this.cycle();
    if (!c) return;
    const records = c.individualPlans?.length
      ? 'Phasen, Slots, Einheiten und Individualplänen samt Aufgaben'
      : 'Phasen, Slots und Einheiten';
    if (
      !(await this.confirmWorkspaceChange(`„${c.name}“ mit allen zugehörigen ${records} löschen?`))
    )
      return;
    this.planner.deleteCycle(c);
    this.selectedId.set(null);
    this.planner.changed();
  }
  suggest(): void {
    if (!this.finishTrainingAreaEdit()) return;
    const c = this.cycle();
    if (!c) return;
    try {
      this.proposal.set(this.planner.proposal(c));
      this.timeline.set(null);
      this.timelinePhaseId = '';
    } catch (e) {
      this.message.set((e as Error).message);
    }
  }
  acceptPhases(): void {
    if (!this.finishTrainingAreaEdit()) return;
    const c = this.cycle();
    const proposal = this.proposal();
    if (!c || !proposal) return;
    if (
      c.mesocycles.length &&
      !confirm(
        'Vorhandene Mesozyklen durch diesen Vorschlag ersetzen? Einheiten bleiben erhalten und werden neu zugeordnet; bei Überlappung bleibt die Zuordnung offen.',
      )
    )
      return;
    try {
      this.planner.acceptPhases(c, proposal, true);
    } catch (e) {
      this.message.set((e as Error).message);
      return;
    }
    this.proposal.set(null);
    this.changed();
  }
  discardPhaseProposal(): void {
    if (this.finishTrainingAreaEdit()) this.proposal.set(null);
  }
  timeline = signal<TimelinePreview | null>(null);
  readonly timelineError = signal('');
  cancelTimeline(): void {
    this.timeline.set(null);
    this.timelinePhaseId = '';
    this.timelineError.set('');
  }
  timelineDate = '';
  timelineEnd = '';
  timelinePhaseId = '';
  timelineKind: TimelineOperation['kind'] = 'split';
  readonly orderedPhases = orderedPhases;
  timelinePhaseDate(phase: MesoCycle, field: 'startDate' | 'endDate'): string {
    return this.timeline()?.phases.find((p) => p.id === phase.id)?.[field] ?? phase[field];
  }
  startTimeline(m: MesoCycle, kind: 'split' | 'insert' | 'merge'): void {
    this.timelineError.set('');
    this.timeline.set(null);
    this.timelinePhaseId = m.id;
    this.timelineKind = kind;
    const defaults = timelineDefaults(this.cycle()!, m, kind);
    this.timelineDate = defaults.date;
    this.timelineEnd = defaults.end;
    if (kind === 'merge') this.prepareTimeline();
  }
  prepareTimeline(): void {
    const c = this.cycle();
    if (!c) return;
    const phases = this.orderedPhases(c);
    const other = phases[phases.findIndex((p) => p.id === this.timelinePhaseId) + 1];
    const operation: TimelineOperation =
      this.timelineKind === 'merge'
        ? { kind: 'merge', phaseId: this.timelinePhaseId, otherId: other?.id ?? '' }
        : this.timelineKind === 'split'
          ? { kind: 'split', phaseId: this.timelinePhaseId, date: this.timelineDate }
          : {
              kind: 'insert',
              phaseId: this.timelinePhaseId,
              startDate: this.timelineDate,
              endDate: this.timelineEnd,
            };
    this.showTimeline(operation);
  }
  showTimeline(operation: TimelineOperation): void {
    this.timeline.set(null);
    this.timelinePhaseId = operation.phaseId;
    this.timelineKind = operation.kind;
    this.timelineError.set('');
    try {
      this.timeline.set(timelinePreview(this.cycle()!, operation));
      this.message.set('');
    } catch (error) {
      this.timelineError.set((error as Error).message);
    }
  }
  phaseBoundary(m: MesoCycle, field: 'startDate' | 'endDate', date: string): void {
    if (this.proposal()) m[field] = date;
    else this.showTimeline({ kind: 'boundary', phaseId: m.id, field, date });
  }
  timelineSession(sessionId: string): string {
    const session = this.cycle()?.sessions.find((s) => s.id === sessionId);
    return session ? session.date + ' ' + session.name : sessionId;
  }
  timelineWarnings(): string[] {
    try {
      const projected = projectedTimeline(this.cycle()!, this.timeline()!);
      return [
        ...cycleWarnings(projected),
        ...projected.sessions.flatMap((s) => {
          const phase = projected.mesocycles.find((p) => p.id === s.mesoCycleId);
          return phase && (s.date < phase.startDate || s.date > phase.endDate)
            ? [`${s.date} ${s.name}: Zuordnung liegt außerhalb von ${phase.name}.`]
            : [];
        }),
      ];
    } catch (error) {
      return [(error as Error).message];
    }
  }
  applyTimeline(): void {
    if (!this.finishTrainingAreaEdit()) return;
    this.tryAction(() => {
      this.planner.applyTimeline(this.cycle()!, this.timeline()!);
      this.timeline.set(null);
      this.timelinePhaseId = '';
      this.preview.set(null);
      this.regeneration.set(null);
    });
  }
  addPhase(): void {
    const c = this.cycle();
    if (c) this.planner.addPhase(c);
    this.preview.set(null);
  }
  removePhase(m: MesoCycle): void {
    const c = this.cycle();
    if (c) this.showTimeline({ kind: 'delete', phaseId: m.id });
  }
  addPeriod(): void {
    const c = this.cycle();
    if (c) this.planner.addPeriod(c);
    this.preview.set(null);
  }
  removePeriod(index: number): void {
    const c = this.cycle();
    if (c) this.planner.removePeriod(c, index);
    this.preview.set(null);
  }
  addSlot(): void {
    const c = this.cycle();
    if (c) this.planner.addSlot(c);
    this.preview.set(null);
  }
  removeSlot(slotId: string, removeUntouched: boolean): void {
    const c = this.cycle();
    if (
      !c ||
      !confirm(
        removeUntouched
          ? 'Slot und unveränderte generierte Einheiten löschen? Bearbeitete Einheiten bleiben erhalten.'
          : 'Nur den Slot löschen? Alle Einheiten bleiben erhalten.',
      )
    )
      return;
    this.planner.removeSlot(c, slotId, removeUntouched);
    this.changed();
  }
  showPreview(): void {
    const c = this.cycle();
    if (!c) return;
    try {
      this.regeneration.set(null);
      this.preview.set(this.planner.preview(c));
      this.message.set('');
    } catch (e) {
      this.message.set((e as Error).message);
    }
  }
  generate(): void {
    const c = this.cycle();
    const preview = this.preview();
    if (!c || !preview) return;
    this.planner.generate(c, preview);
    this.preview.set(null);
    this.planner.changed();
    this.tab.set('sessions');
  }
  removeSession(s: Session): void {
    const c = this.cycle();
    if (!c || !confirm('Diese Trainingseinheit löschen?')) return;
    this.planner.removeSession(c, s);
    this.selectedSession.set(null);
    this.selectedSessions.delete(s.id);
    this.changed();
  }
  removeSelectedSessions(): void {
    const c = this.cycle();
    if (!c) return;
    const sessions = c.sessions.filter((s) => this.selectedSessions.has(s.id));
    if (
      !sessions.length ||
      !confirm(
        `${sessions.length} ausgewählte Trainingseinheiten löschen? Die Trainingsslots bleiben erhalten.`,
      )
    )
      return;
    for (const session of sessions) this.planner.removeSession(c, session);
    this.selectedSessions.clear();
    this.selectedSession.set(null);
    this.changed();
  }
  sessionChanged(s: Session): void {
    this.planner.sessionChanged(s);
    this.preview.set(null);
  }
  contentChanged(s: Session): void {
    this.planner.sessionChanged(s, true);
    this.preview.set(null);
  }
  appendIndividualTraining(cycle: MacroCycle, session: Session, block: Content): void {
    const text = individualTrainingContent(cycle);
    if (!text) {
      this.message.set('Für diesen Makrozyklus gibt es keine offenen oder begonnenen Aufgaben.');
      return;
    }
    block.content = [block.content, text].filter(Boolean).join('\n\n');
    this.contentChanged(session);
    this.message.set('');
  }
  addContent(s: Session): void {
    this.planner.addContent(s);
  }
  removeContent(s: Session, index: number): void {
    this.tryAction(() => this.planner.removeContent(s, index));
  }
  saveTemplate(s: Session): void {
    try {
      this.planner.saveTemplate(s, this.templateName);
      this.templateName = '';
      this.message.set('Vorlage erstellt.');
    } catch (e) {
      this.message.set((e as Error).message);
    }
  }
  templateTargets(): Session[] {
    const c = this.cycle();
    return c
      ? this.planner.templateTargets(c, this.applyScope, this.targetId, this.selectedSessions)
      : [];
  }
  apply(): void {
    const template = this.planner.workspace().templates.find((t) => t.id === this.templateId);
    const targets = this.templateTargets();
    if (!template || !targets.length) {
      this.message.set('Bitte eine Vorlage und mindestens eine Zieleinheit auswählen.');
      return;
    }
    const projected = this.planner.templateProjection(targets, template, this.applyMode);
    this.templatePreview.set({
      template: structuredClone(template),
      targets: structuredClone(targets),
      projected,
      mode: this.applyMode,
    });
  }
  acceptTemplate(): void {
    const preview = this.templatePreview();
    const c = this.cycle();
    if (!preview || !c) return;
    const targets = preview.targets.map((before) => c.sessions.find((s) => s.id === before.id));
    if (
      targets.some(
        (target, i) => !target || JSON.stringify(target) !== JSON.stringify(preview.targets[i]),
      )
    ) {
      this.message.set('Die Zieleinheiten wurden geändert. Bitte eine neue Vorschau erstellen.');
      this.templatePreview.set(null);
      return;
    }
    if (
      preview.mode === 'replace' &&
      !confirm(`Inhalte von ${targets.length} Einheiten durch „${preview.template.name}“ ersetzen?`)
    )
      return;
    try {
      this.planner.applyTemplate(targets as Session[], preview.template, preview.mode);
    } catch (e) {
      this.message.set((e as Error).message);
      return;
    }
    this.templatePreview.set(null);
    this.message.set('Vorlage angewendet.');
  }
  toggleSession(s: Session, checked: boolean): void {
    if (checked) this.selectedSessions.add(s.id);
    else this.selectedSessions.delete(s.id);
  }
  async backup(): Promise<void> {
    if (this.creatingBackup()) return;
    this.creatingBackup.set(true);
    try {
      const path = await this.planner.backup();
      this.message.set(path ? 'Backup gespeichert: ' + path : 'Backup-Erstellung abgebrochen.');
    } catch (e) {
      this.message.set((e as Error).message);
    } finally {
      this.creatingBackup.set(false);
    }
  }
  async restore(): Promise<void> {
    if (this.restoringBackup() || this.creatingBackup()) return;
    this.restoringBackup.set(true);
    try {
      const restored = await this.planner.restoreSelected(({ cycles, templates, games }) =>
        this.confirmWorkspaceChange(
          `Alle aktuellen Pläne, Vorlagen und Spiele durch ${cycles} Makrozyklen und ${templates} Vorlagen sowie ${games} Spiele aus dem Backup ersetzen? Der bisherige Stand wird als Wiederherstellungskopie gesichert.`,
        ),
      );
      if (!restored) {
        this.message.set('Backup-Wiederherstellung abgebrochen.');
        return;
      }
      this.selectedId.set(null);
      this.selectedSession.set(null);
      this.proposal.set(null);
      this.preview.set(null);
      this.message.set('Backup wiederhergestellt.');
    } catch (e) {
      this.message.set((e as Error).message);
    } finally {
      this.restoringBackup.set(false);
    }
  }
  async recover(): Promise<void> {
    if (
      !(await this.confirmWorkspaceChange(
        'Den Stand vor der letzten Backup-Wiederherstellung wiederherstellen? Der aktuelle Stand wird als Wiederherstellungskopie gesichert.',
      ))
    )
      return;
    try {
      await this.planner.recover();
      this.selectedId.set(null);
      this.selectedSession.set(null);
      this.proposal.set(null);
      this.preview.set(null);
      this.message.set('Vorheriger Stand wiederhergestellt.');
    } catch (e) {
      this.message.set((e as Error).message);
    }
  }
  private async confirmWorkspaceChange(message: string): Promise<boolean> {
    const dialog = this.workspaceDialog().nativeElement;
    if (dialog.open) return false;
    dialog.returnValue = '';
    this.workspaceConfirmation.set(message);
    try {
      dialog.showModal();
      return await new Promise<boolean>((resolve) => {
        dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), {
          once: true,
        });
      });
    } finally {
      this.workspaceConfirmation.set(null);
    }
  }
  async reload(): Promise<void> {
    if (!this.finishTrainingAreaEdit()) return;
    if (
      this.planner.ready() &&
      !confirm('Ungespeicherte Eingaben verwerfen und den gespeicherten Stand neu laden?')
    )
      return;
    location.reload();
  }
  warnings = cycleWarnings;
  contentWarnings = contentWarnings;
  phaseName(value: string | null): string {
    return this.cycle()?.mesocycles.find((m) => m.id === value)?.name ?? 'Ohne Mesozyklus';
  }
  days(c: MacroCycle): number {
    return dayCount(c.startDate, c.endDate);
  }
  date(value: string): string {
    if (!value) return '—';
    return new Date(value + 'T12:00:00Z').toLocaleDateString('de-DE', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }
  weekday(value: string): string {
    return WEEKDAYS[new Date(value + 'T12:00:00Z').getUTCDay()];
  }
  timeAt(startTime: string, offsetMinutes: number): string {
    const [hours, minutes] = startTime.split(':').map(Number);
    const total = hours * 60 + minutes + offsetMinutes;
    const days = Math.floor(total / (24 * 60));
    return (
      formatOffset(total % (24 * 60)) + (days ? ` (+${days} Tag${days === 1 ? '' : 'e'})` : '')
    );
  }
}
