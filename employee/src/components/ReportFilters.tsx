import { Input, Select } from "antd";
import { ListFilterBar } from "@sky-club/common/list-filters";

export type ReportFilterValues = { businessDate?: string; kind?: "daily" | "supplement" | "correction" };

const types = [
  { value: "daily", label: "日报" },
  { value: "supplement", label: "补报" },
  { value: "correction", label: "更正" },
];

export default function ReportFilters({ label, values, through, onSearch, onRefresh, refreshing }: {
  label: string;
  values: ReportFilterValues;
  through?: string;
  onSearch: (values: ReportFilterValues) => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  return <ListFilterBar<ReportFilterValues> label={label} values={values} fields={[
    { name: "businessDate", label: "业务日", width: 148, control: <Input type="date" min="0001-01-01" max={through ?? "9999-12-31"} />,
      rules: [{ validator: (_, date?: string) => through && date && date > through
        ? Promise.reject(new Error("业务日不能晚于核对截止日")) : Promise.resolve() }] },
    { name: "kind", label: "日报类型", width: 124, control: <Select allowClear placeholder="全部类型" options={types} /> },
  ]} onSearch={onSearch} onClear={() => onSearch({})} onRefresh={onRefresh} refreshing={refreshing} />;
}

export function reportHistoryQuery(page: number, pageSize: number, { businessDate, kind }: ReportFilterValues, through?: string) {
  return new URLSearchParams({
    page: String(page), pageSize: String(pageSize),
    ...(businessDate ? { businessDate } : {}),
    ...(kind ? { kind } : {}),
    ...(through ? { through } : {}),
  });
}
