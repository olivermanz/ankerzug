import { PlanningPreviewError, type PlanningCandidate } from '../planning-acceptance';
import { id } from '../models';

export type PlanningAction = 'macrocycle' | 'mesocycles' | 'trainingSchedule';

export interface PlanningAccess {
  mode: 'read' | 'readWrite';
  shareArcherNames: boolean;
}

export interface PlanningChanges {
  counts: Record<string, number>;
  ids?: Record<string, string[]>;
  lookup: string[];
}

interface PlanningPreview<T> {
  action: PlanningAction;
  macrocycleId: string;
  expectedRevision: number;
  candidate: PlanningCandidate | null;
  blockedBy?: 'planningText' | 'phaseReplacement';
  changes: PlanningChanges;
  state: T;
}

interface StoredPreview extends PlanningPreview<unknown> {
  previewId: string;
  expires: number;
  access: PlanningAccess;
}

interface AppliedPreview extends PlanningChanges {
  action: PlanningAction;
  macrocycleId: string;
  revision: number;
}

export type SavePlanningCandidate = (
  candidate: PlanningCandidate,
  expectedRevision: number,
  signal: AbortSignal,
  authorize: () => void,
) => Promise<number>;

const unknownPreview = 'Vorschau nicht mehr verfügbar. Bitte erneut erstellen und bestätigen.';
const stalePreview =
  'Die Planung wurde geändert. Bitte eine neue Vorschau erstellen und bestätigen.';

export class PlanningPreviewStore {
  private readonly drafts = new Map<string, StoredPreview>();
  private readonly applied = new Map<string, { draft: StoredPreview; result: AppliedPreview }>();
  private readonly applying = new Map<string, Promise<AppliedPreview>>();
  private generation = 0;
  private suspended = 0;

  constructor(
    private readonly now = Date.now,
    private readonly ttlMs = 10 * 60_000,
    private readonly limit = 16,
  ) {}

  get epoch(): number {
    return this.generation;
  }

  clear(): void {
    this.generation++;
    this.drafts.clear();
    this.applied.clear();
    this.applying.clear();
  }

  suspend(): () => void {
    this.suspended++;
    this.clear();
    return () => {
      this.suspended--;
      this.clear();
    };
  }

  assertActive(epoch: number): void {
    if (this.suspended || epoch !== this.epoch) throw new PlanningPreviewError(unknownPreview);
  }

  add<T>(preview: PlanningPreview<T>, access: PlanningAccess, epoch: number) {
    this.assertActive(epoch);
    const previewId = id();
    this.drafts.set(previewId, {
      ...structuredClone(preview),
      previewId,
      expires: this.now() + this.ttlMs,
      access: { ...access },
    });
    this.bound(this.drafts);
    return { previewId, expectedRevision: preview.expectedRevision };
  }

  read<T>(
    previewId: string,
    action: PlanningAction,
    revision: number,
    access: PlanningAccess,
    epoch: number,
  ): PlanningPreview<T> {
    this.assertActive(epoch);
    const preview = this.drafts.get(previewId);
    if (!preview || preview.action !== action) throw new PlanningPreviewError(unknownPreview);
    this.check(preview, access, revision);
    return structuredClone(preview) as PlanningPreview<T>;
  }

  replace<T>(
    previousId: string,
    preview: PlanningPreview<T>,
    access: PlanningAccess,
    epoch: number,
  ) {
    this.assertActive(epoch);
    const previous = this.drafts.get(previousId);
    if (
      !previous ||
      previous.action !== preview.action ||
      previous.macrocycleId !== preview.macrocycleId
    )
      throw new PlanningPreviewError(unknownPreview);
    this.check(previous, access, preview.expectedRevision);
    if (this.applying.has(previousId))
      throw new PlanningPreviewError('Diese Vorschau wird gerade übernommen.');
    this.drafts.delete(previousId);
    return this.add(preview, access, epoch);
  }

  async apply(
    previewId: string,
    expectedRevision: number,
    access: PlanningAccess,
    epoch: number,
    save: SavePlanningCandidate,
    signal: AbortSignal,
  ): Promise<AppliedPreview> {
    this.assertActive(epoch);
    if (access.mode !== 'readWrite')
      throw new PlanningPreviewError('MCP-Zugriff ist schreibgeschützt.');
    const complete = this.applied.get(previewId);
    const draft = complete?.draft ?? this.drafts.get(previewId);
    if (!draft) throw new PlanningPreviewError(unknownPreview);
    this.check(draft, access, expectedRevision);
    signal.throwIfAborted();
    if (complete) return complete.result;
    const pending = this.applying.get(previewId);
    if (pending) return pending;
    if (draft.blockedBy === 'planningText')
      throw new PlanningPreviewError(
        'Diese Entscheidung erfordert die Freigabe der Planungstexte.',
      );
    if (draft.blockedBy === 'phaseReplacement')
      throw new PlanningPreviewError(
        'Bitte das Ersetzen der gespeicherten Phasen in einer neuen Vorschau ausdrücklich wählen.',
      );
    if (!draft.candidate)
      throw new PlanningPreviewError(
        'Bitte alle Entscheidungen in einer neuen Vorschau abschließen.',
      );
    const candidate = structuredClone(draft.candidate);
    const operation = Promise.resolve().then(async () => {
      const revision = await save(candidate, draft.expectedRevision, signal, () => {
        this.assertActive(epoch);
        this.check(draft, access, expectedRevision);
      });
      const result = {
        action: draft.action,
        macrocycleId: draft.macrocycleId,
        revision,
        ...draft.changes,
      };
      if (epoch === this.epoch) {
        this.drafts.delete(previewId);
        this.applied.set(previewId, {
          draft: { ...draft, candidate: null, state: null, expires: this.now() + this.ttlMs },
          result,
        });
        this.bound(this.applied);
      }
      return result;
    });
    this.applying.set(previewId, operation);
    try {
      return await operation;
    } finally {
      if (this.applying.get(previewId) === operation) this.applying.delete(previewId);
    }
  }

  private check(preview: StoredPreview, access: PlanningAccess, revision: number): void {
    if (
      preview.expires <= this.now() ||
      preview.access.mode !== access.mode ||
      preview.access.shareArcherNames !== access.shareArcherNames
    )
      throw new PlanningPreviewError(unknownPreview);
    if (preview.expectedRevision !== revision) throw new PlanningPreviewError(stalePreview);
  }

  private bound(map: Map<string, unknown>): void {
    for (const key of map.keys()) {
      if (map.size <= this.limit) break;
      if (!this.applying.has(key)) map.delete(key);
    }
  }
}
