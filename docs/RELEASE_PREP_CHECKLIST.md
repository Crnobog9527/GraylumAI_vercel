# REL-1 建库日与上线日打勾清单

每次发布复制一份到私密执行记录。逐项填写日期、执行人、批准范围、版本、结果和脱敏证据。只给已验证的项目打勾，失败、未跑、受阻、跳过分别记录。**清单不授予权限**。按 [仓库规则](../AGENTS.md) 和 [建库顺序表](launch/tasks/REL-1-BUILD-PREP.md) 的 ★ 标记逐步取得 Owner 当次同意或由 Owner 亲自操作。版本变化重新核对受影响项并重新获批。

## 建库前 · 第 1–10 步

- [ ] 总控锁定 staging 版本，附 CI、安全检查、独立审查、[预发布演练](runbooks/PRE_RELEASE_REHEARSAL.md) 和 [REL-1](launch/tasks/REL-1.md) 核心项证据。列清待正式验证项，未解决的 P0/P1 不放行。
- [ ] **Stripe 已接入**。核对 staging 沙盒付款及权益对账结果。Owner 核实正式商户账单名 `GRAYLUM AI`、条款、税务、重试策略、正式目录和 `https://www.graylum.com/api/stripe/webhook` 的事件及签名密钥来源。目录复核全部为 `exists`，差异停下处理。
- [ ] Owner 核对 Waffo 拒付邮件通知 `notifyChargeback`、Post for Me 独立项目和回调、各供应商费用上限、OpenRouter BYOK 限额、Upstash 容量、监控及备份保留期。
- [ ] Owner 核对 Resend 域名记录和 SMTP、Google 登录回调、正式站邮箱确认与回跳、阿里云短信专用 RAM 和 Send SMS Hook。关闭 Captcha protection，正式项目不留测试号码。
- [ ] 总控获准后核实目标项目、区域、连接池和平台前提。确认正式站暂停、访问保护到位、新库为空，记录恢复方案。目标不符或已有业务数据即停。

## 建库日 · 第 11–27 步

- [ ] 总控取得本版建库批准。按 [文件建库要求](runbooks/STAGING_REPRODUCIBILITY.md#rel-1-file-built-release-database) 核对 PostgreSQL 17、平台角色、扩展、RLS 设置及 pg_cron 创建与移除权限。正式库不用本机平台替身。
- [ ] 以批准版本列出的实际文件为准。先按文件名执行 `packages/db/baseline/*.sql`，再顺序回放 `packages/db/migrations/*.sql`，每个同名 `baseline/bridges` 文件紧挨对应迁移之前执行。每文件整段一次提交，禁用 `psql -f`。失败记录最后成功文件，核实状态再决定恢复，不能跳过或盲重跑。
- [ ] 记录实际末文件。2026-12-12 核对 staging 代码时为 `0568_library_strategy_version_count.sql`，不代表线上已执行，也不是日后截止号。只读采集结构指纹，对照本版 `built-fingerprint.json` 逐对象核查差异，不引入 staging 测试权限。未知差异未清零就停。
- [ ] 按第 12–17 步分别获批，写入并读回正式环境标记、模型及显示名、未发布 Skill、非密钥种子、连接池与止损限额。核实正式计费倍率 `billing_token_price_multiplier` 为字符串 `"6"`，保持 `stopNewCalls` 开启。
- [ ] 第 18 步核实付款条款版本和基准时间。经批准将审核过的 Stripe 目录绑定写入 `payment_provider_refs`，按套餐或积分包、方式、周期读回唯一当前 live 映射。四条付款路由仍关。随后按第 19–20 步核对限流和功能配置。
- [ ] 按[正式发布手册](runbooks/PRODUCTION_RELEASE.md)核对 Production 变量、定时任务与新库绑定。建库阶段不设置 `SITE_INDEXING`。

## 建库日 · 受保护部署与正式 Micro 实测（第 28–32 步及 32a–32c）

- [ ] 按正式发布手册逐步核对。获批合并到 main 后，另核对部署授权，手动 Create Deployment。记录实际部署版本和 Ready 状态。
- [ ] 总控按第 29–31 步完成受保护部署核验、管理员和模型配置，确认实际连接本次正式 Micro 库，停止新调用时能正确拒绝请求。若部署另日获批，以下建库日待办顺延，公开前必须完成。

### 32a · 100 人并发压测（上线必过）

- [ ] **总控单人执行，Owner 当次批准**。核定版本、目标、100 个独立测试账号及数据写入与清理范围、采样、次数、时段和费用上限。staging 现为免费档，不能代替正式 Micro，历史通过记录只作参考。
- [ ] **32a–32c 各自遵守第 32 步**。默认开启 `stopNewCalls`，只在单独获批的调用窗口临时关闭。保留访问保护、限流、调用前冻结及按天止损。结束、失败或中止立即恢复并读回，核对在途请求、余额、流水和实际费用。无授权、预算无法约束或目标不明时不发请求。
- [ ] [压测脚本](../scripts/loadtest/core-path-load.mjs)原用于 staging，对目标只校验协议和主机匹配，不自动启用模拟模型、处理部署保护或控制花费。先确认获批的受控入口能接收该脚本的认证请求，模型流量去向及预算保护可核实。正式部署禁止配置 `LOADTEST_*`，不能照搬 staging 模型桩或账号重置脚本。若可能产生真实费用，须先有明确额度和可执行的限额措施。前提不满足记受阻，不撤保护、不执行实跑。
- [ ] 仅在私密执行机提供 `LOADTEST_BASE_URL`、`LOADTEST_ALLOWED_HOST`、`LOADTEST_ACCOUNTS_FILE`、`LOADTEST_AUTH_URL`、`LOADTEST_ALLOWED_AUTH_HOST`、`LOADTEST_ANON_KEY`，可选 `LOADTEST_CREDENTIALS_FILE`。核对应用和认证主机都指向获批目标。账号文件含可轮换会话，逐档刷新会回写。文件及新输出目录均放仓库外，`LOADTEST_OUT` 仅用于传递目录。先预演，不发请求。

```bash
node scripts/loadtest/core-path-load.mjs --series --out "${LOADTEST_OUT:?}"
```

- [ ] 上述条件满足后，总控在批准窗口执行一次完整序列。按自由对话、教练、资料库 5:3:2 混合，30 → 50 → 75 → 100 → 50 → 100 人，每档 150 秒，档间冷却 10 分钟。有上一批可比基线时，30 人 p95 漂移超过 10% 判本批无效。

```bash
node scripts/loadtest/core-path-load.mjs --series --out "${LOADTEST_OUT:?}" --go
```

- [ ] 按 [Master Plan 第 2.1 节](launch/MASTER_PLAN.md) 2026-11-04 口径，保留逐档记录、模型耗时、每 5 秒数据库等待与锁采样、CPU 和交换区报表。**两次 100 人档分别核验**，失败 0、超时 57014 为 0、数据库平均 CPU < 60%、交换区不增长、`LWLock:LockManager` 占等待样本 < 2%。按发起时间划分，前 15 秒涌入的整轮 p95 ≤ 16 秒，此后自由对话、教练分别满足整轮 p95 ≤ 对应模型耗时 p95 + 3 秒（教练按每轮三次调用合计）。不用旧的 +2 秒判据或全档混合值。
- [ ] 核对账务，记录实测容量、未达项与差距，交 Owner 确认。缺采样、提前中止或未达标均不得放行，脚本退出成功不等于验收通过。开放前按已批准范围清理测试数据并复查。

### 32b–32c · 分开记录两项测量

- [ ] **32b · [#2143](https://github.com/Crnobog9527/GraylumAI_vercel/pull/2143) 开轮与收尾**。总控按该 PR 正式库清单复测，分列普通轮、续写轮的用户等待、服务端分段及供应商首字时间，不沿用 staging 数字。
- [ ] **32c · 扣费锁独立测量**。总控按 Master Plan 第 2.1 节 2026-12-11 决定，在正式 Micro 上自然发送消息 20 轮。按轮关联并分列开轮、首次冻结、网关耗时和锁等待，记录两次扣费调用合计及其占首字前耗时的比例、锁等待占比及采样分母，避免重叠计时。缺测不记零，压测汇总或 #2143 结论不能代替。
- [ ] 仅当开轮与首次冻结合计占比明显大，或锁等待 **> 2%** 时，才另提改动方案，实施仍须 Owner 批准。否则保留现有扣费逻辑。

## 上线日 · 第 33–42 步

- [ ] 在访问保护下完成管理员、价格与启动门槛、Skill 发布、认证、模型和告警验证。核对账务与恢复演练。正式站不做真钱支付或退款冒烟。
- [ ] 公开获批后，仅在正式项目 Production 设置 `SITE_INDEXING=public` 并重新部署。检查 robots、公开页和私有页响应头，无需改代码。按第 39–42 步开放、回查、留证并交班。
