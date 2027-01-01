# 工作区定位访谈和报告

工作区入口已接入，默认关闭。仅支持本机隔离模拟，不能将本机试验开关用作正式准入。

- 空白账号先读 `firstLoop.coachAccess()`。只给合格主体展示 `MentorStart`，传入当前 actor 和建稿后重读业务列表的 created 回调。服务端从唯一匹配的已发布登记取 registration。建稿调用 `opc.start`，不发送开场。
- 回访从本人的业务列表取 actor、businessId、draftId、projectId、roundId、sessionId，传给 `MentorDraft` 的 identity。confirm 由外层提供，类型见 model.ts。工作区已接入 `opc.confirmStep`，每次只提交当前步骤和上游版本，不自动重试。响应丢失时回读最新确认状态，确认成功只推进画布，不自动发起下一轮。
- 新入口以 `firstLoop.coachAccess({ businessId, draftId })` 复核快照和权限。保留原人工录入、模拟登记和既有草稿的独立入口。访谈主体的回合由服务端限制，缺失范围或跨会话请求均拒绝。
- 实际画布复用 PositionCanvas。对话、输入和笔记共用一个 useInterview。历史协议依赖集中在 turn-client.ts。只有主动开场、回复、点选或主动追问会发送回合。断线仅自动查询。权威回读未找到原请求且无活动回合、未取得回合号时，可手动用原内容和编号重试。草稿输入在当前标签页内按账号、业务和轮次隔离。

## 首步独立测试

从仓库根目录使用项目指定的 Node 和已安装的依赖。执行
`node apps/web/src/components/workspace-v3/coach/tests/preview.mjs`，打开 http://127.0.0.1:17611/ 。
该测试页只监听本机，所有标签共享一个内存案例。刷新保留服务端模拟记录，重启或点“新建模拟案例”会换新案例。仅用虚构材料。

建稿后点击开场，依次发送“我在杭州开烘焙店，周末需要订单”和“家长订生日蛋糕”，选 YouTube，再发“现在只有两小时，暂时没有对标”。引用自己的话补齐赛道，核对后确认。通过页首选择慢回复、断线、整理失败、日限或撤权。本页模拟接口、响应和确认，不加载私有内容，不连应用服务。

自动验证使用 `pnpm --filter web exec vitest run src/components/workspace-v3/coach/tests/preview.test.ts` 和
`pnpm --filter @repo/api exec vitest run src/services/coachAccess.test.ts`。前者需本地 Playwright Chromium。

## 后续流程验收范围

本机隔离验证以同一访谈的工作流依赖推进诊断、对标和方案。第 4 格单独确认生成与定稿，完成后只进入同一份策略的目标页。模拟回执只用于本机测试，不能作为真实对标或付费验收结果。


- 服务端按已绑定工作流的字段标识与依赖关系确定三步。旧单步测试保持原状。每步共用会话，按步骤恢复原话、手改和请求。第 2、3 步沿用已有研究工具，关键词、账号选择和继续搜索都不自动发起对话。合格数量和短缺选择只读研究回执，生成前再次核对报告来源。
- 第 4 格读取服务器报价，用户同意后发起报告回合。浏览器只用原会话和轮次查回执。结果未明时只自动查回执，手动重试必须沿用原请求编号并再次确认报价。已交付的受限报告只展示诊断。定稿复用现有账号归属或平台定位确认，回读当前业务、已发布草稿和策略版本后进入目标页，目标与计划需要用户自行确认。
- 全流程本机模拟用 Node 26 运行 `pnpm --filter web exec vitest run src/components/workspace-v3/coach/tests/flow.browser.test.ts`。如需手动复验，提前创建空目录并把环境变量 `COACH_SHOTS` 设为该绝对路径。测试会生成截图和 index.html。仅在 127.0.0.1 上提供该目录，使用独立浏览器上下文。页面使用真实组件和查询缓存，所有接口、模型、取数与账本均为本机替身。刷新可恢复本标签的虚构案例。
- 首次进入点建立草稿和开始对话，每步模拟开场会填好笔记。诊断步点击继续搜索拿到模拟证据，依次确认。报告可先取消生成，再确认生成、核对、定稿。专项用例可在新标签中用 `?second&short`、`?second&keywords`、`?report&lost`、`?report&unresolved`、`?report&restricted`、`?report&slow`、`?report&refused`、`?report&changed` 和 `?report&brand` 打开。第 2 或第 3 步说「每周两小时」可比较修改前后的时间。采用后回到第一步，重新核对后续笔记。
