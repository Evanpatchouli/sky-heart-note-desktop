import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { CheckOutlined, FilterOutlined, ReloadOutlined } from "@ant-design/icons";
import { Button, theme } from "antd";
import Popup from "antd-mobile/es/components/popup";
import type { GiftClaimFilter } from "@sky-club/common";
import { giftClaimFilters } from "../gift-claim-board";
import "./phone-claim-filters.css";

export default function PhoneClaimFilters({ value, onChange, onRefresh, refreshing }: {
  value: GiftClaimFilter;
  onChange: (value: GiftClaimFilter) => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const { token } = theme.useToken();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const id = useId();
  const selected = giftClaimFilters.find(option => option.value === value)?.label;

  useEffect(() => {
    if (!open) return;
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
    }
    // Focus moves into the sheet after its opening animation.
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [open]);

  function select(next: GiftClaimFilter) {
    setOpen(false);
    if (next !== value) onChange(next);
  }

  function handlePanelKey(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Tab") return;
    const controls = event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not([disabled])");
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return <div className="phone-claim-filter-bar" role="group" aria-label="筛选已发布派单">
    <Button ref={trigger} icon={<FilterOutlined />} aria-haspopup="dialog" aria-expanded={open}
      aria-controls={open ? id : undefined} onClick={() => setOpen(true)}>
      筛选 <span className="phone-claim-filter-bar__value">{selected}</span>
    </Button>
    <Button icon={<ReloadOutlined />} aria-label="刷新派单" onClick={onRefresh} loading={refreshing} />
    <Popup position="bottom" visible={open} closeOnMaskClick closeOnSwipe destroyOnClose onClose={() => setOpen(false)}
      afterShow={() => close.current?.focus({ preventScroll: true })}
      afterClose={() => trigger.current?.focus({ preventScroll: true })}
      bodyClassName="phone-claim-filter-sheet"
      bodyStyle={{ "--adm-color-primary": token.colorPrimary, "--adm-color-text": token.colorText,
        "--adm-color-background": token.colorBgElevated, "--phone-filter-divider": token.colorBorderSecondary } as CSSProperties}>
      <section id={id} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} onKeyDown={handlePanelKey}>
        <header className="phone-claim-filter-sheet__header">
          <h2 id={`${id}-title`}>派单范围</h2>
          <Button ref={close} type="text" onClick={() => setOpen(false)}>关闭</Button>
        </header>
        <div className="phone-claim-filter-sheet__choices" role="group" aria-label="派单范围选项">
          {giftClaimFilters.map(option => <button key={option.value} type="button" aria-pressed={option.value === value}
            onClick={() => select(option.value)}>{option.label}{option.value === value ? <CheckOutlined aria-hidden="true" /> : null}</button>)}
        </div>
      </section>
    </Popup>
  </div>;
}
