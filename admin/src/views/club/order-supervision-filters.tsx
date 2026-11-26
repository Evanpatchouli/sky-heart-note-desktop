import { useId, useState } from "react";
import { Button, Col, Flex, Form, Input, Row, Select, Tag } from "antd";
import type { DashboardOrderStatus, DashboardSource, OrderSupervisionQuery } from "@sky-club/common";

type TextField = {
  name: "orderId" | "recipientGameAccount" | "customerName" | "customerUserId" | "dispatcherNickname" | "dispatcherUserId";
  label: string;
  placeholder: string;
  maxLength: number;
  pattern?: RegExp;
  message?: string;
};

const idPattern = /^[a-z0-9]{4}$/i;
const idField = { placeholder: "四位字母或数字", maxLength: 4, pattern: idPattern, message: "请输入四位字母或数字" };
const advancedFields: TextField[] = [
  { name: "customerName", label: "老板昵称", placeholder: "输入订单显示的称呼", maxLength: 120 },
  { name: "customerUserId", label: "老板 ID", ...idField },
  { name: "dispatcherNickname", label: "派单人昵称", placeholder: "输入部分昵称", maxLength: 120 },
  { name: "dispatcherUserId", label: "派单人 ID", ...idField },
];
const orderIdField: TextField = {
  name: "orderId", label: "订单号", placeholder: "完整订单号或前缀", maxLength: 24,
  pattern: /^[a-f0-9]{1,24}$/i, message: "请输入完整订单号或十六进制前缀",
};
const accountField: TextField = { name: "recipientGameAccount", label: "收心游戏号", placeholder: "输入部分游戏号", maxLength: 120 };
const itemStyle = { marginBottom: 12 };

function OrderFilterInput({ field }: { field: TextField }) {
  return <Col xs={24} sm={12} xl={6}>
    <Form.Item name={field.name} label={field.label} style={itemStyle} rules={[{
      transform: (value?: string) => value?.trim(),
      pattern: field.pattern,
      max: field.maxLength,
      message: field.message ?? `最多输入 ${field.maxLength} 个字符`,
    }]}>
      <Input allowClear maxLength={field.maxLength} placeholder={field.placeholder} />
    </Form.Item>
  </Col>;
}

export default function OrderSupervisionFilters({ values, sourceOptions, statusOptions, onApply, onReset }: {
  values: OrderSupervisionQuery;
  sourceOptions: { value: DashboardSource; label: string }[];
  statusOptions: { value: DashboardOrderStatus; label: string }[];
  onApply: (values: OrderSupervisionQuery) => void;
  onReset: () => void;
}) {
  const advancedId = useId();
  const [form] = Form.useForm<OrderSupervisionQuery>();
  const activeAdvancedFields = advancedFields.filter(({ name }) => values[name]);
  const [expanded, setExpanded] = useState(activeAdvancedFields.length > 0);

  return <Form name="orderSupervision" form={form} layout="vertical" initialValues={values} onFinish={onApply}
    onFinishFailed={({ errorFields }) => {
      if (errorFields.some(({ name }) => advancedFields.some(field => field.name === name[0]))) setExpanded(true);
    }}>
    <Row gutter={12}>
      <OrderFilterInput field={orderIdField} />
      <OrderFilterInput field={accountField} />
      <Col xs={24} sm={12} xl={6}>
        <Form.Item name="source" label="来源" style={itemStyle}>
          <Select allowClear placeholder="全部来源" options={sourceOptions} />
        </Form.Item>
      </Col>
      <Col xs={24} sm={12} xl={6}>
        <Form.Item name="status" label="当前状态" style={itemStyle}>
          <Select allowClear placeholder="全部状态" options={statusOptions} />
        </Form.Item>
      </Col>
    </Row>
    <div id={advancedId} hidden={!expanded}>
      <Row gutter={12}>
        {advancedFields.map(field => <OrderFilterInput key={field.name} field={field} />)}
      </Row>
    </div>
    <Flex gap="small" wrap>
      <Button htmlType="submit" type="primary" autoInsertSpace={false}>筛选</Button>
      <Button autoInsertSpace={false} onClick={() => { form.resetFields(); onReset(); }}>重置</Button>
      <Button aria-controls={advancedId} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        {expanded ? "收起更多筛选" : activeAdvancedFields.length ? `更多筛选（${activeAdvancedFields.length}）` : "更多筛选"}
      </Button>
    </Flex>
    {!expanded && activeAdvancedFields.length ? <Flex wrap gap="small" style={{ marginTop: 8 }}>
      {activeAdvancedFields.map(({ name, label }) => <Tag key={name} style={{ maxWidth: "100%", whiteSpace: "normal", overflowWrap: "anywhere" }}>
        {label} {values[name]}
      </Tag>)}
    </Flex> : null}
  </Form>;
}
