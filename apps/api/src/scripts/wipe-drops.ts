import { createInterface } from "node:readline/promises";
import { inArray, notInArray } from "drizzle-orm";
import { DEMO_CATALOG } from "../catalog.js";
import { createDbClient } from "../db/client.js";
import {
  autographs,
  entitlements,
  items,
  systemAccounts,
  userProfiles,
  userSessions,
} from "../db/schema.js";
import { DEMO_SEED_STATE_ROLE } from "../store.js";

interface CliOptions {
  dryRun: boolean;
  yes: boolean;
  includeDemo: boolean;
  resetDemoUnlocks: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const flags = new Set(argv.filter((arg) => arg !== "--"));
  const includeDemo = flags.has("--all") || flags.has("--include-demo");
  return {
    dryRun: flags.has("--dry-run") || flags.has("-n"),
    yes: flags.has("--yes") || flags.has("-y"),
    includeDemo,
    resetDemoUnlocks:
      includeDemo || flags.has("--reset-demo-unlocks") || flags.has("--all-unlocks"),
    help: flags.has("--help") || flags.has("-h"),
  };
}

function printHelp() {
  console.log(`Usage: pnpm wipe [options]

Clears user-published drops (or ALL drops including seeded demos with --all)
and their cascaded entitlements and autographs.

Always preserves:
  - system_accounts (relayer, treasury, deployed Soroban contracts & passkey WASM)
  - user_profiles (Passkey v2 smart wallets, handles, attestations)
  - user_sessions (active sessions)

Options:
  --all, --include-demo  Remove ALL drops including the seeded demo catalog (${DEMO_CATALOG.map((i) => i.slug).join(", ")})
                         and disable auto-seeding until you run \`pnpm seed:demo\`
  --reset-demo-unlocks   Also clear entitlements & autographs on the seeded demo items
  --dry-run, -n          Preview what would be deleted without modifying the database
  --yes, -y              Skip the interactive confirmation prompt
  --help, -h             Show this help message`);
}

async function confirmPrompt(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(question)).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const demoSlugs = DEMO_CATALOG.map((item) => item.slug);
  const demoSlugSet = new Set(demoSlugs);
  const { db, sql } = createDbClient();

  try {
    const [allItems, allEntitlements, allAutographs, accountRows, profileRows, sessionRows] =
      await Promise.all([
        db
          .select({
            slug: items.slug,
            title: items.title,
            archived: items.archived,
          })
          .from(items),
        db.select({ id: entitlements.id, itemSlug: entitlements.itemSlug }).from(entitlements),
        db
          .select({ autographId: autographs.autographId, itemSlug: autographs.itemSlug })
          .from(autographs),
        db.select({ role: systemAccounts.role }).from(systemAccounts),
        db.select({ walletAddress: userProfiles.walletAddress }).from(userProfiles),
        db.select({ tokenHash: userSessions.tokenHash }).from(userSessions),
      ]);

    const itemsToDelete = opts.includeDemo
      ? allItems
      : allItems.filter((row) => !demoSlugSet.has(row.slug));
    const keptItems = opts.includeDemo ? [] : allItems.filter((row) => demoSlugSet.has(row.slug));
    const deleteSlugSet = new Set(itemsToDelete.map((row) => row.slug));

    const entitlementsToDelete = allEntitlements.filter((row) =>
      opts.resetDemoUnlocks ? true : deleteSlugSet.has(row.itemSlug),
    );
    const autographsToDelete = allAutographs.filter((row) =>
      opts.resetDemoUnlocks ? true : deleteSlugSet.has(row.itemSlug),
    );
    console.log(
      `\nink402 Drop Wipe${opts.includeDemo ? " (ALL DROPS)" : ""}${opts.dryRun ? " (DRY RUN)" : ""}`,
    );
    console.log("─".repeat(52));
    console.log("Will REMOVE:");
    console.log(
      `  • Drops (items):          ${itemsToDelete.length}${opts.includeDemo ? " (including seeded demos)" : " (user-published)"}`,
    );
    for (const item of itemsToDelete) {
      const tag = item.archived ? " [archived]" : "";
      const demoTag = demoSlugSet.has(item.slug) ? " [demo]" : "";
      console.log(`      - ${item.slug}${demoTag}${tag}`);
    }
    console.log(
      `  • Entitlements:           ${entitlementsToDelete.length}${opts.resetDemoUnlocks ? " (including demo unlocks)" : " (cascaded from user drops)"}`,
    );
    console.log(
      `  • Autograph records:      ${autographsToDelete.length}${opts.resetDemoUnlocks ? " (including demo unlocks)" : " (cascaded from user drops)"}`,
    );
    console.log("\nWill PRESERVE:");
    console.log(
      `  • Demo catalog items:     ${keptItems.length} (${keptItems.map((i) => i.slug).join(", ") || "none"})`,
    );
    console.log(
      `  • System accounts:        ${accountRows.length} (contracts, passkey WASM, relayer, treasury)`,
    );
    console.log(
      `  • User profiles:          ${profileRows.length} (Passkey v2 wallets & attestations)`,
    );
    console.log(`  • User sessions:          ${sessionRows.length}`);
    console.log("");

    const nothingToDo =
      itemsToDelete.length === 0 &&
      entitlementsToDelete.length === 0 &&
      autographsToDelete.length === 0 &&
      !opts.includeDemo;

    if (nothingToDo) {
      console.log("Nothing to wipe — workspace is already clean.");
      return;
    }

    if (opts.dryRun) {
      console.log("Dry run complete. Re-run without --dry-run to apply.");
      return;
    }

    if (!opts.yes) {
      const confirmed = await confirmPrompt("Proceed with wipe? [y/N] ");
      if (!confirmed) {
        console.log("Aborted. No changes were made.");
        return;
      }
    }

    await db.transaction(async (tx) => {
      if (opts.includeDemo) {
        await tx.delete(items);
        await tx.delete(entitlements);
        await tx.delete(autographs);
        await tx
          .insert(systemAccounts)
          .values({
            role: DEMO_SEED_STATE_ROLE,
            publicKey: "cleared",
            secretKey: "n/a",
            creationTxHash: null,
          })
          .onConflictDoUpdate({
            target: systemAccounts.role,
            set: { publicKey: "cleared", secretKey: "n/a", creationTxHash: null },
          });
      } else {
        if (itemsToDelete.length > 0) {
          await tx.delete(items).where(notInArray(items.slug, demoSlugs));
        }
        if (opts.resetDemoUnlocks && demoSlugs.length > 0) {
          await tx.delete(entitlements).where(inArray(entitlements.itemSlug, demoSlugs));
          await tx.delete(autographs).where(inArray(autographs.itemSlug, demoSlugs));
        }
      }
    });

    console.log(
      `Wipe complete: removed ${itemsToDelete.length} drop(s), ${entitlementsToDelete.length} entitlement(s), and ${autographsToDelete.length} autograph(s).`,
    );
    if (opts.includeDemo) {
      console.log(
        "Auto-seeding is now paused. Run `pnpm seed:demo` whenever you want the demo drops back.",
      );
    }
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error("[wipe-drops] Failed:", err);
  process.exit(1);
});
