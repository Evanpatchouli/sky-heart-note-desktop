import type { GiftReportPeriod } from "@sky-club/common";

export type GiftDailyBatchEntry = {
  requestId: string;
  shareId: string;
  suborderId?: string;
  accountId: string;
  businessDate: string;
  period: GiftReportPeriod;
};

const idPattern = /^[0-9a-f]{24}$/;
const requestPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const memory = new Map<string, GiftDailyBatchEntry[]>();
const memoryOnly = new Set<string>();

function validEntry(value: unknown): value is GiftDailyBatchEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<GiftDailyBatchEntry>;
  if (typeof entry.requestId !== "string" || !requestPattern.test(entry.requestId) ||
      typeof entry.shareId !== "string" || !idPattern.test(entry.shareId) ||
      (entry.suborderId !== undefined && (typeof entry.suborderId !== "string" || !idPattern.test(entry.suborderId))) ||
      typeof entry.accountId !== "string" || !idPattern.test(entry.accountId) ||
      typeof entry.businessDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(entry.businessDate) ||
      !["normal", "double", "unconfirmed"].includes(entry.period ?? "")) return false;
  const date = new Date(`${entry.businessDate}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === entry.businessDate;
}

export function readGiftDailyBatch(key: string): GiftDailyBatchEntry[] {
  const pending = memory.get(key);
  if (pending) {
    if (!pending.length && memoryOnly.has(key)) {
      try {
        sessionStorage.removeItem(key);
        memory.delete(key);
        memoryOnly.delete(key);
      } catch { /* Keep the empty marker until storage can be cleared. */ }
    }
    return pending;
  }
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (!Array.isArray(saved) || !saved.length || !saved.every(validEntry)) return [];
    if (new Set(saved.map(entry => entry.requestId)).size !== saved.length ||
        new Set(saved.map(entry => `${entry.accountId}:${entry.businessDate}`)).size !== saved.length) return [];
    return saved;
  } catch {
    return [];
  }
}

export function writeGiftDailyBatch(key: string, entries: GiftDailyBatchEntry[]): boolean {
  if (entries.length) memory.set(key, entries);
  else memory.delete(key);
  try {
    if (entries.length) sessionStorage.setItem(key, JSON.stringify(entries));
    else sessionStorage.removeItem(key);
    memoryOnly.delete(key);
    return true;
  } catch {
    if (!entries.length) memory.set(key, []);
    memoryOnly.add(key);
    return false;
  }
}

export function giftDailyBatchIsPersistent(key: string) {
  return !memoryOnly.has(key);
}

export async function processGiftDailyBatch(
  entries: GiftDailyBatchEntry[],
  send: (entry: GiftDailyBatchEntry) => Promise<void>,
  onProgress: (remaining: GiftDailyBatchEntry[]) => void,
  isDefinitiveFailure: (error: unknown) => boolean,
  shouldContinueAfterRejection: (error: unknown) => boolean = () => false,
) {
  let remaining = [...entries];
  let completed = 0;
  const skipped: { entry: GiftDailyBatchEntry; error: unknown }[] = [];
  while (remaining.length) {
    const entry = remaining[0];
    try {
      await send(entry);
    } catch (error) {
      const rejected = isDefinitiveFailure(error);
      if (rejected) {
        remaining = remaining.slice(1);
        onProgress(remaining);
        if (shouldContinueAfterRejection(error)) {
          skipped.push({ entry, error });
          continue;
        }
      }
      return { completed, remaining, skipped, failure: { entry, error, rejected } };
    }
    remaining = remaining.slice(1);
    completed++;
    onProgress(remaining);
  }
  return { completed, remaining, skipped, failure: undefined };
}
