/**
 * The second the ledger that carried a transaction closed, as an RPC `getTransaction` answer names
 * it, or undefined when it names none.
 *
 * The RPC sends `createdAt` as a string of digits ("1797234072"), and the SDK hands that string on
 * under a type that says `number`. Read as the type says, the time is never there and whoever reads
 * it falls back to its own clock, a few seconds off the ledger's. So both forms are read, and
 * anything else is no time at all.
 */
export function closeSecondOf(answer: unknown): number | undefined {
  const raw = (answer as { createdAt?: unknown } | null | undefined)?.createdAt;
  const at = typeof raw === "string" && /^\d{1,15}$/.test(raw) ? Number(raw) : raw;
  return typeof at === "number" && Number.isSafeInteger(at) && at > 0 ? at : undefined;
}
