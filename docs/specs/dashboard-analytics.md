# 管理端运营驾驶舱统计口径

首页使用 React 19.2.4、React Router 7.13.0、Ant Design 6.3.0 和 ECharts 6.0.0。管理端外壳继续提供导航、面包屑、通知及页脚。首页路由区分经营视图与指标明细，后者沿用订单列表和详情抽屉。组件共享页面级 Axios 请求，图表使用 ECharts 模块化 SVG 渲染、原生日历网格与排行条。

## 数据来源

下表中“快照”指既有 `GET /api/admin/club/dashboard` 的新参数 `view=snapshot`。“周期”指新增 `GET /api/admin/club/dashboard/analytics`，参数 `startDate` 和 `endDate` 均为 `YYYY-MM-DD`。默认近 30 天，也可选近 7 天、近 90 天或自定义 1 至 90 天。数据库查询从起日北京时间零点开始，在终日次日零点截止，按自然日补齐无记录的日期。

| 指标或图表 | API 与字段 | 统计口径 |
| --- | --- | --- |
| 待派发、可承接、已履约、改价退款待办 | 快照 `operations.pendingOrders / claimableGiftTimes / deliveredGiftTimes / actionOrders` | 各为已指定派单人且可派发的草稿及待派单笔数、可承接次数、累计有效履约次数、有改价退款行动项的订单笔数。对应原指标钻取。 |
| 总收入、平均订单价值 | 快照 `receiptStats.totalRevenue / averageOrderValue` | 送心原始回执实收，单位分。均价为原始收款总额除以有效回执订单数，四舍五入到分。页面用元展示。续单、补款和退款另入结算核对。 |
| 团费余额 | 快照 `finance.clubBalanceCents` | 财务服务的已入账净余额，单位分。入口通向财务流水。 |
| 订单趋势 | 周期 `orders.days[].date / newOrders / publishedOrders` | 按送心订单创建日计笔。第二条线表示该日创建且当前派发状态仍为已发布的子集。日期选取创建队列，状态取查询时刻。 |
| 履约完成率 | 快照 `orderStats.fulfillment.delivered / agreed` | 已建立派发分段的按次送心订单，汇总订单详情投影的有效履约次数、约定赠送总次数，再相除。分母为零时显示“暂无约定次数”。 |
| 订单状态分布 | 快照 `orderStats.statusStats[].status / count` | 按送心订单当前 `dispatchStatus` 互斥分组，待派单映射为中文标签。百分比分母为全部送心订单。订单监管页另有综合履约、改价、退款与结单信息的“当前状态”。 |
| 订单来源对比 | 快照 `operations.sources[]` | 按 `source` 区分直接派单和客户端下单。约定与有效履约比较用 `agreedGiftTimes / deliveredGiftTimes`（次），订单数用 `orders`（笔），已知到账用 `knownReceivedHearts`（颗），单位分别切换。 |
| 业务类型分布 | 周期 `orders.businesses[].businessType / count` | 按创建日分别统计送心订单集合及服务订单集合的代跑、陪玩订单，三板块各计笔数。 |
| 收款与客单价趋势 | 周期 `finance.days[].date / receivedCents / receiptCount` | 按原始回执 `receipt.receivedAt` 的北京收款日计入。实收以元显示，均价按当日有效回执笔数计算。无回执日的均价留空。 |
| 订单活跃日历 | 周期 `orders.days[].date / newOrders` | 与订单趋势共享同一日序列，颜色表示当天新建送心订单数。按月分组，键盘、触摸或鼠标均可查看日期和数值。 |
| 订单高峰时段 | 周期 `orders.hours[].weekday / hour / count` | 同一创建队列按北京时间星期一至日、0 至 23 时汇总，单位笔。 |
| 派单人、收心账号订单排行 | 周期 `orders.dispatchers[].userId / nickname / count`、`orders.accounts[].account / count` | 在所选创建队列按当前派单人或收心游戏账号分别计笔，列前五名。每行占比以同期全部送心订单为分母。 |
| 派单转化漏斗 | 周期 `orders.funnel.created / assigned / published / claimed` | 对同一批创建订单逐级取交集，依次要求有派单人、有发布记录、已有承接分工。每层均以创建数计算占比。该图表示当前可核实的阶段证据。 |
| 团员履约贡献排行 | 快照 `orderStats.topMembers[].userId / nickname / deliveredGiftTimes / ordersCount` | 复用订单详情的分工与有效履约投影，按团员归并，每位每单计一笔，按有效履约次数列前十名。 |
| 派单与履约待办 | 快照 `operations.attentionOrders / attention` | 总数按全部匹配订单计算，最近六笔可按履约进度排序。搜索与来源筛选进入完整待办清单，详情保留原订单号和业务操作。 |
| 结算核对 | 快照 `finance.readyOrders / readyNetCents / ready[]` | 服务端结算条件满足的按次送心单，显示待结笔数、待结净实收及最近六笔。财务核对和逐单入口沿用原页面。 |

订单权限为 `CLUB_ORDERS_READ`，财务权限为 `CLUB_FINANCE_READ`。服务端逐次校验当前用户与本俱乐部权限，分别构建订单、财务响应。金额及关联账号榜单只出现在对应授权数据域内。

## 历史字段与候选图表

- 旧仪表聚合读取订单顶层 `reportedGiftTimes` 和派发分段 `dailyGiftTimes`。当前存储的有效履约来自日报及更正，约定总次数来自已确认计价与履约分段。新版直接取订单详情所用的两个汇总量，保留分子、分母供核对。
- 旧收入趋势固定写零，累计收款只查询 `receipt.receivedCents`。新版优先读取回执的 `receivedAmountCents`，兼容旧字段；有金额但无收款日的历史回执只能计入全量指标。
- 旧趋势的“完成订单”实际按 `dispatchStatus === 'published'` 统计。新版保留该队列并标为“其中已派发”。支付方式缺少统一存储维度，取消、退款及履约完成缺少覆盖历史记录的一致事件日，暂缓相应占比、事件日趋势与全生命周期漏斗。
- 订单记录可以归属派单人、承接团员和收心游戏账号。团长职务与订单业绩缺少独立归属关系，首页按可复核的派单与履约记录排行。退款原因散落在不同业务流程且含自由文本，暂缓原因分布。
- 核对、异常和已结单是不同业务状态。当前首页快照提供待结净实收和可结单清单，已核对金额、异常核对数需要独立核对状态。正式财务结论以原单核算及账簿为准。
