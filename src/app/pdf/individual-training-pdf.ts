import { jsPDF } from 'jspdf';
import {
  INDIVIDUAL_TRAINING_AGE_CLASS_LABELS,
  INDIVIDUAL_TRAINING_STATUS_LABELS,
  SESSION_TYPE_LABELS,
  IndividualTrainingPlan,
} from '../models';
import {
  filterIndividualTrainingTasks,
  IndividualTrainingPdfOptions,
} from './individual-training-pdf-options';
import { NOTO_SANS } from './noto-sans';

const MARGIN = 16;
const RIGHT = 194;
const TOP = 30;
const BOTTOM = 276;
const LINE_HEIGHT = 5;
const NOTE_LINES = 4;
const NOTE_SPACING = 6;
const NOTE_HEIGHT = 5 + NOTE_LINES * NOTE_SPACING;
const GREEN = [38, 76, 61] as const;
const INK = [42, 49, 46] as const;

function displayDate(date: string | null): string {
  return date ? date.split('-').reverse().join('.') : '–';
}

export function individualTrainingPdfFilename(plan: IndividualTrainingPlan): string {
  const safeName = plan.name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '-').trim();
  const name = Array.from(safeName)
    .slice(0, 80)
    .join('')
    .replace(/[. ]+$/, '');
  return `Ankerzug-Individualtraining${name ? `-${name}` : ''}.pdf`;
}

export function createIndividualTrainingPdf(
  plan: IndividualTrainingPlan,
  options: IndividualTrainingPdfOptions,
): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
  doc.addFileToVFS('NotoSans-Regular.ttf', NOTO_SANS);
  doc.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal');
  doc.setFont('NotoSans');
  doc.setProperties({ title: `Individualtraining – ${plan.name}`, author: 'Ankerzug' });
  renderIndividualTrainingPdf(doc, plan, options);
  return doc;
}

export function renderIndividualTrainingPdf(
  doc: jsPDF,
  plan: IndividualTrainingPlan,
  options: IndividualTrainingPdfOptions,
): void {
  const tasks = filterIndividualTrainingTasks(plan, options);
  const taskNumbers = new Map(plan.tasks.map((task, index) => [task.id, index + 1]));
  const font = doc.getFont().metadata;
  const glyph = font.characterToGlyph as (code: number) => number;
  for (const value of [plan.name, plan.bowClass, ...tasks.map((task) => task.description)]) {
    for (const character of value) {
      if (!/\s/.test(character) && !glyph.call(font, character.codePointAt(0)!)) {
        throw new Error(
          `Das Zeichen „${character}“ wird von der PDF-Schrift nicht unterstützt. Bitte den Text für den Export anpassen.`,
        );
      }
    }
  }

  let y = TOP;
  const header = () => {
    doc.setFontSize(9);
    doc.setTextColor(...GREEN);
    doc.text('ANKERZUG / INDIVIDUALTRAINING', MARGIN, 18);
    doc.setDrawColor(213, 222, 216);
    doc.line(MARGIN, 23, RIGHT, 23);
  };
  const nextPage = () => {
    doc.addPage();
    header();
    y = TOP;
  };
  const wrap = (value: string, size: number): string[] => {
    doc.setFontSize(size);
    return doc.splitTextToSize(
      value.replace(/\r\n?/g, '\n').replace(/\t/g, '    '),
      RIGHT - MARGIN,
    );
  };
  const line = (value: string, size = 10, step = LINE_HEIGHT) => {
    doc.setFontSize(size);
    doc.setTextColor(...INK);
    doc.text(value, MARGIN, y);
    y += step;
  };
  const heading = (value: string) => {
    doc.setFontSize(13);
    doc.setTextColor(...GREEN);
    doc.text(value, MARGIN, y);
    y += 7;
  };

  header();
  for (const [value, size, step] of [
    [`Name: ${plan.name}`, 16, 8],
    [`Bogenklasse: ${plan.bowClass || '–'}`, 10, LINE_HEIGHT],
    [`Altersklasse: ${INDIVIDUAL_TRAINING_AGE_CLASS_LABELS[plan.ageClass]}`, 10, LINE_HEIGHT],
  ] as const) {
    for (const row of wrap(value, size)) {
      if (y + step > BOTTOM) nextPage();
      line(row, size, step);
    }
  }
  y += 7;

  if (!tasks.length) {
    if (y + LINE_HEIGHT > BOTTOM) nextPage();
    line('Keine Aufgaben für die gewählten Filter.');
  }
  for (const task of tasks) {
    const title = `Aufgabe ${taskNumbers.get(task.id)}`;
    const details = [
      `Beginn: ${displayDate(task.startDate)}    Ende: ${displayDate(task.endDate)}    Pfeilzahl: ${task.arrowCount ?? '–'}`,
      `Typ: ${SESSION_TYPE_LABELS[task.sessionType]}    Status: ${INDIVIDUAL_TRAINING_STATUS_LABELS[task.status]}`,
    ].flatMap((value) => wrap(value, 9));
    const description = wrap(task.description, 10);
    const headingHeight = 7 + details.length * LINE_HEIGHT;
    const completeHeight = headingHeight + description.length * LINE_HEIGHT + NOTE_HEIGHT;
    const requiredHeight =
      completeHeight <= BOTTOM - TOP ? completeHeight : headingHeight + LINE_HEIGHT;
    if (y + requiredHeight > BOTTOM) nextPage();

    heading(title);
    for (const row of details) line(row, 9);
    for (const [index, row] of description.entries()) {
      const height = index === description.length - 1 ? LINE_HEIGHT + NOTE_HEIGHT : LINE_HEIGHT;
      if (y + height > BOTTOM) {
        nextPage();
        heading(`${title} (Fortsetzung)`);
      }
      line(row);
    }
    line('Notizen', 9);
    doc.setDrawColor(160);
    for (let index = 0; index < NOTE_LINES; index++) {
      doc.line(MARGIN, y, RIGHT, y);
      y += NOTE_SPACING;
    }
    y += 7;
  }

  const pageCount = doc.getNumberOfPages();
  for (let page = 1; page <= pageCount; page++) {
    doc.setPage(page);
    doc.setFontSize(8);
    doc.setTextColor(100);
    doc.text(`Seite ${page} / ${pageCount}`, RIGHT, 287, { align: 'right' });
  }
}
