# Graphify Agent 使用方案

> 目标：让 agent 在不反复全文阅读 3.7k 行 Context / 51 个组件的情况下，先定位、再精读、再修改。
> 本文件只讲“怎么用图谱”；系统事实见 `docs/ARCHITECTURE_MAP.md`。

---

## 1. 这套方案由什么组成

| 层 | 文件 | 作用 |
| :--- | :--- | :--- |
| 持久图谱 | `graphify-out/graph.json` | 964 节点 / 3,299 边；查询、路径、影响分析的数据源 |
| 人类可读报告 | `graphify-out/GRAPH_REPORT.md` | 37 社区、god nodes、surprising connections、知识缺口 |
| Agent 入口 | `graphify-out/wiki/index.md` | 按社区的文章索引；每篇含节点/边/文件引用 |
| 交互图 | `graphify-out/graph.html` | 浏览器里点节点、搜索、按社区过滤 |
| 架构/调用流 | `graphify-out/LabFlow-...-callflow.html` | 10 个分区，Mermaid 图 + 调用明细表 |
| 文件树 | `graphify-out/GRAPH_TREE.html` | 文件→符号可折叠树 |
| 社区命名 | `docs/graphify/labels.json` | 人工维护的 37 个社区名；避免 “Community N” |
| 分区配置 | `docs/graphify/sections.json` | 人工维护的 callflow 分区（UI/状态/持久化/项目/任务/AI/通知/主题/部署） |
| 刷新脚本 | `scripts/refresh-agent-map.ps1` | 一条命令重建以上产物 |

> 本次基准（`graphify benchmark`，code-only 语料 48.2k words）：平均每次查询约 1,127 tokens，
> 相对整仓通读约 **57.0x** token 缩减。这是结构导航的估算，不是“理解正确率”的证明。

`graphify-out/` 是生成目录，已加入 `.gitignore`；`docs/graphify/` 与刷新脚本应提交。

---

## 2. 快速开始

```powershell
# 在仓库根目录
powershell -ExecutionPolicy Bypass -File scripts/refresh-agent-map.ps1
```

首次运行 / 大重构后：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/refresh-agent-map.ps1 -Full
```

脚本做的事：

```text
复制 docs/graphify/labels.json → graphify-out/.graphify_labels.json
graphify extract . --code-only      # 首次或 -Full；否则 graphify update .
graphify cluster-only .             # Leiden 社区 + 报告 + graph.html
graphify export callflow-html . --sections docs/graphify/sections.json --lang zh-CN
graphify export wiki .
graphify tree --label LabFlow
graphify god-nodes --top 20
```

前置：`graphify` 在 PATH（`uv tool install graphifyy`）。不需要 LLM key；`--code-only` 只做 AST。
如果配置了 LLM key，可以去掉 `--code-only` 并跑 `graphify extract .` 来纳入 docs/PDF/图片，但这会产生 API 成本。

可选：`graphify install opencode` 会把 graphify skill 安装到 OpenCode 配置目录；本仓库不依赖它，
文档与刷新脚本已经足够让 agent 使用图谱。

---

## 3. Agent 的四种查询模式

### 3.1 从问题定位（BFS）

```bash
graphify query "workspace sync conflict handling"
graphify query "weekly todo acceptance permissions" --depth 3 --budget 3000
graphify query "reverse DDL milestone generation"
```

适合：不知道符号名，只知道功能描述。
输出是沿图的 BFS 邻域；`--budget` 控制 token，`--depth 1-6` 控制范围。

### 3.2 两点之间找路径

```bash
graphify path "LabDataProvider" "serializeWorkspace"
graphify path "saveWorkspaceData" "writePostgresRecord"
graphify path "TaskItem" "LabWorkspaceData" --undirected
```

适合：追一条数据/调用链。默认有向；跨文件 import 走 `--undirected` 更全。

### 3.3 解释一个符号

```bash
graphify explain "serializeWorkspace"
graphify explain "saveWorkspaceData"
graphify explain "TaskItem" --all
graphify explain "normalizeExternalUrl"
```

适合：接手一个函数/类型，先看邻居再决定读哪个文件。
`--all` 列出全部连接（默认 20 条）。

### 3.4 影响分析（反向）

```bash
graphify affected "TaskItem" --depth 2
graphify affected "LabWorkspaceData" --depth 3
graphify affected "sanitizeWorkspaceData" --relation calls
```

适合：改类型/字段前，找所有上游消费方。
注意：AST 图只有静态 import/reference，不含运行时动态调用/反射；结果要再用 grep 验证。

### 3.5 其他

```bash
graphify god-nodes --top 20          # 架构枢纽
graphify diagnose multigraph         # 同端点边折叠风险
graphify benchmark                   # token 缩减估算
```

> `graphify section` 只对已索引的 Markdown 有效；当前 `--code-only` 图没有索引 `docs/`，
> 所以不要指望用它读本仓库文档。需要文档语义时先配置 LLM 并跑 `graphify extract .`。

退出码：`0` 成功；`3` 名称歧义（会列候选）；`4` 无匹配。

---

## 4. 本仓库的推荐查询清单

| 任务 | 命令 |
| :--- | :--- |
| 理解同步/冲突 | `graphify query "workspace sync"` |
| 找同步序列化 | `graphify explain "serializeWorkspace"` |
| 找持久化链路 | `graphify path "saveWorkspaceData" "writePostgresRecord"` |
| 改任务字段前 | `graphify affected "TaskItem" --depth 2` |
| 找权限判断 | `graphify query "canEditTask"` |
| 找周待办验收 | `graphify query "weekly todo acceptance"` |
| 找反向 DDL | `graphify explain "buildReverseDDLPipeline"` |
| 找通知发送 | `graphify explain "dispatchWorkspaceEvent"` |
| 找 AI 导入 | `graphify explain "parseAIDocumentText"` |
| 找主题/字体 | `graphify explain "computeThemeCssVariables"` |
| 找学期继承 | `graphify explain "buildSemesterLineageGraph"` |

---

## 5. 读图谱产物的顺序

给新 agent 的最短路径：

1. `docs/ARCHITECTURE_MAP.md` 的「0. 结论先行」+「3. 数据流」+「13. 已知陷阱」。
2. `graphify-out/wiki/index.md` → 找到对应社区文章（UI / 持久化 / 通知 / 项目 / 任务）。
3. `graphify query` 或 `graphify explain` 缩小到 2-3 个符号。
4. 只读这些符号所在文件的完整上下文（遵守仓库的“禁止局部切片推断”规则）。
5. 改完后 `graphify update .`，并检查 `GRAPH_REPORT.md` 的 freshness。

---

## 6. 图谱的边界（必须知道）

| 限制 | 影响 | 应对 |
| :--- | :--- | :--- |
| `--code-only` 只索引代码 | docs/PDF/图片不进入图 | 需要文档语义时配置 LLM 后跑 `graphify extract .` |
| AST 边为主 | 99.9% EXTRACTED；3 条 INFERRED 是 `indirect_call`（0.1%），没有 LLM 语义边 | 运行时调用、字符串动态 import、事件总线不会出现 |
| 部分文件无符号 | 测试/PowerShell 通常只有文件级节点，没有函数/`it` 级符号；`flushWorkspaceToServer` 这类 const 箭头函数也可能不建节点 | 测试覆盖看 `src/__tests__` 文件本身；查同步用 `serializeWorkspace` / `saveWorkspaceData` |
| 社区是 Leiden 启发式 | 社区名需人工维护 | 改 `docs/graphify/labels.json` 后重跑 `cluster-only` |
| callflow 分区是人工配置 | 新增模块可能落到 “Other” | 改 `docs/graphify/sections.json` 的 community 映射 |
| 图会过期 | 报告记录 `built_at_commit` | 每次改动后跑 `scripts/refresh-agent-map.ps1` |
| 大文件粒度 | 没有函数体/行号级调用图 | 用 `graphify explain` 定位文件，再读源码行号 |

> `GRAPH_REPORT.md` 的 “100% EXTRACTED · 0% INFERRED” 是四舍五入；实际有 3 条
> `indirect_call` INFERRED 边（5/3299 ≈ 0.15%），没有 LLM 语义边。

**不要**把图谱当作：安全分析、运行时性能剖析、数据库 schema 权威、测试覆盖率报告。它只是“结构导航”。

---

## 7. 与其它 agent 代码上下文的对比

| 工具 | 形态 | 强项 | 弱项 | 在本仓库的用法 |
| :--- | :--- | :--- | :--- | :--- |
| **graphify** | 持久知识图谱 + CLI/wiki | 跨文件结构、社区、路径、影响分析；可离线 AST | 无运行时语义；需刷新；大图产物大 | 主导航层 |
| **Repomix** | 整仓打包成 XML/Markdown/JSON | 一次性 handoff、token 统计、Secretlint、Tree-sitter 压缩、MCP | 全量粘贴易超上下文；不持久；会过期 | 给外部 LLM 做一次性评审时用 `npx repomix --compress` |
| **Aider repo map** | 符号摘要 + PageRank + token 预算 | 编辑时最相关的符号地图；默认 ~1k tokens | 绑定 Aider；不提供跨会话持久图 | 需要“最相关符号”时参考其思路，不引入依赖 |
| **Serena MCP** | LSP 语义检索/编辑/重构 | 符号级 find/references/rename、40+ 语言、memory | 需要语言服务器；不是文档/知识图 | 大规模重命名/跨文件重构时优先 |
| **Sourcegraph / DeepWiki** | 托管代码搜索/自动 wiki | 跨仓搜索、托管、多人共享 | 依赖网络/服务；私有代码合规 | 不适合本地私有仓库的默认方案 |

**推荐组合**：

- 日常定位/交接：graphify + `docs/ARCHITECTURE_MAP.md`。
- 精确重构：Serena（或 IDE 的 LSP）。
- 一次性给外部模型：Repomix `--compress`。
- 不要用 Repomix 的整仓输出替代持久图谱；它每次都要重新打包，且很快过期。

---

## 8. 维护社区标签与分区

### 8.1 标签

`docs/graphify/labels.json` 是 `{ "communityId": "Name" }`。社区 ID 由 Leiden 生成，代码变化后可能重排；`graphify cluster-only` 会按节点重叠把旧标签映射到新社区（`remap_communities_to_previous`）。新增社区若没有标签，会退回 hub 名或 `Community N`。

改标签后：

```bash
powershell -ExecutionPolicy Bypass -File scripts/refresh-agent-map.ps1
```

### 8.2 分区

`docs/graphify/sections.json` 是：

```json
[
  { "id": "ui-shell", "name": "UI Shell / Views / Modals", "communities": [0, 16, 25, 32] }
]
```

`communities` 里的 ID 必须与当前 `graph.json` 的 `community` 字段一致。新增模块后，先看 `GRAPH_REPORT.md` 的社区列表，再决定归入哪个分区或新建分区。

### 8.3 Git hook（可选）

```bash
graphify hook install
```

post-commit 自动重建代码图（无 LLM）。这会修改 `.git/hooks`；是否启用由团队决定。CI 中不建议自动提交 `graphify-out/`。

---

## 9. 故障排查

| 现象 | 原因 | 处理 |
| :--- | :--- | :--- |
| `graphify` 找不到 | PATH 未包含 Python Scripts | `uv tool install graphifyy` 或加 `%APPDATA%\Python\Python3xx\Scripts` |
| `graph.json` 不存在 | 未跑 extract | `scripts/refresh-agent-map.ps1 -Full` |
| 社区名仍是 `Community N` | 标签文件未复制/ID 变了 | 检查 `graphify-out/.graphify_labels.json`；重跑脚本 |
| callflow 分区是 “Other” | sections 的 community ID 过期 | 更新 `docs/graphify/sections.json` |
| `query` 退出 3 | 名称歧义 | 按候选写全名/路径 |
| `query` 退出 4 | 无匹配 | 换关键词，或先 `god-nodes`/wiki 浏览 |
| 图很旧 | 未在改动后 update | `graphify update .`；看报告 `Built from commit` |
| wiki 文章是英文 | 标签是英文 | 正常；标签可改中文，但英文对代码搜索更稳 |

---

## 10. 最小工作流（给 agent 的 checklist）

```text
[ ] 读 docs/ARCHITECTURE_MAP.md 的结论/数据流/陷阱
[ ] graphify query 或 explain 定位 2-3 个符号
[ ] 读符号所在文件完整上下文（不切片猜测）
[ ] grep 全库确认调用方/测试
[ ] 改代码 + 改类型/清洗/映射/测试
[ ] npm test / tsc / lint（依赖已安装）
[ ] graphify update . && 检查 GRAPH_REPORT.md freshness
[ ] 若改了模块边界，更新 docs/graphify/{labels,sections}.json 与本文
```
