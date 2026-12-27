# 今日任务 · 仅隔离验证，未开放

执行 `node packages/db/tests/run-local-suites.mjs --local-only --only day-tasks`。
当前迁移目录已包含 F-1 占位文件。这里的三个 SQL 片段由测试按顺序在一个事务中安装，不进正常建库。
旧摘要无法保留当天分母和手调顺序，所以另存一张任务表。标题只在读取时从当前授权来源取。
日期由服务端根据品牌阶段选定，无阶段按 UTC。原业务写入不调用任务同步。
两个隔离触发器只保留接手与排期首次确认时间。修改提醒、重试和轮询都不能拿来补打卡。

- 首读取日期、时区和已有行。会员单独同步整品牌，再读全局或一个平台。计数数组顺序为总数、完成数。模拟单列。
- 开作看接手，定稿看当前批次最终版，排期看首次接受，发布看手填实际时间或匹配到的帖子时间，复盘看已保存的决定。
  旧排期和无可信时刻的成功回执不补算。作废、被替代的行保留状态并退出有效计数。
- 手调带任务修订。请求结果未知时按原号查回，不能新造请求。停止写入时保留只读查询和回执。
- 计划优先读 reminder_enabled 与 planned_on，旧列缺省为启用。无计划作品只读 opc_work_ui.reminder_on。
  本段支持现有作品和投放，G-2 接入时需按活动目标和批次替换平台归属，并复验模拟、冻结和改版暂停的判据。
  现有暂停提示只指已排版本与当前稿不一致，不改变外部投放状态。

## 开放前待接清单

1. 在 content_erasure_scope、content_erasure_confirm、growth_work_deleted、opc_work_ui_change 和 growth_position_erasure
   先锁定并收集受影响的作品、版本、账号、目标、阶段和计划项。删源、删非主账号、删品牌及软删作品时，
   在来源消失前调用 growth_day_erase 清行、清覆盖并将回执换成删除标记。部分账号要重算共享步骤，保留无关目标。
2. account_erasure_scrub_content 与 publish_monitor_erasure_scrub 清全部任务、时间标记及请求；
   account_erasure_body_remaining 与 publish_monitor_erasure_remaining 核对正文和业务残留。
   真实入口的删除、注销、重放和迟到并发必须在隔离库复验。当前只在测试中显式调用清理函数。
3. 合入 F-4a 后核对提醒修订与撤销。与 F-5a 同库复验历史只读和空日期。应用层接 workspace_v3、
   protectedProcedure、memberProcedure 和模拟隔离校验，只取登录身份。完成全部保护后再授最小权限。
4. Graylum 研发排号后再生成镜像和指纹。恢复先停写，保留已有任务和回执，按真实事件和当地时间幂等核对。
   没有记录的过去日期不插入任务，不用旧定义覆盖已有数据。
