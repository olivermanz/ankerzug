import type { McpServer } from '@modelcontextprotocol/server';

export const sessionPdfAppUri = 'ui://ankerzug/session-pdf.html';

const page = `<!doctype html>
<html lang="de">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    :root { color-scheme: light dark; font: 14px system-ui, sans-serif; }
    body { margin: 0; padding: 12px; }
    button { font: inherit; padding: 6px 12px; border-radius: 6px; cursor: pointer; }
    p { margin: 8px 0 0; overflow-wrap: anywhere; }
    p:empty { display: none; }
  </style>
</head>
<body>
  <button type="button" disabled>Didaktisches Raster herunterladen</button>
  <p id="file"></p>
  <p id="status" role="status"></p>
  <script>
    const button = document.querySelector('button');
    const file = document.querySelector('#file');
    const status = document.querySelector('#status');
    let pdf;
    let hostOrigin;
    let standardDownload = false;
    let downloadId = 1;
    let pendingDownload;

    function send(message) {
      // The host origin is discovered in the handshake. Opaque origins require "*".
      parent.postMessage({ jsonrpc: '2.0', ...message }, hostOrigin ?? '*');
    }

    addEventListener('message', ({ source, origin, data }) => {
      if (source !== parent || data?.jsonrpc !== '2.0') return;
      if (hostOrigin && hostOrigin !== '*' && origin !== hostOrigin) return;

      if (data.id === 1 && data.result) {
        hostOrigin = origin === 'null' ? '*' : origin;
        standardDownload = Boolean(data.result.hostCapabilities?.downloadFile);
        send({ method: 'ui/notifications/initialized' });
        new ResizeObserver(() => send({
          method: 'ui/notifications/size-changed',
          params: { height: document.body.offsetHeight },
        })).observe(document.body);
      } else if (data.method === 'ui/notifications/tool-result') {
        const { content, isError } = data.params;
        pdf = content?.find((item) =>
          item.type === 'resource' && item.resource?.mimeType === 'application/pdf' &&
          typeof item.resource.blob === 'string',
        );
        const label = content?.find((item) => item.type === 'text')?.text ?? '';
        file.textContent = pdf ? label : '';
        button.disabled = !pdf;
        status.textContent = isError ? label : '';
      } else if (pendingDownload && data.id === pendingDownload) {
        pendingDownload = undefined;
        button.disabled = false;
        status.textContent = data.error || data.result?.isError ?
          'Der PDF-Download konnte nicht gestartet werden.' : '';
      }
    });

    button.addEventListener('click', () => {
      if (!pdf || pendingDownload) return;
      button.disabled = true;
      status.textContent = '';
      const id = ++downloadId;
      pendingDownload = id;
      // Codex Desktop also supports its original Blob-and-name download message.
      const params = standardDownload ? { contents: [pdf] } : {
        blob: new Blob([Uint8Array.from(atob(pdf.resource.blob), (char) => char.charCodeAt(0))],
          { type: 'application/pdf' }),
        name: file.textContent || 'Trainingseinheit.pdf',
      };
      send({ id, method: 'ui/download-file', params });
      setTimeout(() => {
        if (pendingDownload !== id) return;
        pendingDownload = undefined;
        button.disabled = false;
        status.textContent = 'Dieser Chat hat den PDF-Download nicht bestätigt.';
      }, 10000);
    });

    send({
      id: 1, method: 'ui/initialize',
      params: {
        appInfo: { name: 'Ankerzug PDF', version: '1.0.0' },
        appCapabilities: {},
        protocolVersion: '2026-01-26',
      },
    });
  </script>
</body>
</html>`;

export function registerSessionPdfApp(server: McpServer): void {
  const mimeType = 'text/html;profile=mcp-app';
  server.registerResource('session-pdf', sessionPdfAppUri, { mimeType }, () => ({
    contents: [{ uri: sessionPdfAppUri, mimeType, text: page }],
  }));
}
