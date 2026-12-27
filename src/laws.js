// Read-only lookup of the pay-transparency posting rules Steadfeed tracks (same rule table as the free checker
// and the Pay Transparency Compliance Monitor), plus the plain-English state pages on getsteadfeed.com.
import { RULES, inForce, SECONDARY_NOTE } from './checker/lib/rules.js';
import { EU_DIRECTIVE, EU_NATIONAL_STATUS, REVIEWED_ON } from './checker/lib/jurisdictions.js';
import { STATE_NAMES, CHECKER_REVIEWED_ON } from './checker/engine.js';

export const LAWS_INDEX_URL = 'https://getsteadfeed.com/pay-transparency/laws/';
// State pages published at getsteadfeed.com/pay-transparency/laws/<slug>/
const STATE_PAGES = new Set(['ca', 'co', 'ct', 'il', 'ma', 'md', 'me', 'mn', 'nj', 'ny', 'va', 'vt', 'wa']);

const PROVINCE_NAMES = { BC: 'British Columbia', ON: 'Ontario', PE: 'Prince Edward Island', NB: 'New Brunswick' };
const ALIASES = {
    'washington dc': 'US-DC', 'dc': 'US-DC', 'district of columbia': 'US-DC', 'nyc': 'US-NY-NYC', 'new york city': 'US-NY-NYC',
    'westchester': 'US-NY-WES', 'westchester county': 'US-NY-WES', 'ithaca': 'US-NY-ITH', 'jersey city': 'US-NJ-JC',
    'cleveland': 'US-OH-CLE', 'columbus': 'US-OH-CMH', 'pei': 'CA-PE', 'ontario': 'CA-ON', 'british columbia': 'CA-BC',
    'new brunswick': 'CA-NB', 'prince edward island': 'CA-PE', 'eu': 'EU', 'european union': 'EU', 'europe': 'EU',
};

const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/[.,]/g, '').replace(/\s+/g, ' ');

function regionOf(rule) {
    if (rule.code.startsWith('CA-')) return 'Canada';
    if (rule.code.startsWith('EU')) return 'EU';
    return 'US';
}

export function pageUrlFor(rule) {
    const m = rule.code.match(/^US-([A-Z]{2})$/);
    if (m && STATE_PAGES.has(m[1].toLowerCase())) return `${LAWS_INDEX_URL}${m[1].toLowerCase()}/`;
    return null;
}

function describe(rule, asOf) {
    const region = regionOf(rule);
    return {
        code: rule.code,
        name: rule.name,
        region,
        level: rule.level ?? (region === 'Canada' ? 'province' : 'state'),
        status: inForce(rule, asOf) ? (rule.status === 'in_force_partially' ? 'in_force_partially' : 'in_force') : 'not_yet_in_force',
        effectiveDate: rule.effectiveDate ?? null,
        employerCoverage: rule.employerCoverage ?? null,
        minimumEmployees: rule.min ?? null,
        postingRequirement: rule.requirement ?? null,
        benefitsDescriptionRequired: rule.benefits === true,
        applicationCloseDateRequired: rule.closeDate === true,
        openEndedRanges: rule.openEnded === 'prohibited' ? 'not allowed (a minimum and maximum are required)' : 'treated as needing review',
        ...(rule.maxSpreadAnnual ? { maximumRangeSpread: `$${rule.maxSpreadAnnual.toLocaleString('en-US')} per year` } : {}),
        ...(rule.exemptAboveAnnual ? { exemptAbove: `jobs paying above $${rule.exemptAboveAnnual.toLocaleString('en-US')} per year` } : {}),
        remoteRoles: rule.remoteNote ?? null,
        penalties: rule.exposureNote ?? null,
        caveat: rule.ruleCaveat ?? null,
        officialSource: rule.sourceUrl ?? null,
        steadfeedPage: pageUrlFor(rule),
    };
}

function euEntry() {
    return {
        code: EU_DIRECTIVE.code, name: EU_DIRECTIVE.name, region: 'EU', level: 'directive',
        status: 'applies_through_national_law', effectiveDate: EU_DIRECTIVE.effectiveDate,
        postingRequirement: EU_DIRECTIVE.requirement,
        nationalTransposition: EU_NATIONAL_STATUS,
        officialSource: EU_DIRECTIVE.sourceUrl, steadfeedPage: null,
    };
}

/** Resolve free text such as "California", "CA", "US-CA", "NYC", "Ontario", "BC", "EU" to rule codes. */
export function resolveJurisdiction(q) {
    const n = norm(q);
    if (!n) return [];
    if (ALIASES[n]) return [ALIASES[n]];
    const upper = String(q).trim().toUpperCase();
    if (RULES[upper]) return [upper];
    if (STATE_NAMES[upper] || PROVINCE_NAMES[upper]) {
        const hits = Object.keys(RULES).filter((c) => c === `US-${upper}` || c === `CA-${upper}`);
        if (hits.length) return hits;
        return [];
    }
    const byName = Object.values(RULES).filter((r) => norm(r.name) === n).map((r) => r.code);
    if (byName.length) return byName;
    // "New York City" style contains, or state name prefix
    const partial = Object.values(RULES).filter((r) => norm(r.name).includes(n) && n.length >= 3).map((r) => r.code);
    return partial;
}

/**
 * @param {{ jurisdiction?: string, region?: 'all'|'US'|'Canada'|'EU', includeUpcoming?: boolean, asOf?: string }} p
 */
export function lookupLaws({ jurisdiction, region = 'all', includeUpcoming = true, asOf = new Date().toISOString() } = {}) {
    const meta = { reviewedOn: CHECKER_REVIEWED_ON, lawTableReviewedOn: REVIEWED_ON, lawsIndex: LAWS_INDEX_URL, penaltyNote: SECONDARY_NOTE, disclaimer: 'General information for writing clearer job postings. Not legal advice and not a compliance determination; verify with the official source.' };
    if (jurisdiction && norm(jurisdiction) !== 'all') {
        const codes = resolveJurisdiction(jurisdiction);
        if (!codes.length) {
            const st = Object.entries(STATE_NAMES).find(([, name]) => norm(name) === norm(jurisdiction));
            if (st) return { ...meta, query: jurisdiction, found: false, message: `No job-posting pay-transparency law is tracked for ${st[1]}. Other laws (for example pay-data reporting or equal-pay rules) may still apply.`, tracked: Object.values(RULES).map((r) => r.name) };
            return { ...meta, query: jurisdiction, found: false, message: `Could not match "${jurisdiction}" to a tracked jurisdiction. Try a state name or code (California, CA), a city (NYC, Jersey City), a Canadian province (Ontario, BC) or "EU".`, tracked: Object.values(RULES).map((r) => r.name) };
        }
        const results = codes.map((c) => (c === 'EU' ? euEntry() : describe(RULES[c], asOf)));
        // A state query also returns its city/county rules (e.g. New York -> NYC, Westchester, Ithaca).
        if (codes.length === 1 && /^US-[A-Z]{2}$/.test(codes[0])) {
            const st = codes[0].slice(3);
            for (const r of Object.values(RULES)) if (r.code.startsWith(`US-${st}-`)) results.push(describe(r, asOf));
        }
        return { ...meta, query: jurisdiction, found: true, count: results.length, results };
    }
    const want = (reg) => region === 'all' || region === reg;
    const results = Object.values(RULES)
        .filter((r) => want(regionOf(r)))
        .filter((r) => includeUpcoming || inForce(r, asOf))
        .map((r) => describe(r, asOf));
    if (want('EU')) results.push(euEntry());
    const groups = { US: results.filter((r) => r.region === 'US'), Canada: results.filter((r) => r.region === 'Canada'), EU: results.filter((r) => r.region === 'EU') };
    return { ...meta, query: jurisdiction ?? 'all', found: true, count: results.length, resultsByRegion: Object.fromEntries(Object.entries(groups).filter(([, v]) => v.length)) };
}
