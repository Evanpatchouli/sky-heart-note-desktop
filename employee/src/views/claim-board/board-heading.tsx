import { useState, type ReactNode } from "react";
import { PlusOutlined } from "@ant-design/icons";
import { Button } from "antd";
import { Link, useNavigate } from "react-router";
import NewDirectDraft from "../club-dispatch/new-direct-draft";

type BoardHeadingProps = {
  clubName?: string;
  dispatchTo?: string;
  onDispatch?: () => void;
  children?: ReactNode;
};

export function BoardHeading({ clubName, dispatchTo, onDispatch, children }: BoardHeadingProps) {
  return <header className="member-board-heading">
    <h1>接单</h1>
    {clubName && <span className="member-board-heading__club">{clubName}</span>}
    <div className="member-board-heading__links">
      {children}
      {dispatchTo && <Link to={dispatchTo}>派单管理</Link>}
    </div>
    <Button className="member-board-heading__dispatch" type="primary" icon={<PlusOutlined aria-hidden="true" />}
      disabled={!onDispatch} onClick={onDispatch}>派单</Button>
  </header>;
}

export function GiftBoardHeading({ clubName, legacyClaimPath, children }: {
  clubName?: string;
  legacyClaimPath?: string;
  children?: ReactNode;
}) {
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  return <>
    <BoardHeading clubName={clubName} dispatchTo={clubName ? "/club/dispatch" : undefined}
      onDispatch={clubName ? () => setCreating(true) : undefined}>
      {legacyClaimPath && <Link to={legacyClaimPath}>按颗派单</Link>}
      {children}
    </BoardHeading>
    {creating && clubName && <NewDirectDraft onClose={() => setCreating(false)} onCreated={id => {
      setCreating(false);
      void navigate(`/club/dispatch?orderId=${encodeURIComponent(id)}#dispatch-order-queue`);
    }} />}
  </>;
}
