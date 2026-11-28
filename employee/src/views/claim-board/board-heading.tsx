import { useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { PlusOutlined } from "@ant-design/icons";
import { Button } from "antd";
import { Link, useNavigate } from "react-router";
import NewDirectDraft from "../club-dispatch/new-direct-draft";
import { useMemberPageDescription } from "../member-page-description";
import { BoardActionSlot } from "./board-action-slot";

type BoardHeadingProps = {
  dispatchTo?: string;
  onDispatch?: () => void;
  children?: ReactNode;
};

export function BoardHeading({ dispatchTo, onDispatch, children }: BoardHeadingProps) {
  const slot = useContext(BoardActionSlot);
  if (slot === null) return null;
  const controls = <div className="member-board-heading" role="group" aria-label="派单操作">
    <div className="member-board-heading__links">
      {children}
      {dispatchTo && <Link to={dispatchTo}>派单管理</Link>}
    </div>
    <Button className="member-board-heading__dispatch" type="primary" icon={<PlusOutlined aria-hidden="true" />}
      disabled={!onDispatch} onClick={onDispatch}>派单</Button>
  </div>;
  return slot ? createPortal(controls, slot) : controls;
}

export function GiftBoardHeading({ clubName, children }: {
  clubName?: string;
  children?: ReactNode;
}) {
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  useMemberPageDescription(clubName);
  return <>
    <BoardHeading dispatchTo={clubName ? "/club/dispatch" : undefined}
      onDispatch={clubName ? () => setCreating(true) : undefined}>
      {children}
    </BoardHeading>
    {creating && clubName && <NewDirectDraft onClose={() => setCreating(false)} onCreated={id => {
      setCreating(false);
      void navigate(`/club/dispatch?orderId=${encodeURIComponent(id)}#dispatch-order-queue`);
    }} />}
  </>;
}
