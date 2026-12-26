import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  type CatalogItemPreview,
  type PaymentReceipt,
  type PaymentRequiredChallenge,
  X402_HEADERS,
} from "@ink402/shared";
import { SessionKeySigner } from "@ink402/signers";

export interface AgentClientConfig {
  apiUrl: string;
  agentSecretKey?: string;
  signerMode?: "agent-vault" | "demo";
  fetchImpl?: typeof fetch;
}

export interface AgentBudgetResponse {
  active: boolean;
  mode: "agent-vault" | "demo";
  address: string;
  policy?: {
    vaultContractId: string;
    vaultExplorerUrl: string;
    owner: string;
    agent: string;
    totalCapUsdc: string;
    perTxCapUsdc: string;
    spentUsdc: string;
    remainingUsdc: string;
    expiresAtLedger: number;
    currentLedger: number;
    active: boolean;
    isExpired: boolean;
  };
  balanceUsdc?: string;
}

export type BuyItemOutcome =
  | {
      ok: true;
      slug: string;
      title: string;
      mimeType: string;
      content: string;
      savedPath?: string;
      receipt?: PaymentReceipt;
      autograph?: {
        autographId: string;
        originalSha256: string;
        autographedSha256: string;
        txHash: string;
      };
    }
  | {
      ok: false;
      requiresLedgerEscalation: boolean;
      error: string;
      priceUsdc?: string;
    };

export class Ink402AgentClient {
  private readonly apiUrl: string;
  private readonly signer: SessionKeySigner | null;
  private readonly signerMode: "agent-vault" | "demo";
  private readonly fetchImpl: typeof fetch;
  private readonly entitlements = new Map<string, string>();

  constructor(config: AgentClientConfig) {
    this.apiUrl = config.apiUrl.replace(/\/+$/, "");
    this.signer = config.agentSecretKey ? new SessionKeySigner(config.agentSecretKey) : null;
    this.signerMode = config.signerMode ?? "agent-vault";
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  async searchContent(query?: string): Promise<CatalogItemPreview[]> {
    const url = new URL(`${this.apiUrl}/api/catalog`);
    if (query?.trim()) {
      url.searchParams.set("q", query.trim());
    }
    const res = await this.fetchImpl(url.toString());
    if (!res.ok) {
      throw new Error(`Catalog search failed (${res.status})`);
    }
    const data = (await res.json()) as { items: CatalogItemPreview[] };
    // The server doesn't say what a wallet bought, so mark what this session bought.
    return data.items.map((item) => ({
      ...item,
      unlocked: this.entitlements.has(item.slug),
    }));
  }

  async previewItem(slug: string): Promise<CatalogItemPreview> {
    const res = await this.fetchImpl(
      `${this.apiUrl}/api/items/${encodeURIComponent(slug)}/preview`,
    );
    if (!res.ok) {
      throw new Error(`Item "${slug}" not found (${res.status})`);
    }
    return (await res.json()) as CatalogItemPreview;
  }

  async checkBudget(): Promise<AgentBudgetResponse> {
    if (!this.signer) {
      throw new Error(
        "INK402_AGENT_SECRET is not configured. Approve a Ledger BudgetVault in the web UI first.",
      );
    }
    const address = await this.signer.getAddress();
    if (this.signerMode === "agent-vault") {
      const res = await this.fetchImpl(`${this.apiUrl}/api/budget/${encodeURIComponent(address)}`);
      if (!res.ok) {
        return { active: false, mode: "agent-vault", address };
      }
      const json = (await res.json()) as {
        active: boolean;
        policy?: AgentBudgetResponse["policy"];
      };
      return { active: json.active, mode: "agent-vault", address, policy: json.policy };
    }

    const res = await this.fetchImpl(
      `${this.apiUrl}/api/demo/account/${encodeURIComponent(address)}`,
    );
    if (!res.ok) {
      return { active: false, mode: "demo", address };
    }
    const json = (await res.json()) as { balanceUsdc: string };
    return { active: true, mode: "demo", address, balanceUsdc: json.balanceUsdc };
  }

  async buyAndDownload(params: {
    slug: string;
    tipUsdc?: string;
    outputPath?: string;
  }): Promise<BuyItemOutcome> {
    if (!this.signer) {
      return {
        ok: false,
        requiresLedgerEscalation: true,
        error: "INK402_AGENT_SECRET is not configured. Approve an Agent Budget on Ledger first.",
      };
    }

    const payer = await this.signer.getAddress();
    const headers: Record<string, string> = {
      [X402_HEADERS.payerAddress]: payer,
    };
    if (this.signerMode === "agent-vault") {
      headers[X402_HEADERS.signerKind] = "agent-vault";
    }
    if (params.tipUsdc && Number(params.tipUsdc) > 0) {
      headers[X402_HEADERS.tipUsdc] = params.tipUsdc;
    }
    const cachedToken =
      this.entitlements.get(params.slug) ?? (await this.recoverPurchase(params.slug, payer));
    if (cachedToken) {
      headers[X402_HEADERS.entitlementToken] = cachedToken;
    }

    const itemUrl = `${this.apiUrl}/api/items/${encodeURIComponent(params.slug)}`;
    const firstRes = await this.fetchImpl(itemUrl, { headers });

    if (firstRes.status === 200) {
      return this.formatUnlocked(firstRes, params.outputPath);
    }

    if (firstRes.status !== 402) {
      const err = (await firstRes.json().catch(() => ({ error: "Request failed" }))) as {
        error?: string;
      };
      return {
        ok: false,
        requiresLedgerEscalation: false,
        error: err.error ?? `Unexpected status ${firstRes.status}`,
      };
    }

    const rawChallenge = firstRes.headers.get(X402_HEADERS.paymentRequired);
    if (!rawChallenge) {
      return {
        ok: false,
        requiresLedgerEscalation: false,
        error: "Server returned 402 without PAYMENT-REQUIRED header",
      };
    }

    const challenge = JSON.parse(
      Buffer.from(rawChallenge, "base64").toString("utf8"),
    ) as PaymentRequiredChallenge;
    const req = challenge.accepts[0];
    if (!req) {
      return {
        ok: false,
        requiresLedgerEscalation: false,
        error: "Empty accepts array in 402 challenge",
      };
    }

    if (req.extra.escalationReason) {
      return {
        ok: false,
        requiresLedgerEscalation: true,
        error: req.extra.escalationReason,
        priceUsdc: req.amountUsdc,
      };
    }

    if (!req.extra.unsignedTransactionXdr || !req.extra.networkPassphrase) {
      return {
        ok: false,
        requiresLedgerEscalation: false,
        error: "Missing unsignedTransactionXdr from live Testnet 402 challenge",
      };
    }

    const signedTransactionXdr = await this.signer.signTransactionXdr(
      req.extra.unsignedTransactionXdr,
      req.extra.networkPassphrase,
    );

    const paymentHeader = Buffer.from(
      JSON.stringify({
        x402Version: 2 as const,
        scheme: "exact" as const,
        network: req.network,
        payer,
        nonce: `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        expirationLedger: Math.floor(Date.now() / 5000) + 18,
        signedTransactionXdr,
        mode: "testnet_live" as const,
      }),
    ).toString("base64");

    const paidRes = await this.fetchImpl(itemUrl, {
      headers: {
        [X402_HEADERS.paymentSignature]: paymentHeader,
      },
    });

    if (!paidRes.ok) {
      const err = (await paidRes.json().catch(() => ({ error: "Settlement failed" }))) as {
        error?: string;
      };
      return {
        ok: false,
        requiresLedgerEscalation: false,
        error: err.error ?? `Settlement failed (${paidRes.status})`,
      };
    }

    return this.formatUnlocked(paidRes, params.outputPath);
  }

  /** Tokens are lost on restart, so prove past purchases again by signing. Never pay twice. */
  private async recoverPurchase(slug: string, buyerAddress: string): Promise<string | undefined> {
    if (!this.signer) return undefined;
    const timestamp = Date.now();
    const signed = await this.signer.signAuthEntryPayload(
      new TextEncoder().encode(`ink402:recover:${slug}:${buyerAddress}:${timestamp}`),
    );
    const res = await this.fetchImpl(`${this.apiUrl}/api/entitlements/recover`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        itemSlug: slug,
        buyerAddress,
        timestamp,
        signature: signed.signatureBase64,
      }),
    });
    if (!res.ok) return undefined;
    const { entitlementToken } = (await res.json()) as { entitlementToken?: string };
    return entitlementToken;
  }

  private async formatUnlocked(res: Response, outputPath?: string): Promise<BuyItemOutcome> {
    const data = (await res.json()) as {
      item: { slug: string; title: string; mimeType: string };
      content: string;
      receipt?: PaymentReceipt;
      autograph?: {
        autographId: string;
        originalSha256: string;
        autographedSha256: string;
        txHash: string;
      };
      entitlementToken?: string;
    };

    if (data.entitlementToken) {
      this.entitlements.set(data.item.slug, data.entitlementToken);
    }

    let savedPath: string | undefined;
    if (outputPath) {
      mkdirSync(dirname(outputPath), { recursive: true });
      if (data.content.startsWith("data:")) {
        const comma = data.content.indexOf(",");
        const base64 = comma >= 0 ? data.content.slice(comma + 1) : data.content;
        writeFileSync(outputPath, Buffer.from(base64, "base64"));
      } else {
        writeFileSync(outputPath, data.content, "utf8");
      }
      savedPath = outputPath;
    }

    return {
      ok: true,
      slug: data.item.slug,
      title: data.item.title,
      mimeType: data.item.mimeType,
      content: data.content.startsWith("data:")
        ? `[binary ${data.item.mimeType} data URI, ${data.content.length} chars]`
        : data.content,
      savedPath,
      receipt: data.receipt,
      autograph: data.autograph,
    };
  }
}
