import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { Alert, Avatar, Button, Dropdown } from "antd";
import { DownOutlined, LogoutOutlined, UserOutlined } from "@ant-design/icons";
import { appNames, useAppLinks, useAuthSession, useSessionActions } from "@sky-club/common/web-auth";
import MemberBrand from "#/components/MemberBrand";
import { employeeRequest } from "#/service/request";
import DispatchNotices from "./DispatchNotices";
import Timenow from "./timenow";

export default function Header({ title, description }: { title: string; description?: string }) {
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const user = useAuthSession();
  const appLinks = useAppLinks("employee", user.token);
  const [club, setClub] = useState<{ token: typeof user.token; canDecideAdjustments: boolean }>();
  const { logout, loggingOut, logoutError } = useSessionActions();
  const name = user.nickname || user.username || "我的账号";
  const role = user.roles.includes("admin") ? "管理员" : "团员";

  useEffect(() => {
    if (!menuOpen) return;
    const controller = new AbortController();
    employeeRequest<{ canDecideAdjustments: boolean } | null>("club", "GET", undefined, controller.signal)
      .then(info => {
        if (!controller.signal.aborted) setClub(info ? { token: user.token, canDecideAdjustments: info.canDecideAdjustments } : undefined);
      }).catch(() => { if (!controller.signal.aborted) setClub(undefined); });
    return () => controller.abort();
  }, [menuOpen, user.token]);
  const membership = club?.token === user.token ? club : undefined;

  return (
    <header className="member-appbar">
      <div className="member-appbar__row">
        <div className="member-appbar__identity">
          <div className="member-appbar__brand"><MemberBrand compact /></div>
          <h1 className="member-appbar__title">{title}</h1>
          {description && <span className="member-appbar__description" title={description}>{description}</span>}
        </div>
        <div className="member-appbar__account">
          <Timenow />
          <DispatchNotices key={user.token} />
          <Dropdown
            trigger={["click"]}
            placement="bottomRight"
            open={menuOpen}
            onOpenChange={setMenuOpen}
            menu={{
              "aria-label": "账户操作",
              items: [
                {
                  key: "identity",
                  type: "group",
                  label: <span className="member-account-label">
                    <strong>{user.username || name}</strong><span>{role}</span>
                  </span>,
                  children: [
                    { key: "club-operations", label: "俱乐部运营" },
                    ...(membership?.canDecideAdjustments ? [{ key: "financial-adjustments", label: "调整审批" }] : []),
                    ...(membership ? [{ key: "balance", label: "个人余额" }] : []),
                    ...appLinks.map(link => ({ key: `app:${link.app}`, label: <a href={link.origin}>前往{appNames[link.app]}</a> })),
                    { key: "logout", icon: <LogoutOutlined />, label: "退出登录", disabled: loggingOut },
                  ],
                },
              ],
              onClick: ({ key }) => {
                if (key === "club-operations") {
                  setMenuOpen(false);
                  void navigate("/club/operations");
                }
                if (key === "financial-adjustments" || key === "balance") {
                  setMenuOpen(false);
                  void navigate(`/club/${key}`);
                }
                if (key === "logout") {
                  setMenuOpen(false);
                  void logout();
                }
              },
            }}
          >
            <Button type="text" className="member-appbar__user" aria-label={`账户菜单，${name}`}
              aria-haspopup="menu" aria-expanded={menuOpen} loading={loggingOut}>
              <Avatar className="member-appbar__avatar" size={32} icon={<UserOutlined />} />
              <span className="member-appbar__name">{name}</span>
              <DownOutlined className="member-appbar__chevron" />
            </Button>
          </Dropdown>
        </div>
      </div>
      {logoutError && <Alert type="error" showIcon role="alert" title={logoutError} />}
    </header>
  );
}
