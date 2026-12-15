import { describe, expect, it } from 'vitest';
import fixture from '../../fixtures/workspace-v2.json';
import { MacroCycle, TRAINING_AREAS } from './models';
import { contentComposition, leadingTrainingAreas } from './training-areas';
import { newContent } from './planning';
import {
  calendarDates,
  calendarWeeks,
  emptySessionFilters,
  filterSessions,
  mesocycleCompositions,
  plannedPhaseSummary,
  shiftCalendar,
} from './planning-views';

const cycle = () => structuredClone(fixture.workspace.cycles[0]) as MacroCycle;
describe('planning views independent of persistence', () => {
  it('spans mesocycle ribbons across inclusive dates, splits weeks and separates overlaps', () => {
    const c = cycle(),
      base = c.mesocycles[0];
    c.mesocycles = [
      { ...base, id: 'main', startDate: '2026-12-30', endDate: '2027-01-12' },
      { ...base, id: 'overlap', startDate: '2027-01-06', endDate: '2027-01-08' },
      { ...base, id: 'shared-boundary', startDate: '2027-01-08', endDate: '2027-01-10' },
      { ...base, id: 'adjacent', startDate: '2027-01-09', endDate: '2027-01-10' },
      { ...base, id: 'outside', startDate: '2028-01-01', endDate: '2028-01-31' },
    ];
    const before = structuredClone(c);
    const weeks = calendarWeeks(c, '2027-01-01', 'month');
    const main = weeks.flatMap((w) => w.ribbons).filter((r) => r.phase.id === 'main');
    expect(main.map((r) => [r.column, r.span, r.continuesBefore, r.continuesAfter])).toEqual([
      [3, 5, false, true],
      [1, 7, true, true],
      [1, 2, true, false],
    ]);
    const middle = weeks[1].ribbons;
    expect(middle.map((r) => [r.phase.id, r.column, r.span, r.lane])).toEqual([
      ['main', 1, 7, 0],
      ['overlap', 3, 3, 1],
      ['shared-boundary', 5, 3, 2],
      ['adjacent', 6, 2, 1],
    ]);
    expect(calendarWeeks(c, '2027-01-08', 'week')[0].ribbons).toEqual(middle);
    expect(weeks.flatMap((w) => w.ribbons).some((r) => r.phase.id === 'outside')).toBe(false);
    expect(calendarWeeks(c, '', 'month')).toEqual([]);
    expect(c).toEqual(before);
  });

  it('combines inclusive date, phase, slot, status and content filters without changing records', () => {
    const c = cycle();
    const base = c.sessions[0];
    c.sessions = [
      {
        ...structuredClone(base),
        id: 'later',
        date: '2026-10-31',
        startTime: '19:00',
        individuallyPlanned: false,
        status: 'planned',
      },
      {
        ...structuredClone(base),
        id: 'early',
        date: '2026-10-31',
        startTime: '09:00',
        individuallyPlanned: false,
        status: 'planned',
      },
      {
        ...structuredClone(base),
        id: 'done',
        date: '2026-10-31',
        individuallyPlanned: true,
        status: 'completed',
      },
      { ...structuredClone(base), id: 'outside', date: '2026-11-01' },
      {
        ...structuredClone(base),
        id: 'manual',
        date: '2026-10-31',
        sourceTrainingSlotId: null,
        mesoCycleId: null,
      },
    ];
    const before = structuredClone(c);
    expect(
      filterSessions(c, {
        phase: base.mesoCycleId!,
        slot: base.sourceTrainingSlotId!,
        from: '2026-10-31',
        until: '2026-10-31',
        status: 'planned',
        content: 'unplanned',
      }).map((s) => s.id),
    ).toEqual(['early', 'later']);
    expect(
      filterSessions(c, { ...emptySessionFilters(), phase: 'none', slot: 'none' }).map((s) => s.id),
    ).toEqual(['manual']);
    expect(
      filterSessions(c, { ...emptySessionFilters(), status: 'completed', content: 'planned' }).map(
        (s) => s.id,
      ),
    ).toEqual(['done']);
    expect(
      filterSessions(c, { ...emptySessionFilters(), from: '2026-11-01', until: '2026-10-31' }),
    ).toEqual([]);
    for (const status of ['cancelled', 'moved'] as const) {
      c.sessions[0].status = status;
      expect(filterSessions(c, { ...emptySessionFilters(), status }).map((s) => s.id)).toEqual([
        'later',
      ]);
    }
    c.sessions[0].status = 'planned';
    expect(c).toEqual(before);
  });
  it('uses complete Monday weeks across month/year, leap-day and daylight-saving boundaries', () => {
    expect(calendarDates('2027-01-01', 'week')).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ]);
    const leap = calendarDates('2028-02-29', 'month');
    expect(leap[0]).toBe('2028-01-31');
    expect(leap.at(-1)).toBe('2028-03-05');
    expect(leap).toHaveLength(35);
    expect(calendarDates('2026-10-25', 'week')).toContain('2026-10-25');
    expect(calendarDates('2026-03-29', 'week')).toHaveLength(7);
    expect(calendarDates('2026-02-30', 'month')).toEqual([]);
    expect(calendarDates('', 'week')).toEqual([]);
    expect(shiftCalendar('2026-12-31', 'month', 1)).toBe('2027-01-01');
    expect(shiftCalendar('2027-01-01', 'month', -1)).toBe('2026-12-01');
    expect(shiftCalendar('2026-12-31', 'week', 1)).toBe('2027-01-07');
    expect(shiftCalendar('0099-12-31', 'month', 1)).toBe('0100-01-01');
  });
  it('summarizes only current planned data, retaining partial quantities without double counting', () => {
    const c = cycle(),
      p = c.mesocycles[0],
      base = c.sessions[0];
    const b = { ...newContent(), plannedArrowCount: 20 };
    c.sessions = [
      {
        ...structuredClone(base),
        id: 'explicit',
        mesoCycleId: p.id,
        plannedDuration: 60,
        plannedArrowCount: 100,
        actualArrowCount: 999,
        originalPlan: { duration: 999, arrows: 999, partialArrows: 999 },
        contents: [b],
        status: 'completed',
      },
      {
        ...structuredClone(base),
        id: 'partial',
        mesoCycleId: p.id,
        plannedDuration: 90,
        plannedArrowCount: null,
        contents: [b, newContent()],
        status: 'planned',
      },
      {
        ...structuredClone(base),
        id: 'cancelled',
        status: 'cancelled',
      },
      {
        ...structuredClone(base),
        id: 'moved',
        mesoCycleId: p.id,
        plannedDuration: 999,
        plannedArrowCount: 999,
        status: 'moved',
      },
    ];
    c.periods = [
      {
        id: 'period',
        name: 'Ferien',
        startDate: p.endDate,
        endDate: '2027-01-01',
        type: 'school',
        trainingPolicy: 'reduced',
        retainedSlotIds: null,
        durationPercent: null,
      },
    ];
    const result = plannedPhaseSummary(c, p);
    expect(result.count).toBe(2);
    expect(result.minutes).toBe(150);
    expect(result.arrows).toEqual({ total: null, partial: 120, recorded: 1, expected: 2 });
    expect(result.sessions).toHaveLength(4);
    expect(result.periods.map((p) => p.id)).toEqual(['period']);
    c.sessions[1].contents.pop();
    expect(plannedPhaseSummary(c, p).arrows.total).toBe(120);
    c.sessions[0].plannedArrowCount = 0;
    expect(plannedPhaseSummary(c, p).arrows.total).toBe(20);
    c.sessions = [];
    expect(plannedPhaseSummary(c, p).arrows).toEqual({
      total: null,
      partial: 0,
      recorded: 0,
      expected: 0,
    });
  });
  it('uses classified block minutes for mesocycle shares, leading areas and filters', () => {
    const c = cycle();
    const [phase] = c.mesocycles;
    const [base] = c.sessions;
    const [technique, tactics] = TRAINING_AREAS;
    const block = (category: string, minutes: number) => ({
      ...newContent(0, minutes, category),
      category,
    });
    const blocks = [block('ET', 30), block('AHT', 20), block('Aufwärmen/Einschießen', 10)];
    base.plannedDuration = 90;
    base.contents = blocks;
    c.sessions.push(
      { ...base, id: 'moved', status: 'moved', contents: [block('AHT', 120)] },
      { ...base, id: 'cancelled', status: 'cancelled', contents: [block('WKT', 120)] },
    );
    const summary = mesocycleCompositions(c).find(({ phase: entry }) => entry.id === phase.id)!;
    expect(summary.segments).toMatchObject([
      { areaId: technique.id, minutes: 30, percent: 60 },
      { areaId: tactics.id, minutes: 20, percent: 40 },
    ]);
    expect(contentComposition(blocks)).toMatchObject([
      { areaId: technique.id, minutes: 30, percent: 50 },
      { areaId: tactics.id, minutes: 20, percent: 33.3 },
      { areaId: null, minutes: 10, percent: 16.7 },
    ]);
    expect(leadingTrainingAreas(blocks)).toEqual([technique]);
    const tied = [block('ET', 20), block('AHT', 20), block('Historisch', 60), block('WKT', 0)];
    base.contents = tied;
    expect(leadingTrainingAreas(tied)).toEqual([technique, tactics]);
    expect(
      filterSessions(c, {
        ...emptySessionFilters(),
        trainingArea: tactics.id,
        status: 'completed',
      }),
    ).toEqual([base]);
    expect(leadingTrainingAreas([])).toEqual([]);
    expect(leadingTrainingAreas([block('LK', 90)])).toEqual([]);
  });

  it('compares block-minute shares with configured targets, including absent areas', () => {
    const c = cycle();
    const [phase] = c.mesocycles;
    const [technique, tactics, thirdArea] = TRAINING_AREAS;
    phase.trainingAreaTargets = [
      { trainingAreaId: technique.id, percent: 60 },
      { trainingAreaId: thirdArea.id, percent: 15 },
    ];
    c.sessions[0].contents = [
      { ...newContent(0, 54, 'Technik'), category: 'ET' },
      { ...newContent(54, 46, 'Taktik'), category: 'AHT' },
    ];
    expect(mesocycleCompositions(c)[0].segments).toMatchObject([
      { areaId: technique.id, percent: 54, target: 60, deviation: -6 },
      { areaId: tactics.id, percent: 46, target: undefined, deviation: undefined },
      { areaId: thirdArea.id, percent: 0, target: 15, deviation: -15 },
    ]);
  });

  it('matches 50/50 targets when 200 of 800 minutes have no training area', () => {
    const c = cycle();
    const [phase] = c.mesocycles;
    const technique = TRAINING_AREAS[0];
    const athletics = TRAINING_AREAS[3];
    phase.trainingAreaTargets = [technique, athletics].map(({ id }) => ({
      trainingAreaId: id,
      percent: 50,
    }));
    const unassigned = { ...newContent(600, 200, 'Abbau'), category: '' };
    c.sessions[0].contents = [
      { ...newContent(0, 300, 'Technik'), category: 'ET' },
      { ...newContent(300, 300, 'Athletik'), category: 'AAT' },
      unassigned,
    ];
    expect(mesocycleCompositions(c)[0].segments).toEqual(
      [technique, athletics].map(({ id }) => ({
        areaId: id,
        minutes: 300,
        share: 0.5,
        percent: 50,
        target: 50,
        deviation: 0,
      })),
    );

    c.sessions[0].contents = [unassigned];
    expect(mesocycleCompositions(c)[0].segments).toEqual(
      [technique, athletics].map(({ id }) => ({
        areaId: id,
        minutes: 0,
        share: 0,
        percent: 0,
        target: 50,
        deviation: -50,
      })),
    );
  });
});
