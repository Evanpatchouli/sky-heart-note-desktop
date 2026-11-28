import { useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Checkbox, Empty, Flex, Form, Input, InputNumber, Modal, Radio, Select, Spin, Tag, Typography } from "antd";
import dayjs from "dayjs";
import { formatCentsAsYuan, type GiftClaimOrder, type GiftDailyReport, type GiftDeliveryProgress, type GiftReportPeriod, type SettlementCorrection } from "@sky-club/common";
import { getAppToken, RequestError, useAuthSession } from "@sky-club/common/web-auth";
import { DEFAULT_PAGE_SIZE, ListPagination } from "@sky-club/common/pagination";
import { GiftPeriodFacts, giftHearts as actual, giftPeriodLabels as periodLabels } from "#/components/GiftPeriodFacts";
import ReportFilters, { reportHistoryQuery, type ReportFilterValues } from "#/components/ReportFilters";
import { employeeRequest } from "#/service/request";
import { giftDailyBatchIsPersistent, processGiftDailyBatch, readGiftDailyBatch, writeGiftDailyBatch, type GiftDailyBatchEntry } from "./gift-daily-batch";

type EntryLine = { shareId: string; suborderId?: string; period?: GiftReportPeriod; giftTimes: number; receivedHearts?: number | null };
type Fields = { accountId: string; businessDate: string; reason?: string; lines: EntryLine[] };
type ReportDraft = { kind: "daily" | "supplement" } | { kind: "correction"; report: GiftDailyReport };
type Draft = ReportDraft | { kind: "quick_daily" };
type Pending = Pick<Fields, "lines" | "reason"> & { requestId: string; suborderId?: string } & (
  | { kind: "daily" | "supplement"; shareId: string; accountId: string; businessDate: string }
  | { kind: "correction" | "closed_correction"; originalId: string; expectedVersion: number }
);
type History = { items: GiftDailyReport[]; page: number; total: number; giftProgress: GiftDeliveryProgress;
  canRequestClosedCorrection?: boolean; settlementCorrections?: Extract<SettlementCorrection, { kind: "daily_report" }>[] };

const kindLabels = { daily: "日报", supplement: "补报", correction: "更正" };
const periodOptions = [
  { value: "normal", label: periodLabels.normal },
  { value: "double", label: periodLabels.double },
  { value: "unconfirmed", label: "待核对" },
];
const countRule = { type: "integer", min: 0, max: Number.MAX_SAFE_INTEGER } as const;
const idPattern = /^[0-9a-f]{24}$/;
const requestPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isId(value: unknown): value is string {
  return typeof value === "string" && idPattern.test(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isBusinessDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function pendingLine(value: unknown): value is EntryLine {
  if (!value || typeof value !== "object") return false;
  const line = value as Partial<EntryLine>;
  return isId(line.shareId) && isCount(line.giftTimes) &&
    (line.suborderId === undefined || isId(line.suborderId)) &&
    (line.receivedHearts == null || isCount(line.receivedHearts)) &&
    (line.period === undefined || typeof line.period === "string" && Object.hasOwn(periodLabels, line.period));
}

function readPending(key: string): Pending | undefined {
  try {
    const input: Partial<Pending> | null = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (!input || typeof input.requestId !== "string" || !requestPattern.test(input.requestId) ||
      (input.suborderId !== undefined && !isId(input.suborderId)) ||
      !Array.isArray(input.lines) || !input.lines.length || !input.lines.every(pendingLine)) return;
    if (input.reason !== undefined && (typeof input.reason !== "string" || !input.reason.trim() || input.reason.length > 240)) return;
    const base = {
      requestId: input.requestId,
      suborderId: input.suborderId,
      reason: input.reason,
      lines: input.lines.map(({ shareId, suborderId, period, giftTimes, receivedHearts }) =>
        ({ shareId, suborderId, period, giftTimes, receivedHearts: receivedHearts ?? null })),
    };
    if ((input.kind === "correction" || input.kind === "closed_correction") && isId(input.originalId) && input.reason &&
      isCount(input.expectedVersion) && input.expectedVersion > 0 && input.expectedVersion < Number.MAX_SAFE_INTEGER)
      return { ...base, kind: input.kind, originalId: input.originalId, expectedVersion: input.expectedVersion };
    if ((input.kind === "daily" || input.kind === "supplement" && input.reason) &&
      isId(input.shareId) && input.shareId === input.lines[0].shareId && isId(input.accountId) &&
      isBusinessDate(input.businessDate))
      return { ...base, kind: input.kind, shareId: input.shareId, accountId: input.accountId, businessDate: input.businessDate };
  } catch {
    return undefined;
  }
}

function writePending(key: string, value?: Pending) {
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
  } catch {
    // The current page retains the original request for retry.
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "请求失败，请重试";
}

function todayInBeijing() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
}

export default function GiftDeliveryDiary({ order, orderRoute, onClose, onSaved, suborderId, personal = false }: {
  order: Pick<GiftClaimOrder, "id" | "recipientGameAccount"> & {
    segments: Pick<GiftClaimOrder["segments"][number], "segmentIndex" | "suborderId" | "shares">[];
  };
  orderRoute: string;
  onClose: () => void;
  onSaved?: () => void;
  suborderId?: string;
  personal?: boolean;
}) {
  const { id: userId, token } = useAuthSession();
  const [historyResult, setHistoryResult] = useState<{ path: string; history: History }>();
  const [draft, setDraft] = useState<Draft>();
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [filters, setFilters] = useState<ReportFilterValues>({});
  const [filterSuborderId, setFilterSuborderId] = useState(suborderId);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [saving, setSaving] = useState(false);
  const inFlight = useRef<AbortController>(undefined);
  const historyRoute = `${orderRoute}/daily-reports`;
  const historyPath = `${historyRoute}?${reportHistoryQuery(pageNumber, pageSize, filters)}${filterSuborderId ? `&suborderId=${filterSuborderId}` : ""}`;
  const history = historyResult?.path === historyPath && !loadError ? historyResult.history : undefined;
  const waiting = loading || (!history && !loadError);
  const storageKey = `sky-club.gift-daily-report.v1:${userId}:${orderRoute}`;
  const [pending, setPending] = useState(() => readPending(storageKey));
  const batchKey = `sky-club.gift-daily-batch.v1:${userId}:${orderRoute}`;
  const [pendingBatch, setPendingBatch] = useState(() => readGiftDailyBatch(batchKey));
  const [batchPersistent, setBatchPersistent] = useState(() => giftDailyBatchIsPersistent(batchKey));
  const shares = order.segments.flatMap(segment => segment.shares.map(share => ({
    ...share, segmentIndex: segment.segmentIndex, suborderId: segment.suborderId ?? share.suborderId,
  })));
  const accounts = accountsFor(shares);
  const scopedShares = filterSuborderId ? shares.filter(share => share.suborderId === filterSuborderId) : shares;
  const scopedAccounts = accountsFor(scopedShares);
  const writableShareIds = new Set(history?.giftProgress.shares.filter(share => share.canSubmitDaily).map(share => share.shareId));
  const dailyShares = scopedShares.filter(share => writableShareIds.has(share.id));
  const dailyAccounts = accountsFor(dailyShares);
  const formShares = draft?.kind === "correction" ? shares : draft?.kind === "supplement" ? scopedShares : dailyShares;
  const formAccounts = draft?.kind === "correction" ? accounts : draft?.kind === "supplement" ? scopedAccounts : dailyAccounts;
  const canReport = !!history?.giftProgress && !loading;

  function reload() {
    setRevision(value => value + 1);
  }

  function applyFilters(values: ReportFilterValues) {
    setPageNumber(1);
    setFilters(values);
    reload();
  }

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError("");
    employeeRequest<History>(historyPath, "GET", undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setHistoryResult({ path: historyPath, history: result });
    }).catch(error => {
      if (!controller.signal.aborted) setLoadError(errorMessage(error));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [historyPath, revision]);

  useEffect(() => () => inFlight.current?.abort(), []);

  async function submit(entry: Pending) {
    if (inFlight.current || pendingBatch.length || getAppToken("employee") !== token) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 20_000);
    inFlight.current = controller;
    setSaving(true);
    setPending(entry);
    setSaveError("");
    setFeedback("");
    writePending(storageKey, entry);
    try {
      const { kind, requestId, lines, reason, suborderId } = entry;
      let success: string;
      if ("originalId" in entry && kind === "closed_correction") {
        const result = await employeeRequest<SettlementCorrection>(
          `${historyRoute}/${entry.originalId}/correction-requests`, "POST",
          { requestId, lines, reason, suborderId, expectedVersion: entry.expectedVersion }, controller.signal,
        );
        if (result.requestedByUserId !== userId || result.orderId !== order.id || result.kind !== "daily_report" || result.requestId !== requestId)
          throw new Error("未收到有效更正申请回执");
        success = result.status === "pending" ? "更正申请待团长或副团长确认" : "已查到更正审批结果";
      } else {
        const path = "originalId" in entry ? `${historyRoute}/${entry.originalId}/corrections`
          : `${orderRoute}/shares/${entry.shareId}/execution-accounts/${entry.accountId}/daily-reports`;
        const body = "originalId" in entry ? { requestId, lines, reason, suborderId, expectedVersion: entry.expectedVersion }
          : { requestId, lines, reason, suborderId, kind, businessDate: entry.businessDate };
        const result = await employeeRequest<GiftDailyReport>(path, "POST", body, controller.signal);
        if (result?.userId !== userId || result.orderId !== order.id || result.priceUnit !== "gift_times" || result.kind !== entry.kind || !result.id)
          throw new Error("未收到有效日报回执");
        success = `${kindLabels[result.kind]}已生效 · ${result.businessDate}`;
      }
      if (getAppToken("employee") !== token || controller.signal.aborted) return;
      setDraft(undefined);
      setPending(undefined);
      writePending(storageKey);
      setFeedback(success);
      setPageNumber(1);
      setRevision(value => value + 1);
      onSaved?.();
    } catch (error) {
      if (getAppToken("employee") !== token) return;
      if (error instanceof RequestError && [400, 403, 404, 409].includes(error.status)) {
        setPending(undefined);
        writePending(storageKey);
        setRevision(value => value + 1);
        if (error.status === 409) setDraft(undefined);
      } else {
        setDraft(undefined);
      }
      setSaveError(errorMessage(error));
    } finally {
      window.clearTimeout(timeout);
      inFlight.current = undefined;
      setSaving(false);
    }
  }

  async function submitBatch(entries: GiftDailyBatchEntry[]) {
    if (inFlight.current || pending || !entries.length || getAppToken("employee") !== token) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setSaving(true);
    setDraft(undefined);
    setSaveError("");
    setFeedback("");
    setPendingBatch(entries);
    setBatchPersistent(writeGiftDailyBatch(batchKey, entries));
    const result = await processGiftDailyBatch(entries, async entry => {
      if (controller.signal.aborted || getAppToken("employee") !== token) throw new Error("登录状态已变化，请重新核对待确认记录");
      const timer = window.setTimeout(() => controller.abort(), 20_000);
      try {
        const report = await employeeRequest<GiftDailyReport>(
          `${orderRoute}/shares/${entry.shareId}/execution-accounts/${entry.accountId}/daily-reports`, "POST",
          { requestId: entry.requestId, kind: "daily", businessDate: entry.businessDate, suborderId: entry.suborderId,
            lines: [{ shareId: entry.shareId, suborderId: entry.suborderId, period: entry.period, giftTimes: 1, receivedHearts: null }] },
          controller.signal,
        );
        if (controller.signal.aborted || getAppToken("employee") !== token || report?.userId !== userId ||
            report.orderId !== order.id || report.accountId !== entry.accountId || report.businessDate !== entry.businessDate ||
            report.priceUnit !== "gift_times" || report.kind !== "daily" || !report.id) {
          throw new Error("未收到有效日报回执");
        }
      } finally {
        window.clearTimeout(timer);
      }
    }, remaining => {
      setPendingBatch(remaining);
      setBatchPersistent(writeGiftDailyBatch(batchKey, remaining));
    }, error => error instanceof RequestError && [400, 403, 404, 409].includes(error.status),
    error => error instanceof RequestError && error.status === 409 && error.message.includes("该送心号在这一天已有日报"));
    if (getAppToken("employee") === token) {
      if (result.completed) setFeedback(`已记录 ${result.completed} 个送心号，每个号 1 次。`);
      if (result.completed || result.skipped.length || result.failure?.rejected) {
        setPageNumber(1);
        setRevision(value => value + 1);
        onSaved?.();
      }
      if (result.skipped.length) {
        const labels = result.skipped.map(({ entry }) => {
          const account = accounts.find(item => item.id === entry.accountId);
          return account ? `${account.name} · #${account.localAccountId}` : "送心号";
        });
        setSaveError(`${labels.join("、")}当天已有日报，未重复提交；需要修改时请更正原记录。`);
      }
      if (result.failure) {
        const account = accounts.find(item => item.id === result.failure!.entry.accountId);
        const label = account ? `${account.name} · #${account.localAccountId}` : "该送心号";
        setSaveError(previous => `${previous ? `${previous} ` : ""}${label}：${errorMessage(result.failure!.error)}${result.failure!.rejected ? "。此号未完成，请核对或更正原记录。" : "。结果待确认，请重试本批记录。"}`);
      }
    }
    inFlight.current = undefined;
    setSaving(false);
  }

  function save(fields: Fields) {
    if (!draft || draft.kind === "quick_daily" || pending || pendingBatch.length || !canReport) return;
    const subordersByShare = new Map(formShares.map(share => [share.id, share.suborderId]));
    const lines: EntryLine[] = fields.lines.map(({ shareId, period, giftTimes, receivedHearts }) => ({
      shareId, suborderId: subordersByShare.get(shareId), period: period ?? "unconfirmed", giftTimes, receivedHearts: receivedHearts ?? null,
    }));
    if (draft.kind === "daily" && lines.some(line => !writableShareIds.has(line.shareId))) {
      setSaveError("所选份额已停止日常填报，请重新选择。");
      return;
    }
    const input = { requestId: crypto.randomUUID(), lines, reason: fields.reason?.trim() };
    if (draft.kind === "correction") {
      void submit({
        ...input, kind: history?.canRequestClosedCorrection ? "closed_correction" : draft.kind,
        originalId: draft.report.originalId, expectedVersion: draft.report.version, suborderId: draft.report.suborderId,
      });
    } else {
      void submit({
        ...input, kind: draft.kind, shareId: lines[0].shareId, suborderId: lines[0].suborderId,
        accountId: fields.accountId, businessDate: fields.businessDate,
      });
    }
  }

  return <Modal open title="我的送心记录" className="member-diary-modal" footer={null} onCancel={onClose} width={640}
    closable={!saving} keyboard={!saving} mask={{ closable: !saving }}>
    <Flex vertical gap="middle">
      <Typography.Text>接收游戏号 {order.recipientGameAccount}</Typography.Text>
      {order.segments.some(segment => segment.suborderId) && <Select allowClear aria-label="筛选送心子订单" placeholder="全部子订单"
        value={filterSuborderId} disabled={!!draft || saving} options={order.segments.flatMap(segment => segment.suborderId ? [{
          value: segment.suborderId, label: `子订单 ${segment.segmentIndex + 1} · ${segment.suborderId}`,
        }] : [])}
        onChange={value => { setFilterSuborderId(value); setPageNumber(1); }} />}
      {history?.giftProgress && <ProgressSummary progress={history.giftProgress} personal={personal} />}
      {loadError ? <Alert type="error" showIcon title={loadError} action={<Button onClick={reload}>重试读取</Button>} /> : null}
      {saveError ? <Alert type="error" showIcon title={saveError} /> : null}
      {feedback ? <Alert type="success" showIcon role="status" title={feedback} /> : null}
      {pending ? <Alert type="warning" showIcon title="本次提交待确认" action={<Button loading={saving} onClick={() => void submit(pending)}>重试本次提交</Button>} /> : null}
      {pendingBatch.length > 0 && <Alert type="warning" showIcon title={`${pendingBatch.length} 个送心号的记录待处理`}
        description={batchPersistent ? "已完成的记录不会再次提交。" : "当前标签页无法保存恢复记录，请保持页面打开直至确认。"}
        action={<Button loading={saving} onClick={() => void submitBatch(pendingBatch)}>继续处理</Button>} />}
      {!draft && !pending && !pendingBatch.length && canReport && history && history.giftProgress.canCorrectReports !== false ? scopedAccounts.length ? <Flex gap="small" wrap>
        {dailyAccounts.length > 0 && <Button type="primary" onClick={() => setDraft({ kind: "quick_daily" })}>记录今天送心</Button>}
        {dailyAccounts.length > 0 && <Button onClick={() => setDraft({ kind: "daily" })}>逐号详细填写</Button>}
        <Button onClick={() => setDraft({ kind: "supplement" })}>补报漏填日期</Button>
      </Flex> : <Alert type="info" showIcon title="请先在本人份额中关联送心号" /> : null}
      {history?.giftProgress.canCorrectReports === false && <Alert type="info" showIcon
        title={history.canRequestClosedCorrection ? "订单已结单，可从本人日报发起更正申请" : "订单已结单，日报可供查阅"} />}
      {draft?.kind === "quick_daily" ? <QuickReportForm accounts={dailyAccounts} shares={dailyShares} progressShares={history?.giftProgress.shares ?? []} saving={saving}
        onCancel={() => setDraft(undefined)} onSave={(shareId, accountIds, businessDate, period) => void submitBatch(accountIds.map(accountId => ({
          requestId: crypto.randomUUID(), shareId, suborderId: dailyShares.find(share => share.id === shareId)?.suborderId,
          accountId, businessDate, period,
        })))} /> : draft && <ReportForm draft={draft} accounts={formAccounts} shares={formShares} saving={saving} onSave={save} onCancel={() => setDraft(undefined)} />}
      <ReportFilters label="筛选按次日报" values={filters} onSearch={applyFilters} onRefresh={reload} refreshing={waiting} />
      {waiting ? <Spin aria-label="加载日报" /> : history?.items.length ? history.items.map(report =>
        <Card key={report.id} size="small" title={`${report.businessDate} · ${kindLabels[report.kind]} · 版本 ${report.version}`}
          extra={report.version === report.latestVersion ? <Tag color="green">当前有效</Tag> : <Tag>历史版本</Tag>}>
          <Flex vertical gap="small">
            <Typography.Text>{report.memberNickname ?? report.userId} · {report.accountName}{report.accountLocalId ? ` · #${report.accountLocalId}` : ""}</Typography.Text>
            <Typography.Text>{dayjs(report.submittedAt).format("YYYY-MM-DD HH:mm:ss")} 提交{report.reason ? ` · ${report.reason}` : ""}</Typography.Text>
            {report.previous && <div>
              <Typography.Text>更正前 · 版本 {report.previous.version} · {report.previous.giftTimes} 次 · 实际到账 {actual(report.previous.receivedHearts)}</Typography.Text>
              <ReportLines lines={report.previous.lines} />
            </div>}
            <div>
              <Typography.Text>{report.previous ? "更正后 · " : ""}{report.giftTimes} 次 · 实际到账 {actual(report.receivedHearts)}</Typography.Text>
              <ReportLines lines={report.lines} />
            </div>
            {history.settlementCorrections?.filter(row => row.originalReportId === report.originalId && row.expectedVersion === report.version)
              .map(row => <div key={row.requestId}>
                <Tag>{row.status === "pending" ? "更正待确认" : row.status === "approved" ? "更正已生效" : "更正已驳回"}</Tag>
                <Typography.Text>{row.reason}{row.decisionReason ? ` · ${row.decisionReason}` : ""}</Typography.Text>
              </div>)}
            {!draft && !pending && !pendingBatch.length && canReport && (history.giftProgress.canCorrectReports !== false || history.canRequestClosedCorrection) &&
              report.version === report.latestVersion && !history.settlementCorrections?.some(row => row.status === "pending" && row.originalReportId === report.originalId) ?
              <Button onClick={() => setDraft({ kind: "correction", report })}>{history.canRequestClosedCorrection ? "申请更正这份日报" : "更正这份日报"}</Button> : null}
          </Flex>
        </Card>,
      ) : !loadError && <Empty description="暂无日报" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
      {history ? <ListPagination page={history.page} pageSize={pageSize} total={history.total} disabled={loading} label="按次日报分页"
        onChange={(page, size) => { setPageNumber(page); setPageSize(size); }} /> : null}
    </Flex>
  </Modal>;
}

function ProgressSummary({ progress, personal }: { progress: GiftDeliveryProgress; personal: boolean }) {
  const { pendingCompensation, shares, segments } = progress;
  return <Card size="small" title="本人履约">
    <Flex vertical gap="small">
      <Typography.Text strong>已送 {progress.deliveredGiftTimes} / {progress.deliveredGiftTimes + progress.remainingGiftTimes} 次 · 剩余 {progress.remainingGiftTimes} 次</Typography.Text>
      {!personal && <Typography.Text>全单已送 {progress.orderDeliveredGiftTimes} 次 · 剩余 {progress.orderRemainingGiftTimes} 次</Typography.Text>}
      <details><summary>查看到账与结算明细</summary>
      <Typography.Text>按实报日期及时段预计到账 {actual(progress.estimatedDeliveredHearts)} · 日报实际到账 {actual(progress.actualReceivedHearts)}</Typography.Text>
      {progress.unknownReceivedLines > 0 && <Typography.Text type="secondary">
        {progress.knownReceivedLines > 0 ? `已知到账小计 ${progress.knownReceivedHearts} 颗 · ` : ""}
        {progress.unknownReceivedLines} 条明细到账未知
      </Typography.Text>}
      <GiftPeriodFacts performance={progress} />
      {!personal && (pendingCompensation ? <>
        <Typography.Text strong>待结送心报酬 ¥{formatCentsAsYuan(pendingCompensation.memberCents)}</Typography.Text>
        <Typography.Text type="secondary">
          爱心款依据 ¥{formatCentsAsYuan(pendingCompensation.grossCents)} · 派抽 ¥{formatCentsAsYuan(pendingCompensation.dispatchFeeCents)} · 团抽 ¥{formatCentsAsYuan(pendingCompensation.clubFeeCents)}
        </Typography.Text>
      </> : <Typography.Text type="warning">
        待结送心报酬待核对 · {progress.compensationIssue === "out_of_range" ? "金额超出可核算范围" : "扣除抽成后为负金额"}
      </Typography.Text>)}
      {!personal && <Typography.Text type="secondary">建单预计到账 {actual(progress.estimatedReceivedHearts)}</Typography.Text>}
      {segments.map(segment => <details key={segment.suborderId}>
        <summary>子订单 {segment.segmentIndex + 1} · {segment.promotionalGiftTimes ? "促销赠送" : "报价"} {periodLabels[segment.quotePeriod]}{!personal && ` · ¥${formatCentsAsYuan(segment.unitPriceCents)}/次`}</summary>
        {segment.pendingPromotionalGiftTimes ? <p>促销赠送有 {segment.pendingPromotionalGiftTimes} 次待核对付费履约记录。</p> : null}
        <p>已送 {segment.deliveredGiftTimes} 次 · 剩余 {segment.remainingGiftTimes} 次
          {!personal && segment.pendingCompensation && ` · 待结报酬 ¥${formatCentsAsYuan(segment.pendingCompensation.memberCents)}`}</p>
        <GiftPeriodFacts performance={segment} />
        <ul>{shares.filter(share => share.segmentIndex === segment.segmentIndex).map(share =>
          <li key={share.shareId}>份额 {share.shareId.slice(-6)} · 已送 {share.deliveredGiftTimes} 次 · 剩余 {share.remainingGiftTimes} 次
            {" · "}接单时观察 {actual(share.claimObservedReceivedHearts)}</li>,
        )}</ul>
      </details>)}
      </details>
    </Flex>
  </Card>;
}

function ReportLines({ lines }: { lines: GiftDailyReport["lines"] }) {
  return <ul style={{ marginBlock: 4, paddingInlineStart: 20 }}>
    {lines.map((line, i) => <li key={i}>
      {line.quoteSegment ? `子订单 ${line.quoteSegment}` : `份额 ${line.shareId.slice(-6)}`}
      {line.suborderId && <> · <code title={line.suborderId}>{line.suborderId.slice(-6)}</code></>} · {periodLabels[line.period]} · {line.giftTimes} 次 · 实际到账 {actual(line.receivedHearts)}
    </li>)}
  </ul>;
}

type OrderShares = GiftClaimOrder["segments"][number]["shares"];
type Accounts = NonNullable<OrderShares[number]["executionGameAccounts"]>;

function accountsFor(shares: OrderShares): Accounts {
  return [...new Map(shares.flatMap(share => (share.executionGameAccounts ?? []).map(account => [account.id, account] as const))).values()];
}

function QuickReportForm({ accounts, shares, progressShares, saving, onSave, onCancel }: {
  accounts: Accounts;
  shares: (OrderShares[number] & { segmentIndex: number })[];
  progressShares: GiftDeliveryProgress["shares"];
  saving: boolean;
  onSave: (shareId: string, accountIds: string[], businessDate: string, period: GiftReportPeriod) => void;
  onCancel: () => void;
}) {
  const [form] = Form.useForm<{ shareId: string; accountIds: string[]; period: GiftReportPeriod }>();
  const [businessDate] = useState(todayInBeijing);
  const [dateError, setDateError] = useState(false);
  const choices = shares.filter(share => share.netGiftTimes > 0 && share.executionGameAccounts?.length);
  const firstShare = choices.length === 1 ? choices[0].id : undefined;
  const shareId = Form.useWatch("shareId", form) ?? firstShare;
  const options = accounts.filter(account => account.shareIds.includes(shareId ?? ""));

  return <Card size="small" title="记录今天送心">
    <p>业务日期 {businessDate}（北京时间）</p>
    <p>选择今天实际送出一次的送心号。每个选中的号会分别保存一份日报。</p>
    {dateError && <Alert type="warning" showIcon title="已进入新的业务日，请关闭后重新选择今天的送心号。" />}
    <Form form={form} layout="vertical" disabled={saving} initialValues={{ shareId: firstShare, period: "unconfirmed" }}
      onValuesChange={changes => { if (changes.shareId) form.setFieldValue("accountIds", []); }}
      onFinish={({ shareId, accountIds, period }) => {
        if (businessDate !== todayInBeijing()) return setDateError(true);
        onSave(shareId, accountIds, businessDate, period);
      }}>
      <Form.Item name="shareId" label="承接份额" rules={[{ required: true, message: "请选择承接份额" }]}>
        <Select placeholder="选择本次送心对应的份额" options={choices.map(share => ({
          value: share.id, label: `份额 ${share.id.slice(-6)} · 子订单 ${share.segmentIndex + 1} · 日 ${share.dailyGiftTimes} · 剩余 ${progressShares.find(row => row.shareId === share.id)?.remainingGiftTimes ?? "待核对"} · ${share.startDate} 起 · 共 ${share.netGiftTimes} 次`,
        }))} />
      </Form.Item>
      <Form.Item name="accountIds" label="今天已送出的号" rules={[{ required: true, type: "array", min: 1, message: "请选择实际送心的账号" }]}>
        <Checkbox.Group options={options.map(account => ({ value: account.id, label: `${account.name} · #${account.localAccountId}` }))}
          style={{ display: "flex", flexDirection: "column", gap: 8 }} />
      </Form.Item>
      <Form.Item name="period" label="实际时段">
        <Radio.Group options={periodOptions} style={{ display: "flex", flexWrap: "wrap" }} />
      </Form.Item>
      <Typography.Paragraph type="secondary">实际到账颗数暂记为未知；需要填写到账或每号多次时，可使用逐号详细填写。</Typography.Paragraph>
      <Flex gap="small" wrap>
        <Button type="primary" htmlType="submit" loading={saving} disabled={dateError}>确认所选账号各送出 1 次</Button>
        <Button onClick={onCancel} disabled={saving}>取消</Button>
      </Flex>
    </Form>
  </Card>;
}

function ReportForm({ draft, accounts, shares, saving, onSave, onCancel }: {
  draft: ReportDraft;
  accounts: Accounts;
  shares: (OrderShares[number] & { segmentIndex: number })[];
  saving: boolean;
  onSave: (fields: Fields) => void;
  onCancel: () => void;
}) {
  const [form] = Form.useForm<Fields>();
  const report = draft.kind === "correction" ? draft.report : undefined;
  const firstAccount = report?.accountId ?? (accounts.length === 1 ? accounts[0].id : undefined);
  const accountId = Form.useWatch("accountId", form) ?? firstAccount;
  const shareOptions = shares.filter(share => share.executionGameAccounts?.some(account => account.id === accountId))
    .map(share => ({ value: share.id, label: `子订单 ${share.segmentIndex + 1} · ${share.startDate} 起 · ${share.netGiftTimes} 次 · ${share.id.slice(-6)}` }));
  const firstShare = shareOptions[0]?.value;
  const initialValues = {
    accountId: firstAccount,
    businessDate: report?.businessDate ?? (draft.kind === "daily" ? todayInBeijing() : undefined),
    lines: report?.lines.map(line => ({ ...line, shareId: line.shareId ?? report.shareId }))
      ?? [{ shareId: firstShare, period: "unconfirmed" }],
  };
  return <Card title={draft.kind === "correction" ? `更正版本 ${report?.version}` : kindLabels[draft.kind]} size="small">
    <Form form={form} layout="vertical" initialValues={initialValues} onFinish={onSave} disabled={saving}
      onValuesChange={changes => {
        if (!changes.accountId) return;
        const first = shares.find(share => share.executionGameAccounts?.some(account => account.id === changes.accountId));
        form.setFieldValue("lines", [{ shareId: first?.id, period: "unconfirmed" }]);
      }}>
      <Form.Item name="accountId" label="送心号" rules={[{ required: true }]}>
        <Select disabled={!!report} style={{ width: "100%" }} placeholder="选择已关联的本人送心号" options={accounts.map(account => ({
          value: account.id, label: `${account.name} · #${account.localAccountId}`,
        }))} />
      </Form.Item>
      <Form.Item name="businessDate" label="业务日期" rules={[{ required: true }]}>
        <Input type="date" readOnly={!!report} />
      </Form.Item>
      <Form.List name="lines">
        {(fields, { add, remove }) => <Flex vertical gap="small">
          {fields.map((field, index) => <fieldset key={field.key} style={{ border: "1px solid #DBE2EB", borderRadius: 6, margin: 0, minWidth: 0, padding: "0 12px" }}>
            <legend>赠送明细 {index + 1}</legend>
            <Form.Item name={[field.name, "shareId"]} label="承接份额" rules={[{ required: true }]}>
              <Select options={shareOptions} disabled={!accountId} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item name={[field.name, "period"]} label="实际时段">
              <Radio.Group options={periodOptions} style={{ display: "flex", flexWrap: "wrap" }} />
            </Form.Item>
            <Form.Item name={[field.name, "giftTimes"]} label="实际赠送次数" rules={[{ ...countRule, required: true }]}>
              <InputNumber min={0} max={Number.MAX_SAFE_INTEGER} precision={0} />
            </Form.Item>
            <Form.Item name={[field.name, "receivedHearts"]} label="实际到账颗数" rules={[countRule]}>
              <InputNumber min={0} max={Number.MAX_SAFE_INTEGER} precision={0} placeholder="留空表示未知" style={{ width: 150 }} />
            </Form.Item>
            {fields.length > 1 && <Button type="link" onClick={() => remove(field.name)}>移除此明细</Button>}
          </fieldset>)}
          <Button onClick={() => add({ shareId: firstShare, period: "unconfirmed" })} disabled={!accountId}>添加明细</Button>
        </Flex>}
      </Form.List>
      {draft.kind !== "daily" && <Form.Item name="reason" label="原因" rules={[{ required: true, whitespace: true }]}>
        <Input.TextArea maxLength={240} rows={2} />
      </Form.Item>}
      <Flex gap="small" wrap style={{ marginTop: 12 }}>
        <Button type="primary" htmlType="submit" loading={saving}>提交{kindLabels[draft.kind]}</Button>
        <Button onClick={onCancel} disabled={saving}>取消</Button>
      </Flex>
    </Form>
  </Card>;
}
