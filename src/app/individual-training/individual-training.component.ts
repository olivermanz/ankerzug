import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  input,
  OnChanges,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  DEFAULT_INDIVIDUAL_TRAINING_TASK_TITLE,
  id,
  INDIVIDUAL_TRAINING_AGE_CLASS_LABELS,
  INDIVIDUAL_TRAINING_STATUS_LABELS,
  IndividualTrainingPlan,
  IndividualTrainingTask,
  MacroCycle,
  SELECTABLE_SESSION_TYPES,
  SESSION_TYPE_LABELS,
} from '../models';
import {
  defaultIndividualTrainingPdfOptions,
  IndividualTrainingPdfOptions,
} from '../pdf/individual-training-pdf-options';
import {
  individualTrainingTaskDatePreset,
  individualTrainingTaskError,
  validDate,
} from '../planning';
import { PlannerService } from '../planner.service';
import { DateFieldComponent } from '../shared/date-field.component';
import { LibraryViewDirective } from '../shared/library-view.directive';
import {
  IndividualTrainingProfileDraft,
  IndividualTrainingTaskDraft,
  individualTrainingProfileError,
  individualTrainingSummary,
  nextIndividualTrainingCycle,
} from './individual-training';

type Confirmation =
  | { kind: 'delete-plan'; id: string; title: string; text: string }
  | { kind: 'delete-task'; id: string; planId: string; title: string; text: string }
  | { kind: 'transfer'; id: string; title: string; text: string };

@Component({
  selector: 'app-individual-training',
  imports: [DateFieldComponent, FormsModule, LibraryViewDirective],
  templateUrl: './individual-training.component.html',
  styleUrl: './individual-training.component.css',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class IndividualTrainingComponent implements OnChanges {
  readonly cycle = input.required<MacroCycle>();
  private readonly planner = inject(PlannerService);
  private readonly overviewView = viewChild.required<LibraryViewDirective>('overviewView');
  private readonly tasksView = viewChild<LibraryViewDirective>('tasksView');
  private readonly addPlanButton = viewChild<ElementRef<HTMLButtonElement>>('addPlan');
  private readonly addTaskButton = viewChild<ElementRef<HTMLButtonElement>>('addTask');
  private readonly confirmDialog =
    viewChild.required<ElementRef<HTMLDialogElement>>('confirmDialog');
  private readonly pdfDialog = viewChild.required<ElementRef<HTMLDialogElement>>('pdfDialog');

  readonly profile = signal<IndividualTrainingProfileDraft | null>(null);
  readonly task = signal<IndividualTrainingTaskDraft | null>(null);
  readonly profileError = signal<string | null>(null);
  readonly taskError = signal<string | null>(null);
  readonly operationError = signal<string | null>(null);
  readonly notice = signal<string | null>(null);
  readonly confirmation = signal<Confirmation | null>(null);
  readonly pdfOptions = signal<IndividualTrainingPdfOptions | null>(null);
  readonly pdfError = signal<string | null>(null);
  readonly exporting = signal(false);
  readonly transferring = signal(false);
  readonly draggingTask = signal<string | null>(null);
  readonly dropTarget = signal<string | null>(null);
  readonly ageClasses = Object.entries(INDIVIDUAL_TRAINING_AGE_CLASS_LABELS);
  readonly statuses = Object.keys(INDIVIDUAL_TRAINING_STATUS_LABELS) as Array<
    IndividualTrainingTask['status']
  >;
  readonly statusLabels = INDIVIDUAL_TRAINING_STATUS_LABELS;
  readonly sessionTypes = SELECTABLE_SESSION_TYPES;
  readonly sessionTypeLabels = SESSION_TYPE_LABELS;
  readonly taskDurationWeeks = [1, 2, 4] as const;
  readonly profileTextOptions = { updateOn: 'blur' } as const;

  ngOnChanges(): void {
    this.profile.set(null);
    this.task.set(null);
    this.profileError.set(null);
    this.taskError.set(null);
    this.operationError.set(null);
    this.notice.set(null);
  }

  plans(): readonly IndividualTrainingPlan[] {
    return this.cycle().individualPlans ?? [];
  }
  selectedPlan(): IndividualTrainingPlan | undefined {
    const planId = this.profile()?.id;
    return this.plans().find((plan) => plan.id === planId);
  }
  taskPersisted(): boolean {
    const taskId = this.task()?.id;
    return this.selectedPlan()?.tasks.some((task) => task.id === taskId) ?? false;
  }
  summary(plan: IndividualTrainingPlan) {
    return individualTrainingSummary(this.cycle(), plan);
  }
  nextCycle(): MacroCycle | undefined {
    return nextIndividualTrainingCycle(this.cycle(), this.planner.workspace().cycles);
  }

  openProfile(trigger: HTMLButtonElement, plan?: IndividualTrainingPlan): void {
    this.overviewView().open(trigger);
    this.profile.set(
      plan
        ? { id: plan.id, name: plan.name, bowClass: plan.bowClass, ageClass: plan.ageClass }
        : { id: id(), name: '', bowClass: '', ageClass: '' },
    );
    this.profileError.set(null);
    this.operationError.set(null);
    this.notice.set(null);
  }
  closeProfile(): void {
    if (this.profileError() && this.selectedPlan()) return;
    this.discardProfile();
  }
  discardProfile(): void {
    this.overviewView().back();
    this.profile.set(null);
    this.profileError.set(null);
  }
  editProfile(changes: Partial<IndividualTrainingProfileDraft>): void {
    const profile = this.profile();
    if (!profile) return;
    this.profile.set({ ...profile, ...changes });
    if (this.selectedPlan()) this.saveProfile();
    else this.profileError.set(null);
  }
  saveProfile(): void {
    const profile = this.profile();
    if (!profile) return;
    const error = individualTrainingProfileError(profile, this.plans());
    this.profileError.set(error);
    if (error || !profile.ageClass) return;
    this.planner.saveIndividualTrainingProfile(this.cycle().id, {
      ...profile,
      ageClass: profile.ageClass,
    });
  }

  openTask(trigger: HTMLButtonElement, task?: IndividualTrainingTask): void {
    this.tasksView()?.open(trigger);
    this.task.set(
      task
        ? { ...task }
        : {
            id: id(),
            title: DEFAULT_INDIVIDUAL_TRAINING_TASK_TITLE,
            startDate: null,
            endDate: null,
            arrowCount: null,
            description: '',
            sessionType: '',
            status: 'open',
          },
    );
    this.taskError.set(null);
    this.operationError.set(null);
    this.notice.set(null);
  }
  closeTask(): void {
    this.tasksView()?.back();
    this.task.set(null);
    this.taskError.set(null);
  }
  applyTaskDatePreset(weeks: (typeof this.taskDurationWeeks)[number]): void {
    const plan = this.selectedPlan();
    if (!plan || !this.task() || this.taskPersisted()) return;
    const dates = individualTrainingTaskDatePreset(this.cycle().startDate, plan.tasks, weeks);
    if (dates) this.editTask(dates);
    else this.taskError.set('Der gewählte Zeitraum liegt außerhalb des gültigen Datumsbereichs.');
  }
  editTask(changes: Partial<IndividualTrainingTaskDraft>): void {
    const task = this.task();
    if (!task) return;
    const updated = { ...task, ...changes };
    this.task.set(updated);
    if (this.taskPersisted()) this.persistTask(updated);
    else this.taskError.set(null);
  }
  saveNewTask(): void {
    const task = this.task();
    if (task && !this.taskPersisted() && this.persistTask(task)) this.closeTask();
  }
  private persistTask(task: IndividualTrainingTaskDraft): boolean {
    const plan = this.selectedPlan();
    if (!plan) return false;
    const error = individualTrainingTaskError(task);
    this.taskError.set(error);
    if (error || !task.sessionType) return false;
    this.planner.saveIndividualTrainingTask(this.cycle().id, plan.id, {
      ...task,
      sessionType: task.sessionType,
    });
    return true;
  }
  editArrowCount(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.editTask({
      arrowCount: input.value === '' && !input.validity.badInput ? null : input.valueAsNumber,
    });
  }

  reorder(taskId: string, index: number): void {
    const plan = this.selectedPlan();
    if (!plan) return;
    this.planner.reorderIndividualTrainingTask(this.cycle().id, plan.id, taskId, index);
  }
  startDrag(event: DragEvent, taskId: string): void {
    if (!event.dataTransfer) return;
    this.draggingTask.set(taskId);
    event.dataTransfer.setData('text/plain', taskId);
    event.dataTransfer.effectAllowed = 'move';
  }
  dragOver(event: DragEvent, target: string): void {
    const source = this.draggingTask();
    if (!source || source === target || !event.dataTransfer) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    this.dropTarget.set(target);
  }
  drop(event: DragEvent, index: number): void {
    event.preventDefault();
    const taskId = this.draggingTask();
    this.endDrag();
    if (taskId) this.reorder(taskId, index);
  }
  endDrag(): void {
    this.draggingTask.set(null);
    this.dropTarget.set(null);
  }

  confirmPlanDeletion(plan: IndividualTrainingPlan): void {
    this.openConfirmation({
      kind: 'delete-plan',
      id: plan.id,
      title: 'Schützen löschen',
      text: `Soll „${plan.name}“ mit allen Aufgaben gelöscht werden?`,
    });
  }
  confirmTaskDeletion(plan: IndividualTrainingPlan, task: IndividualTrainingTask): void {
    this.openConfirmation({
      kind: 'delete-task',
      id: task.id,
      planId: plan.id,
      title: 'Aufgabe löschen',
      text: 'Soll diese Aufgabe gelöscht werden?',
    });
  }
  confirmTransfer(): void {
    const destination = this.nextCycle();
    if (!destination || this.transferring()) return;
    this.openConfirmation({
      kind: 'transfer',
      id: destination.id,
      title: 'Aufgaben übernehmen',
      text: `Wollen Sie offene und begonnene Aufgaben in den Makrozyklus „${destination.name}“ übernehmen? Alle betroffenen Aufgaben werden in den nächsten Zyklus verschoben.`,
    });
  }
  private openConfirmation(confirmation: Confirmation): void {
    this.confirmation.set(confirmation);
    this.confirmDialog().nativeElement.showModal();
  }
  closeConfirmation(): void {
    this.confirmDialog().nativeElement.close();
    this.confirmation.set(null);
  }
  async acceptConfirmation(): Promise<void> {
    const confirmation = this.confirmation();
    this.closeConfirmation();
    if (!confirmation) return;
    this.operationError.set(null);
    this.notice.set(null);
    const cycleId = this.cycle().id;
    switch (confirmation.kind) {
      case 'delete-plan':
        this.planner.deleteIndividualTrainingPlan(cycleId, confirmation.id);
        this.addPlanButton()?.nativeElement.focus();
        break;
      case 'delete-task':
        this.planner.deleteIndividualTrainingTask(cycleId, confirmation.planId, confirmation.id);
        this.addTaskButton()?.nativeElement.focus();
        break;
      case 'transfer':
        this.transferring.set(true);
        try {
          const moved = await this.planner.transferIndividualTrainingTasks(
            cycleId,
            confirmation.id,
          );
          this.notice.set(
            moved === 0
              ? 'Es gibt keine offenen oder begonnenen Aufgaben.'
              : moved === 1
                ? 'Eine Aufgabe wurde übernommen.'
                : `${moved} Aufgaben wurden übernommen.`,
          );
        } catch (error) {
          this.operationError.set((error as Error).message);
        } finally {
          this.transferring.set(false);
        }
        break;
    }
  }

  openPdf(plan: IndividualTrainingPlan): void {
    if (this.exporting()) return;
    this.pdfOptions.set(defaultIndividualTrainingPdfOptions(plan));
    this.pdfError.set(null);
    this.pdfDialog().nativeElement.showModal();
  }
  closePdf(): void {
    this.pdfDialog().nativeElement.close();
    this.pdfOptions.set(null);
    this.pdfError.set(null);
  }
  async exportPdf(): Promise<void> {
    const plan = this.selectedPlan();
    const options = this.pdfOptions();
    if (!plan || !options || this.exporting()) return;
    if (
      (options.startDate !== null && !validDate(options.startDate)) ||
      (options.endDate !== null && !validDate(options.endDate))
    ) {
      this.pdfError.set('Bitte gültige Daten für den Zeitraum eingeben.');
      return;
    }
    if (
      options.startDate !== null &&
      options.endDate !== null &&
      options.startDate > options.endDate
    ) {
      this.pdfError.set('Das Ende des Zeitraums darf nicht vor dem Beginn liegen.');
      return;
    }
    this.closePdf();
    this.exporting.set(true);
    this.operationError.set(null);
    try {
      await this.planner.exportIndividualTrainingPdf(this.cycle().id, plan.id, options);
    } catch (error) {
      this.operationError.set((error as Error).message || 'PDF konnte nicht geöffnet werden.');
    } finally {
      this.exporting.set(false);
    }
  }

  date(value: string | null): string {
    if (value === null) return '—';
    const [year, month, day] = value.split('-');
    return `${day}.${month}.${year}`;
  }
}
