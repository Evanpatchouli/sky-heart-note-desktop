import { useEffect, useState } from "react";

type Loader<T> = (signal: AbortSignal) => Promise<T>;

export function useDashboardResource<T>(load: Loader<T>) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    load: Loader<T>; revision: number; data?: T; error?: string;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    let inFlight = false;
    let lastRead = 0;
    async function poll() {
      if (inFlight || document.hidden) return;
      window.clearTimeout(timer);
      inFlight = true;
      try {
        const data = await load(controller.signal);
        if (!controller.signal.aborted) setResult({ load, revision, data });
      } catch (reason) {
        if (!controller.signal.aborted) {
          const error = reason && typeof reason === "object" && "message" in reason && typeof reason.message === "string"
            ? reason.message : "数据加载失败";
          setResult({ load, revision, error });
        }
      } finally {
        lastRead = Date.now();
        inFlight = false;
        if (!controller.signal.aborted) timer = window.setTimeout(() => void poll(), 30_000);
      }
    }
    const resume = () => {
      if (!document.hidden && Date.now() - lastRead > 1000) void poll();
    };
    void poll();
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [load, revision]);
  const current = result?.load === load && result.revision === revision ? result : undefined;
  return { data: current?.data, error: current?.error, loading: !current, refresh: () => setRevision(n => n + 1) };
}
