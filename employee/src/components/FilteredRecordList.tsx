import { useState, type ReactNode } from "react";
import { Alert, Empty, Flex, Spin } from "antd";
import { ListFilterBar, type ListFilterField } from "@sky-club/common/list-filters";
import { DEFAULT_PAGE_SIZE, lastPage, ListPagination } from "@sky-club/common/pagination";

type Props<Row, Filters extends object> = {
  label: string;
  fields: ListFilterField<Filters>[];
  defaults: Filters;
  items?: readonly Row[];
  error?: string;
  refresh: () => void;
  empty: string;
  matches: (row: Row, filters: Filters) => boolean;
  renderItem: (row: Row) => ReactNode;
};

export default function FilteredRecordList<Row, Filters extends object>({
  label, fields, defaults, items, error, refresh, empty, matches, renderItem,
}: Props<Row, Filters>) {
  const [applied, setApplied] = useState(defaults);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const rows = items?.filter(row => matches(row, applied)) ?? [];
  const currentPage = Math.min(page, lastPage(rows.length, pageSize));
  if (items && page !== currentPage) setPage(currentPage);

  function apply(values: Filters) {
    setApplied(values);
    setPage(1);
  }

  return <Flex vertical gap="small">
    <ListFilterBar label={`${label}筛选`} fields={fields} values={applied} defaults={defaults}
      onSearch={apply} onClear={() => apply(defaults)} onRefresh={refresh} refreshing={!items && !error} />
    {error ? <Alert type="error" showIcon title={error} /> : !items ? <Spin aria-label={`加载${label}`} />
      : rows.length ? rows.slice((currentPage - 1) * pageSize, currentPage * pageSize).map(renderItem)
        : <Empty description={items.length ? "没有符合条件的记录" : empty} image={Empty.PRESENTED_IMAGE_SIMPLE} />}
    {items && !error ? <ListPagination label={`${label}分页`} page={currentPage} pageSize={pageSize} total={rows.length}
      onChange={(nextPage, size) => { setPage(nextPage); setPageSize(size); }} /> : null}
  </Flex>;
}
