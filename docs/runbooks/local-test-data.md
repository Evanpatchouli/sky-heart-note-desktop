# 本地月度送心测试数据

这套样本用于已有的本地 QA 部署。命令会核对团长、财务、派单人、团员和待替换客户的既有账号与四位 ID。适用的五个账号依次为 `qa_admin`、`qa_finance`、`qa_dispatch`、`qa_member` 和 `qa_customer`。目标库和团长身份须与原测试环境一致。

## 生成与复核

1. 先备份该 Compose 项目的 MongoDB、团员个人 SQLite 数据卷及原测试账号清单。私有账号计划与备份保存在仓库外，目录权限仅授予测试环境操作者。
2. 在仓库根目录执行下面的第一条命令，传入新的私有文件路径、最后一个北京自然日和批次名。名单包含随机昵称、四位 ID、各分组和每个新增账号的独立密码。每批只生成一次。
3. 在已部署的测试服务镜像中挂载版本一致的 `server/scripts/test-data`。从标准输入传入原计划并执行 `apply`。重复执行同一批会检查既有账号身份及订单的稳定编号，已导入的订单可继续用于测试。只有整批订单与账簿通过核对，才移除无业务引用的旧测试客户 `1ASX`。
4. 对同一份计划执行 `audit`，从数据库重新核对，保存输出中的 `MONTH_RESULT`。执行前按[部署手册](deployment.md)确认项目名、环境文件及数据卷。若中途退出，保留原计划重试。

已有月度样本升级后，用原私有计划直接执行下面的 `audit` 命令。可将升级前后 `audited.finance.closed`、`audited.finance.balances` 和 `audited.counts.settlementPostings` 对照核对。再次执行原批次 `apply` 时，完整的 500 单会返回 `seeded.existing = 500`、`seeded.inserted = 0`。

下面以 PowerShell 7 为例。`$privatePlan` 是私有 JSON 的绝对路径，`$composeEnv` 是该测试环境的配置文件，`$project` 是其 Compose 项目名。在项目根目录运行。

```powershell
node server/scripts/test-data/month.cjs plan $privatePlan 2026-11-26 sky-month-20261126
$scriptDir = (Resolve-Path 'server/scripts/test-data').Path
$fixtureArgs = @('compose', '-p', $project, '--env-file', $composeEnv, '--profile', 'mongo',
  'run', '--rm', '-T', '--no-deps', '--volume', "${scriptDir}:/app/server/scripts/test-data:ro",
  '-e', 'WEB_PUSH_VAPID_PUBLIC_KEY=', '-e', 'WEB_PUSH_VAPID_PRIVATE_KEY=', 'server',
  'node', 'scripts/test-data/month.cjs')
Get-Content -LiteralPath $privatePlan -Raw -Encoding utf8 | docker @fixtureArgs apply
if ($LASTEXITCODE -ne 0) { throw '样本导入失败，请保留计划并核对输出' }
Get-Content -LiteralPath $privatePlan -Raw -Encoding utf8 | docker @fixtureArgs audit
```

## 数据口径

- 四个原有账号沿用其 ID 和密码。新管理员拥有团员管理、抽成规则和订单监管权限。95 位新团员中有 9 位派单人。新管理员及其余 86 位团员使用不重复的 2–3 字中文昵称。
- 原派单人青绡与 9 位新增派单人各负责一组客户，前缀依次为 Q 青绡、A 安然、B 贝贝、C 初曦、D 嘀嗒、F 风云、G 故辞、H 花花、J 卷云、K 开开。每组至少 1 位，组内昵称从 1 连续编号。500 位客户各有 1 笔送心订单。
- 创建时间覆盖截至指定日期的 30 个北京自然日。订单预定最长 10 日，单日最多 20 次，同一成员在同一单的计划及实报每日最多 5 次。已履约部分留存成员、送心号、日报与实际到账记录。样本涵盖待派发、待承接、履约中、待结单和已结单。
- 每笔月度总单有一个固定编号的付费子单。审计会逐笔核对其约定、派发窗口、承接回执、执行份额和日报明细的归属。
- 新生成的冻结计算单采用 v7。数据迁移为历史样单补上子单关联，原 v6 计算单继续使用原哈希和结单引用。审计按各自版本读取原证据，逐字段核对金额、实绩和分录。待结单样本在升级后重新查看，可同时拥有 v6 和 v7 两份计算依据。
- 独立审计按原始日报、调整记录、冻结的结算依据及正式余额逐笔复算。实收与实退按收款记录汇总，确认结单后才计入派抽、团费及成员报酬。独立罚款分开列示。导入的历史派发不向现有用户补发推送。
