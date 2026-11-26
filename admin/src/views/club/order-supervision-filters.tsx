import { Input, Select } from "antd";
import { settlementBusinessLabels, type DashboardOrderStatus, type DashboardSource, type OrderSupervisionQuery } from "@sky-club/common";
import { ListFilterBar, type ListFilterField } from "@sky-club/common/list-filters";

type TextField = {
  name: "orderId" | "recipientGameAccount" | "customerName" | "customerUserId" | "dispatcherNickname" | "dispatcherUserId";
  label: string;
  placeholder: string;
  maxLength: number;
  width: number;
  advanced?: boolean;
  pattern?: RegExp;
  message?: string;
};

const idField = {
  placeholder: "四位字母或数字", maxLength: 4, width: 132,
  pattern: /^[a-z0-9]{4}$/i, message: "请输入四位字母或数字", advanced: true,
};

function textField({ placeholder, maxLength, pattern, message, ...field }: TextField): ListFilterField<OrderSupervisionQuery> {
  return {
    ...field,
    control: <Input allowClear maxLength={maxLength} placeholder={placeholder} />,
    rules: [{
      transform: (value?: string) => value?.trim(),
      pattern,
      max: maxLength,
      message: message ?? `最多输入 ${maxLength} 个字符`,
    }],
  };
}

const orderIdField = textField({
  name: "orderId", label: "订单号", placeholder: "完整订单号或前缀", maxLength: 24, width: 190,
  pattern: /^[a-f0-9]{1,24}$/i, message: "请输入完整订单号或十六进制前缀",
});
const accountField = textField({ name: "recipientGameAccount", label: "收心游戏号", placeholder: "输入部分游戏号", maxLength: 120, width: 180 });
const businessField: ListFilterField<OrderSupervisionQuery> = {
  name: "businessType", label: "业务板块", width: 130,
  control: <Select allowClear placeholder="全部业务" options={Object.entries(settlementBusinessLabels).map(([value, label]) => ({ value, label }))} />,
};
const advancedFields = [
  textField({ name: "customerName", label: "老板昵称", placeholder: "输入订单显示的称呼", maxLength: 120, width: 180, advanced: true }),
  textField({ name: "customerUserId", label: "老板 ID", ...idField }),
  textField({ name: "dispatcherNickname", label: "派单人昵称", placeholder: "输入部分昵称", maxLength: 120, width: 180, advanced: true }),
  textField({ name: "dispatcherUserId", label: "派单人 ID", ...idField }),
];

export default function OrderSupervisionFilters({ values, sourceOptions, statusOptions, showBusiness, onApply, onReset, onRefresh, refreshing }: {
  values: OrderSupervisionQuery;
  sourceOptions: { value: DashboardSource; label: string }[];
  statusOptions: { value: DashboardOrderStatus; label: string }[];
  showBusiness: boolean;
  onApply: (values: OrderSupervisionQuery) => void;
  onReset: () => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  return <ListFilterBar<OrderSupervisionQuery> label="订单筛选" values={values} fields={[
    ...(showBusiness ? [businessField] : []),
    orderIdField,
    { ...accountField, label: showBusiness ? "游戏账号" : accountField.label },
    { name: "source", label: "来源", width: 132, control: <Select allowClear placeholder="全部来源" options={sourceOptions} /> },
    { name: "status", label: "当前状态", width: 145, control: <Select allowClear placeholder="全部状态" options={statusOptions} /> },
    ...advancedFields,
  ]} onSearch={onApply} onClear={onReset} onRefresh={onRefresh} refreshing={refreshing} />;
}
