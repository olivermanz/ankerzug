import type { McpServer } from '@modelcontextprotocol/server';
import gameSkill from '../../../skills/ankerzug-game-import/SKILL.md';
import gameFormat from '../../../skills/ankerzug-game-import/references/GAME_IMPORT_FORMAT.md';
import templateSkill from '../../../skills/ankerzug-template-import/SKILL.md';
import templateFormat from '../../../skills/ankerzug-template-import/references/TEMPLATE_IMPORT_FORMAT.md';

const imports = [
  {
    name: 'trainingseinheit',
    title: 'Word in Trainingseinheit übernehmen',
    skill: templateSkill,
    format: templateFormat,
    handoff:
      'Für die direkte Übernahme erzeuge ein Paket mit genau einer Vorlage. ' +
      'Wenn die Datei im lokalen MCP-Importordner liegt, übergib den Dateinamen und die IDs der Zieleinheit an import_training_session. ' +
      'Andernfalls liefere das Paket als Datei und bitte darum, es im Importordner abzulegen.',
  },
  {
    name: 'trainingsspiele',
    title: 'Word als Trainingsspiel importieren',
    skill: gameSkill,
    format: gameFormat,
    handoff:
      'Wenn die Datei im lokalen MCP-Importordner liegt, übergib den Dateinamen an import_training_games. ' +
      'Andernfalls liefere das Paket als Datei und bitte darum, es im Importordner abzulegen.',
  },
];

export const importInstructions =
  'For conversion of source documents, read the matching skill and JSON format at ' +
  imports.map(({ name }) => `ankerzug://import/${name}/{skill,format}`).join(' or ') +
  '.';

export function registerImportResources(server: McpServer): void {
  const mimeType = 'text/markdown';
  for (const { name, title, skill, format, handoff } of imports) {
    const prefix = `ankerzug://import/${name}`;
    const resources = [
      { uri: `${prefix}/skill`, title: `${title} · Anleitung`, text: skill },
      { uri: `${prefix}/format`, title: `${title} · JSON-Format`, text: format },
    ];
    for (const resource of resources) {
      const { uri, title, text } = resource;
      server.registerResource(
        `${name}-${uri.endsWith('/skill') ? 'skill' : 'format'}`,
        uri,
        { title, mimeType },
        () => ({
          contents: [{ uri, mimeType, text }],
        }),
      );
    }
    server.registerPrompt(
      name,
      { title, description: 'Angehängte Datei für Ankerzug aufbereiten.' },
      () => ({
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `${title}. Verwende die angehängte Quelldatei und folge der Anleitung und dem JSON-Format. ${handoff}`,
            },
          },
          ...resources.map(({ uri, text }) => ({
            role: 'user' as const,
            content: { type: 'resource' as const, resource: { uri, mimeType, text } },
          })),
        ],
      }),
    );
  }
}
