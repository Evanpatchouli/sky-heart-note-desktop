import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactElement } from "react";
import { Badge, Button, ConfigProvider, Form, Popover, Tooltip, theme, type FormItemProps } from "antd";
import { ClearOutlined, DownOutlined, ReloadOutlined, SearchOutlined, UpOutlined } from "@ant-design/icons";
import "./list-filters.css";

export type ListFilterField<T extends object> = {
  name: Extract<keyof T, string>;
  label: string;
  control: ReactElement;
  width?: number;
  advanced?: boolean;
  rules?: FormItemProps["rules"];
  isActive?: (value: unknown) => boolean;
};

type Props<T extends object> = {
  label: string;
  fields: ListFilterField<T>[];
  values: T;
  defaults?: Partial<T>;
  onSearch: (values: T) => void;
  onClear: () => void;
  onRefresh: () => void;
  refreshing?: boolean;
  refreshDisabled?: boolean;
};

const fieldGap = 10;
const buttonGap = 6;
const rowGap = 12;
const widthOf = (field: { width?: number }) => field.width ?? 160;

function visibleFields<T extends object>(fields: ListFilterField<T>[], width: number, buttonSize: number) {
  const primary = fields.filter(field => !field.advanced);
  const fieldsWidth = primary.reduce((sum, field, i) => sum + widthOf(field) + (i ? fieldGap : 0), 0);
  if (width === 0 || (primary.length === fields.length && fieldsWidth + rowGap + 3 * buttonSize + 2 * buttonGap <= width)) {
    return primary;
  }
  const available = width - rowGap - 4 * buttonSize - 3 * buttonGap;
  const visible: ListFilterField<T>[] = [];
  let used = 0;
  for (const field of primary) {
    const next = used + (visible.length ? fieldGap : 0) + widthOf(field);
    if (next > available && (visible.length > 0 || available < 76)) break;
    visible.push(field);
    used = next;
  }
  return visible;
}

function hasValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasValue);
  if (typeof value === "string") return value.trim().length > 0;
  return value !== null && value !== undefined;
}

// A native dialog owns its top layer. Ant dropdowns inside the floating filters
// belong to the panel so that interacting with them is an inside click.
function popupContainer(trigger?: HTMLElement): HTMLElement {
  return trigger?.closest<HTMLElement>(".sky-list-filter-popup, dialog[open]") ?? document.body;
}

// Keeps overflow fields registered (including validation) without opening an Ant portal.
function RegisteredValue() { return null; }

export function ListFilterBar<T extends object>(props: Props<T>) {
  // Back/forward and deep links restore the applied values. A refresh with the
  // same filters leaves the in-progress edits and keyboard focus intact.
  const key = JSON.stringify(props.fields.map(({ name }) => [name, props.values[name] ?? null]));
  return <FilterForm<T> key={key} {...props} />;
}

function FilterForm<T extends object>({ label, fields, values, defaults, onSearch, onClear, onRefresh, refreshing, refreshDisabled }: Props<T>) {
  const { token } = theme.useToken();
  const { componentSize } = ConfigProvider.useConfig();
  const buttonSize = componentSize === "small" ? token.controlHeightSM : componentSize === "large" ? token.controlHeightLG : token.controlHeight;
  const [form] = Form.useForm<T>();
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useState(0);
  const [panelHeight, setPanelHeight] = useState<number>();
  const outer = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLFormElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const invalidField = useRef<string | null>(null);
  const id = useId();

  useLayoutEffect(() => {
    const element = outer.current!;
    const measure = () => setWidth(Math.floor(element.getBoundingClientRect().width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const primary = visibleFields(fields, width, buttonSize);
  const more = fields.filter(field => !primary.includes(field));
  const expanded = open && more.length > 0;
  if (open && more.length === 0) setOpen(false);
  const draft = Form.useWatch((store: T) => store, { form, preserve: true }) ?? values;
  const count = more.filter(field => {
    const value = draft[field.name];
    return field.isActive ? field.isActive(value) : hasValue(value) && value !== defaults?.[field.name];
  }).length;

  useLayoutEffect(() => {
    if (!expanded) return;
    const measure = () => {
      const anchor = outer.current;
      if (anchor) setPanelHeight(Math.max(90, window.innerHeight - anchor.getBoundingClientRect().bottom - 38));
    };
    measure();
    document.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      document.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [expanded]);

  useEffect(() => {
    if (!expanded) return;
    const popup = () => panel.current?.closest<HTMLElement>(".sky-list-filter-popup");
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !outer.current?.contains(event.target) && !popup()?.contains(event.target)) {
        setOpen(false);
      }
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      // Selects and calendars get the first Escape while their own popup is visible.
      if ([...popup()?.querySelectorAll<HTMLElement>(".ant-select-dropdown, .ant-picker-dropdown") ?? []]
        .some(node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden")) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      toggle.current?.focus({ preventScroll: true });
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [expanded]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    form.submit();
  };
  // Every declared field is a top-level string key; rc-field-form also models nested paths.
  const namePath = (name: ListFilterField<T>["name"]) => name as NonNullable<FormItemProps<T>["name"]>;
  const renderField = (field: ListFilterField<T>) => (
    <div className="sky-list-filter-field" key={field.name} style={{ width: widthOf(field) }}>
      <Form.Item<T> name={namePath(field.name)} label={field.label} rules={field.rules}>{field.control}</Form.Item>
    </div>
  );
  const clear = () => {
    setOpen(false);
    form.resetFields();
    for (const field of fields) form.setFieldValue(namePath(field.name), defaults?.[field.name]);
    onClear();
  };

  const row = <form className="sky-list-filter-row" aria-label={label} onSubmit={submit} autoComplete="off">
    <div className="sky-list-filter-primary">{primary.map(renderField)}</div>
    <div className="sky-list-filter-actions">
      {more.length > 0 && <Badge count={count} size="small" title={`已设置 ${count} 项扩展筛选`}>
        <Tooltip title={expanded ? "收起更多筛选" : "展开更多筛选"}>
          <Button ref={toggle} htmlType="button" aria-label={expanded ? "收起更多筛选" : "展开更多筛选"}
            aria-description={count ? `已设置 ${count} 项扩展筛选` : undefined}
            aria-controls={id} aria-expanded={expanded} icon={expanded ? <UpOutlined /> : <DownOutlined />}
            onClick={() => setOpen(value => !value)} />
        </Tooltip>
      </Badge>}
      <Tooltip title="搜索"><Button htmlType="submit" type="primary" icon={<SearchOutlined />} aria-label="搜索" /></Tooltip>
      <Tooltip title="清空"><Button htmlType="button" icon={<ClearOutlined />} aria-label="清空" onClick={clear} /></Tooltip>
      <Tooltip title="刷新"><Button htmlType="button" icon={<ReloadOutlined />} aria-label="刷新"
        disabled={refreshDisabled} loading={refreshing} onClick={onRefresh} /></Tooltip>
    </div>
  </form>;

  return <div ref={outer} className="sky-list-filter">
    <ConfigProvider getPopupContainer={popupContainer}>
      <Form<T> form={form} name={`list-filter-${id}`} component={false} layout="vertical" colon={false}
        requiredMark={false} initialValues={{ ...defaults, ...values }}
        onFinish={submitted => { setOpen(false); onSearch(submitted); }}
        onFinishFailed={({ errorFields }) => {
          const invalid = more.find(field => errorFields.some(error => error.name[0] === field.name));
          if (invalid && !expanded) {
            invalidField.current = invalid.name;
            setOpen(true);
          }
        }}>
        {!expanded && more.map(field => <Form.Item<T> key={field.name} noStyle name={namePath(field.name)} rules={field.rules}>
          <RegisteredValue />
        </Form.Item>)}
        {more.length === 0 ? row : <Popover open={expanded} trigger={[]} placement="bottomLeft" arrow={false}
          autoAdjustOverflow={{ adjustX: 1, adjustY: 0 }} destroyOnHidden fresh
          classNames={{ root: "sky-list-filter-popup" }} styles={{ root: { width } }}
          afterOpenChange={visible => {
            if (!visible) return;
            if (invalidField.current) {
              const field = more.find(field => field.name === invalidField.current);
              invalidField.current = null;
              if (field) {
                void form.validateFields([namePath(field.name)]).catch(() => {});
                form.focusField(namePath(field.name));
              }
            } else if (document.activeElement === toggle.current) {
              panel.current?.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled]), [role="combobox"]')?.focus({ preventScroll: true });
            }
          }}
          content={expanded && <form ref={panel} id={id} aria-label={label + "更多条件"} className="sky-list-filter-panel"
            style={{ maxHeight: panelHeight }} onSubmit={submit} autoComplete="off">
            <div className="sky-list-filter-extra">{more.map(renderField)}</div>
            <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
          </form>}>{row}</Popover>}
      </Form>
    </ConfigProvider>
  </div>;
}
