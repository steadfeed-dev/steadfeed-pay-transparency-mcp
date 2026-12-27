// Fetch a public job-posting page and turn it into plain text for the local screening engine.
// Safety: only http/https on public hosts; private, loopback and link-local addresses are refused (SSRF guard);
// redirects are followed manually and re-checked; size and time are capped.
import dns from 'node:dns/promises';
import net from 'node:net';
import { htmlToText, decodeEntities } from './checker/lib/text.js';

export class PageFetchError extends Error {}

const MAX_BYTES = 3_000_000;
const TIMEOUT_MS = 20_000;
const UA = 'Mozilla/5.0 (compatible; SteadfeedPayTransparencyMCP/0.1; +https://getsteadfeed.com/)';

function isPrivateIp(ip) {
    if (net.isIPv4(ip)) {
        const [a, b] = ip.split('.').map(Number);
        return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
    }
    const s = ip.toLowerCase();
    if (s === '::1' || s === '::') return true;
    if (s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe8') || s.startsWith('fe9') || s.startsWith('fea') || s.startsWith('feb')) return true;
    const m = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (m) return isPrivateIp(m[1]);
    return false;
}

export async function assertPublicUrl(raw, lookup = dns.lookup) {
    let u;
    try { u = new URL(raw); } catch { throw new PageFetchError('That is not a valid URL.'); }
    if (!['http:', 'https:'].includes(u.protocol)) throw new PageFetchError('Only http and https URLs can be checked.');
    if (u.username || u.password) throw new PageFetchError('URLs with embedded credentials are not accepted.');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) throw new PageFetchError('Only public web pages can be checked.');
    let addrs;
    if (net.isIP(host)) addrs = [{ address: host }];
    else {
        try { addrs = await lookup(host, { all: true }); } catch { throw new PageFetchError(`Could not resolve ${host}.`); }
    }
    if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new PageFetchError('Only public web pages can be checked.');
    return u;
}

async function readCapped(res) {
    const reader = res.body?.getReader?.();
    if (!reader) return await res.text();
    const chunks = []; let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        chunks.push(value);
        if (size > MAX_BYTES) { try { await reader.cancel(); } catch { /* ignore */ } break; }
    }
    return new TextDecoder('utf-8').decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
}

/** GET a public page (manual redirects, max 5). Returns { finalUrl, status, contentType, body }. */
export async function fetchPublicPage(raw, { fetchImpl = fetch, lookup } = {}) {
    let url = await assertPublicUrl(raw, lookup);
    for (let hop = 0; hop < 6; hop++) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
        let res;
        try {
            res = await fetchImpl(url.href, { redirect: 'manual', signal: ctrl.signal, headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,application/json;q=0.8,*/*;q=0.5', 'accept-language': 'en-US,en;q=0.8' } });
        } catch (e) {
            clearTimeout(timer);
            throw new PageFetchError(e?.name === 'AbortError' ? `The page did not respond within ${TIMEOUT_MS / 1000}s.` : `Could not fetch the page: ${String(e?.message ?? e).slice(0, 160)}`);
        }
        try {
            if ([301, 302, 303, 307, 308].includes(res.status)) {
                const loc = res.headers.get('location');
                if (!loc) throw new PageFetchError(`The page redirected (HTTP ${res.status}) without a destination.`);
                url = await assertPublicUrl(new URL(loc, url).href, lookup);
                continue;
            }
            if (!res.ok) throw new PageFetchError(`The page returned HTTP ${res.status}. If the site blocks automated readers, paste the posting text instead.`);
            const body = await readCapped(res);
            return { finalUrl: url.href, status: res.status, contentType: res.headers.get('content-type') ?? '', body };
        } finally { clearTimeout(timer); }
    }
    throw new PageFetchError('Too many redirects.');
}

function* jsonLdObjects(html) {
    for (const m of String(html).matchAll(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
        let data;
        try { data = JSON.parse(m[1].trim()); } catch { try { data = JSON.parse(decodeEntities(m[1].trim())); } catch { continue; } }
        const stack = Array.isArray(data) ? [...data] : [data];
        while (stack.length) {
            const o = stack.shift();
            if (!o || typeof o !== 'object') continue;
            if (Array.isArray(o['@graph'])) stack.push(...o['@graph']);
            yield o;
        }
    }
}

const UNIT = { HOUR: 'hour', DAY: 'day', WEEK: 'week', MONTH: 'month', YEAR: 'year' };
function salaryLine(bs) {
    if (!bs || typeof bs !== 'object') return null;
    const cur = typeof bs.currency === 'string' ? bs.currency.toUpperCase() : '';
    const v = bs.value ?? bs;
    const sym = cur === 'USD' ? '$' : cur === 'CAD' ? 'CAD ' : cur === 'EUR' ? '€' : cur === 'GBP' ? '£' : cur ? `${cur} ` : '$';
    const unit = UNIT[String(v.unitText ?? '').toUpperCase()] ?? null;
    const per = unit ? ` per ${unit}` : '';
    const fmt = (n) => `${sym}${Number(n).toLocaleString('en-US')}`;
    if (v.minValue != null && v.maxValue != null) return `Pay range: ${fmt(v.minValue)} – ${fmt(v.maxValue)}${per}`;
    if (v.value != null && typeof v.value !== 'object') return `Pay: ${fmt(v.value)}${per}`;
    if (v.minValue != null) return `Pay: from ${fmt(v.minValue)}${per}`;
    if (v.maxValue != null) return `Pay: up to ${fmt(v.maxValue)}${per}`;
    return null;
}

function placeText(p) {
    if (!p) return null;
    if (typeof p === 'string') return p;
    const a = p.address ?? p;
    if (typeof a === 'string') return a;
    const parts = [a.addressLocality, typeof a.addressRegion === 'string' ? a.addressRegion : a.addressRegion?.name, typeof a.addressCountry === 'string' ? a.addressCountry : a.addressCountry?.name].filter((x) => typeof x === 'string' && x.trim());
    return parts.length ? parts.join(', ') : null;
}

/**
 * Turn a fetched page into posting text. Prefers schema.org JobPosting JSON-LD (title, locations, salary, description),
 * which most job boards embed; otherwise uses the visible page text.
 * @returns {{ text: string, source: 'json-ld'|'page-text', title: string|null, locations: string[], remote: boolean|null, hiringOrganization: string|null }}
 */
export function pageToPosting(body, contentType = '') {
    if (/json/i.test(contentType)) {
        try { return { text: JSON.stringify(JSON.parse(body), null, 1).slice(0, 60_000), source: 'page-text', title: null, locations: [], remote: null, hiringOrganization: null }; } catch { /* fall through */ }
    }
    for (const o of jsonLdObjects(body)) {
        const types = [].concat(o['@type'] ?? []);
        if (!types.includes('JobPosting')) continue;
        const locations = []
            .concat(o.jobLocation ?? [])
            .map(placeText).filter(Boolean);
        const remote = /TELECOMMUTE/i.test(String(o.jobLocationType ?? ''));
        if (remote) for (const r of [].concat(o.applicantLocationRequirements ?? [])) { const t = placeText(r) ?? r?.name; if (typeof t === 'string') locations.push(`Remote, ${t}`); }
        if (remote && !locations.length) locations.push('Remote');
        const sal = salaryLine(o.baseSalary) ?? salaryLine(o.estimatedSalary);
        const org = typeof o.hiringOrganization === 'string' ? o.hiringOrganization : o.hiringOrganization?.name ?? null;
        const desc = htmlToText(decodeEntities(String(o.description ?? '')));
        const text = [o.title ? String(o.title) : null, org ? `Company: ${org}` : null, locations.length ? `Location: ${[...new Set(locations)].join('; ')}` : null, remote ? 'Workplace: fully remote' : null, '', desc, sal ? `\n${sal}` : null].filter((x) => x !== null).join('\n');
        if (desc.length > 40 || sal) return { text, source: 'json-ld', title: o.title ? String(o.title) : null, locations: [...new Set(locations)], remote: remote ? true : null, hiringOrganization: org };
    }
    const main = String(body).match(/<main[\s\S]*?<\/main>/i)?.[0] ?? String(body).replace(/<(nav|header|footer)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
    const title = decodeEntities(String(body).match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').trim() || null;
    return { text: htmlToText(main).slice(0, 60_000), source: 'page-text', title, locations: [], remote: null, hiringOrganization: null };
}
