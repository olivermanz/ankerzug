import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataAccessService } from '../data-access.service';
import { IndividualTrainingTask, SaveInput, Snapshot } from '../models';
import { PlannerService } from '../planner.service';
import { newCycle } from '../planning';
import { IndividualTrainingComponent } from './individual-training.component';

const task = (
  id: string,
  fields: Partial<IndividualTrainingTask> = {},
): IndividualTrainingTask => ({
  id,
  title: id,
  description: id,
  arrowCount: 0,
  startDate: '2026-10-10',
  endDate: '2026-10-17',
  sessionType: 'ET',
  status: 'started',
  ...fields,
});

describe('Individualtraining UI', () => {
  let fixture: ComponentFixture<IndividualTrainingComponent>;
  let root: HTMLElement;
  let planner: PlannerService;
  let stored: Snapshot;
  let save: ReturnType<typeof vi.fn>;
  let exportSessionPdf: ReturnType<typeof vi.fn>;
  let dialog: PropertyDescriptor | undefined;
  let closeDialog: PropertyDescriptor | undefined;

  const render = async () => {
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const button = (text: string): HTMLButtonElement => {
    const result = Array.from(root.querySelectorAll('button')).find(
      (candidate) =>
        !candidate.closest('[inert],dialog:not([open])') &&
        (candidate.textContent?.trim() === text || candidate.getAttribute('aria-label') === text),
    );
    expect(result, `button: ${text}`).toBeDefined();
    return result!;
  };
  const click = async (target: HTMLButtonElement | string) => {
    const selected = typeof target === 'string' ? button(target) : target;
    expect(selected.disabled).toBe(false);
    selected.click();
    await render();
  };
  const field = (label: string) => {
    const result = Array.from(root.querySelectorAll('label')).find(
      (candidate) =>
        candidate.firstChild?.textContent?.trim() === label &&
        !candidate.closest('[inert],dialog:not([open])'),
    )?.control as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | undefined;
    expect(result, `field: ${label}`).toBeDefined();
    return result!;
  };
  const fill = async (label: string, value: string) => {
    const control = field(label);
    control.value = value;
    control.dispatchEvent(
      new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }),
    );
    if (label === 'Name' || label === 'Bogenklasse') control.dispatchEvent(new Event('blur'));
    await render();
  };

  beforeEach(async () => {
    dialog = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
    closeDialog = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.open = true;
        },
      },
      close: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.open = false;
          this.dispatchEvent(new Event('close'));
        },
      },
    });
    const source = newCycle();
    source.name = 'Halle';
    source.endDate = '2026-12-06';
    source.competitions[0].date = source.endDate;
    source.competitions[0].name = 'Landesmeisterschaft';
    stored = { revision: 1, workspace: { cycles: [source], templates: [] } };
    save = vi.fn(async (input: SaveInput) => {
      stored = {
        revision: input.expectedRevision + 1,
        workspace: structuredClone(input.workspace),
      };
      return stored;
    });
    exportSessionPdf = vi.fn().mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      imports: [IndividualTrainingComponent],
      providers: [
        {
          provide: DataAccessService,
          useValue: { load: async () => structuredClone(stored), save, exportSessionPdf },
        },
      ],
    });
    planner = TestBed.inject(PlannerService);
    await planner.load();
    fixture = TestBed.createComponent(IndividualTrainingComponent);
    fixture.componentRef.setInput('cycle', planner.workspace().cycles[0]);
    root = fixture.nativeElement as HTMLElement;
    await render();
  });

  afterEach(() => {
    fixture.destroy();
    TestBed.resetTestingModule();
    if (dialog) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', dialog);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    if (closeDialog) Object.defineProperty(HTMLDialogElement.prototype, 'close', closeDialog);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
  });

  async function addArcher(): Promise<void> {
    await click('Schützen hinzufügen');
    await fill('Name', ' Käthe ');
    await fill('Bogenklasse', 'Recurve');
    await fill('Altersklasse', 'master');
    await click('Schützen anlegen');
  }

  it('requires explicit creation, then autosaves valid edits and preserves zero', async () => {
    await addArcher();
    const savedPlan = () => stored.workspace.cycles[0].individualPlans![0];
    expect(savedPlan()).toMatchObject({ name: 'Käthe', ageClass: 'master' });
    expect(savedPlan().tasks).toEqual([]);
    save.mockClear();

    await click('Aufgabe hinzufügen');
    expect(root.querySelector('[aria-label="Aufgabendetails"] .section-heading button')).toBeNull();
    await click('Speichern');
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Einheitentyp');
    await fill('Beschreibung (optional)', 'Entwurf');
    await fill('Einheitentyp', 'ET');
    expect(save).not.toHaveBeenCalled();
    await click('Abbrechen');
    expect(savedPlan().tasks).toEqual([]);
    expect(document.activeElement).toBe(button('Aufgabe hinzufügen'));

    await click('Aufgabe hinzufügen');
    expect(field('Beschreibung (optional)').value).toBe('');
    expect(field('Titel').value).toBe('Aufgabe');
    await fill('Titel', '  ');
    await click('Speichern');
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Titel eingeben');
    await fill('Titel', 'x'.repeat(121));
    await click('Speichern');
    expect(root.querySelector('[role=alert]')?.textContent).toContain('120');
    await fill('Titel', 'Videoanalyse');
    await fill('Einheitentyp', 'ET');
    expect(save).not.toHaveBeenCalled();
    await click('Speichern');
    expect(save).toHaveBeenCalledOnce();
    expect(savedPlan().tasks).toHaveLength(1);
    expect(savedPlan().tasks[0]).toMatchObject({
      title: 'Videoanalyse',
      description: '',
      status: 'open',
      startDate: null,
      endDate: null,
      arrowCount: null,
    });
    expect(document.activeElement).toBe(button('Aufgabe hinzufügen'));
    const savedCard = root.querySelector<HTMLButtonElement>('.task-card')!;
    expect(savedCard.querySelector('strong')?.textContent).toBe('Videoanalyse');
    expect(savedCard.querySelector('.task-description')).toBeNull();
    await click(savedCard);
    expect(field('Titel').value).toBe('Videoanalyse');
    await fill('Beschreibung (optional)', 'Videoablauf besprechen');
    expect(savedPlan().tasks[0].description).toBe('Videoablauf besprechen');
    await fill('Beschreibung (optional)', '');
    expect(savedPlan().tasks[0].description).toBe('');
    expect(root.querySelector('.task-form-actions')).toBeNull();
    await fill('Pfeilzahl', '0');
    await fill('Beginn', '01.09.2026');
    await fill('Status', 'started');
    await fill('Titel', 'Videoauswertung');
    expect(savedPlan().tasks[0]).toMatchObject({
      title: 'Videoauswertung',
      arrowCount: 0,
      startDate: '2026-09-01',
      status: 'started',
    });
    const followingSave = save.mock.calls.length;
    await fill('Pfeilzahl', '5001');
    expect(save).toHaveBeenCalledTimes(followingSave);
    expect(root.querySelector('[role=alert]')?.textContent).toContain('5000');
    await click('Ungültige Eingaben verwerfen');
    expect(root.querySelector('.task-card')?.textContent).toContain('Pfeilzahl 0');
    expect(document.activeElement).toBe(savedCard);
    await click('← Zurück');
    expect(document.activeElement).toBe(button('Schützen hinzufügen'));
    expect(root.querySelector('.archer-warnings')?.textContent).toContain('vor dem Makrozyklus');
  });

  it('offers date presets only when adding and uses the last available end date in list order', async () => {
    await addArcher();
    const cycle = planner.workspace().cycles[0];
    const plan = cycle.individualPlans![0];
    const addTask = (item: IndividualTrainingTask) =>
      planner.saveIndividualTrainingTask(cycle.id, plan.id, item);
    addTask(task('Nur Beginn', { endDate: null }));
    await render();

    await click('Aufgabe hinzufügen');
    await click('+1W');
    expect(field('Beginn').value).toBe('28.09.2026');
    expect(field('Ende').value).toBe('05.10.2026');
    await click('Abbrechen');

    addTask(task('Späteres Enddatum', { endDate: '2026-11-18' }));
    addTask(task('Letztes Enddatum in der Liste', { startDate: null, endDate: '2026-10-24' }));
    addTask(task('Ohne Datum', { startDate: null, endDate: null }));
    await render();
    await click('Aufgabe hinzufügen');
    await click('+2W');
    expect(field('Beginn').value).toBe('24.10.2026');
    expect(field('Ende').value).toBe('07.11.2026');
    await click('+4W');
    expect(field('Beginn').value).toBe('24.10.2026');
    expect(field('Ende').value).toBe('21.11.2026');
    await fill('Beschreibung (optional)', 'Neue Aufgabe');
    await fill('Einheitentyp', 'ET');
    await click('Speichern');
    await planner.settled();
    expect(stored.workspace.cycles[0].individualPlans![0].tasks.at(-1)).toMatchObject({
      description: 'Neue Aufgabe',
      startDate: '2026-10-24',
      endDate: '2026-11-21',
    });
    expect(root.querySelector('.task-date-presets')).toBeNull();
    await click(root.querySelector<HTMLButtonElement>('.task-card')!);
    expect(root.querySelector('.task-date-presets')).toBeNull();
  });

  it('reorders independently of dates, prepares PDF options, and requires deletion confirmation', async () => {
    await addArcher();
    const cycle = planner.workspace().cycles[0];
    const plan = cycle.individualPlans![0];
    planner.saveIndividualTrainingTask(cycle.id, plan.id, task('Erste Aufgabe'));
    planner.saveIndividualTrainingTask(
      cycle.id,
      plan.id,
      task('Zweite Aufgabe', { startDate: null, endDate: null, status: 'completed' }),
    );
    await render();
    await planner.settled();
    const list = root.querySelector('.task-list')!;
    const [first, second] = list.children;
    expect(list.children).toHaveLength(2);
    for (const card of [first, second]) {
      expect(card.querySelector(':scope > button.task-card')).toBeTruthy();
      expect(card.querySelectorAll(':scope > .task-actions > button > svg')).toHaveLength(3);
    }
    expect(button('Aufgabe 1 nach oben verschieben').disabled).toBe(true);
    expect(button('Aufgabe 2 nach unten verschieben').disabled).toBe(true);
    await click('Aufgabe 2 nach oben verschieben');
    const savedTasks = () => stored.workspace.cycles[0].individualPlans![0].tasks;
    expect(savedTasks().map(({ id }) => id)).toEqual(['Zweite Aufgabe', 'Erste Aufgabe']);
    expect(root.querySelector('[aria-label="Aufgabendetails"]')).toBeNull();
    await click('Aufgabe 1 nach unten verschieben');
    expect(savedTasks().map(({ id }) => id)).toEqual(['Erste Aufgabe', 'Zweite Aufgabe']);
    expect(root.querySelector('[aria-label="Aufgabendetails"]')).toBeNull();
    await click('Aufgabe 2 nach oben verschieben');
    const dataTransfer = { setData: vi.fn(), effectAllowed: 'none', dropEffect: 'none' };
    const drag = (name: string) =>
      Object.assign(new Event(name, { bubbles: true, cancelable: true }), { dataTransfer });
    first.dispatchEvent(drag('dragstart'));
    const enter = drag('dragenter');
    second.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(dataTransfer.dropEffect).toBe('move');
    second.dispatchEvent(drag('drop'));
    await render();
    expect(savedTasks().map(({ id }) => id)).toEqual(['Erste Aufgabe', 'Zweite Aufgabe']);
    await click('PDF Export');
    expect(field('Von').value).toBe('10.10.2026');
    expect(field('Bis').value).toBe('17.10.2026');
    const checks = Array.from(
      root.querySelectorAll<HTMLInputElement>('dialog[open] [type=checkbox]'),
    );
    expect(checks.map((check) => check.checked)).toEqual([true, true, true, false]);
    await click('Abbrechen');
    expect(exportSessionPdf).not.toHaveBeenCalled();
    await click('PDF Export');
    await click('Okay');
    await vi.waitFor(() => expect(exportSessionPdf).toHaveBeenCalledOnce());
    await render();
    await click('Aufgabe 1 löschen');
    expect(root.querySelector('dialog[open] h2')?.textContent).toBe('Aufgabe löschen');
    expect(root.querySelector('[aria-label="Aufgabendetails"]')).toBeNull();
    await click('Abbrechen');
    expect(savedTasks()).toHaveLength(2);
    await click(first.querySelector<HTMLButtonElement>('.task-card')!);
    expect(field('Beschreibung (optional)').value).toBe('Erste Aufgabe');
    await click('← Zurück');
    await click('Aufgabe 1 löschen');
    await click('Okay');
    expect(savedTasks().map(({ id }) => id)).toEqual(['Zweite Aufgabe']);
    expect(document.activeElement).toBe(button('Aufgabe hinzufügen'));
    await click('← Zurück');
    await click('Käthe löschen');
    await click('Okay');
    expect(stored.workspace.cycles[0].individualPlans).toBeUndefined();
  });

  it('keeps the PDF date picker open when clicking the month arrows in a modal', async () => {
    await addArcher();
    const cycle = planner.workspace().cycles[0];
    planner.saveIndividualTrainingTask(cycle.id, cycle.individualPlans![0].id, task('Aufgabe'));
    await render();
    await click('PDF Export');

    for (const [label, selected] of [
      ['Von', '10.10.2026'],
      ['Bis', '17.10.2026'],
    ]) {
      await click(`Kalender öffnen: ${label}`);
      const calendar = root.querySelector(`[aria-label="Datum wählen: ${label}"]`)!;
      await vi.waitFor(() =>
        expect(document.activeElement).toBe(calendar.querySelector('button.selected')),
      );
      for (const [arrow, month] of [
        ['Vorheriger Monat', 'September 2026'],
        ['Nächster Monat', 'Oktober 2026'],
      ]) {
        const navigation = button(arrow);
        const pressed = navigation.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
        );
        // Model the modal taking focus when the mouse press does not focus the button.
        if (pressed) {
          button('Abbrechen').focus();
          await render();
        }
        await click(navigation);
        expect(calendar.isConnected).toBe(true);
        expect(calendar.querySelector('[aria-live]')?.textContent).toBe(month);
        expect(document.activeElement).toBe(navigation);
        expect(field(label).value).toBe(selected);
      }
      await click('Schließen');
    }
  });

  it('rejects a duplicate name at the end of editing without saving intermediate prefixes', async () => {
    await addArcher();
    const cycle = planner.workspace().cycles[0];
    planner.saveIndividualTrainingProfile(cycle.id, {
      id: 'existing-plan',
      name: 'Maria',
      bowClass: 'Recurve',
      ageClass: 'senior',
    });
    await render();
    await planner.settled();
    save.mockClear();
    const name = field('Name');
    name.value = 'Mar';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    await render();
    expect(save).not.toHaveBeenCalled();
    await fill('Name', 'Maria');
    expect(root.querySelector('[role=alert]')?.textContent).toContain('bereits vergeben');
    expect(save).not.toHaveBeenCalled();
    expect(stored.workspace.cycles[0].individualPlans?.map((plan) => plan.name)).toEqual([
      'Käthe',
      'Maria',
    ]);
  });

  it('moves pending tasks in one save after confirmation and preserves the matched profile', async () => {
    const transferLabel = 'Aufgaben in den nächsten Makrozyklus übernehmen';
    const transferHint = () => root.querySelector('#individual-transfer-requirement');
    expect(button(transferLabel).disabled).toBe(true);
    expect(transferHint()?.textContent).toContain('am Enddatum dieses Zyklus oder später');
    await addArcher();
    const source = planner.workspace().cycles[0];
    const sourcePlan = source.individualPlans![0];
    planner.saveIndividualTrainingTask(source.id, sourcePlan.id, task('pending'));
    planner.saveIndividualTrainingTask(
      source.id,
      sourcePlan.id,
      task('done', { status: 'completed' }),
    );
    const destination = newCycle();
    destination.name = 'Frühjahr';
    destination.startDate = source.endDate;
    destination.endDate = '2027-03-16';
    destination.competitions[0].date = '2027-03-16';
    destination.competitions[0].name = 'Frühjahrswettkampf';
    planner.createCycle(destination);
    planner.saveIndividualTrainingProfile(destination.id, {
      id: 'existing-plan',
      name: sourcePlan.name,
      bowClass: 'Blankbogen',
      ageClass: 'senior',
    });
    await render();
    await planner.settled();
    await click('← Zurück');
    expect(transferHint()).toBeNull();
    save.mockClear();
    await click(transferLabel);
    expect(root.querySelector('dialog[open]')?.textContent).toContain('Frühjahr');
    await click('Abbrechen');
    expect(save).not.toHaveBeenCalled();
    await click(transferLabel);
    await click('Okay');
    expect(save).toHaveBeenCalledOnce();
    expect(stored.workspace.cycles[0].individualPlans![0].tasks.map(({ id }) => id)).toEqual([
      'done',
    ]);
    expect(stored.workspace.cycles[1].individualPlans![0]).toMatchObject({
      id: 'existing-plan',
      bowClass: 'Blankbogen',
      ageClass: 'senior',
      tasks: [{ id: 'pending', startDate: '2026-10-10' }],
    });
  });
});
