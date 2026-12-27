// Minimal Apify API client: run one of Steadfeed's public Actors synchronously with the CALLER's token.
export const API_BASE = 'https://api.apify.com/v2';
export const ACTOR_OWNER = 'steadfeed';

export class ApifyCallError extends Error {
    constructor(message, status) { super(message); this.status = status; }
}

const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT']);

async function apiJson(fetchImpl, url, init) {
    const res = await fetchImpl(url, init);
    const text = await res.text();
    if (res.status === 401 || res.status === 403) throw new ApifyCallError('Apify rejected the API token (401/403). Check the token and that it can run Actors.', res.status);
    if (res.status === 402) throw new ApifyCallError('Apify reports insufficient credit or the spend cap was too low for this run (402). Add credit or raise maxCostUsd.', 402);
    if (!res.ok) {
        let msg = text.slice(0, 300);
        try { msg = JSON.parse(text)?.error?.message ?? msg; } catch { /* keep raw */ }
        throw new ApifyCallError(`Apify API error ${res.status}: ${msg}`, res.status);
    }
    try { return JSON.parse(text); } catch { throw new ApifyCallError('Apify returned a non-JSON response.', 502); }
}

/**
 * Starts one Steadfeed Actor with the CALLER's token, waits for it to finish, and returns its dataset items plus the run id.
 */
export async function runActorSync({ token, actor, input, maxTotalChargeUsd, maxItems = 300, timeoutSecs = 240, fetchImpl = fetch }) {
    if (!token) throw new ApifyCallError('This call runs a Steadfeed Actor on your Apify account, so it needs your Apify API token. Pass "Authorization: Bearer <token>" (hosted) or set APIFY_TOKEN (local). Pasted posting text and lookup_state_pay_law work without a token.', 401);
    const auth = { authorization: `Bearer ${token}` };
    const qs = new URLSearchParams({ timeout: String(timeoutSecs), maxItems: String(maxItems), maxTotalChargeUsd: String(maxTotalChargeUsd), waitForFinish: '55' });
    let run = (await apiJson(fetchImpl, `${API_BASE}/acts/${ACTOR_OWNER}~${encodeURIComponent(actor)}/runs?${qs}`, {
        method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify(input),
    })).data;
    const runId = run?.id ?? null;
    const deadline = Date.now() + (timeoutSecs + 15) * 1000;
    while (run && !TERMINAL.has(run.status)) {
        if (Date.now() > deadline) {
            try { await fetchImpl(`${API_BASE}/actor-runs/${runId}/abort`, { method: 'POST', headers: auth }); } catch { /* best effort */ }
            throw new ApifyCallError(`The Actor did not finish within ${timeoutSecs}s (run ${runId} was stopped). Try fewer postings.`, 408);
        }
        run = (await apiJson(fetchImpl, `${API_BASE}/actor-runs/${runId}?waitForFinish=55`, { headers: auth })).data;
    }
    if (run.status === 'TIMED-OUT') throw new ApifyCallError(`The Actor did not finish within ${timeoutSecs}s (run ${runId}). Try fewer postings.`, 408);
    if (run.status !== 'SUCCEEDED') throw new ApifyCallError(`The Actor run ${runId} ended with status ${run.status}.`, 502);
    const items = await apiJson(fetchImpl, `${API_BASE}/datasets/${run.defaultDatasetId}/items?clean=false&limit=${maxItems}`, { headers: auth });
    return { items: Array.isArray(items) ? items : [items], runId, usageTotalUsd: run.usageTotalUsd ?? null, chargedEventCounts: run.chargedEventCounts ?? null };
}
