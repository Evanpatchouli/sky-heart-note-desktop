import { Suspense, useEffect, useState } from "react";
import { Link, Navigate, Outlet, useLocation } from "react-router";
import { useAuthSession } from "@sky-club/common/web-auth";
import { NavigationIcon, useMobileViewport } from "@sky-club/common/mobile-navigation";
import Header from "#/components/Header";
import MemberBrand from "#/components/MemberBrand";

const tabs = [
  { path: "/", title: "首页", icon: "home" },
  { path: "/claim-board", title: "接单", icon: "inbox" },
  { path: "/club/assignments", title: "我的", icon: "user" },
] as const;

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
  const active = current === "/" ? "/" : ["/claim-board", "/club/gift-claims", "/club/heart-claims", "/club/dispatch"].includes(current)
    ? "/claim-board" : "/club/assignments";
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
        to={path === "/" ? "/" : path === current ? current + search : rememberedMemberPath(id, path)}
        aria-current={path === active ? "page" : undefined}>
        <NavigationIcon name={icon} /><span>{title}</span>
      </Link>)}
    </nav>
    <div className="member-main">
      <Header />
      <Suspense fallback={<p className="member-pending" role="status">加载中…</p>}><Outlet /></Suspense>
    </div>
  </div>;
}
