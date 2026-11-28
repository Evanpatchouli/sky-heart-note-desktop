import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Modal } from "antd";
import { useAuthSession } from "@sky-club/common/web-auth";
import { ServiceOrderCreateForm, ServiceOrders } from "@sky-club/common/service-orders";
import { serviceBusinessLabels, type ServiceBusinessType, type ServiceOrderScope } from "@sky-club/common";
import { BoardHeading } from "./claim-board/board-heading";
import { useDesktopClaimBoard } from "./claim-board/use-desktop-board";

export default function ServiceOrderPage({ scope }: { scope: ServiceOrderScope }) {
  const { id, token } = useAuthSession();
  const [params, setParams] = useSearchParams();
  const desktop = useDesktopClaimBoard();
  const business = params.get("business") === "companionship" ? "companionship" : "daily_run";
  const orderId = params.get("serviceOrder");

  return <main className={scope === "board" && desktop ? "club-claim-page member-service-board" : "club-claim-page"}>
    <ServiceOrders key={`${id}:${scope}:${business}`} app="employee" userId={id} token={token} business={business} scope={scope}
      desktopBoard={desktop} orderId={orderId} renderBoardHeading={canDispatch => <ServiceBoardHeading key={orderId ?? ""}
        userId={id} token={token} business={business} canDispatch={canDispatch} />} onOpen={order => {
        const next = new URLSearchParams(params);
        if (order) next.set("serviceOrder", order);
        else next.delete("serviceOrder");
        setParams(next);
      }} />
  </main>;
}

function ServiceBoardHeading({ userId, token, business, canDispatch }: {
  userId: string; token: string; business: ServiceBusinessType; canDispatch: boolean;
}) {
  const [dispatching, setDispatching] = useState(false);
  const [saving, setSaving] = useState(false);
  const navigate = useNavigate();
  const dispatchTo = `/club/dispatch?${new URLSearchParams({ business })}`;
  return <>
    <BoardHeading onDispatch={canDispatch ? () => setDispatching(true) : undefined} dispatchTo={canDispatch ? dispatchTo : undefined} />
    <Modal open={dispatching} title={`为客户代录${serviceBusinessLabels[business]}订单`}
      className="service-create-modal" footer={null} destroyOnHidden closable={!saving} keyboard={!saving} mask={{ closable: !saving }}
      onCancel={() => { if (!saving) setDispatching(false); }}>
      <ServiceOrderCreateForm app="employee" userId={userId} token={token} business={business} disabled={!canDispatch} submitTimeoutMs={20_000}
        onBusyChange={setSaving} onSaved={row => {
        setDispatching(false);
        void navigate(`${dispatchTo}&${new URLSearchParams({ serviceOrder: row.id })}`);
      }} />
    </Modal>
  </>;
}
