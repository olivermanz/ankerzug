import { describe, expect, it } from 'vitest';
import { IndividualTrainingPlan, IndividualTrainingTask } from '../models';
import { individualTrainingTaskError, newCycle } from '../planning';
import {
  individualTrainingContent,
  individualTrainingProfileError,
  individualTrainingSummary,
  nextIndividualTrainingCycle,
  projectIndividualTrainingTransfer,
  reorderIndividualTrainingTasks,
} from './individual-training';

const task = (
  id: string,
  fields: Partial<IndividualTrainingTask> = {},
): IndividualTrainingTask => ({
  id,
  title: id,
  startDate: null,
  endDate: null,
  arrowCount: null,
  description: id,
  sessionType: 'ET',
  status: 'open',
  ...fields,
});
const plan = (
  id: string,
  name: string,
  tasks: IndividualTrainingTask[],
): IndividualTrainingPlan => ({ id, name, ageClass: 'schuetze', bowClass: 'Recurve', tasks });

describe('Individualtraining domain', () => {
  it('formats the first open or started task per archer in alphabetical order', () => {
    const cycle = newCycle();
    cycle.individualPlans = [
      plan('zoe', 'Zoe', [
        task('Griff', { startDate: '2026-06-01', description: 'Locker halten.' }),
        task('Stand', { startDate: '2026-05-01', status: 'started' }),
      ]),
      plan('bernd', 'Bernd', [task('Fertig', { status: 'completed' })]),
      plan('aenne', 'Änne', [
        task('Fertig', { status: 'completed' }),
        task('Anker', { status: 'started', description: 'Ruhig ankern.\nDann lösen.' }),
        task('Auszug'),
      ]),
      plan('kai', 'Kai', []),
    ];

    expect(individualTrainingContent(cycle)).toBe(
      'Änne\nAnker\nRuhig ankern.\nDann lösen.\n\nZoe\nGriff\nLocker halten.',
    );
    expect(cycle.individualPlans.map(({ name }) => name)).toEqual(['Zoe', 'Bernd', 'Änne', 'Kai']);
    expect(individualTrainingContent(newCycle())).toBe('');
  });

  it('validates age class, exact trimmed name uniqueness, and Unicode bow class length', () => {
    const existing = plan('archer-1', 'Käthe Mann', []);
    const candidate = plan('archer-2', ' Käthe Mann ', []);
    expect(individualTrainingProfileError(candidate, [existing])).toContain('bereits vergeben');
    expect(individualTrainingProfileError({ ...candidate, name: 'KÄTHE MANN' }, [existing])).toBe(
      null,
    );
    expect(
      individualTrainingProfileError({ ...candidate, bowClass: '🏹'.repeat(120) }, []),
    ).toBeNull();
    expect(
      individualTrainingProfileError({ ...candidate, bowClass: '🏹'.repeat(121) }, []),
    ).toContain('120');
    expect(individualTrainingProfileError({ ...candidate, ageClass: '' }, [])).toContain(
      'Altersklasse',
    );
  });

  it('accepts zero and nullable values, rejects bad ranges and incomplete tasks', () => {
    expect(individualTrainingTaskError(task('valid', { title: '🏹'.repeat(120) }))).toBeNull();
    expect(individualTrainingTaskError(task('invalid', { title: '🏹'.repeat(121) }))).toContain(
      '120',
    );
    expect(individualTrainingTaskError(task('valid', { arrowCount: 0 }))).toBeNull();
    expect(
      individualTrainingTaskError(task('valid', { endDate: '2028-02-29', arrowCount: 5000 })),
    ).toBeNull();
    expect(individualTrainingTaskError(task('invalid', { arrowCount: 5001 }))).toContain('5000');
    expect(individualTrainingTaskError(task('invalid', { arrowCount: 1.1 }))).toContain('ganze');
    expect(individualTrainingTaskError(task('invalid', { endDate: '2026-02-29' }))).toContain(
      'gültige',
    );
    expect(
      individualTrainingTaskError(
        task('invalid', { startDate: '2026-10-10', endDate: '2026-10-09' }),
      ),
    ).toContain('nicht vor');
    expect(individualTrainingTaskError(task('valid', { description: '' }))).toBeNull();
    expect(individualTrainingTaskError({ ...task('invalid'), sessionType: '' })).toContain(
      'Einheitentyp',
    );
  });

  it('derives count and bounds independently of task order and warns on both cycle limits', () => {
    const cycle = { ...newCycle(), startDate: '2026-05-01', endDate: '2026-09-10' };
    const tasks = [
      task('late', { endDate: '2026-10-01', status: 'completed' }),
      task('early', { startDate: '2026-04-04', status: 'started' }),
      task('undated'),
    ];
    expect(individualTrainingSummary(cycle, plan('archer', 'Käthe', tasks))).toEqual({
      startDate: '2026-04-04',
      endDate: '2026-10-01',
      pending: 2,
      early: 1,
      late: 1,
    });
    expect(reorderIndividualTrainingTasks(tasks, 'undated', 0)?.map(({ id }) => id)).toEqual([
      'undated',
      'late',
      'early',
    ]);
    expect(tasks[0].id).toBe('late');
    expect(reorderIndividualTrainingTasks(tasks, 'undated', 2)).toBeNull();
  });

  it('moves pending tasks to the earliest cycle starting on or after the source end date', () => {
    const source = {
      ...newCycle(undefined, '2026-03-16'),
      endDate: '2026-09-10',
      individualPlans: [
        plan('source-archer', ' Käthe ', [
          task('open'),
          task('done', { status: 'completed' }),
          task('started', { status: 'started', startDate: '2026-08-12' }),
        ]),
        plan('other-archer', 'Alma', [task('other')]),
      ],
    };
    const matchingDestination = {
      ...plan('destination-archer', 'Käthe', [task('existing')]),
      bowClass: 'Langbogen',
    };
    const next = {
      ...newCycle(),
      startDate: source.endDate,
      individualPlans: [matchingDestination],
    };
    const overlapping = { ...newCycle(), startDate: '2026-09-09' };
    const later = { ...newCycle(), startDate: '2026-10-01' };
    expect(nextIndividualTrainingCycle(source, [later, source, overlapping, next])).toBe(next);
    expect(nextIndividualTrainingCycle(source, [source, overlapping])).toBeUndefined();
    expect(nextIndividualTrainingCycle(source, [source, later])).toBe(later);
    const { sourcePlans, destinationPlans, moved } = projectIndividualTrainingTransfer(
      source,
      next,
      () => 'new-destination-archer',
    );
    expect(moved).toBe(3);
    expect(sourcePlans.flatMap(({ tasks }) => tasks.map(({ id }) => id))).toEqual(['done']);
    expect(destinationPlans[0]).toMatchObject({
      id: matchingDestination.id,
      bowClass: matchingDestination.bowClass,
    });
    expect(destinationPlans[0].tasks.map(({ id }) => id)).toEqual(['existing', 'open', 'started']);
    expect(destinationPlans[0].tasks[2].startDate).toBe('2026-08-12');
    expect(destinationPlans[1]).toMatchObject({ id: 'new-destination-archer', name: 'Alma' });
    expect(source.individualPlans[0].tasks).toHaveLength(3);
    expect(next.individualPlans[0].tasks).toHaveLength(1);
  });
});
