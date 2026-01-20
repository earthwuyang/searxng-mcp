#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const SEARXNG_URL = process.env.SEARXNG_URL || "http://127.0.0.1:8080";
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS || 60_000);

// tiny in-memory cache
const cache = new Map(); // key -> { t, data }
function cacheGet(key) {
  const v = cache.get(key);
  if (!v) return null;
  if (Date.now() - v.t > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return v.data;
}
function cacheSet(key, data) {
  cache.set(key, { t: Date.now(), data });
}

async function searxSearch(query, numResults = 5, language = "en") {
  const cacheKey = JSON.stringify({ query, numResults, language });
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const url = new URL("/search", SEARXNG_URL);
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");
  url.searchParams.set("language", language);

  const res = await fetch(url.toString(), {
    headers: {
      "User-Agent": "mcp-searxng/0.1",
      "Accept": "application/json",
    },
  });

  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`SearXNG HTTP ${res.status}: ${txt.slice(0, 500)}`);
  }

  const data = await res.json();

  const results = (data.results || [])
    .slice(0, numResults)
    .map((r) => ({
      title: r.title || "",
      url: r.url || "",
      snippet: (r.content || r.snippet || "").replace(/\s+/g, " ").trim(),
      engine: r.engine || "",
    }));

  const out = { query, results };
  cacheSet(cacheKey, out);
  return out;
}

const server = new Server(
  { name: "searxng-web-search", version: "0.1.0" },
  { capabilities: { tools: {} } }
);

// 1) list tools
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "web_search",
        description:
          "Search the web via local SearXNG and return top results (title/url/snippet).",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", description: "Search query" },
            num_results: {
              type: "integer",
              description: "Number of results (1-10)",
              minimum: 1,
              maximum: 10,
              default: 5,
            },
            language: {
              type: "string",
              description: "Language code, e.g. en / zh-CN",
              default: "en",
            },
          },
          required: ["query"],
        },
      },
    ],
  };
});

// 2) call tool
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;

  if (name !== "web_search") {
    throw new Error(`Unknown tool: ${name}`);
  }

  const query = String(args?.query || "").trim();
  if (!query) throw new Error("Missing required argument: query");

  const numResultsRaw = args?.num_results ?? 5;
  const numResults = Math.max(1, Math.min(10, Number(numResultsRaw) || 5));

  const language = String(args?.language || "en");

  const out = await searxSearch(query, numResults, language);

  return {
    content: [
      {
        type: "text",
        text:
            "SEARCH_RESULTS:\n" +
            JSON.stringify(out, null, 2) +
            "\nEND_OF_SEARCH_RESULTS"
      },
    ],
  };
});

const transport = new StdioServerTransport();
await server.connect(transport);
