import { useEffect, useState } from "react";
import * as UserManageAPI from "@/api/user-manage.api";
import * as RoleAPI from "@/api/role.api";
import {
  Alert,
  Button,
  Dropdown,
  Flex,
  Form,
  Input,
  message,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  type MenuProps,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import dayjs from "dayjs";
import {
  DeleteOutlined,
  MailOutlined,
  PhoneOutlined,
  RedoOutlined,
  WechatOutlined,
  UserOutlined,
  MoreOutlined,
} from "@ant-design/icons";
import type { PaginatedResult } from "@sky-club/common";
import { ListFilterBar, type ListFilterField } from "@sky-club/common/list-filters";
import { DEFAULT_PAGE_SIZE, lastPage, ListPagination } from "@sky-club/common/pagination";
import { ifFalsy } from "@/utils/value";
import USpan from "@/components/unimportant/uspan";
import UA from "@/components/unimportant/ua";
import { USER_ID_PATTERN } from "@sky-club/common";
import { useTitle } from "@evanpatchouli/react-hooks-kit";

type UserFilters = { id: string };
const userFilters: ListFilterField<UserFilters>[] = [{
  name: "id",
  label: "用户 ID",
  width: 180,
  control: <Input aria-label="按用户 ID 查询" placeholder="输入四位用户 ID" allowClear />,
  rules: [{
    validator: (_, value: string | undefined) => {
      const id = value?.trim().toUpperCase();
      return !id || USER_ID_PATTERN.test(id) ? Promise.resolve() : Promise.reject(new Error("用户 ID 必须由四位数字或字母组成"));
    },
  }],
}];

export default function UserManageView() {
  useTitle("用户管理 - WebApp");
  const [userQuery, setUserQuery] = useState({ page: 1, size: DEFAULT_PAGE_SIZE, id: "" });
  const [result, setResult] = useState<{ query: typeof userQuery; data?: PaginatedResult<UserManageAPI.ManagedUser>; error?: string }>();
  const current = result?.query === userQuery ? result : undefined;
  const [phoneModal, setPhoneModal] = useState({ open: false, userId: "" });
  const [emailModal, setEmailModal] = useState({ open: false, userId: "" });
  const [roleModal, setRoleModal] = useState({ open: false, userId: "" });
  const [phoneForm] = Form.useForm();
  const [emailForm] = Form.useForm();
  const [roleForm] = Form.useForm();

  const [roles, setRoles] = useState<RoleAPI.RoleSummary[]>([]);

  const loadData = (page?: number, size?: number, id?: string) => {
    setUserQuery((current) => ({
      page: page ?? current.page,
      size: size ?? current.size,
      id: id ?? current.id,
    }));
  };

  const handleMenuClick =
    (record: UserManageAPI.ManagedUser): MenuProps["onClick"] =>
    (info) => {
      switch (info.key) {
        case "bind_phone":
          setPhoneModal({ open: true, userId: record.id });
          phoneForm.setFieldsValue({ phone: record.phone || "" });
          break;
        case "bind_wechat":
          message.info("绑定微信功能尚未支持");
          break;
        case "bind_email":
          setEmailModal({ open: true, userId: record.id });
          emailForm.setFieldsValue({ email: record.email || "" });
          break;
        case "update_roles":
          setRoleModal({ open: true, userId: record.id });
          roleForm.setFieldsValue({
            roles: record.roles
              ? record.roles.map(role => role.id)
              : [],
          });
          break;
        case "reset_password":
          Modal.confirm({
            title: "确认重置密码",
            content: "确认重置该用户的密码吗？",
            onOk: async () => {
              const result = await UserManageAPI.resetPassword(record.id);
              if (!result.isSuccess()) { message.error(result.getMessage()); return; }
              Modal.info({ title: "密码已重置，请保存临时密码", content: result.getData()?.password });
              loadData();
            },
            okText: "确认",
            cancelText: "取消",
          });
          break;
        case "delete":
          Modal.confirm({
            title: "确认删除",
            content: "确认删除该用户吗？",
            onOk: async () => {
              await UserManageAPI.deleteUser(record.id);
              message.success("删除成功");
              loadData();
            },
            okText: "确认",
            cancelText: "取消",
          });
          break;
      }
    };

  const createItems = (record: UserManageAPI.ManagedUser): MenuProps["items"] => {
    return [
      {
        label: "绑定手机",
        key: "bind_phone",
        icon: <PhoneOutlined />,
      },
      {
        label: "绑定微信",
        key: "bind_wechat",
        icon: <WechatOutlined />,
      },
      {
        label: "绑定邮箱",
        key: "bind_email",
        icon: <MailOutlined />,
      },
      {
        label: "变更角色",
        key: "update_roles",
        icon: <UserOutlined />,
        disabled: record.is_bootstrap_admin,
      },
      {
        label: "重置密码",
        key: "reset_password",
        icon: <RedoOutlined />,
        disabled: record.is_bootstrap_admin,
      },
      {
        label: "删除",
        key: "delete",
        icon: <DeleteOutlined />,
        disabled: record.is_bootstrap_admin,
        danger: true,
      },
    ];
  };

  const columns: ColumnsType<UserManageAPI.ManagedUser> = [
    {
      title: "昵称与用户 ID",
      dataIndex: "nickname",
      fixed: "left",
      width: 200,
      render: (nickname, record) => (
        <Space size="small">
          {nickname || <UA>未设置昵称</UA>}
          <Typography.Text code>{record.id}</Typography.Text>
        </Space>
      ),
    },
    {
      title: "账号",
      dataIndex: "username",
      render: (text) => ifFalsy(text, <USpan>-</USpan>),
    },
    {
      title: "手机号",
      dataIndex: "phone",
      render: (text) => ifFalsy(text, <USpan>-</USpan>),
    },
    {
      title: "微信",
      dataIndex: "openid",
      render: (openid) =>
        openid ? <Tag color="green">已绑定</Tag> : <Tag>未绑定</Tag>,
    },
    {
      title: "状态",
      dataIndex: "status",
      render: (status) =>
        status ? <Tag color="green">已激活</Tag> : <Tag>未激活</Tag>,
    },
    {
      title: "角色",
      dataIndex: "roles",
      render: (roles: RoleAPI.RoleSummary[] | undefined) =>
        roles && roles.length > 0 ? (
          <Flex wrap="wrap" gap="small">
            {roles.map(role => (
              <Tag key={role.id} color="blue">
                {role.role_name}
              </Tag>
            ))}
          </Flex>
        ) : (
          <USpan>-</USpan>
        ),
    },
    {
      title: "注册时间",
      dataIndex: "register_at",
      render: (time) => (
        <>
          {time ? dayjs(time).format("YYYY-MM-DD HH:mm:ss") : <USpan>-</USpan>}
        </>
      ),
    },
    {
      title: "操作",
      render: (_, record) => {
        return (
          <Flex align="center" gap="small">
            <Button
              onClick={async () => {
                const resp = await UserManageAPI.getUserDetail(record.id);
                Modal.info({
                  title: "用户详情",
                  content: <pre>{JSON.stringify(resp.getData(), null, 2)}</pre>,
                  width: 600,
                });
              }}
            >
              详情
            </Button>
            <Button
              disabled={record.is_bootstrap_admin}
              onClick={async () => {
                await UserManageAPI.toggleUserStatus(record.id);
                message.success(record.status ? "已禁用" : "已启用");
                loadData();
              }}
            >
              {record.status ? "禁用" : "启用"}
            </Button>
            <Space.Compact>
              <Button>更多</Button>
              <Dropdown
                menu={{
                  items: createItems(record),
                  onClick: handleMenuClick(record),
                }}
                placement="bottomRight"
                arrow
              >
                <Button icon={<MoreOutlined />} />
              </Dropdown>
            </Space.Compact>
          </Flex>
        );
      },
    },
  ];

  useEffect(() => {
    let cancelled = false;
    const { page, size, id } = userQuery;
    UserManageAPI.queryUserPage({ page, size, id: id || undefined }).then((resp) => {
      if (cancelled) return;
      const data = resp.getData();
      if (!data) throw new Error(resp.getMessage());
      const end = lastPage(data.total, size);
      if (page > end) setUserQuery({ ...userQuery, page: end });
      else setResult({ query: userQuery, data });
    }).catch(() => { if (!cancelled) setResult({ query: userQuery, error: "用户加载失败" }); });
    return () => { cancelled = true; };
  }, [userQuery]);

  useEffect(() => {
    void RoleAPI.queryAllRoles({ withPermission: false }).then((resp) => {
      setRoles(resp.getData() || []);
    }).catch(() => { void message.error("角色选项加载失败"); });
  }, []);
  return (
    <Flex vertical gap="small">
      <ListFilterBar<UserFilters> label="用户筛选" values={{ id: userQuery.id }} defaults={{ id: "" }} fields={userFilters}
        onSearch={({ id }) => loadData(1, undefined, id.trim().toUpperCase())} onClear={() => loadData(1, undefined, "")}
        onRefresh={() => loadData()} refreshing={!current} />
      {current?.error && <Alert type="error" title={current.error} />}
      <Table
        loading={!current}
        dataSource={current?.data?.list ?? []}
        rowKey={"id"}
        columns={columns}
        scroll={{ x: "max-content" }}
        pagination={false}
      />
      <ListPagination label="用户分页" pageSize={userQuery.size} page={userQuery.page} total={current?.data?.total ?? 0}
        disabled={!current} onChange={(page, size) => loadData(page, size)} />
      <Modal
        title="更新手机号"
        open={phoneModal.open}
        onCancel={() => setPhoneModal({ open: false, userId: "" })}
        onOk={async () => {
          const values = await phoneForm.validateFields();
          await UserManageAPI.updatePhone(phoneModal.userId, values.phone);
          message.success("手机号更新成功");
          setPhoneModal({ open: false, userId: "" });
          loadData();
        }}
        okText="确认"
        cancelText="取消"
      >
        <Form form={phoneForm} layout="vertical">
          <Form.Item
            name="phone"
            label="手机号"
            rules={[{ required: true, message: "请输入手机号" }]}
          >
            <Input placeholder="请输入手机号" />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title="更新邮箱"
        open={emailModal.open}
        onCancel={() => setEmailModal({ open: false, userId: "" })}
        onOk={async () => {
          const values = await emailForm.validateFields();
          await UserManageAPI.updateEmail(emailModal.userId, values.email);
          message.success("邮箱更新成功");
          setEmailModal({ open: false, userId: "" });
          loadData();
        }}
        okText="确认"
        cancelText="取消"
      >
        <Form form={emailForm} layout="vertical">
          <Form.Item
            name="email"
            label="邮箱"
            rules={[
              { required: true, type: "email", message: "请输入有效的邮箱" },
            ]}
          >
            <Input placeholder="请输入邮箱" />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title="更新角色"
        open={roleModal.open}
        onCancel={() => setRoleModal({ open: false, userId: "" })}
        onOk={async () => {
          const values = await roleForm.validateFields();
          await UserManageAPI.updateRoles(roleModal.userId, values.roles);
          message.success("角色更新成功");
          setRoleModal({ open: false, userId: "" });
          loadData();
        }}
        okText="确认"
        cancelText="取消"
      >
        <Form form={roleForm} layout="vertical">
          <Form.Item
            name="roles"
            label="角色"
            rules={[{ required: true, message: "请选择角色" }]}
          >
            <Select
              mode="multiple"
              placeholder="请选择角色"
              options={roles.map((role) => ({
                label: role.role_name,
                value: role.id,
              }))}
            />
          </Form.Item>
        </Form>
      </Modal>
    </Flex>
  );
}
