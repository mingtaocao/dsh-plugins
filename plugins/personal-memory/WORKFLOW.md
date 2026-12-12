# 个人记忆工作流验收
目标宿主 DSH 0.2.2-rc.5。沿用 index.js 的 tools.register、storageDomain.global 和 connection.fetch，页面沿用 client.js 的 main 插槽。复用现有授权边界，新增记忆读取独立授权，默认关闭。无需自动注入。
按以下顺序在隔离 Profile 验收，使用虚构数据。
1. 已确认规则可按需查询，关授权后查不到，不返回历史摘录。
2. 手动创建和从消息创建，检查长文本提示和出处。
3. 两个工作区分别检索，项目规定不串用，旧数据待指定范围。
4. 跨分类多选，保存组合并重开，复制和下载仅包含选择项。
5. 对旧规则提出修改，对照旧版，重复项不新增，冲突需要人工决定。
6. 分批审核后重启，待定项仍在，已确认项不重复出现。
7. 多轮会话展开摘要，查看上下文后返回，筛选不变。
8. 在空白测试环境恢复备份，拒绝损坏文件，回滚历史版本并检查权限。

## 本次验证记录
- Node 24，插件目录执行 `npm ci` 和 `npm test`。测试使用模拟的工具注册、存储和模型流，覆盖权限、作用范围、原文核对、分次审核、同名冲突、版本与恢复校验。
- 隔离 DSH 0.2.2-rc.5 Web Profile 通过 `dsh plugin --profile web add` 加载本地目录。通过 Chromium 在侧栏打开页面、新建全局测试记忆、保存组合、进入提炼页面。重启后确认保留数据，下载 JSON、编辑标题、回滚、恢复备份并核对组合和历史。
- 工具注册参考同版 @deepseek-ai/dsh-tools/lib/index.js 的 register。真实账号模型生成、对话中的工具调度、桌面端及大容量恢复仍待验收。

## 默认目录识别
DSH Host 负责发现 Claude Code、Codex 的 JSONL，Web 面板只按会话编号读取。扫描与导入共用解析规则，索引只缓存元数据，不写回源文件。已有同编号导入记录以本机实时内容优先，失去本机来源时回退导入副本。手动导入授权不覆盖本机日志。验收包括缺失目录、Windows 与 macOS 路径、子代理过滤、追加、移除、去重、搜索、收藏与提炼预览。

参考 CC Switch 的 [Claude Code](https://github.com/farion1231/cc-switch/blob/662e21c58219f436115913241dc422b348319d10/src-tauri/src/session_manager/providers/claude.rs) 与 [Codex](https://github.com/farion1231/cc-switch/blob/662e21c58219f436115913241dc422b348319d10/src-tauri/src/session_manager/providers/codex.rs) 默认目录发现方式。插件沿用自身 JSONL 解析器和 Node 文件 API。

Linux 隔离 DSH Web 0.2.2-rc.5 使用虚构的 Claude Code、Codex 日志进行 Chromium 验证。未导入时两条记录出现在收件箱，来源面板显示目录与数量，打开 Claude 会话后能从提炼入口看到用户原话。Windows 和 macOS 路径通过 Node path.win32、path.posix 用例验证，尚未进行两平台原生实机测试。

## 跨 Agent 工作台迭代
按阶段验收，每步复用现有 main 插槽、storageDomain、默认模型和工具接口。
1. 概览使用去重后全部会话统计，点击日期、来源或项目核对列表。无会话、未知日期均可用。
2. 从双方摘录生成结构化摘要，按内容指纹缓存，变更后重新预览。
3. 汇总重复问题、偏好、纠正、灵感和待办，逐项查看依据，人工确认后入库。
4. 按完整项目标识关联来源，浏览时间线、决定、进展，复制上下文。
5. 检索相关记忆，组合时只复制用户选择的内容，模型请求先预览。
6. 自动分析按来源显式授权，模型变化后暂停，限制单次工作量，检查备份和异常恢复。
