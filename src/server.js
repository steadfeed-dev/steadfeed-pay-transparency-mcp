import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { TOOLS, runTool, ApifyCallError, PageFetchError, InputError } from './tools.js';

export const SERVER_INFO = { name: 'steadfeed-pay-transparency-mcp', version: '0.1.0' };
export const INSTRUCTIONS = 'Steadfeed Pay Transparency MCP. To check one job ad, call check_job_ad_compliance with postingText or a job url (free, screened locally with the same rules as the Steadfeed Pay Transparency Compliance Monitor). To screen whole Greenhouse, Lever or Ashby boards, pass boardUrls (runs the Monitor on the caller\'s Apify account, $0.02 per posting). extract_job_pay_data returns structured salary ranges the same way (boards run the Job Pay-Transparency Extractor, $0.002 per job). lookup_state_pay_law explains the rules for a US state or city, a Canadian province or the EU. Results are potential issues for human review, not legal advice. Never repeat API tokens back.';

const MAX_TEXT = 90_000;

/**
 * @param {{getToken:()=>string|undefined, onToolSuccess?:(tool:object)=>Promise<void>, fetchImpl?:typeof fetch}} opts
 */
export function createServer({ getToken = () => undefined, onToolSuccess, fetchImpl } = {}) {
    const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });
    for (const tool of TOOLS) {
        server.registerTool(tool.name, {
            title: tool.title,
            description: tool.description,
            inputSchema: tool.shape,
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: tool.name !== 'lookup_state_pay_law' },
        }, async (args) => {
            try {
                const result = await runTool(tool.name, args ?? {}, { getToken, fetchImpl });
                if (tool.billable) await onToolSuccess?.(tool);
                let text = JSON.stringify(result, null, 1);
                if (text.length > MAX_TEXT && Array.isArray(result.items)) {
                    const kept = []; let size = 2000;
                    for (const it of result.items) { const s = JSON.stringify(it, null, 1); if (size + s.length > MAX_TEXT) break; kept.push(it); size += s.length; }
                    text = JSON.stringify({ ...result, items: kept, truncated: true, note: `Output truncated: showing ${kept.length} of ${result.items.length} rows. Re-run with a lower maxJobsPerBoard.` }, null, 1);
                }
                return { content: [{ type: 'text', text }] };
            } catch (err) {
                const known = err instanceof ApifyCallError || err instanceof PageFetchError || err instanceof InputError;
                const message = known ? err.message : `Tool failed: ${String(err?.message ?? err).slice(0, 300)}`;
                return { isError: true, content: [{ type: 'text', text: message }] };
            }
        });
    }
    return server;
}
