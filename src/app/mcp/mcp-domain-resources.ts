import type { McpServer } from '@modelcontextprotocol/server';
import belastungsplanung from './domain/belastungsplanung.md';
import trainingseinheiten from './domain/trainingseinheiten.md';
import trainingsplanung from './domain/trainingsplanung.md';

const domainResources = [
  {
    name: 'trainingsplanung',
    title: 'Trainingsplanung',
    description: 'Makrozyklus, Mesozyklen, Wettkampfprioritäten, Ferien und Erholung.',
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

export function registerDomainResources(server: McpServer): void {
  const mimeType = 'text/markdown';
  for (const { name, title, description, text } of domainResources) {
    const uri = `ankerzug://domain/${name}`;
    server.registerResource(name, uri, { title, description, mimeType }, () => ({
      contents: [{ uri, mimeType, text }],
    }));
  }
}
