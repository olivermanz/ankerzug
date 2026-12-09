import { describe, expect, it } from 'vitest';
import packageFixture from '../../../fixtures/templates-package-v1.json';
import workspaceFixture from '../../../fixtures/workspace-v2.json';
import type { Workspace } from '../models';
import { type TemplatePackage } from './exchange';
import { previewSessionImport, projectSessionImport } from './session-import';

function fixture() {
  const workspace = structuredClone(workspaceFixture.workspace) as Workspace;
  const [cycle] = workspace.cycles;
  const [target] = cycle.sessions;
  const packet = structuredClone(packageFixture) as TemplatePackage;
  return {
    workspace,
    target,
    packet,
    destination: { macrocycleId: cycle.id, sessionId: target.id },
  };
}

describe('import into an existing training session', () => {
  it.each(['append', 'replace'] as const)(
    'uses the game-free legacy template package to %s blocks',
    (mode) => {
      const { workspace, target, packet, destination } = fixture();
      const before = structuredClone(workspace);
      const preview = previewSessionImport(workspace, packet, destination);
      const projected = projectSessionImport(workspace, preview, mode);
      const imported = projected.target.contents.at(-1)!;
      expect(imported.content).toBe(packet.templates[0].contents[0].content);
      expect(imported.id).not.toBe(packet.templates[0].contents[0].id);
      expect(projected.target.contents).toHaveLength(
        (mode === 'append' ? target.contents.length : 0) + 1,
      );
      expect(projected.target).toMatchObject({
        id: target.id,
        date: target.date,
        startTime: target.startTime,
        status: target.status,
        individuallyPlanned: true,
      });
      expect(projected.workspace.templates).toEqual(workspace.templates);
      expect(workspace).toEqual(before);
    },
  );

  it('rejects a stale preview, an absent destination and a multi-template package', () => {
    const { workspace, target, packet, destination } = fixture();
    const preview = previewSessionImport(workspace, packet, destination);
    target.notes += 'Edited';
    expect(() => projectSessionImport(workspace, preview, 'append')).toThrow('geändert');
    expect(() =>
      previewSessionImport(workspace, packet, {
        ...destination,
        sessionId: 'absent',
      }),
    ).toThrow('nicht gefunden');
    packet.templates.push(structuredClone(packet.templates[0]));
    expect(() => previewSessionImport(workspace, packet, destination)).toThrow('genau eine');
  });

  it('protects stored completion data during replacement', () => {
    const { workspace, target, packet, destination } = fixture();
    target.contents[0].actualArrowCount = 42;
    const preview = previewSessionImport(workspace, packet, destination);
    expect(() => projectSessionImport(workspace, preview, 'replace')).toThrow('Durchführungsdaten');
    const appended = projectSessionImport(workspace, preview, 'append');
    expect(appended.target.contents[0].actualArrowCount).toBe(42);
  });
});
