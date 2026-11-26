import { useState } from "react";
import { Input, Table, type TableProps } from "antd";
import { ListFilterBar } from "@sky-club/common/list-filters";
import { DEFAULT_PAGE_SIZE, lastPage, ListPagination } from "@sky-club/common/pagination";

type Props<Row extends object> = Omit<TableProps<Row>, "dataSource" | "pagination"> & {
  dataSource: readonly Row[];
  filterLabel: string;
  searchText: (row: Row) => string;
  listLabel: string;
  onRefresh: () => void;
  refreshing?: boolean;
};

type TableFilters = { query: string };

/** Detail views already have all rows of the authorized order. */
export function FilterableTable<Row extends object>({ dataSource, filterLabel, searchText, listLabel, onRefresh, refreshing, ...table }: Props<Row>) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const keyword = query.trim().toLowerCase();
  const rows = keyword ? dataSource.filter(row => searchText(row).toLowerCase().includes(keyword)) : dataSource;
  const current = Math.min(page, lastPage(rows.length, pageSize));
  const start = (current - 1) * pageSize;
  return <section aria-label={listLabel} style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
    <ListFilterBar<TableFilters> label={`${listLabel}筛选`} values={{ query }} defaults={{ query: "" }}
      fields={[{ name: "query", label: "关键词", width: 222, control: <Input allowClear aria-label={filterLabel} placeholder={filterLabel} /> }]}
      onSearch={({ query }) => { setQuery(query.trim()); setPage(1); }}
      onClear={() => { setQuery(""); setPage(1); }} onRefresh={onRefresh} refreshing={refreshing} />
    <Table<Row> {...table} pagination={false} dataSource={rows.slice(start, start + pageSize)} />
    <ListPagination page={current} pageSize={pageSize} total={rows.length} label={listLabel + "分页"}
      onChange={(next, size) => { setPage(next); setPageSize(size); }} />
  </section>;
}
