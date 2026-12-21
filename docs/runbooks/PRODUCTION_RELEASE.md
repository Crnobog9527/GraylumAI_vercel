# REL-1 正式发布操作清单

从[建库日清单](../RELEASE_PREP_CHECKLIST.md)接续。总控逐步记录[顺序表](../launch/tasks/REL-1-BUILD-PREP.md)对应步骤和证据。**建库、合并 main、部署、正式测试、平台变更和公开开放各按当次批准执行**。Owner 亲自处理密钥及标明由本人操作的事项。发生超时先查实际状态，版本或目标不符立即停。

## 一、部署前（24–27）

- [ ] 新库指纹、配置读回和付款映射已核对。正式站保持暂停，部署保护开启，`stopNewCalls` 开，四条付款路由关。
- [ ] Owner 对照第 24–26 步逐项核对正式项目 Production 变量。两个公开应用地址均为 `https://www.graylum.com`，Supabase、数据库连接、`TURN_DATABASE_HOST` 和运行时目标一致。核对 Redis、定时任务、短信、Sentry 与飞书告警。排除测试变量及 E2E 凭证。
- [ ] Stripe 正式密钥和 webhook 签名对应同一正式账户与端点，`STRIPE_CARD_RECONCILIATION_MODE=live`。按第 25 步检查两项结账开关，后台路由仍关。生产价格来自 `payment_provider_refs`。
- [ ] 核对 `SHOTVIVA_BASE_URL` 与伙伴回调白名单。Google Picker 启用时核对 `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY`、`NEXT_PUBLIC_GOOGLE_OAUTH_CLIENT_ID`、`NEXT_PUBLIC_GOOGLE_APP_ID`，未配置记录延期，与 Google 登录分开。促销开关须先有 staging 开关两态验收。
- [ ] 按下方命令检查 build 阶段。每阶段重新取得本机私密名单，每行仅一个变量名。后续将 build 替换为 smoke 或 public。错误须清零，警告逐项说明。工具不读取线上状态，名称齐全不能证明值正确或部署已生效。

```bash
node scripts/check-prod-env-names.mjs --phase build "${NAMES_FILE:?请指定仅含变量名的文件}"
```

## 二、合并与手动部署（28–30）

- [ ] 核对 Owner 批准的 staging 版本及验收记录，经 PR 合并到 main。核对合并结果和 main CI（含 Dependency Audit），不部署旧 main。
- [ ] [部署配置](../../apps/web/vercel.json) 已关闭 main 自动部署。取得部署批准后，在 Vercel 正式项目用 **Create Deployment** 选择已核实的 main 合并提交，确认目标 Production。记录部署 ID、提交和 Ready 状态，复核实际连接新库、启动日志和监控。取消、跳过或仍指向旧部署均不通过。
- [ ] Owner 单独确认恢复站点，保持访问保护，验证未授权访问被挡。撤 www → app 临时 307，根域 308 到 www。按第 30 步仅为 Stripe 和 Post for Me 回调临时放行，绕过凭证不写入记录。确认 Stripe 测试事件成功、错误签名返回 400、定时任务正常，再放行 app → www 的 308。
- [ ] 新版本生效后 Owner 启用 Supabase Before User Created → `public.hook_before_user_created`。核对邮件确认和 Google 回跳、Send SMS Hook 可达、`SMS_PROVIDER=aliyun`。此时不设 `SITE_INDEXING`，核对 robots 全站禁止抓取、首页响应头含 noindex。

## 三、受保护冒烟（30a–37）

- [ ] Owner 注册管理员，获批授权后核对管理员可进入、普通用户被拒。Owner 填后台密钥槽、客服邮箱和止损设置，核对研究工具费用上限。
- [ ] 读取模型价格，按顺序表第 2 节核对 `billing_payg_start_thresholds` 全部启用用途，含文风取帖四项。核对正式模型显示名、倍率 6 和有效价格。逐项记录缺项或差异。
- [ ] Owner 确认样例及具体版本后发布 Skill。按 30e1 用正式发布记录配置 `PUBLISH_MONITOR_HANDBOOK_PACKAGE`，获批重新部署。核对 smoke 名单、复盘包生效、B8 配置差异与 B9 权限及私有存储。
- [ ] 先确认对话未报 `TURN_DATABASE_MISMATCH`。第 33 步前先完成以下建库日实测。
- [ ] 按[建库日清单](../RELEASE_PREP_CHECKLIST.md)第 32a–32c 步逐项获批并执行。正式 Micro 100 人并发压测必须通过，另附 #2143 开轮与收尾复测、20 轮自然对话扣费锁分段记录。分别核对费用和 `stopNewCalls` 恢复状态。
- [ ] 按 [REL-1 第 4 节](../launch/tasks/REL-1.md) 分项记录 K1–K7、K10–K13。真实短信、模型等先核对次数及费用授权，仅在批准窗口临时关闭 `stopNewCalls`，结束立即恢复并读回。
- [ ] Owner 核对 Shotviva 后台密钥槽与对端配置，经授权验证正式连接、回跳、档位允许与拒绝、断连和失败。出图另核预算。X、YouTube 真实发布按第 34 步分别获批并由 Owner 在场授权。
- [ ] 付款以 staging 沙盒完整证据为准。经批准逐一打开并读回 `card`、`card_cn`、`wechat_pay`、`alipay`，验证可建单即停。**不做真钱付款、退款或拒付冒烟**（K8、K9 取消）。
- [ ] 确认 Sentry、止损邮件和飞书测试告警实际收到，每日对账成功。核对核心 12 项、资料库积压清理、备份恢复演练、无未解决 P0/P1。开放前列清测试及诊断账户，按 41a 另获批准清理并复查。

## 四、公开开放（38–42）

- [ ] Owner 批准开放后，仅在正式项目 Production 设置精确小写 `SITE_INDEXING=public`，核对 public 名单并重新部署同一批准版本。staging 与预览保持未设置。[响应头](../../apps/web/next.config.ts)和 [robots.txt](../../apps/web/src/app/robots.ts)共用[收录策略](../../apps/web/src/lib/robots-policy.ts)，无需手动删除响应头。
- [ ] 核实新部署 Ready。在保护内检查 `/robots.txt` 放行搜索爬虫、拒绝训练爬虫，搜索爬虫仍禁止 `/api/`。首页及公开页无 noindex，canonical、og:url 和 sitemap 指向 www 正式域名。`/login`、`/app`、`/admin` 仍有 `X-Robots-Tag: noindex, nofollow`。不符先停，不撤保护。
- [ ] Owner 撤访问保护，移除并作废回调绕过凭证，复核公开访问、响应头和回调。按批准关闭 `stopNewCalls`，保留限流，核对一次获批对话。
- [ ] Owner 提交 Google Search Console、Bing 和 sitemap，清理过渡变量，复核 E2E 凭证及测试账号已清除。记录部署、Stripe 模式、冒烟、费用与对账、遗留风险和首日告警值守人。

## 五、异常处理

登录或聊天中断、后台不可用、支付或回调异常、扣费或权益不符时，立即停止受影响操作并报告 Owner。按 REL-1 第 4.2 节和授权范围停止新调用、关闭对应付款路由或暂停站点。回退前核对批准版本与数据库兼容性，数据恢复单独处理。记录影响、动作和复核结果，问题未解决不继续开放。
