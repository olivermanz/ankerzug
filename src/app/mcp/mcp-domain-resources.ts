import type { McpServer } from '@modelcontextprotocol/server';
import belastungsplanung from './domain/belastungsplanung.md';
import trainingseinheiten from './domain/trainingseinheiten.md';
import trainingsplanung from './domain/trainingsplanung.md';

const domainUriPrefix = 'ankerzug://domain/';
const planningResourceName = 'trainingsplanung';

const domainResources = [
  {
    name: planningResourceName,
    title: 'Trainingsplanung',
    description:
      'Makrozyklus, Mesozyklen, Wettkampfprioritäten, Planung zwischen nahen A-Wettkämpfen, Ferien und Erholung.',
    text: trainingsplanung,
  },
  {
    name: 'trainingseinheiten',
    title: 'Trainingseinheiten',
    description: 'Trainingsslots, Inhalte, Vorlagen und individuelle Aufgaben.',
    text: trainingseinheiten,
  },
  {
    name: 'belastungsplanung',
    title: 'Belastungsplanung',
    description: 'Umfang, Intensität, Wettkampfspezifik, Pfeilzahlen und Teilsummen.',
    text: belastungsplanung,
  },
];

export const domainDiscoveryHint =
  'For Ankerzug training questions, read the matching resource before consulting other sources. ' +
  `For training phases and competition planning, including nearby A competitions, read ${domainUriPrefix}${planningResourceName} via MCP resources/read.`;

export const domainInstructions = [
  'For questions about how Ankerzug plans training, read the matching Ankerzug resource via MCP (resources/read) as your first action, before answering or looking for other sources.',
  'Use the returned Markdown as the primary reference for Ankerzug behavior. If the topic is unclear, use resources/list to choose a resource and then read it.',
  ...domainResources.map(({ name, description }) => `- ${domainUriPrefix}${name} — ${description}`),
].join('\n');

export function registerDomainResources(server: McpServer): void {
  const mimeType = 'text/markdown';
  for (const { name, title, description, text } of domainResources) {
    const uri = `${domainUriPrefix}${name}`;
    server.registerResource(name, uri, { title, description, mimeType }, () => ({
      contents: [{ uri, mimeType, text }],
    }));
  }
}
