import { useLoginStore } from "@/auth/store";
import { useEmit } from "@/hooks/useEmitter";
import type { Nullable } from "@sky-club/common";
import { appNames, useAppLinks, type AppSession, type WebApp } from "@sky-club/common/web-auth";
import { createStyles } from "@/utils/style.util";
import { Dropdown, Avatar, type MenuProps } from "antd";
import { useMemo } from "react";

const useItems = (props: {
  emitter: ReturnType<typeof useEmit>;
  userInfo?: Nullable<Omit<AppSession, "token">>;
  links: { app: WebApp; origin: string }[];
}) => {
  return useMemo(() => {
    const items: MenuProps["items"] = [
      {
        key: "nickname",
        label: props.userInfo?.nickname,
      },
      ...props.links.map(link => ({ key: `app:${link.app}`, label: <a href={link.origin}>前往{appNames[link.app]}</a> })),
      {
        key: "logout",
        label: "退出登录",
        onClick: () => props.emitter.emit("user.logout"),
      },
    ];
    return items;
  }, [props]);
};

export default function UserAvatar() {
  const emitter = useEmit();
  const { userInfo, token } = useLoginStore();
  const links = useAppLinks("admin", token);
  const items = useItems({ emitter, userInfo, links });
  return (
    <Dropdown menu={{ items }} placement="bottomRight" arrow>
      <Avatar style={styles.avatar}>{formatName(userInfo?.nickname)}</Avatar>
    </Dropdown>
  );
}

const formatName = (name?: string | null) => {
  if (!name) return "U";
  if (name === "超级管理员") return "管";
  return name.slice(0, 1);
};

const styles = createStyles({
  avatar: {
    backgroundColor: "dodgerblue",
    cursor: "pointer",
  },
});
