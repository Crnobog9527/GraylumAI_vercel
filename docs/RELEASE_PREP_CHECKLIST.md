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

## 上线日 · 第 28–42 步

- [ ] 按正式发布手册逐步核对。获批合并到 main 后，另核对部署授权，手动 Create Deployment。记录实际部署版本和 Ready 状态。
- [ ] 在访问保护下完成管理员、价格与启动门槛、Skill 发布、认证、模型和告警验证。核对账务与恢复演练。正式站不做真钱支付或退款冒烟。
- [ ] 公开获批后，仅在正式项目 Production 设置 `SITE_INDEXING=public` 并重新部署。检查 robots、公开页和私有页响应头，无需改代码。按第 39–42 步开放、回查、留证并交班。
