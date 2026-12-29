/**
 * Agent-as-sender MCP server (decision D14, HACKATHON_DURING.md 2.6; "MCP, not x402").
 *
 * THE SHAPE. An AI agent is simply a sender with its own Stellar key and its own USDC. Through
 * this server it can do the one thing a sender does: put dollars in the on-ledger escrow behind a
 * fresh link key and hand the link to a person who has no wallet. The recipient's side is
 * unchanged (no wallet, no app, no XLM; the sponsor pays the claim's fees). The agent needs no XLM
 * either: `/v2-deposit` fee-bumps the deposit exactly as it does for a human sender, and every cap,
 * floor, allowlist and reclaim rule applies to the agent as to anyone (on mainnet its key must be
 * on the pilot allowlist; on testnet it is open).
 *
 * WHAT IT DOES NOT DO. It does not claim, does not spend from a vault, does not hold a human's
 * key, and does not talk to the A-Identity spend-policy vault (that bridge is roadmap: LumenDrop's
 * `deposit` needs the depositor's own `require_auth`). "Agents can pay anyone" is not a claim this
 * makes: the demo is one agent, one key, one link. There is no generic "send transaction" tool.
 *
 * SAFETY OF THE LINK. The link's `#fragment` is the bearer key. The server returns
 * it to the agent (that is the point: the agent forwards it to the person) and never logs it; the
 * agent host's own transcript is where it lives after that, which the human operating the agent
 * should know. Unclaimed money comes back by itself after the expiry where the escrow does that
 * (LumenDrop 0.4.0 and later); on an older escrow `reclaim_link` takes it back.
 *
 * RUN (stdio, e.g. for Claude Code):
 *   LUMENIA_AGENT_SECRET=S... pnpm --filter @lumenia/web agent-mcp
 *   claude mcp add lumenia -e LUMENIA_AGENT_SECRET=S... -- pnpm --filter @lumenia/web agent-mcp
 * Env: LUMENIA_AGENT_SECRET (required; the agent's own testnet key holding Circle USDC and
 * a trustline; the sponsor pays fees), NEXT_PUBLIC_SPONSOR_URL (testnet sponsor by default),
 * LUMENIA_AGENT_DAILY_BUDGET_USDC (50 dollars in any 24 hours) and LUMENIA_AGENT_DATA_DIR
 * (~/.lumenia-agent, where what was sent is counted; lib/agent-budget.ts). Testnet unless
 * NEXT_PUBLIC_STELLAR_NETWORK=mainnet, which needs the mainnet escrow and sponsor variables too
 * (lib/network.ts) and never falls back to the testnet sponsor; the link carries `?n=public` there.
 * LUMENIA_WEB_ORIGIN (default https://getlumenia.com) is the origin of every link.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { fileBudget, type DayBudget } from "./agent-budget";
import { depositRefusalWords } from "./deposit-refusal";
import { SENDER_NAME_MAX } from "./link-fragment";
import { createV2Link, DepositUncertainError, loadReclaimableV2, reclaimV2, type PreparedDeposit, type ReclaimableV2, type V2Link } from "./lumendrop";
import { activeNetwork, MAINNET_CONFIGURED } from "./network";
import { loadBalance } from "./horizon";
import { localSignerFromSeed, type Signer } from "./signer";

/** The world this server touches, behind one seam so the self-test can replace it. */
export interface AgentDeps {
  signer: Signer;
  sponsorUrl: string;
  webOrigin: string;
  networkLabel: string;
  /** The network this agent signs for, in the word the sponsor's /health uses for its own. */
  network: "testnet" | "mainnet";
  /** What this agent may send in a day (lib/agent-budget.ts). */
  budget: DayBudget;
  createLink: (o: {
    signer: Signer;
    amount: string;
    from: string;
    webOrigin: string;
    sponsorUrl: string;
    expiry?: number;
    /** awaited after signing and before the POST, with the link; see lib/lumendrop.ts createV2Link */
    onPrepared?: (p: PreparedDeposit) => void | Promise<void>;
  }) => Promise<V2Link>;
  /**
   * Which of the named links the sender can take back now, and which the escrow could not be asked
   * about. The ids are the caller's to name: this process has no browser storage to find them in.
   */
  listReclaimable: (sender: string, linkHexes: string[]) => Promise<{ rows: ReclaimableV2[]; unread: string[] }>;
  /** `confirmed: false` is the relay's 202: the take-back was accepted and not yet seen landing. */
  reclaim: (o: { signer: Signer; linkHex: string; sponsorUrl: string }) => Promise<{ hash: string; confirmed?: boolean }>;
  usdcBalance: (address: string) => Promise<string | null>;
  sponsorHealth: () => Promise<{ ok: boolean; network?: string } | null>;
}

const AMOUNT_RE = /^\d+(\.\d{1,2})?$/;
/** Above this the sponsor refuses anyway (MAX_DROP_USDC, 5 on mainnet); the check here just says so first. */
const MAX_AMOUNT = 100;
/** What an agent may send in any 24 hours when the operator names no limit of their own. */
const DEFAULT_DAILY_BUDGET = 50;
/** On every tool that pays: money leaves the account, so a host asks its person before running it. */
const PAYS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } as const;
const READS = { readOnlyHint: true, openWorldHint: true } as const;
const DEFAULT_EXPIRY_HOURS = 7 * 24;

function webOriginFromEnv(env: Record<string, string | undefined>): string {
  return (env.LUMENIA_WEB_ORIGIN ?? "https://getlumenia.com").replace(/\/$/, "");
}

export function depsFromEnv(): AgentDeps {
  const secret = process.env.LUMENIA_AGENT_SECRET?.trim();
  if (!secret || !StrKey.isValidEd25519SecretSeed(secret)) {
    throw new Error("LUMENIA_AGENT_SECRET must be the agent's own Stellar secret key (S...)");
  }
  const kp = Keypair.fromSecret(secret);
  const net = activeNetwork();
  if (net.isMainnet && !MAINNET_CONFIGURED) {
    throw new Error("mainnet needs NEXT_PUBLIC_LUMENDROP_CONTRACT_MAINNET and NEXT_PUBLIC_SPONSOR_URL_MAINNET");
  }
  /* The sponsor of the network that is signed for, and no other. NEXT_PUBLIC_SPONSOR_URL names the
     testnet one (lib/network.ts reads it there); taking it first sent a mainnet agent to testnet. */
  const sponsorUrl = net.sponsorUrl.replace(/\/$/, "");
  const network = net.isMainnet ? "mainnet" : "testnet";
  const limit = Number(process.env.LUMENIA_AGENT_DAILY_BUDGET_USDC?.trim() || DEFAULT_DAILY_BUDGET);
  if (!Number.isFinite(limit) || limit < 0) throw new Error("LUMENIA_AGENT_DAILY_BUDGET_USDC must be an amount in dollars, like 50");
  const dataDir = process.env.LUMENIA_AGENT_DATA_DIR?.trim() || join(homedir(), ".lumenia-agent");
  return {
    signer: localSignerFromSeed(kp.rawSecretKey()),
    network,
    budget: fileBudget(join(dataDir, `${network}-${kp.publicKey()}.json`), limit),
    sponsorUrl,
    webOrigin: webOriginFromEnv(process.env),
    networkLabel: net.isMainnet ? "mainnet (real money, capped pilot)" : "testnet (practice money)",
    createLink: createV2Link,
    listReclaimable: async (sender, linkHexes) => {
      const unread: string[] = [];
      const rows = await loadReclaimableV2(sender, { links: linkHexes, onUnread: (linkHex) => unread.push(linkHex) });
      return { rows, unread };
    },
    reclaim: reclaimV2,
    usdcBalance: async (address) => (await loadBalance(address))?.usd ?? null,
    sponsorHealth: async () => {
      try {
        const r = await fetch(`${sponsorUrl}/health`);
        return r.ok ? ((await r.json()) as { ok: boolean; network?: string }) : null;
      } catch {
        return null;
      }
    },
  };
}

export function buildAgentServer(deps: AgentDeps): McpServer {
  const server = new McpServer({ name: "lumenia", version: "0.2.0" });
  const address = deps.signer.publicKey();
  /* The ids of the links made here, in this process's memory and nowhere else: list_reclaimable used
     to look for them in a browser's storage, found none in Node, and told every agent there was
     nothing to take back. Ids only; a link's key never enters this set. */
  const made = new Set<string>();

  server.registerTool(
    "create_payment_link",
    {
      title: "Create a Lumenia payment link",
      description:
        "Put USDC from this agent's own Stellar account into Lumenia's on-ledger escrow behind a fresh link and return the link. " +
        "Send the link to the person you are paying; they need no wallet, no app and no XLM to claim it, and they pay no network fee. " +
        "The link's #fragment is the bearer key: whoever holds the link can claim. What nobody claims goes back to this account by itself after the expiry, where the escrow does that (LumenDrop 0.4.0 and later); on an older escrow nothing is automatic, and reclaim_link takes it back. " +
        `Amounts are USD with at most two decimals; the sponsor's caps apply (5 per link on mainnet), and this agent may send ${deps.budget.limit.toFixed(2)} in any 24 hours. ` +
        "This moves money and cannot be undone before the link expires: unless the person you work for named this amount and this recipient, ask them first.",
      annotations: PAYS,
      inputSchema: {
        amount: z.string().describe('Dollars to send, e.g. "2.00"'),
        note: z.string().max(SENDER_NAME_MAX).optional().describe("Who the link is from, shown to the recipient (default: the agent's name)"),
        expiryHours: z.number().int().min(1).max(7 * 24).optional().describe("Hours until the link stops paying out and unclaimed money goes back to this account (default and maximum 168 = 7 days, the escrow's expiry horizon)"),
      },
    },
    async ({ amount, note, expiryHours }) => {
      if (!AMOUNT_RE.test(amount)) return refuse("amount must be dollars with at most two decimals, like 2.00");
      const amt = Number.parseFloat(amount);
      if (!(amt >= 0.01)) return refuse("amount must be at least 0.01");
      if (amt > MAX_AMOUNT) return refuse(`amount above ${MAX_AMOUNT} is refused here; the sponsor's per-link cap is lower still`);
      const hours = expiryHours ?? DEFAULT_EXPIRY_HOURS;
      const expiry = Math.floor(Date.now() / 1000) + hours * 3600;
      const from = note?.trim() || "An agent";
      const expiresAt = new Date(expiry * 1000).toISOString();
      const health = await deps.sponsorHealth();
      if (!health) return refuse(`the sponsor that pays the fee (${deps.sponsorUrl}) did not answer. Nothing was sent.`);
      if (health.network !== deps.network) {
        return refuse(`the sponsor at ${deps.sponsorUrl} serves ${health.network ?? "a network it does not name"} and this agent sends on ${deps.network}. Nothing was sent.`);
      }
      /* Counted before the payment is built, and given back only when it certainly never left. */
      let giveBack: (() => void) | null;
      try {
        giveBack = deps.budget.take(amt);
        if (!giveBack) {
          return refuse(
            `this agent may send ${deps.budget.limit.toFixed(2)} USDC in any 24 hours and has ${deps.budget.left().toFixed(2)} left. ` +
              "Nothing was sent. Only the operator can raise it (LUMENIA_AGENT_DAILY_BUDGET_USDC).",
          );
        }
      } catch (e) {
        return refuse(`${e instanceof Error ? e.message : String(e)}. Nothing was sent.`);
      }
      /* The link is kept HERE, before the POST (onPrepared), in this call's own memory: the sponsor
         can submit the deposit and the reply be lost, and until now that lost the link, its id and
         the agent's money with it. Never logged (see the header); it is returned to the agent. */
      const kept: { prepared: { link: string; linkHex: string; retrySafeAfter: number } | null } = { prepared: null };
      let link: V2Link;
      try {
        link = await deps.createLink({
          signer: deps.signer,
          amount: amt.toFixed(2),
          from,
          webOrigin: deps.webOrigin,
          sponsorUrl: deps.sponsorUrl,
          expiry,
          onPrepared: (p) => {
            kept.prepared = { link: p.link, linkHex: p.linkHex, retrySafeAfter: p.retrySafeAfter };
            made.add(p.linkHex);
          },
        });
      } catch (e) {
        const p = kept.prepared;
        /* Nothing kept: the failure came before anything was signed, so nothing moved. A stated
           refusal after it (a status and the sponsor's words) never reached the ledger either. */
        if (!p || refusedBySponsor(e)) {
          if (p) made.delete(p.linkHex);
          giveBack();
          return refuse(depositRefusalWords(e) ?? (e instanceof Error ? e.message : String(e)));
        }
        /* Anything else after the POST is undecided: the relay's 202 settled as "not yet", an escrow
           that could not be read, or one read empty at the bare deadline by this machine's clock.
           The link goes back with confirmed:false. A second create_payment_link for the same payment
           is what escrows the money twice, so the text says not to. */
        const u = e instanceof DepositUncertainError ? { link: e.link, linkHex: e.linkHex, retrySafeAfter: e.retrySafeAfter } : p;
        const retrySafeAfter = Number.isFinite(u.retrySafeAfter) ? u.retrySafeAfter : null;
        return {
          content: [
            {
              type: "text",
              text:
                `Link accepted, not yet confirmed, on ${deps.networkLabel}: ${u.link}\n` +
                `Amount ${amt.toFixed(2)} USDC from ${address}. The deposit was handed to the network and the escrow has not shown it yet. ` +
                `Do not create another link for the same payment: send this one. If nobody claims it by ${expiresAt} and the money has not come back by itself, call reclaim_link with linkHex ${u.linkHex}. ` +
                (retrySafeAfter !== null
                  ? `Only after ${new Date(retrySafeAfter).toISOString()} does an empty escrow mean nothing moved.`
                  : "The deposit carried no deadline, so an empty escrow is never proof that nothing moved."),
            },
          ],
          structuredContent: { link: u.link, linkHex: u.linkHex, amount: amt.toFixed(2), from, sender: address, confirmed: false, retrySafeAfter, expiresAt, network: deps.networkLabel },
        };
      }
      return {
        content: [
          {
            type: "text",
            text:
              `Link ready on ${deps.networkLabel}: ${link.link}\n` +
              `Amount ${amt.toFixed(2)} USDC from ${address}. Deposit tx ${link.hash || "(confirmed by the escrow; the answer named no transaction)"}. ` +
              `Whoever opens the link can claim it until ${expiresAt}. If nobody does and the money has not come back by itself, call reclaim_link with linkHex ${link.linkHex} after that.`,
          },
        ],
        structuredContent: { link: link.link, linkHex: link.linkHex, amount: amt.toFixed(2), from, sender: address, depositHash: link.hash, confirmed: true, expiresAt, network: deps.networkLabel },
      };
    },
  );

  server.registerTool(
    "list_reclaimable",
    {
      title: "List links whose reclaim window has opened",
      description:
        "Links this agent funded that were not claimed before their expiry and have not come back yet. Each can be taken back with reclaim_link. " +
        "This server remembers only the links it made since it started: name the ids of earlier ones in linkHexes.",
      annotations: READS,
      inputSchema: {
        linkHexes: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(50).optional().describe("Ids (linkHex) of links made before this server started, to ask about as well"),
      },
    },
    async ({ linkHexes }) => {
      const asked = [...new Set([...made, ...(linkHexes ?? [])])];
      const { rows, unread } = asked.length === 0 ? { rows: [], unread: [] } : await deps.listReclaimable(address, asked);
      const lines = rows.map((r) => `${r.linkHex}: ${r.usd} USDC, window opened ${new Date(r.expiry * 1000).toISOString()}`);
      if (unread.length > 0) lines.push(`The escrow could not be asked about ${unread.join(", ")}: that says nothing about the money, so ask again in a minute.`);
      else if (rows.length === 0) lines.push(asked.length === 0 ? "No link to ask about." : `Nothing to take back among the ${asked.length} link${asked.length === 1 ? "" : "s"} asked about.`);
      lines.push("This server remembers only the links it made since it started; for an earlier one, name its linkHex here or call reclaim_link with it.");
      return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: { reclaimable: rows, unread, asked: asked.length } };
    },
  );

  server.registerTool(
    "reclaim_link",
    {
      title: "Take unclaimed money back",
      description: "Return the escrowed USDC of an expired, unclaimed link to this agent's account. Refused by the escrow before the expiry.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: { linkHex: z.string().regex(/^[0-9a-f]{64}$/).describe("The link id from create_payment_link or list_reclaimable") },
    },
    async ({ linkHex }) => {
      const { hash, confirmed } = await deps.reclaim({ signer: deps.signer, linkHex, sponsorUrl: deps.sponsorUrl });
      /* The relay's 202 is not money back: the take-back was accepted and the ledger had not shown
         it landing when the relay stopped watching. Saying "Reclaimed" on it told the agent, and
         whoever it reports to, that the money was back when the take-back might not land. Asking
         again is safe: the escrow releases a drop once, so a second take-back of one that landed is
         refused by its own simulation with nothing moved. */
      if (confirmed === false) {
        return {
          content: [
            {
              type: "text",
              text:
                `Take-back of ${linkHex} accepted, not yet confirmed (tx ${hash || "unknown"}). ` +
                "It may still land; check list_reclaimable in a minute, and call reclaim_link again only if the link is still listed.",
            },
          ],
          structuredContent: { linkHex, hash, confirmed: false },
        };
      }
      return { content: [{ type: "text", text: `Reclaimed ${linkHex}: tx ${hash}` }], structuredContent: { linkHex, hash, confirmed: true } };
    },
  );

  server.registerTool(
    "agent_status",
    {
      title: "This agent's Lumenia standing",
      description: "The agent's Stellar address, network, USDC balance, what it may still send today and whether the sponsor that pays fees is reachable.",
      annotations: READS,
      inputSchema: {},
    },
    async () => {
      const [usd, health] = await Promise.all([deps.usdcBalance(address), deps.sponsorHealth()]);
      let left: string | null;
      try {
        left = deps.budget.left().toFixed(2);
      } catch {
        left = null;
      }
      const allowance = left === null ? "What it may still send today could not be read" : `It may send ${left} more today, of ${deps.budget.limit.toFixed(2)}`;
      const text = `Address ${address} on ${deps.networkLabel}. USDC ${usd ?? "unknown"}. ${allowance}. Sponsor ${health?.ok ? `reachable (${health.network ?? "?"})` : "unreachable"}: it pays the fees, never moves the money.`;
      return { content: [{ type: "text", text }], structuredContent: { address, network: deps.networkLabel, usdc: usd, leftToday: left, sponsorOk: Boolean(health?.ok) } };
    },
  );

  return server;
}

function refuse(reason: string) {
  return { content: [{ type: "text" as const, text: `Refused: ${reason}` }], isError: true };
}

/** A refusal with a status and the sponsor's words ("/v2-deposit -> 403: ..."), answered before anything was submitted. */
function refusedBySponsor(e: unknown): boolean {
  return e instanceof Error && /^\/v2-deposit \S+ \d{3}: /.test(e.message);
}

async function main() {
  const deps = depsFromEnv();
  const server = buildAgentServer(deps);
  await server.connect(new StdioServerTransport());
  // stdout is the protocol channel; anything human goes to stderr. Never a key, never a link.
  console.error("[lumenia-mcp] ready: create_payment_link, list_reclaimable, reclaim_link, agent_status");
}

if (process.argv[1] && /agent-mcp\.ts$/.test(process.argv[1])) {
  main().catch((e) => {
    console.error(`[lumenia-mcp] ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
