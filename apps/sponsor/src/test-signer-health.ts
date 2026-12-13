/** Signer availability (lib/signer-health.ts + KmsSponsorSigner.probe), offline. */
import { Account, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { KmsSponsorSigner, type KmsFetch } from "./lib/kms-signer.js";
import { SIGNER_UNAVAILABLE_BODY, SignerProbe, SignerUnavailableError, isSignerUnavailable } from "./lib/signer-health.js";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (ok) pass += 1;
  else fail += 1;
}

const SPKI = "302a300506032b6570032100";
const spkiOf = (kp: Keypair) => Buffer.concat([Buffer.from(SPKI, "hex"), kp.rawPublicKey()]).toString("base64");

async function main(): Promise<void> {
  console.log("[1] the error");
  const e = new SignerUnavailableError("KMS TrentService.Sign failed: HTTP 400 DisabledException");
  check("it is an Error with the code signer-unavailable", e instanceof Error && e.code === "signer-unavailable" && e.name === "SignerUnavailableError");
  check("recognised directly", isSignerUnavailable(e));
  check("recognised by name and code (another module copy)", isSignerUnavailable({ name: "SignerUnavailableError", code: "signer-unavailable", message: "x" }));
  check("a plain Error is not it", !isSignerUnavailable(new Error("KMS TrentService.Sign failed")));
  check("null is not it", !isSignerUnavailable(null));
  check("the public body names no key, account or provider", !/KMS|AWS|arn|G[A-Z2-7]{55}/.test(SIGNER_UNAVAILABLE_BODY.error) && SIGNER_UNAVAILABLE_BODY.code === "signer-unavailable");

  console.log("[2] the probe cache");
  let t = 0;
  let calls = 0;
  let answer = true;
  const probe = new SignerProbe(async () => (calls++, answer), () => t, 30_000);
  check("the first read probes", (await probe.available()) === true && calls === 1);
  t = 29_999;
  check("inside the TTL the answer is cached", (await probe.available()) === true && calls === 1);
  t = 30_000;
  answer = false;
  check("after the TTL it probes again", (await probe.available()) === false && calls === 2);
  t = 70_000;
  answer = true;
  const [a, b] = await Promise.all([probe.available(), probe.available()]);
  check("two reads at once share one probe", a === true && b === true && calls === 3);
  probe.noteFailure();
  check("a failed signature flips it to unavailable at once, with no probe", (await probe.available()) === false && calls === 3);
  t = 80_000;
  probe.noteSuccess();
  check("a later success flips it back", (await probe.available()) === true && calls === 3);
  const throwing = new SignerProbe(async () => {
    throw new Error("boom");
  });
  check("a probe that throws reads as unavailable", (await throwing.available()) === false);

  console.log("[3] KmsSponsorSigner.probe and its errors");
  const kp = Keypair.random();
  let pubAnswer: () => Record<string, unknown> = () => ({ PublicKey: spkiOf(kp) });
  let signAnswer: () => Record<string, unknown> = () => ({ Signature: Buffer.alloc(64, 1).toString("base64") });
  const kms: KmsFetch = async (target) => (target === "TrentService.GetPublicKey" ? pubAnswer() : signAnswer());
  const signer = await KmsSponsorSigner.create({ keyId: "k", region: "eu-central-1", accessKeyId: "a", secretAccessKey: "s", kmsFetch: kms });
  check("the probe passes when KMS answers with the same key", (await signer.probe()) === true);
  pubAnswer = () => ({ PublicKey: spkiOf(Keypair.random()) });
  check("another key fails the probe", (await signer.probe()) === false);
  pubAnswer = () => {
    throw new SignerUnavailableError("KMS TrentService.GetPublicKey failed: network error");
  };
  check("an unreachable KMS fails the probe, without throwing", (await signer.probe()) === false);
  const tx = new TransactionBuilder(new Account(kp.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: "5" }))
    .setTimeout(30)
    .build();
  signAnswer = () => ({ Signature: Buffer.alloc(10).toString("base64") });
  let err: unknown = null;
  try {
    await signer.sign(tx);
  } catch (x) {
    err = x;
  }
  check("a malformed signature from KMS is signer-unavailable", isSignerUnavailable(err), String(err));

  console.log("[4] the real transport types its failures");
  const real = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ __type: "AccessDeniedException", Message: "User arn:aws:iam::123456789012:user/x is not authorized" }), {
      status: 400,
      headers: { "content-type": "application/x-amz-json-1.1" },
    })) as unknown as typeof fetch;
  let err2: unknown = null;
  try {
    await KmsSponsorSigner.create({ keyId: "arn:aws:kms:eu-central-1:123456789012:key/x", region: "eu-central-1", accessKeyId: "AKIAX", secretAccessKey: "s" });
  } catch (x) {
    err2 = x;
  }
  globalThis.fetch = real;
  check("a KMS error answer at boot is signer-unavailable", isSignerUnavailable(err2), String(err2));
  check("and its message keeps the status and type only", (err2 as Error)?.message === "KMS TrentService.GetPublicKey failed: HTTP 400 AccessDeniedException");

  console.log(fail === 0 ? `\n SIGNER HEALTH TESTS PASS (${pass}/${pass})` : `\n SIGNER HEALTH TESTS: ${fail} FAILED (${pass} passed)`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
