# 部署与回滚

## 首次部署

使用 Linux、Git、Bash、Docker Compose v2.20.2 或更高版本。根 [Compose](../../docker-compose.yml) 构建四个 Nginx 静态站点和一个 NestJS 镜像，应用镜像记录 Git revision。新环境的 Compose 项目、默认 MongoDB 库名和业务数据库账号均为 `sky-club`。

从[根环境示例](../../.env.example)创建 `.env`，权限设为 `600`。配置 `SESSION_SECRET` 和首次建库的 `BOOTSTRAP_ADMIN_PASSWORD`。内置 MongoDB 使用 `COMPOSE_PROFILES=mongo`、`MONGO_ROOT_PASSWORD` 和 `DB_MONGO_PASSWORD`。外部 MongoDB 使用实际连接串、凭据和网络。配置前端构建时的 `VITE_APP_API_BASE_URL` 及四个 `*_ORIGIN`，生产应用通过同站点下的独立 HTTPS 域名访问。设备提醒的 VAPID 私钥仅配置在 API 环境。

```sh
docker compose config --quiet
./deploy-all.sh
docker compose ps
curl -fsS http://localhost:8793/api/site
```

使用内置 MongoDB 时依次启动 MongoDB、API 和前端。启用 `MIGRATE_ON_START=true` 时 API 在启动时迁移数据。空库启动后按[首次启用俱乐部运营](../../README.md#首次启用俱乐部运营)配置团长。

## Eotion 部署

使用 [Eotion Compose 覆盖文件](../../docker-compose.eotion.yml)接入现有的 MongoDB 和边缘 Nginx。边缘代理将 API 转发给 `sky-club-api:8793`，四个前端分别转发给 `sky-club-admin`、`sky-club-employee`、`sky-club-client` 和 `sky-club-site` 的 80 端口。环境变量和网络配置见[接入 Eotion 使用的生产网络](../../README.md#接入-eotion-使用的生产网络)。

## 发布检查与回滚

在仓库根目录运行 `docker compose --env-file .env.example config --quiet` 校验基础配置。Eotion 配置可用 `docker compose --env-file .env.example -f docker-compose.yml -f docker-compose.eotion.yml config --quiet` 校验。实际发布时使用部署环境复查配置及数据卷。全量脚本拉取配置的上游并等待健康检查。固定版本使用 `DEPLOY_SKIP_PULL=1`，单端发布使用对应的 `deploy-*.sh`。修改公共 API 地址后全量构建四个前端。

上线后核对 `docker compose ps`、公网 HTTPS 域名、`GET /api/site` 的名称和三端登录。涉及业务时用测试账号走查对应订单流程，涉及 Web Push 时确认通知跳转。失败先查 `docker compose logs --tail=100 <服务>`。

送心实时接单需要同时发布 API 和团员端。边缘代理须把 `/api/gift-live/` 的 WebSocket Upgrade 转发给 API。当前实时推送使用单个 API 进程内的房间，部署多个副本前需配置跨副本 Socket.IO 适配器，再验证不同实例间的消息转发。

执行候选确认迁移 `v5` 前，先停下仍按旧规则写入的 API 实例。启用 `MIGRATE_ON_START` 时由新版 API 启动执行，也可使用 `pnpm --dir server migrate`。

回滚时使用上一可用版本和原部署配置运行 `DEPLOY_SKIP_PULL=1 ./deploy-all.sh`，再核对版本、数据卷和登录。独立 API Compose 使用同版本的 `server/redeploy.sh`，切回旧容器前先释放端口。涉及数据迁移时先确认旧版本能否读取迁移后数据。需要恢复时使用已核对的部署前备份，并保留迁移后的副本供比对。

### 送心总订单迁移

先备份当前 MongoDB，记录按次总订单数、日报数与已结单数，再停止旧版 API 写入。保留 MongoDB 与团员 SQLite 数据卷，部署同一提交的 API、管理端、团员端及客户端。开启 `MIGRATE_ON_START=true` 的 API 会执行 `v6`；独立运行迁移时可用 `pnpm --dir server migrate`。

`v6` 在原总单内写入单段子单及其固定编号，并给已有派发、承接和日报补关联。单段样本对应一张子单，组合样本逐项还原。迁移先写日报关联，最后写入该总单的子单清单，中断后可重新执行。旧按颗记录和已冻结的结账凭据可按原编号读取。

在 MongoDB 中核对 `migrations` 的 `v6` 状态为 `success`，按次总单均有 `giftSuborders.0`，迁移前后的订单、日报和已结单数相符。本地月度样本另按[逐单审计](local-test-data.md)核对已收已退、实绩、冻结凭据与账簿。回滚涉及新增子单、部分停送或退款时，保全新数据后按部署前备份恢复配套的数据库与应用版本。
