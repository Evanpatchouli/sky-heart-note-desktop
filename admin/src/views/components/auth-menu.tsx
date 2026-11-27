import { Menu, type MenuProps } from "antd";
import { Link, useLocation } from "react-router";
import { DashboardOutlined, UserOutlined } from "@ant-design/icons";

type MenuItems = NonNullable<MenuProps["items"]>;

function linkItems(items: MenuItems): MenuItems {
  return items.map(item => {
    if (!item) return item;
    if ("children" in item) return { ...item, children: linkItems(item.children ?? []) };
    if (!("label" in item) || typeof item.key !== "string") return item;
    return { ...item, label: <Link to={item.key}>{item.label}</Link> };
  });
}

export function AuthMenu({ additionalItems = [] }: { additionalItems?: MenuItems }) {
  const { pathname } = useLocation();
  const segments = pathname.split("/").filter(Boolean);
  const items = linkItems([
    { key: "/dashboard", icon: <DashboardOutlined />, label: "仪表盘" },
    ...additionalItems,
    {
      key: "/system", icon: <DashboardOutlined />, label: "系统管理",
      children: [
        { key: "/system/role", icon: <UserOutlined />, label: "角色管理" },
        { key: "/system/user", icon: <UserOutlined />, label: "用户管理" },
      ],
    },
    { key: "/permission-demo", icon: <UserOutlined />, label: "权限示例" },
  ]);
  return <Menu theme="dark" mode="inline" selectedKeys={[pathname]}
    defaultOpenKeys={segments.length > 1 ? ["/" + segments[0]] : []} items={items}
    onClick={({ domEvent }) => {
      // Ant Menu also handles Enter when arrow-key navigation focuses the row.
      if (domEvent.type === "keydown" && domEvent.target === domEvent.currentTarget) {
        domEvent.currentTarget.querySelector("a")?.click();
      }
    }} />;
}
