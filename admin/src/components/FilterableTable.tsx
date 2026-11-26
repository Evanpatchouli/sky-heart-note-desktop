import { useState } from "react";
import { Flex, Input, Table, type TableProps } from "antd";
import { SearchOutlined } from "@ant-design/icons";
import { DEFAULT_PAGE_SIZE, lastPage, ListPagination } from "@sky-club/common/pagination";

type Props<Row extends object> = Omit<TableProps<Row>, "dataSource" | "pagination"> & {
  dataSource: readonly Row[];
  filterLabel: string;
  searchText: (row: Row) => string;
  listLabel: string;
};

/** Detail views already have all rows of the authorized order. */
export function FilterableTable<Row extends object>({ dataSource, filterLabel, searchText, listLabel, ...table }: Props<Row>) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const keyword = query.trim().toLowerCase();
  const rows = keyword ? dataSource.filter(row => searchText(row).toLowerCase().includes(keyword)) : dataSource;
  const current = Math.min(page, lastPage(rows.length, pageSize));
  const start = (current - 1) * pageSize;
  return <section aria-label={listLabel} style={{ minWidth: 0 }}>
    <Flex style={{ marginBottom: 8 }}>
      <Input allowClear prefix={<SearchOutlined />} aria-label={filterLabel} placeholder={filterLabel}
        value={query} style={{ maxWidth: 320 }} onChange={event => { setQuery(event.target.value); setPage(1); }} />
    </Flex>
    <Table<Row> {...table} pagination={false} dataSource={rows.slice(start, start + pageSize)} />
    <ListPagination page={current} pageSize={pageSize} total={rows.length} label={listLabel + "分页"}
      onChange={(next, size) => { setPage(next); setPageSize(size); }} />
  </section>;
}
