import { MAX_GIFT_SUBORDERS_PER_ORDER, type GiftSuborderRequest } from "@sky-club/common";
import "./suborders.css";

export type GiftSuborderDraft = {
  id: string;
  period: GiftSuborderRequest["period"];
  paidGiftTimes: string;
  dailyGiftTimes: string;
  startDate: string;
  endDate: string;
};

function newDraft(): GiftSuborderDraft {
  return { id: crypto.randomUUID(), period: "normal", paidGiftTimes: "", dailyGiftTimes: "", startDate: "", endDate: "" };
}

export function giftSuborderDrafts(suborders: GiftSuborderRequest[]): GiftSuborderDraft[] {
  return suborders.map(suborder => ({
    id: crypto.randomUUID(), period: suborder.period,
    paidGiftTimes: String(suborder.paidGiftTimes), dailyGiftTimes: String(suborder.dailyGiftTimes),
    startDate: suborder.startDate ?? "", endDate: suborder.endDate ?? "",
  }));
}

export function summarizeGiftSuborders(drafts: GiftSuborderDraft[]) {
  const suborders: GiftSuborderRequest[] = [];
  let giftTimes = 0;
  let estimatedHearts = 0;
  for (const draft of drafts) {
    const { period, startDate, endDate } = draft;
    const paidGiftTimes = Number(draft.paidGiftTimes);
    const dailyGiftTimes = Number(draft.dailyGiftTimes);
    if (!Number.isSafeInteger(paidGiftTimes) || paidGiftTimes < 1 || !Number.isSafeInteger(dailyGiftTimes) || dailyGiftTimes < 1 || dailyGiftTimes > paidGiftTimes) return null;
    if ((startDate || endDate) && (!startDate || !endDate || startDate > endDate)) return null;
    giftTimes += paidGiftTimes;
    estimatedHearts += period === "double" ? 2 * paidGiftTimes : paidGiftTimes;
    suborders.push({ period, paidGiftTimes, dailyGiftTimes, ...(startDate && endDate ? { startDate, endDate } : {}) });
  }
  return drafts.length && Number.isSafeInteger(giftTimes) && Number.isSafeInteger(estimatedHearts)
    ? { suborders, giftTimes, estimatedHearts } : null;
}

export function GiftSuborderEditor({ drafts, onChange, disabled }: {
  drafts: GiftSuborderDraft[];
  onChange: (drafts: GiftSuborderDraft[]) => void;
  disabled: boolean;
}) {
  function update(id: string, fields: Partial<Omit<GiftSuborderDraft, "id">>) {
    onChange(drafts.map(draft => draft.id === id ? { ...draft, ...fields } : draft));
  }
  const summary = summarizeGiftSuborders(drafts);
  return <div className="gift-suborder-editor">
    <button className="gift-suborder-editor__button" type="button" disabled={disabled}
      onClick={() => onChange(drafts.length ? [] : [newDraft()])}>{drafts.length ? "改用普通下单" : "按子订单填写"}</button>
    {drafts.map(({ id, period, paidGiftTimes, dailyGiftTimes, startDate, endDate }, index) => <fieldset key={id} disabled={disabled}>
      <legend>子订单 {index + 1}</legend>
      <div className="gift-suborder-editor__fields">
        <label>交付时段<select value={period} onChange={event => update(id, { period: event.target.value === "double" ? "double" : "normal" })}>
          <option value="normal">普通期</option><option value="double">双倍期</option>
        </select></label>
        <label>订购赠送次数<input type="number" min={1} max={Number.MAX_SAFE_INTEGER} step={1} required value={paidGiftTimes}
          onChange={event => update(id, { paidGiftTimes: event.target.value })} /></label>
        <label>日量（次/日）<input type="number" min={1} max={Number(paidGiftTimes) || Number.MAX_SAFE_INTEGER} step={1} required value={dailyGiftTimes}
          onChange={event => update(id, { dailyGiftTimes: event.target.value })} /></label>
        <label>预计开始日<input type="date" required={!!endDate} max={endDate || undefined} value={startDate}
          onChange={event => update(id, { startDate: event.target.value })} /></label>
        <label>预计截止日<input type="date" required={!!startDate} min={startDate || undefined} value={endDate}
          onChange={event => update(id, { endDate: event.target.value })} /></label>
      </div>
      {drafts.length > 1 && <button className="gift-suborder-editor__button" type="button" aria-label={`移除子订单 ${index + 1}`}
        onClick={() => onChange(drafts.filter(item => item.id !== id))}>移除本子订单</button>}
    </fieldset>)}
    {drafts.length > 0 && <>
      <p>起止日期可在报价时确认。</p>
      <button className="gift-suborder-editor__button" type="button" disabled={disabled || drafts.length >= MAX_GIFT_SUBORDERS_PER_ORDER}
        onClick={() => onChange([...drafts, newDraft()])}>增加子订单</button>
      {summary && <p>共 {drafts.length} 张子订单 · 订购 {summary.giftTimes} 次 · 按所选时段预计到账 {summary.estimatedHearts} 颗</p>}
    </>}
  </div>;
}
