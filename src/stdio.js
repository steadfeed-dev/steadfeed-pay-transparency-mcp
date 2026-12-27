#!/usr/bin/env node
// Local stdio MCP server. APIFY_TOKEN is optional: pasted text, single job URLs and law lookups work without it;
// whole-board screening and extraction run Steadfeed Actors on your own Apify account and need it.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.js';

const server = createServer({ getToken: () => process.env.APIFY_TOKEN || undefined });
await server.connect(new StdioServerTransport());
