// Local Streamable HTTP runner (for tests): PORT=3100 node scripts/local-http.mjs
import http from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createServer } from '../src/server.js';
const port = Number(process.env.PORT || 3100);
http.createServer(async (req, res) => {
    if (new URL(req.url, 'http://x').pathname !== '/mcp' || req.method !== 'POST') { res.writeHead(404).end(); return; }
    const h = req.headers.authorization;
    const token = (typeof h === 'string' && h.replace(/^Bearer\s+/i, '')) || process.env.APIFY_TOKEN || undefined;
    const server = createServer({ getToken: () => token });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res);
}).listen(port, () => console.log('local mcp on ' + port));
