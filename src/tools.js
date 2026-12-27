// The three Steadfeed Pay Transparency MCP tools.
import { z } from 'zod';
import { analyze, fixes, describeRange, preprocess, STATE_NAMES } from './checker/engine.js';
import { extractPay } from './checker/lib/pay.js';
import { jurisdictionContext } from './checker/lib/jurisdictions.js';
import { fetchBoard, normalizeJob } from './checker/lib/boards.js';
import { htmlToText } from './checker/lib/text.js';
import { runActorSync, ApifyCallError } from './apify.js';
import { fetchPublicPage, pageToPosting, PageFetchError } from './fetchPage.js';
import { lookupLaws } from './laws.js';

export const MONITOR_ACTOR = 'pay-transparency-compliance-monitor';
export const EXTRACTOR_ACTOR = 'pay-transparency-extractor';
export const DISCLAIMER = 'Screening of posting text for potential pay-transparency issues. Every flagged item needs human review; it is not a finding of violation, not legal advice and not a compliance determination.';

const ATS_HOSTS = {
    'boards.greenhouse.io': 'greenhouse', 'job-boards.greenhouse.io': 'greenhouse', 'boards.eu.greenhouse.io': 'greenhouse', 'job-boards.eu.greenhouse.io': 'greenhouse',
    'jobs.lever.co': 'lever', 'jobs.eu.lever.co': 'lever',
    'jobs.ashbyhq.com': 'ashby',
};

/** Classify a URL: { kind: 'ats-board'|'ats-job'|'page', ats?, slug?, jobId?, region? } */
export function classifyUrl(raw) {
    let u;
    try { u = new URL(raw); } catch { return { kind: 'invalid' }; }
    const ats = ATS_HOSTS[u.hostname.toLowerCase()];
    if (!ats) return { kind: 'page' };
    const parts = u.pathname.split('/').filter(Boolean);
    if (!parts.length) return { kind: 'page' };
    const slug = parts[0];
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(slug)) return { kind: 'page' };
    const region = ats === 'lever' && /\.eu\./.test(u.hostname) ? 'eu' : ats === 'lever' ? 'us' : undefined;
    // greenhouse embed: /embed/job_app?for=slug&token=id
    if (ats === 'greenhouse' && parts[0] === 'embed') {
        const s = u.searchParams.get('for'); const id = u.searchParams.get('token');
        if (s) return id ? { kind: 'ats-job', ats, slug: s, jobId: id } : { kind: 'ats-board', ats, slug: s };
    }
    const rest = parts.slice(1).filter((p) => !/^(jobs|job)$/i.test(p));
    if (!rest.length) return { kind: 'ats-board', ats, slug, region };
    const jobId = rest.find((p) => /^[A-Za-z0-9-]{3,}$/.test(p) && !/^(apply|confirmation)$/i.test(p));
    return jobId ? { kind: 'ats-job', ats, slug, jobId, region } : { kind: 'ats-board', ats, slug, region };
}

const ghHeaders = { accept: 'application/json', 'user-agent': 'SteadfeedPayTransparencyMCP/0.1 (+https://getsteadfeed.com/)' };
async function getJson(url, fetchImpl) {
    const res = await fetchImpl(url, { headers: ghHeaders });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    return { status: res.status, data };
}

/** Read one public ATS job through the board's public JSON feed (same feeds the Steadfeed Actors read). */
export async function fetchAtsJob({ ats, slug, jobId, region }, fetchImpl = fetch) {
    const board = { ats, slug, region };
    const { raws } = await fetchBoard(board, (url) => getJson(url, fetchImpl));
    let raw = raws.find((r) => String(r.id) === String(jobId) || String(r.internal_job_id ?? '') === String(jobId));
    if (!raw && ats === 'greenhouse') {
        const d = await getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs/${encodeURIComponent(jobId)}?pay_transparency=true`, fetchImpl);
        if (d.status === 200 && d.data?.id != null) raw = d.data;
    }
    if (!raw) throw new PageFetchError(`Job ${jobId} was not found on the ${ats} board "${slug}". It may have closed; paste the posting text instead.`);
    const job = normalizeJob(board, raw);
    let description = job.description;
    if (ats === 'greenhouse') {
        // The pay_transparency detail adds the structured pay ranges some employers publish.
        const d = await getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs/${encodeURIComponent(raw.id)}?pay_transparency=true`, fetchImpl);
        if (d.status === 200 && d.data) raw = { ...raw, ...d.data };
    }
    const pay = extractPay(ats, raw, description);
    const structuredLines = (pay.paySource === 'structured' ? pay.payRanges : []).map((r) => r.rawPayText && !r.rawPayText.startsWith('{') ? r.rawPayText : describeStructured(r)).filter(Boolean);
    const text = [job.title, job.company ? `Company: ${job.company}` : null, job.locations.length ? `Location: ${job.locations.join('; ')}` : null, job.remote ? 'Workplace: fully remote' : null, '', description, ...structuredLines].filter((x) => x !== null).join('\n');
    return { text, job, pay, structured: pay.paySource === 'structured' };
}
function describeStructured(r) {
    const cur = r.currency === 'USD' || !r.currency ? '$' : `${r.currency} `;
    const per = r.payPeriod ? ` per ${r.payPeriod}` : '';
    if (r.payMin != null && r.payMax != null) return `Pay range: ${cur}${r.payMin.toLocaleString('en-US')} – ${cur}${r.payMax.toLocaleString('en-US')}${per}`;
    if (r.payMin != null) return `Pay: ${cur}${r.payMin.toLocaleString('en-US')}${per}`;
    if (r.payMax != null) return `Pay: up to ${cur}${r.payMax.toLocaleString('en-US')}${per}`;
    return null;
}

const VERDICT_TEXT = {
    likely_missing: 'Potential issue: a required pay range appears to be missing or not a real range.',
    review: 'Review suggested: the posting may be missing something a relevant law asks for.',
    looks_good: 'No potential issue found in the posting text for the laws screened.',
    no_law: 'No job-posting pay-transparency law was identified for this location.',
    need_location: 'Location needed: say where the job is (state/city or remote) so the right laws can be applied.',
};

function localScreen(text, { state, location, remote, employeeCount, hiringStates }, sourceInfo) {
    const r = analyze({ text, state: state ?? '', locationsText: location ?? '', remote: remote ?? 'auto', employees: employeeCount ?? null });
    // hiringStates: for remote US roles, keep remote-exposure laws limited to the states the employer hires in.
    let audit = r.audit;
    if (hiringStates?.length && r.isRemote) {
        const keep = new Set(hiringStates.map((s) => `US-${String(s).toUpperCase()}`));
        const f = audit.findings.filter((x) => x.basis !== 'remote_exposure' || (x.jurisdictions ?? [x.jurisdiction]).some((c) => keep.has(c)));
        audit = { ...audit, findings: f, lawsScreened: audit.lawsScreened.filter((l) => l.basis !== 'remote_exposure' || keep.has(l.code)) };
    }
    const ranges = (r.pay.payRanges ?? []).map((x) => ({ text: describeRange(x), min: x.payMin, max: x.payMax, currency: x.currency, period: x.payPeriod, type: x.rangeType, annualMin: x.annualMin ?? null, annualMax: x.annualMax ?? null, hourlyMin: x.hourlyMin ?? null, hourlyMax: x.hourlyMax ?? null }));
    return {
        mode: 'local-screen',
        ...sourceInfo,
        verdict: r.verdict,
        summary: VERDICT_TEXT[r.verdict] ?? r.verdict,
        status: audit.status,
        locations: r.locations,
        locationSource: r.locationSource,
        remote: r.isRemote,
        pay: { disclosed: r.pay.payRangeDisclosed, extractionStatus: r.pay.extractionStatus, ranges, vaguePayWording: r.vagueTerm },
        mentionsBenefits: audit.postingSignals?.mentionsBenefits ?? null,
        mentionsApplicationCloseDate: audit.postingSignals?.mentionsApplicationClose ?? null,
        lawsScreened: audit.lawsScreened,
        lawsSkipped: audit.lawsSkipped,
        upcomingLaws: (r.upcoming ?? []).map((u) => ({ code: u.code, name: u.name, effectiveDate: u.effectiveDate })),
        findings: audit.findings.map((f) => ({ law: f.jurisdictionName ?? f.jurisdiction, laws: f.jurisdictions ?? [f.jurisdiction], type: f.type, priority: f.reviewPriority, message: f.message, requirement: f.statuteSummary ?? null, source: f.sourceUrl ?? null, remoteNote: f.remoteNote ?? null, caveat: f.ruleCaveat ?? null })),
        suggestedFixes: fixes({ ...r, audit }).map((f) => `${f.title}: ${f.body}`),
        disclaimer: DISCLAIMER,
    };
}

const remoteEnum = z.enum(['auto', 'yes', 'no']);
const stateCode = z.string().min(2).max(40);

export const TOOLS = [
    {
        name: 'check_job_ad_compliance',
        title: 'Check a job ad for pay-transparency issues',
        description: 'Screen a job posting for POTENTIAL pay-transparency issues (missing pay range, open-ended "up to $X"/"$80k+", "DOE"/"competitive" instead of numbers, missing benefits or Colorado close-date wording) under US state and city laws (California, Colorado, New York incl. NYC, Washington, Illinois, Massachusetts, and more) and Canadian provincial laws (Ontario, British Columbia, PEI, New Brunswick). Give postingText (any job ad, pasted), a url (a public job page, or a Greenhouse/Lever/Ashby job link, read directly at no Actor cost), or boardUrls (whole Greenhouse/Lever/Ashby boards, screened by the Steadfeed Pay Transparency Compliance Monitor on your Apify account: $0.02 per posting). Returns a verdict, the laws screened, findings with official sources, and plain-English fixes. Not legal advice.',
        shape: {
            postingText: z.string().min(10).max(60_000).optional().describe('The full job posting text, including the location line and any pay line.'),
            url: z.string().url().optional().describe('Public URL of one job posting (any job page, or a Greenhouse, Lever or Ashby job link).'),
            boardUrls: z.array(z.string().url()).min(1).max(10).optional().describe('Whole Greenhouse, Lever or Ashby board URLs to screen with the Pay Transparency Compliance Monitor (1-10). Runs on your Apify account.'),
            state: stateCode.optional().describe('US state where the job is (name or 2-letter code), if the text does not say.'),
            location: z.string().max(200).optional().describe('City and state/province, e.g. "Brooklyn, NY" or "Toronto, ON", if the text does not say.'),
            remote: remoteEnum.optional().describe('Whether the role is remote: auto (detect from text, default), yes or no.'),
            employeeCount: z.number().int().min(1).optional().describe('Employer size, to skip laws that only apply above a size threshold.'),
            hiringStates: z.array(z.string().min(2).max(3)).max(30).optional().describe('For remote US roles: US state codes the employer hires in (e.g. CA, NY, WA). Default: every in-force US state law.'),
            maxJobsPerBoard: z.number().int().min(1).max(200).optional().describe('boardUrls only: cap on postings screened per board (default 25).'),
            maxCostUsd: z.number().min(0.05).max(5).optional().describe('boardUrls only: spending cap for the Monitor run on your Apify account.'),
        },
        billable: true,
    },
    {
        name: 'extract_job_pay_data',
        title: 'Extract pay ranges from job listings',
        description: 'Pull structured salary ranges and pay disclosures from job listings: minimum, maximum, currency, pay period, hourly and annual equivalents, the raw pay wording, and which pay-transparency laws are relevant to the location. Give postingText or a single job url (read directly at no Actor cost), or boardUrls of public Greenhouse, Lever or Ashby boards, which run the Steadfeed Job Pay-Transparency Extractor on your Apify account ($0.002 per job) and add per-company disclosure summaries. Informational extraction, not legal advice.',
        shape: {
            postingText: z.string().min(5).max(60_000).optional().describe('Job posting text to read the pay from.'),
            url: z.string().url().optional().describe('Public URL of one job posting (any job page, or a Greenhouse, Lever or Ashby job link).'),
            boardUrls: z.array(z.string().url()).min(1).max(10).optional().describe('Public Greenhouse, Lever or Ashby board (or job) URLs to run through the Job Pay-Transparency Extractor (1-10). Runs on your Apify account.'),
            location: z.string().max(200).optional().describe('Location of the job if the text does not say, e.g. "Seattle, WA".'),
            locations: z.array(z.string().max(80)).max(10).optional().describe('boardUrls only: keep jobs whose listed location contains any of these words.'),
            titleKeywords: z.array(z.string().max(80)).max(10).optional().describe('boardUrls only: keep jobs whose title contains any of these words.'),
            maxJobsPerBoard: z.number().int().min(1).max(500).optional().describe('boardUrls only: cap on jobs read per board (default 50).'),
            maxCostUsd: z.number().min(0.05).max(5).optional().describe('boardUrls only: spending cap for the Extractor run on your Apify account.'),
        },
        billable: true,
    },
    {
        name: 'lookup_state_pay_law',
        title: 'Look up pay-transparency posting laws',
        description: 'Fast read-only lookup of job-posting pay-transparency rules: US states (California, Colorado, New York, Washington, Illinois, Massachusetts, New Jersey, Minnesota, Maryland, Connecticut, Virginia, Maine, Vermont, and more), cities and counties (New York City, Westchester, Ithaca, Jersey City, Cleveland, Columbus), Canadian provinces (Ontario, British Columbia, PEI, New Brunswick) and the EU Pay Transparency Directive. Returns effective dates, who is covered, what a posting must show, remote-role notes, penalties, official sources and Steadfeed state pages. No input lists every tracked law, grouped by US, Canada and EU. Free; no Apify token needed.',
        shape: {
            jurisdiction: z.string().max(60).optional().describe('State, city, province or "EU", e.g. "California", "CA", "NYC", "Ontario", "BC". Omit or pass "all" to list every tracked law.'),
            region: z.enum(['all', 'US', 'Canada', 'EU']).optional().describe('When listing all laws, limit to one region.'),
            includeUpcoming: z.boolean().optional().describe('Include enacted laws not yet in force (default true).'),
        },
        billable: false,
    },
];

function pickSource(a) {
    const n = ['postingText', 'url', 'boardUrls'].filter((k) => a[k] != null && !(Array.isArray(a[k]) && !a[k].length));
    if (n.length === 0) throw new InputError('Give one of postingText, url or boardUrls.');
    if (n.length > 1) throw new InputError(`Give only one of postingText, url or boardUrls (got ${n.join(' and ')}).`);
    return n[0];
}
export class InputError extends Error {}

function normalizeState(s) {
    if (!s) return '';
    const up = s.trim().toUpperCase();
    if (STATE_NAMES[up]) return up;
    const hit = Object.entries(STATE_NAMES).find(([, n]) => n.toLowerCase() === s.trim().toLowerCase());
    return hit ? hit[0] : '';
}

/** Resolve postingText or a single url into posting text plus source info. */
async function textFromArgs(a, fetchImpl) {
    if (a.postingText) return { text: a.postingText, info: { source: 'pasted-text' } };
    const c = classifyUrl(a.url);
    if (c.kind === 'invalid') throw new InputError('That is not a valid URL.');
    if (c.kind === 'ats-board') return { board: a.url };
    if (c.kind === 'ats-job') {
        const j = await fetchAtsJob(c, fetchImpl);
        return { text: j.text, info: { source: `${c.ats}-public-feed`, url: a.url, title: j.job.title, company: j.job.company, feedLocations: j.job.locations }, job: j.job };
    }
    const page = await fetchPublicPage(a.url, { fetchImpl });
    const p = pageToPosting(page.body, page.contentType);
    if (!p.text || p.text.length < 40) throw new PageFetchError('The page had too little readable text (it may need JavaScript to load). Paste the posting text instead.');
    return { text: p.text, info: { source: p.source === 'json-ld' ? 'page-json-ld' : 'page-text', url: page.finalUrl, title: p.title, company: p.hiringOrganization } };
}

function capFor(units, unitPrice, max) {
    const est = Math.round((units * unitPrice + 0.02) * 100) / 100;
    return Math.min(max ?? Math.max(0.05, est), 5);
}

function summarizeMonitor(items) {
    const audits = items.filter((i) => i.recordType === 'posting_audit');
    const counts = {};
    for (const a of audits) counts[a.status] = (counts[a.status] ?? 0) + 1;
    return {
        postingsScreened: audits.length,
        statusCounts: counts,
        flagged: audits.filter((a) => ['potential_issue', 'review_suggested'].includes(a.status)).map((a) => ({ company: a.company, title: a.title, url: a.jobUrl, locations: a.locations, status: a.status, findings: (a.findings ?? []).filter((f) => f.reviewPriority !== 'low').map((f) => ({ type: f.type, priority: f.reviewPriority, laws: f.jurisdictions ?? [f.jurisdiction] })) })),
    };
}

export async function runTool(name, a, { getToken, fetchImpl = fetch }) {
    if (name === 'lookup_state_pay_law') return lookupLaws({ jurisdiction: a.jurisdiction, region: a.region ?? 'all', includeUpcoming: a.includeUpcoming ?? true });

    if (name === 'check_job_ad_compliance') {
        const src = pickSource(a);
        let boards = src === 'boardUrls' ? a.boardUrls : null;
        let resolved = null;
        if (!boards) {
            resolved = await textFromArgs(a, fetchImpl);
            if (resolved.board) boards = [resolved.board];
        }
        if (boards) {
            const bad = boards.filter((u) => classifyUrl(u).kind === 'page' || classifyUrl(u).kind === 'invalid');
            if (bad.length) throw new InputError(`boardUrls must be Greenhouse, Lever or Ashby links. Not supported: ${bad.join(', ')}. For another careers page, pass one job url or the postingText.`);
            const per = a.maxJobsPerBoard ?? 25;
            const cap = capFor(boards.length * per, 0.02, a.maxCostUsd);
            const input = { boardUrls: boards, watchlistId: `mcp-${Date.now().toString(36)}`, trackChanges: false, maxJobsPerCompany: per, ...(a.hiringStates && { hiringStates: a.hiringStates }), ...(a.employeeCount && { employeeCount: a.employeeCount }) };
            const { items, runId } = await runActorSync({ token: getToken(), actor: MONITOR_ACTOR, input, maxTotalChargeUsd: cap, fetchImpl });
            return { mode: 'compliance-monitor', actor: `steadfeed/${MONITOR_ACTOR}`, runId, maxCostUsd: cap, ...summarizeMonitor(items), items, disclaimer: DISCLAIMER };
        }
        const opts = { state: normalizeState(a.state), location: a.location || (resolved.job?.locations?.length ? resolved.job.locations.join('; ') : ''), remote: a.remote ?? (resolved.job?.remote === true ? 'yes' : 'auto'), employeeCount: a.employeeCount, hiringStates: a.hiringStates };
        return localScreen(resolved.text, opts, resolved.info);
    }

    if (name === 'extract_job_pay_data') {
        const src = pickSource(a);
        let boards = src === 'boardUrls' ? a.boardUrls : null;
        let resolved = null;
        if (!boards) {
            resolved = await textFromArgs(a, fetchImpl);
            if (resolved.board) boards = [resolved.board];
        }
        if (boards) {
            const bad = boards.filter((u) => classifyUrl(u).kind === 'page' || classifyUrl(u).kind === 'invalid');
            if (bad.length) throw new InputError(`boardUrls must be Greenhouse, Lever or Ashby links. Not supported: ${bad.join(', ')}. For another job page, pass one job url or the postingText.`);
            const per = a.maxJobsPerBoard ?? 50;
            const cap = capFor(boards.length * per, 0.002, a.maxCostUsd);
            const input = { boardUrls: boards, maxJobsPerCompany: per, normalizePay: true, includeJurisdictionContext: true, ...(a.locations && { locations: a.locations }), ...(a.titleKeywords && { titleKeywords: a.titleKeywords }) };
            const { items, runId } = await runActorSync({ token: getToken(), actor: EXTRACTOR_ACTOR, input, maxTotalChargeUsd: cap, fetchImpl });
            const jobs = items.filter((i) => i.recordType === 'job');
            return { mode: 'pay-extractor', actor: `steadfeed/${EXTRACTOR_ACTOR}`, runId, maxCostUsd: cap, jobsChecked: jobs.length, jobsWithPayRange: jobs.filter((j) => j.payRangeDisclosed).length, items };
        }
        const text = preprocess(resolved.text);
        const pay = extractPay('text', {}, text);
        // The same range can be read twice (e.g. once from the description and once from a structured pay field).
        const seen = new Set();
        pay.payRanges = (pay.payRanges ?? []).filter((x) => { const k = JSON.stringify([x.payMin, x.payMax, x.payPeriod, x.rangeType]); if (seen.has(k)) return false; seen.add(k); return true; });
        if (pay.extractionStatus === 'unparseable' && !/(?:\$|US\$|USD|€|£|CAD)\s?\d|\d\s?(?:USD|CAD|dollars)\b/i.test(text)) pay.extractionStatus = 'missing';
        const locs = a.location ? [a.location] : resolved.job?.locations?.length ? resolved.job.locations : (text.match(/^[ \t]*(?:job |work )?locations?\s*[:\-–]\s*(.{2,140})$/im)?.[1] ?? '').split(/\s*;\s*/).filter(Boolean);
        return {
            mode: 'local-extract',
            ...resolved.info,
            ...(resolved.job ? { title: resolved.job.title, company: resolved.job.company } : {}),
            locations: locs,
            payRangeDisclosed: pay.payRangeDisclosed,
            extractionStatus: pay.extractionStatus,
            paySource: resolved.structured ? 'structured (ATS pay field)' : pay.paySource,
            ranges: (pay.payRanges ?? []).map((x) => ({ text: describeRange(x), min: x.payMin, max: x.payMax, currency: x.currency, period: x.payPeriod, type: x.rangeType, annualMin: x.annualMin ?? null, annualMax: x.annualMax ?? null, hourlyMin: x.hourlyMin ?? null, hourlyMax: x.hourlyMax ?? null, label: x.label ?? null, rawPayText: x.rawPayText ?? null })),
            lawContext: jurisdictionContext(locs, resolved.job?.countries ?? [], resolved.job?.remote === true),
            note: 'Informational extraction of the pay wording found in the posting. Not legal advice.',
        };
    }
    throw new InputError(`Unknown tool ${name}`);
}

export { ApifyCallError, PageFetchError };
