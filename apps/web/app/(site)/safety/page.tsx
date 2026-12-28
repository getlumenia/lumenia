/**
 * /safety: the public risk page (SOW 3, D3).
 *
 * The live half reads the escrow contract and the service that pays its fees as they stand now
 * (lib/safety/read.ts: Stellar RPC, Horizon, the sponsor's public /health, GitHub's attestation
 * API), says in plain words what each value means and puts the exact value underneath, with
 * stellar.expert links. The static half says what no ledger can: that there is no outside audit
 * yet, the known limits, every outside dependency and what its failure would mean, past incidents
 * with their write-ups, and where to report a vulnerability.
 *
 * Every network this deployment is configured for gets its own section, real money first, kept
 * apart the way /stats keeps them. Nothing is typed in: a value that could not be read says so,
 * and each part of each section fails on its own. Regenerated at most once a minute (ISR). The
 * proposals and owner actions are also an Atom feed at /safety/feed.xml, and the reads this page
 * is drawn from are also JSON at /safety/data.json (lib/safety/json.ts).
 */
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Footer } from "../../../components/site/sections/Footer";
import { Mascot } from "../../../components/brand/Mascot";
import { baseLandingEnabled } from "../../../lib/base-landing";
import { REAL_MONEY_WARNING, pilotCaps } from "../../../lib/real-money";
import { CANARY_LATE_S } from "../../../lib/safety/canary";
import { endpointsFor } from "../../../lib/failover";
import { eventWords } from "../../../lib/safety/events";
import {
  dayWords,
  fullness,
  isAccountId,
  isoSeconds,
  knownUpgradeDelay,
  ledgerTime,
  metaValue,
  momentWords,
  moneyWords,
  signaturesWords,
  signerWords,
  sourceRepo,
  spanWords,
  unitsToDecimal,
  type AttestationResult,
  type Read,
} from "../../../lib/safety/parse";
import {
  REPO_URL,
  explorerUrl,
  readNetworkSafety,
  safetyNetworks,
  type CodeRead,
  type NetworkSafety,
  type SafetyNet,
} from "../../../lib/safety/read";
import { DATA_PATH, FEED_PATH } from "../../../lib/safety/copy-age";
import { ReadAgain } from "./ReadAgain";
import "../../../components/site/page.css";
import "../../../components/site/editorial.css";
import "./safety.css";

const PAGE_TITLE = "Safety";
const TITLE = `${PAGE_TITLE} | Lumenia`;
const DESCRIPTION =
  "Who can change the escrow that holds Lumenia links and how much notice a change needs, its limits, the code it runs, the fee service's caps and halt switch, and what is not finished yet. Read live from the ledger.";

// The first visitor after a quiet time gets the copy from before: ReadAgain asks for the newer one.
export const revalidate = 60;
// Each source has its own few-second budget and the reads run side by side; this is the ceiling
// for a regeneration in which several of them time out at once.
export const maxDuration = 30;

export const metadata: Metadata = {
  title: PAGE_TITLE,
  description: DESCRIPTION,
  alternates: {
    canonical: "/safety",
    types: { "application/atom+xml": [{ url: FEED_PATH, title: "Lumenia safety: proposed changes and owner actions" }] },
  },
  openGraph: {
    type: "website",
    url: "/safety",
    siteName: "Lumenia",
    title: TITLE,
    description: DESCRIPTION,
    locale: "en_US",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: "Lumenia. Money home, in a link." }],
  },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: ["/og.png"] },
};

/* ------------------------------------ small pieces ------------------------------------ */

const nf = new Intl.NumberFormat("en-US");
const MONTH_YEAR = new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
const DAY = 86_400;

/** The commit the incident permalinks point at (pushed to origin/main), so a line number stays true. */
const PIN = "02ca480dbf3f7537d6fa72aeb6170fa512ba1ccf";
const onMain = (path: string) => `${REPO_URL}/blob/main/${path}`;
const atPin = (path: string, lines: string) => `${REPO_URL}/blob/${PIN}/${path}#${lines}`;
const commitUrl = (sha: string) => `${REPO_URL}/commit/${sha}`;
const RELEASE_PINS = onMain("contracts/lumen-drop/release-pins.txt");
const BUILD_NOTES = `${onMain("contracts/lumen-drop/README.md")}#build`;
/** The contact SECURITY.md publishes; reused, not invented. */
const REPORT_URL = `${REPO_URL}/security/advisories/new`;
const SECURITY_EMAIL = "mericcintosunn@gmail.com";

type Tone = "ok" | "warn" | "bad" | "none";

interface Exact {
  label: string;
  value: ReactNode;
}

const short = (s: string) => `${s.slice(0, 8)}...${s.slice(-4)}`;
const nowOf = (s: NetworkSafety) => Math.floor(Date.parse(s.readAt) / 1000);
const isoAt = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const relative = (seconds: number) => (seconds >= 0 ? `in ${spanWords(seconds)}` : `${spanWords(seconds)} ago`);
const money = (s: NetworkSafety, units: string) => moneyWords(unitsToDecimal(units) ?? "0", s.net.mainnet);
const moneyDec = (s: NetworkSafety, dec: string) => moneyWords(dec, s.net.mainnet);
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/**
 * A server the app reads, with the second provider behind it as lib/failover.ts holds it for this
 * deployment (the same list the app's clients and this page's own reads use), or the plain fact that
 * there is none.
 */
function ServerWithSecond({ url }: { url: string }) {
  const second = [...new Set(endpointsFor(url).slice(1).map(hostOf))];
  return (
    <>
      <code>{hostOf(url)}</code>{" "}
      {second.length === 0 ? (
        "(no second server)"
      ) : (
        <>
          (second:{" "}
          {second.map((h, i) => (
            <span key={h}>
              {i > 0 ? ", " : ""}
              <code>{h}</code>
            </span>
          ))}
          )
        </>
      )}
    </>
  );
}

/** When a ledger closes (or closed), on this network's measured clock; null when the clock was not read. */
function ledgerAt(s: NetworkSafety, ledger: number): number | null {
  return s.clock.ok ? ledgerTime(s.clock.value, ledger, nowOf(s)) : null;
}

function Ext({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/** An account or contract id, linked to stellar.expert on its own network. */
function Id({ net, id }: { net: SafetyNet; id: string }) {
  if (!isAccountId(id) && !/^C[A-Z2-7]{55}$/.test(id)) return <>{id}</>;
  return <Ext href={explorerUrl(net, `${id.startsWith("C") ? "contract" : "account"}/${id}`)}>{id}</Ext>;
}

function Missing({ children }: { children: ReactNode }) {
  return <span className="sf-missing">{children}</span>;
}

function ledgerValue(s: NetworkSafety, ledger: number | null, why?: string | null): ReactNode {
  if (ledger === null) return <Missing>{why ? `not read (${why})` : "not read"}</Missing>;
  const at = ledgerAt(s, ledger);
  return `ledger ${nf.format(ledger)}${at === null ? "" : `, about ${momentWords(at)} (${relative(at - nowOf(s))})`}`;
}

function Row({ title, tone, status, children, exact }: { title: string; tone: Tone; status: string; children: ReactNode; exact?: Exact[] }) {
  return (
    <article className="sf-row">
      <header className="sf-row-head">
        <h4 className="sf-row-t">{title}</h4>
        <span className="sf-chip" data-tone={tone}>
          {status}
        </span>
      </header>
      <div className="sf-words">{children}</div>
      {exact && exact.length > 0 ? (
        <dl className="sf-exact" aria-label="Exact values">
          {exact.map((x, i) => (
            <div className="sf-exact-item" key={`${x.label}-${i}`}>
              <dt>{x.label}</dt>
              <dd>{x.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </article>
  );
}

function Unread({ title, what, reason }: { title: string; what: string; reason: string }) {
  return (
    <Row title={title} tone="none" status="Could not be read">
      <p>
        {what} could not be read just now ({reason}). This line comes back on its own at the next read.
      </p>
    </Row>
  );
}

/* ------------------------------------ the contract ------------------------------------ */

function OwnerRow({ s }: { s: NetworkSafety }) {
  const title = "Who can change it";
  if (!s.owner.ok) return <Unread title={title} what="The contract's owner" reason={s.owner.reason} />;
  const owner = s.owner.value;
  const powers = (
    <p>
      The owner can pause new links and install new code. No owner function in this contract moves money held for a link,
      and a pause never stops a claim or a return. New code could change that, which is why the next line matters.
    </p>
  );
  if (owner === null) {
    return (
      <Row title={title} tone="ok" status="Nobody" exact={[{ label: "get_owner()", value: "None" }]}>
        <p>
          <strong>Nobody.</strong> The owner role was given up, so this contract&apos;s code can never change again and
          nobody can pause it.
        </p>
      </Row>
    );
  }
  const ownerExact: Exact = { label: "Owner", value: <Id net={s.net} id={owner} /> };
  if (!isAccountId(owner)) {
    return (
      <Row title={title} tone="none" status="Another contract" exact={[ownerExact]}>
        <p>The owner is another contract, whose own rules decide who can act for it. This page does not read those rules.</p>
        {powers}
      </Row>
    );
  }
  const r = s.ownerRules;
  if (!r || !r.ok) {
    return (
      <Row title={title} tone="none" status="Could not be read" exact={[ownerExact]}>
        <p>
          The owner is the account {short(owner)}, but its signing rules could not be read{r && !r.ok ? ` (${r.reason})` : ""}.
        </p>
        {powers}
      </Row>
    );
  }
  const rules = r.value;
  const n = rules.signers.length;
  const status =
    rules.needed === null ? "No valid signature" : n === 1 ? "One key" : rules.equalWeights ? `${rules.needed} of ${n} keys` : `${rules.needed}+ of ${n} keys`;
  const tone: Tone = rules.needed === null ? "bad" : rules.needed >= 2 ? "ok" : "warn";
  let words: ReactNode;
  if (rules.needed === null) {
    words = (
      <p>
        The owner is an account whose keys cannot reach the weight it requires, so nobody can sign for it: the code cannot
        change and nobody can pause the contract.
      </p>
    );
  } else if (rules.needed === 1) {
    words = (
      <p>
        The owner is an account where <strong>one key</strong> is enough to install new code or pause new links.
      </p>
    );
  } else {
    words = (
      <p>
        The owner is a shared account. <strong>{signaturesWords(rules)}</strong> must sign together before anything
        changes: new code, a pause, or a new owner.
      </p>
    );
  }
  const exact: Exact[] = [
    { label: "Owner account", value: <Id net={s.net} id={owner} /> },
    ...rules.signers.map((sg, i) => ({
      label: `Signer ${i + 1}, weight`,
      value: (
        <>
          <Id net={s.net} id={sg.key} />, {sg.weight}
          {sg.type !== "ed25519_public_key" ? ` (${sg.type})` : ""}
        </>
      ),
    })),
    { label: "Thresholds", value: `low ${rules.thresholds.low}, medium ${rules.thresholds.med}, high ${rules.thresholds.high}` },
    { label: "Applies", value: "medium: Soroban checks it when a classic account authorizes a contract call" },
  ];
  return (
    <Row title={title} tone={tone} status={status} exact={exact}>
      {words}
      {powers}
    </Row>
  );
}

function NoticeRow({ s }: { s: NetworkSafety }) {
  const title = "How much notice a change needs";
  const binver = s.code?.ok ? metaValue(s.code.value.meta, "binver") : null;
  const versionExact: Exact = { label: "Running version", value: binver ?? <Missing>not stated in the code</Missing> };
  const pu = s.pendingUpgrade;
  if (pu.state === "error") return <Unread title={title} what="Whether new code has to wait" reason={pu.reason} />;
  if (pu.state === "absent") {
    return (
      <Row
        title={title}
        tone="warn"
        status="No notice"
        exact={[{ label: "pending_upgrade()", value: "not in this version: the contract has no such function" }, versionExact]}
      >
        <p>
          <strong>None.</strong> This version installs new code the moment the owner signs, with no waiting period and no
          announcement in advance. A change would show here only after it happened, as a new fingerprint in &quot;The code it
          runs&quot; below.
        </p>
      </Row>
    );
  }
  const pending = pu.value;
  const delay = pending ? pending.notBefore - pending.proposedAt : knownUpgradeDelay(binver);
  if (delay === null || delay <= 0) {
    return (
      <Row title={title} tone="ok" status="Notice required" exact={[{ label: "pending_upgrade()", value: "None" }, versionExact]}>
        <p>
          New code must be announced before it can be installed. This page cannot state the waiting period for this version
          until the next proposal shows it.
        </p>
      </Row>
    );
  }
  const exact: Exact[] = [
    pending
      ? { label: "Measured", value: `not_before ${pending.notBefore} - proposed_at ${pending.proposedAt} = ${delay} seconds` }
      : { label: "Waiting period", value: `${delay} seconds (UPGRADE_DELAY in LumenDrop ${binver})` },
    versionExact,
  ];
  return (
    <Row title={title} tone="ok" status={`Notice: ${spanWords(delay)}`} exact={exact}>
      <p>
        New code must be announced and then wait <strong>{spanWords(delay)}</strong> before it can be installed. During that
        time anyone can see it here and in the feed, and the owner can still withdraw it.
      </p>
    </Row>
  );
}

function attestationWords(att: AttestationResult | null): ReactNode {
  if (!att) return <Missing>not looked up: the code names no source repository</Missing>;
  switch (att.status) {
    case "attested":
      return (
        <>
          commit{" "}
          <Ext href={`https://github.com/${att.provenance.repository}/commit/${att.provenance.commit}`}>{att.provenance.commit}</Ext>{" "}
          of {att.provenance.repository}
          {att.provenance.workflow ? `, workflow ${att.provenance.workflow}` : ""}
        </>
      );
    case "none":
      return "GitHub holds no attestation for this sha256";
    case "invalid":
      return `does not match (${att.reason})`;
    case "unreachable":
      return <Missing>could not be asked ({att.reason})</Missing>;
  }
}

function codeExact(code: Read<CodeRead>, att: AttestationResult | null, prefix: string): Exact[] {
  if (!code.ok) return [{ label: prefix, value: <Missing>could not be read ({code.reason})</Missing> }];
  const c = code.value;
  const meta = (k: string) => metaValue(c.meta, k);
  const out: Exact[] = [
    { label: `${prefix} size`, value: c.bytes === null ? <Missing>no live copy on the network</Missing> : `${nf.format(c.bytes)} bytes` },
    { label: "binver", value: meta("binver") ?? <Missing>not in this code</Missing> },
    { label: "source_repo", value: meta("source_repo") ?? <Missing>not in this code</Missing> },
  ];
  for (const k of ["rsver", "cliver"]) {
    const v = meta(k);
    if (v) out.push({ label: k, value: v });
  }
  if (c.metaError) out.push({ label: "Metadata", value: <Missing>could not be read ({c.metaError})</Missing> });
  out.push({ label: "Build record", value: attestationWords(att) });
  return out;
}

function History({ s }: { s: NetworkSafety }) {
  if (!s.governance.ok) return <p>The owner&apos;s recent actions could not be read just now ({s.governance.reason}).</p>;
  const g = s.governance.value;
  const pace = s.clock.ok ? s.clock.value.secondsPerLedger : 5;
  const span = spanWords(Math.max(0, g.toLedger - g.fromLedger) * pace);
  const shown = g.events.slice(0, 8);
  return (
    <>
      {g.events.length === 0 ? (
        <p>No owner actions in the last {span}, as far back as the network&apos;s public servers keep them.</p>
      ) : (
        <>
          <p>Owner actions in the last {span}, newest first:</p>
          <ul className="sf-events">
            {shown.map((ev) => {
              const w = eventWords(ev, s.net.mainnet);
              return (
                <li key={ev.id}>
                  <span className="sf-ev-when">{ev.at ? momentWords(isoAt(ev.at)) : `ledger ${nf.format(ev.ledger)}`}</span>
                  <span className="sf-ev-what">
                    <strong>{w.title}.</strong> {w.detail}{" "}
                    {ev.txHash ? <Ext href={explorerUrl(s.net, `tx/${ev.txHash}`)}>Transaction</Ext> : null}
                  </span>
                </li>
              );
            })}
          </ul>
          {g.events.length > shown.length ? <p>{g.events.length - shown.length} older ones are in the feed.</p> : null}
        </>
      )}
      {!g.complete ? (
        <p className="sf-alert" data-tone="warn">
          This read stopped at ledger {nf.format(g.toLedger)}, short of the latest ({nf.format(g.latestLedger)}). Later actions
          may be missing until the next read.
        </p>
      ) : null}
    </>
  );
}

function ProposalsRow({ s }: { s: NetworkSafety }) {
  const title = "Proposed changes";
  const now = nowOf(s);
  const pu = s.pendingUpgrade;
  const pl = s.pendingLimits;
  const parts: ReactNode[] = [];
  const exact: Exact[] = [];
  let tone: Tone = "ok";
  let status = "Nothing pending";

  if (pu.state === "absent") {
    tone = "warn";
    status = "Not announced in advance";
    parts.push(
      <p key="u">
        This version cannot announce new code in advance, so there is never a proposal to show here. Pauses and owner changes
        still appear in the history below.
      </p>,
    );
    exact.push({ label: "pending_upgrade()", value: "not in this version" });
  } else if (pu.state === "error") {
    tone = "none";
    status = "Could not be read";
    parts.push(<p key="u">Whether new code is proposed could not be read just now ({pu.reason}).</p>);
  } else if (pu.value === null) {
    parts.push(<p key="u">No new code is proposed.</p>);
    exact.push({ label: "pending_upgrade()", value: "None" });
  } else {
    const p = pu.value;
    tone = "warn";
    status = "Change pending";
    parts.push(
      <p key="u">
        <strong>New code is proposed.</strong> It can be installed from {momentWords(p.notBefore)} ({relative(p.notBefore - now)}),
        not before, and until then the owner can still withdraw it.
      </p>,
    );
    const pc = s.pendingCode;
    if (pc?.ok) {
      const at = pc.value.liveUntil === null ? null : ledgerAt(s, pc.value.liveUntil);
      if (pc.value.bytes === null) {
        parts.push(
          <p key="pc" className="sf-alert" data-tone="warn">
            The network holds no live copy of the proposed code, so it could not be installed as it stands.
          </p>,
        );
      } else if (at !== null && at - p.notBefore < 3 * DAY) {
        const margin = at - p.notBefore;
        parts.push(
          <p key="pc" className="sf-alert" data-tone="warn">
            The proposed code&apos;s storage on the ledger runs out {relative(at - now)} (about {momentWords(at)}),{" "}
            {margin < 0 ? "before it can be installed" : `only ${spanWords(margin)} after it can be installed`}. It has to be
            extended first, or the install will fail.
          </p>,
        );
      }
    }
    exact.push(
      { label: "Proposed wasm sha256", value: p.wasmHash },
      { label: "Installable from", value: `${isoSeconds(p.notBefore)} (not_before ${p.notBefore})` },
      { label: "Proposed at", value: `${isoSeconds(p.proposedAt)} (proposed_at ${p.proposedAt})` },
    );
    if (pc) {
      exact.push(...codeExact(pc, s.pendingAttestation, "Proposed code"));
      if (pc.ok) exact.push({ label: "Its storage", value: ledgerValue(s, pc.value.liveUntil, pc.value.bytes === null ? "no live copy" : null) });
    }
  }

  if (pl.state === "absent") {
    parts.push(<p key="l">This version has no contract limits, so there are no new limits to propose.</p>);
  } else if (pl.state === "error") {
    parts.push(<p key="l">Whether new limits are proposed could not be read just now ({pl.reason}).</p>);
    if (status === "Nothing pending") {
      tone = "none";
      status = "Could not be read";
    }
  } else if (pl.value === null) {
    parts.push(<p key="l">No new limits are proposed.</p>);
    exact.push({ label: "pending_limits()", value: "None" });
  } else {
    const l = pl.value;
    tone = "warn";
    status = "Change pending";
    parts.push(
      <p key="l">
        <strong>New limits are proposed:</strong> {money(s, l.perLink)} per link and {money(s, l.total)} in total, from{" "}
        {momentWords(l.notBefore)} ({relative(l.notBefore - now)}).
      </p>,
    );
    exact.push(
      { label: "Proposed per_link", value: `${l.perLink} (${unitsToDecimal(l.perLink)} USDC)` },
      { label: "Proposed total", value: `${l.total} (${unitsToDecimal(l.total)} USDC)` },
      { label: "Appliable from", value: `${isoSeconds(l.notBefore)} (not_before ${l.notBefore})` },
    );
  }

  if (s.governance.ok) {
    const g = s.governance.value;
    exact.push({
      label: "Events read",
      value: `ledgers ${nf.format(g.fromLedger)} to ${nf.format(g.toLedger)}, ${g.complete ? "complete" : "partial"}, ${g.events.length} found`,
    });
  }
  exact.push({ label: "Feed", value: <a href={FEED_PATH}>{FEED_PATH}</a> });

  return (
    <Row title={title} tone={tone} status={status} exact={exact}>
      {parts}
      <p>
        Follow every proposal and owner action in a feed reader: <a href={FEED_PATH}>{FEED_PATH}</a>.
      </p>
      <History s={s} />
    </Row>
  );
}

function LimitsRow({ s }: { s: NetworkSafety }) {
  const title = "Its limits, and how full it is";
  const parts: ReactNode[] = [];
  const exact: Exact[] = [];
  let tone: Tone = "none";
  let status = "Could not be read";
  let balanceUnits: string | null = null;

  if (!s.balance.ok) {
    parts.push(<p key="b">How much it holds could not be read just now ({s.balance.reason}).</p>);
  } else {
    const b = s.balance.value.balance;
    if (b === null) {
      balanceUnits = "0";
      parts.push(<p key="b">It holds nothing right now: the escrow has no USDC balance record on the ledger.</p>);
    } else {
      balanceUnits = b.amount;
      parts.push(
        <p key="b">
          It holds <strong>{money(s, b.amount)}</strong> right now.
        </p>,
      );
      if (b.authorized === false) {
        tone = "bad";
        status = "Frozen by Circle";
        parts.push(
          <p key="f" className="sf-alert" data-tone="bad">
            <strong>Circle has frozen the escrow&apos;s USDC.</strong> While the freeze lasts, no link in it can be claimed or
            returned.
          </p>,
        );
      }
      exact.push(
        { label: "Balance", value: `${b.amount} (${unitsToDecimal(b.amount)} USDC)` },
        { label: "Frozen", value: b.authorized === null ? "not stated" : b.authorized ? "no (authorized: true)" : "yes (authorized: false)" },
      );
    }
    exact.push({ label: "USDC contract", value: <Id net={s.net} id={s.balance.value.token} /> });
  }

  const lim = s.limits;
  const frozen = status === "Frozen by Circle";
  if (lim.state === "absent") {
    if (!frozen) {
      tone = "none";
      status = "No contract limits";
    }
    parts.push(
      <p key="l">
        This version has no contract limits: the contract itself caps neither a single link nor its total. The caps that
        apply today are the fee service&apos;s, further down.
      </p>,
    );
    exact.push({ label: "limits()", value: "not in this version" });
  } else if (lim.state === "error") {
    parts.push(<p key="l">Its limits could not be read just now ({lim.reason}).</p>);
  } else if (lim.value === null) {
    if (!frozen) {
      tone = "none";
      status = "No limits set";
    }
    parts.push(<p key="l">This version can hold limits, but none are set, so the contract caps nothing yet.</p>);
    exact.push({ label: "limits()", value: "None" });
  } else {
    const l = lim.value;
    parts.push(
      <p key="l">
        Each link can hold at most <strong>{money(s, l.perLink)}</strong>, and the contract refuses a new link that would
        take what it holds above <strong>{money(s, l.total)}</strong>.
      </p>,
    );
    const pct = balanceUnits === null ? null : fullness(balanceUnits, l.total);
    if (!frozen) {
      status = pct ? `${pct} full` : "Limits set";
      tone = pct && Number.parseFloat(pct) >= 80 ? "warn" : "ok";
    }
    if (pct) parts.push(<p key="p">It is {pct} full.</p>);
    exact.push(
      { label: "per_link", value: `${l.perLink} (${unitsToDecimal(l.perLink)} USDC)` },
      { label: "total", value: `${l.total} (${unitsToDecimal(l.total)} USDC)` },
    );
  }
  return (
    <Row title={title} tone={tone} status={status} exact={exact}>
      {parts}
    </Row>
  );
}

function CodeRow({ s }: { s: NetworkSafety }) {
  const title = "The code it runs";
  if (s.code === null) {
    if (s.instance.ok && s.instance.value === null) {
      return (
        <Row title={title} tone="bad" status="No contract">
          <p>The network holds no contract at this address.</p>
        </Row>
      );
    }
    return (
      <Row title={title} tone="none" status="Not uploaded code">
        <p>The contract does not run uploaded code, so there is no code fingerprint to show.</p>
      </Row>
    );
  }
  if (!s.code.ok) return <Unread title={title} what="The code it runs" reason={s.code.reason} />;
  const c = s.code.value;
  const binver = metaValue(c.meta, "binver");
  const repo = sourceRepo(c.meta);
  const att = s.attestation;
  let tone: Tone = "none";
  let status = binver ? `LumenDrop ${binver}` : "Version not stated";
  const published = (
    <>
      our <Ext href={RELEASE_PINS}>published release hashes</Ext> and <Ext href={BUILD_NOTES}>build notes</Ext>
    </>
  );
  const parts: ReactNode[] = [
    binver ? (
      <p key="v">
        It runs <strong>LumenDrop {binver}</strong>. The fingerprint below (a SHA-256 hash of the code) identifies it exactly.
      </p>
    ) : (
      <p key="v">It runs code that does not state its version. The fingerprint below (a SHA-256 hash of the code) identifies it exactly.</p>
    ),
  ];
  if (c.bytes === null) {
    tone = "bad";
    parts.push(
      <p key="gone" className="sf-alert" data-tone="bad">
        The network holds no live copy of this code: its storage has run out, and it has to be restored before the contract
        can run normally.
      </p>,
    );
  }
  if (!repo) {
    parts.push(
      <p key="c">
        This version does not record the commit it was built from (versions from 0.4.0 on do). Its fingerprint is in{" "}
        {published}, with the exact tools to rebuild it and compare, byte for byte.
      </p>,
    );
  } else if (att?.status === "attested") {
    if (c.bytes !== null) tone = "ok";
    status = `Built from ${att.provenance.commit.slice(0, 7)}`;
    parts.push(
      <p key="c">
        GitHub&apos;s build service signed a record that this exact code was built from commit{" "}
        <Ext href={`https://github.com/${att.provenance.repository}/commit/${att.provenance.commit}`}>
          {att.provenance.commit.slice(0, 7)}
        </Ext>{" "}
        of {att.provenance.repository}. This page reads that record; anyone can check its signature with{" "}
        <code>gh attestation verify</code>.
      </p>,
    );
  } else if (att?.status === "invalid") {
    tone = "bad";
    parts.push(
      <p key="c" className="sf-alert" data-tone="bad">
        The code names its source, but GitHub&apos;s build record for it does not match ({att.reason}), so this page does not
        rely on it.
      </p>,
    );
  } else if (att?.status === "unreachable") {
    parts.push(
      <p key="c">
        The code names its source ({repo.owner}/{repo.repo}), but GitHub could not be asked for its build record just now (
        {att.reason}). Its fingerprint is also in {published}.
      </p>,
    );
  } else {
    parts.push(
      <p key="c">
        The code names its source ({repo.owner}/{repo.repo}), but GitHub holds no signed build record for this exact
        fingerprint yet, so this page cannot name the commit. It is in {published}, with the tools to rebuild it and compare.
      </p>,
    );
  }
  const exact: Exact[] = [
    { label: "wasm sha256", value: c.wasmHash },
    ...codeExact(s.code, att, "Code"),
    { label: "Contract", value: <Id net={s.net} id={s.net.contract} /> },
  ];
  return (
    <Row title={title} tone={tone} status={status} exact={exact}>
      {parts}
    </Row>
  );
}

function StorageRow({ s }: { s: NetworkSafety }) {
  const title = "When its storage runs out";
  const now = nowOf(s);
  type Item = { what: string; ledger: number | null; why: string | null };
  const items: Item[] = [];
  items.push(
    s.instance.ok
      ? { what: "The contract's own record", ledger: s.instance.value?.liveUntil ?? null, why: s.instance.value ? null : "no contract at this address" }
      : { what: "The contract's own record", ledger: null, why: s.instance.reason },
  );
  items.push(
    s.code === null
      ? { what: "Its code", ledger: null, why: "no uploaded code" }
      : s.code.ok
        ? { what: "Its code", ledger: s.code.value.liveUntil, why: s.code.value.liveUntil === null ? "no live copy on the network" : null }
        : { what: "Its code", ledger: null, why: s.code.reason },
  );
  items.push(
    s.balance.ok
      ? {
          what: "Its USDC balance record",
          ledger: s.balance.value.liveUntil,
          why: s.balance.value.balance === null ? "the escrow has no balance record" : null,
        }
      : { what: "Its USDC balance record", ledger: null, why: s.balance.reason },
  );
  const dated = items.map((i) => ({ ...i, at: i.ledger === null ? null : ledgerAt(s, i.ledger) }));
  const known = dated.map((i) => i.at).filter((a): a is number => a !== null);
  let tone: Tone = "none";
  let status = s.clock.ok ? "Could not be read" : "Could not be dated";
  if (known.length > 0) {
    const earliest = Math.min(...known);
    const left = earliest - now;
    if (left < 0) {
      tone = "bad";
      status = "Expired";
    } else if (left < 7 * DAY) {
      tone = "bad";
      status = `Runs out in ${spanWords(left)}`;
    } else if (left < 28 * DAY) {
      tone = "warn";
      status = `Runs out in ${spanWords(left)}`;
    } else {
      tone = "ok";
      status = `Paid up to ${MONTH_YEAR.format(new Date(earliest * 1000))}`;
    }
  }
  const exact: Exact[] = dated.map((i) => ({ label: i.what, value: ledgerValue(s, i.ledger, i.why) }));
  if (s.clock.ok) {
    const c = s.clock.value;
    exact.push(
      {
        label: "Latest ledger",
        value: `${nf.format(c.latest)}${c.latestClose !== null ? `, closed ${isoSeconds(c.latestClose)}` : ""}`,
      },
      {
        label: "Ledger pace",
        value: c.measured
          ? `${c.secondsPerLedger.toFixed(2)} s per ledger, measured over the RPC's retention window`
          : `${c.secondsPerLedger} s per ledger (assumed: the RPC did not report its window)`,
      },
    );
  } else {
    exact.push({ label: "Ledger clock", value: <Missing>could not be read ({s.clock.reason})</Missing> });
  }
  return (
    <Row title={title} tone={tone} status={status} exact={exact}>
      <p>
        The network charges rent for stored data, and a record whose rent runs out is archived. This is how long each part of
        the contract is paid up:
      </p>
      <ul>
        {dated.map((i) => (
          <li key={i.what}>
            <strong>{i.what}</strong>:{" "}
            {i.at !== null
              ? `until about ${dayWords(i.at)} (${relative(i.at - now)})`
              : i.ledger !== null
                ? `until ledger ${nf.format(i.ledger)}`
                : `could not be read (${i.why ?? "no answer"})`}
          </li>
        ))}
      </ul>
      <p>
        If one ran out, no money would be lost: an archived record comes back as soon as someone pays its rent again, and a
        claim or return through Lumenia does that on its own, at a higher fee. Keeping them paid up is our job, and this line
        shows whether we are doing it.
      </p>
    </Row>
  );
}

function PausedRow({ s }: { s: NetworkSafety }) {
  const title = "New links";
  if (!s.paused.ok) return <Unread title={title} what="Whether new links are paused" reason={s.paused.reason} />;
  const exact = [{ label: "paused()", value: String(s.paused.value) }];
  return s.paused.value ? (
    <Row title={title} tone="warn" status="Paused" exact={exact}>
      <p>
        <strong>The owner has paused new links.</strong> Claims and returns of existing links keep working: a pause cannot
        stop them.
      </p>
    </Row>
  ) : (
    <Row title={title} tone="ok" status="Accepting" exact={exact}>
      <p>
        The contract accepts new links. If the owner paused it, only new links would stop: claims and returns cannot be paused.
      </p>
    </Row>
  );
}

/* ------------------------------------ the fee service ------------------------------------ */

function SignerRow({ s }: { s: NetworkSafety }) {
  const title = "What kind of key signs";
  if (!s.health.ok) return <Unread title={title} what="The service's report" reason={s.health.reason} />;
  const h = s.health.value;
  const kind = h.signer?.kind ?? null;
  const status = kind === "kms" ? "Key service (AWS KMS)" : kind === "env" ? "Hosted secret" : (kind ?? "Not reported");
  const tone: Tone = kind === "kms" ? "ok" : kind === "env" ? "warn" : "none";
  const exact: Exact[] = [
    { label: "signer.kind", value: kind ?? <Missing>not reported</Missing> },
    { label: "Signing key", value: h.signer?.publicKey ? <Id net={s.net} id={h.signer.publicKey} /> : <Missing>not reported</Missing> },
    { label: "Service account", value: h.account ? <Id net={s.net} id={h.account} /> : <Missing>not reported</Missing> },
    { label: "Signer available", value: h.signer?.available === null || !h.signer ? <Missing>not reported</Missing> : String(h.signer.available) },
    {
      label: "Deployed build",
      value: h.version ? (
        [h.version.tag ? `tag ${h.version.tag}` : null, h.version.timestamp ? `deployed ${h.version.timestamp}` : null, h.version.id ? `id ${h.version.id}` : null]
          .filter(Boolean)
          .join(", ") || <Missing>not reported</Missing>
      ) : (
        <Missing>not reported by this build</Missing>
      ),
    },
    { label: "Service", value: <Ext href={`${s.net.sponsorUrl}/health`}>{`${hostOf(s.net.sponsorUrl)}/health`}</Ext> },
  ];
  return (
    <Row title={title} tone={tone} status={status} exact={exact}>
      <p>The service signs with {signerWords(kind)}</p>
      <p>
        That key pays network fees and opens accounts for people who receive a link. It is never a signer on anyone&apos;s
        account and has no way to move money held for a link.
      </p>
      {h.signer?.available === false ? (
        <p className="sf-alert" data-tone="bad">
          The service reports that its signing key is unavailable right now, so it cannot pay fees or open accounts until it is
          back.
        </p>
      ) : null}
      {h.version?.timestamp ? <p>This build of the service was deployed on {momentWords(isoAt(h.version.timestamp))}.</p> : null}
    </Row>
  );
}

function HaltRow({ s }: { s: NetworkSafety }) {
  const title = "Whether payments are halted";
  if (!s.health.ok) return <Unread title={title} what="The service's report" reason={s.health.reason} />;
  const halt = s.health.value.halt;
  if (!halt || halt.halted === null) {
    return (
      <Row title={title} tone="none" status="Not reported">
        <p>The service did not report whether payments are halted.</p>
      </Row>
    );
  }
  const exact: Exact[] = [
    { label: "halt.halted", value: String(halt.halted) },
    ...(halt.source ? [{ label: "halt.source", value: halt.source }] : []),
    ...(halt.reason ? [{ label: "halt.reason", value: halt.reason }] : []),
  ];
  return halt.halted ? (
    <Row title={title} tone="bad" status="Halted" exact={exact}>
      <p>
        <strong>Payments are halted.</strong> The service refuses every request that would move money, claims it relays
        included, until the halt is lifted. Money already in links stays in the escrow.
      </p>
    </Row>
  ) : (
    <Row title={title} tone="ok" status="Running" exact={exact}>
      <p>
        Payments are not halted. The operator can halt them at once, and the watchdog does so on its own if the service&apos;s
        key does something it is never allowed to do or the contract&apos;s code changes without notice. While halted, the
        service refuses every request that would move money; money already in links stays in the escrow.
      </p>
    </Row>
  );
}

function CapsRow({ s }: { s: NetworkSafety }) {
  const title = "Today's caps and usage";
  if (!s.health.ok) return <Unread title={title} what="The service's report" reason={s.health.reason} />;
  const h = s.health.value;
  const c = h.counters;
  const f = h.fees;
  const r = h.returns;
  const now = nowOf(s);
  const items: ReactNode[] = [];
  const exact: Exact[] = [];
  let tone: Tone = "none";
  let status = "Not reported";

  if (c && c.maxDayUsdc !== null && c.escrowUsdc !== null) {
    const used = Number(c.escrowUsdc);
    const max = Number(c.maxDayUsdc);
    const pct = max > 0 ? Math.floor((used / max) * 100) : null;
    status = pct === null ? "Within today's caps" : `${pct}% of today's cap used`;
    tone = pct !== null && pct >= 100 ? "bad" : pct !== null && pct >= 80 ? "warn" : "ok";
    items.push(
      <li key="d">
        Into new links today: <strong>{moneyDec(s, c.escrowUsdc)}</strong> of the <strong>{moneyDec(s, c.maxDayUsdc)}</strong>{" "}
        allowed per day (UTC), across everyone. Our own one-cent test links count too.
      </li>,
    );
  } else {
    items.push(<li key="d">Money into new links today: not reported by this service.</li>);
  }
  if (c && c.maxDropUsdc !== null && c.maxDaySenderUsdc !== null) {
    items.push(
      <li key="pl">
        At most <strong>{moneyDec(s, c.maxDropUsdc)}</strong> in one link, and at most{" "}
        <strong>{moneyDec(s, c.maxDaySenderUsdc)}</strong> into new links from one sender per day.
      </li>,
    );
  } else {
    items.push(
      <li key="pl">
        Per link: not reported by this service{s.net.mainnet ? "; the pilot's published caps are under Known limits below" : ""}.
      </li>,
    );
  }
  if (c && c.accounts !== null && c.maxDayAccounts !== null) {
    items.push(
      <li key="a">
        New accounts opened today: <strong>{c.accounts}</strong> of <strong>{c.maxDayAccounts}</strong>
        {c.maxDaySourceAccounts !== null ? `, and at most ${c.maxDaySourceAccounts} from any one connection` : ""}.
      </li>,
    );
  }
  if (f && f.spentXlm !== null && f.maxXlm !== null) {
    items.push(
      <li key="f">
        Fees it paid for others today: {f.spentXlm} of a daily budget of {f.maxXlm} XLM.
      </li>,
    );
  }
  // The service keeps its list of links to return on every network, also where the contract cannot return one
  // yet: the version with limits of its own (0.4.0) is the first that can.
  if (s.limits.state === "absent") {
    items.push(<li key="r">Unclaimed links: this contract cannot send one back by itself yet. Once a link expires, its sender takes the money back.</li>);
  } else if (r && r.waiting !== null && r.due !== null && r.parked !== null) {
    const last = r.lastSweep?.at ? `${spanWords(now - isoAt(r.lastSweep.at))} ago` : "none recorded";
    items.push(
      <li key="r">
        Links on this service&apos;s list, to send unclaimed money back: {r.waiting}, {r.due} of them due now (a claimed link
        stays on the list until its time is over), and {r.parked} that could not be sent back. Last return run: {last}.
      </li>,
    );
  } else {
    items.push(<li key="r">Unclaimed links going back to their sender: {r ? "reported only in part" : "not reported by this service's build"}.</li>);
  }
  if (h.pilotMode === true) items.push(<li key="p">Only hand-approved accounts can move money through this service.</li>);

  if (c) {
    exact.push(
      { label: "counters.day", value: c.day ?? <Missing>not reported</Missing> },
      { label: "maxDropUsdc", value: c.maxDropUsdc ?? <Missing>not reported</Missing> },
      { label: "maxDaySenderUsdc", value: c.maxDaySenderUsdc ?? <Missing>not reported</Missing> },
      { label: "maxDayUsdc", value: c.maxDayUsdc ?? <Missing>not reported</Missing> },
      { label: "escrowUsdc", value: c.escrowUsdc ?? <Missing>not reported</Missing> },
      {
        label: "accounts",
        value: `${c.accounts ?? "?"} of ${c.maxDayAccounts ?? "?"}, per connection ${c.maxDaySourceAccounts ?? "?"}`,
      },
    );
  } else exact.push({ label: "counters", value: <Missing>not reported</Missing> });
  if (f) exact.push({ label: "fees (XLM)", value: `spent ${f.spentXlm ?? "?"}, gross ${f.grossXlm ?? "?"}, max ${f.maxXlm ?? "?"} (day ${f.day ?? "?"})` });
  exact.push({
    label: "returns",
    value: r ? (
      `waiting ${r.waiting ?? "?"}, due ${r.due ?? "?"}, parked ${r.parked ?? "?"}, max a day ${r.maxDayReturns ?? "?"}, last sweep ${r.lastSweep?.at ?? "none"}`
    ) : (
      <Missing>not reported by this build</Missing>
    ),
  });
  exact.push({ label: "pilotMode", value: h.pilotMode === null ? <Missing>not reported</Missing> : String(h.pilotMode) });

  return (
    <Row title={title} tone={tone} status={status} exact={exact}>
      <ul>{items}</ul>
    </Row>
  );
}

function WatchdogRow({ s }: { s: NetworkSafety }) {
  const title = "The last watchdog run";
  if (!s.health.ok) return <Unread title={title} what="The service's report" reason={s.health.reason} />;
  const h = s.health.value;
  const w = h.watchdog;
  const now = nowOf(s);
  const what = (
    <p>
      It runs every 15 minutes and checks the service&apos;s own account and the money it keeps for fees, the contract&apos;s
      owner actions, the code it runs and when its storage runs out. Two findings make it halt payments on its own: the
      service&apos;s key doing something it is never allowed to do, or the contract&apos;s code changing without notice. Anything
      else alerts the operator.
    </p>
  );
  if (!w || !w.lastRun) {
    return (
      <Row title={title} tone="warn" status="No run recorded" exact={[{ label: "watchdog.lastRun", value: <Missing>none</Missing> }]}>
        <p>The service reports no watchdog run.</p>
        {what}
      </Row>
    );
  }
  const ran = isoAt(w.lastRun);
  const age = Math.max(0, now - ran);
  let tone: Tone = age <= 45 * 60 ? "ok" : age <= 3 * 3600 ? "warn" : "bad";
  const parts: ReactNode[] = [
    <p key="r">
      The watchdog last ran <strong>{spanWords(age)} ago</strong> ({momentWords(ran)}).
    </p>,
  ];
  if (!w.lastFullRun) {
    if (tone === "ok") tone = "warn";
    parts.push(<p key="f">No run has completed every check yet.</p>);
  } else if (ran - isoAt(w.lastFullRun) > 20 * 60) {
    if (tone === "ok") tone = "warn";
    parts.push(<p key="f">Its last run that completed every check was {spanWords(now - isoAt(w.lastFullRun))} ago.</p>);
  }
  const a = h.alerting;
  if (a?.configured === true) parts.push(<p key="a">Its alerts are set up to reach the operator.</p>);
  if (a?.configured === false) {
    if (tone === "ok") tone = "warn";
    parts.push(
      <p key="a" className="sf-alert" data-tone="warn">
        Its alerts are not fully set up{a.missing.length ? ` (missing: ${a.missing.join(", ")})` : ""}.
      </p>,
    );
  }
  const exact: Exact[] = [
    { label: "watchdog.lastRun", value: w.lastRun },
    { label: "watchdog.lastFullRun", value: w.lastFullRun ?? <Missing>none</Missing> },
    { label: "alerting.configured", value: a?.configured === null || !a ? <Missing>not reported</Missing> : String(a.configured) },
  ];
  return (
    <Row title={title} tone={tone} status={age < 90 ? "Just now" : `${spanWords(age)} ago`} exact={exact}>
      {parts}
      {what}
    </Row>
  );
}

function CanaryRow({ s }: { s: NetworkSafety }) {
  const title = "The last canary";
  const what = (
    <p>
      A canary is a one-cent test transfer, sent on a schedule from a separate machine through the same path a link takes: one
      of two accounts kept for it funds a link and the other claims it. This line is read from the contract&apos;s own record
      of those two steps, so it shows what happened on the ledger and not what the canary says about itself.
    </p>
  );
  if (!s.canary.ok) return <Unread title={title} what="The last canary" reason={s.canary.reason} />;
  const c = s.canary.value;
  if (c.state === "off") {
    return (
      <Row title={title} tone="none" status="Not running yet">
        <p>
          <strong>The canary is not running here yet.</strong> The service names no canary accounts on this network, so there
          is no run to show. Until it runs, this line stays empty rather than showing a made-up result.
        </p>
        {what}
      </Row>
    );
  }
  const pace = s.clock.ok ? s.clock.value.secondsPerLedger : 5;
  const span = spanWords(Math.max(0, c.toLedger - c.fromLedger) * pace);
  const accounts: Exact[] = c.accounts.map((a, i) => ({ label: `Canary account ${i + 1}`, value: <Id net={s.net} id={a} /> }));
  const window: Exact = { label: "Ledgers read", value: `${nf.format(c.fromLedger)} to ${nf.format(c.toLedger)}` };
  const partial = c.complete ? null : (
    <p className="sf-alert" data-tone="warn">
      This read stopped at ledger {nf.format(c.toLedger)}, short of the latest. A newer run may be missing until the next read.
    </p>
  );
  if (c.state === "none") {
    return (
      <Row title={title} tone={c.complete ? "bad" : "warn"} status={`None in ${span}`} exact={[...accounts, window]}>
        <p>
          <strong>No canary run reached the ledger in the last {span}.</strong> It is meant to run at least twice a day, so it
          is behind schedule or failing before its first step lands.
        </p>
        {partial}
        {what}
      </Row>
    );
  }
  const run = c.run;
  const started = isoAt(run.startedAt);
  const age = Math.max(0, nowOf(s) - started);
  const late = age > CANARY_LATE_S;
  const took = run.seconds === null ? null : `${run.seconds} second${run.seconds === 1 ? "" : "s"}`;
  const tx = (hash: string | null) => (hash ? <Ext href={explorerUrl(s.net, `tx/${hash}`)}>{hash}</Ext> : <Missing>none</Missing>);
  return (
    <Row
      title={title}
      tone={!run.ok ? "bad" : late ? "warn" : "ok"}
      status={run.ok && took ? `Took ${took}` : "Failed"}
      exact={[
        { label: "Funded", value: run.startedAt },
        { label: "Took", value: took ?? <Missing>did not finish</Missing> },
        { label: "Funding transaction", value: tx(run.fundingTx) },
        { label: "Claim transaction", value: tx(run.claimTx) },
        ...accounts,
        window,
      ]}
    >
      <p>
        The last canary started <strong>{spanWords(age)} ago</strong> ({momentWords(started)}) and{" "}
        {run.ok && took
          ? `its link was claimed ${took} after it was funded, counted between the two ledgers closing (one closes about every five seconds).`
          : `failed: ${run.failedStep ?? "at a step it did not name"}.`}
      </p>
      {run.ok && late ? (
        <p className="sf-alert" data-tone="warn">
          That is longer ago than a twice-a-day schedule allows: a newer run is overdue, or it is failing before its first step
          reaches the ledger.
        </p>
      ) : null}
      {partial}
      {what}
    </Row>
  );
}

function NetworkSection({ s }: { s: NetworkSafety }) {
  const { net } = s;
  return (
    <section className="sf-net" id={net.anchor} aria-labelledby={`${net.anchor}-h`}>
      <header className="sf-net-head">
        <h2 className="sf-net-t" id={`${net.anchor}-h`}>
          {net.mainnet ? "Real money" : "Practice money"}
        </h2>
        <p className="sf-net-sub">
          {net.mainnet
            ? "The escrow that holds real-money links: a hand-approved pilot on Stellar's public network."
            : "The escrow for practice money on Stellar's test network. Nothing in it has value, and new contract versions are installed here first."}
        </p>
        <p className="sf-net-meta">
          Escrow contract <Id net={net} id={net.contract} />
        </p>
      </header>

      <h3 className="sf-group-t">The contract that holds the money</h3>
      <div className="sf-rows">
        <OwnerRow s={s} />
        <NoticeRow s={s} />
        <ProposalsRow s={s} />
        <LimitsRow s={s} />
        <CodeRow s={s} />
        <StorageRow s={s} />
        <PausedRow s={s} />
      </div>

      <h3 className="sf-group-t">The service that pays the fees</h3>
      <p className="sf-group-sub">
        A separate service pays the network fees, opens accounts for people who receive a link and enforces the caps. It reports
        its state at its public address, and every line below is read from there.
      </p>
      <div className="sf-rows">
        <SignerRow s={s} />
        <HaltRow s={s} />
        <CapsRow s={s} />
        <WatchdogRow s={s} />
        <CanaryRow s={s} />
      </div>
    </section>
  );
}

/* ------------------------------------ stated plainly ------------------------------------ */

interface Incident {
  date: string;
  title: string;
  body: string;
  links: Array<{ label: string; href: string }>;
}

/** Real, dated, each with its public write-up in the repository. Newest first. */
const INCIDENTS: Incident[] = [
  {
    date: "22 Dec 2026",
    title: "The secret half of an access key was seen in a screenshot",
    body:
      "The fee service asks a separate key service for every signature, and names itself there with an access key. On the evening the real-money service moved to that key service, a screenshot of the setup screen showed the access key's secret. Whoever had it could have asked for signatures with the fee service's key; they could not have taken that key away, and it cannot move money held for a link. A new access key was in place the same hour, and the old one was deleted 4 minutes 38 seconds later. Nothing shows that anyone else used it.",
    links: [{ label: "Write-up", href: `${onMain("evidence/sow3/kms-cutover-mainnet.md")}#the-access-key-was-replaced-the-same-hour` }],
  },
  {
    date: "14 Dec 2026",
    title: "A visitor who closed the tab could stop the fee service for the visitors after them",
    body:
      "On the practice network the service refused every request from one place for at least 19 minutes. A visitor had left while it was reading its halt switch, and every later request waited for an answer that could no longer come. No money was at risk: the service refused, and signed nothing. Later that morning a second fault of the same kind was found: what a visitor had asked for could stop half done when they left. Both were fixed that day on the practice service and on 15 Dec 2026 on the real-money service; which build each runs is shown live above.",
    links: [{ label: "Write-up", href: onMain("evidence/sow3/incident-2026-12-14-cancelled-request.md") }],
  },
  {
    date: "14 Dec 2026",
    title: "The app could say \"No money here yet\" after a claim that had worked",
    body:
      "When a claim landed while no new account could be opened (the practice network opens a limited number a day for one connection), the claim screen said the money had arrived and the home screen then showed none. The money was on the ledger the whole time, in the link's own account. Our browser tests found it. The home screen now shows that money, and moves it into an account as soon as one can be opened.",
    links: [{ label: "Write-up", href: `${onMain("CHANGELOG.md")}#sow-3-the-money-screens-after-our-own-reviews-2026-12-14` }],
  },
  {
    date: "11 Dec 2026",
    title: "One of two alerts about a proposed change was never sent",
    body:
      "In a rehearsal on the practice network the owner proposed two changes to the escrow within twenty minutes. The watchdog counted its alerts by title and stayed quiet for six hours after each, so only the first was mailed. Since that evening every such event is mailed once, whatever came before it; on the real-money service since 15 Dec 2026.",
    links: [{ label: "Write-up", href: `${onMain("evidence/sow3/watchdog-pages.md")}#the-page-that-was-lost-and-the-fix` }],
  },
  {
    date: "18 Nov 2026",
    title: "Near miss: a network upgrade our code could not read",
    body:
      "Stellar's protocol 30 was due on the public network on 23 Nov 2026, and the Stellar library our code pinned (16.3.0) could not decode a protocol 30 ledger header. We moved to 16.4.1 that day and deployed it to the website and the practice service. Which build each service runs now is shown live above.",
    links: [{ label: "The change (5c92d3a)", href: commitUrl("5c92d3a7f3689dade07519c3e2ed1b542523c49e") }],
  },
  {
    date: "8 Nov 2026",
    title: "Near miss: the escrow's USDC record was about 20 days from expiring, and nothing watched it",
    body:
      "A review found that the record holding the real-money escrow's USDC balance has a storage clock of its own, which no check covered. We extended it on 10 Nov 2026 to ledger 68,409,016 (about May 2027) and added a watchdog check for it to the code; the storage line above reads it live either way.",
    links: [{ label: "Write-up", href: `${onMain("ops/RUNBOOK_STATE_EXPIRY.md")}#what-was-found-on-2026-11-08-the-usdc-balance-entries` }],
  },
  {
    date: "10 Oct 2026",
    title: "False alarms: the real-money watchdog paged five times",
    body:
      "Between 08:45 and 12:30 UTC the public RPC server answered HTTP 429 (too many requests) to the watchdog's quick retries, and each time it paged the operator. A busy or unreachable source now pages only after 45 minutes of it; the two findings that halt payments still act in the first run that sees them.",
    links: [{ label: "Write-up", href: `${onMain("CHANGELOG.md")}#fixed-sponsor-the-watchdog-on-a-busy-source-7e699f0` }],
  },
  {
    date: "9 and 10 Oct 2026",
    title: "One person, two keys: the website and the extension disagreed",
    body:
      "The founder reported that the website and the browser extension held two different keys for the same person, and that a backup made on one could replace another account's email backup. A review gave 84 findings; a second pass checked 31 of them (30 real), and the real ones were fixed by 10 Oct 2026. One email now backs up one account, and every surface names the account in use.",
    links: [{ label: "Write-up", href: `${onMain("CHANGELOG.md")}#changed-sponsor-web-extension-one-account-model` }],
  },
  {
    date: "9 Oct 2026",
    title: "A lost reply left a practice claim waiting",
    body:
      "A claim's transaction landed on the ledger, but the reply to the browser was lost, so the claim screen kept waiting (practice network). Since that day the app also asks the ledger whether the transaction landed, and never sends it twice.",
    links: [{ label: "Write-up", href: `${onMain("CHANGELOG.md")}#2026-10-09-sponsor-and-web-fixes-live-on-the-web-and-both-workers` }],
  },
  {
    date: "3 Oct 2026",
    title: "A critical Next.js flaw in the image renderer our link previews use",
    body:
      "GHSA-vcvr-r3jv-pc5j, published 30 Sep 2026, allowed remote code execution through Next.js's image renderer (next/og), which draws our link preview images. We moved from Next.js 16.3.3 to 16.3.8 on 3 Oct 2026.",
    links: [
      { label: "Advisory", href: "https://github.com/advisories/GHSA-vcvr-r3jv-pc5j" },
      { label: "The change (33bb940)", href: commitUrl("33bb940467ace3b55e8d6e38c6294b868d90d511") },
    ],
  },
  {
    date: "6 Sep 2026",
    title: "Near miss: contract storage nobody was renewing",
    body:
      "Nobody had extended the contracts' storage since they were deployed, and the practice contract and its code had about six days left. Both were extended that day and the real-money contract on 9 Sep 2026; the watchdog now warns when less than 21 days remain.",
    links: [{ label: "Write-up", href: `${onMain("ops/RUNBOOK_STATE_EXPIRY.md")}#what-was-found-on-2026-09-06` }],
  },
  {
    date: "6 Sep 2026",
    title: "The watchdog counted the service's capacity wrong",
    body:
      "It counted two reserve entries per new account instead of three, so it showed room for 33 more people against a warning floor of 25 and stayed quiet while the ledger said 22. Fixed on 7 Sep 2026; the service's balance was topped up on 9 Sep.",
    links: [{ label: "Write-up", href: atPin("apps/sponsor/src/lib/watchdog.ts", "L482-L499") }],
  },
  {
    date: "24 Aug 2026",
    title: "28.5 XLM of our own operating money stranded",
    body:
      "Two of our scripts created accounts on the real network without saving their keys first: 16.5 XLM went into channel accounts and 12 XLM into the reserves of eight test accounts, and without the keys none of it can be recovered. No user money was involved. Both scripts now write the keys down before spending anything.",
    links: [
      { label: "Write-up 1", href: atPin("apps/sponsor/src/cli/provision-channels.ts", "L105-L113") },
      { label: "Write-up 2", href: atPin("apps/sponsor/src/cli/concurrency-check.ts", "L81-L90") },
    ],
  },
];

/** Where a claim may land on Base today, in words. The switch is lib/base-landing.ts's own. */
function baseLandingWords(): string {
  const real = baseLandingEnabled({ isMainnet: true });
  const practice = baseLandingEnabled({ isMainnet: false });
  if (real && practice) return "practice and real money";
  if (real) return "real money only";
  return practice ? "practice money only for now" : "switched off today";
}

/** The pilot's caps in words: the real-money service's own numbers when it reports them, else the published ones. */
function capsWords(reads: Array<NetworkSafety | null>): { words: string; live: boolean } {
  const s = reads.find((r) => r?.net.mainnet) ?? null;
  const c = s?.health.ok ? s.health.value.counters : null;
  if (!s || !c || c.maxDropUsdc === null || c.maxDaySenderUsdc === null || c.maxDayUsdc === null) return { words: pilotCaps(), live: false };
  const m = (dec: string) => moneyDec(s, dec);
  return {
    words: `${m(c.maxDropUsdc)} a link and up to ${m(c.maxDaySenderUsdc)} a day from you (${m(c.maxDayUsdc)} a day across the whole pilot)`,
    live: true,
  };
}

function StatedPlainly({ nets, reads }: { nets: SafetyNet[]; reads: Array<NetworkSafety | null> }) {
  const issuer =
    reads.find((r) => r?.net.mainnet && r.issuer.ok)?.issuer ?? reads.find((r) => r?.issuer.ok)?.issuer ?? null;
  const issuerNet = reads.find((r) => r?.issuer === issuer)?.net ?? null;
  const caps = capsWords(reads);
  return (
    <section className="sf-plain" id="stated-plainly" aria-labelledby="stated-plainly-h">
      <div className="ed-prose sf-prose">
        <h2 id="stated-plainly-h">Stated plainly</h2>
        <p>What no ledger can show, written down so nobody has to infer it.</p>

        <h3>No outside audit yet</h3>
        <p className="sf-callout">
          <strong>{REAL_MONEY_WARNING}</strong>
        </p>
        <p>
          We test the contract ourselves with free tools: unit and property tests, a fuzzer, static analysis and mutation
          testing. That is a self-assessment, not an audit, and we do not call the contract audited. An outside review is planned
          through the Stellar audit support program, which first needs a Stellar Community Fund award. Until then, real money
          stays a small, hand-approved, capped pilot.
        </p>

        <h3>Known limits</h3>
        <ul>
          <li>
            <strong>Real money is a hand-approved pilot.</strong> Every account is admitted by hand, and the pilot caps what you
            send at {caps.words}. {caps.live
              ? "These are the service's own numbers, read live."
              : "The day total is read live above; the per-link cap is not reported by the service, so it is stated here."}
          </li>
          <li>
            <strong>A link works like cash.</strong> Anyone who has the whole link can claim the money, so share it only with the
            person it is for. If nobody claims it, it goes back to the sender by itself once it expires.
          </li>
          <li>
            <strong>A request link names the account to pay, and anyone can write one.</strong> The app refuses an account that
            only starts and ends like one this browser knows: one of its own accounts, an account it paid, or the address it
            last sent money out to. It also says when this browser has not paid an account before. Such copies are real: on the
            public network, tiny payments from them arrived ten seconds after each of our own transfers on 20 Dec 2026. Of two
            such accounts, the app treats the one opened later as the copy, and this browser refuses it from then on. When the
            ledger cannot say which was opened first, it refuses both. It does not pay a request&apos;s account directly until
            that account is open. That cannot protect an account whose address was shared before it was opened: a copy can then
            be opened first, and the app takes it for the original and the real one for the copy. A real account that was closed
            and opened again can look newer than a copy, and is then refused too; a money link still pays that person. The app
            cannot tell a stranger&apos;s honest new account from a scammer&apos;s, and another browser or a restored account has
            no record of who it paid, so check a new account with the person first.
          </li>
          <li>
            <strong>The owner can install new code.</strong> Whether that needs notice depends on the version running; the
            &quot;How much notice a change needs&quot; line above says which applies right now.
          </li>
          <li>
            <strong>One person holds all of the owner&apos;s keys today.</strong> Needing two of three keys protects against one
            lost or stolen key, not against the person who holds all three. Moving keys to separate people and devices is the
            next step.
          </li>
          <li>
            <strong>The fee service can ask for a signature at any time.</strong> Its key sits in a separate key service
            that never hands it out (the &quot;What kind of key signs&quot; line above says which kind signs today). That
            key pays fees and opens accounts; it is never a signer on anyone&apos;s account and cannot move money held
            for a link. Whoever took over the fee service could spend the money it keeps for fees, until its access
            to the key service is switched off. The key it used before is out of the service since 22 Dec 2026; it stays a
            second signer of the service&apos;s own account, as our way back, until we remove it (planned for 29 Dec 2026).
          </li>
          <li>
            <strong>Your key lives in the browser your account was opened in.</strong> A backup brings it back on another
            phone, through this site. There is no way yet to carry it into another app, so if this site went away the money
            would stay on the ledger and your key would be hard to reach.
          </li>
          <li>
            <strong>A pause stops new links only.</strong> Claims and returns of existing links cannot be paused, by design, so
            money can always leave the escrow.
          </li>
          <li>
            <strong>Money sent to an address on Base cannot be called back.</strong> A person who claims a link may choose to
            receive it there ({baseLandingWords()}). The screen checks the shape of the address, not whose it is.
          </li>
          <li>
            <strong>If the watchdog itself stops,</strong> two separate checks notice after about three hours without a complete
            run. One is on a machine of its own, looks every fifteen minutes and can alert us since 20 Dec 2026. The other is on
            GitHub, which runs it only a few times a day.
          </li>
          <li>
            <strong>The fee service pays at most 2 XLM for one new link or one claim,</strong> and 0.5 XLM to send one link
            home. The network sets the price of storing a link and raises it steeply once all stored data together passes a
            level it has set: on 22 Dec 2026 the practice network asked 12.3 XLM for one new link, until that level was raised
            the same evening. While the price is above our limit, new links, claims and returns through Lumenia wait; no money
            moves, and money already in links stays in the escrow.
          </li>
        </ul>

        <h3>Outside services we depend on</h3>
        <ul className="sf-deps">
          <li>
            <strong>The Stellar network</strong> records every account, link and payment.{" "}
            <em>If it stalls:</em> nothing can be sent, claimed or returned until it resumes; what is recorded stays recorded.
          </li>
          <li>
            <strong>Public RPC and Horizon servers</strong> are how the app and this page read the network and send to it:{" "}
            {nets.map((n, i) => (
              <span key={n.id}>
                {i > 0 ? "; " : ""}
                {n.mainnet ? "real money" : "practice"} uses <ServerWithSecond url={n.rpcUrl} /> and{" "}
                <ServerWithSecond url={n.horizonUrl} />
              </span>
            ))}
            . <em>If one fails:</em> where a second server is named, a read that gets no answer is asked again there by
            itself, and the first server is tried again a minute later. A second server is believed about what it shows,
            never about what it does not: an account or payment it cannot find is asked of the first server before
            anything is called missing, and the list of an account&apos;s past operations is read from the first server
            only, because a second server may keep a shorter history. A payment goes to the second server only when the
            first one refused it before doing anything; a payment that may already have reached the network is never sent
            again, it is looked up on the network instead. If every server for a network fails, balances cannot be read
            and claims cannot be sent until one answers; this page then says a value could not be read.
          </li>
          <li>
            <strong>Circle</strong> issues the USDC that links carry.{" "}
            {issuer && issuer.ok ? (
              <>
                Read live from its issuing account on the {issuerNet?.mainnet ? "public" : "test"} network: Circle{" "}
                <strong>{issuer.value.canFreeze ? "can" : "cannot"} freeze</strong> any USDC balance, the escrow&apos;s included,
                and <strong>{issuer.value.canClawBack ? "can" : "cannot"} claw it back</strong>.{" "}
              </>
            ) : (
              <>Its issuing account&apos;s flags could not be read just now. </>
            )}
            <em>If Circle froze the escrow&apos;s USDC:</em> no link in it could be claimed or returned until the freeze was lifted.
            The &quot;Frozen&quot; value in each limits line above shows whether that is the case.
          </li>
          <li>
            <strong>Circle&apos;s cross-chain transfer service (CCTP)</strong> carries USDC between Base and Stellar: in, for
            adding money from Base (practice money only for now), and out, for a claim that lands at an address on Base (
            {baseLandingWords()}). <em>If it stops:</em> both ways stop, and money already on its way waits at Circle until the
            service is back. Links and claims on Stellar are not affected.
          </li>
          <li>
            <strong>Base</strong> is where such a claim lands. The last step there is sent by Circle, or by the fee service,
            which tries again every fifteen minutes. <em>If Base or its servers do not answer:</em> the money waits. Anyone can
            send that last step with Circle&apos;s public record of the transfer, and the money can only go to the address the
            person chose.
          </li>
          <li>
            <strong>Cloudflare Workers</strong> runs the fee service. <em>If it is down:</em> new links cannot be made and claims
            through Lumenia stop; money already in links stays in the escrow until it is back.
          </li>
          <li>
            <strong>AWS Key Management Service</strong> holds the fee service&apos;s key and makes every signature with it.{" "}
            <em>If it is down:</em> the fee service cannot sign, so new links, claims and returns through Lumenia wait; money
            already in links stays in the escrow until it is back.
          </li>
          <li>
            <strong>Upstash</strong> keeps the fee service&apos;s counters: today&apos;s caps and budgets, and the stored halt
            switch. <em>If it is down:</em> the real-money service stops accepting new links rather than letting one through
            unchecked, and the practice service falls back to softer limits.
          </li>
          <li>
            <strong>Vercel</strong> hosts this website and the app. <em>If it is down:</em> the site and the app do not load;
            money already in links stays in the escrow, and the links work again when it is back.
          </li>
          <li>
            <strong>Resend</strong> sends email: backup codes and the operator&apos;s alerts. <em>If it fails:</em> those emails
            do not arrive. Money is not affected, but an alert could be missed, which is why the watchdog can also halt payments
            on its own.
          </li>
          <li>
            <strong>GitHub</strong> holds the source code, builds the releases, publishes their hashes and runs the watchdog&apos;s
            heartbeat check. <em>If it is down:</em> nothing about money changes; builds and that check wait.
          </li>
          <li>
            <strong>stellar.expert</strong>, an independent explorer, is linked from the exact values so anyone can check them.
            Nothing on this page is read from it.
          </li>
        </ul>

        <h3 id="incidents">Past incidents</h3>
        <p>Every one below is real and dated, with the public write-up it links to. None of them is known to have cost a user any money.</p>
        <ol className="sf-incidents">
          {INCIDENTS.map((x) => (
            <li key={`${x.date}-${x.title}`}>
              <p className="sf-inc-date">{x.date}</p>
              <p className="sf-inc-t">{x.title}</p>
              <p>{x.body}</p>
              <p className="sf-inc-links">
                {x.links.map((l) => (
                  <Ext key={l.href} href={l.href}>
                    {l.label}
                  </Ext>
                ))}
              </p>
            </li>
          ))}
        </ol>

        <h3 id="report">Report a vulnerability</h3>
        <div className="sf-report">
          <div className="sf-report-text">
            <p>
              Please tell us privately. The best way is GitHub&apos;s private reporting on our repository:{" "}
              <Ext href={REPORT_URL}>Report a vulnerability</Ext>. If you cannot use it, email{" "}
              <a href={`mailto:${SECURITY_EMAIL}?subject=SECURITY`}>{SECURITY_EMAIL}</a> with SECURITY in the subject.
            </p>
            <ul>
              <li>Please do not open a public issue for a vulnerability.</li>
              <li>
                Reproduce it on the practice network, which runs the same code. Never test against real money or accounts that are
                not yours; if a finding only shows on real money, describe it and we will reproduce it ourselves.
              </li>
              <li>
                We aim to acknowledge a report within 3 business days and to send a first assessment within 10. For anything that
                touches real money, we halt the pilot while we work on it.
              </li>
              <li>There is no paid bounty yet. We credit reporters in the fix notes unless they ask us not to.</li>
            </ul>
            <p>
              The full policy, with what is in scope, is in <Ext href={onMain("SECURITY.md")}>SECURITY.md</Ext>.
            </p>
          </div>
          <div className="sf-report-figure">
            <Mascot pose="messenger" size="sm" />
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------ the page ------------------------------------ */

export default async function SafetyPage() {
  const nets = safetyNetworks();
  const reads = await Promise.all(nets.map((n) => readNetworkSafety(n).catch(() => null)));
  const readAt = reads.find((r) => r)?.readAt ?? new Date().toISOString();
  return (
    <div className="pg sf">
      <header className="pg-hero pg-glow sf-hero">
        <div className="pg-hero-inner">
          <p className="pg-eyebrow">
            <span className="pg-dot" aria-hidden="true" />
            Safety, read live
          </p>
          <h1 className="pg-h1">Who can change what, and what could go wrong.</h1>
          <p className="pg-lead">
            Money sent with a Lumenia link waits in a contract on the Stellar network until it is claimed or goes back. This page
            reads that contract, and the service that pays its fees, as they stand now. Each line says in plain words what a
            value means, with the exact value underneath so you can check it yourself.
          </p>
          <p className="sf-hero-meta">
            Read {momentWords(isoAt(readAt))}. <ReadAgain readAt={readAt} /> The same values as JSON:{" "}
            <a href={DATA_PATH}>{DATA_PATH}</a>.
          </p>
          <nav className="sf-jump" aria-label="On this page">
            {nets.map((n) => (
              <a key={n.id} href={`#${n.anchor}`}>
                {n.mainnet ? "Real money" : "Practice money"}
              </a>
            ))}
            <a href="#stated-plainly">Stated plainly</a>
            <a href="#incidents">Past incidents</a>
            <a href="#report">Report a vulnerability</a>
            <a href={FEED_PATH}>Feed</a>
            <a href={DATA_PATH}>JSON</a>
          </nav>
        </div>
      </header>

      <div className="sf-body">
        <div className="sf-inner">
          {nets.map((net, i) => {
            const s = reads[i];
            return s ? (
              <NetworkSection key={net.id} s={s} />
            ) : (
              <section key={net.id} className="sf-net" id={net.anchor}>
                <h2 className="sf-net-t">{net.mainnet ? "Real money" : "Practice money"}</h2>
                <p className="sf-net-sub">Nothing about this network could be read just now. The page tries again at the next read.</p>
              </section>
            );
          })}
          <StatedPlainly nets={nets} reads={reads} />
        </div>
      </div>

      <Footer />
    </div>
  );
}
