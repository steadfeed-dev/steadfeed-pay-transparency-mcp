<p align="center">
  <img src="assets/logo.png" alt="getsteadfeed" height="72">
</p>

# Pay Transparency MCP Server

Give your AI agent (Claude, ChatGPT-style MCP clients, Cursor, VS Code, n8n, custom agents) three **pay-transparency tools for job postings**:

| Tool | What it does | Cost |
|---|---|---|
| `check_job_ad_compliance` | Screens a job ad for **potential** pay-transparency issues: a missing pay range, open-ended figures such as "up to $X" or "$80k+", "DOE" or "competitive salary" in place of numbers, and missing benefits or application close-date wording where a law asks for it. Covers US state and city laws (California, Colorado, New York including NYC, Washington, Illinois, Massachusetts, New Jersey, Minnesota, Maryland, Connecticut, Virginia, Maine, Vermont and more) and Canadian provincial laws (Ontario, British Columbia, PEI, New Brunswick). Returns a verdict, the laws screened, findings with official sources, and plain-English fixes. | Pasted text or one job URL: no Actor cost. Whole boards: [Pay Transparency Compliance Monitor](https://apify.com/steadfeed/pay-transparency-compliance-monitor), $0.02 per posting |
| `extract_job_pay_data` | Pulls structured salary ranges and pay disclosures from job listings: minimum, maximum, currency, pay period, hourly and annual equivalents, the raw pay wording, and the pay-transparency laws relevant to the location. | Pasted text or one job URL: no Actor cost. Whole boards: [Job Pay-Transparency Extractor](https://apify.com/steadfeed/pay-transparency-extractor), $0.002 per job |
| `lookup_state_pay_law` | Fast read-only lookup of pay-transparency posting rules for a US state or city, a Canadian province, or the EU Pay Transparency Directive: effective dates, who is covered, what a posting must show, remote-role notes, penalties and official sources. With no input it lists every tracked law, grouped by **US**, **Canada** and **EU**. | No Actor cost, no token needed |

Screening uses the same rule table, pay-range reader and screening logic as the Steadfeed Pay Transparency Compliance Monitor and the free [Steadfeed pay transparency checker](https://getsteadfeed.com/pay-transparency/checker/). Law details follow the state pages at [getsteadfeed.com/pay-transparency/laws](https://getsteadfeed.com/pay-transparency/laws/).

Results are a screening aid. Every flagged item is a **potential issue for human review**, not a finding of violation, not legal advice and not a compliance determination.

## Inputs

**`check_job_ad_compliance`**: give exactly one of
* `postingText`: the full job ad, pasted. Optionally add `state`, `location`, `remote` (`auto`, `yes`, `no`) and `employeeCount`.
* `url`: one public job posting. Greenhouse, Lever and Ashby job links are read from the board's public feed; other job pages are read from the page (schema.org JobPosting data when the page has it, otherwise the visible text).
* `boardUrls`: 1 to 10 whole Greenhouse, Lever or Ashby boards, screened by the Pay Transparency Compliance Monitor on your Apify account. Options: `maxJobsPerBoard` (default 25), `hiringStates`, `employeeCount`, `maxCostUsd`.

**`extract_job_pay_data`**: the same three inputs. For `boardUrls`, the Job Pay-Transparency Extractor runs on your Apify account and adds per-company disclosure summaries. Options: `maxJobsPerBoard` (default 50), `locations`, `titleKeywords`, `maxCostUsd`.

**`lookup_state_pay_law`**: `jurisdiction` (for example "California", "CA", "NYC", "Ontario", "BC", "EU"), `region` (`all`, `US`, `Canada`, `EU`), `includeUpcoming`.

## Example prompts

* "Check this job ad for pay transparency problems: ..."
* "Does https://job-boards.greenhouse.io/example/jobs/1234567 show a pay range that meets New York and California rules?"
* "Screen every posting on https://jobs.ashbyhq.com/example and list the ones with potential pay-range issues."
* "What salary range does this posting list, and what is it per hour?"
* "What does Ontario require in a job posting, and when did it start?"

## Connect (hosted, no install)

The hosted server runs on Apify in Standby mode:

```
https://steadfeed--pay-transparency-mcp.apify.actor/mcp
```

Send your Apify API token as `Authorization: Bearer <your Apify token>`. Or connect through Apify's MCP gateway with OAuth:

```
https://mcp.apify.com?tools=steadfeed/pay-transparency-mcp
```

Example client configuration (Streamable HTTP):

```json
{
  "mcpServers": {
    "steadfeed-pay-transparency": {
      "url": "https://steadfeed--pay-transparency-mcp.apify.actor/mcp",
      "headers": { "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>" }
    }
  }
}
```

## Run locally (stdio)

```bash
APIFY_TOKEN=<your Apify token> npx -y steadfeed-pay-transparency-mcp
```

`APIFY_TOKEN` is optional: pasted text, single job URLs and law lookups work without it. It is only needed to screen or extract whole boards.

```json
{
  "mcpServers": {
    "steadfeed-pay-transparency": {
      "command": "npx",
      "args": ["-y", "steadfeed-pay-transparency-mcp"],
      "env": { "APIFY_TOKEN": "<YOUR_APIFY_API_TOKEN>" }
    }
  }
}
```

## Cost

* Pasted text, single job URLs and `lookup_state_pay_law` do not start any Actor.
* Whole-board calls run the underlying Steadfeed Actor on **your** Apify account at its normal price (table above), with a hard spend cap sized to the request (minimum $0.05). Override it with `maxCostUsd` ($0.05 to $5).
* On the hosted version, each successful `check_job_ad_compliance` or `extract_job_pay_data` call adds this server's own fee of **$0.001** (plus a $0.00005 start event). `lookup_state_pay_law` and failed calls are free. Running the package locally has no wrapper fee.

## Notes and limits

* Only public pages are read. Nothing logs in, bypasses paywalls or bot protection. Pages that need JavaScript to show the posting may return too little text; paste the posting text instead.
* Private, loopback and internal network addresses are refused.
* Single job URLs are screened from the text the server can read. A pay range shown only in an image or attachment is not seen.
* Stateless Streamable HTTP; the hosted endpoint is `POST /mcp`.
* The server never stores or logs your token.
* Keep your API keys private: do not enter real tokens into third-party gateway demos that may log tool inputs.

## Development

```bash
npm install
npm test
PORT=3100 node scripts/local-http.mjs   # local Streamable HTTP endpoint at /mcp
node scripts/mcp-client.mjs stdio list
```

Not affiliated with Apify, Greenhouse, Lever, Ashby or any government agency.
