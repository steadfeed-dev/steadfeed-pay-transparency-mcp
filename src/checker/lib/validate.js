const ATS = new Set(['greenhouse', 'lever', 'ashby']);
const KEYS = new Set(['boards', 'boardUrls', 'locations', 'countries', 'remoteOnly', 'titleKeywords', 'maxJobsPerCompany', 'normalizePay', 'includeJurisdictionContext']);

/**
 * Turn a public job-board or job URL into a board entry (and optional job id).
 * Supported: boards.greenhouse.io / job-boards.greenhouse.io / job-boards.eu.greenhouse.io /{slug}[/jobs/{id}],
 * jobs.lever.co/{slug}[/{id}], jobs.eu.lever.co/{slug}[/{id}], jobs.ashbyhq.com/{slug}[/{id}].
 */
export function parseBoardUrl(raw) {
    let u;
    try { u = new URL(String(raw).trim()); } catch { return null; }
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    const parts = u.pathname.split('/').filter(Boolean);
    const slugOk = (x) => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(x);
    if (['boards.greenhouse.io', 'job-boards.greenhouse.io', 'job-boards.eu.greenhouse.io'].includes(host)) {
        let slug = parts[0];
        if (slug === 'embed') slug = u.searchParams.get('for');
        if (!slugOk(slug)) return null;
        const jobIdx = parts.indexOf('jobs');
        const jobId = jobIdx >= 0 && /^\d+$/.test(parts[jobIdx + 1] ?? '') ? parts[jobIdx + 1] : null;
        return { board: { ats: 'greenhouse', slug }, jobId };
    }
    if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') {
        if (!slugOk(parts[0])) return null;
        const id = /^[0-9a-f-]{36}$/i.test(parts[1] ?? '') ? parts[1].toLowerCase() : null;
        return { board: { ats: 'lever', slug: parts[0], region: host === 'jobs.eu.lever.co' ? 'eu' : 'us' }, jobId: id };
    }
    if (host === 'jobs.ashbyhq.com') {
        if (!slugOk(parts[0])) return null;
        const id = /^[0-9a-f-]{36}$/i.test(parts[1] ?? '') ? parts[1].toLowerCase() : null;
        return { board: { ats: 'ashby', slug: parts[0] }, jobId: id };
    }
    return null;
}
export const EU = ['AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE','IT','LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE'];
export const ISO_COUNTRIES=new Set('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' '));
export function validCountry(c) { return ISO_COUNTRIES.has(c); }
function fail(message) { throw new Error(`Invalid input: ${message}`); }
function strings(value, field, max = 30) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > max || value.some(v => typeof v !== 'string' || !v.trim() || v.length > 100 || /[\x00-\x1f]/.test(v))) fail(`${field} must be an array of at most ${max} nonempty strings (1–100 characters).`);
    return [...new Set(value.map(v => v.trim()))];
}
export function validateInput(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('expected a JSON object.');
    for (const k of Object.keys(input)) if (!KEYS.has(k)) fail(`unknown field "${k}".`);
    if (input.boards !== undefined && (!Array.isArray(input.boards) || input.boards.length > 20)) fail('boards must contain at most 20 board objects.');
    if (input.boardUrls !== undefined && (!Array.isArray(input.boardUrls) || input.boardUrls.length > 50 || input.boardUrls.some(x => typeof x !== 'string'))) fail('boardUrls must be an array of at most 50 public job-board or job URLs.');
    if ((input.boards?.length ?? 0) + (input.boardUrls?.length ?? 0) < 1) fail('provide at least one entry in boards or boardUrls.');
    const seen = new Set();
    const boards = (input.boards ?? []).map((b, i) => {
        if (!b || typeof b !== 'object' || Array.isArray(b)) fail(`boards[${i}] must be an object.`);
        for (const k of Object.keys(b)) if (!['ats','slug','region','company'].includes(k)) fail(`boards[${i}]: unknown field "${k}".`);
        if (!ATS.has(b.ats)) fail(`boards[${i}].ats must be greenhouse, lever, or ashby.`);
        if (typeof b.slug !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(b.slug)) fail(`boards[${i}].slug must be a board slug, not a URL (letters, numbers, underscores and hyphens only).`);
        if (b.region !== undefined && (b.ats !== 'lever' || !['us','eu'].includes(b.region))) fail(`boards[${i}].region is only supported for Lever and must be us or eu.`);
        if (b.company !== undefined && (typeof b.company !== 'string' || !b.company.trim() || b.company.length > 100 || /[\x00-\x1f]/.test(b.company))) fail(`boards[${i}].company must be a nonempty display name, at most 100 characters.`);
        const region = b.ats === 'lever' ? b.region ?? 'us' : null;
        const key = `${b.ats}:${region}:${b.slug.toLowerCase()}`;
        if (seen.has(key)) fail(`duplicate board at boards[${i}].`);
        seen.add(key);
        return {...b, region, company: b.company?.trim()};
    });
    // Batch URLs: board URLs (whole board) and job URLs (that job only) merge into the same board list.
    const keyOf = (b) => `${b.ats}:${b.ats === 'lever' ? b.region ?? 'us' : null}:${b.slug.toLowerCase()}`;
    const urlJobs = new Map();
    for (const [i, raw] of (input.boardUrls ?? []).entries()) {
        const parsed = parseBoardUrl(raw);
        if (!parsed) fail(`boardUrls[${i}] is not a supported public job-board URL (Greenhouse, Lever or Ashby board or job link): "${String(raw).slice(0, 80)}".`);
        const b = { ...parsed.board, region: parsed.board.ats === 'lever' ? parsed.board.region ?? 'us' : null, company: undefined };
        const key = keyOf(b);
        const existing = boards.find((x) => keyOf(x) === key);
        if (existing) {
            if (!parsed.jobId) { delete existing.jobIds; } // whole board requested
            else if (existing.jobIds) existing.jobIds.push(parsed.jobId);
            continue;
        }
        if (parsed.jobId) b.jobIds = [parsed.jobId];
        if (!urlJobs.has(key)) { urlJobs.set(key, b); boards.push(b); }
        else {
            const cur = urlJobs.get(key);
            if (!parsed.jobId) delete cur.jobIds; else if (cur.jobIds) cur.jobIds.push(parsed.jobId);
        }
    }
    if (boards.length > 20) fail(`boards and boardUrls together resolve to ${boards.length} boards; the maximum is 20.`);
    for (const k of ['normalizePay', 'includeJurisdictionContext']) if (input[k] !== undefined && typeof input[k] !== 'boolean') fail(`${k} must be true or false, not a string.`);
    if (input.remoteOnly !== undefined && typeof input.remoteOnly !== 'boolean') fail('remoteOnly must be true or false, not a string.');
    const maxJobsPerCompany = input.maxJobsPerCompany ?? 100;
    if (!Number.isInteger(maxJobsPerCompany) || maxJobsPerCompany < 1 || maxJobsPerCompany > 1000) fail('maxJobsPerCompany must be an integer from 1 to 1000.');
    const countries = strings(input.countries, 'countries');
    if (countries.some(c => c !== 'EU' && !validCountry(c))) fail('countries must use uppercase ISO-3166 alpha-2 codes, or EU (e.g. US, GB, DE).');
    return {boards, normalizePay:input.normalizePay ?? true, includeJurisdictionContext:input.includeJurisdictionContext ?? true, locations:strings(input.locations,'locations'), countries:[...new Set(countries.flatMap(c => c === 'EU' ? EU : c))], titleKeywords:strings(input.titleKeywords,'titleKeywords'), remoteOnly:input.remoteOnly ?? false, maxJobsPerCompany};
}
