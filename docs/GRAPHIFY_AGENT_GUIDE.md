# Graphify Agent 使用方案

> 目标：让 agent 少通读 `src/context/LabFlowContext.tsx` 这类大文件，先定位、再精读、再修改。
> 本文件只讲“怎么用图谱、什么时候别用”；系统事实见 `docs/ARCHITECTURE_MAP.md`。

---

## 0. 先说结论

- **图谱必须是新鲜的才有用。** 过期图谱给出的文件位置看起来和正确结果一样可信（都标 `EXTRACTED`），
  但会把你带到已经搬走的旧文件。用之前先跑 `npm run agent-map:check`；退出码非 0 就先 `npm run agent-map`（数秒）。
- **它擅长**：一次拿到某个符号的调用方/被调用方（`explain`）、改类型前列出所有引用方（`affected`）、
  追一条调用链（`path`）。这些用 grep 要搜好几轮再人工过滤。
- **它不擅长**：精确定位一个已知名字（直接 grep 更快更准）、运行时行为、组件内部的 `useCallback`/箭头函数常量
  （例如 `src/context/LabFlowContext.tsx#flushWorkspaceToServer` 在图里没有节点）。
- 本仓库约 150 个代码文件，grep 依然很便宜；图谱是补充，不是替代。

---

## 1. 组成

| 层 | 文件 | 作用 |
| :--- | :--- | :--- |
| 持久图谱 | `graphify-out/graph.json` | 查询、路径、影响分析的数据源 |
| 报告 | `graphify-out/GRAPH_REPORT.md` | 社区、god nodes、surprising connections |
| 文章索引 | `graphify-out/wiki/index.md` | 每个社区一篇，含节点与文件引用 |
| 交互图 | `graphify-out/graph.html` | 浏览器里点节点、搜索、按社区过滤 |
| 调用流 | `graphify-out/*-callflow.html` | 按分区的 Mermaid 图 + 调用明细表 |
| 文件树 | `graphify-out/GRAPH_TREE.html` | 文件 → 符号可折叠树 |
| 分区配置 | `docs/graphify/sections.json` | callflow 分区，**按路径声明**（见第 6 节） |
| 刷新/检查 | `scripts/agent-map.mjs` | `npm run agent-map` / `npm run agent-map:check` |

`graphify-out/` 是生成物，已 gitignore；新 clone 需要先装 graphify（`uv tool install graphifyy`）再刷新。

---

## 2. 刷新与新鲜度

```bash
npm run agent-map:check     # 新鲜 → 退出码 0；过期 → 列出变动文件并退出 1
npm run agent-map           # 增量刷新（graphify update → 标签 → 报告/wiki/callflow/tree）
npm run agent-map -- --full # 大重构/删了很多代码后用：强制全量抽取
```

`check` 的判定是**逐文件内容哈希**：graphify 的 `manifest.json` 为每个被索引文件记录 md5，
`check` 重新计算并比较，另外把 manifest 里没有的新代码文件也算作变动。和 commit 无关，
所以“刷新后再提交”不会被误报为过期；未提交的改动也能被发现。

`check` 还会验证每个社区的名字仍然描述它的成员（见第 6 节），两项都通过才算新鲜。

---

## 3. 四种查询

### 3.1 按问题找（BFS）

```bash
graphify query "workspace sync conflict handling"
graphify query "weekly todo acceptance permissions" --depth 3 --budget 3000
```

不知道符号名时用。输出被 `--budget` 截断时会提示，必要时加大预算或换更窄的关键词。

### 3.2 两点之间找路径

```bash
graphify path "saveWorkspaceData" "writePostgresRecord"
graphify path "TaskItem" "LabWorkspaceData" --undirected
```

### 3.3 解释一个符号

```bash
graphify explain "saveWorkspaceData"
graphify explain "TaskItem" --all
```

### 3.4 影响分析（反向）

```bash
graphify affected "TaskItem" --depth 2
graphify affected "sanitizeWorkspaceData" --relation calls
```

AST 图只有静态 import/reference/call，结果要再用 grep 交叉确认。

退出码：`0` 成功；`3` 名称歧义（会列候选，例如 `PUT` 有多个 route）；`4` 无匹配。

---

## 4. 本仓库的推荐查询

| 任务 | 命令 |
| :--- | :--- |
| 理解同步/冲突 | `graphify query "workspace sync"` |
| 找客户端序列化 | `graphify explain "serializeWorkspace"` |
| 找持久化链路 | `graphify path "saveWorkspaceData" "writePostgresRecord"` |
| 改任务字段前 | `graphify affected "TaskItem" --depth 2` |
| 找权限判断 | `graphify explain "authorizeWorkspaceMutation"` / `graphify query "canEditTask"` |
| 找 PIN 校验 | `graphify explain "verifyMemberPin"` |
| 找反向 DDL | `graphify explain "buildReverseDDLPipeline"` |
| 找通知发送 | `graphify explain "dispatchWorkspaceEvent"` |
| 找 AI 导入 | `graphify explain "parseAIDocumentText"` |
| 找主题/字体 | `graphify explain "computeThemeCssVariables"` |
| 找学期继承 | `graphify explain "buildSemesterLineageGraph"` |

---

## 5. 推荐工作流

```text
[ ] npm run agent-map:check（不新鲜就 npm run agent-map）
[ ] 读 docs/ARCHITECTURE_MAP.md 的结论 / 数据流 / 陷阱
[ ] graphify explain / query / affected 缩小到 2-3 个符号；已知名字直接 grep
[ ] 读这些符号所在文件的完整上下文
[ ] grep 全库确认调用方与测试（图谱不含运行时/动态调用）
[ ] 改代码 + 类型 / 清洗 / 映射 / 测试
[ ] npm test / npx tsc --noEmit / npm run lint
[ ] 在文档或注释里引用代码时写 `path#Symbol`，不写行号（lint 会校验）
```

---

## 6. 社区名与分区为什么不会再错位

graphify 的社区 id 是位置性的，每次重新聚类都可能重排。过去把名字按 id 写死在仓库里
（`{ "5": "Persistence" }`），重聚类后名字就贴到别的社区上，且没有任何报错。现在：

- **社区名自动生成**：`scripts/agent-map.mjs#deriveLabels` 用社区里节点最多的文件命名，
  例如 `storeCore.ts · assets.ts · projectAnalytics.ts +22`。名字就是成员描述，不可能和内容不符，
  也不需要人维护。同一文件被拆成多个社区时（如 `package.json` 的 dependencies / scripts），追加枢纽符号区分。
  脚本同时写出 graphify 用来校验标签的成员签名，graphify 因此采用这些名字写入 `graph.json` 与报告。
- **分区按路径声明**：`docs/graphify/sections.json` 里每个分区列出路径前缀（以 `/` 结尾表示目录）。
  每次刷新时 `scripts/agent-map.mjs#resolveSections` 把每个社区分给拥有其多数节点的分区（最长前缀优先），
  生成 `graphify-out/.sections.resolved.json` 再交给 `graphify export callflow-html`。没匹配上的社区进 “Unmapped”。

Leiden 社区本来就会把不同模块混在一起（例如 `storeCore.ts` 与 `assets.ts` 同社区）；
自动名会如实反映这种混合，而人工主题名会掩盖它。新增模块后，只需在 `sections.json` 里给它的路径找个分区。

---

## 7. 图谱的边界

| 限制 | 影响 | 应对 |
| :--- | :--- | :--- |
| `--code-only` 只索引代码 | 文档、图片不进入图 | 需要文档语义时配置 LLM 后跑 `graphify extract .`（有 API 成本） |
| 只有 AST 边 | 运行时调用、字符串动态 import、事件总线不会出现 | 用 grep 补 |
| 组件内常量无节点 | `useCallback` / 箭头函数常量常常没有节点；测试文件通常只有文件级节点 | 查它所在的组件/文件，或直接 grep |
| 节点里的 `Lnnn` 是生成时的位置 | 代码一改就漂移 | 只用来跳转；**不要抄进文档或注释**，引用写 `path#Symbol` |
| 图会过期 | 给出已搬走的文件 | `npm run agent-map:check` |

> `graphify benchmark` 报的 token 缩减倍数是相对“通读整个仓库”的估算；
> 实际的替代方案是 grep + 精读几个文件，所以别把这个倍数当成真实收益。

**不要**把图谱当作：安全分析、运行时剖析、数据库 schema 权威、测试覆盖率报告。

---

## 8. 与其它 agent 代码上下文方案的对比

| 工具 | 形态 | 强项 | 弱项 | 在本仓库的用法 |
| :--- | :--- | :--- | :--- | :--- |
| **graphify** | 持久知识图谱 + CLI/wiki | 跨文件结构、路径、影响分析；可离线 AST | 无运行时语义；需刷新 | 结构导航，先 `check` |
| **grep / ripgrep** | 文本搜索 | 永远是最新的；已知名字时最快 | 需要多轮搜索和人工过滤 | 定位已知符号、确认调用方 |
| **Repomix** | 整仓打包 | 一次性 handoff、Tree-sitter 压缩 | 全量易超上下文；会过期 | 给外部 LLM 做一次性评审 |
| **Serena MCP / IDE LSP** | 语义检索/重构 | 符号级 references/rename | 需要语言服务器 | 大规模重命名/跨文件重构 |

---

## 9. 可选：commit 后自动刷新

```bash
graphify hook install
```

在 `.git/hooks` 装 post-commit 等钩子，每次提交后运行 `graphify update`（不跑本仓库的标签/分区步骤；
发生变化的社区会退回 graphify 自己的枢纽名，不会错标）。钩子只在本机生效，是否启用由各自决定；
`npm run agent-map:check` 才是判断能否信任图谱的依据。

---

## 10. 故障排查

| 现象 | 原因 | 处理 |
| :--- | :--- | :--- |
| `graphify` 找不到 | 未安装或不在 PATH | `uv tool install graphifyy` |
| `graph.json not found` | 新 clone，未生成 | `npm run agent-map` |
| `check` 报 changed files | 图谱生成后代码有改动 | `npm run agent-map` |
| `check` 报 community names | 有人直接跑了 `graphify cluster-only`/`update` | `npm run agent-map` |
| `update` 拒绝写入（节点变少） | 删了大量代码，graphify 的收缩保护 | `npm run agent-map -- --full` |
| callflow 里有 “Unmapped” | 新路径没有分区 | 在 `docs/graphify/sections.json` 加路径 |
| `query` 退出 3 / 4 | 名称歧义 / 无匹配 | 按候选写全名；或换关键词、直接 grep |
