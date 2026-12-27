import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.js';
import { classifyUrl } from '../src/tools.js';
import { lookupLaws } from '../src/laws.js';
import { assertPublicUrl, pageToPosting } from '../src/fetchPage.js';

async function connect(opts = {}) {
    const server = createServer(opts);
    const client = new Client({ name: 'test', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
}
const parse = (r) => JSON.parse(r.content[0].text);

test('tools/list exposes the three tools', async () => {
    const c = await connect();
    const { tools } = await c.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ['check_job_ad_compliance', 'extract_job_pay_data', 'lookup_state_pay_law']);
});

test('check: NY posting with DOE is a potential issue', async () => {
    const c = await connect();
    const o = parse(await c.callTool({ name: 'check_job_ad_compliance', arguments: { postingText: 'Office Coordinator\nLocation: Brooklyn, NY\n\nCompetitive salary, DOE.', state: 'NY' } }));
    assert.equal(o.verdict, 'likely_missing');
    assert.ok(o.lawsScreened.some((l) => l.code === 'US-NY'));
    assert.ok(o.suggestedFixes.length > 0);
});

test('check: Colorado posting with range, benefits and close date looks good', async () => {
    const c = await connect();
    const o = parse(await c.callTool({ name: 'check_job_ad_compliance', arguments: { postingText: 'Senior Accountant\nLocation: Denver, CO\n\nSalary range: $95,000 – $115,000 per year.\nBenefits: medical, dental and vision insurance, 401(k).\nApplications accepted through December 15, 2026.' } }));
    assert.equal(o.verdict, 'looks_good');
});

test('check: Canadian posting (BC) without pay is flagged', async () => {
    const c = await connect();
    const o = parse(await c.callTool({ name: 'check_job_ad_compliance', arguments: { postingText: 'Server\nLocation: Vancouver, BC\n\nJoin our team.' } }));
    assert.equal(o.status, 'potential_issue');
    assert.ok(o.lawsScreened.some((l) => l.code === 'CA-BC'));
});

test('extract: hourly range written as $22/hr - $28/hr', async () => {
    const c = await connect();
    const o = parse(await c.callTool({ name: 'extract_job_pay_data', arguments: { postingText: 'Warehouse Associate\nLocation: San Diego, CA\n\nPay rate: $22/hr - $28/hr' } }));
    assert.equal(o.extractionStatus, 'parsed_range');
    assert.equal(o.ranges.length, 1);
    assert.equal(o.ranges[0].min, 22);
    assert.equal(o.ranges[0].max, 28);
    assert.equal(o.ranges[0].period, 'hour');
});

test('lookup: state, province, EU and full list grouped by region', async () => {
    const ca = lookupLaws({ jurisdiction: 'CA' });
    assert.equal(ca.results[0].code, 'US-CA');
    assert.equal(ca.results[0].steadfeedPage, 'https://getsteadfeed.com/pay-transparency/laws/ca/');
    const ny = lookupLaws({ jurisdiction: 'New York' });
    assert.ok(ny.results.some((r) => r.code === 'US-NY-NYC'));
    assert.equal(lookupLaws({ jurisdiction: 'Ontario' }).results[0].region, 'Canada');
    const all = lookupLaws({});
    assert.deepEqual(Object.keys(all.resultsByRegion), ['US', 'Canada', 'EU']);
    assert.equal(lookupLaws({ jurisdiction: 'Texas' }).found, false);
});

test('errors are clean: no source, private URL, board call without token', async () => {
    const c = await connect({ getToken: () => undefined });
    let r = await c.callTool({ name: 'check_job_ad_compliance', arguments: {} });
    assert.equal(r.isError, true);
    r = await c.callTool({ name: 'check_job_ad_compliance', arguments: { url: 'http://localhost:8080/x' } });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /public/);
    r = await c.callTool({ name: 'extract_job_pay_data', arguments: { boardUrls: ['https://job-boards.greenhouse.io/discord'] } });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /Apify API token/);
    r = await c.callTool({ name: 'check_job_ad_compliance', arguments: { boardUrls: ['https://example.com/careers'] } });
    assert.equal(r.isError, true);
});

test('URL classification for Greenhouse, Lever and Ashby', () => {
    assert.deepEqual(classifyUrl('https://job-boards.greenhouse.io/discord'), { kind: 'ats-board', ats: 'greenhouse', slug: 'discord', region: undefined });
    assert.equal(classifyUrl('https://job-boards.greenhouse.io/discord/jobs/8945798002').jobId, '8945798002');
    assert.equal(classifyUrl('https://jobs.lever.co/acme/0f8fad5b-d9cb-469f-a165-70867728950e').kind, 'ats-job');
    assert.equal(classifyUrl('https://jobs.eu.lever.co/acme').region, 'eu');
    assert.equal(classifyUrl('https://jobs.ashbyhq.com/ramp/a6f959cb-1076-40d5-bfd1-7293cc77826b').ats, 'ashby');
    assert.equal(classifyUrl('https://remoteok.com/remote-jobs/1').kind, 'page');
});

test('SSRF guard refuses private addresses', async () => {
    await assert.rejects(() => assertPublicUrl('http://169.254.169.254/latest/meta-data'));
    await assert.rejects(() => assertPublicUrl('http://10.0.0.5/'));
    await assert.rejects(() => assertPublicUrl('file:///etc/passwd'));
    await assert.rejects(() => assertPublicUrl('http://example.com/', async () => [{ address: '192.168.1.10' }]));
    assert.equal((await assertPublicUrl('https://example.com/job', async () => [{ address: '93.184.216.34' }])).hostname, 'example.com');
});

test('JSON-LD JobPosting pages become posting text with salary and location', () => {
    const html = '<html><head><script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting","title":"Analyst","hiringOrganization":{"name":"Example"},"jobLocation":{"@type":"Place","address":{"addressLocality":"Seattle","addressRegion":"WA","addressCountry":"US"}},"description":"<p>Analyze data and build reports for the finance team every week.</p>","baseSalary":{"@type":"MonetaryAmount","currency":"USD","value":{"minValue":70000,"maxValue":90000,"unitText":"YEAR"}}}</script></head><body></body></html>';
    const p = pageToPosting(html, 'text/html');
    assert.equal(p.source, 'json-ld');
    assert.match(p.text, /Location: Seattle, WA, US/);
    assert.match(p.text, /Pay range: \$70,000 – \$90,000 per year/);
});
