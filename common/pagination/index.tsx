import type { ReactNode } from "react";
import "./pagination.css";

export const DEFAULT_PAGE_SIZE: number = 10;
export const PAGE_SIZES = [10, 20, 50, 100] as const;

export function parsePage(value: string | null) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647 ? n : 1;
}

export function parsePageSize(value: string | null) {
  return PAGE_SIZES.find(size => size === Number(value)) ?? DEFAULT_PAGE_SIZE;
}

export function lastPage(total: number, pageSize: number) {
  return Math.max(1, Math.ceil(total / pageSize));
}

type ListPaginationProps = {
  page: number;
  pageSize: number;
  total: number;
  onChange: (page: number, pageSize: number) => void;
  label?: string;
  disabled?: boolean;
};

export function ListPagination({ page, pageSize, total, onChange, label = "列表分页", disabled = false }: ListPaginationProps) {
  const last = lastPage(total, pageSize);
  const current = Math.max(1, Math.min(page, last));
  const start = Math.max(1, Math.min(current - 2, last - 4));
  const end = Math.min(last, start + 4);
  const pages = new Set([1, last]);
  for (let n = start; n <= end; n++) pages.add(n);

  const controls: ReactNode[] = [];
  let previous = 0;
  for (const n of [...pages].sort((a, b) => a - b)) {
    if (n > previous + 1) {
      const backward = n <= current;
      const target = backward ? Math.max(1, current - 5) : Math.min(last, current + 5);
      controls.push(<button key={`gap-${n}`} type="button" className="sky-pagination-gap"
        aria-label={`跳至第 ${target} 页`} disabled={disabled}
        onClick={() => onChange(target, pageSize)}>•••</button>);
    }
    controls.push(<button key={n} type="button" aria-label={`第 ${n} 页`}
      className={n !== 1 && n !== last && Math.abs(n - current) > 1 ? "sky-pagination-extra" : undefined}
      aria-current={n === current ? "page" : undefined} disabled={disabled}
      onClick={() => { if (n !== current) onChange(n, pageSize); }}>{n}</button>);
    previous = n;
  }

  return <nav className="sky-list-pagination" aria-label={label}>
    <div className="sky-pagination-controls">
      <div className="sky-pagination-pages">
        <button type="button" aria-label="上一页" disabled={disabled || current === 1}
          onClick={() => onChange(current - 1, pageSize)}><Chevron previous /></button>
        {controls}
        <button type="button" aria-label="下一页" disabled={disabled || current === last}
          onClick={() => onChange(current + 1, pageSize)}><Chevron /></button>
      </div>
      <select aria-label="每页条数" value={pageSize} disabled={disabled}
        onChange={event => onChange(1, Number(event.target.value))}>
        {PAGE_SIZES.map(size => <option key={size} value={size}>{size} 条/页</option>)}
      </select>
    </div>
  </nav>;
}

function Chevron({ previous = false }: { previous?: boolean }) {
  return <span aria-hidden="true" className={`sky-pagination-chevron${previous ? " is-previous" : ""}`} />;
}
