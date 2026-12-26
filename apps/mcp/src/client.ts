import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  atomicUnitsToUsdc,
  type CatalogItemPreview,
  type PaymentReceipt,
  type PaymentRequiredChallenge,
  usdcToAtomicUnits,
  X402_HEADERS,
} from "@ink402/shared";
import { maxSpendOfPayment, SessionKeySigner } from "@ink402/signers";

export interface AgentClientConfig {
  apiUrl: string;
  agentSecretKey?: string;
  /** The most one purchase may cost, tip included. */
  maxPriceUsdc?: string;
  /** The most this program may spend before it's restarted. */
  maxTotalUsdc?: string;
  /** Purchases are only ever saved in this folder. */
  downloadDir?: string;
  fetchImpl?: typeof fetch;
}

export interface AgentWalletResponse {
  address: string;
  balanceUsdc: string | null;
  maxPriceUsdc: string;
  leftToSpendUsdc: string;
}

/** Letters, digits, spaces, dots, dashes and underscores. No folders, no hidden files. */
const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$/;

export type BuyItemOutcome =
  | {
      ok: true;
      slug: string;
      title: string;
      mimeType: string;
      content: string;
      savedPath?: string;
      saveError?: string;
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
      error: string;
      priceUsdc?: string;
    };

export class Ink402AgentClient {
  private readonly apiUrl: string;
  private readonly signer: SessionKeySigner | null;
  private readonly maxPriceUsdc: string;
  private readonly downloadDir: string;
  private leftToSpend: bigint;
  private readonly fetchImpl: typeof fetch;
  private readonly entitlements = new Map<string, string>();

  constructor(config: AgentClientConfig) {
    this.apiUrl = config.apiUrl.replace(/\/+$/, "");
    this.signer = config.agentSecretKey ? new SessionKeySigner(config.agentSecretKey) : null;
    this.maxPriceUsdc = config.maxPriceUsdc ?? "1.00";
    this.leftToSpend = BigInt(usdcToAtomicUnits(config.maxTotalUsdc ?? "5.00"));
    this.downloadDir = config.downloadDir ?? join(homedir(), "ink402-downloads");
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

  async checkWallet(): Promise<AgentWalletResponse> {
    if (!this.signer) {
      throw new Error("INK402_AGENT_SECRET is not set, so this agent has no wallet.");
    }
    const address = await this.signer.getAddress();
    const res = await this.fetchImpl(
      `${this.apiUrl}/api/demo/account/${encodeURIComponent(address)}`,
    );
    const balanceUsdc = res.ok ? ((await res.json()) as { balanceUsdc: string }).balanceUsdc : null;
    return {
      address,
      balanceUsdc,
      maxPriceUsdc: this.maxPriceUsdc,
      leftToSpendUsdc: atomicUnitsToUsdc(this.leftToSpend),
    };
  }

  async buyAndDownload(params: {
    slug: string;
    tipUsdc?: string;
    saveAs?: string;
  }): Promise<BuyItemOutcome> {
    if (!this.signer) {
      return {
        ok: false,
        error: "INK402_AGENT_SECRET is not set, so this agent has no wallet.",
      };
    }

    if (params.saveAs && !SAFE_FILE_NAME.test(params.saveAs)) {
      return { ok: false, error: "saveAs must be a plain file name, without folders" };
    }

    const payer = await this.signer.getAddress();
    const headers: Record<string, string> = {
      [X402_HEADERS.payerAddress]: payer,
    };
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
      return this.formatUnlocked(firstRes, params.saveAs);
    }

    if (firstRes.status !== 402) {
      const err = (await firstRes.json().catch(() => ({ error: "Request failed" }))) as {
        error?: string;
      };
      return {
        ok: false,
        error: err.error ?? `Unexpected status ${firstRes.status}`,
      };
    }

    const rawChallenge = firstRes.headers.get(X402_HEADERS.paymentRequired);
    if (!rawChallenge) {
      return {
        ok: false,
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
        error: "Empty accepts array in 402 challenge",
      };
    }

    if (!req.extra.unsignedTransactionXdr || !req.extra.networkPassphrase) {
      return {
        ok: false,
        error: "Missing unsignedTransactionXdr from live Testnet 402 challenge",
      };
    }

    // Read the amount from the transaction itself, because the quoted price could be false.
    const { unsignedTransactionXdr, networkPassphrase } = req.extra;
    const cost = maxSpendOfPayment(unsignedTransactionXdr, networkPassphrase, payer);
    const limit = BigInt(usdcToAtomicUnits(this.maxPriceUsdc));
    if (cost > limit || cost > this.leftToSpend) {
      const reason =
        cost > limit
          ? `the limit per purchase is $${this.maxPriceUsdc}`
          : `$${atomicUnitsToUsdc(this.leftToSpend)} is left of the total limit`;
      return {
        ok: false,
        error: `This costs $${atomicUnitsToUsdc(cost)}, but ${reason}. Ask the person you work for.`,
        priceUsdc: req.amountUsdc,
      };
    }
    // Counted before paying, because a payment can go through even if the answer gets lost.
    this.leftToSpend -= cost;

    const signedTransactionXdr = await this.signer.signTransactionXdr(
      unsignedTransactionXdr,
      networkPassphrase,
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
        error: err.error ?? `Settlement failed (${paidRes.status})`,
      };
    }

    return this.formatUnlocked(paidRes, params.saveAs);
  }

  /** Tokens are lost on restart, so prove past purchases again by signing. Never pay twice. */
  private async recoverPurchase(slug: string, buyerAddress: string): Promise<string | undefined> {
    if (!this.signer) return undefined;
    const timestamp = Date.now();
    const { hostname } = new URL(this.apiUrl);
    const site = hostname === "127.0.0.1" ? "localhost" : hostname;
    const signed = await this.signer.signAuthEntryPayload(
      new TextEncoder().encode(`ink402:recover:${site}:${slug}:${buyerAddress}:${timestamp}`),
    );
    const res = await this.fetchImpl(`${this.apiUrl}/api/entitlements/recover`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        itemSlug: slug,
        buyerAddress,
        timestamp,
        site,
        signature: signed.signatureBase64,
      }),
    });
    if (!res.ok) return undefined;
    const { entitlementToken } = (await res.json()) as { entitlementToken?: string };
    return entitlementToken;
  }

  private async formatUnlocked(res: Response, saveAs?: string): Promise<BuyItemOutcome> {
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
    let saveError: string | undefined;
    if (saveAs) {
      const path = join(this.downloadDir, saveAs);
      try {
        mkdirSync(this.downloadDir, { recursive: true });
        // "wx" fails if the file exists, so a purchase can never replace one of your files.
        writeFileSync(path, data.content, { encoding: "utf8", flag: "wx" });
        savedPath = path;
      } catch (err) {
        saveError = err instanceof Error ? err.message : "Could not save the file";
      }
    }

    return {
      ok: true,
      slug: data.item.slug,
      title: data.item.title,
      mimeType: data.item.mimeType,
      content: data.content,
      savedPath,
      saveError,
      receipt: data.receipt,
      autograph: data.autograph,
    };
  }
}
