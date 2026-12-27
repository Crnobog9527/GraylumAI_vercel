# 测试站空白定位模板

供 Graylum 研发按 #4403 操作。只在工作区模拟入口和服务端权限检查已部署、旧版目录与功能广场已排除专用模块后登记。撤回代码前先撤回模板。脚本不设置名单、会员、付费额度、模型或任何应用开关。

登记项名为 `sim-blank-seven`，模块编号为 `41500000-0000-4000-8000-000000004403`。它使用独立的合成文档、三个步骤与七个必填字段。报告标题和第一节标明「模拟报告，内容不是真实分析」。正文保留用户确认的内容。

## 生成 SQL

在已核对版本的仓库 `packages/api` 目录操作。把 `管理员编号` 换成已有、有效的测试站管理员 UUID。使用主窗口已关联的 Supabase 工作目录。生成器核对项目编号，仅输出 SQL，不连接数据库，无需数据库密码、证书、应用配置或新凭据。

```sh
umask 077
blank_dir=$(mktemp -d)
blank_sb="$HOME/.graylum/controller-tools/sb"
blank_actor="管理员编号"
blank_project=$(cat "$blank_sb/supabase/.temp/project-ref")
for action in status register withdraw
do
  pnpm exec tsx src/scripts/stagingBlank.ts "$action" "$blank_actor" "$blank_project" > "$blank_dir/$action.sql" || break
done
```

SQL 含管理员编号，只保留在私有临时目录。先检查三份文件均完整生成。生成器拒绝错误的项目编号，但 SQL 文件本身无法判断远端项目。不要移到其他项目执行。

## 主窗口执行

每次提交前再次核对当前关联项目为 `gvcpmcunmfrbxuwimxfa`，一次只提交一个完整文件。不要拆开执行。每份文件中，管理员、登记、指纹检查与所有写入在同一事务中，失败整体回滚。最后一条只读查询回报提交后的 `status`。如果连接中断、没有返回状态或结果不明确，先用 `status` 核对，再决定是否重试。

```sh
run_blank_template_sql() {
  case "$1" in status|register|withdraw) ;; *) return 2 ;; esac
  test "$(cat "$blank_sb/supabase/.temp/project-ref")" = "gvcpmcunmfrbxuwimxfa" || return 2
  test -s "$blank_dir/$1.sql" || return 2
  supabase db query --linked --workdir "$blank_sb" -f "$blank_dir/$1.sql" -o json
}
run_blank_template_sql status
```

1. 首次核对应为「未登记」。已启用时无需重复登记。遇到同名异物、模块被复用或模板变化，停止操作，不覆盖任何记录。
2. 准备好后单独执行 `run_blank_template_sql register`。启用数将超过 100 时会回滚。重复登记复用同一版本。再执行 `run_blank_template_sql status` 应为「已启用」。
3. 核对旧版定位入口、技能选择器和功能广场均无模拟模板。由浏览器验收确认名单内有效会员能从新品牌空白填写并定稿，免费、过期及非名单账号不可用。核对积分、冻结和平台任务均无新增，已有真实定稿和账号绑定不变。

## 撤回和恢复

**Owner 体验期间不要撤回。** 撤回后，模拟定位无法新建、确认或定稿。用模拟定位建的作品不能再存标题和简介、打不开回执，也建不了新作品。资料、报告、稿件、回执和模块记录仍保留。

确认需要停用时单独执行 `run_blank_template_sql withdraw`，仅停用这个登记和专属模块。再用 `run_blank_template_sql status` 确认「已撤回」或「未登记」。重复撤回不删除记录。重新执行 `run_blank_template_sql register` 恢复原有功能，核对「已启用」并复查旧作品与回执。

## 开发验证

在 `packages/api` 下运行 `pnpm exec vitest run src/scripts/stagingBlank.test.ts` 检查生成器，再运行 `node --import tsx scripts/staging-blank-check.mjs --local-only`。后者使用仓库的独立临时 PostgreSQL 容器，实测管理员拒绝、满额回滚、登记两次、撤回两次、再登记、指纹冲突与同名异物拒绝。
