import { useEffect, useState } from "react";
import * as RoleAPI from "@/api/role.api";
import type { PaginatedResult } from "@sky-club/common";
import { DEFAULT_PAGE_SIZE, lastPage, ListPagination } from "@sky-club/common/pagination";
import { Alert, Button, Input, Table, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import USpan from "@/components/unimportant/uspan";
import { ifFalsy } from "@/utils/value";
import Flex from "@/components/Flex";
import { useTitle } from "@evanpatchouli/react-hooks-kit";

type Role = RoleAPI.Role;

export default function RoleView() {
  useTitle("角色管理 - WebApp");
  const [query, setQuery] = useState({ page: 1, size: DEFAULT_PAGE_SIZE, q: "" });
  const [result, setResult] = useState<{ query: typeof query; data?: PaginatedResult<Role>; error?: string }>();
  const current = result?.query === query ? result : undefined;

  const columns: ColumnsType<Role> = [
    {
      title: "角色名称",
      dataIndex: "role_name",
      fixed: "left",
      width: 120,
      render: (text) => ifFalsy(text, <USpan>-</USpan>),
    },
    {
      title: "角色编码",
      dataIndex: "role_code",
      width: 180,
      render: (text) =>
        text ? <Tag color="blue">{text}</Tag> : <USpan>-</USpan>,
    },
    {
      title: "角色描述",
      dataIndex: "description",
      width: 300,
      render: (text) => ifFalsy(text, <USpan>-</USpan>),
    },
    {
      title: "所有权限",
      dataIndex: "permissions",
      render: (permissions: Role["permissions"], record: Role) =>
        permissions && permissions.length > 0 ? (
          <Flex wrap="wrap" gap="small">
            {permissions.map((perm) => (
              <Tag key={record.id + perm.id}>{perm.perm_name}</Tag>
            ))}
          </Flex>
        ) : (
          <USpan>-</USpan>
        ),
    },
  ];

  useEffect(() => {
    let active = true;
    RoleAPI.queryRolePage(query).then(resp => {
      if (!active) return;
      const data = resp.getData();
      if (!data) throw new Error(resp.getMessage());
      const end = lastPage(data.total, query.size);
      if (query.page > end) setQuery({ ...query, page: end });
      else setResult({ query, data });
    }).catch(() => { if (active) setResult({ query, error: "角色加载失败" }); });
    return () => { active = false; };
  }, [query]);

  return (
    <div>
      <Input.Search aria-label="搜索角色名称或编码" placeholder="角色名称或编码" maxLength={80} allowClear
        enterButton="查询" style={{ maxWidth: 320, marginBottom: 12 }}
        onSearch={q => setQuery({ ...query, q: q.trim(), page: 1 })} />
      {current?.error && <Alert type="error" title={current.error} action={<Button onClick={() => setQuery({ ...query })}>重试</Button>} />}
      <Table
        dataSource={current?.data?.list ?? []}
        loading={!current}
        rowKey={"id"}
        columns={columns}
        pagination={false}
        scroll={{ x: 700 }}
      />
      <ListPagination label="角色分页" pageSize={query.size} page={query.page} total={current?.data?.total ?? 0} disabled={!current}
        onChange={(page, size) => setQuery({ ...query, page, size })} />
    </div>
  );
}
