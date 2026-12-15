import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppComponent } from './app.component';
import { DataAccessService } from './data-access.service';
import { Backup, TRAINING_AREAS, UNIT_TYPES, SaveInput, Snapshot, Template } from './models';
import compatibilityBackup from '../../fixtures/workspace-v2.json';
import { PlannerService } from './planner.service';
import { localDate, newContent, newCycle, newTemplate } from './planning';
import { newGame } from './games/games';
import { applyRegeneration, regenerationPreview } from './regeneration';

describe('MVP UI acceptance', () => {
  let fixture: ComponentFixture<AppComponent>;
  let stored: Snapshot;
  let access: {
    load: ReturnType<typeof vi.fn>;
    save: ReturnType<typeof vi.fn>;
    backup: ReturnType<typeof vi.fn>;
    selectBackup: ReturnType<typeof vi.fn>;
    discardZipBackup: ReturnType<typeof vi.fn>;
    readBackupPdf: ReturnType<typeof vi.fn>;
    applyZipBackup: ReturnType<typeof vi.fn>;
    loadWelcomeModalVersion: ReturnType<typeof vi.fn>;
    loadUseGoals: ReturnType<typeof vi.fn>;
    saveUseGoals: ReturnType<typeof vi.fn>;
  };
  async function render(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }
  async function click(text: string): Promise<void> {
    await render();
    const button = [
      ...(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>),
    ].find((b) => !b.closest('[inert],dialog:not([open])') && b.textContent?.trim() === text);
    expect(button, `Button ${text}`).toBeDefined();
    button!.click();
    await render();
  }
  async function fill(label: string, value: string, index = 0): Promise<void> {
    await render();
    const labels = [
      ...(fixture.nativeElement.querySelectorAll('label') as NodeListOf<HTMLLabelElement>),
    ].filter((l) => !l.closest('[inert]') && l.firstChild?.textContent?.trim() === label);
    const input = labels[index]?.control as HTMLInputElement;
    expect(input, `Input ${label}`).toBeTruthy();
    input.value =
      input.tagName === 'SELECT'
        ? ([...(input as unknown as HTMLSelectElement).options].find(
            (o) => o.text.trim() === value || o.value === value,
          )?.value ?? value)
        : value;
    input.dispatchEvent(
      new Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }),
    );
    await render();
  }
  beforeEach(async () => {
    stored = { revision: 0, workspace: { cycles: [], templates: [] } };
    access = {
      loadWelcomeModalVersion: vi.fn().mockResolvedValue(1),
      loadUseGoals: vi.fn().mockResolvedValue(true),
      saveUseGoals: vi.fn().mockResolvedValue(undefined),
      load: vi.fn().mockImplementation(async () => structuredClone(stored)),
      save: vi.fn().mockImplementation(async (input: SaveInput) => {
        stored = {
          revision: input.expectedRevision + 1,
          workspace: structuredClone(input.workspace),
        };
        return structuredClone(stored);
      }),
      backup: vi.fn().mockResolvedValue('/chosen/ankerzug.ankerzug.zip'),
      selectBackup: vi.fn().mockResolvedValue(null),
      discardZipBackup: vi.fn().mockResolvedValue(undefined),
      readBackupPdf: vi.fn(),
      applyZipBackup: vi.fn(),
    };
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [{ provide: DataAccessService, useValue: access }],
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fixture = TestBed.createComponent(AppComponent);
    await render();
    const workspaceDialog = fixture.nativeElement.querySelector(
      'dialog[aria-labelledby="workspace-confirmation-title"]',
    ) as HTMLDialogElement;
    workspaceDialog.showModal = () => (workspaceDialog.open = true);
    workspaceDialog.close = (value = '') => {
      workspaceDialog.returnValue = value;
      workspaceDialog.open = false;
      workspaceDialog.dispatchEvent(new Event('close'));
    };
  });

  it('saves mesocycle targets on blur and blocks navigation until a draft is valid', async () => {
    const app = fixture.componentInstance;
    const cycle = newCycle(undefined, '2026-10-12');
    cycle.name = 'Zielwerttest';
    cycle.competitions[0].name = 'Hauptwettkampf';
    app.planner.workspace().cycles.push(cycle);
    app.open(cycle);
    fixture.changeDetectorRef.markForCheck();
    await click('Mesozyklen');
    await click('＋ Manuell anlegen');
    const [phase] = cycle.mesocycles;
    await fill('Trainingsbereich hinzufügen', 'Techniktraining');
    await fill('Trainingsbereich hinzufügen', 'Taktiktraining');
    expect(phase.trainingAreaTargets?.map(({ percent }) => percent)).toEqual([0, 0]);

    const root = fixture.nativeElement as HTMLElement;
    for (const row of root.querySelectorAll('.training-area-target')) {
      expect([...row.children].map(({ tagName }) => tagName)).toEqual(['INPUT', 'LABEL', 'BUTTON']);
    }
    const inputs = () => [
      ...root.querySelectorAll<HTMLInputElement>('.training-area-target-input'),
    ];
    const blur = async (index: number) => {
      inputs()[index].dispatchEvent(new Event('blur'));
      await render();
    };
    await fill('Techniktraining (%)', '60');
    expect(phase.trainingAreaTargets?.[0].percent).toBe(0);
    await blur(0);
    expect(phase.trainingAreaTargets?.[0].percent).toBe(60);
    await fill('Taktiktraining (%)', '40,01');
    expect(root.querySelector('.training-area-targets [role="alert"]')).toBeNull();
    await blur(1);
    expect(root.querySelector('.training-area-targets [role="alert"]')?.textContent).toContain(
      'höchstens 100 %',
    );
    await click('Mesozyklus-Ansicht öffnen');
    await click('Einstellungen');
    expect(app.tab()).toBe('phases');
    expect(phase.trainingAreaTargets?.[1].percent).toBe(0);

    await fill('Taktiktraining (%)', ' 40.00 ');
    await blur(1);
    expect(inputs()[1].value).toBe('40');
    expect(root.querySelector('.training-area-targets [role="alert"]')).toBeNull();
    root.querySelector<HTMLButtonElement>('[aria-label="Taktiktraining entfernen"]')!.click();
    await render();
    expect(phase.trainingAreaTargets?.map(({ percent }) => percent)).toEqual([60]);
    await click('Übersicht');
    expect(app.tab()).toBe('overview');
    const target = root.querySelector<HTMLElement>('.mesocycle-comparison-bar.is-target')!;
    const planned = target.nextElementSibling?.nextElementSibling;
    expect(target.querySelector<HTMLElement>('.mesocycle-composition-segment')?.style.width).toBe(
      '60%',
    );
    expect(planned?.querySelector('.mesocycle-composition-segment')).toBeNull();
    expect(planned?.textContent?.trim()).toBe('Keine Inhalte mit Trainingsbereich geplant');
  });
  afterEach(() => {
    fixture.destroy();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });
  it('prefills a new cycle from the latest end date, regardless of workspace order', async () => {
    const planner = TestBed.inject(PlannerService);
    const root = fixture.nativeElement as HTMLElement;
    const dateField = (label: string) =>
      root.querySelector<HTMLInputElement>(`app-date-field[label="${label}"] input`)!.value;
    await click('Ersten Makrozyklus erstellen →');
    expect(dateField('Trainingsstart *')).toBe('28.09.2026');
    expect(dateField('Planungsende *')).toBe('28.03.2027');

    const latest = newCycle(undefined, '2026-02-28');
    latest.name = 'Letzte Saison';
    latest.endDate = '2026-08-31';
    latest.competitions[0].name = 'Sommerfinale';
    const earlier = newCycle(undefined, '2025-09-01');
    earlier.name = 'Frühere Saison';
    earlier.competitions[0].name = 'Winterfinale';
    stored.workspace.cycles = [latest, earlier];
    await planner.load();
    await render();
    root.querySelectorAll<HTMLButtonElement>('.cycle-link')[1].click();
    await click('＋ Makrozyklus erstellen');

    expect(dateField('Trainingsstart *')).toBe('31.08.2026');
    expect(dateField('Planungsende *')).toBe('28.02.2027');
    expect(dateField('Wettkampftag *')).toBe('28.02.2027');

    await fill('Name des Makrozyklus *', 'Neue Saison');
    await fill('Name des Wettkampfs *', 'Nächstes Finale');
    await fill('Planungsende *', '2027-03-01');
    await click('Makrozyklus anlegen →');
    await planner.settled();
    await planner.load();
    expect(planner.workspace().cycles.find((cycle) => cycle.name === 'Neue Saison')).toMatchObject({
      startDate: '2026-08-31',
      endDate: '2027-03-01',
      competitions: [{ date: '2027-02-28' }],
    });
  });
  it('hides legacy training areas and preserves them on unrelated edits', async () => {
    const app = fixture.componentInstance;
    const workspace = structuredClone(compatibilityBackup.workspace) as Snapshot['workspace'];
    const legacySession = workspace.cycles[0].sessions[0];
    legacySession.areas = ['REGENERATION'];
    legacySession.contents[0].areas = ['ATHLETIK'];
    workspace.templates[0].areas = ['MENTAL'];
    stored = { revision: 1, workspace };
    await app.planner.load();

    const cycle = app.planner.workspace().cycles[0];
    const session = cycle.sessions[0];
    const template = app.planner.workspace().templates[0];
    const root = fixture.nativeElement as HTMLElement;
    app.open(cycle);
    app.tab.set('sessions');
    app.openSessionEditor(session);
    await render();
    expect(root.textContent).not.toMatch(/Trainingsbereiche|Bestandskategorie|REGENERATION/);
    await fill('Inhalte', 'Gemeinsame Schussroutine');
    await click('Vorlagen');
    await click('Bearbeiten');
    expect(root.textContent).not.toMatch(
      /Vorlagenbereiche|Bereiche des Vorlagenblocks|SCHIESSTECHNIK/,
    );
    await fill('Inhalte', 'Schussfolge gemeinsam üben');
    await app.planner.flush();

    expect(stored.workspace.cycles[0].sessions[0]).toMatchObject({
      areas: ['REGENERATION'],
      sessionType: 'BAT',
      contents: [
        { areas: ['ATHLETIK'], category: 'Aufwärmen', content: 'Gemeinsame Schussroutine' },
      ],
    });
    expect(stored.workspace.templates[0]).toMatchObject({
      id: template.id,
      areas: ['MENTAL'],
      sessionType: 'BAT',
      contents: [
        { areas: ['SCHIESSTECHNIK'], category: 'ET', content: 'Schussfolge gemeinsam üben' },
      ],
    });
  });

  it('appends individual training to the selected content block and saves it', async () => {
    const app = fixture.componentInstance;
    const cycle = structuredClone(
      compatibilityBackup.workspace.cycles[0],
    ) as Snapshot['workspace']['cycles'][number];
    const session = cycle.sessions[0];
    session.plannedDuration = 20;
    session.contents = [newContent(0, 15, 'Aufwärmen'), newContent(15, 15, 'Üben')];
    cycle.individualPlans = [
      {
        id: 'archer',
        name: 'Änne',
        ageClass: 'schuetze',
        bowClass: 'Recurve',
        tasks: [
          {
            id: 'task',
            title: 'Anker',
            description: 'Ruhig ankern.',
            sessionType: 'ET',
            status: 'started',
            startDate: null,
            endDate: null,
            arrowCount: null,
          },
        ],
      },
    ];
    app.planner.workspace().cycles.push(cycle);
    app.open(cycle);
    app.tab.set('sessions');
    app.openSessionEditor(session);
    await render();

    const root = fixture.nativeElement as HTMLElement;
    const block = root.querySelectorAll('.content-block')[1];
    const textarea = block.querySelectorAll('textarea')[1];
    const button = block.querySelector<HTMLButtonElement>('button:has(+ app-content-attachment)')!;
    expect(button.textContent?.trim()).toBe('Individualtraining');
    button.click();
    await render();
    await app.planner.flush();

    const expected = 'Üben\n\nÄnne\nAnker\nRuhig ankern.';
    expect(textarea.value).toBe(expected);
    expect(root.textContent).not.toContain('außerhalb der geplanten Dauer');
    expect(stored.workspace.cycles[0].sessions[0].contents.map(({ content }) => content)).toEqual([
      'Aufwärmen',
      expected,
    ]);
    expect(stored.workspace.cycles[0].sessions[0].plannedDuration).toBe(20);
  });

  it('summarizes planned minutes by area and starts new blocks without a type', async () => {
    const app = fixture.componentInstance;
    const cycle = structuredClone(
      compatibilityBackup.workspace.cycles[0],
    ) as Snapshot['workspace']['cycles'][number];
    const session = cycle.sessions[0];
    session.sessionType = 'ET';
    session.plannedDuration = 90;
    session.contents = [];
    app.planner.workspace().cycles.push(cycle);
    app.open(cycle);
    app.tab.set('sessions');
    app.openSessionEditor(session);
    await render();

    const root = fixture.nativeElement as HTMLElement;
    const segments = () => [
      ...root.querySelectorAll<HTMLElement>('.mesocycle-composition-segment'),
    ];
    expect(root.querySelector('.mesocycle-composition')?.textContent).toContain(
      'Keine Inhalte geplant',
    );
    session.contents.push({ ...newContent(0, 15, 'Spiel'), category: 'Spiel' });
    fixture.changeDetectorRef.markForCheck();
    await render();
    expect(segments().map((segment) => segment.title)).toEqual([
      'Ohne Trainingsbereich: 15 min (100 %)',
    ]);
    session.contents = [];
    fixture.changeDetectorRef.markForCheck();
    await click('＋ Trainingsinhalt');
    expect(session.contents[0].category).toBe('');
    await fill('Typ', 'ET');

    session.contents.push(
      { ...newContent(30, 15, 'Koordination'), category: 'AHT' },
      { ...newContent(45, 10, 'Aufwärmen'), category: 'Aufwärmen/Einschießen' },
      { ...newContent(55, 5, 'Pause'), category: 'Pause' },
    );
    fixture.changeDetectorRef.markForCheck();
    await render();
    expect(segments().map((segment) => segment.title)).toEqual([
      'Techniktraining: 30 min (50 %)',
      'Taktiktraining: 15 min (25 %)',
      'Ohne Trainingsbereich: 15 min (25 %)',
    ]);
    const legend = root.querySelectorAll('.session-type-legend li');
    legend[1].dispatchEvent(new Event('focus'));
    await render();
    expect(segments()[1].classList.contains('is-session-type-highlighted')).toBe(true);
    legend[1].dispatchEvent(new Event('blur'));
    segments()[0].dispatchEvent(new Event('mouseenter'));
    await render();
    expect(legend[0].classList.contains('is-session-type-highlighted')).toBe(true);
    segments()[0].dispatchEvent(new Event('mouseleave'));

    await click('＋ Trainingsinhalt');
    expect(session.contents.map((block) => block.category)).toEqual([
      'ET',
      'AHT',
      'Aufwärmen/Einschießen',
      'Pause',
      '',
    ]);
    expect(root.querySelector('select[name=sessionType]')).toBeNull();
    const type = root.querySelector<HTMLSelectElement>('.content-block select')!;
    expect([...type.options].map((option) => option.value)).toEqual(['', ...app.categories]);
    expect(type.querySelector('optgroup')?.label).toBe('Techniktraining');
    expect([...type.options].map((option) => option.value)).toContain('Cool-down');
    expect([...type.options].map((option) => option.value)).not.toContain('Regeneration');

    session.contents[0].category = 'Alter Typ';
    session.contents[1].category = '';
    fixture.changeDetectorRef.markForCheck();
    await render();
    expect(type.selectedOptions[0].text).toBe('Alter Typ');
    await fill('Inhalte', 'Geänderter Inhalt');
    await fill('Dauer (Minuten)', '35', 1);
    await fill('Dauer (Minuten)', '20', 2);
    await app.planner.flush();
    expect(
      stored.workspace.cycles[0].sessions[0].contents.slice(0, 2).map((block) => block.category),
    ).toEqual(['Alter Typ', '']);
    await fill('Typ', 'AHT');
    expect(session.contents[0].category).toBe('AHT');
    await app.planner.flush();
    expect(stored.workspace.cycles[0].sessions[0].contents[0].category).toBe('AHT');
  });

  it('creates a manual session from the empty list and retries a failed save in the same dialog', async () => {
    const planner = fixture.componentInstance.planner;
    const cycle = newCycle();
    cycle.name = 'Saison';
    cycle.endDate = '2026-12-06';
    cycle.competitions[0].date = cycle.endDate;
    cycle.competitions[0].name = 'Wettkampf';
    planner.workspace().cycles.push(cycle);
    fixture.componentInstance.open(cycle);
    fixture.componentInstance.tab.set('sessions');
    await render();

    const dialog = fixture.nativeElement.querySelector(
      '.manual-session-dialog',
    ) as HTMLDialogElement;
    // jsdom exposes the open property but does not implement the dialog methods.
    Object.assign(dialog, {
      showModal: () => (dialog.open = true),
      close: () => (dialog.open = false),
    });
    await click('Trainingseinheit hinzufügen');
    const date = dialog.querySelector<HTMLInputElement>('app-date-field input')!;
    const today = localDate();
    const expected = today >= cycle.startDate && today <= cycle.endDate ? today : cycle.startDate;
    expect(date.value).toBe(expected.split('-').reverse().join('.'));
    expect(dialog.querySelector<HTMLInputElement>('[name=startTime]')!.value).toBe('');
    expect(dialog.querySelector<HTMLInputElement>('[name=plannedDuration]')!.value).toBe('');
    await click('Anlegen');
    expect(dialog.querySelectorAll('[aria-invalid=true]')).toHaveLength(3);
    expect(access.save).not.toHaveBeenCalled();
    await fill('Name der Einheit', 'Entwurf');
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(dialog.open).toBe(false);
    expect(cycle.sessions).toEqual([]);

    await click('Trainingseinheit hinzufügen');
    expect(dialog.querySelector<HTMLInputElement>('[name=name]')!.value).toBe('');
    await fill('Name der Einheit', 'Zusatztraining');
    await fill('Startzeit', '18:30');
    await fill('Geplante Dauer (Minuten)', '55.5');
    date.value = '31.02.2027';
    date.dispatchEvent(new Event('input', { bubbles: true }));
    await click('Anlegen');
    expect(dialog.querySelectorAll('[aria-invalid=true]')).toHaveLength(2);
    expect(access.save).not.toHaveBeenCalled();

    await fill('Geplante Dauer (Minuten)', '55');
    date.value = '07.12.2026';
    date.dispatchEvent(new Event('input', { bubbles: true }));
    planner.addPeriod(cycle);
    Object.assign(cycle.periods[0], {
      name: 'Feiertag',
      type: 'holiday',
      startDate: '2026-12-07',
      endDate: '2026-12-07',
      trainingPolicy: 'reduced',
      durationPercent: 50,
    });
    await planner.settled();
    await render();
    expect(dialog.textContent).toContain('außerhalb des Makrozyklus');
    expect(dialog.textContent).toContain('Feiertag');

    expect(fixture.componentInstance.manualDraft).toEqual({
      name: 'Zusatztraining',
      date: '2026-12-07',
      startTime: '18:30',
      plannedDuration: 55,
    });
    access.save.mockRejectedValueOnce(new Error('Test: Schreiben fehlgeschlagen'));
    await click('Anlegen');
    expect(dialog.open).toBe(true);
    await vi.waitFor(() =>
      expect(fixture.componentInstance.manualSaveError()).toContain('Schreiben fehlgeschlagen'),
    );
    await render();
    expect(dialog.querySelector('[role=alert]')?.textContent).toContain('Schreiben fehlgeschlagen');
    expect(cycle.sessions).toEqual([]);
    expect(stored.workspace.cycles[0].sessions).toEqual([]);
    expect(fixture.componentInstance.selectedSession()).toBeNull();
    await click('Anlegen');
    await vi.waitFor(() => expect(fixture.componentInstance.selectedSession()).not.toBeNull());
    await render();
    expect(stored.workspace.cycles[0].sessions).toHaveLength(1);
    expect(fixture.componentInstance.selectedSession()).toMatchObject({
      name: 'Zusatztraining',
      date: '2026-12-07',
      startTime: '18:30',
      plannedDuration: 55,
      status: 'planned',
      mesoCycleId: null,
      sourceTrainingSlotId: null,
      contents: [],
    });
    expect(fixture.nativeElement.textContent).toContain('Trainingseinheit löschen');
  });

  it('calculates content block times from the session start time', () => {
    expect(fixture.componentInstance.timeAt('18:00', 45)).toBe('18:45');
    expect(fixture.componentInstance.timeAt('23:30', 45)).toBe('00:15 (+1 Tag)');
  });
  it('shows the welcome section only on the overview, not below settings', async () => {
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain('VOM ERSTEN TRAINING BIS ZUM WETTKAMPF');
    fixture.componentInstance.tab.set('planning-template');
    await render();
    expect(root.textContent).toContain('Einstellungen');
    expect(root.textContent).not.toContain('VOM ERSTEN TRAINING BIS ZUM WETTKAMPF');
  });
  it('opens and edits global templates without a selected or existing macrocycle', async () => {
    const planner = TestBed.inject(PlannerService);
    stored.workspace.templates = structuredClone(
      compatibilityBackup.workspace.templates,
    ) as Template[];
    Object.assign(stored.workspace.templates[0], {
      volume: 3,
      intensity: 4,
      competitionSpecificity: 5,
    });
    await planner.load();
    await render();
    expect(fixture.componentInstance.cycle()).toBeUndefined();
    await click('Vorlagen');
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain('Gute Einheiten wiederverwenden');
    expect(root.textContent).not.toContain('VOM ERSTEN TRAINING BIS ZUM WETTKAMPF');
    expect(root.querySelector('[aria-label="Makrozyklus-Navigation"]')).toBeNull();
    await click('Bearbeiten');
    const editor = root.querySelector('[aria-label="Vorlagenbearbeitung"]')!;
    expect(editor.textContent).not.toMatch(/Vorlagentyp|Umfang|Intensität|Spezifität/);
    await fill('Name', 'Globale Testvorlage');
    expect(editor.querySelector('textarea[maxlength="400"]')).not.toBeNull();
    await fill('Anmerkungen', 'Aufbau vorbereiten.\nMaterial gemeinsam prüfen.');
    await planner.settled();
    expect(stored.workspace.templates[0]).toMatchObject({
      sessionType: 'BAT',
      volume: 3,
      intensity: 4,
      competitionSpecificity: 5,
      contents: [{ notes: 'Aufbau vorbereiten.\nMaterial gemeinsam prüfen.' }],
    });
    await planner.load();
    await click('← Zurück');
    await render();
    expect(root.textContent).toContain('Globale Testvorlage');
    expect(stored.workspace.cycles).toHaveLength(0);
    const templateCount = stored.workspace.templates.length;
    await click('Kopieren');
    await planner.settled();
    expect(stored.workspace.templates).toHaveLength(templateCount + 1);
    await click('Löschen');
    await planner.settled();
    expect(stored.workspace.templates).toHaveLength(templateCount);
  });
  describe.each([
    { tab: 'Trainingsspiele', collection: 'games', entity: 'Spiel', newLabel: 'Neues Spiel' },
    { tab: 'Vorlagen', collection: 'templates', entity: 'Vorlage', newLabel: 'Neue Vorlage' },
  ] as const)('$tab library navigation', ({ tab, collection, entity, newLabel }) => {
    async function loadLongOverview(): Promise<void> {
      stored.workspace.games = Array.from({ length: 48 }, (_, i) => ({
        ...newGame(),
        name: `Spiel ${i + 1}`,
        description: 'Spielregeln',
      }));
      stored.workspace.templates = Array.from({ length: 48 }, (_, i) => ({
        ...newTemplate(),
        name: `Vorlage ${i + 1}`,
      }));
      await fixture.componentInstance.planner.load();
      await click(tab);
    }

    it.each([false, true])(
      'restores the long overview, scroll and focus with reduced motion %s',
      async (reducedMotion) => {
        // jsdom has no layout/scrolling or system media preferences.
        vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: reducedMotion }));
        try {
          const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
          vi.spyOn(window, 'scrollY', 'get').mockReturnValue(1250);
          await loadLongOverview();
          const root = fixture.nativeElement as HTMLElement;
          const overview = root.querySelector('.library-overview')!;
          const trigger = overview.querySelectorAll<HTMLButtonElement>(
            collection === 'games' ? '.game-item' : '.template-card button:first-child',
          )[40];
          if (collection === 'games') {
            await click('Auswahl');
            const checkbox = overview.querySelector<HTMLInputElement>('.game-row input')!;
            checkbox.click();
            await render();
          }
          const url = location.href;
          const historyLength = history.length;
          trigger.focus();
          trigger.click();
          await render();
          expect(overview.hasAttribute('inert')).toBe(true);
          expect(root.querySelector('.library-motion') !== null).toBe(!reducedMotion);
          expect(document.activeElement?.textContent?.trim()).toBe(`${entity} bearbeiten`);
          expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'instant' });
          expect(root.querySelector('.sidebar button.active')?.textContent?.trim()).toBe(tab);

          await click('← Zurück');
          expect(root.querySelector('.library-overview')).toBe(overview);
          expect(overview.hasAttribute('inert')).toBe(false);
          expect(scrollTo).toHaveBeenLastCalledWith({ top: 1250, behavior: 'instant' });
          expect(document.activeElement).toBe(trigger);
          expect(location.href).toBe(url);
          expect(history.length).toBe(historyLength);
          if (collection === 'games')
            expect(overview.querySelector<HTMLInputElement>('.game-row input')?.checked).toBe(true);
        } finally {
          vi.unstubAllGlobals();
        }
      },
    );

    it('discards drafts, saves explicitly, stays in the editor and returns before autosave finishes', async () => {
      vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
      await loadLongOverview();
      const root = fixture.nativeElement as HTMLElement;
      const planner = fixture.componentInstance.planner;
      await click(`＋ ${newLabel}`);
      await fill('Name', 'Verworfener Entwurf');
      if (collection === 'templates') await click('＋ Inhalt');
      await click('← Zurück');
      expect(window.confirm).not.toHaveBeenCalled();
      expect(access.save).not.toHaveBeenCalled();

      await click(`＋ ${newLabel}`);
      const editor = root
        .querySelector('section:not([inert]) [data-library-editor-title]')!
        .closest('section')!;
      const nameInput = Array.from(editor.querySelectorAll('label'))
        .find((label) => label.firstChild?.textContent?.trim() === 'Name')!
        .querySelector('input')!;
      expect(nameInput.value).toBe('');
      await click(`${entity} speichern`);
      expect(access.save).not.toHaveBeenCalled();
      await fill('Name', 'Neuer Eintrag');
      if (collection === 'games') await fill('Beschreibung', 'Regeln');
      else await click('＋ Inhalt');
      expect(access.save).not.toHaveBeenCalled();
      await click(`${entity} speichern`);
      await planner.settled();
      expect(stored.workspace[collection]).toHaveLength(49);
      expect(stored.workspace[collection]?.at(-1)?.name).toBe('Neuer Eintrag');
      expect(root.querySelector('[data-library-editor-title]')?.textContent?.trim()).toBe(
        `${entity} bearbeiten`,
      );

      access.save.mockRejectedValueOnce(new Error('Test-Speicherfehler'));
      await fill('Name', 'Automatisch gespeichert');
      await click('← Zurück');
      expect(root.querySelector('.library-overview')?.hasAttribute('inert')).toBe(false);
      await planner.flush();
      await render();
      expect(root.querySelector('[role="alert"]')?.textContent).toContain('Test-Speicherfehler');
      await click('Erneut versuchen');
      await planner.settled();
      expect(stored.workspace[collection]?.at(-1)?.name).toBe('Automatisch gespeichert');
      expect(stored.workspace[collection]).toHaveLength(49);
    });
  });
  it('renders the current catalog received from native storage', async () => {
    stored.trainingAreas = TRAINING_AREAS.map((entry, index) =>
      index === 0 ? { ...entry, name: 'Lokaler Trainingsbereich' } : entry,
    );
    stored.unitTypes = UNIT_TYPES.map((entry) =>
      entry.code === 'Pause' ? { ...entry, name: 'Lokale Pause' } : entry,
    );
    const planner = fixture.componentInstance.planner;
    await planner.load();
    await click('Einstellungen');
    await click('Trainingsbereiche');
    expect(planner.contentTypeLabel('Pause')).toBe('Pause · Lokale Pause');
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.session-type-color-list > label')?.textContent).toContain(
      'Lokaler Trainingsbereich',
    );
  });
  it('persists six training-area colors through the workspace autosave', async () => {
    const root = fixture.nativeElement as HTMLElement;
    await click('Einstellungen');
    await click('Trainingsbereiche');
    const rows = root.querySelectorAll('.session-type-color-list > label');
    expect(rows).toHaveLength(6);
    for (const row of rows) {
      expect(row.querySelectorAll('input[type="color"]')).toHaveLength(1);
    }
    const color = rows[0].querySelector('input')!;
    color.value = '#123456';
    color.dispatchEvent(new Event('input', { bubbles: true }));
    await render();
    const planner = fixture.componentInstance.planner;
    await planner.flush();
    const id = TRAINING_AREAS[0].id;
    expect(stored.workspace.trainingAreaColors?.[id]).toBe('#123456');
    await planner.load();
    expect(planner.trainingAreaColor(id)).toBe('#123456');
  });
  it('opens settings on Allgemein and saves the goals checkbox independently', async () => {
    const root = fixture.nativeElement as HTMLElement;
    await click('Einstellungen');
    const sections = root.querySelectorAll('nav[aria-label="Einstellungsbereiche"] button');
    expect(Array.from(sections, (button) => button.textContent.trim())).toEqual([
      'Allgemein',
      'Mesozyklen',
      'Trainingsbereiche',
      'MCP',
    ]);
    expect(sections[0].getAttribute('aria-pressed')).toBe('true');
    const checkbox = () =>
      root.querySelector<HTMLInputElement>('.general-settings-checkbox input')!;
    expect(checkbox().checked).toBe(true);
    access.saveUseGoals.mockRejectedValueOnce({ message: 'Speicherfehler' });
    checkbox().click();
    await render();
    expect(checkbox().checked).toBe(true);
    expect(root.querySelector('.planning-template [role="alert"]')?.textContent).toContain(
      'Speicherfehler',
    );
    checkbox().click();
    await render();
    expect(access.saveUseGoals).toHaveBeenLastCalledWith(false);
    expect(access.save).not.toHaveBeenCalled();
    await click('Mesozyklen');
    await click('Info');
    await click('Einstellungen');
    expect(checkbox().checked).toBe(false);
  });

  it('keeps phase settings editable in Mesozyklen and legal information on the Info page', async () => {
    const root = fixture.nativeElement as HTMLElement;
    await click('Einstellungen');
    await click('Mesozyklen');
    expect(root.querySelectorAll('.phase-settings')).toHaveLength(5);
    expect(root.querySelectorAll('input[type="color"]')).toHaveLength(0);

    fixture.componentInstance.tab.set('info');
    await render();
    expect(root.textContent).toContain('Ankerzug');
    expect(root.textContent).toContain('Version');
    expect(root.textContent).toContain('Copyright Oliver Manz');
    expect(root.textContent).toContain('GNU General Public License v3.0 (GPL-3.0-only)');
    expect(root.textContent).toContain('fachliche, medizinische oder sicherheitsbezogene');
    expect(root.textContent).toContain('Drittanbieter-Lizenzen');
    expect(
      root.querySelector('.settings-info')?.querySelectorAll('input, select, textarea'),
    ).toHaveLength(0);
    expect(root.textContent).toContain('Browser-Vorschau nicht verfügbar');

    await click('Einstellungen');
    await click('Mesozyklen');
    expect(root.querySelectorAll('.phase-settings')).toHaveLength(5);
  });
  it.each([
    ['Vollständige Projektlizenz', '/licenses/ankerzug/LICENSE'],
    ['Vollständige Drittanbieter-Hinweise', '/licenses/THIRD_PARTY_NOTICES.md'],
  ])('opens %s inside Info and returns focus to its button', async (title, url) => {
    const licenseText = 'Lizenztext\n\n<example>unverändert</example>';
    const fetchLicense = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(licenseText, { headers: { 'Content-Type': 'text/html' } }));
    const root = fixture.nativeElement as HTMLElement;
    const sidebar = root.querySelector('.sidebar');

    await click('Info');
    const location = window.location.href;
    await click(title);
    expect(fetchLicense).toHaveBeenCalledWith(
      url,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(root.querySelector('.license-text')?.textContent).toBe(licenseText);
    expect(root.querySelector('.license-text example')).toBeNull();
    expect(document.activeElement?.textContent?.trim()).toBe(title);
    expect(root.querySelector('.library-overview')?.hasAttribute('inert')).toBe(true);
    expect(root.querySelector('.sidebar')).toBe(sidebar);
    expect(sidebar?.querySelector('button.active')?.textContent?.trim()).toBe('Info');
    expect(window.location.href).toBe(location);

    await click('← Zurück');
    expect(root.querySelector('.library-overview')?.hasAttribute('inert')).toBe(false);
    expect(document.activeElement?.textContent?.trim()).toBe(title);
    await click(title);
    await click('Einstellungen');
    expect(root.querySelector('app-info')).toBeNull();
    await click('Info');
    expect(root.querySelector('.license-text')).toBeNull();
  });
  it.each([
    ['returns 404', new Response(null, { status: 404 })],
    ['falls back to the app shell', new Response('<!DOCTYPE html><app-root></app-root>')],
  ])('keeps the return action available if the license request %s', async (_scenario, response) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    const root = fixture.nativeElement as HTMLElement;

    await click('Info');
    await click('Vollständige Projektlizenz');
    expect(root.querySelector('app-info [role="alert"]')?.textContent).toContain(
      'Der Lizenztext konnte nicht geladen werden.',
    );
    await click('← Zurück');
    expect(root.querySelector('.library-overview')?.hasAttribute('inert')).toBe(false);
  });
  it('renders distinct backup feedback for saved, cancelled and failed native saves', async () => {
    fixture.componentInstance.planner.ready.set(true);
    await click('Backup erstellen');
    await Promise.resolve();
    await render();
    expect(fixture.componentInstance.message()).toBe(
      'Backup gespeichert: /chosen/ankerzug.ankerzug.zip',
    );
    access.backup.mockResolvedValueOnce(null);
    await click('Backup erstellen');
    await Promise.resolve();
    await render();
    expect(fixture.componentInstance.message()).toBe('Backup-Erstellung abgebrochen.');
    access.backup.mockRejectedValueOnce(new Error('Kein Schreibzugriff'));
    await click('Backup erstellen');
    await Promise.resolve();
    await render();
    expect(fixture.componentInstance.message()).toBe('Kein Schreibzugriff');
  });
  it('shows a spinner and prevents duplicate backup requests while the native dialog is open', async () => {
    let finish!: (value: string | null) => void;
    access.backup.mockImplementationOnce(
      () => new Promise<string | null>((resolve) => (finish = resolve)),
    );
    fixture.componentInstance.planner.ready.set(true);
    const button = [...fixture.nativeElement.querySelectorAll('button')].find(
      (element: HTMLButtonElement) => element.textContent?.trim() === 'Backup erstellen',
    ) as HTMLButtonElement;
    button.click();
    await Promise.resolve();
    await render();
    expect(fixture.componentInstance.creatingBackup()).toBe(true);
    expect(button.disabled).toBe(true);
    expect(button.querySelector('.spinner')).toBeTruthy();
    expect(access.backup).toHaveBeenCalledTimes(1);
    finish(null);
    await Promise.resolve();
    await render();
    expect(fixture.componentInstance.creatingBackup()).toBe(false);
  });
  it('retires weekly comparisons and structured goals while preserving existing records through save and reload', async () => {
    stored.workspace = structuredClone(compatibilityBackup as Backup).workspace;
    const planner = fixture.componentInstance.planner;
    await planner.load();
    const cycle = planner.workspace().cycles[0];
    fixture.componentInstance.selectedId.set(cycle.id);
    const weeks = structuredClone(cycle.weeks);
    const goals = structuredClone(cycle.goals);
    expect(weeks.length).toBeGreaterThan(0);
    expect(goals.length).toBeGreaterThan(0);
    await render();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).not.toContain('Wochen & Soll/Ist');
    expect(root.textContent).not.toContain('Trainingsziele');
    // Obsolete tab values cannot render the retired editors either.
    for (const tab of ['weeks', 'goals']) {
      fixture.componentInstance.tab.set(tab);
      await render();
      expect(root.textContent).not.toContain('Wochenprofil');
      expect(root.textContent).not.toContain('Zielstatus');
      expect(root.textContent).not.toContain('Soll/Ist');
    }
    await click('Mesozyklen');
    await click('Mesozyklus-Ansicht öffnen');
    expect(root.textContent).toContain('geplante Minuten');
    expect(root.textContent).not.toContain('Trainingsziele');
    for (const goal of goals) expect(root.textContent).not.toContain(goal.description);
    cycle.name = 'Updated plan';
    planner.changed();
    await planner.flush();
    await planner.load();
    expect(planner.workspace().cycles[0].name).toBe('Updated plan');
    expect(planner.workspace().cycles[0].weeks).toEqual(weeks);
    expect(planner.workspace().cycles[0].goals).toEqual(goals);
  });
  it('preserves edited plans and offers previous contents through rendered controls', async () => {
    const planner = TestBed.inject(PlannerService);
    await click('Ersten Makrozyklus erstellen →');
    await fill('Name des Makrozyklus *', 'Inhaltshilfen');
    await fill('Name des Wettkampfs *', 'Meisterschaft');
    await click('Makrozyklus anlegen →');
    const c = planner.workspace().cycles[0];
    planner.addPhase(c);
    planner.addSlot(c);
    planner.generate(c, planner.preview(c));
    const edited = c.sessions[0];
    planner.addContent(edited);
    const before = structuredClone(edited);
    fixture.componentInstance.tab.set('phases');
    expect(fixture.nativeElement.textContent).not.toContain('Standardvorlage');
    fixture.componentInstance.openSessionEditor(c.sessions[1]);
    await render();
    await click('Vorherige Inhalte vorschauen');
    await click('Inhalte übernehmen');
    expect(c.sessions[1].individuallyPlanned).toBe(true);
    expect(c.sessions[1].contents.map((b) => b.content)).toEqual(
      edited.contents.map((b) => b.content),
    );
    expect(c.sessions[1].contents[0].id).not.toBe(edited.contents[0].id);
    expect(edited).toEqual(before);
    fixture.componentInstance.selectedSession.set(null);
    expect(c.sessions[1].individuallyPlanned).toBe(true);
    expect(edited).toEqual(before);
    await planner.flush();
    const saved = structuredClone(stored.workspace);
    fixture.destroy();
    fixture = TestBed.createComponent(AppComponent);
    await render();
    expect(planner.workspace()).toEqual(saved);
  });
  it('keeps the overview free of the timeline and uses the same sessions in calendar, table and phase detail', async () => {
    const planner = TestBed.inject(PlannerService);
    await click('Ersten Makrozyklus erstellen →');
    await fill('Name des Makrozyklus *', 'Ansichten');
    await fill('Name des Wettkampfs *', 'Meisterschaft');
    await click('Makrozyklus anlegen →');
    const c = planner.workspace().cycles[0];
    c.endDate = '2026-10-04';
    c.competitions[0].date = c.endDate;
    planner.addPhase(c);
    const p = c.mesocycles[0];
    p.color = 'blue';
    planner.addSlot(c);
    planner.addSlot(c);
    c.slots[0].name = 'Dienstaggruppe';
    c.slots[1].name = 'Donnerstaggruppe';
    c.slots[1].weekday = 4;
    c.periods = [
      {
        id: 'ferien',
        name: 'Herbstferien',
        startDate: '2026-10-01',
        endDate: '2026-10-04',
        type: 'school',
        trainingPolicy: 'normal',
        retainedSlotIds: null,
        durationPercent: null,
      },
    ];
    planner.generate(c, planner.preview(c));
    expect(c.sessions).toHaveLength(2);
    const first = c.sessions[0],
      second = c.sessions[1];
    first.contents = [
      { ...newContent(0, 30, 'Technik'), category: 'BAT', plannedArrowCount: 80 },
      { ...newContent(30, 30, 'Taktik'), category: 'AHT', plannedArrowCount: 0 },
      newContent(60, 10, 'Abbau'),
    ];
    second.contents = [{ ...newContent(0, 30, 'Technik'), category: 'BAT' }];
    first.plannedArrowCount = 80;
    second.plannedArrowCount = null;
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
    c.goals[0].scope = 'mesocycle';
    c.goals[0].reference = p.id;
    c.goals[0].description = 'Gemeinsame Schussroutine';
    p.trainingAreaTargets = [
      { trainingAreaId: TRAINING_AREAS[1].id, percent: 40 },
      { trainingAreaId: TRAINING_AREAS[0].id, percent: 60 },
    ];
    planner.changed();
    fixture.changeDetectorRef.markForCheck();
    await click('Übersicht');
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).not.toContain('Makrozyklus-Timeline');
    expect(root.querySelector('app-planning-views')).toBeNull();
    expect(root.querySelector('.stats-grid')?.textContent).toContain('2 geplant');
    const legend = root.querySelector('.session-type-legend')!;
    expect(legend.textContent).toContain('Legende');
    expect(legend.querySelectorAll('li')).toHaveLength(6);
    expect(legend.textContent).toContain('Techniktraining');
    expect(legend.textContent).not.toContain('Ohne Trainingsbereich');
    expect(
      (legend.querySelector('.session-type-legend-swatch') as HTMLElement).style.backgroundColor,
    ).toBe('rgb(21, 95, 160)');
    const batLegend = legend.querySelector('li') as HTMLElement;
    const segments = (label: string) => [
      ...root.querySelectorAll<HTMLElement>(
        `.mesocycle-comparison-bar[aria-label="${label}"] .mesocycle-composition-segment`,
      ),
    ];
    const targetSegments = segments('Soll');
    const plannedSegments = segments('Geplant');
    expect(targetSegments.map(({ title, style }) => [title, style.width])).toEqual([
      ['Techniktraining', '60%'],
      ['Taktiktraining', '40%'],
    ]);
    expect(plannedSegments.map(({ title }) => title)).toEqual([
      'Techniktraining: 60 min',
      'Taktiktraining: 30 min',
    ]);
    expect(Number.parseFloat(plannedSegments[0].style.width)).toBeCloseTo((60 / 90) * 100);
    expect(root.querySelector('.mesocycle-comparison')?.textContent).not.toContain('%');
    const [batSegment] = plannedSegments;
    batLegend.dispatchEvent(new MouseEvent('mouseenter'));
    await render();
    expect(batLegend.classList).toContain('is-session-type-highlighted');
    expect(batSegment.classList).toContain('is-session-type-highlighted');
    batLegend.dispatchEvent(new MouseEvent('mouseleave'));
    batSegment.dispatchEvent(new MouseEvent('mouseenter'));
    await render();
    expect(batLegend.classList).toContain('is-session-type-highlighted');
    expect(batSegment.classList).toContain('is-session-type-highlighted');
    batSegment.dispatchEvent(new MouseEvent('mouseleave'));
    await render();
    expect(root.querySelector('.is-session-type-highlighted')).toBeNull();
    await click('Kalender');
    await click('Woche');
    await click('→');
    expect(root.textContent).toContain('05.10.2026 – 11.10.2026');
    await click('←');
    expect(root.querySelectorAll('.calendar-session')).toHaveLength(2);
    expect(root.querySelector('.calendar-session')?.textContent).toContain('Taktiktraining');
    expect(root.querySelector('.calendar-session')?.getAttribute('data-color')).toBe('blue');
    const ribbon = root.querySelector('.calendar-phase-ribbon') as HTMLButtonElement;
    expect(root.querySelectorAll('.calendar-phase-ribbon')).toHaveLength(1);
    expect(ribbon.getAttribute('data-color')).toBe('blue');
    expect(ribbon.style.gridColumn).toBe('1 / span 7');
    expect(root.querySelectorAll('.calendar-day button:not(.calendar-session)')).toHaveLength(0);
    expect(root.querySelector('.calendar')?.textContent).toContain('Herbstferien');
    expect(root.querySelector('.calendar')?.textContent).toContain('Hauptwettkampf');
    (root.querySelector('.calendar-session') as HTMLButtonElement).click();
    await render();
    expect(fixture.componentInstance.selectedSession()).toBe(first);
    expect(root.querySelector('app-planning-views')?.hasAttribute('hidden')).toBe(true);
    await fill('Dauer (Minuten)', '75');
    await fill('Inhalte', 'Schussroutine gemeinsam üben');
    await click('← Zur Ansicht');
    expect(root.textContent).toContain('28.09.2026 – 04.10.2026');
    expect(root.querySelector('.calendar-session')?.textContent).toContain('75 min');
    await click('Trainingseinheiten');
    for (const column of [
      'Datum / Tag',
      'Beginn',
      'Dauer',
      'Mesozyklus',
      'Name der Einheit',
      'Führende Trainingsbereiche',
      'Status',
      'Inhalt geplant',
    ]) {
      expect([...root.querySelectorAll('th')].map((e) => e.textContent?.trim())).toContain(column);
    }
    const filterPanel = root.querySelector<HTMLDivElement>('#training-session-filters')!;
    expect(filterPanel.hidden).toBe(true);
    expect(
      root
        .querySelector('[aria-controls="training-session-filters"]')
        ?.getAttribute('aria-expanded'),
    ).toBe('false');
    await click('Filter ausklappen');
    expect(filterPanel.hidden).toBe(false);
    await fill('Mesozyklusfilter', p.name);
    await fill('Trainingsslotfilter', 'Dienstaggruppe · Dienstag 18:00');
    await fill('Filter von', '2026-09-29');
    await fill('Filter bis', '2026-09-29');
    await fill('Statusfilter', 'Geplant');
    await fill('Inhaltsplanung', 'Geplant');
    expect(root.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(root.querySelector('tbody')?.textContent).toContain('Techniktraining');
    expect(root.querySelector('tbody')?.textContent).toContain('Taktiktraining');
    await fill('Inhaltsplanung', 'Ungeplant');
    expect(root.textContent).toContain('0 von 2 Einheiten sichtbar');
    await click('Filter einklappen');
    expect(filterPanel.hidden).toBe(true);
    expect(root.textContent).toContain('0 von 2 Einheiten sichtbar');
    await click('Filter ausklappen');
    expect(fixture.componentInstance.filters.content).toBe('unplanned');
    await click('Filter zurücksetzen');
    await fill('Inhaltsplanung', 'Ungeplant');
    expect(root.querySelector('tbody')?.textContent).toContain('Donnerstaggruppe');
    expect(root.querySelector('tbody')?.textContent).not.toContain('Dienstaggruppe');
    await click('Öffnen →');
    expect(fixture.componentInstance.selectedSession()).toBe(second);
    await click('← Zur Tabelle');
    expect(root.textContent).toContain('1 von 2 Einheiten sichtbar');
    await click('Mesozyklen');
    await click('Mesozyklus-Ansicht öffnen');
    expect(root.textContent).not.toContain('Gemeinsame Schussroutine');
    expect(root.textContent).not.toContain('Trainingsziele');
    expect(root.textContent).toContain('2 geplante Einheiten · 195 geplante Minuten');
    expect(root.textContent).toContain('80 Pfeile erfasst · unvollständig (1/2');
    expect(root.querySelectorAll('.detail-session')).toHaveLength(2);
    (root.querySelector('.detail-session') as HTMLButtonElement).click();
    await render();
    await click('Trainingseinheit löschen');
    expect(root.textContent).toContain('1 geplante Einheiten · 120 geplante Minuten');
    await click('Übersicht');
    const competitionSummary = root.querySelector('.competition-summary-list')!;
    expect(competitionSummary.querySelectorAll('.competition-summary-row')).toHaveLength(1);
    expect(competitionSummary.textContent).toContain('Meisterschaft');
    expect(competitionSummary.textContent).toContain('Priorität A');
    expect(competitionSummary.textContent).toContain('04.10.2026');
    expect(competitionSummary.querySelector('input, select, button')).toBeNull();
    await click('Wettkämpfe');
    expect(root.textContent).toContain('Hauptwettkampf');
    await planner.settled();
    const expected = structuredClone(c);
    fixture.destroy();
    fixture = TestBed.createComponent(AppComponent);
    await render();
    expect(planner.workspace().cycles[0]).toEqual(expected);
    fixture.componentInstance.open(planner.workspace().cycles[0]);
    await click('Kalender');
    expect(fixture.nativeElement.querySelectorAll('.calendar-session')).toHaveLength(1);
    expect(fixture.nativeElement.textContent).toContain('Donnerstaggruppe');
    (fixture.nativeElement.querySelector('.calendar-phase-ribbon') as HTMLButtonElement).click();
    await render();
    expect(fixture.componentInstance.tab()).toBe('phase-detail');
    expect(fixture.nativeElement.textContent).not.toContain('Gemeinsame Schussroutine');
  });
  it('previews, cancels and applies split, merge, boundary, insertion and deletion through rendered controls', async () => {
    const planner = TestBed.inject(PlannerService);
    await click('Ersten Makrozyklus erstellen →');
    await fill('Name des Makrozyklus *', 'Timeline');
    await fill('Name des Wettkampfs *', 'Hauptwettkampf');
    await click('Makrozyklus anlegen →');
    const c = planner.workspace().cycles[0];
    planner.addPhase(c);
    planner.addSlot(c);
    planner.generate(c, planner.preview(c));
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
    c.goals[0].scope = 'mesocycle';
    c.goals[0].reference = c.mesocycles[0].id;
    const before = structuredClone(c);
    fixture.changeDetectorRef.markForCheck();
    await click('Mesozyklen');
    await click('Teilen');
    await fill('Beginn des zweiten Teils', '2026-10-05');
    await click('Timeline-Vorschau erstellen');
    expect(fixture.nativeElement.textContent).toContain('Timeline-Vorschau');
    expect(c).toEqual(before);
    await click('Vorschau verwerfen');
    expect(c).toEqual(before);
    await click('Teilen');
    await fill('Beginn des zweiten Teils', '2026-10-05');
    await click('Timeline-Vorschau erstellen');
    await click('Timeline übernehmen');
    expect(c.mesocycles).toHaveLength(2);
    expect(c.mesocycles[0].endDate).toBe('2026-10-04');
    expect(c.sessions).toHaveLength(before.sessions.length);
    await click('Mit nächster Phase zusammenführen');
    expect(fixture.nativeElement.textContent).toContain('Einstellungen des zweiten entfallen');
    await click('Timeline übernehmen');
    expect(c.mesocycles).toHaveLength(1);
    await click('Teilen');
    await fill('Beginn des zweiten Teils', '2026-10-12');
    await click('Timeline-Vorschau erstellen');
    await click('Timeline übernehmen');
    await fill('Bis', '2026-10-04');
    expect(c.mesocycles[0].endDate).toBe('2026-10-11');
    expect(fixture.nativeElement.textContent).toContain('Ungeplante Lücke');
    await click('Timeline übernehmen');
    await fill('Bis', '2026-10-03');
    await click('Vorschau verwerfen');
    const endLabel = [
      ...(fixture.nativeElement.querySelectorAll('label') as NodeListOf<HTMLLabelElement>),
    ].find((l) => l.firstChild?.textContent?.trim() === 'Bis');
    expect((endLabel?.control as HTMLInputElement | undefined)?.value).toBe('04.10.2026');
    await click('Danach einfügen');
    await click('Timeline-Vorschau erstellen');
    await click('Timeline übernehmen');
    expect(c.mesocycles).toHaveLength(3);
    expect(c.mesocycles[1].startDate).toBe('2026-10-05');
    expect(c.mesocycles[1].endDate).toBe('2026-10-11');
    await click('Phase löschen');
    expect(c.mesocycles).toHaveLength(3);
    expect(fixture.nativeElement.textContent).not.toContain('Ziel „');
    await click('Timeline übernehmen');
    expect(c.mesocycles).toHaveLength(2);
    expect(c.goals[0].scope).toBe('macrocycle');
    expect(c.sessions).toHaveLength(before.sessions.length);
    await planner.settled();
    const expected = structuredClone(c);
    fixture.destroy();
    fixture = TestBed.createComponent(AppComponent);
    await render();
    expect(planner.workspace().cycles[0]).toEqual(expected);
    fixture.componentInstance.open(planner.workspace().cycles[0]);
    await click('Mesozyklen');
    expect(fixture.nativeElement.textContent).toContain('2026');
  });
  it('opens split and insertion controls and their previews or errors inside the selected phase card', async () => {
    const planner = TestBed.inject(PlannerService);
    await click('Ersten Makrozyklus erstellen →');
    await fill('Name des Makrozyklus *', 'Mehrere Phasen');
    await fill('Name des Wettkampfs *', 'Hauptwettkampf');
    await click('Makrozyklus anlegen →');
    const cycle = planner.workspace().cycles[0];
    for (let i = 0; i < 3; i++) planner.addPhase(cycle);
    Object.assign(cycle.mesocycles[0], { startDate: '2026-09-28', endDate: '2026-10-11' });
    Object.assign(cycle.mesocycles[1], { startDate: '2026-10-12', endDate: '2026-11-01' });
    Object.assign(cycle.mesocycles[2], { startDate: '2026-11-02', endDate: '2026-12-06' });
    fixture.changeDetectorRef.markForCheck();
    await click('Mesozyklen');
    const card = () => fixture.nativeElement.querySelectorAll('.phase-card')[0] as HTMLElement;
    const before = structuredClone(cycle);
    await click('Teilen');
    expect(card().textContent).toContain('Beginn des zweiten Teils');
    expect(card().textContent).toContain('Timeline-Vorschau erstellen');
    await fill('Beginn des zweiten Teils', '2026-10-05');
    await click('Timeline-Vorschau erstellen');
    expect(card().textContent).toContain('Timeline übernehmen');
    expect(cycle).toEqual(before);
    await click('Vorschau verwerfen');
    expect(card().textContent).not.toContain('Timeline übernehmen');
    await click('Danach einfügen');
    expect(card().textContent).toContain('Beginn der neuen Phase');
    expect(card().textContent).toContain('Ende der neuen Phase');
    await click('Timeline-Vorschau erstellen');
    expect(card().querySelector('[role="alert"]')?.textContent).toContain('Lücke');
    expect(cycle).toEqual(before);
    await click('Abbrechen');
    expect(card().querySelector('[role="alert"]')).toBeNull();
  });
  it('confirms selected session deletion and persists exclusions without deleting slots', async () => {
    const planner = TestBed.inject(PlannerService);
    await click('Ersten Makrozyklus erstellen →');
    await fill('Name des Makrozyklus *', 'Mehrfachlöschung');
    await fill('Name des Wettkampfs *', 'Hauptwettkampf');
    await click('Makrozyklus anlegen →');
    await click('Trainingsslots');
    await click('＋ Trainingsslot');
    expect(fixture.nativeElement.textContent).not.toContain('Nur im Trainingslager');
    expect(fixture.nativeElement.textContent).not.toContain('Schwerpunkt');
    await click('Terminvorschau erstellen →');
    expect(fixture.nativeElement.textContent).not.toContain('Vorschautyp');
    await click('Auswahl erzeugen');
    const c = planner.workspace().cycles[0];
    const before = structuredClone(c);
    const selected = c.sessions.slice(0, 2);
    const checkboxes = fixture.nativeElement.querySelectorAll(
      'tbody input[type="checkbox"]',
    ) as NodeListOf<HTMLInputElement>;
    checkboxes[0].click();
    await render();
    checkboxes[1].click();
    await render();
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await click('Ausgewählte Einheiten löschen');
    expect(c).toEqual(before);
    expect(fixture.componentInstance.selectedSessions.size).toBe(2);
    await click('Ausgewählte Einheiten löschen');
    expect(window.confirm).toHaveBeenLastCalledWith(
      '2 ausgewählte Trainingseinheiten löschen? Die Trainingsslots bleiben erhalten.',
    );
    expect(c.sessions).toEqual(before.sessions.slice(2));
    expect(c.slots).toEqual(before.slots);
    expect(c.exclusions).toEqual(expect.arrayContaining(selected.map((s) => s.occurrenceKey)));
    expect(planner.preview(c)).toEqual([]);
    expect(fixture.componentInstance.selectedSessions.size).toBe(0);
    await planner.flush();
    expect(stored.workspace.cycles[0]).toEqual(c);
  });
  it('opens the A4 viewer from the session editor and reports errors', async () => {
    const planner = TestBed.inject(PlannerService);
    await click('Ersten Makrozyklus erstellen →');
    await fill('Name des Makrozyklus *', 'PDF-Saison');
    await fill('Name des Wettkampfs *', 'Wettkampf');
    await click('Makrozyklus anlegen →');
    await click('Trainingsslots');
    await click('＋ Trainingsslot');
    await click('Terminvorschau erstellen →');
    await click('Auswahl erzeugen');
    const cycle = planner.workspace().cycles[0];
    const session = cycle.sessions[0];
    await click('Trainingseinheiten');
    await click('Öffnen →');
    const exported = vi.spyOn(planner, 'exportSessionPdf').mockResolvedValue(undefined);
    const landscape = vi.spyOn(planner, 'exportSessionLandscapePdf').mockResolvedValue(undefined);
    await click('PDF A4 Portrait');
    expect(exported).toHaveBeenCalledWith(cycle, session, true);
    expect(fixture.nativeElement.textContent).toContain('PDF im Viewer geöffnet.');
    await click('PDF A4 Landscape');
    expect(landscape).toHaveBeenCalledWith(cycle, session, true);
    exported.mockRejectedValueOnce(new Error('Kein Schreibzugriff'));
    await click('PDF A4 Portrait');
    expect(fixture.nativeElement.textContent).toContain('Kein Schreibzugriff');
    expect(fixture.componentInstance.exportingPdf()).toBe(false);
  });
  it('refreshes open date previews and session selection after externally accepted planning', async () => {
    const app = fixture.componentInstance;
    const planner = app.planner;
    const cycle = newCycle();
    cycle.name = 'MCP-Saison';
    cycle.competitions[0].name = 'Hauptwettkampf';
    planner.createCycle(cycle);
    planner.addSlot(cycle);
    await planner.settled();
    app.open(cycle);
    app.tab.set('slots');
    app.showPreview();
    await render();
    expect(app.preview()![0].startTime).toBe('18:00');
    const firstCandidate = structuredClone(cycle);
    firstCandidate.slots[0].startTime = '19:00';
    const applyExternal = (cycle: typeof firstCandidate) =>
      planner.savePlanningCandidate(
        { cycle, create: false },
        planner.revision,
        new AbortController().signal,
        () => undefined,
      );
    await applyExternal(firstCandidate);
    await render();
    expect(app.preview()).toBeNull();
    app.showPreview();
    expect(app.preview()![0].startTime).toBe('19:00');
    app.generate();
    await planner.settled();
    const [removed, retained] = cycle.sessions;
    app.openSessionEditor(removed);
    app.selectedSessions.add(removed.id);
    app.selectedSessions.add(retained.id);
    await render();
    const working = structuredClone(cycle);
    working.slots[0].validFrom = retained.date;
    await applyExternal(applyRegeneration(working, regenerationPreview(working)));
    await render();
    expect(cycle.sessions[0]).toBe(retained);
    expect(app.selectedSession()).toBeNull();
    expect([...app.selectedSessions]).toEqual([retained.id]);
  });
  it('hides goals in both editors and exports while preserving them when applying a template', async () => {
    const app = fixture.componentInstance;
    const root = fixture.nativeElement as HTMLElement;
    const workspace = structuredClone(compatibilityBackup.workspace) as Snapshot['workspace'];
    const goal = 'Sauberen Ankerpunkt finden';
    workspace.templates[0].contents[0].goals = goal;
    stored = { revision: 1, workspace };
    await app.planner.load();
    const cycle = app.planner.workspace().cycles[0];
    const template = app.planner.workspace().templates[0];
    const session = cycle.sessions[0];
    const goalFields = () =>
      root.querySelectorAll<HTMLTextAreaElement>('textarea[maxlength="300"]');
    const goalsCheckbox = () =>
      root.querySelector<HTMLInputElement>('.general-settings-checkbox input')!;

    await click('Einstellungen');
    expect(goalsCheckbox().checked).toBe(true);
    goalsCheckbox().click();
    await render();
    expect(access.saveUseGoals).toHaveBeenCalledWith(false);
    await click('Vorlagen');
    await click('Bearbeiten');
    expect(goalFields()).toHaveLength(0);
    await fill('Inhalte', 'Schussfolge üben');

    app.open(cycle);
    await click('Trainingseinheiten');
    root.querySelector<HTMLInputElement>('tbody input[type="checkbox"]')!.click();
    await fill('Vorlage', template.name);
    await click('Auf 1 Einheiten anwenden');
    await click('Vorlage übernehmen');
    expect(session.contents[0]).toMatchObject({ content: 'Schussfolge üben', goals: goal });
    await click('Öffnen →');
    expect(goalFields()).toHaveLength(0);
    await fill('Inhalte', 'Schussfolge gemeinsam üben');

    const portrait = vi.spyOn(app.planner, 'exportSessionPdf').mockResolvedValue(undefined);
    const landscape = vi
      .spyOn(app.planner, 'exportSessionLandscapePdf')
      .mockResolvedValue(undefined);
    await click('PDF A4 Portrait');
    await click('PDF A4 Landscape');
    expect(portrait).toHaveBeenCalledWith(cycle, session, false);
    expect(landscape).toHaveBeenCalledWith(cycle, session, false);
    await app.planner.settled();
    expect(stored.workspace.templates[0].contents[0].goals).toBe(goal);
    expect(stored.workspace.cycles[0].sessions[0].contents[0].goals).toBe(goal);

    await click('Einstellungen');
    goalsCheckbox().click();
    await click('Trainingseinheiten');
    await click('Öffnen →');
    expect(goalFields()[0].value).toBe(goal);
  });
  it('previews regeneration, resolves trainer conflicts, confirms removals, and reloads the saved aggregate', async () => {
    const planner = TestBed.inject(PlannerService);
    await click('Ersten Makrozyklus erstellen →');
    await fill('Name des Makrozyklus *', 'Regenerierung');
    await fill('Name des Wettkampfs *', 'Hauptwettkampf');
    await click('Makrozyklus anlegen →');
    await click('Trainingsslots');
    await click('＋ Trainingsslot');
    await click('Terminvorschau erstellen →');
    await click('Auswahl erzeugen');
    const cycle = planner.workspace().cycles[0];
    const manual = cycle.sessions[0];
    manual.contents.push(newContent(0, 30, 'Trainerinhalt'));
    planner.sessionChanged(manual, true);
    const removed = cycle.sessions[1];
    planner.removeSession(cycle, removed);
    fixture.componentInstance.open(cycle);
    await fixture.whenStable();
    await click('Trainingsslots');
    await fill('Startzeit', '20:00');
    await click('Regenerierung prüfen');
    expect(fixture.nativeElement.textContent).toContain('Regenerierungsvorschau');
    expect(fixture.nativeElement.textContent).toContain('Konflikt');
    await click('Regenerierung übernehmen');
    expect(fixture.nativeElement.textContent).toContain('Alle Konflikte zuerst');
    await fill(`Entscheidung für ${manual.date}`, 'Bestehende Einheit behalten');
    await click('Regenerierung übernehmen');
    await planner.settled();
    expect(cycle.sessions.find((s) => s.id === manual.id)).toEqual(manual);
    expect(
      cycle.sessions.filter((s) => s.id !== manual.id).every((s) => s.startTime === '20:00'),
    ).toBe(true);
    expect(stored.workspace.cycles[0].exclusions).toContain(removed.occurrenceKey);
    expect(stored.workspace.cycles[0].sessions.some((s) => s.id === removed.id)).toBe(false);
    expect(stored.workspace.cycles[0].sessions[0].contents[0].content).toBe('Trainerinhalt');
    const persisted = structuredClone(stored.workspace);
    await planner.load();
    expect(planner.workspace()).toEqual(persisted);
    const reloaded = planner.workspace().cycles[0];
    fixture.componentInstance.open(reloaded);
    await fixture.whenStable();
    await click('Trainingsslots');
    await fill('Gültig ab · optional', '2026-10-20');
    await click('Regenerierung prüfen');
    for (const row of fixture.componentInstance.regeneration()!.rows)
      if (row.kind === 'conflict')
        await fill(`Entscheidung für ${row.before!.date}`, 'Bestehende Einheit behalten');
    const before = structuredClone(reloaded);
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await click('Regenerierung übernehmen');
    expect(reloaded).toEqual(before);
    await click('Regenerierung übernehmen');
    expect(reloaded.sessions.some((s) => s.id === manual.id)).toBe(true);
    await planner.settled();
    expect(stored.workspace.cycles[0].sessions).toEqual(reloaded.sessions);
  });
  it('supports the section 32 workflow through rendered controls and retains all changes on reload', async () => {
    await click('Ersten Makrozyklus erstellen →');
    for (const removed of [
      'Bogenklasse',
      'Leistungsniveau',
      'Wettkampftyp',
      'Distanz',
      'Auflage / Format',
    ]) {
      expect(fixture.nativeElement.textContent).not.toContain(removed);
    }
    expect(fixture.nativeElement.querySelector('textarea')).toBeNull();
    await fill('Name des Makrozyklus *', 'Hallensaison 2026');
    await fill('Name des Wettkampfs *', 'Landesmeisterschaft Halle');
    await fill('Wettkampftag *', '2026-12-06');
    await click('Makrozyklus anlegen →');
    await click('Ferien & Sonderzeiträume');
    await click('＋ Zeitraum');
    await fill('Von', '2026-10-12');
    await fill('Bis', '2026-10-25');
    await fill('Training im Zeitraum', 'suspended');
    await click('Mesozyklen');
    await click('Phasen vorschlagen');
    expect(fixture.nativeElement.textContent).not.toContain('Intensität');
    expect(fixture.nativeElement.textContent).not.toContain('Ziel-Trainingsumfang');
    await fill('Umfang (1–5)', '2', 0);
    await fill('Bis', '2026-10-10', 0);
    await fill('Von', '2026-10-11', 1);
    await click('Vorschlag übernehmen');
    await click('Trainingsslots');
    for (const [weekday, time] of [
      ['Dienstag', '18:00'],
      ['Donnerstag', '18:00'],
      ['Samstag', '10:00'],
    ]) {
      await click('＋ Trainingsslot');
      const index = fixture.componentInstance.cycle()!.slots.length - 1;
      const selects = [
        ...(fixture.nativeElement.querySelectorAll('select') as NodeListOf<HTMLSelectElement>),
      ];
      const select = selects[index];
      select.value = [...select.options].find((o) => o.text === weekday)!.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await render();
      await fill('Startzeit', time, index);
    }
    await click('Terminvorschau erstellen →');
    expect(fixture.componentInstance.preview()).toHaveLength(30);
    expect(fixture.nativeElement.textContent).toContain('Schulferien');
    const checks = [
      ...(fixture.nativeElement.querySelectorAll(
        'table input[aria-label^=Termin]',
      ) as NodeListOf<HTMLInputElement>),
    ];
    checks[0].click();
    await render();
    await click('Auswahl erzeugen');
    expect(fixture.componentInstance.cycle()!.sessions).toHaveLength(23);
    await click('Öffnen →');
    expect(fixture.componentInstance.selectedSession()!.contents).toEqual([]);
    await click('＋ Trainingsinhalt');
    const contentTextareas = fixture.nativeElement.querySelectorAll(
      '.content-block textarea',
    ) as NodeListOf<HTMLTextAreaElement>;
    expect(contentTextareas[1].value).toBe('Neuer Trainingsinhalt');
    expect(contentTextareas[0].maxLength).toBe(300);
    expect(fixture.nativeElement.querySelector('.content-block')!.textContent).toMatch(
      /Ziele[\s\S]*Inhalte/,
    );
    expect(fixture.componentInstance.selectedSession()!.name).toBe('Vereinstraining');
    for (const removed of [
      'Erwarteter Umfang',
      'Start (Minuten)',
      'Geplante Pfeilzahl',
      'Tatsächliche Pfeilzahl',
      'Tatsächliche Dauer',
      'Subjektive Belastung',
      'Umfang (1–5)',
      'Intensität (1–5)',
      'Spezifität (1–5)',
      'Unterkategorie',
      'Übungsreferenz',
      'Blockpfeile',
      'Blockdauer',
      'Blockbelastung',
    ]) {
      expect(fixture.nativeElement.textContent).not.toContain(removed);
    }
    expect(contentTextareas[1].rows).toBe(8);
    expect(fixture.nativeElement.querySelector('.content-block')!.textContent).not.toContain(
      'Notiz',
    );
    const labels = [...fixture.nativeElement.querySelectorAll('label')] as HTMLLabelElement[];
    expect(labels.some((label) => label.firstChild?.textContent?.trim() === 'Ort')).toBe(false);
    await fill('Name der Einheit', 'Technik und Scoring');
    await fill('Inhalte', 'Technik\nDrei Serien mit Fokus auf den Ankerpunkt.');
    await fill('Material', 'Bogen, Theraband');
    await fill('Dauer (Minuten)', '45', 1);
    await click('＋ Trainingsinhalt');
    await fill('Inhalte', 'Scoring', 1);
    await fill('Typ', 'Pause', 1);
    expect(fixture.componentInstance.selectedSession()!.contents[1].category).toBe('Pause');
    await fill('Dauer (Minuten)', '50', 1);
    expect(fixture.componentInstance.selectedSession()!.contents[1].startOffsetMinutes).toBe(50);
    await fill('Dauer (Minuten)', '45', 1);
    expect(fixture.componentInstance.selectedSession()!.contents[1].startOffsetMinutes).toBe(45);
    await fill('Als eigene Vorlage speichern', 'Meine Technikeinheit');
    await click('Vorlage erstellen');
    await click('← Zur Tabelle');
    const selections = [
      ...(fixture.nativeElement.querySelectorAll(
        'input[type=checkbox]',
      ) as NodeListOf<HTMLInputElement>),
    ];
    selections[1].click();
    selections[2].click();
    await render();
    const templateSelect = fixture.nativeElement.querySelector(
      '.template-toolbar select',
    ) as HTMLSelectElement;
    templateSelect.value = [...templateSelect.options].find(
      (o) => o.text === 'Meine Technikeinheit',
    )!.value;
    templateSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await render();
    await click('Auf 2 Einheiten anwenden');
    expect(fixture.nativeElement.textContent).toContain('Vorlagenvorschau');
    await click('Vorlage übernehmen');
    const planner = TestBed.inject(PlannerService);
    await planner.settled();
    const beforeRestart = structuredClone(planner.workspace());
    expect(beforeRestart.cycles[0].sessions[1].contents[0].content).toBe(
      'Technik\nDrei Serien mit Fokus auf den Ankerpunkt.',
    );
    expect(beforeRestart.cycles[0].sessions[1].contents[0].material).toBe('Bogen, Theraband');
    expect(beforeRestart.cycles[0].sessions[0].name).toBe('Technik und Scoring');
    expect(beforeRestart.cycles[0].sessions[0].manuallyModified).toBe(true);
    expect(beforeRestart.cycles[0].mesocycles[0].volume).toBe(2);
    await planner.load();
    expect(planner.workspace()).toEqual(beforeRestart);
    expect(planner.status()).toBe('saved');
  });
  it('offers all six colors, updates the marker and saves the selection across reload', async () => {
    await click('Ersten Makrozyklus erstellen →');
    await fill('Name des Makrozyklus *', 'Saison');
    await fill('Name des Wettkampfs *', 'Finale');
    await click('Makrozyklus anlegen →');
    await click('Mesozyklen');
    await click('Phasen vorschlagen');
    expect(fixture.nativeElement.textContent).not.toContain('Instanznummer');
    expect(fixture.componentInstance.proposal()![0].color).toBe('grey');
    await fill('Farbe', 'Hellgrün');
    await click('Vorschlag übernehmen');
    expect(fixture.componentInstance.cycle()!.mesocycles[0].color).toBe('lightGreen');
    const colorSelect = [...fixture.nativeElement.querySelectorAll('label')]
      .find((label: Element) => label.firstChild?.textContent?.trim() === 'Farbe')!
      .querySelector('select') as HTMLSelectElement;
    expect([...colorSelect.options].map((option) => option.text)).toEqual([
      'Grau',
      'Hellgrün',
      'Dunkelgrün',
      'Blau',
      'Orange',
      'Rot',
    ]);
    for (const [label, value] of [
      ['Grau', 'grey'],
      ['Hellgrün', 'lightGreen'],
      ['Dunkelgrün', 'darkGreen'],
      ['Blau', 'blue'],
      ['Orange', 'orange'],
      ['Rot', 'red'],
    ]) {
      await fill('Farbe', label);
      expect(fixture.nativeElement.querySelector('.phase-card').getAttribute('data-color')).toBe(
        value,
      );
    }
    const planner = fixture.componentInstance.planner;
    await planner.flush();
    expect(stored.workspace.cycles[0].mesocycles[0].color).toBe('red');
    await planner.load();
    await render();
    expect(fixture.componentInstance.cycle()!.mesocycles[0].color).toBe('red');
    planner.addPhase(fixture.componentInstance.cycle()!);
    expect(fixture.componentInstance.cycle()!.mesocycles.at(-1)!.color).toBe('grey');
  });
  it('requires confirmation before cycle deletion and retains units on declined deletion', async () => {
    await click('Ersten Makrozyklus erstellen →');
    await fill('Name des Makrozyklus *', 'Saison');
    await fill('Name des Wettkampfs *', 'Finale');
    await click('Makrozyklus anlegen →');
    await click('Makrozyklus löschen');
    await click('Abbrechen');
    expect(fixture.componentInstance.planner.workspace().cycles).toHaveLength(1);
    await click('Makrozyklus löschen');
    await click('Bestätigen');
    expect(fixture.componentInstance.planner.workspace().cycles).toHaveLength(0);
  });
  it('edits and reloads two A peaks and post-main compatibility observations without material navigation', async () => {
    await click('Ersten Makrozyklus erstellen →');
    await fill('Name des Makrozyklus *', 'Zwei Höhepunkte');
    await fill('Name des Wettkampfs *', 'Erstes Ziel');
    await fill('Wettkampftag *', '2026-12-06');
    await fill('Planungsende *', '2026-12-27');
    await click('Makrozyklus anlegen →');
    await click('Wettkämpfe');
    await click('＋ Wettkampf');
    await fill('Wettkampfname', 'Zweites Ziel');
    await fill('Wettkampfdatum', '2026-12-20');
    await fill('Priorität', 'A');
    await click('Mesozyklen');
    await click('Phasen vorschlagen');
    await fill('Umfang (1–5)', '2');
    await click('Vorschlag übernehmen');
    expect(fixture.componentInstance.cycle()!.mesocycles.map((m) => m.type)).toEqual([
      'VP1',
      'VP2',
      'WP',
      'UWV',
      'WP',
      'UWV',
      'UEP',
    ]);
    await click('Trainingsslots');
    await click('＋ Trainingsslot');
    await click('Terminvorschau erstellen →');
    await click('Auswahl erzeugen');
    await click('Öffnen →');
    const session = fixture.componentInstance.selectedSession()!;
    // Stored observations remain compatibility data with no comparison screen.
    session.plannedArrowCount = 180;
    session.actualDuration = 100;
    session.actualArrowCount = 150;
    session.subjectiveLoad = 6;
    await fill('Status', 'completed');
    expect(fixture.componentInstance.nav.some(([key]) => key === 'material')).toBe(false);
    expect(fixture.nativeElement.textContent).not.toContain('Materialänderungen');
    const planner = fixture.componentInstance.planner;
    await planner.settled();
    const saved = structuredClone(planner.workspace());
    expect(saved.cycles[0].sessions.some((s) => s.date > '2026-12-06')).toBe(true);
    expect(saved.cycles[0].goals).toHaveLength(0);
    expect(saved.cycles[0].warningDecisions).toHaveLength(0);
    await planner.load();
    expect(planner.workspace()).toEqual(saved);
    await render();
    expect(saved.cycles[0].sessions[0].originalPlan).toEqual({
      duration: 120,
      arrows: 180,
      partialArrows: 180,
    });
  });
  it.each([1, 2])(
    'prechecks backup version %i without converting its workspace in Angular',
    async (version) => {
      const planner = fixture.componentInstance.planner;
      const restore = vi.spyOn(planner, 'restore').mockResolvedValue();
      const text = JSON.stringify({
        formatVersion: version,
        workspace: { cycles: [], templates: [] },
      });
      access.selectBackup.mockResolvedValue({ kind: 'legacy', contents: text });
      await click('Backup wiederherstellen');
      expect(restore).not.toHaveBeenCalled();
      await click('Bestätigen');
      expect(restore).toHaveBeenCalledWith(text);
    },
  );

  it('requires confirmation before reading ZIP attachments and discards cancelled selections', async () => {
    access.selectBackup.mockResolvedValue({
      kind: 'zip',
      token: 42,
      cycles: 1,
      templates: 2,
      games: 3,
      pdfs: [{ id: 'attached', filename: 'Anlage.pdf', content: true }],
    });
    await click('Backup wiederherstellen');
    expect(fixture.componentInstance.workspaceConfirmation()).toContain(
      '1 Makrozyklen und 2 Vorlagen sowie 3 Spiele',
    );
    expect(access.readBackupPdf).not.toHaveBeenCalled();
    expect(access.applyZipBackup).not.toHaveBeenCalled();
    await click('Abbrechen');
    expect(access.discardZipBackup).toHaveBeenCalledWith(42);
  });

  it('keeps the current workspace when a staged ZIP attachment cannot be read', async () => {
    access.selectBackup.mockResolvedValue({
      kind: 'zip',
      token: 42,
      cycles: 1,
      templates: 2,
      games: 3,
      pdfs: [{ id: 'attached', filename: 'Anlage.pdf', content: true }],
    });
    access.readBackupPdf.mockRejectedValue({ code: 'invalidInput', message: 'PDF beschädigt' });
    await click('Backup wiederherstellen');
    await click('Bestätigen');
    expect(access.readBackupPdf).toHaveBeenCalledWith(42, 'attached');
    expect(access.discardZipBackup).toHaveBeenCalledWith(42);
    expect(access.applyZipBackup).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(fixture.componentInstance.message()).toBe('PDF beschädigt'));
  });

  it('applies a confirmed ZIP and shows the restored workspace', async () => {
    const workspace = structuredClone(compatibilityBackup.workspace) as Snapshot['workspace'];
    access.selectBackup.mockResolvedValue({
      kind: 'zip',
      token: 42,
      cycles: 1,
      templates: 1,
      games: 0,
      pdfs: [],
    });
    access.applyZipBackup.mockResolvedValue({ revision: 1, workspace });
    await click('Backup wiederherstellen');
    await click('Bestätigen');
    await vi.waitFor(() =>
      expect(fixture.componentInstance.message()).toBe('Backup wiederhergestellt.'),
    );
    expect(access.applyZipBackup).toHaveBeenCalledWith(42, 0);
    expect(fixture.componentInstance.planner.workspace().cycles[0].name).toBe(
      workspace.cycles[0].name,
    );
  });

  it('only recovers the previous workspace after explicit confirmation', async () => {
    const recover = vi.spyOn(fixture.componentInstance.planner, 'recover').mockResolvedValue();
    await click('Stand vor Wiederherstellung');
    expect(recover).not.toHaveBeenCalled();
    await click('Abbrechen');
    expect(recover).not.toHaveBeenCalled();
    await click('Stand vor Wiederherstellung');
    await click('Bestätigen');
    expect(recover).toHaveBeenCalledOnce();
  });
});
