# REL-1 预发布演练

按[发布清单](../RELEASE_PREP_CHECKLIST.md)记录同一版本的三类证据。Stripe 已接入，沙盒付款需单独验证。演练不接正式环境，写入、真实调用或外发遵守 [AGENTS.md](../../AGENTS.md) 和当次授权。

## 1. 本地隔离演练

- [ ] 用干净检出，安装锁定依赖，准备本地 Docker 和浏览器。仓库根目录和 apps/web 下不能有脚本检查的环境文件。不要复制凭证，也不要传入部署绕过 cookie、外部数据库或预览环境变量。
- [ ] 在仓库根目录执行以下命令。只运行不带参数的 preflight 会漏跑演练，跳过构建也不能通过。

```bash
bash scripts/run-release-preflight.sh --local-only
```

- [ ] 核对类型检查、聊天输入前后端测试和构建均通过。隔离浏览器套件 chat、home-routing、auth、admin、admin-config、admin-ops、security、user-extended、user-supplemental 均须通过且零跳过。
- [ ] 可选破坏性套件只允许在一次性本地栈用上述命令追加 `--with-admin-destructive`。未跑记跳过。禁止把写入套件指向共享站点。
- [ ] 记录模拟范围。Stripe 账户、余额及结账展示使用模拟读取，附件存储在内存中。真实支付、外部服务、Storage 权限和签名下载均需另证。

## 2. staging 只读核对

- [ ] 核对本地提交与目标部署相同、无未提交改动，Vercel 和 Supabase CLI 可用。将 `STAGING_WORKDIR` 指向已关联指定测试项目的私密目录（含 Supabase 项目标识与无密码的连接池地址）。以下命令会先校验目标并包含第 1 节本地演练，无需重复跑。

```bash
bash scripts/run-release-preflight.sh --with-preview \
  --preview-url https://auth-staging.graylum.com \
  --staging-workdir "${STAGING_WORKDIR:?请先指定已关联的测试目录}"
```

- [ ] 逐项核对项目、部署 Ready、分支和版本、维护模式关闭。目标不一致立即停止。
- [ ] **当前远程检查无法通过**。[只读脚本](../../scripts/release-staging-readonly.mjs) 拿不到该部署实际使用的运行时绑定，输出 `runtime-binding: not-run` 并返回非零。保留失败结果，向总控报告缺口。单独取得该部署的权威绑定证据，不能以当前项目变量代替，也不能把脚本改记为通过。

## 3. 真实交互与沙盒

以下按 [REL-1 核心项](../launch/tasks/REL-1.md) 和当次验收交接执行。使用指定测试身份和锁定部署，缺前提记录受阻。涉及共享设置变更时先与总控协调，不在浏览器验收批次中改设置。

- [ ] 登录、注册、确认邮箱、Google 回跳、退出、找回密码。普通用户被拒绝访问后台，管理员可进入。
- [ ] 首页路由、聊天流式输出与中断、模型路由和实际运行记录、定位到报告。核对设置生效、维护模式与管理员旁路。
- [ ] 资料、安全、签到、邀请、积分与订阅、工单附件授权下载和跨账号拒绝。
- [ ] 后台设置、套餐、公告、用户、工单、诊断和运营页，核对品牌及首页配置。
- [ ] 仅在 Stripe 沙盒验证会员与积分包结账成功、取消、失败、重复提交、并发和 webhook 重放。逐项对照订单、流水、积分或订阅权益，确认没有重复发放。

## 4. 留证

- [ ] 从 `.release-output/preflight/latest-run.txt` 找到本轮目录，私密保留 `00-release-preflight-summary.md`、日志和实际生成的浏览器证据。PR 只贴脱敏结论、版本、部署标识和未验项。
- [ ] 分开记录配置错误、代码问题、测试假设过时或外部依赖故障。修复后复验受影响项，任何必需证据缺失都不能签核。
