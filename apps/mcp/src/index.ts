#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Ink402AgentClient } from "./client.js";

const apiUrl = process.env.INK402_API_URL ?? "http://localhost:4120";
const agentSecretKey = process.env.INK402_AGENT_SECRET;
const signerMode = process.env.INK402_SIGNER_MODE === "demo" ? "demo" : "agent-vault";

const client = new Ink402AgentClient({
  apiUrl,
  agentSecretKey,
  signerMode,
});

const server = new McpServer({
  name: "ink402-mcp",
  version: "0.1.0",
});

server.registerTool(
  "search_content",
  {
    title: "Search ink402 Catalog",
    description:
      "Search available paywalled recipes, photos, essays, and JSON datasets on ink402 with current USDC pricing.",
    inputSchema: {
      query: z.string().optional().describe("Optional search keyword (title, kind, or summary)"),
    },
  },
  async ({ query }) => {
    const items = await client.searchContent(query);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            items.map((i) => ({
              slug: i.slug,
              title: i.title,
              kind: i.kind,
              accessMode: i.accessMode,
              currentPriceUsdc: i.currentPriceUsdc,
              pricingType: i.pricing.type,
              summary: i.summary,
              unlocked: i.unlocked,
            })),
            null,
            2,
          ),
        },
      ],
    };
  },
);

server.registerTool(
  "preview_item",
  {
    title: "Preview ink402 Item",
    description: "Fetch the free public preview, creator info, and live USDC price for an item.",
    inputSchema: {
      slug: z.string().min(1).describe("Item slug from search_content"),
    },
  },
  async ({ slug }) => {
    const preview = await client.previewItem(slug);
    return {
      content: [{ type: "text", text: JSON.stringify(preview, null, 2) }],
    };
  },
);

server.registerTool(
  "check_budget",
  {
    title: "Check On-Chain Agent Budget",
    description:
      "Inspect the AI agent's live Ledger-approved Soroban BudgetVault caps, spent amount, and remaining USDC.",
    inputSchema: {},
  },
  async () => {
    const budget = await client.checkBudget();
    return {
      content: [{ type: "text", text: JSON.stringify(budget, null, 2) }],
    };
  },
);

server.registerTool(
  "buy_and_download",
  {
    title: "Buy and Download Paywalled Content via HTTP 402",
    description:
      "Autonomously pay an ink402 HTTP 402 challenge in USDC from the agent's Ledger-approved Soroban BudgetVault, returning the autographed content and Stellar tx receipt. Escalates to human Ledger approval if over cap.",
    inputSchema: {
      slug: z.string().min(1).describe("Item slug to purchase"),
      tipUsdc: z.string().optional().describe("Optional 0%-fee fan tip in USDC (e.g. '0.25')"),
      outputPath: z
        .string()
        .optional()
        .describe("Optional local file path to save the downloaded autographed file"),
    },
  },
  async ({ slug, tipUsdc, outputPath }) => {
    const result = await client.buyAndDownload({ slug, tipUsdc, outputPath });
    return {
      isError: !result.ok,
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[ink402-mcp] Fatal error:", err);
  process.exit(1);
});
