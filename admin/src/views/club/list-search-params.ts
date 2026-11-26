import { useCallback, useEffect } from "react";
import { useSearchParams } from "react-router";
import { DEFAULT_PAGE_SIZE, lastPage, parsePage, parsePageSize } from "@sky-club/common/pagination";

type SearchValues = Record<string, string | undefined>;

export function useListSearchParams(pageKey = "page", sizeKey = "pageSize", cursorKey?: string) {
  const [params, setParams] = useSearchParams();
  const page = parsePage(params.get(pageKey));
  const pageSize = parsePageSize(params.get(sizeKey));
  const update = useCallback((values: SearchValues, replace = false) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) next.delete(key);
      else next.set(key, value);
    }
    if (next.toString() !== params.toString()) setParams(next, { replace });
  }, [params, setParams]);
  const changePage = useCallback((nextPage: number, nextSize: number, replace = false) => {
    update({
      ...(cursorKey ? { [cursorKey]: undefined } : {}),
      [pageKey]: nextPage === 1 ? undefined : String(nextPage),
      [sizeKey]: nextSize === DEFAULT_PAGE_SIZE ? undefined : String(nextSize),
    }, replace);
  }, [pageKey, sizeKey, cursorKey, update]);

  return { params, page, pageSize, update, changePage };
}

export function usePageCorrection(page: number, size: number, total: number | undefined, changePage: (page: number, size: number, replace: boolean) => void) {
  useEffect(() => {
    if (total === undefined) return;
    const availablePage = lastPage(total, size);
    if (page > availablePage) changePage(availablePage, size, true);
  }, [page, size, total, changePage]);
}
