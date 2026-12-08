import { useEffect, useRef, useState } from "react";
import type { GiftClaimFilter, GiftClaimOrder } from "@sky-club/common";
import { getAppToken, RequestError } from "@sky-club/common/web-auth";
import { employeeRequest } from "#/service/request";

type Batch = { items: GiftClaimOrder[]; nextCursor: string | null };
type Feed = Batch & { filter: GiftClaimFilter; attempt: number; batches: number };

function readBatch(filter: GiftClaimFilter, signal: AbortSignal, after?: string) {
  const query = new URLSearchParams({ filter, limit: "25", ...(after ? { after } : {}) });
  return employeeRequest<Batch>(`club/gift-claims?${query}`, "GET", undefined, signal);
}

function errorMessage(error: unknown) {
  return error instanceof RequestError ? error.message : "请求失败，请检查网络连接后重试";
}

export function useGiftClaimFeed(enabled: boolean, filter: GiftClaimFilter, token: string, attempt: number) {
  const [feed, setFeed] = useState<Feed>();
  const [failure, setFailure] = useState<{ filter: GiftClaimFilter; attempt: number; message: string; more: boolean }>();
  const [loadingMore, setLoadingMore] = useState(false);
  const saved = useRef<Feed>(undefined);
  const request = useRef<AbortController>(undefined);
  const current = enabled && feed?.filter === filter ? feed : undefined;
  const error = enabled && failure?.filter === filter && failure.attempt === attempt ? failure : undefined;
  const loading = enabled && current?.attempt !== attempt && !error;

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const batchCount = saved.current?.filter === filter ? saved.current.batches : 1;
    setFailure(undefined);
    setLoadingMore(false);
    async function reload() {
      const items = new Map<string, GiftClaimOrder>();
      let nextCursor: string | null = null;
      let batches = 0;
      // Revalidate loaded rows in order, so live updates can remove or move orders without jumping back to page one.
      do {
        const batch = await readBatch(filter, controller.signal, nextCursor ?? undefined);
        batch.items.forEach(order => items.set(order.id, order));
        batches++;
        nextCursor = batch.nextCursor === nextCursor ? null : batch.nextCursor;
      } while (nextCursor && batches < batchCount);
      if (!controller.signal.aborted && getAppToken("employee") === token) {
        const next = { filter, attempt, batches, items: [...items.values()], nextCursor };
        saved.current = next;
        setFeed(next);
      }
    }
    void reload().catch(error => {
      if (!controller.signal.aborted && getAppToken("employee") === token)
        setFailure({ filter, attempt, message: errorMessage(error), more: false });
    });
    return () => {
      controller.abort();
      request.current?.abort();
      request.current = undefined;
    };
  }, [enabled, filter, token, attempt]);

  async function loadMore() {
    const after = current?.nextCursor;
    if (!current || current.attempt !== attempt || !after || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoadingMore(true);
    setFailure(undefined);
    try {
      const batch = await readBatch(filter, controller.signal, after);
      if (controller.signal.aborted || getAppToken("employee") !== token) return;
      const items = new Map([...current.items, ...batch.items].map(order => [order.id, order]));
      const next = { ...current, batches: current.batches + 1, items: [...items.values()], nextCursor: batch.nextCursor === after ? null : batch.nextCursor };
      saved.current = next;
      setFeed(next);
    } catch (error) {
      if (!controller.signal.aborted && getAppToken("employee") === token)
        setFailure({ filter, attempt, message: errorMessage(error), more: true });
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setLoadingMore(false);
      }
    }
  }

  return { page: current, loading, error: error && !error.more ? error.message : undefined,
    moreError: error?.more ? error.message : undefined, loadingMore, loadMore };
}
