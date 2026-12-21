# TOPIC-MULTI：一个定位下开多条选题对话；已定稿旧定位"归到账号"

状态：方案（Owner 2026-12-21 已定做完整版，Mira 群 g-graylum#1341）。迁移编号 0573（排在 T-351 的 0572 之后）。

## 要做到什么

- 账号下除了"第一周选题"，还能"新建选题对话"，每条都是独立对话：带选题 Skill，读资料库里这份定位，候选有"采用"按钮，采用后照旧生成工作项（opc_library 返回的工作项结构不变，T-351 读取不受影响）。
- 左侧账号下：置顶的定位策略 → 各条选题对话（按最近活动排）→ 采用生成的工作对话。
- 删除一条选题对话只删这一条，不影响同一定位的其他选题对话和定位本身。
- 已定稿但没挂账号的旧定位：待归类菜单里"归到账号"，按报告平台自动建账号（规则同定稿自动建账号）。

## 现状（只读盘点，2026-12-21）

- `opc_topic_workspaces` 主键是 `draft_id`；`runtime_sessions` 有 `UNIQUE(actor_id, scope)`，选题会话 scope 是 `{kind:'positioning_topic', draftId}`，所以第二条会被拒。
- 最新定义里有 24 个函数碰选题工作区，其中按 `draft_id` 取一行、多行就会出错或歧义的有：`opc_topic_bind`、`opc_topic_read_before_opening`、`opc_topic_read`、`opc_topic_consent`、`artifact_immutable`（重绑标记）、`topic_turn_source`、`opc_topic_original`、`opc_query_before_mentor_basis`（标量子查询会直接报错）、`bill2_scope_allowed_before_library`、`opc_topic_draft_read`、`opc_topic_draft_save`、`opc_topic_draft_from_execution`、`opc_adopt_topics_with_source`、`content_erasure_confirm`（开场和稿件撤销按整份定位）。按 `session_id` 找的（重命名、免费对话列表、按会话删除、删除范围）不用改。
- `opc_topic_openings` 主键 `draft_id`；`opc_topic_draft_versions` 版本号按 `draft_id` 递增。

## 方案

1. **以 `session_id` 作为选题对话的身份**（已是 `NOT NULL UNIQUE`，不加新 id）：`opc_topic_workspaces` 主键改为 `session_id`，`draft_id` 留作普通外键加索引；`opc_topic_openings` 改按 `session_id`；`opc_topic_draft_versions` 加 `session_id`，唯一键改为 `(session_id, version)`、`(session_id, request_id)`。旧数据一对一回填（每份定位现有的唯一一条）。
2. **会话 scope 加 `topicId`**：新建的选题会话 scope 为 `{kind:'positioning_topic', draftId, topicId}`；旧会话 scope 不动（仍唯一）。`bill2_scope_allowed_before_library` 按具体会话匹配。
3. **整段重建**（`CREATE OR REPLACE` 全文，不打文本补丁）上面列出的函数：读取、绑定、开轮来源、采用、稿件版本都改为按会话；`opc_query` 返回该定位的选题会话列表（保留旧的 `topicSessionId` 字段=最早一条，兼容旧前端）；删除一条只动这一条的开场和稿件，整份定位删除时才撤销计费稿件。
4. **接口**：`opcTopicBind`、`opcTopicTurn`、`opcTopicDraft`、采用的入参加可选 `sessionId`；不传时按旧行为取最早一条（新旧代码可并存，部署顺序：先上库，再发前端）。新增"新建选题对话"（同一定位再绑一条，计费同第一条：只在发出开场时按额度扣）。
5. **页面**：选题页地址 `/app/positioning/<draftId>/topics?session=<id>`，无参数时打开最早一条；本地暂存键改为按会话；左侧按列表画多行，账号下加"新建选题对话"。
6. **归到账号**：新函数 `opc_draft_attach_account`（只收本人、已定稿、未挂账号的定位；平台白名单与 `report_account_finalize` 相同；一业务一平台一账号的限制照旧），前端沿用定稿自动建账号的规则和显示名。

## 验证

- 迁移：可重复执行、新旧代码兼容（旧前端不带 `sessionId` 仍可用）、回填前后同一定位的读取结果一致；本机 run-local-suites 覆盖 opc、topic、content-erasure、account-erasure、billing 相关套件；按惯例更新 publish-monitor 的历史重放清单与建库指纹（在 0572 之后）。
- 计费：新建选题对话的开场扣费、重复提交、并发两条同时新建、失败不扣。
- 删除：删一条选题对话不影响同定位另一条；删整份定位两条都删。
- 页面：浏览器验收新建、切换、采用、删除、归到账号；手机和电脑。

## 不做

- 不改采用后工作项的结构和 opc_library 的字段。
- 不改正式库（上线时随正式库建库）。

### 多对话验收用例

同一份已定稿定位下保留原对话 A，再创建 B。分别打开 A、B，刷新并前进后退，检查候选、采用来源和暂存内容各自独立。删除 B 后，旧链接仍能回到 A，B 的带编号链接不能回落到 A。分别验证删除第一条后的无参入口、整份定位删除，以及其他账号无法用编号读写。
