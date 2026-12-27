// Public ownership document for Glama connector claims.
export const GLAMA_CONNECTOR_CLAIM = {
    $schema: 'https://glama.ai/mcp/schemas/connector.json',
    maintainers: [{ email: 'hello@getsteadfeed.com' }],
};
const CLAIM_PATHS = new Set(['/mcp/.well-known/glama.json', '/mcp/.well-known/glama.json/', '/.well-known/glama.json', '/.well-known/glama.json/']);
export function serveGlamaJsonIfRequested(path, method, res) {
    if (!CLAIM_PATHS.has(path)) return false;
    if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain' }).end('Method not allowed');
        return true;
    }
    const body = `${JSON.stringify(GLAMA_CONNECTOR_CLAIM)}\n`;
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300', 'content-length': Buffer.byteLength(body) });
    if (method === 'HEAD') res.end(); else res.end(body);
    return true;
}
