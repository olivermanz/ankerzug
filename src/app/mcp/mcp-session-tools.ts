import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Session, Snapshot } from '../models';
import { plannedArrowTotals, sessionProfile, validDate } from '../planning';
import {
  SESSION_PDF_ORIENTATIONS,
  type SessionPdfOrientation,
} from '../pdf/session-pdf-orientation';
import { findSessionAppointments, type SessionPlan } from '../session-planning';
import { registerSessionPdfApp, sessionPdfAppUri } from './session-pdf-app';

const resource = 'ankerzug://domain/trainingseinheiten';
const date = z.iso.date().refine(validDate);
const time = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .describe('Lokale Startzeit HH:mm.');
const identifier = z.string().min(1);
const minutes = z.int().positive().max(2_147_483_647);
const text = z.string().trim().min(1);

export interface McpSessionTools {
  readSnapshot: () => Promise<Snapshot>;
  saveSessionPlan: (
    plan: SessionPlan,
    signal: AbortSignal,
    sharePlanningText: boolean,
  ) => Promise<Session>;
  buildSessionPdf: (
    macrocycleId: string,
    sessionId: string,
    orientation: SessionPdfOrientation,
  ) => Promise<{ filename: string; bytes: Uint8Array<ArrayBuffer> }>;
}

function data(result: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
}

async function operation(run: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await run();
  } catch (error) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text:
            error instanceof Error
              ? error.message
              : 'Die MCP-Aktion konnte nicht ausgeführt werden.',
        },
      ],
    };
  }
}

function pdfBlob(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Das PDF konnte nicht übertragen werden.'));
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
    reader.readAsDataURL(new Blob([bytes], { type: 'application/pdf' }));
  });
}

export function registerSessionTools(
  server: McpServer,
  tools: McpSessionTools,
  sharePlanningText: boolean,
  runWrite: (run: () => Promise<CallToolResult>) => Promise<CallToolResult>,
  signal: AbortSignal,
): void {
  server.registerTool(
    'find_training_session_appointments',
    {
      description: `Liest passende Termine und Trainingsslots samt Phasenzuordnung, gespeichertem Profil und Profilvorschlag (höchstens 31 Tage). Vor dem Anlegen zuerst ${resource} lesen. Unscharfe Angaben wie „morgen“ in einen konkreten Zeitraum auflösen, einen Termin vorschlagen und die Auswahl bestätigen lassen. Exakt mit demselben Datum als from und to und der Startzeit prüfen. Dann sind auch abgesagte und verschobene Bestandseinheiten sichtbar.`,
      annotations: { readOnlyHint: true },
      inputSchema: z.strictObject({
        from: date,
        to: date,
        startTime: time.optional(),
        macrocycleId: identifier.optional(),
      }),
    },
    (query) =>
      operation(async () => {
        const days = (Date.parse(query.to) - Date.parse(query.from)) / 86_400_000;
        if (days < 0 || days >= 31)
          throw new Error('Bitte einen Zeitraum von höchstens 31 Tagen angeben.');
        return data(findSessionAppointments(await tools.readSnapshot(), query, sharePlanningText));
      }),
  );

  server.registerTool(
    'create_training_session',
    {
      description: `Speichert eine im Dialog geplante Trainingseinheit. Lies ${resource} und prüfe Datum, Startzeit und Ziel exakt mit find_training_session_appointments. Lass die manuelle Anlage bei fehlendem Slot und das Überschreiben bei requiresOverwrite ausdrücklich bestätigen. Kläre die Zuordnung und ob offene Profilwerte aus dem Vorschlag übernommen werden sollen. Rufe das Werkzeug nach Zustimmung zum vollständigen Entwurf auf. Biete nach dem Speichern das didaktische Raster als PDF an.`,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      inputSchema: z.strictObject({
        macrocycleId: identifier,
        expectedRevision: z.int().nonnegative().describe('expectedRevision aus der Terminprüfung.'),
        date,
        startTime: time,
        target: z.discriminatedUnion('kind', [
          z.strictObject({ kind: z.literal('slot'), slotId: identifier }),
          z.strictObject({ kind: z.literal('manual'), confirmWithoutSlot: z.literal(true) }),
          z.strictObject({
            kind: z.literal('existing'),
            sessionId: identifier,
            confirmOverwrite: z.literal(true).optional(),
          }),
        ]),
        name: text,
        sessionType: identifier
          .optional()
          .describe(
            'Veraltetes Kompatibilitätsfeld. Trainingsbereiche ergeben sich aus den Blöcken.',
          ),
        plannedDuration: minutes,
        mesocycleId: identifier
          .nullable()
          .optional()
          .describe('Zugeordneten Mesozyklus per ID wählen. null lässt die Einheit ohne Phase.'),
        acceptSuggestedProfile: z
          .boolean()
          .optional()
          .describe('Vorschlagsprofil für noch offene Belastungsdimensionen übernehmen.'),
        blocks: z
          .array(
            z.strictObject({
              category: identifier.optional(),
              durationMinutes: minutes,
              content: text,
              material: z.string().optional(),
              notes: z.string().optional(),
              plannedArrowCount: z.int().nonnegative().max(2_147_483_647).optional(),
            }),
          )
          .min(1),
      }),
    },
    (plan) =>
      runWrite(() =>
        operation(async () => {
          const session = await tools.saveSessionPlan(plan, signal, sharePlanningText);
          return data({
            macrocycleId: plan.macrocycleId,
            sessionId: session.id,
            date: session.date,
            startTime: session.startTime,
            plannedDuration: session.plannedDuration,
            mesocycleId: session.mesoCycleId,
            plannedProfile: sessionProfile(session),
            plannedArrows: plannedArrowTotals(session),
          });
        }),
      ),
  );

  registerSessionPdfApp(server);
  server.registerTool(
    'export_training_session_pdf',
    {
      description:
        'Gibt das didaktische Raster einer gespeicherten Trainingseinheit als eingebettete PDF-Datei für den Chat aus. Nach dem Anlegen zuerst fragen, ob der Nutzer das PDF möchte. Bei Ja nach Hoch- oder Querformat fragen, sofern die Ausrichtung noch offen ist. Erst mit der gewählten Ausrichtung aufrufen. Erfordert die Freigabe für Planungstexte und Schützennamen.',
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: sessionPdfAppUri } },
      inputSchema: z.strictObject({
        macrocycleId: identifier,
        sessionId: identifier,
        orientation: z
          .enum(SESSION_PDF_ORIENTATIONS)
          .describe('Gewählte A4-Ausrichtung: portrait (Hochformat) oder landscape (Querformat).'),
      }),
    },
    ({ macrocycleId, sessionId, orientation }) =>
      operation(async () => {
        if (!sharePlanningText)
          throw new Error(
            'Bitte in Ankerzug „Schützennamen und Planungstexte für MCP freigeben“ aktivieren.',
          );
        const { filename, bytes } = await tools.buildSessionPdf(
          macrocycleId,
          sessionId,
          orientation,
        );
        if (bytes.length > 20 * 1024 * 1024)
          throw new Error('Das PDF überschreitet die Exportgröße von 20 MiB.');
        return {
          content: [
            { type: 'text', text: filename },
            {
              type: 'resource',
              resource: {
                uri: `ankerzug://export/trainingseinheit/${encodeURIComponent(sessionId)}/${encodeURIComponent(filename)}`,
                mimeType: 'application/pdf',
                blob: await pdfBlob(bytes),
              },
              annotations: { audience: ['user'] },
            },
          ],
        };
      }),
  );
}
