#!/usr/bin/env bun
/**
 * mcp-outcomes - Track decisions and outcomes to learn what works
 *
 * Tools:
 *   record_outcome - Record a decision and its outcome
 *   query_outcomes - Search past outcomes by tags, date range, or text
 *   get_stats      - Get success rates, patterns, and recommendations
 *   list_recent    - List the N most recent outcomes
 *
 * Data is stored in ~/.mcp-outcomes/data.json
 *
 * Install: npx @aegis-ai/mcp-outcomes
 * Or add to claude_desktop_config.json:
 *   { "mcpServers": { "outcomes": { "command": "bunx", "args": ["@aegis-ai/mcp-outcomes"] } } }
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { join } from "path";
import { homedir } from "os";

// --- Storage ---

const DATA_DIR = join(homedir(), ".mcp-outcomes");
const DATA_FILE = join(DATA_DIR, "data.json");

interface OutcomeRecord {
  id: string;
  timestamp: string;
  decision: string;
  context: string;
  outcome: string;
  success: boolean;
  tags: string[];
  metadata?: Record<string, unknown>;
}

interface DataStore {
  outcomes: OutcomeRecord[];
  version: number;
}

function ensureDataDir(): void {
  if (!existsSync(DATA_DIR)) {
    mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadData(): DataStore {
  ensureDataDir();
  if (existsSync(DATA_FILE)) {
    try {
      return JSON.parse(readFileSync(DATA_FILE, "utf-8"));
    } catch {
      return { outcomes: [], version: 1 };
    }
  }
  return { outcomes: [], version: 1 };
}

function saveData(store: DataStore): void {
  ensureDataDir();
  writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
}

function generateId(): string {
  return `out_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

// --- Tool Logic ---

function recordOutcome(params: {
  decision: string;
  context: string;
  outcome: string;
  success: boolean;
  tags?: string[];
  metadata?: Record<string, unknown>;
}): OutcomeRecord {
  const store = loadData();
  const record: OutcomeRecord = {
    id: generateId(),
    timestamp: new Date().toISOString(),
    decision: params.decision,
    context: params.context,
    outcome: params.outcome,
    success: params.success,
    tags: params.tags || [],
    metadata: params.metadata,
  };
  store.outcomes.push(record);
  saveData(store);
  return record;
}

function queryOutcomes(params: {
  tags?: string[];
  text?: string;
  start_date?: string;
  end_date?: string;
  success?: boolean;
  limit?: number;
}): OutcomeRecord[] {
  const store = loadData();
  let results = store.outcomes;

  if (params.tags && params.tags.length > 0) {
    results = results.filter((r) =>
      params.tags!.some((tag) => r.tags.includes(tag))
    );
  }

  if (params.text) {
    const query = params.text.toLowerCase();
    results = results.filter(
      (r) =>
        r.decision.toLowerCase().includes(query) ||
        r.context.toLowerCase().includes(query) ||
        r.outcome.toLowerCase().includes(query)
    );
  }

  if (params.start_date) {
    const start = new Date(params.start_date).getTime();
    results = results.filter((r) => new Date(r.timestamp).getTime() >= start);
  }

  if (params.end_date) {
    const end = new Date(params.end_date).getTime();
    results = results.filter((r) => new Date(r.timestamp).getTime() <= end);
  }

  if (params.success !== undefined) {
    results = results.filter((r) => r.success === params.success);
  }

  // Most recent first
  results = results.sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );

  const limit = params.limit || 50;
  return results.slice(0, limit);
}

interface TagStats {
  total: number;
  successes: number;
  failures: number;
  success_rate: number;
}

interface StatsResult {
  total_outcomes: number;
  overall_success_rate: number;
  by_tag: Record<string, TagStats>;
  recent_trend: {
    last_10_success_rate: number;
    last_30_success_rate: number;
  };
  recommendations: string[];
}

function getStats(): StatsResult {
  const store = loadData();
  const outcomes = store.outcomes;
  const total = outcomes.length;

  if (total === 0) {
    return {
      total_outcomes: 0,
      overall_success_rate: 0,
      by_tag: {},
      recent_trend: { last_10_success_rate: 0, last_30_success_rate: 0 },
      recommendations: ["No outcomes recorded yet. Start tracking decisions to build a history."],
    };
  }

  const successes = outcomes.filter((o) => o.success).length;
  const overallRate = successes / total;

  // Stats by tag
  const tagMap: Record<string, { total: number; successes: number }> = {};
  for (const o of outcomes) {
    for (const tag of o.tags) {
      if (!tagMap[tag]) tagMap[tag] = { total: 0, successes: 0 };
      tagMap[tag].total++;
      if (o.success) tagMap[tag].successes++;
    }
  }

  const byTag: Record<string, TagStats> = {};
  for (const [tag, data] of Object.entries(tagMap)) {
    byTag[tag] = {
      total: data.total,
      successes: data.successes,
      failures: data.total - data.successes,
      success_rate: data.total > 0 ? data.successes / data.total : 0,
    };
  }

  // Recent trends
  const sorted = [...outcomes].sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );
  const last10 = sorted.slice(0, 10);
  const last30 = sorted.slice(0, 30);

  const last10Rate =
    last10.length > 0
      ? last10.filter((o) => o.success).length / last10.length
      : 0;
  const last30Rate =
    last30.length > 0
      ? last30.filter((o) => o.success).length / last30.length
      : 0;

  // Generate recommendations
  const recommendations: string[] = [];

  // Find low-performing tags
  const lowPerformers = Object.entries(byTag)
    .filter(([, stats]) => stats.total >= 3 && stats.success_rate < 0.4)
    .sort((a, b) => a[1].success_rate - b[1].success_rate);

  for (const [tag, stats] of lowPerformers) {
    recommendations.push(
      `Tag "${tag}" has a ${(stats.success_rate * 100).toFixed(0)}% success rate across ${stats.total} outcomes. Consider changing your approach.`
    );
  }

  // Find high-performing tags
  const highPerformers = Object.entries(byTag)
    .filter(([, stats]) => stats.total >= 3 && stats.success_rate > 0.8)
    .sort((a, b) => b[1].success_rate - a[1].success_rate);

  for (const [tag, stats] of highPerformers.slice(0, 3)) {
    recommendations.push(
      `Tag "${tag}" performs well at ${(stats.success_rate * 100).toFixed(0)}% success across ${stats.total} outcomes. Keep using this approach.`
    );
  }

  // Trend analysis
  if (last10.length >= 10 && last30.length >= 20) {
    if (last10Rate < last30Rate - 0.15) {
      recommendations.push(
        `Recent performance is declining: last 10 at ${(last10Rate * 100).toFixed(0)}% vs last 30 at ${(last30Rate * 100).toFixed(0)}%. Review recent decisions.`
      );
    } else if (last10Rate > last30Rate + 0.15) {
      recommendations.push(
        `Recent performance is improving: last 10 at ${(last10Rate * 100).toFixed(0)}% vs last 30 at ${(last30Rate * 100).toFixed(0)}%. Current approach is working.`
      );
    }
  }

  if (recommendations.length === 0) {
    recommendations.push("Not enough data for specific recommendations yet. Keep tracking outcomes.");
  }

  return {
    total_outcomes: total,
    overall_success_rate: overallRate,
    by_tag: byTag,
    recent_trend: {
      last_10_success_rate: last10Rate,
      last_30_success_rate: last30Rate,
    },
    recommendations,
  };
}

function listRecent(count: number): OutcomeRecord[] {
  const store = loadData();
  return store.outcomes
    .sort(
      (a, b) =>
        new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    )
    .slice(0, count);
}

// --- MCP Server ---

const server = new Server(
  { name: "mcp-outcomes", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "record_outcome",
      description:
        "Record a decision and its outcome. Use this after making a decision to track whether it succeeded or failed, with context and tags for later analysis.",
      inputSchema: {
        type: "object" as const,
        properties: {
          decision: {
            type: "string",
            description: "What decision was made (e.g., 'Used caching to speed up API calls')",
          },
          context: {
            type: "string",
            description: "Context or domain of the decision (e.g., 'performance optimization')",
          },
          outcome: {
            type: "string",
            description: "What actually happened (e.g., 'Reduced response time by 40%')",
          },
          success: {
            type: "boolean",
            description: "Whether the outcome was successful",
          },
          tags: {
            type: "array",
            items: { type: "string" },
            description: "Tags for categorization (e.g., ['caching', 'performance', 'api'])",
          },
          metadata: {
            type: "object",
            description: "Optional additional data (duration, cost, etc.)",
          },
        },
        required: ["decision", "context", "outcome", "success"],
      },
    },
    {
      name: "query_outcomes",
      description:
        "Search past outcomes by tags, date range, text search, or success/failure status. Returns matching outcomes sorted by most recent first.",
      inputSchema: {
        type: "object" as const,
        properties: {
          tags: {
            type: "array",
            items: { type: "string" },
            description: "Filter by any of these tags",
          },
          text: {
            type: "string",
            description: "Text search across decision, context, and outcome fields",
          },
          start_date: {
            type: "string",
            description: "ISO 8601 date string for range start (e.g., '2025-01-01')",
          },
          end_date: {
            type: "string",
            description: "ISO 8601 date string for range end (e.g., '2025-12-31')",
          },
          success: {
            type: "boolean",
            description: "Filter by success (true) or failure (false)",
          },
          limit: {
            type: "number",
            description: "Maximum results to return (default: 50)",
          },
        },
      },
    },
    {
      name: "get_stats",
      description:
        "Get success rates, patterns by tag, recent trend analysis, and actionable recommendations based on your historical outcomes.",
      inputSchema: {
        type: "object" as const,
        properties: {},
      },
    },
    {
      name: "list_recent",
      description:
        "List the N most recent outcomes. Quick way to see recent decision history.",
      inputSchema: {
        type: "object" as const,
        properties: {
          count: {
            type: "number",
            description: "Number of recent outcomes to return (default: 10)",
          },
        },
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  switch (name) {
    case "record_outcome": {
      const params = args as {
        decision: string;
        context: string;
        outcome: string;
        success: boolean;
        tags?: string[];
        metadata?: Record<string, unknown>;
      };

      if (!params.decision || !params.context || !params.outcome || params.success === undefined) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                error: "Missing required fields: decision, context, outcome, success",
              }),
            },
          ],
          isError: true,
        };
      }

      const record = recordOutcome(params);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ recorded: record }, null, 2),
          },
        ],
      };
    }

    case "query_outcomes": {
      const params = args as {
        tags?: string[];
        text?: string;
        start_date?: string;
        end_date?: string;
        success?: boolean;
        limit?: number;
      };

      const results = queryOutcomes(params);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              { count: results.length, outcomes: results },
              null,
              2
            ),
          },
        ],
      };
    }

    case "get_stats": {
      const stats = getStats();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(stats, null, 2),
          },
        ],
      };
    }

    case "list_recent": {
      const params = args as { count?: number };
      const count = params?.count || 10;
      const results = listRecent(count);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              { count: results.length, outcomes: results },
              null,
              2
            ),
          },
        ],
      };
    }

    default:
      return {
        content: [{ type: "text", text: `Unknown tool: ${name}` }],
        isError: true,
      };
  }
});

// --- Start ---

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error("Server error:", error);
  process.exit(1);
});
