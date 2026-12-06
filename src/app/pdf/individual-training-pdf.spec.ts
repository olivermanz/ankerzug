import { describe, expect, it, vi } from 'vitest';
import type { IndividualTrainingPlan, IndividualTrainingTask } from '../models';
import {
  defaultIndividualTrainingPdfOptions,
  filterIndividualTrainingTasks,
} from './individual-training-pdf-options';
import {
  createIndividualTrainingPdf,
  individualTrainingPdfFilename,
  renderIndividualTrainingPdf,
} from './individual-training-pdf';

const task = (
  id: string,
  overrides: Partial<IndividualTrainingTask> = {},
): IndividualTrainingTask => ({
  id,
  title: id,
  startDate: null,
  endDate: null,
  arrowCount: null,
  description: 'Lösen und Nachhalten',
  sessionType: 'BAT',
  status: 'open',
  ...overrides,
});

const plan = (...tasks: IndividualTrainingTask[]): IndividualTrainingPlan => ({
  id: 'plan',
  name: 'Jörg Müller',
  bowClass: 'Recurve',
  ageClass: 'schuetze',
  tasks,
});

describe('Individualtraining PDF filters', () => {
  it('prefills independent date bounds from open and started tasks only', () => {
    const training = plan(
      task('first', { startDate: '2026-04-04' }),
      task('second', { endDate: '2026-04-27', status: 'started' }),
      task('third', { startDate: '2026-04-03', endDate: '2026-04-23' }),
      task('completed', { startDate: '2026-03-04', endDate: '2026-05-04', status: 'completed' }),
      task('undated'),
    );
    expect(defaultIndividualTrainingPdfOptions(training)).toEqual({
      startDate: '2026-04-03',
      endDate: '2026-04-27',
      includeUndated: true,
      statuses: { open: true, started: true, completed: false },
    });
    expect(
      defaultIndividualTrainingPdfOptions(plan(task('end', { endDate: '2026-04-27' }))),
    ).toMatchObject({
      startDate: null,
      endDate: '2026-04-27',
    });
    expect(defaultIndividualTrainingPdfOptions(plan())).toMatchObject({
      startDate: null,
      endDate: null,
    });
  });

  it('uses inclusive overlap, filters statuses and retains saved order', () => {
    const training = plan(
      task('later', { startDate: '2026-04-06' }),
      task('undated'),
      task('earlier', { endDate: '2026-04-04', status: 'started' }),
      task('crosses', { startDate: '2026-04-02', endDate: '2026-04-08' }),
      task('outsideStart', { startDate: '2026-04-03' }),
      task('outsideEnd', { endDate: '2026-04-07' }),
      task('completed', { endDate: '2026-04-05', status: 'completed' }),
    );
    const options = {
      ...defaultIndividualTrainingPdfOptions(training),
      startDate: '2026-04-04',
      endDate: '2026-04-06',
    };
    expect(filterIndividualTrainingTasks(training, options).map((value) => value.id)).toEqual([
      'later',
      'undated',
      'earlier',
      'crosses',
    ]);
    expect(
      filterIndividualTrainingTasks(training, {
        ...options,
        includeUndated: false,
        statuses: { ...options.statuses, started: false, completed: true },
      }).map((value) => value.id),
    ).toEqual(['later', 'crosses', 'completed']);
  });
});

describe('Individualtraining PDF presentation', () => {
  it('embeds a Unicode font in portrait A4 and leaves the plan intact', () => {
    const training = { ...plan(task('one')), bowClass: 'Recurve 🎯' };
    const original = structuredClone(training);
    const doc = createIndividualTrainingPdf(
      training,
      defaultIndividualTrainingPdfOptions(training),
    );
    expect(doc.internal.pageSize.getWidth()).toBeCloseTo(210, 1);
    expect(doc.internal.pageSize.getHeight()).toBeCloseTo(297, 1);
    expect(doc.getNumberOfPages()).toBe(1);
    expect(doc.output()).toContain('/FontFile2');
    expect(doc.output()).toContain('/ToUnicode');
    expect(training).toEqual(original);
    expect(individualTrainingPdfFilename({ ...training, name: 'Jörg/Müller:\u0085' })).toBe(
      'Ankerzug-Individualtraining-Jörg-Müller--.pdf',
    );
  });

  it('aligns the task details on one row and preserves four unlabelled writing lines across pages', () => {
    const training = plan(
      task('first', {
        title: 'Nachhalten üben',
        startDate: '2026-04-02',
        endDate: '2026-04-17',
        arrowCount: 0,
        sessionType: 'BAT-WE',
        description: 'Lange Übungsanweisung mit Nachhalten.\n'.repeat(90) + 'Letzte Anweisung',
      }),
      task('hidden', {
        title: 'Ausgeblendete Aufgabe',
        status: 'completed',
        description: 'Nicht gewählter Text',
      }),
      task('third', { title: 'Schussablauf', status: 'started', description: '' }),
    );
    const options = defaultIndividualTrainingPdfOptions(training);
    const doc = createIndividualTrainingPdf(plan(), options);
    const text = vi.spyOn(doc, 'text');
    const rule = vi.spyOn(doc, 'line');
    renderIndividualTrainingPdf(doc, training, options);
    const values = text.mock.calls.map((call) => call[0]);
    expect(doc.getNumberOfPages()).toBeGreaterThan(2);
    expect(values).toEqual(
      expect.arrayContaining([
        'Name: Jörg Müller',
        'Nachhalten üben',
        'Nachhalten üben (Fortsetzung)',
        'Letzte Anweisung',
        'Schussablauf',
      ]),
    );
    expect(values).not.toContain('Ausgeblendete Aufgabe');
    expect(values.join('\n')).not.toContain('Nicht gewählter Text');
    const typeLabel = 'BAT-WE · Bewegungsablauftraining Wettkampfentfernung';
    const datesAndArrows = 'Beginn: 02.04.2026   Ende: 17.04.2026   Pfeilzahl: 0';
    const headingRow = text.mock.calls.find(([value]) => value === 'Nachhalten üben')!;
    const row = headingRow[2] + 7;
    expect(text).toHaveBeenCalledWith(typeLabel, 16, row);
    expect(text).toHaveBeenCalledWith(
      datesAndArrows,
      194,
      row,
      expect.objectContaining({ align: 'right' }),
    );
    doc.setFontSize(9);
    const largestArrowCount = datesAndArrows.replace('Pfeilzahl: 0', 'Pfeilzahl: 5000');
    expect(doc.getTextWidth(typeLabel) + doc.getTextWidth(largestArrowCount)).toBeLessThan(174);
    expect(values.join('\n')).not.toMatch(
      /Bogenklasse:|Altersklasse:|Status:|Offen|Begonnen|Notizen/,
    );
    const writingLines = rule.mock.calls.filter(([, y]) => y !== 23);
    expect(writingLines).toHaveLength(8);
    const lastDetails = text.mock.calls.find(
      ([value]) => value === 'BAT · Bewegungsablauftraining',
    );
    expect(writingLines[4][1]).toBe(lastDetails![2] + 10);
    for (const [, , baseline] of text.mock.calls) {
      expect(baseline).toBeGreaterThanOrEqual(18);
      expect(baseline).toBeLessThanOrEqual(287);
    }
  });

  it('rejects unsupported glyphs only in content selected for output', () => {
    const training = plan(task('hidden', { status: 'completed', description: '🎯' }));
    const options = defaultIndividualTrainingPdfOptions(training);
    expect(createIndividualTrainingPdf(training, options).getNumberOfPages()).toBe(1);
    options.statuses.completed = true;
    expect(() => createIndividualTrainingPdf(training, options)).toThrow('nicht unterstützt');
  });
});
