# 俱乐部共享订单 API

共享送心订单与俱乐部成员关系保存在服务端使用的 MongoDB 中。团员端的个人预约和送心号仍使用各团员自己的 SQLite 库。业务场景见[俱乐部业务说明](club-business.md)和[送心细则](heart-delivery.md)。

## 业务口径与现有协议

正式送心规则以[送心业务细则](heart-delivery.md)为准。下文记录现有 API 及页面行为，标为旧计量的部分随[对应任务](todo.md)适配并重新验收。

| 涉及的现有字段或流程 | 正式业务要求 |
| --- | --- |
| 建单 `requestedHearts`、报价分段 `hearts` 与 `giftHearts`、派发和领取颗数 | 每段独立记录每次单价、段总次数和段日量，团员分工记录本人每日负责次数与预期执行时段。全单总量、可领与交付余量均按赠送次数计。建单预计实收与接单实际实收是独立的爱心颗数，现金实收另记金额 |
| 每颗 `unitPriceCents` 和抽成 `basis` | 爱心单价、每次派抽和每次团抽统一按赠送次数计算。整单沿用首段的每次派抽与团抽快照，原单追加段使用相同金额。后台团抽调整只影响全新订单。原始字段及已派发快照按历史语义读取 |
| 日报 `giftTimes`、`receivedHearts` 与按到账抵扣的进度 | 实际赠送次数更新履约进度，实际到账颗数字段和历史明细保留。实际未知时记为未知。补报及未入账日报更正提交即生效，保留前后值、经办人、时间和原因 |
| 跨期试算、退款与结算 | 已付未送次数的约定单价变化时计算拟价差。停送时按确认报价的未履约付费明细核算应退爱心款，实退另记。未结单时可在原单追加独立计价段，原段义务与价格可追溯。结算按实际履约次数和适用单价、派抽、团抽核算 |

### 总订单和单段送心子订单

`orderId` 标识一次交易，`suborderId` 标识其中一张履约子单。子单嵌入 `club_orders.giftSuborders`，与总单在同一个 MongoDB 文档内更新，适用于单节点部署。一个收心账号、一次整单用券和首次派发的抽成规则由各子单共用。金额优惠按确认报价分至各付费次数，已冻结的收款、计算单与结单流水各有原始依据。

| 操作 | 协议 |
| --- | --- |
| 创建 | 客户端 `POST /api/client/orders` 和团员端 `POST /api/employee/club/orders` 均可提交 `suborders`。每项填写 `period`、`paidGiftTimes`、`dailyGiftTimes`，可成对填写 `startDate`、`endDate`。服务端汇总总次数与预计到账。普通单可继续只填 `requestedGiftTimes`。 |
| 报价 | 派单的 `suborders` 返回子单编号和约定，`suborderPlanConfirmed` 表示建单时已逐项约定。保存报价时 `giftSegments[].suborderId` 指向原子单，灵活报价中新增的行可传 `null`。核款后，子单沿用总单锁定的折扣分摊与各自原单价。 |
| 派发与日报 | 首次 `POST .../publish` 可在 `giftDispatchSegments` 中只选一张。后续在 `POST .../gift-dispatch` 配置其他子单。派发、候选、领取、改派和日报可用 `suborderId`，历史请求可沿用原段序号。本人同一执行账号、业务日和总单只提交一份首报，行明细分别指向子单。 |
| 履约与售后 | 客户的 `deliveryProgress.segments` 与派单人的 `GET .../fulfillment` 按 `suborderId` 返回已送、余量、履约状态、可否停送及停送依据。客户 `POST .../suborders/:suborderId/termination` 确认停送，派单人通过同路径登记变更原因，通过 `.../termination/refunds` 登记该子单实退。 |
| 续单、改价与结单 | 已核款续单生成新子单。改价试算可传原 `suborderId`，实补后生成的子单以 `sourceSuborderId` 指回原约定。整单停送只核算其余尚未单独停送的部分。总单汇总每张子单的实绩和退款，在金额核平后统一入账。 |

读端的子单 `kind` 取 `paid`（初次付费）、`promotion`（促销赠送）、`continuation`（续单）或 `adjustment`（改价续送）。旧报价和派发协议保留段序号供已有调用重放。当前操作和关联使用子单编号。[业务算例](heart-delivery.md#订单分段) · [迁移步骤](runbooks/deployment.md#送心总订单迁移)

## 初始化俱乐部

每套安装使用同一个俱乐部。API 从空库启动时保存 `CLUB_NAME` 或默认值「Sky Club」。此后由本团有效团长在团员端修改名称，重启与其他 API 实例沿用数据库中的值。

按[首次启用俱乐部运营](../README.md#首次启用俱乐部运营)为拥有团员端准入的启用账号运行一次 `init-leader <四位用户ID>`。团长登录团员端，从「账户菜单 → 俱乐部运营」维护成员和授权。副团长职务由团长调整。派单标记与职务各自独立。停用成员会清空其运营授权，并保留历史订单归属。恢复后可重新授予所需权限。

老板主动指定与系统随机指定均限本俱乐部有效且带“派单”标记的团员。无候选时创建待分配订单，之后新增候选不会改变原订单。团长或副团长从团员端「派单 → 待分配订单」选择任一有团员端准入的本俱乐部有效成员，带“派单”标记者优先显示。手工分配只确定本单派单人。分配前老板可在本人订单详情取消。

取消与分配同时提交时只有一项生效。建单重试取回原单，不重新选人。取消及分配重试取回原决定，即使订单已进入下一阶段。在当前标签页未收到分配回执时，「待分配订单」保留「重试本次分配」入口。订单记录客户端来源、客户、原建单请求和归属方式，手工决定另外记录操作人、时间与请求标识。分配后仍由当单派单人在「派单」核款并主动派发。[正式归属规则](club-business.md#订单来源)

## 客户端下单入口

客户从客户端「下单」或直接打开 `/order` 进入本团表单。团员在「派单」可复制完整的客户端地址，例如 `https://client.example.com/order`。客户填写接收游戏账号、赠送次数，可另填期望交付时段与预计实收爱心颗数。视口宽度小于 600px 时，底部提供「订单」「下单」「我的」。本人订单详情使用 `/order-detail?order=<订单ID>`。

没有合格候选时，客户可以提交待分配订单。网络结果不明时，客户端在当前标签页按客户账号保留原请求和未提交草稿，点击「重试本次提交」可取回已创建的订单。

客户端「我的」通过 `GET /api/client/club/account-summary` 汇总本人送心、代跑和陪玩订单。返回订单数、累计净付分值字符串 `netPaidCents`、历史金额待核笔数 `unknownCashOrders` 和本人待处理事项。已确认的补款、退款与现金更正按有效金额计算。点击待办进入对应业务订单。送心详情通过 `GET /api/client/club/order-activity/:orderId` 获取本人已核验订单按业务日汇总的次数和到账颗数。

团员端通过 `GET /api/employee/club/orders?responsibility=dispatcher&dispatchFilter=pending` 筛出本人待派发订单，`dispatchFilter=change` 筛出含改价、历史人工核价等记录的订单，筛选在分页前执行。承接成员可用派单人和游戏账号检索本人分工。兼任该单派单人时可查看该单客户的平台身份。

三端账户菜单从 `GET /api/user/applications` 读取当前账号可访问的应用及部署地址，目标端独立验证会话。

## 俱乐部运营权限

有效团长默认可办理成员管理和每次团抽配置。团长在「俱乐部运营」查看有效团员，逐项授予或收回业务权限，并可授予或收回副团长职务。副团长可按职务分配待分配订单，办理运营事项时按明确授予的权限执行。财务明细始终按财务权限或订单本人的具体职责读取。

| 权限码 | 用途及准入 |
| --- | --- |
| `CLUB_MEMBERS_MANAGE` | 在团员端维护本团启用成员、普通成员停用状态及派单候选标记。管理端会话也可查看本团成员及调整派单候选标记。 |
| `CLUB_COMMISSION_MANAGE` | 在团员端或管理端读取和更新每次团抽。管理端的优惠设置沿用此权限。 |
| `CLUB_ORDERS_READ` | 通过管理端会话读取本团订单的监管视图。与团抽配置权限合用可读已派发订单的规则摘要。 |
| `CLUB_FINANCE_READ` | 通过管理端会话读取相应财务明细。 |
| `CLUB_WITHDRAWAL_PAY` | 在管理端查看获批提现并登记实际线下付款。由团长授予负责付款的管理端账号。 |

管理端准入由平台角色管理。每次业务请求实时核对当前账号的有效成员身份、职务和所需单项权限。授予或收回在已登录账号的下次请求生效。仅团长可修改名称、管理授权和副团长职务。

| 方法 | 路径 | 操作 |
| --- | --- | --- |
| `GET` | `/api/employee/club` | 有效团员读取本团名称、客户端下单链接和本人运营能力。无有效成员身份时返回空值。 |
| `PATCH` | `/api/employee/club/name` | 团长提交 `{ name }`，去除首尾空白后为 1 至 80 个字符。 |
| `GET` | `/api/employee/club/members` | 获成员管理权限的团员读取本团成员。 |
| `PUT` | `/api/employee/club/members/:userId` | 提交 `{ active }`。添加或恢复具备团员端准入的账号，或停用普通成员。 |
| `PATCH` | `/api/employee/club/members/:userId/dispatcher` | 提交 `{ dispatcher }` 更新有效成员的派单候选标记。 |
| `GET`、`PATCH` | `/api/employee/club/commission-rule` | 获团抽配置权限的团员读取或提交 `{ expectedVersion, clubFeeCents }`。首次配置的预期版本为 0。 |
| `GET` | `/api/employee/club/authorizations` | 团长读取有效团员的职务、权限及可授予的权限。 |
| `PATCH` | `/api/employee/club/authorizations/:userId/permission` | 团长提交 `{ permission, granted }`。 |
| `PATCH` | `/api/employee/club/authorizations/:userId/deputy` | 团长提交 `{ deputy }`，授予或收回副团长职务。 |
| `GET` | `/api/admin/club` | 读取本团名称及当前账号在管理端可用的业务权限。 |

后台「团员管理」通过 `GET /api/admin/club/members` 读取成员和派接单计数，`q` 检索昵称或四位 ID，`dispatcher=marked|unmarked` 筛选派单标记，`sort` 可按 ID、派单数或承接数排序。`GET /api/admin/club/members/:userId/orders` 分页读取来源订单，`PATCH /api/admin/club/members/:userId/dispatcher` 保存候选标记。三个业务共用成员身份。

财务授权账号通过 `GET /api/admin/club/finance/overview` 查看全团收款与结单汇总，`GET /api/admin/club/finance/ledger` 读取账簿。流水可按 `account=all|club|member` 及成员编号 `memberUserId` 筛选。显示的余额始终计算完整账户的流水。原分录与后续更正分别保留。

正式列表的分页器位于表格或列表下方右侧。页码从 1 开始，每页可选 10、20、50 或 100 条。更改筛选或每页条数后返回第 1 页。俱乐部列表的新调用使用 `page`、`pageSize`，`total` 是当前账号在所有筛选条件下的完整条数。原有 `after`、`limit` 调用继续按游标读取。罚款清单可按 `status=pending|approved|rejected` 筛选。送心员的承接表格与列表支持按本人可见字段搜索和全量排序，时间轴、日历和看板使用同权限的 `assignmentView=overview` 获取完整本人排期。

列表筛选工具栏按字段设置输入宽度，标签位于控件上方。右侧的放大镜提交当前填写的条件，清空按钮恢复默认条件，两者均回到第一页。刷新按钮按已生效条件重读当前页，尚未提交的编辑会保留。

高级条件和当前宽度放不下的字段可从搜索左侧的箭头打开。在浮层内输入后可以直接按 Enter 搜索，也可收起后继续编辑其他条件。箭头徽标统计当前已填写的扩展字段，日期范围计作一项。Esc 或点击外部可收起浮层。

## 按次派发、承接和注册邀请

团员端的页面标题显示在顶部栏，俱乐部名称作为页说明放在标题右侧。接单、派单和我的承接从内容区的「送心／代跑／陪玩」选项卡切换业务，订单链接仍可直接定位对应业务。桌面送心接单页的订单列表、聊天记录和候选名单各自滚动，聊天输入框和订单分页始终可见。代跑和陪玩的桌面接单页分别滚动列表和详情。

「派单 → 送心」在桌面默认打开看板，按「履约中」「异常」「已结单」分为三列，各列可独立翻页。窄屏默认显示列表，两种视图均可切换。草稿等尚未派发的订单可通过「待派发」查看。有分配权限的团员可展开「待分配订单」。派单人可按订单标题、收心号或完整订单号查找自己的订单，也可按来源筛选。履约异常默认核对至最近一个已结束的北京业务日，停送、改价待处理等订单也归入异常，已经正式结单的订单优先归入「已结单」。桌面点击订单打开右侧详情抽屉，窄屏进入详情页，关闭或返回时保留列表状态。

团员端新版派发提交 `manualSelection: true`。团员在接单页直接报日量，每人每段只入列一次。重试原报数不会增加名单项或改变顺序。顺序按服务端首次成功写入排列。派单人可以逐一选择，或按顺序选够，尾位按实际剩余日量和总量截取。确认后按同一分工写入正式份额并锁定公开候选，转派仍从订单管理办理。启动迁移 `v5` 将已派发旧按次单剩余的公开份额转入候选确认流程。原承接、回执、日报和定向邀约继续按原记录办理。`specialRequirements` 供接单区展示派单人填写的特殊要求。

普通单的团员只需报一次日量，派单人一次确认后，分工覆盖该段整个约定执行窗。例如日量 10 分给三人日 3、日 5、日 2，后续按已确认的分工送心，从「我的」关联账号与记录实绩。订单列表显示约定日量及报数缺口。约定日 5 而仅有一人报日 1 时显示「缺 4」。缺口衡量候选报数的覆盖程度，确认时按实际可分日期和余量核算。

接单区通过 `/api/gift-live` 的 Socket.IO WebSocket 接收订单变更通知并重读可见数据。每笔订单使用独立聊天房间，团员只能加入其有权查看的订单。聊天支持文本和 500 KB 以内的 PNG、JPEG 或 WebP，Enter 发送，Shift+Enter 换行。服务器仅向当前订阅者转发，消息和未读保存在该浏览器的 IndexedDB 中。不在线或未订阅时的消息无法补收，清除浏览器数据后无法恢复。本地消息最多保留最近 300 条且总量约 2 MB。

已经确认分配的计价段，从 `GET /api/employee/club/gift-claims/:orderId/candidates` 读取候选快照。仍开放的段继续通过 Socket.IO 同步候选变更。订单聊天使用原房间。

在团员端的「派单」核对已付报价，选择「正式派发」，为每段填写执行日期。每段可保留公开份额，也可为本团有效团员填写每日负责次数和各自的预期窗口。仅定向时须覆盖该段全部次数。通过旧版接口已核款并正式派发的按次订单，由原派单人在「按次派发与分工」补配。原派发状态、抽成和收款继续沿用。兼容补配沿用原派发记录。

普通单只有一个付费报价段时，可在报价页填写预计完成天数，界面按本段付费次数除以天数向上取整设置日量；日量仍可手动修改，促销赠送段另行排期。页面依次提示报价、登记实收和正式发布。正式发布前仍核对实收及抽成规则，收款日期和金额由派单人根据实际转账填写。

「按次接单」只列已派发且有公开份额或本人份额的订单。团员可填每日能赠送的次数，系统按领取顺序和逐日余量发放，预留的定向份额由受邀团员主动确认。同段仍有公开余量时，团员可提高本人申报总日量，系统只按新增日量分配。即使是本单派单人，也可领取公开份额或确认指定给自己的份额。双倍期预计到账、接单时实收爱心及现金实收分别记录。接单实收可留空，`0` 颗表示已记录为零。

派单人可在履约监督查看各接单人的累计进度，并复制包含全单及各人的进度文字；按历史业务日查询时复制的内容标明截止日期。整单份额均已承接时，分工页提醒派单人线下建群并发送群码。系统当前不保存群码，也不判断成员是否已经入群。

本单派单人可把尚未送出的次数全部或部分改派给本团另一位有效团员，接手人确认后获得该段的相应份额。已送次数按同一份额的最新日报版本核对，原日报和人员归属保留。改派网络结果不明时，可在原订单重试同一次请求。

有效团员可在「派单」生成本团注册邀请。链接有效期为 24 小时，仅限创建一个新账号，直接进入该俱乐部的普通团员身份。新团员设置登录凭据并入团后可在团员端登录，派单人刷新选人列表后可选到该账号。

| 方法 | 挂在 `/api` 下的路由 | 操作 |
| --- | --- | --- |
| `POST` | `/employee/club/orders/:orderId/publish` | 原发布字段可附带 `giftDispatchSegments`，每项含 `segmentIndex`、`startDate`、`endDate`、`openToClaim` 和 `directed`。定向项含 `userId`、`dailyGiftTimes`、`startDate`、`endDate`。 |
| `GET`、`POST` | `/employee/club/orders/:orderId/gift-dispatch` | 当单派单人读分工或补配未配置的已付段。补配提交 `{ requestId, segments }`，每项与正式派发分工的结构相同。 |
| `GET` | `/employee/club/gift-claims`、`/employee/club/gift-claims/:orderId` | 读取当前团员可见的按次派单。定向份额和已领取详情按身份裁剪，执行日期相连且日量相同的记录合并显示。 |
| `POST` | `/employee/club/gift-claims/:orderId` | 公开提交 `{ requestId, segmentIndex, kind: "public", dailyGiftTimes }`。定向提交 `{ requestId, segmentIndex, kind: "directed", offerId }`。两种承接均可传 `actualReceivedHearts`。回执包含获分 `giftTimes` 和 `dailyGiftTimes`。正份额另有 `shareId`。 |
| `POST` | `/employee/club/orders/:orderId/gift-dispatch/reassign` | 提交 `{ requestId, shareId, userId, giftTimes? }`。省略次数时改派全部未送次数，返回给新团员的待确认定向份额。 |
| `GET` | `/employee/club/gift-candidates` | 查询团内当前可接单的有效成员。 |
| `POST` | `/employee/club/member-invitations` | 有效团员取得本团一次性注册链接和截止时间。 |
| `POST` | `/client/club-invitations/register` | 通过客户端来源提交 `{ token, username, password }`，完成新团员入团。 |

段序号从 0 开始，执行日期为 `YYYY-MM-DD`，窗口包含首尾日。请求标识用 UUID v4。新增续段仍须先核款，待核款的续段报价不会进入可接单列表。历史按颗订单沿用既有数量、金额及已发记录。

## 写入与查询

| 方法 | 路由 | 可执行的操作 |
| --- | --- | --- |
| `GET` | `/api/employee/club/order-customers?q=关键词` | 有效团员按用户名、昵称或四位 ID 搜索可进入客户端的启用账号，最多返回 20 条 `{ userId, nickname }`。完整 ID 优先，其次是完整用户名、昵称。 |
| `POST` | `/api/employee/club/orders` | 有效团员新建直接派单草稿，选择已有用户或填写新老板昵称，可提交总单标题 `title`。创建人与本单派单人均为当前团员。 |
| `POST` | `/api/employee/club/orders/:orderId/customer-activation` | 原建档订单的当单派单人生成客户端一次性激活链接，返回 `activationUrl` 和毫秒时间戳 `expiresAt`。 |
| `POST` | `/api/user/activate-dispatch-customer` | 客户端来源提交 JSON `{ token, username, password }`，为链接对应的原客户账号设置首次登录凭据。 |
| `POST` | `/api/client/orders` | 登录客户按赠送次数提交本人订单。可填 `dispatcherUserId` 指定合格派单人，省略时随机选人。无候选时创建待分配订单。 |
| `POST` | `/api/client/orders/:orderId/cancel-before-assignment` | 客户提交 `{ requestId }` 取消本人的待分配订单。 |
| `GET` | `/api/employee/club/orders/pending-assignment` | 团长或副团长分页读取本俱乐部待分配订单。可用 `recipientGameAccount` 按收心号查找。 |
| `GET` | `/api/employee/club/assignment-candidates` | 团长或副团长读取本俱乐部有效团员的 `{ userId, nickname, dispatcher }`，带派单标记者排在前面。 |
| `POST` | `/api/employee/club/orders/:orderId/assign-dispatcher` | 团长或副团长提交 `{ requestId, dispatcherUserId }` 为本俱乐部的待分配订单确定派单人。 |
| `GET` | `/api/client/club/order-options` | 登录客户查看下单俱乐部名称、当前可选派单人的昵称和四位 ID。 |
| `GET` | `/api/employee/club/orders`、`/api/client/orders` | 客户端查本人已核实归属的订单。团员端查本人负责派单、或已派发且本人承接的订单。 |
| `GET` | `/api/employee/club/orders/:orderId`、`/api/client/orders/:orderId` | 按列表相同的归属范围查询详情。 |
| `GET`、`PATCH` | `/api/employee/club/orders/:orderId/pricing` | 本单派单人读取报价、抽成规则与实收记录，或在实收登记前更新分段单价和派抽。派发后可读取原快照与最新承接进度。 |
| `POST` | `/api/employee/club/orders/:orderId/receipts` | 本单派单人登记本人收到的实际金额及收款时间。 |
| `PATCH` | `/api/employee/club/orders/:orderId/dispatch-commission` | 已登记实收后，本单派单人可按当前规则复核派抽。 |
| `GET` | `/api/employee/club/dispatch-recipients` | 读取可供当前团员指定的本俱乐部有效团员昵称与四位 ID。 |
| `POST` | `/api/employee/club/orders/:orderId/publish` | 本单派单人确认实收、报价与抽成规则并正式派发，发布时固定公开和定向份额。 |
| `GET` | `/api/employee/dispatch-notices` | 分页查看当前团员收到的派单通知，仅返回仍有有效成员身份的俱乐部。 |
| `GET` | `/api/employee/dispatch-notices/unread` | 返回 `hasUnread`，供团员端铃铛显示未读标记。 |
| `GET` | `/api/employee/dispatch-notices/:noticeId/claim-board` | 按本人通知、当前成员身份及原发布事件定位，返回 `status`。`gift_located` 同时返回当前可见的 `order`。超出通知权限时返回 `missing`。 |
| `PATCH` | `/api/employee/dispatch-notices/:noticeId/read` | 标记本人通知已读，重复调用返回首次的已读时间。 |
| `GET` | `/api/employee/club/claim-board` | 有效成员读取本团已发布的公开订单、本人获指派的订单及本人派发或承接的订单。`claimKind=public` 筛选当前可公开领取，`claimKind=directed` 筛选指定本人且待确认；筛选对分页结果生效。 |
| `GET` | `/api/employee/club/orders/dispatch-workspace` | 分页查询当前派单人负责的送心总单。`view=board` 返回三列，`page`、`exceptionPage`、`closedPage` 分别控制列页码。`view=list` 返回单列并可用 `stage` 筛选。两种视图接受 `search`、`source` 和异常核对日期 `through`。 |
| `GET` | `/api/employee/club/claim-board/:orderId` | 查看同一接单范围内的订单与当前余量。 |
| `POST` | `/api/employee/club/claim-board/:orderId/claims` | 主动抢领公开份额或确认本人获指派的份额，现有协议按颗数提交。 |
| `GET` | `/api/admin/club/orders` | 按本团业务授权监管订单，返回业务状态、客户归属及份额分配。 |
| `GET` | `/api/admin/club/orders/:orderId` | 在同一监管范围内查询指定订单。 |
| `GET` | `/api/admin/club/members` | 查询本团成员的昵称、四位 ID、成员状态、派单标记和按业务拆分的负责派单及参与承接笔数。 |
| `GET` | `/api/admin/club/members/:userId/orders` | 凭 `CLUB_MEMBERS_MANAGE` 按 `business=heart_delivery\|daily_run\|companionship` 和 `responsibility=dispatcher\|executor` 分页查看团员订单摘要。也可按 `source` 筛选。打开监管详情另外要求 `CLUB_ORDERS_READ`。 |
| `PATCH` | `/api/admin/club/members/:userId/dispatcher` | 用 `{"dispatcher": true}` 或 `{"dispatcher": false}` 更新有效成员的派单标记。 |
| `GET`、`PATCH` | `/api/admin/club/commission-rule` | 读取或更新俱乐部的固定金额抽成规则。首次配置前返回 `null`。 |
| `GET` | `/api/admin/club/dispatch-pricing` | 凭 `CLUB_COMMISSION_MANAGE` 和 `CLUB_ORDERS_READ` 查看本团已派发送心订单的规则快照。支持 `source`、`basis`、`version`、`limit`、`after`。派抽、报价修订号和价格分段要求 `CLUB_FINANCE_READ`。 |
| `GET` | `/api/admin/club/finance/overview` | 凭 `CLUB_FINANCE_READ` 汇总送心、代跑及陪玩的客户实收、退款后净实收、待结单金额和团费已入账净额。 |
| `GET` | `/api/admin/club/finance/ledger` | 凭 `CLUB_FINANCE_READ` 按 `account=all\|club\|member` 分页查阅已入账流水。个人账户可加 `memberUserId`，分页使用 `limit` 和前一页返回的 `nextCursor`。 |
| `POST` | `/api/admin/club/orders/:orderId/settlement/close` | 获 `CLUB_FINANCE_READ` 的本单派单人可按当前按次计算单确认入账，提交 `{ requestId, calculationId }`。与团员端共用原子校验与幂等。 |
| `POST` | `/api/admin/club/service-orders/:orderId/close` | 获 `CLUB_FINANCE_READ` 的本单派单人可确认代跑或陪玩结单，提交 `{ requestId }`。与团员端使用同一结单记录。 |

管理端「团员管理」按昵称或四位 ID 查找成员，可筛选派单标记及按两类笔数排序。负责派单按已分配给该团员的订单计数，参与承接按已建立承接份额或已确认服务承接的订单计数。同一团员在同单有多份送心承接时只计一笔，尚待接受的定向份额不计入。笔数合计送心、代跑、陪玩三类业务。点笔数按业务查询订单 ID、来源、状态和创建及派发时间。

财务概览的客户实收包括已登记的首款、续段款及补差款。净实收再扣实际退款及额外补偿实退，两项均反映已批准的现金更正。待结单只计履约和资金已核平、当前可按正式流程结单的订单，金额采用净实收。「全部入账流水」包括已结单分录和后续更正、罚款、补偿及提现实付。历史按颗订单的原报价、实收和核算记录可用于追溯，只有实际生成的入账分录才计入流水和团费净额。

下单需要相应端的访问令牌和 JSON 请求体。两个下单入口共用 `requestId`、`recipientGameAccount`、`requestedGiftTimes`，可另填 `estimatedReceivedHearts`。历史 `requestedHearts` 允许同一俱乐部、来源、创建人和标识原样重试已保存的请求。新单一律使用赠送次数。新建、取消和分配各使用 UUID v4，请求重试时沿用相同的 `requestId` 与内容。相同标识配不同内容或争抢已处理的订单返回 HTTP 409。显式指定候选范围之外的账号返回 HTTP 400。随机候选为空时订单的 `dispatchStatus` 为 `pending_assignment`，派单人和归属方式返回 `null`。取消后为 `cancelled`。手动分配后为 `pending`，归属方式为 `manual`。

以下请求体可用于客户端普通送心单。直接派单也使用三个共用必填字段。

```json
{
  "requestId": "a9fc2895-ff11-494a-9be7-5b3e5847b2ca",
  "recipientGameAccount": "接收爱心的游戏账号",
  "requestedGiftTimes": 100,
  "deliveryPeriodPreference": "normal"
}
```

两个建单入口都可填 `deliveryPeriodPreference`，取 `normal`、`double` 或 `split`。若未填写 `estimatedReceivedHearts`，普通期按赠送次数记预计颗数，双倍期按两倍记。混合时段可另填 `doubleGiftTimes`，为小于订购总次数的正整数，系统按总次数加双倍期次数估算。时段未填或混合数量未确认时可保留未知。建单预计一经保存，后续报价和登记实收沿用原值。

团员在「派单」点击「新建直接派单草稿」，选择「已有用户」并用昵称和四位 ID 核对搜索结果，或选择「新老板」填写 1 至 100 字昵称。请求传 `"existingCustomerUserId": "00A1"` 或 `"newCustomerNickname": "青禾"`。已选账号须处于启用状态且拥有客户端准入角色。新老板获得平台分配的独立四位 ID 与普通客户角色，同名时仍建独立账号。成功响应的 `customerUserId` 表示老板归属，`recipientGameAccount` 记录接收爱心的游戏账号。

团员端新建草稿时须手填「订单标题」，例如 `G18 100 心 日10`。服务端去掉标题两端空白，提交的标题须为 1 至 120 字。标题保存在送心总单，派单、订单监管和客户订单均可查看。历史订单、客户自助下单和旧版直接建单请求可省略 `title`。带标题的请求重试时，应沿用原标题和提交标识。

新老板的原建档订单确认归属后，当前有效派单人可在「派单」点击「生成激活链接」，再点击「复制激活链接」交给这位老板。团员端列表只为符合条件的原建档订单返回 `customerActivationAvailable: true`。其他派单人可继续使用四位 ID 关联后续订单。已有登录凭据的账号不提供此激活动作。

链接指向 `CLIENT_ORIGIN` 的 `/activate`，令牌位于 URL 片段中。链接有效期为 24 小时，重新生成后上一条未使用的链接立即失效。服务端保存令牌摘要，原子写入密码哈希和使用时间。用户名已占用时可换名并继续使用同一个链接。成功后用新账号正常登录客户端，可查看原四位 ID 名下已确认归属的历史订单。若提交后未收到结果，重试显示已使用时可直接用刚设置的账号和密码登录。

P1-02 首次激活走查覆盖派单人从原单复制链接、老板刷新后自行设置凭据、原昵称与四位 ID 保留、多笔历史订单可查询。另验证重新签发、过期、重复提交、用户名冲突、账号或普通客户角色停用，以及同俱乐部其他派单人无权签发。

旧调用可仅传 `customerLabel` 或省略老板字段，订单归属为 `pending_verification`。称呼只供记录。提交多个归属字段会返回 HTTP 400。若新老板的建号或归属确认失败，沿用原请求标识及内容重试。草稿与新账号在归属确认后才进入派单订单列表和客户搜索。团员端会在当前标签页按当前账号和俱乐部保存待确认提交。关闭弹窗或刷新后，在同一俱乐部重新打开弹窗并点击「重试本次提交」。

客户端「我的订单」可以按「订单来源」筛选直接派单和客户端下单。接口支持 `source=direct_dispatch`、`source=client_order` 和 `limit`（默认 25，最多 100）、`after` 分页。成功响应的 `data.items` 是该页订单，存在下一页时把 `data.nextCursor` 传给 `after`。

派单人能查单内已建立的份额和客户平台归属状态。承接人可见履约用的接收游戏账号与本人份额，并可查该份额内的执行游戏账号。执行账号具有独立标识，名称是订单内显示快照。客户端登录后首页「我的订单」展示本人订单，展开可核对分段报价和登记的实收。直接派单经核实平台客户归属后才进入客户查单范围。

## 固定金额抽成与派单

管理端只填写每次团抽，派单人只填写每次服务单价与每次派抽。金额使用整数分。规则更新请求包含 `expectedVersion` 和 `clubFeeCents`，首次配置使用版本 `0`。报价更新请求包含 `ruleVersion`、`expectedRevision`（首次为 `0`）、`dispatchFeeCents` 和 `giftSegments`。两类请求可省略 `basis`，显式填写时仅接受 `gift_times`。已有按颗团抽须由具备本俱乐部权限的管理员填写新的每次金额后启用。规则或报价版本已变化时，服务返回 HTTP 409。

管理端的团抽试算可填写赠送次数，同时查看普通期与双倍期的预计到账颗数和团抽金额。例如每次团抽 0.05 元、赠送 100 次，普通期预计到账 100 颗，双倍期预计到账 200 颗，两种期别的团抽均为 5.00 元。编辑时显示拟启用的版本。已派发快照可按来源、计抽口径及规则版本筛选。

按次报价的 `priceUnit` 为 `gift_times`。每段含 `period`（`normal` 或 `double`）、`paidGiftTimes`（付费赠送次数）、`dailyGiftTimes`（日量）和 `unitPriceCents`（每次服务单价）。各段付费次数合计等于原订购次数。按付费次数乘每次单价计算报价。建单预计实收颗数单列，普通期和双倍期的同量同价订单具有相同爱心款。

按次报价返回折后服务款 `heartsAmountCents` 和同额的应付 `totalAmountCents`。报价请求携带解锁费用字段时返回 HTTP 400。[取消解锁收费与补贴](heart-delivery.md#取消解锁收费与补贴)

应付为 0 分时，由本单派单人点击「确认零元单」，以 `receivedAmountCents: 0` 登记后才能正式派发。送心报酬按原单价和抽成约定核算。

首次正式派发时冻结每次派抽、每次团抽和规则版本。追加独立报价沿用该快照。核款及分工见未结单时追加计价段。[未结单时追加计价段](#未结单时追加计价段)

历史订单保留 `requestedHearts`、原报价和已派发快照。历史报价没有按次标记时，报价按原颗数和每颗单价展示。历史抽成按快照的 `basis` 和版本展示，即使同一笔旧单使用按次抽成，也继续按颗展示原报价。

### 按次优惠

现行按次报价允许本单个人让利、一种平台优惠和促销赠送叠加。先按折前付费服务款核算平台优惠，再扣个人让利。用券有效时由券替代全场折扣，未用券时自动执行本团有效全场折扣。每笔金额优惠按各段折前付费服务款分摊到付费次数，整分明细和优惠来源随报价保留。[优惠的使用和出资](heart-delivery.md#优惠的使用和出资)

有本团规则管理权限的管理员可在「抽成规则 → 平台优惠」启停全场折扣和向指定平台客户发券。读取及更新活动使用 `GET/PATCH /api/admin/club/promotions`，更新送 `expectedVersion`、活动名与实付比例（万分比，例如九折填 `9000`）。发券使用 `POST /api/admin/club/promotions/coupons`，填写领券客户短 ID、券名、券种、对应金额或实付比例和 UUID v4 请求标识。

客户下单选项返回本人在本团尚可使用的券，建单可传 `platformCouponId` 表示用券意向。接待通知在团员端站内铃铛中仅向本单派单人展示，点击打开对应订单的派单。正式发布后，抢单通知按全团接单通知流程处理。派单返回该老板名下可用券和预填选择。在报价时传 `platformCouponId` 更换券，传 `null` 表示不用券。折前服务款未达到门槛或券已不可用时，报价记录原因与实际生效的优惠。登记实收保存完整报价与券使用记录，数据库确保一张券只被一笔订单占用。

报价请求可传整数分 `personalDiscountCents`，并在每个 `giftSegments` 项填写 `promotionalGiftTimes`。赠次由本团团费承担，各段合计上限是整单非赠送付费次数的 10% 向下取整。每个有赠送的报价段生成单独的赠送履约段，沿用对应付费段的期别和每次服务价。日报以整单已核款付费次数的完成情况核算赠送；迟报或更正按实际履约日期及相关续段窗口核对。

### 历史报价协议

以下字段用于核对已保存的历史报价。现行新报价使用上节按次字段。

历史报价段 `segments` 记录时段 `period`、付费颗数 `hearts`、约定赠心颗数 `giftHearts` 和每颗单价 `unitPriceCents`。

报价以整数分计算。各段付费颗数乘以每颗单价，求和得到折前爱心款。报价总额为应付爱心款。旧协议用 `discountedHeartsAmountCents` 记录双方约定的整分应付爱心款，同时保留 `originalHeartsAmountCents`，差额由折前减折后得出。客户侧展示分段付费和赠心数量、每段原价、订单折前与折后爱心款、报价总额及实收。报价金额超出安全整数分范围会被拒绝，报价或规则版本已更新时返回 HTTP 409。旧协议保存的 0 元报价可按原报价核查。[个人让利算例](heart-delivery.md#100-次优惠-5-元如何对账)

历史报价同时含赠心与折扣时，现行团员端和客户端仍显示待核对，接口返回 `pendingActivity`，收款和派发请求返回 HTTP 409。历史订单保留原约定。[买赠叠加个人让利算例](heart-delivery.md#买-100-送-5-再优惠-5-元如何对账)

历史买赠订单的 `fulfillmentHearts` 为 `requestedHearts` 与 `giftHearts` 之和。

历史按次普通议价只在收款快照保存折前、折后爱心款时，按原付费段的折前金额分摊差额，由派单人承担已履约部分的个人让利。整单、子单停送和跨期拒补均按剩余次数的折后服务款退款。已核款续段独立计价，改价移动的次数保留原折扣分摊并计入实际补价。零元成交的原约定次数对应零元退款。额外团费补偿单独记账。

## 登记实收与复核派抽

保存报价后，派单人在同一页面填写本人实际收到的金额和实际收款时间。请求提交 `pricingRevision`、`receivedAmountCents`、含时区的 `receivedAt` 及 UUID v4 `requestId`。服务端以当前派单人作为收款人和经办人，记录登记时间，将原报价、金额和时间一并保存。同一订单的同一标识及内容可以重试并取回原记录。已有实收登记、重试内容不同或报价版本不符的请求返回 HTTP 409。

`paymentStatus` 反映登记结果。`not_registered` 为未登记，`paid_in_full` 为登记金额与报价相等，`underpaid` 和 `overpaid` 分别为少收和多收，差额均待核对。当前登记适用于派单人本人实际收款。委托收款、资金核验及收款差额处置见待确认项。按次服务款退款按 P1-14 接入，结单后入账按 P1-17 接入。[待确认规则](heart-delivery.md#需要业务方确认的决定)

登记后冻结原报价。按次订单遇到后台规则版本更新时，派单人须核对新版本并保存每次派抽。复核请求提交 `pricingRevision`、`expectedReviewRevision`（首次为 `0`）、`ruleVersion` 和 `dispatchFeeCents`，原报价及实收金额仍可查。

## 正式派发与承接

按次新单实收与报价相符后，可用 `POST /api/employee/club/orders/:orderId/publish` 正式派发。请求包含 UUID v4 `requestId`、`pricingRevision`、`ruleVersion` 和 `commissionReviewRevision`（未复核填 `0`）。服务端原子保存报价和抽成快照及单个派发事件，响应返回 `publicationId`。

### 按次接单与领取汇总

团员从导航进入 `/claim-board` 查看本俱乐部已派发的按次订单。列表和详情使用 `GET /api/employee/club/gift-claims` 和 `GET /api/employee/club/gift-claims/:orderId`。列表支持 `filter=all`（默认）、`filter=public`（公开份额仍可领取）及 `filter=directed`（本人有待确认的指定份额）。按筛选后的订单分页，下一页沿用当前筛选和返回的 `nextCursor`。每段分别显示公开待领总次数、最高日量、按日余量、本人获指派的份额及已承接记录。本人承接后可核对接收游戏号。

主动领取使用 `POST /api/employee/club/gift-claims/:orderId`。公开抢单传 UUID v4 `requestId`、`segmentIndex`、`kind: "public"` 和本段本人申报的总日量 `dailyGiftTimes`。提高总日量时只按较前次增加的日量分配，填写相同或更低总日量的新请求返回 HTTP 409。定向承接传 `kind: "directed"` 和本人的 `offerId`。两种请求都可另填 `actualReceivedHearts`，此字段单独记录爱心颗数。领取只分配赠送次数，日报更新履约实绩。

回执返回申报日量 `requestedDailyGiftTimes`、实际获分的最高日量 `dailyGiftTimes`、实际日程 `schedule` 和份额总次数 `giftTimes`。追加时另返回 `additionalRequestedDailyGiftTimes`。正份额有 `shareId`，0 次结果只保存回执。相同订单、团员、标识和内容的重试返回原回执，包括截量结果。本人用相同标识提交不同内容返回 HTTP 409。订单撤回或停止承接后，有效团员仍可重试本人已保存的操作，或者用 `GET /api/employee/club/gift-claims/:orderId/receipts/:requestId` 只读核对；新的领取依然受当前状态限制。

团员端在当前标签页按账号、俱乐部、订单、段和动作保留待确认请求。刷新只查询本人回执。未查到时，可在「待确认的领取」点击「重试本次领取」，使用原标识和内容。领取结果或冲突返回后，页面刷新公开余量和本人定向份额。

派单人从「派单」查看整单及各段汇总。 `GET /api/employee/club/orders/:orderId/gift-dispatch` 返回 `totals` 和按报价段排列的 `segmentTotals`，包括付费总次数、净已领、公开待领、定向待确认、未配置和当前不可领。改派前的原份额、日程和实绩仍可查，已移出的份额转入待确认，接手人确认后计入其净承接。接单人只可查本人回执和份额。

### 历史按颗接单

有效团员从「派单」打开自己负责的订单。原实收等于报价总额、已核对当前抽成口径后，可打开「正式派发」，选择公开或定向份额并确认。100 颗订单可以全部公开，也可以给两名团员各指定 50 颗，或保留一部分公开抢单。定向对象可用昵称与短 ID 区分。接单及成为定向对象均适用于没有派单标记的有效团员。

发布请求提交 UUID v4 `requestId`、原报价 `pricingRevision`、当前抽成规则 `ruleVersion`、`commissionReviewRevision`（没有派抽复核时填 `0`）、`publicHearts` 和 `directed`。每项定向份额包括 `userId` 和整数 `hearts`，同一团员可获指定一份。公开与定向合计须等于交付总量。买 100 送 5 的订单按 105 颗派发、承接、填报和核对进度。服务端核对当单归属、实收及各版本，在同一订单中原子记录派发状态、时间、规则快照、分配方案和待投递事件。两种来源均保留创建时的来源、原报价和实收。用相同标识和内容重试会返回原发布结果，包括新发布的 `publicationId`。已发布订单重新提交不同方案或替换请求标识返回 HTTP 409。

公开派单和定向派单均向发布时本俱乐部可登录团员端的有效成员发送站内通知，包括当单派单人、没有派单标记的团员及未获定向份额的团员。收件名单随发布事件保存。后台按发布 ID 和收件人去重，重启后继续投递并保留已有的已读时间。草稿、客户端创建待派单、失败的发布及原本没有发布事件的历史订单均不会生成通知。

团员可用顶栏铃铛打开派单通知。列表按 `limit`（默认 25，最多 100）和 `after` 分页，返回 `items`、`nextCursor` 和 `hasUnread`。每条通知含俱乐部、订单号、派发时间和已读状态，`type` 为 `important`，`targetApp` 为 `employee`。团员也可手动标为已读。点击「前往接单区」进入 `/claim-board?noticeId=…`，把对应的按次订单置于列表顶部并标为已读。打开、返回或刷新只查询接单数据，领取需本人主动提交。通知不可访问、目标订单被抢完、撤回、停送、尚未配置分工或仅指定给他人时，接单区提示当前状态，其他有权查看的订单仍可浏览。

团员端默认进入留空的「首页」。桌面侧栏与手机底栏都按「首页」「接单」「派单」「我的」排列。「派单」进入 `/club/dispatch`。「接单」与通知共用 `/claim-board`，桌面左栏列出订单，右栏显示所选订单的详情。当前标签页按账号保留接单上下文。通知可以定位到当前分页之外的订单，也可以返回接单列表。

团员在「接单」的业务选项卡右侧点「派单」打开当前业务的表单，桌面和手机均可操作。团员端手机视图通过 Ant Design 全局主题统一控件高度，默认 32 px，筛选图标按钮与选择器同高。送心订单先建草稿，再到「派单」报价、核款和正式派发。代跑和陪玩使用各自的代录表单。「我的」直接显示本人承接，旧书签 `/workspace` 也进入此页。

团员可从接单区打开「按颗派单」进入 `/club/heart-claims`。列表和详情均是只读查询，承接需要在对应按钮二次确认。提交时用 UUID v4 `requestId`、`kind`（`public` 或 `directed`）及 `hearts`。公开可领数量由服务端在写入承接记录时原子扣减。定向份额须由指定本人一次确认全部数量，在确认前单列为待接。原请求的重试返回同一次承接记录。新发起的公开抢领可在余量内追加给同一团员。接收游戏账号在本人承接后可查，接单区仅展示本人所获指派的数量。派单人可刷新核对公开余量、定向待确认和已承接数量。

网络中断或响应未确认时，接单区按账号和订单保留原请求。返回或刷新后可从「待确认的领取」打开该订单，即使公开份额已领完，也可点「重试本次领取」核对结果。重试沿用原份额类型、数量和请求标识。浏览器无法写入本地存储时，待确认请求可在当前页面内重试。收到份额冲突后，接单区刷新公开余量和本人定向份额；若仍有可领余量，团员可以重新选择数量并确认。已领完或无法查看的订单可返回接单列表。

订单的 `dispatchWithdrawnAt` 记录撤回开放领取的时间。撤回后从接单列表移除该单，领取接口原子拒绝新请求，已有合法承接仍可用同一请求标识核对。撤回保留原派发、收款和既有履约记录。生产写入入口需业务方确认发起权限、允许撤回的履约阶段，以及与终止和退款流程的衔接。

旧已派发单如没有明确的分配方案，原规则快照和已有承接仍由原归属查看。这类订单没有可领公开余量。当前领取流程由派单人以外的团员承接。正式规则已确认允许同单自派自接，本单派单人可直接改派未送次数，原已送记录保留。这两项待适配。[每日领取与改派](heart-delivery.md#每日领取与改派)

## 三端通知与设备提醒

以下接口使用当前端的 Bearer 令牌和 Origin。路径中的 `app` 只能是 `admin`、`employee` 或 `client`。每个登录会话最多关联一个设备订阅，同一端点也只能绑定到一个会话。其他端和其他设备需分别开启。

| 方法 | 路由 | 请求与响应 |
| --- | --- | --- |
| `GET` | `/api/{app}/notifications` | 通知面板用 `page`、`pageSize` 和可选的 `kind=important\|normal` 查询本人本端收件箱，返回 `items`、筛选后的 `total` 及本端未读标志 `hasUnread`。旧调用使用 `limit`（默认 25，最多 100）和 `after` 获取 `nextCursor`。 |
| `GET` | `/api/{app}/notifications/:id` | 查询本端、本人仍可见的通知。客户端订单接待额外校验当前派单人。 |
| `PATCH` | `/api/{app}/notifications/:id/read` | 标为已读，重试返回同一已读时间。普通通知标读后移出收件箱。 |
| `GET` | `/api/{app}/notification-push` | 返回 `{ publicKey, fingerprint }`。未配置服务或当前会话无订阅时，对应字段为 `null`。 |
| `PUT` | `/api/{app}/notification-push` | 传入 `{ endpoint, keys: { p256dh, auth }, applicationServerKey }`。其中 `applicationServerKey` 为 GET 返回的 VAPID 公钥。重复提交同一当前订阅返回现有指纹。 |
| `DELETE` | `/api/{app}/notification-push` | 解除当前会话的设备绑定，可以重复调用。状态核对时可传入 `{ fingerprint }`，只在该指纹仍匹配时解除。 |

设备指纹为 `JSON.stringify([endpoint, p256dh, auth])` 的 UTF-8 SHA-256 无填充 Base64URL 编码，`endpoint` 使用浏览器 URL 序列化结果。订阅端点和设备密钥由服务端保存，VAPID 私钥只来自 API 环境变量。已有团员端 `/api/employee/dispatch-push` 接口和该端订阅继续有效。

在可信服务端用 `AppNotificationService.publish({ eventKey, targetApp, type, recipientUserIds, title, body? })` 持久化目标端及收件人快照。相同端和事件键重复调用时返回原事件，要求收件人和内容一致。普通 `normal` 仅写收件箱，重要 `important` 写收件箱并调度设备投递，系统 `system` 仅使用 PWA 展示，服务端保留投递核对记录。也可在使用相同 MongoDB 配置的可信部署环境调用：

```sh
pnpm --dir server club:configure notify employee important sample.event.001 00A1 "标题" "内容"
```

后台按事件 ID 和设备订阅 ID 生成投递记录，发送前核对当前账号、本端权限、登录和设备绑定代次，以及涉及俱乐部业务时的有效成员身份。事件发生前已开启的设备可在 15 分钟有效期内接收。暂时故障按退避间隔和 `Retry-After` 重试，`404/410` 解除相应代次的绑定。网关收到相同 `Topic` 时可合并待送通知，应用以事件和收件记录的固定标签合并展示。网关受理状态可通过事件 ID 核对 `club_dispatch_push_deliveries`，实际设备展示与点击另行验证。

三端 Service Worker 校验负载版本、会话绑定和有效期，只打开本站约定目标。全团派发沿用 `club-dispatch`、`publicationId` 和 `noticeId`，进入 `/claim-board?noticeId=…`。其他类型加密负载采用 `app-notification`，含 `targetApp`、`noticeType`、`notificationId`、`noticeId`、`target`、`title`、`message`、`deviceBinding` 和 `expiresAt`。客户端下单被分配后，重要通知进入团员端 `/club/dispatch?notificationId=…`，校验归属后填入派单。其他重要通知打开本端铃铛的对应条目，系统通知打开本端入口。三端点击都先使用本端登录，随后重新校验通知或业务对象的访问权。

## 按次承接关联送心号

团员在「按次接单」找到订单，在「我的承接」的份额下点「关联送心号」，可多选本人已有的送心号，也可先新建个人送心号。候选按名称和个人编号区分。多选按号依次关联；中断后可重试尚未确认的选择。关联后即可使用该号写日报、补报或更正。同一团员在本单有追加份额、跨段份额时，可为这些份额选择同一个号。

| 请求 | 用途 |
| --- | --- |
| `GET /api/employee/songxinhao/linkable` | 查本人的 SQLite 送心号。每项含稳定 `id`、十进制字符串 `localId` 和 `name`。 |
| `GET /api/employee/club/gift-claims/:orderId` | 查接收游戏号和已承接份额里属于本人的 `executionGameAccounts`。 |
| `POST /api/employee/club/orders/:orderId/shares/:shareId/execution-accounts` | 提交 `{ personalAccountId }` 关联个人号。返回稳定执行账号 `id`、已关联份额 `shareIds`、个人号名称和编号快照。 |

俱乐部、订单、有效成员及份额归属由服务端校验。相同关联重试返回原执行账号。客户按本人单据核对报价和现金实收。

个人 SQLite 用独立映射表保存稳定标识，旧记录首次列出时补齐。已有执行记录保存关联时的名称，同一数字编号删除重建后取得新的稳定标识。改派后，原送心者仍保留原关联和实绩；接手人按自己的份额选择自己的个人号。仅存名称的历史按颗执行账号继续按原编号和名称读取。

## 历史按颗订单的承接与排期

有效团员在「我的承接」打开订单，也可在接单区承接成功后直达。订单详情按本人每份承接展示接收游戏账号和执行账号。团员可新建个人送心号，或从自己已有的送心号中逐个关联多个账号。名称相同的账号用个人编号区分。一条个人送心号在同一笔订单中只关联一份承接。

| 请求 | 用途 |
| --- | --- |
| `GET /api/employee/club/orders?responsibility=executor` | 按游标分页读取本人承接的已派发订单。包括本人每份承接的稳定编号、执行账号、进度及本人排期。 |
| `GET /api/employee/club/orders/:orderId/assignment` | 查本人该单的所有承接份额、排期、分时段到账及全单进度汇总。仅本单派单的团员需从派单查看。 |
| `PATCH /api/employee/club/orders/:orderId/personal-schedule` | 修改本人在该单的起止排期。请求体包含 `startDate`、`endDate` 和 `expectedRevision`。 |
| `GET /api/employee/songxinhao/linkable` | 读取本人的可关联送心号。每项含稳定 `id`、供区分显示的十进制字符串 `localId` 和 `name`。 |
| `POST /api/employee/club/orders/:orderId/shares/:shareId/execution-accounts` | 提交 `{ personalAccountId }`，关联一条本人账号并保存名称、编号快照和关联时间，返回该份额中的稳定执行账号 `id`。 |

个人 SQLite 在独立映射表保存稳定标识。旧个人库首次列出送心号时补齐标识，旧桌面导入保留原表字段。改名后已有订单继续显示关联时名称。删除再创建时，即使复用了个人数字编号或原名称，也会分配新的标识。已有绑定继续保留，并在详情标出「个人库已移除」及订单内执行账号编号。原承接中只有名称的历史执行账号继续可读，其归属凭据须核对后再处理。

「我的承接」的时间轴、列表、日历、表格、看板共用当前俱乐部全部分页中的本人记录。搜索、状态筛选和选定日期可在视图之间继续使用。日历点日期查当天排期，表格按列标题排序，看板按本人状态分组。点记录打开同一详情，提交日报后重新读取归属本人的进度。现有页面仍分别提示待核对的补报、更正和待同步的日报，正式规则见[我的日报、补报与更正](#我的日报补报与更正)。

`personalSchedule` 为该单这名团员的共享安排，覆盖他在本单的各份承接。两个日期为 `YYYY-MM-DD`，包含首尾日，时间轴或日历中未设置的记录放在「未排期」。详情里的「调整本人排期」可填起止日期或同时清空，鼠标也可拖动时间轴任务条或端点后确认。排期保存在服务端，重新登录或换设备后可读取。本人排期、客户承诺截止日和派单人所约定的日报日期分别保存；领取、实际到账和财务按各自业务记录取值。

新订单和历史订单未填排期时返回 `{ startDate: null, endDate: null, revision: 0 }`；清空已设置排期时保留递增后的版本。更新时两日期必须同时有效且起日不晚于止日，清空时两个值均为 `null`。客户端用读取的 `revision` 作为 `expectedRevision`，成功收到 `{ startDate, endDate, revision }`。响应失联可按原内容和原版本重试，若有后续的冲突修改则收到 HTTP 409，刷新后再调整。

历史按颗承接的同一关联重试返回既有执行账号。并发绑定到本人另一份承接时返回 HTTP 409。

## 我的日报、补报与更正

实际承接人从团员端「我的」进入本人订单详情，在承接份额下关联送心号，再打开「我的日报」。在「记录今天送心」选择对应份额以及当天实际各送出一次的账号，可一并提交；每个账号仍单独保存一份按次日报。实际时段默认待核对，可选择普通期或双倍期，实际到账颗数记为未知。需要填写每号多次、实际到账颗数或跨份额明细时，使用「逐号详细填写」；补报和更正仍使用原入口。业务日按北京时间 0 点切换，普通期和双倍期以游戏公告的实际生效和结束时刻为准。[数量与金额口径](heart-delivery.md#数量与金额的口径)

快捷提交逐号执行并保存各自的请求标识。部分成功或网络结果不明时，页面保留尚未确认的请求，继续处理使用原标识，已确认的日报不重复提交；当前标签页会恢复待处理记录。若浏览器存储不可用，页面提示保持当前标签页打开。账号当天已有日报时跳过该账号、继续处理其余账号，并提示从原记录更正；其他明确拒绝会暂停并提示核对。同一号同一天的一份日报可填写该号已关联的多个份额和实际时段。实际到账留空表示未知，填 0 表示确认到账为零。

补报和未入账日报更正提交即生效，需填原因。改价协商、待实际补款或拒补停送时，可以补报暂停前的实绩或更正已有日报。历史保留各版本、前后值、经办人、账面业务日期、双方游戏号快照与服务端提交时间。正式按次进度使用每份日报的最新版本，按实际赠送次数抵扣本人净份额。无约定的超额实绩单列，费用及报酬均按约定上限计算。双倍期已送 4 次计履约 4 次，按实际期别预计到账 8 颗，实际据实填写。普通待结依据用份额内次数乘适用段每次单价，减去该单每次派抽和团抽。已结单更正及差额流水见第 37 问和 P1-17。

历史按颗订单的日报历史返回 `priceUnit: "received_hearts"`。原日报按实际到账抵扣颗数，旧补报和更正仍显示原有的待核对状态。旧报告的次数、颗数、版本和原因继续可查。

| 请求 | 用途 |
| --- | --- |
| `GET /api/employee/club/orders/:orderId/daily-reports` | 分页读取本人的日报版本。可按 `businessDate`（`YYYY-MM-DD`）和 `kind`（`daily`、`supplement` 或 `correction`）筛选。兼容用 `nextCursor` 作下一页的 `after`，按次单另返回整单本人履约 `giftProgress`。 |
| `POST /api/employee/club/orders/:orderId/shares/:shareId/execution-accounts/:accountId/daily-reports` | 给本人承接中已关联的账号提交日报。`kind` 取 `daily` 或 `supplement`，补报需填 `reason`。`businessDate` 格式为 `YYYY-MM-DD`。 |
| `POST /api/employee/club/orders/:orderId/daily-reports/:reportId/corrections` | 给本人的日报追加更正。`reportId` 取历史项的 `originalId`，提交当前 `expectedVersion` 与 `reason`。 |

两种写入均提交 UUID v4 `requestId` 和 `lines`。按次明细包含非负整数 `giftTimes` 和非负整数或 `null` 的 `receivedHearts`。省略 `receivedHearts` 同样表示未知。可填行级 `shareId` 选择该号已关联的本人份额，省略时使用首报路由的份额。计价段由份额确定，可选填 `quoteSegment` 核对对应的从 1 开始的段号。可填实际 `period`（`normal`、`double` 或 `unconfirmed`），省略则沿用该段约定时段。已知和未知实际到账均直接保留。历史按颗输入继续要求填写实际时段与已知到账颗数。

团员填写业务日期，可为同一份额添加普通期、双倍期和实际时段待核对的明细。「我的日报」的实际时段默认选中「待核对」，提交时记为 `unconfirmed`。按次 `giftProgress` 的 `deliveredGiftTimes`、`remainingGiftTimes`、`observedGiftTimes`、`excessGiftTimes` 及 `shares` 按本人净份额汇总。`segments` 返回本人各段的 `quotePeriod`、`unitPriceCents`、进度、分期实绩及待结依据。全单已送和剩余分列为 `orderDeliveredGiftTimes` 和 `orderRemainingGiftTimes`，建单预计到账见 `estimatedReceivedHearts`。份额的 `claimObservedReceivedHearts` 是接单时的单次观察值。派单人从本单按次分工查看各份额已送次数并改派剩余。

同一订单、承接人、执行号与业务日只接受一份首报或补报。原请求可按相同标识和内容重试。另用新标识重复同日、重用标识修改内容或基于过期版本更正时，返回 HTTP 409。待写记录通过订单履约版本与改派互斥，单节点 MongoDB 支持写入及恢复。

## 派单监督与客户交付进度

团员端进入「派单 → 履约监督」。在「履约异常队列」选择一个已结束的业务日，系统以该日期及之前的有效日报核对。每段分别展示单价、约定次数、日量、执行窗口、已领、未领及已送。派单人可展开团员，再展开具体份额。按改派后的净日计划区分漏报、零送已报、部分不足、正常及尚未到核对日。份额过期后仍未送的次数单列，完整改派的份额保留原窗口及记录。团员自己的日历排期独立保存。补报和未结单日报更正以最新有效版本实时计入。

| 请求 | 用途 |
| --- | --- |
| `GET /api/employee/club/orders/fulfillment-exceptions?through=YYYY-MM-DD` | 当单派单人查本人异常队列。可用 `after`、`limit` 和 `source`。 |
| `GET /api/employee/club/orders/:orderId/fulfillment` | 当单派单人查看订单、段、团员及具体份额。传 `through` 时以该业务日为截止，包含当日。未选择核对日时展示当前累计和已填日报。 |
| `GET /api/client/orders` 与 `GET /api/client/orders/:orderId` | 老板查看归属本人的直接派单和客户端订单。老板视图仅返回客户侧金额及履约汇总。 |

按次的 `deliveryProgress.priceUnit` 为 `gift_times`。老板在「我的订单」和订单详情核对整单及各段的约定、已送和剩余次数。建单预计实收与接单时登记的实际实收、日报实际到账分别展示。接单实收使用匿名、去重的观察值及未知数。日报累计取各有效日报实际到账，所有明细都已知时给出合计，存在未知时另给已知小计及未知明细数。明确零到账显示 0。履约送完和派单人确认结单各有状态，`closedAt` 取已记录的结单事实。结单后保留日报历史，关闭普通补报与更正写入。

### 按实际时段拆分实绩

本人日报、派单监督及老板交付进度的 `periods` 按各有效日报明细的实际 `period` 分组。报价期别和建单预计均保留。同一段、账号和业务日可有多个实际期别。派单监督按全单、报价段、成员和净份额查看。老板按本人订单和报价段查看分期，成员、账号和内部报酬由团员端按权限核对。

| 字段 | 口径 |
| --- | --- |
| `observedGiftTimes` / `deliveredGiftTimes` | 实报次数及计入约定的次数。按净份额限制，超出部分见 `excessGiftTimes`。一份额跨实际时段且超出净份额时，如需决定实报次数在哪个时段计入，相关时段的计入次数与金额为 `null`，待业务核对。 |
| `estimatedDeliveredHearts` | 按已实报赠送次数和实际期别估算，普通期每次 1 颗、双倍期每次 2 颗。包含实际时段待核对的正赠送次数时，相应合计为 `null`，已知期别仍各自显示预计。 |
| `actualReceivedHearts` | 日报实收汇总。存在未知明细时为 `null`，同时返回 `knownReceivedHearts`、`knownReceivedLines`、`unknownReceivedLines`，明确到账 0 颗计入已知。接单时的观察值单列。 |
| `heartAmountCents` / `pendingCompensation` | 已计入约定的次数乘实际所属计价段的单价。团员可查看本人按首段锁定的每次派抽和团抽计算的待结报酬。无约定的超额次数不计费、不计酬。 |
| `periodOnlyDifferenceCents` | 老板和派单人核对仅改变到账倍率的价差，值为 0。赠送次数和各段单价沿用原约定，原报价及已登记实收可分别查阅。日报及分期汇总只更新履约记录，补款、退款和入账有各自的业务入口。 |

### 已付款订单的剩余次数改价

本单派单人从「派单 → 履约监督 → 已付款订单改价」选择还有未送付费次数的段，填写涉及次数、目标时段和目标每次单价。试算列出首次确认报价、登记实收、已送、实际到账、剩余、拟总价和价差。同单价跨普通期和双倍期的差额为零。已付款的剩余次数不办理降价。

提交正向提价须填写原因。协商和待补款期间暂停领取、改派、续段和新送心。老板从「我的订单 → 查看订单详情」确认同意补差，或拒绝补差并停送。派单人可另行登记已经发生的线下协商，写明实际发生时间及可追溯依据，详情标为派单人线下登记。

过去的补报或更正改变已确认的付费履约次数时，待答复或待实补的方案失效，原方案和老板已作出的答复仍可查。订单继续暂停新的送心，派单人可用「重新试算改价」提交新方案供老板答复，或用「按现有约定恢复履约」结束已失效的方案。每次已实际到账的实补及相应价格段保留。

| 请求 | 数据 |
| --- | --- |
| `POST /api/employee/club/orders/:orderId/fulfillment/price-preview` | `{ quoteSegment, giftTimes, targetPeriod, targetUnitPriceCents }`。段号从 1 开始，时段为 `normal` 或 `double`。只有可以发起的试算返回 `adjustmentReview.version`。 |
| `POST /api/employee/club/orders/:orderId/price-adjustment` | 原试算字段，另带 `expectedVersion`、`reason` 和 `requestId`。 |
| `POST /api/client/orders/:orderId/price-adjustment/decision` | `{ adjustmentId, expectedRevision, decision, requestId }`，答复为 `accept` 或 `decline`。团员端同路径登记线下答复时另填 `occurredAt` 和 `evidence`。 |
| `POST /api/employee/club/orders/:orderId/price-adjustment/payments` | `{ adjustmentId, expectedRevision, kind, amountCents, occurredAt, requestId, reason? }`。实际补款用 `supplement`，实际退款用 `refund`。发生时间含时区，说明未填写时沿用改价原因。 |
| `POST /api/employee/club/orders/:orderId/price-adjustment/resume` | `{ adjustmentId, expectedRevision, requestId }`。派单人结束 `needs_requote` 方案，恢复尚待履约的现有段。 |

首版在线下收退款，由派单人在款项实际到账或退回后登记。同意本身不增加实收。派单人核对实际收到全额补款并登记后，涉及的未送次数进入新段，履约总量不变。继续履约时使用该段和对应份额。同一送心号当日已有日报时，可保留旧段明细并在同一日报的更正版本中追加实际续送的新段明细。已送记录、首次报价、实收、每次优惠的锁定分摊和抽成保留，后续改价只作用于当时剩余的付费次数。

拒绝补差停止后续送心。应退按最新有效日报、历次已付款价格和锁定分摊核算整单未送的付费次数。促销赠送对应零退款。实际退款可分次登记，每次以登记时的应退额核对。过去的履约补报或更正可改变应退，既有实退款和登记时应退额继续可查。已退超过最新应退时，两端展示差额，净实收仍按实际收退款计算。入账见 P1-17。[主动退单与券返还](#按次订单提前终止与部分退款)

改价及收退款写入使用 UUID v4。相同标识和内容可安全重试，旧版本、重复使用标识提交不同内容及相冲突的答复返回 HTTP 409。派单履约监督返回 `priceAdjustment` 和 `priceAdjustmentHistory`，老板从自己订单的 `deliveryProgress` 读取。派单人可用履约监督中的现有履约核对查看已送爱心款和报酬、派抽、团抽。

### 未结单时追加计价段

已正式派发的按次订单在可继续履约且尚未结单时，老板可在订单详情点「追加送心子订单」，包括已完成原约定次数的订单。老板填写新子单的期别、总次数、日量和起止日。派单人在「派单 → 报价与派发规则 → 续单处理」填写每次单价。老板确认报价后，派单人登记实收金额与收款时间，再按约定窗口公开派发或定向指派。新子单独立计价，沿用总单首次派发的每次派抽和团抽。老板可分别核对初次订购与后续追加的约定、报价和实收。

下表路径相对于对应端的 `/api/client/orders/:orderId` 或 `/api/employee/club/orders/:orderId`。写入所用的 `requestId` 为 UUID v4。

| 端 | 请求 | 载荷 |
| --- | --- | --- |
| 客户端 | `POST /continuation-requests` | `{ requestId, period, paidGiftTimes, dailyGiftTimes, startDate, endDate }` |
| 团员端 | `POST /continuation-quotes` | `{ requestId, customerRequestId?, segment: { period, paidGiftTimes, dailyGiftTimes, unitPriceCents }, window? }`。有老板申请时沿用申请的期别、次数、日量及窗口。 |
| 团员端 | `PATCH /continuation-quotes/:quoteId/window` | 对已有的无窗口报价登记 `{ startDate, endDate }`，可按原日期重试。 |
| 客户端 | `POST /continuation-quotes/:quoteId/acceptance` | 本单老板提交 `{ requestId }`，确认明确的续段报价。 |
| 团员端 | `POST /continuation-quotes/:quoteId/receipt` | `{ requestId, receivedAmountCents, receivedAt }`。实收必须与该笔续段报价相符，时间须带时区。返回激活的、从 0 开始的 `segmentIndex`。 |

续段报价、确认与实收可按相同提交标识及内容重试。确认报价和核款使用同一订单的续段版本，避免重复激活。已核款的新段采用既有的按次派发与领取接口。[结单与续单](heart-delivery.md#结单与续单)

### 历史按颗订单的监督

当单派单人在「派单 → 履约监督」登记已经和客户确认的截止业务日。在团员承接后，也可登记每个份额明确约定要填日报的具体业务日期。只有实际约定才需登记。旧订单或还没约定日期的订单显示「未约定」，没有约定日报日期的份额显示「份额日报未排期」。这两类日期分别记录交付承诺和申报约定，与团员个人排期分开。登记支持原内容重试，已有约定保留，新的约定变更需另行协商。

派单人在「履约异常队列」选择一个已结束的业务日。系统按该日及之前的已登记日报计算到账和剩余量。客户约定截止日已到且仍有剩余时，队列列出对应份额和未承接量。选定日期及之前的约定日报日期会区分无日报、补报待核对、已有日报和更正待核对。已有日报显示已报告数与到账颗数，含明确申报的零实绩。这个口径按份额和日期核对，已报告数仅统计该日在份额中实际提交日报的送心号。晚于核对日的实绩和约定日报日期在随后业务日核对。业务日按北京时间 0 点切换，实际时段按游戏公告判定。

老板在客户端「我的订单」和订单详情可刷新看到本人订单承诺数量、累计实际到账、剩余量及已登记的分时段报价和客户约定截止日。订单列表和详情接口通过 `deliveryProgress` 返回客户交付进度。实际到账包含份额外到账，剩余量按各份额内抵扣计算。待核对补报或更正继续按已有日报显示实绩。直接派单在团员建草稿时确认的老板归属决定客户侧可见范围。[写入与查询](#写入与查询)

以下团员端接口均先核对有效成员身份和本单派单归属。路径相对于 `GET /api/employee/club/orders` 的订单集合。

| 请求 | 用途 |
| --- | --- |
| `GET /fulfillment-exceptions?through=YYYY-MM-DD` | 按所选已结束业务日分页查找异常，可用 `after`、`limit` 和 `source`。每条结果附订单与异常份额，可定位到本单履约监督。 |
| `GET /:orderId/fulfillment` | 查看本单进度和各份额约定。提供 `through` 时读取截至该业务日的实绩和异常判断。 |
| `PATCH /:orderId/agreed-deadline` | 首次登记客户约定截止日，请求体为 `{ businessDate }`。 |
| `PATCH /:orderId/shares/:shareId/agreed-report-dates` | 首次登记该份额约定要填日报的日期，请求体为 `{ businessDates }`。 |

### 历史按颗订单的分期实绩与拟价差

派单人从「派单 → 履约监督」查看普通期、双倍期和待核对时段的实际赠送次数与到账颗数，对照每个原报价段的预计、匹配实绩和按原段尚缺的数量。全单剩余按份额内抵扣计算，原段少送与另一段多送可以发生在同一笔已交付完的订单。点击「查看分期日报依据」可按日期和日报编号核查申报时填写的段号与数量。团员从「我的承接 → 我的日报」核对本人的分期实绩及全单剩余。客户继续通过本人订单查询原分段报价、实收及交付进度。

旧「拟价差核对」列出发布报价、已登记原单实收及对应版本。全量交付且每条有实绩的日报均有明确、同一时段的报价段时，按对应原单单价核对爱心款。旧例原报价双倍期 120 颗、普通期 80 颗合计 82.00 元，实到双倍期 110 颗、普通期 90 颗，比较金额为 83.50 元，拟增加 1.50 元。

订单仍有剩余时，整单价差待核算。当前实绩可明确对应、且各段均未超计划时，派单人可用「试算剩余跨期价差」选原段并明确填写拟跨期颗数、目标时段和每颗单价，其余未交付数量按原报价段试算。原付 70.00 元、双倍期已到 190 颗的订单，明确选择剩余 10 颗按 0.50 元/颗在普通期送完，可试算出 71.50 元和拟增加 1.50 元。未匹配的日报、尚待确认的补报或更正、次数与到账差异、原实收与报价不一致、额外到账及促销分配均列待核对原因。实际时段取日报明确记录。正式按次订单采用北京时间业务日和游戏公告生效时段，无约定的超额次数不计费、不计酬。[待确认规则](heart-delivery.md#需要业务方确认的决定)

| 请求 | 用途 |
| --- | --- |
| `GET /:orderId/fulfillment` | 已派发订单的 `deliveryReview` 包含分期实绩、报价段对应关系及拟价差。指定 `through` 时读取截至该业务日的实绩。 |
| `GET /:orderId/fulfillment/reports` | 当单派单人分页查看日报依据。支持按 `businessDate` 和 `kind` 筛选，结果仍受 `through` 截至日约束。兼容 `after` 游标。 |
| `POST /:orderId/fulfillment/historical-price-preview` | 当单派单人提交 `{ quoteSegment, hearts, targetPeriod, targetUnitPriceCents }`，按当前日报和该单发布报价返回试算依据。 |

拟比较结果由查询和试算实时生成。试算响应的 `adjustmentReview.version` 表示可用当前依据提交一轮正式改价。当前不能发起协商时返回 `adjustmentReview.unavailable`。已完单拟差额、负差额及活动等未决事项可在有 `manualReviewVersion` 时登记原由和核对依据。

## 按颗草稿中的跨期改价与收退款

本节记录已经接入的改价 API 和旧按颗验收样单。正式按次计价的改价和收退款验收见 P1-23。仅预计到账倍率变化时，爱心款差额为零。[按次的跨期算例](heart-delivery.md#已付款订单如何变更)

派单人在「派单 → 履约监督」试算后填写原因并提交正式改价。可以将一个已有且可核对的计价段中全部或部分未履约颗数移入另一个时段，其余按原段。客户账号须已核验归属。提交后暂停新领取和有效日报。客户在「我的订单 → 查看订单详情」二次确认同意补差或拒绝停送。再次确认前可核对拟补款、停送后需退款的未履约心款以及派单人提交的原因。

| 方法 | 路由及请求体 |
| --- | --- |
| `POST` | `/api/employee/club/orders/:orderId/historical-price-adjustment`。提交试算使用的 `quoteSegment`、`hearts`、`targetPeriod`、`targetUnitPriceCents`，另带 `expectedVersion`（试算返回的 `adjustmentReview.version`）、`reason` 和 `requestId`。 |
| `POST` | `/api/client/orders/:orderId/historical-price-adjustment/decision`。已绑定的客户提交 `adjustmentId`、`expectedRevision`、`decision`（`accept` 或 `decline`）和 `requestId`。 |
| `POST` | `/api/employee/club/orders/:orderId/historical-price-adjustment/payments`。本单派单人提交 `adjustmentId`、`expectedRevision`、`kind`（`supplement` 或 `refund`）、整数分 `amountCents`、带时区的实际发生时间 `occurredAt` 和 `requestId`。 |
| `POST` | `/api/employee/club/orders/:orderId/historical-price-adjustment/reviews`。保存待核记录，请求体为 `{ requestId, expectedVersion, reason, shift? }`。版本取当前履约对比或对应试算的 `manualReviewVersion`，试算来源须带原来的四个试算字段组成的 `shift`。 |

同意后原单实收及累计实收暂维持现状。派单人确认实际收到差额后登记实补，才可继续领取和送心。生效方案给续送部分追加稳定计价段号。团员填报该段的实际时段及相应 `quoteSegment`，服务端按该段容量及本人份额余量核对，报酬沿用锁定的派抽与团抽。已生效的方案与实补可在下一轮改价后继续查询。新的改价仅作用于当时仍可调整的余量。

拒绝后整单停送，已有实绩保留。`refundIfDeclinedCents` 是方案中可核对的未履约已付款，拒绝后转为同一订单的退款依据。停送与退款视图分别展示应退、累计实退和尚待退。团员端从「履约监督 → 停送与退款」登记实际退款。按颗草稿的 `historical-price-adjustment/payments` 仍可登记拒补单已核对的退款，两个入口共用退款记录与版本。已有补报或更正时需核对对应心款。

各写入的 `requestId` 使用 UUID v4。相同请求可重放，旧版本、同一标识用于不同内容、错误状态的写入返回 HTTP 409。刷新后可从履约监督、客户订单及授权财务核算的 `priceAdjustment` 查询最新改价。历次生效记录通过 `priceAdjustmentHistory` 查阅。授予财务权限后可核对 `priceAdjustmentReviews`；这些待核记录也会出现在派单人履约监督中。待核事实不触发履约暂停、客户确认、补退及资金入账。

旧按颗协议的验收样单原付 70.00 元，订购 200 颗，双倍期已到账 190 颗，余下 10 颗转普通期每颗 0.50 元。客户同意后原实收仍为 70.00 元，登记实补 1.50 元后累计 71.50 元，余下 10 颗按普通期续送。客户拒绝时应退 3.50 元、实退初始 0 元，登记实际退回 3.50 元后净收 66.50 元。

## 按次订单提前终止与部分退款

老板从「我的订单 → 查看订单详情 → 停送与退款」确认退单后，立即停止剩余送心。本单派单人在「派单 → 履约监督 → 停送与退款」登记原因，或凭老板在线下提出的依据登记停送。已收足但尚未发布时，派单人可从报价面板办理，停送后不能继续发布。已确认的零元单也可停送。待分配未付款取消仍走原入口，实收与报价有差额的订单先核对款项。已结单的现金更正按第 42 问处理。[退款规则与算例](heart-delivery.md#活动与异常如何处理)

应退爱心款按确认报价和最新有效日报计算，已履约部分保留分摊优惠，未履约付费次数按锁定的折后价款退款，剩余促销赠送对应零退款。满减资格沿用原报价。停送后保留报价、实收、承接与日报记录，停止新承接和日常日报。尚未结单的历史补报或更正继续计入应退，已登记的实退金额不改写。实际退款由本单派单人在线下核实后分笔登记，记录金额、实际发生时间、登记时间、经手人和当时的应退金额。普通实退无需另行审批。

| 方法及路由 | 权限和载荷 |
| --- | --- |
| `POST /api/client/orders/:orderId/termination` | 订单归属已核实的老板提交 `{ requestId, confirmed: true, reason? }`。 |
| `POST /api/employee/club/orders/:orderId/termination/changes` | 本单派单人提交 `{ requestId, expectedRevision, reason, customerRequestReference? }`。线下首次登记用版本 0 并填写线下停送依据。 |
| `POST /api/employee/club/orders/:orderId/termination/refunds` | 本单派单人提交 `{ requestId, terminationId, expectedRevision, amountCents, occurredAt, confirmed: true }`。金额以整数分记录，实际发生时间带时区。 |

客户详情的 `deliveryProgress.termination` 与团员履约监督的 `termination` 分列已履约及停止次数、已履约折后款与优惠、原实收、实补、应退、实退、待退和净实收。双方可核对实退金额与发生时间。团员端另可核对线下停送依据与逐笔经手记录。用 UUID v4 和相同内容可安全重试，旧版本、不同内容复用标识、超出待退额均返回 HTTP 409。拒补停送与原有改价退款入口共用一套实退记录。[已付款订单改价](#已付款订单的剩余次数改价)

退单返券按最新有效日报累计实际赠送次数判定，累计 0 次可返券。已送 2 次且实际到账未知时保持已使用，更正为 0 后按更新后的实绩返还。券返还与现金退款分别记录。[退单与优惠券返还](heart-delivery.md#退单与优惠券返还)

## 历史按颗单的提前终止与退款

本节保留历史按颗订单的操作与字段说明。按次订单见[正式停送与退款](#按次订单提前终止与部分退款)。

退单返券以最新有效日报累计的实际赠送次数为准，累计 0 次可返券，累计大于 0 次保留已使用状态。券返还和现金应退分别处理。满减资格沿用确认报价时的判定，已履约次数保留成交优惠。[退单与优惠券返还](heart-delivery.md#退单与优惠券返还)

已派发且仍有未履约数量时，已绑定客户可在「我的订单 → 查看订单详情」申请退单，确认后立即停送。若客户面对尚未答复的跨期补差方案，可直接选「拒绝补差并停送」。当单派单人从「派单 → 履约监督 → 停送与退款」提交变更、填写原因及该单实际约定。已在线下明确收到停送要求时，派单人可登记客户通知的日期、渠道或可追溯编号。该登记会停送并保存线下来源，资金约定仍由已绑定客户核对。未绑定直接单的客户归属保留待核。

| 方法及路由 | 权限和载荷 |
| --- | --- |
| `POST /api/client/orders/:orderId/termination` | 本单已核实归属的客户提交 `{ requestId, confirmed: true, reason? }`。说明可选。 |
| `POST /api/employee/club/orders/:orderId/termination/changes` | 当单有效派单人成员提交 `{ requestId, expectedRevision, reason, heartRule, customerRequestReference?, priorPostingReference? }`。线下首次登记的版本为 0，且需填写已收到客户停送的依据 `customerRequestReference`。如涉及此前已入账，可登记 `priorPostingReference` 留待核对。 |
| `POST /api/client/orders/:orderId/termination/confirmation` | 本单已核实归属的客户提交 `{ requestId, terminationId, expectedRevision, confirmed: true }`，确认派单人登记的当前退款约定。 |
| `POST /api/employee/club/orders/:orderId/termination/refunds` | 当单有效派单人成员提交 `{ requestId, terminationId, expectedRevision, amountCents, occurredAt, confirmed: true }`。金额是已实际退回的整数分，时间须带时区。 |

同一订单只保存一次停送。客户详情、派单人履约监督和授权财务核算的 `termination` 返回原实收、实际补款、原付未送心款、当前可核的应退、实际已退和尚待退及净实收。未知金额返回 `null`。版本取当前 `termination.revision`。跨期拒补沿用已有改价编号、用户答复和计价依据。早期只记一笔实退的拒补单继续可读。退款写入均使用 UUID v4，沿用原请求标识和内容可重放，修改原请求内容、使用已过期版本或超出可核待退金额返回 HTTP 409。多笔实际退款分别保留金额、实际发生时间、登记时间和经办人。

停送保留已领取的份额、原约定数量和已有实绩。`remainingHearts` 仍代表原约定的未履约数量，`stoppedHearts` 表示已停止的数量；停送时当前可领数量归零，原未承接量另列。已停送的数量不进入逾期催送。原承接和正式日报可按原请求重放。新领取和正式日报会被拒绝，有原因的补报和更正继续保留作待核依据。待核报告可能影响应退心款，两条退款入口均等待相关依据核对，已有实退保留。

旧退款协议可明确选择按原付款核对未送付费心款（`original_paid`），或记录心款退法待核（`pending_review`）。买赠、折扣、原计价分配或异常到账无法核实时保存待核记录。派单人可登记业务规则、付款和已登记实绩都能明确支持的款项。付款凭据、已入账冲正和审批承接见 Q2、Q5、Q6。[待确认规则](heart-delivery.md#需要业务方确认的决定)

普通订单原实收 50.00 元，送达 80 颗后停送 20 颗，双方确认按原价应退 10.00 元。首笔退 6.00 元后尚待退 4.00 元，净实收 44.00 元。退足后净收 40.00 元，派抽及团抽各 4.00 元，两名送心员各 16.00 元。旧跨期拒补算例原实收 70.00 元，实际退还 3.50 元后净收 66.50 元。按到账颗数每颗各扣 0.05 元，190 颗的送心员报酬 47.50 元、派抽及团抽各 9.50 元，实补为 0 元。

## 按次结算

管理端「俱乐部管理 → 结算核对」要求本团有效成员持有 `CLUB_FINANCE_READ`。在「入账流水」可以查团费，也可以输入团员四位 ID 核对个人流水。点击流水的订单号可打开当单的计价、实收实退和结单依据。停送订单分列服务款的应退、实退及待退，额外补偿与责任扣款各有记录。团员端「我的承接 → 承接详情 → 本人送心结算」提供本人各段预计和实绩报酬，「派单 → 本人派单结算」提供本单派单人的预计和实际派抽、兑现的个人让利及净额。客户从「我的订单 → 查看订单详情」核对本单状态和客户侧现金收退。

| 请求 | 用途 |
| --- | --- |
| `GET /api/admin/club/settlements/orders` | 只读核对本团的送心、代跑和陪玩结算订单。返回当页摘要 `items` 和符合筛选条件的总条数 `total`。 |
| `GET /api/admin/club/settlements` | 送心结算游标列表，供已有调用方使用。 |
| `GET /api/admin/club/orders/:orderId/settlement` | 核对原报价、首段抽成规则、各段和各人预计与实绩、款项、当前和上一份计算单。 |
| `GET /api/admin/club/orders/:orderId/settlement/calculations/:calculationId` | 读取当时保存的报价、款项、有效日报及原版本。 |
| `GET /api/employee/club/orders/:orderId/settlement` | 有效团队成员读取本人在本单对应的送心或派单金额。 |
| `GET /api/client/orders/:orderId` | 正式按次结算返回本人的 `settlement.status`、`settlement.cash`，有停送时附本人可查的 `settlement.termination`。 |

结算订单默认查询三个业务板块，按订单 ID 降序。可组合筛选完整订单 ID 或十六进制前缀（`orderId`，大小写均可）、业务板块（`businessType` 为 `heart_delivery`、`daily_run` 或 `companionship`）、结算状态（`status`）与北京时间结单日期（`closedFrom`、`closedThrough`，格式 `YYYY-MM-DD`，包含首尾自然日）。日期依据送心的 `closedAt` 和代跑、陪玩的 `close.closedAt`，有日期条件时仅返回已结单订单。页码 `page` 从 1 开始，接口 `pageSize` 支持 1–100，界面可选 10、20、50、100，默认 10。筛选和分页不会写入计算快照。

送心按次和服务订单沿用各自的实时结算状态。旧按颗订单按已有计算记录显示 `legacy_calculated`（曾生成）或 `review_required`（待核对），有实际结单日期时显示 `closed`（已结单）。

按次结算以 `priceUnit: gift_times` 标识。预计按所有已约定计价段和净承接份额计算，实绩按最新有效日报计算。改派时扣除移出的份额，同一团员的多份额合并，自派自接时分别列派单净额和本人送心报酬。派抽和团抽沿用发布时锁定的每次金额，实际到账颗数独立展示。误送超出净份额的次数留作实绩，计酬上限沿用约定份额；同业务日的普通期和双倍期分别保留明细。报价和结算均按整分核算。

`planned` 和 `totals` 分列派抽原额、个人让利、派单人净额、团抽原额、平台优惠、促销赠送成本、团费净额与送心报酬。部分履约按原报价锁定的整分兑现优惠；已付款的续段和已实补的改价保留各自的价格与收款记录。`cash` 分列原实收、续段实收、改价实补、应退、实退、待退、超退和净实收。

履约完成或已停送、有效实绩和账款核平后，状态为 `ready_to_close`（待结单）。仍有送心义务时状态为 `in_progress`（履约中）。退款未核平、已确认的续段未实收、改价未生效或依据存在差异时显示 `review_required`（待核对）。V6 计算单按完整有效依据生成编号，同一依据并发查询复用记录。有效补报或更正更新当前计算依据，历史计算单保留。查询计算单与生成快照不改写结单状态或余额。

正式提前停送沿用原确认报价，从最新有效履约重算应退。已实收但未派发的停送订单也纳入财务和本人派单核对，保留确认报价和收退款，实退核平后可生成零实绩的最终计算单。派发前尚无锁定的抽成与预计报酬。派单人和获授权的财务可核对退款登记人、原因和依据。客户可查看本人订单的实退金额、发生时间和公开停送说明。

结算纳入已登记的续段收款、实补、已确认拒补及实退。未确认的改价与续段保留查阅，按阶段显示。

额外客户补偿和责任扣款由结算查询读取同团同单的 `club_financial_adjustments`。一笔责任扣款用一条 `member_penalty` 记录，`status` 同时描述申请和生效状态。额外团费补偿使用 `customer_compensation`。财务可查申请与决议依据。只有 `approved` 记录计入分配，批准的补偿转为应退，按实际退款记录进入实退。待确认或驳回的记录不改变分配、待结状态或最终计算单。全团罚款按无 `orderId` 的独立记录处理。关联订单的责任扣款归入团费，目标团员有本人送心报酬时另列扣款及净额。对本单无派发或承接权限的责任团员，订单依然不可见。

写入方使用 `clubId` 和关联订单的 MongoDB `orderId`，保存整分金额、原因、申请或发布人、决定人和发生时间。额外补偿的每笔实退保存独立请求标识、整分金额、实际发生与登记时间、登记人。`revision` 从 1 起，每次状态或退款变更原子递增。

通知由已持久化的 `member_penalty` 生效记录驱动。费用业务可在成功写入后调用 `AppNotificationService.publishApprovedPenalty(penaltyId)`，后台也会定期补齐未处理记录。通知与结算都要求已批准、有效的决定人与时间、正整数分、有效的被罚款人与提交人，并且没有退款记录。决定之后的职务变化不影响原决定。事件键为 `club.penalty.approved:<罚款ID>`，只向团员端的被罚款人和提交人各投递一次重要通知。核对字段 `notificationPublishedAt` 记录通知事件入库时间，沿用原罚款 `revision` 与结算依据。

### 确认结单与结单后更正

本单派单人在团员端「派单 → 本人派单结算」查到「待结单」后，可以按该份计算单确认结单。结单同时显示「已入账」，标明结单人、时间和原计算单。客户侧继续从订单详情核对履约、结单时间和现金。未结单时，老板可续段，包括原约定已经送完的订单。已结单的原约定、收退款和计算单可追溯。

下表按各列所示路径请求，提交用的 `requestId` 为 UUID v4。

| 请求 | 用途与载荷 |
| --- | --- |
| `POST /api/employee/club/orders/:orderId/settlement/close` | 原派单人提交 `{ requestId, calculationId }`，使用当前 `finalCalculation.id`。成功返回 `status: "closed"`、结单人、时间、请求和计算单版本。 |
| `GET /api/employee/club/orders/:orderId/daily-reports/:originalReportId/correction-requests` | 送心员核对本人日报的更正。本人日报页也标明申请结果。 |
| `POST /api/employee/club/orders/:orderId/daily-reports/:originalReportId/correction-requests` | 送心员提交 `{ requestId, expectedVersion, lines, reason }`。未结单的日报更正继续使用原立即生效接口。 |
| `GET /api/employee/club/orders/:orderId/settlement/cash-correction-requests` | 原派单人核对可更正的实收实退及申请。款项各有原登记额、当前金额和版本。 |
| `POST /api/employee/club/orders/:orderId/settlement/cash-correction-requests` | 原派单人提交 `{ requestId, movementRequestId, movementKind?, expectedRevision, correctedAmountCents, evidence, reason }`。同一来源编号用于多类款项时，须同时指定类别。 |
| `GET /api/employee/club/settlement-corrections` | 团长或副团长从「调整审批 → 结单更正」读取待审批记录。 |
| `PATCH /api/employee/club/orders/:orderId/settlement/corrections/:requestId/decision` | 团长或副团长提交 `{ expectedRevision: 1, decision, reason? }`。决定为 `approved` 或 `rejected`。 |

结单与续段、日报和款项更新核对同一订单上的版本。关联调整先在订单登记待写入操作，再写调整记录，最后清除标记。单机 MongoDB 也可从标记恢复。结单在一个订单写入中发布原计算单标识、结单时间、基础分项流水和本次实际纳入的罚款 ID。个人让利、平台优惠和赠送成本只记已履约部分，原派抽、原团抽和送心报酬分别列账。先前登记的真实补偿退款沿用其原有流水。入账允许个人及团费余额为负。

日报申请待审期间保留当前有效版本和余额。获批后保留原日报和计算单，追加更正版、关联原计算单的差额和更正计算单。现金更正保留原转账记录，只登记由审批确认的金额差额。普通款项更正影响订单现金核对。更正已记团费的额外补偿实退时，按该原团费流水的差额追加一笔。现金更正无需登记第二笔线下转账。财务端须有 `CLUB_FINANCE_READ`，可查原结单、审批依据及差额。普通团员从「个人余额」只查看本人分录。

退单已返券的订单，获批更正把最新有效实绩从零改为正数时，同时恢复原单用券并保留先前返还时间。后续获批将实绩改回零可以再次返还。另一单已占用原券时，更正继续待审，原单与另一单的实绩和款项保留当前状态。

### 罚款与额外补偿经办

| 请求 | 经办与数据 |
| --- | --- |
| `GET /api/admin/club/penalties` | 管理端团长、副团长或具备财务查看授权的账号读取本团罚款。`canPublish` 表示当前账号可发布。 |
| `POST /api/admin/club/penalties` | 管理端团长或副团长提交 `{ requestId, memberUserId, amountCents, reason, orderId? }`，发布人与提交人为同一账号。可关联已分配派单人且未取消、未结单的订单。 |
| `GET /api/employee/club/orders/:orderId/financial-adjustments` | 本单派单人查看各笔申请、决定和实退。`canRequest` 表示订单可申请额外补偿，`canRequestPenalty` 表示仍可申请关联罚款。 |
| `POST /api/employee/club/orders/:orderId/financial-adjustments` | 本单派单人提交 `{ requestId, kind, amountCents, reason }`。`member_penalty` 另填 `memberUserId`，`customer_compensation` 以订单老板为对象。 |
| `GET /api/employee/club/financial-adjustments` | 团长、副团长读取本团待确认调整。 |
| `PATCH /api/employee/club/financial-adjustments/:id/decision` | 团长、副团长提交 `{ expectedRevision, decision, reason? }`。决定为 `approved` 或 `rejected`。 |
| `POST /api/employee/club/orders/:orderId/financial-adjustments/:id/refunds` | 本单派单人登记获批补偿的实际退款，提交 `{ requestId, expectedRevision, amountCents, occurredAt, evidence? }`。实际时间带时区，介于首笔收款与当前时间之间。可分次退，合计不超过批准金额。 |
| `GET /api/employee/club/balance` | 本人已入账余额、流水和随结单扣记的本人罚款。 |
| `GET /api/admin/club/balance`、`GET /api/admin/club/balance/members/:userId` | 有财务授权的管理端账号核对团费或指定团员账户流水。 |

`requestId` 为 UUID v4。同一提交人重试相同申请或发布请求时返回同一记录，同一补偿实退以补偿 ID 和请求 ID 识别重试。决定与实退使用 `revision` 条件写入。批准或驳回的决定、实退金额和时间、登记人及选填凭据均随原调整记录保存。

独立罚款将有效决定作为本人借记与团费贷记的共同凭据，两项使用相同流水事件键 `club.penalty:<罚款ID>`。订单罚款生效后纳入核算，实际余额在结单时变化。结单写入方须在同一次 `club_orders` 原子更新中写入 `closedAt` 和 `settlementPenaltyIds`（本次核算冻结的本单生效罚款 ObjectId 数组）。`adjustmentPostings` 按确切 ID 与生效时间核对后生成个人借记和团费贷记。订单结单或取消后不再新增或批准该单的关联罚款，原生效操作可按原请求重试。团费补偿以每笔实退款为团费支出凭据，批准后的待退款进入订单应退，退款登记后进入实际流水。结单按扣罚前送心报酬入账，派抽、团抽、优惠与赠送成本按各自分录核算。已冻结罚款和已登记补偿由原记录提供入账依据。

### 管理端运营仪表盘

管理端首页 `/#/dashboard` 展示本俱乐部的经营快照和周期分析。两者独立读取，返回前台、手动刷新或页面可见时的 30 秒轮询会更新数据。切换日期仅刷新周期分析。运营指标、全部待办和待结单行可打开对应明细，预览各取最多六笔。图表字段、权限、时间边界及历史数据说明见[驾驶舱统计口径](specs/dashboard-analytics.md)。

| 接口 | 口径 |
| --- | --- |
| `GET /api/admin/club/dashboard` | 订单部分统计已分配派单人的待派单笔数、可承接次数、有效履约次数、已知到账颗数和改价退款待办笔数。财务部分显示待结单笔数、对应净实收及已入账团费余额。 |
| `GET /api/admin/club/dashboard?view=snapshot` | 驾驶舱使用的全量快照。订单权限附带派发状态、履约完成率分子分母及团员贡献；财务权限附带原始收款总额和平均值。 |
| `GET /api/admin/club/dashboard/analytics?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD` | 含首尾日期，最多 90 个北京自然日。订单和财务分析按权限分别返回。 |
| `GET /api/admin/club/dashboard/orders` | 仪表盘明细按 `metric` 选取构成该指标的订单，可用下表中的单项属性继续筛选。旧链接的跨字段关键词 `q` 在页面上单独标明，可清除。结果按订单 ID 倒序。 |
| `GET /api/admin/club/supervision/orders` | 订单监管默认合并送心、代跑和陪玩订单。`businessType` 可选 `heart_delivery`、`daily_run`、`companionship`，与其他记录属性取交集后统一分页。每行返回所属板块；使用 `page`、`pageSize` 时另返回完整匹配数 `total`。 |
| `GET /api/admin/club/dashboard/orders/:id` | 有订单查看权限的管理员可核对身份、派发方式及对象、每位送心员承接份额、实际已送、有效履约、到账和原始报价版本。按次分段列出报价约定日量、派发执行窗口及定向待承接排期。团员排期按分段、执行日期汇总已承接的每日净份额，已改派的次数归入新的排期。历史按颗订单保留按颗份额及到账记录，未知到账单独列明。 |

仪表盘的 `metric` 支持 `all`、`pending_dispatch`、`claimable`、`fulfilled`、`received`、`action_required`、`attention` 和 `ready_to_close`。其中 `pending_dispatch` 统计已指定派单人且可以派发的草稿和待派单。`attention` 是待分配派单人、待派发和改价退款待办的并集。

监管页 `/#/club/orders` 中每笔订单只有一个当前状态。服务端用同一份派发、有效日报、改价退款和结单记录生成 `status`，表格标签和状态筛选均取该值。比如直接派单的草稿显示「草稿」，已指定派单人的客户端新单显示「待派单」。

| 监管属性 | 匹配方式 |
| --- | --- |
| `orderId` | 完整订单 ID 或十六进制前缀 |
| `source`、`status` | 按订单来源或当前状态的枚举值精确匹配 |
| `recipientGameAccount` | 在收心游戏账号内按字面检索 |
| `customerName`、`dispatcherNickname` | 分别对表格所示的老板称呼和派单人昵称做字面检索，兼容历史订单保留的老板称呼 |
| `customerUserId`、`dispatcherUserId` | 分别精确匹配该角色的四位平台 ID |

`CLUB_ORDERS_READ` 授权订单清单与详情，`CLUB_FINANCE_READ` 授权待结单清单和订单响应内的资金字段。累计实收包含原单实收、续段实收和改价实补。详情用登记记录和生效更正给出原报价、实收、应退、实退、净实收和变更依据。

### 个人余额提现

团员在个人余额页申请提现。申请和批准占用可申请金额，账面余额在每笔实际打款登记时扣减。团长或副团长可批准或驳回，驳回释放占用。获批后的分次实付合计达到申请金额时办结。每笔实付关联原申请、时间和经办人，可在本人流水中核对。

| 请求 | 经办与数据 |
| --- | --- |
| `GET /api/employee/club/withdrawals` | 查看本人的申请、决定及实付记录。 |
| `POST /api/employee/club/withdrawals` | 有效成员提交 `{ requestId, amountCents }`。金额为正整数分。 |
| `GET /api/employee/club/withdrawals/review` | 团长或副团长查看待审申请。 |
| `PATCH /api/employee/club/withdrawals/:id/decision` | 团长或副团长提交 `{ decision }`，取值为 `approved` 或 `rejected`。 |
| `GET /api/admin/club/withdrawals` | 具有 `CLUB_WITHDRAWAL_PAY` 权限的经办人查看已批准和已实付申请。 |
| `POST /api/admin/club/withdrawals/:id/payments` | 财务在线下打款后提交 `{ requestId, amountCents, occurredAt, transferReference? }`。发生时间带时区，同一笔付款重试沿用原 UUID v4。同一申请中多笔同刻同额的实际转账可用渠道和流水号区分。 |

## 历史按颗结算计算单

历史按颗订单沿用原计价与结算口径，计算单保留当时的实际到账和历史依据。[按次结算](#按次结算)

获团长授予 `CLUB_FINANCE_READ` 的有效成员可登录管理端，从「俱乐部管理 → 结算核对」（`/#/club/settlements`）直接核对本团结算。在团员端，「我的承接」显示本人送心报酬和完单预计，「派单」的已派发订单显示本人派抽。客户从本人订单继续核对报价、实收和交付进度。

| 请求 | 用途 |
| --- | --- |
| `GET /api/admin/club/settlements` | 分页查询已派发订单。列表标记是否曾生成计算单，当前状态打开详情核对。 |
| `GET /api/admin/club/orders/:orderId/settlement` | 查分段计价、实收、派抽、团抽、团员报酬、日报依据，以及当前计算单或待核对事项。 |
| `GET /api/admin/club/orders/:orderId/settlement/calculations/:calculationId` | 用计算单编号读取当时保存的计算依据。 |
| `GET /api/employee/club/orders/:orderId/settlement` | 有效成员须本人派发或承接本单，返回本人对应的核算项。 |

实绩以已登记的原日报为依据。每名团员按有明确对应关系的原报价段或已实补的续送计价段汇总「实际到账颗数 × 每颗单价」，再按该单发布时的共用口径分别减去派抽、团抽。份额外到账、计价段超额或缺价时保留原始实绩及核对项，明确部分列作可核算小计。赠送次数与通常到账倍率不一致时，仍可用两项已记录的数量试算，差异留待核对。补报和更正申请保留依据，已登记实绩继续供核算。金额用整数分计算；遇到负报酬或超出安全整数分范围时提示核对。

如期完单预计沿用原报价及明确的已承接数量。个人的时段分配无法从已知条件推得时，其预计报酬留待实际核算。派单人的收益按派抽列示，实收栏独立记录经手收款人和金额。

派单时的实收须与原报价一致。正常完单按全部份额及适用计价段核对，提前停送按可核实绩及本单已确认、已退清的金额核对。报酬、派抽及团抽须与净实收核平。待核对的补报和更正须先处理。具备这些条件时，系统按计算版本和输入内容生成带时间的计算单，同一依据重复查询复用原编号和时间。若随后出现补报或更正申请，当前核算显示待核对，原计算单仍可查。

旧按颗买赠订单沿用原单各段单价和计抽口径核算送心报酬。已登记的有效实绩足量完成所有份额和原报价段、且原实收与报价一致时，按各段约定赠心颗数乘以单价列团费赠心支出，同时展示团抽收入、团费净变动和去除赠心成本后的分配合计。买 100 送 5 的算例分列实收 50.00 元、送心报酬 42.00 元、派抽 5.25 元、团抽收入 5.25 元、赠心支出 2.50 元与团费净变动 2.75 元。旧实现遇到部分履约、实绩待确认或提前退单时仍将赠心成本列为待核对，已知的送心实绩按原单单价试算。

历史按颗折扣单显示差额和待核对状态，可核算已知实绩。[优惠结算算例](heart-delivery.md#优惠的使用和出资)

计算单及其分块依据支持单节点 MongoDB。计算单编号从内容生成，用来重取和验证当时的计算结果。买赠计算单使用 V2 保存活动明细，跨期实补完单计算单使用 V3 保存改价与实际补款，停送退款计算单使用 V4 保存停送依据、逐单约定和实退明细。旧计算单继续按原依据读取。[结单与续单](heart-delivery.md#结单与续单)

## 本人承接与排期

桌面与手机都从「我的」进入「我的承接」。时间轴、列表、日历、表格和看板使用同一批本人承接和详情，未排期订单在时间轴与日历下方单列。派单人从团员端导航的「派单」查看整单分工。

- `GET /api/employee/club/orders?responsibility=executor` 返回本人承接列表。用 `limit` 指定页长，以 `nextCursor` 作为下一页的 `after`。
- `GET /api/employee/club/orders/:orderId/assignment` 返回本人持有的份额、对应执行号和排期。按次订单的 `giftProgress` 分列承接、履约和剩余次数，并单列有效日报的实际到账颗数。改派从原团员的份额中扣除相应次数。
- `PATCH /api/employee/club/orders/:orderId/personal-schedule` 接受 `startDate`、`endDate` 和 `expectedRevision`。日期是含首尾日的 `YYYY-MM-DD`，清空时两项均传 `null`。版本冲突返回 409，以最新排期重试。排期只对本人可见，保存时派发窗口、分工每日次数和计价段按原约定执行。

接单区与本人承接沿用相同的撤回历史权限。撤回后，已关联本人执行号的团员可以查阅承接历史。停用团员无法读取或调整排期。
