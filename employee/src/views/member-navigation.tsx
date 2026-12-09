import { Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, Navigate, Outlet, useLocation, useNavigate } from "react-router";
import { Tabs } from "antd";
import { useAuthSession } from "@sky-club/common/web-auth";
import { NavigationIcon, useMobileViewport } from "@sky-club/common/mobile-navigation";
import Header from "#/components/Header";
import MemberBrand from "#/components/MemberBrand";
import { MemberPageDescriptionContext, type MemberPageDescription } from "./member-page-description";
import { BoardActionSlot } from "./claim-board/board-action-slot";
import { useDesktopClaimBoard } from "./claim-board/use-desktop-board";

const tabs = [
  { path: "/", title: "首页", icon: "home" },
  { path: "/claim-board", title: "接单", icon: "inbox" },
  { path: "/club/dispatch", title: "派单", icon: "send" },
  { path: "/club/assignments", title: "我的承接", icon: "orders" },
  { path: "/mine", title: "我的", icon: "user" },
] as const;

const businessTabs = [
  { key: "heart_delivery", label: "送心" },
  { key: "daily_run", label: "代跑" },
  { key: "companionship", label: "陪玩" },
] as const;

const pageTitles: Readonly<Record<string, string>> = {
  "/": "首页",
  "/claim-board": "接单",
  "/club/gift-claims": "接单",
  "/club/heart-claims": "按颗接单",
  "/club/dispatch": "派单",
  "/club/assignments": "我的承接",
  "/mine": "我的",
  "/club/operations": "俱乐部运营",
  "/club/financial-adjustments": "调整审批",
  "/club/balance": "个人余额",
};

function BusinessTabs({ path, search, children }: { path: string; search: string; children: ReactNode }) {
  const navigate = useNavigate();
  const desktop = useDesktopClaimBoard();
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const businessPath = ["/club/gift-claims", "/club/heart-claims"].includes(path) ? "/claim-board" : path;
  if (!["/claim-board", "/club/assignments", "/club/dispatch"].includes(businessPath)) return children;

  const requested = path === businessPath ? new URLSearchParams(search).get("business") : null;
  const active = businessTabs.find(item => item.key === requested)?.key ?? "heart_delivery";
  const wide = active === "heart_delivery" && ["/claim-board", "/club/gift-claims"].includes(path);
  const actionsInTabBar = businessPath === "/claim-board" && (desktop || path !== "/club/heart-claims");
  return <BoardActionSlot.Provider value={actionsInTabBar ? actions : undefined}>
    <Tabs className="member-business-tabs" role="region" aria-label="业务类型" data-wide={wide || undefined} activeKey={active} animated={false}
      tabBarExtraContent={actionsInTabBar ? { right: <div className="member-tab-actions" ref={setActions} /> } : undefined}
      onChange={business => {
        const query = business === "heart_delivery" ? "" : `?business=${business}`;
        void navigate(businessPath + query);
      }}
      items={businessTabs.map(item => ({ ...item, children: item.key === active ? children : null }))} />
  </BoardActionSlot.Provider>;
}

const storageKey = (userId: string, path: string) => `sky-club.employee.mobile-nav.v1:${userId}:${path}`;

export function rememberedMemberPath(userId: string, path: string) {
  try {
    const location = sessionStorage.getItem(storageKey(userId, path));
    if (location?.startsWith(`${path}?`)) return location;
  } catch { /* Navigation still works without session storage. */ }
  return path;
}

const navigationOwnerKey = "sky-club.employee.mobile-nav.v1:current-user";

export default function MemberNavigation() {
  const { id } = useAuthSession();
  const { pathname, search } = useLocation();
  const current = pathname.replace(/\/$/, "") || "/";
  const pageScope = `${id}:${current}:${new URLSearchParams(search).get("business") ?? ""}`;
  const [pageDescription, setPageDescription] = useState<MemberPageDescription>();
  const descriptionContext = useMemo(() => ({ scope: pageScope, set: setPageDescription }), [pageScope]);
  const active = ["/club/gift-claims", "/club/heart-claims"].includes(current) ? "/claim-board" : current;
  const [previousOwner, setPreviousOwner] = useState(() => {
    try { return sessionStorage.getItem(navigationOwnerKey); } catch { return null; }
  });
  const rememberContext = ["/claim-board", "/club/assignments", "/club/dispatch"].includes(current);
  const ownPath = rememberedMemberPath(id, current);
  const shouldRestoreOwnPath = !!previousOwner && previousOwner !== id && rememberContext && !!search &&
    rememberedMemberPath(previousOwner, current) === current + search && ownPath !== current + search;
  useMobileViewport();

  useEffect(() => {
    if (shouldRestoreOwnPath) return;
    if (previousOwner) setPreviousOwner(null);
    try {
      sessionStorage.setItem(navigationOwnerKey, id);
      if (rememberContext) sessionStorage.setItem(storageKey(id, current), current + search);
    } catch { /* Optional UI context. */ }
  }, [id, current, search, previousOwner, rememberContext, shouldRestoreOwnPath]);

  if (shouldRestoreOwnPath) return <Navigate replace to={ownPath} />;

  return <div className="member-shell">
    <nav className="member-navigation" aria-label="团员端导航">
      <div className="member-navigation__brand"><MemberBrand compact /></div>
      {tabs.map(({ path, title, icon }) => <Link key={path}
        className={path === "/club/assignments" ? "member-navigation__desktop-only" : undefined}
        to={path === "/" ? "/" : path === current ? current + search : rememberedMemberPath(id, path)}
        aria-current={path === active ? "page" : undefined}>
        <NavigationIcon name={icon} /><span>{title}</span>
      </Link>)}
    </nav>
    <div className="member-main">
      <Header title={pageTitles[current] ?? "团员端"} description={pageDescription?.scope === pageScope ? pageDescription.text : undefined} />
      <MemberPageDescriptionContext.Provider value={descriptionContext}>
        <BusinessTabs path={current} search={search}>
          <Suspense fallback={<p className="member-pending" role="status">加载中…</p>}><Outlet /></Suspense>
        </BusinessTabs>
      </MemberPageDescriptionContext.Provider>
    </div>
  </div>;
}
