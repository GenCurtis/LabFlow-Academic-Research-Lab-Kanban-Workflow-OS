# 同类方案对比与可偷师清单

> 调研日期：2026-11-29。对象：学术实验室管理 / 学术 Kanban / ELN / LIMS / 科研数据平台 / 文献管理 / agent 代码图谱。
> 星标数为 GitHub API 当次快照，只作热度参考，不代表质量。所有“官方宣称”均标注来源。
> 本文件回答两个问题：**LabFlow 该学谁、学什么、先学什么；哪些不要照搬。**

---

## 0. 结论先行

1. **LabFlow 的差异化不是“又一个 Kanban”**，而是“论文流水线 + 卡点升级 + Reverse DDL + 周待办验收 + 学期交接”。
   这些在通用 PM（Plane/Vikunja）和传统 ELN（eLabFTW/RSpace）里都没有完整对应物。
2. **最接近的邻类不是 ELN，而是小型学术 PM**：LabTasker、academic_project_tracker、botsukosei777/LabFlow、Vibe-Scholar。
   其中 botsukosei777/LabFlow 的功能面最值得拆解（protocol→calendar、inventory、notebook、literature）。
3. **LabFlow 最大的短板正在从“协作底座”转向“功能深度”**：服务端鉴权/投影、审计日志、409 三方合并已落地；
   仍缺评论/附件、per-resource REST、协议/库存/文献/快照等模块。
4. **不要把自己做成 ELN**。全量 ELN（21 CFR Part 11、电子签名、时间戳、版本审计）是另一个产品；
   LabFlow 应该做“论文/项目工作流层”，用链接和轻量 protocol 模块与 ELN 共存。
5. **可偷师的最高 ROI**：BioLIMS 的 audit log + stock-as-events + per-lab API key；
   OSF 的 registration/snapshot + DOI；botsukosei777 的 protocol/calendar + notebook；
   Paperlib 的 metadata pipeline；LabTasker 的 REST 资源设计。

---

## 1. 市场分层

```text
                    学术流程深度
                         ▲
        LabFlow ●        │        ● botsukosei777/LabFlow
   (paper pipeline,     │      (protocol/calendar/inventory/
    blockers, reverse   │       notebook/literature)
    DDL, semesters)     │
                        │        ● eLabFTW / RSpace / SciNote
   LabTasker ●          │      (ELN + inventory + compliance)
   academic_tracker ●   │
   Vibe-Scholar ●       │        ● OSF (registrations/preprints/DOI)
                        │
                        └──────────────────────────────► 记录/合规深度
```

- **左上**：轻量学术 PM，重流程、轻记录。LabFlow 在这里。
- **右上**：重记录/重合规的 ELN/LIMS，强在审计、版本、签名、库存。
- **右下**： scholarly record 平台（OSF），强在注册、DOI、公开共享。
- **中间空白**：一个“论文 pipeline + 轻量实验记录 + 学期交接”的中间态产品。这是 LabFlow 的机会。

---

## 2. 邻类学术 PM / Kanban 详细比较

### 2.1 LabTasker

- 仓库：`BulutHamali/labtasker-frontend`（18★，MIT）+ `labtasker-backend`（18★）。
- 技术栈：React 18 + Vite + TS + Tailwind + shadcn/ui + TanStack Query + `@hello-pangea/dnd`；
  后端 Node/Express 5 + MongoDB/Mongoose + JWT + bcrypt。
- 功能：项目 CRUD、三列 Kanban（To Do / In Progress / Done）、任务 CRUD、due date、项目进度条、JWT 保护路由。
- 数据模型：Project 1—N Task；任务按用户隔离；`PUT /tasks/:projectId/tasks/reorder` 批量重排。
- 明确限制（README 自述）：JWT 只存 React state，刷新丢失；**没有多用户协作/共享工作区**。
- 可偷师：
  - REST 资源设计干净：`/projects`、`/projects/:id/tasks`、`/tasks/:projectId/tasks/reorder`。
  - 拖拽重排用**批量 reorder 端点**，而不是逐条 PATCH；LabFlow 目前是整库 PUT，可借鉴“局部批量”粒度。
  - TanStack Query 的缓存/失效模型适合未来拆 API。
- 不要照搬：per-user 数据隔离、JWT 只存内存、无共享工作区——这些正是 LabFlow 已经做得更好的地方。

### 2.2 jennamk14/academic_project_tracker

- 仓库：1★，MIT；Node ≥16 + Vite 前端，自托管、无账号。
- 功能：Projects 总览、Deadlines Tracker（会议/论文截止日）、Kanban（拖拽/checklist/资源链接）、
  Whiteboard（头脑风暴/会议笔记/停车位）、Goals（月度/学期目标）、标签、筛选、深色模式。
- 可偷师：
  - **Conference Deadline Tracker**：独立、可排序、倒计时、颜色分级；LabFlow 的 Gantt 有 DDL，但没有“会议 deadline 聚合页”。
  - **Whiteboard**：低成本的想法/会议记录区，可与 LabFlow 的 Group Meeting 结合。
  - **学期/月度 Goals**：LabFlow 有周待办，但缺“学期目标”层；可与 `SemesterLineage` 对接。
- 不要照搬：无多用户、无权限、无审计；数据模型很浅。

### 2.3 acanban

- 仓库：10★，AGPL-3.0；Python 3.7+、RethinkDB、IPFS；Hypercorn。
- 定位：学术 Kanban + **first-class academic evaluation**（导师评价学生工作）。
- 已实现（作者文档自述）：认证、创建/编辑小组项目、邀请成员、上传报告/幻灯片、导师评价。
- 未实现（作者自述）：通知、**Kanban 任务创建/查看/完成**、讨论、评委/助教角色、评分上下限校验、管理 GUI。
- 可偷师：
  - “评价”是学术场景的真需求：把 review/acceptance 做成对象，而不是任务的一个布尔字段。
  - 导师-学生双角色视角；LabFlow 的 `WeeklyTodoAcceptance` 已有雏形，可扩展为 rubric（标准/等级/评语）。
- 不要照搬：RethinkDB + IPFS 的运维复杂度；项目本身未完成，架构参考价值有限。
  这是一个**需求证据**，不是**实现范本**。

### 2.4 botsukosei777/LabFlow（同名，最值得拆解）

- 仓库：1★，BSL-1.1（2030 转 Apache-2.0）；React 19 + Vite 6 + TS + Express 5 + SQLite（better-sqlite3）。
- 定位：生物医学研究者的“实验协议 + 日程 + 日常 routine + 里程碑 + 试剂库存 + 实验记录 + 文献”一体化。
- 功能拆解：
  - **实验类型/步骤/Block/Protocol/子协议**：步骤带时间估算、可跨天、支持 overnight；Block 是一天内的步骤集合；Protocol 由 Block 组合；子协议可复用；步骤前有准备提醒。
  - **日历自动排程**：选 protocol + 开始日期，自动铺到月/周/日/Agenda 视图；节假日顺延；拖拽改期自动重排。
  - **Routine**：每日/每周固定任务、起止日期、Dashboard 一键勾选。
  - **Milestones**：目标 + 子任务 + 定性/定量/计数三类数据 + 进度条。
  - **Inventory**：试剂/耗材名称/类别/供应商/货号/数量/最低库存提醒；与实验类型关联并扣减消耗。
  - **Lab Notebook**：Markdown + LaTeX（KaTeX）、本地图片嵌入/裁剪/旋转/翻转/标注/实验印章、本地 `.md` 文件存储、Obsidian/VSCode 可直接编辑、可打印成纸质 notebook 页面。
  - **Literature**：DOI 元数据抓取、BibTeX/RIS 导入、阅读状态、PDF 并排、与实验/文档双向链接。
  - **Team sharing**：Supabase 共享实验类型/协议/文献/文档，自动重链依赖。
  - **运维**：SQLite 一键备份、GitHub Releases 自动更新、便携 ZIP、SMTP 邮件提醒、日/英双语。
- 可偷师（优先级从高到低）：
  1. **Protocol/Block/Step 模型**：比“任务 checklist”更贴近湿实验；可映射到 LabFlow 的任务清单/逻辑树。
  2. **日历自动排程 + 节假日顺延**：LabFlow 的 Gantt 可以改日期/进度，但缺“选模板→自动生成排期”、节假日顺延和依赖重排。
  3. **Routine**：LabFlow 周待办是“每周手动建”，可加“重复模板/自动生成”。
  4. **Inventory 与实验类型联动扣减**：LabFlow 只有 GPU/设备占用，没有耗材库存。
  5. **Markdown/LaTeX notebook + 本地文件 + 打印**：比纯数据库字段更适合科研记录；可导出到 Obsidian。
  6. **Literature DOI/BibTeX/PDF 双向链接**：LabFlow 目前只有 Zotero URL 字段。
  7. **便携部署/一键备份/自动更新**：LabFlow 有 Docker，但缺“桌面便携包”和一键更新。
- 不要照搬：SQLite 单机 + Supabase 混合、无服务端 RBAC/审计；它的“团队共享”是 Supabase 云共享，不是权限系统。
  另外 BSL-1.1 不是 OSI 开源许可，商用/再分发要注意。

### 2.5 Vibe-Scholar

- 仓库：26★，CC BY-SA 4.0；FastAPI + React 19 + TS + Tailwind v4 + Vite；数据是 YAML/JSON/Markdown 纯文本，无数据库。
- 定位：多项目科研 ops；`Idea → Literature → Method/Evaluation → Vibe Coding → Vibe Research → Reports`。
- 功能：多项目 dashboard、P0–P3 优先级/RAG 状态、结构化生命周期、执行步骤 + 验收标准、文献 CSV 导入
  （Undermind/Zotero）、里程碑/Kanban/周报、产物链接、日/周报 Markdown、62 个跨领域 demo 项目。
- **Zero-API monitor mode**：核心功能不需要 API key；下载 JSON 模板 → 复制 prompt 给任意 LLM → 上传填充后的 JSON → 自动生成 overview/steps/milestones/artifacts。
- 可偷师：
  - **“模板 + 外部 LLM + 回传 JSON”**：比 LabFlow 的“粘贴任意文本让解析器猜”更可控；可做“下载模板/上传结果”双通道。
  - **执行步骤带 acceptance criteria**：与 LabFlow 的 checklist acceptance 模板天然契合。
  - **日/周报生成**：LabFlow 有 `buildWeeklyDigestMarkdown`，可扩展为可配置模板/导出。
  - **纯文本数据层**：适合“本地优先/可 diff/可 git”的科研记录；但团队协作弱。
- 不要照搬：无数据库/无并发控制/无权限；62 个 demo 项目是展示资产，不是产品深度。

---

## 3. ELN / LIMS / 科研数据平台详细比较

### 3.1 eLabFTW

- 仓库：1,502★，AGPL-3.0；PHP + MySQL + Docker；官方定位为面向学术研究组的 free/open-source ELN。
- 功能：实验 notebook、资源数据库（试剂/设备/细胞系/质粒/盒子等）、可信时间戳/区块链时间戳、
  导入导出、设备预约日历、分子编辑器、LaTeX、Todo、公开 REST API v2、21 种语言、高级权限、审计。
- 架构：单容器/多容器 Docker；机构级多团队；API v2 有 Python/JS 客户端；有 MCP 适配器。
- 可偷师：
  - **可信时间戳/不可变记录**：论文/实验记录的关键信任层；LabFlow 可先做“提交快照 + hash + 时间”。
  - **实体模板**：实验/资源都可有模板；LabFlow 的 checklist 模板可扩展为“任务/项目模板”。
  - **REST API v2 + 客户端库**：LabFlow 目前只有整库 GET/PUT，缺资源级 API。
  - **设备预约日历**：LabFlow 的资源条只是状态，没有时间段预约。
- 不要照搬：PHP 技术栈；机构级多租户/合规复杂度；全量 ELN 范围。

### 3.2 RSpace

- 仓库：44★，AGPL-3.0；Java 21 / Spring / Hibernate / MariaDB + React/Vite；Liquibase 迁移；Docker 开发栈。
- 功能（README）：ELN（富媒体、模板、版本控制、完整审计）、库存（样品/试剂/设备、可自定义元数据/位置/关系）、
  基础设施编排、FAIR/PID、REST API、企业/机构 SSO/社区三种产品形态。
- 可偷师：
  - **版本控制 + 审计**：每个记录有版本历史；LabFlow 目前是覆盖写。
  - **Liquibase 迁移纪律**：LabFlow 用 `db push`，无迁移历史；生产升级有风险。
  - **产品形态分层**：Standalone / Institutional SSO / Community；LabFlow 可先做 self-host + 单点登录预留。
- 不要照搬：Java/Spring 技术栈；企业级部署复杂度；FAIR/PID 全量集成。

### 3.3 SciNote

- 仓库：311★，MPL-2.0；Ruby（Rails）+ 前端；open-core。
- 功能（官方产品页/知识库）：ELN、集中式 protocol repository、库存（样品/试剂/仪器、批次/位置/MSDS/二维码）、
  团队角色、任务/项目管理、合规（21 CFR Part 11、GxP、EU Annex 11 的审计追踪/电子签名/角色权限）。
- 可偷师：
  - **Protocol repository**：协议是独立可复用资产，不是任务附件；LabFlow 可做“协议库 → 任务/项目引用”。
  - **库存与任务联动**：消耗品在任务/实验中扣减；LabFlow 可先从“设备/GPU 预约”扩展到“耗材”。
  - **合规叙事**：如果目标客户是受监管实验室，审计/签名是入场券；否则不要背上合规包袱。
- 不要照搬：全量合规/电子签名；Ruby 栈；open-core 的双版本维护成本。

### 3.4 OSF（Center for Open Science）

- 仓库：732★，Apache-2.0；Python/Django；托管服务 osf.io。
- 功能（官方产品页）：projects/components 层级、registrations（时间戳只读快照，可 embargo）、preprints、
  DOI/持久标识、与 Zenodo/Dryad/Dataverse 等互操作、默认私有 + 细粒度公开控制、版本控制。
- 可偷师：
  - **Registration/snapshot**：在投稿/答辩/学期结束时，把项目状态冻结成只读快照；LabFlow 的学期交接可直接用。
  - **Component 层级**：项目 → 子项目/组件；LabFlow 目前是扁平 project + task。
  - **Persistent identifier**：给项目/快照分配 DOI 或内部永久 ID；与 Zenodo/OSF 互链。
  - **默认私有 + 逐对象公开**：比 LabFlow 的 PUBLIC/TEAM_ONLY/PI_ONLY 更细，但可先复用现有枚举。
- 不要照搬：公开预印本/注册平台的社区运营；Django 栈；大体量 scholarly metadata。

### 3.5 BioLIMS（最值得抄的“工程模式”）

- 仓库：2★，MIT；Next.js/TS + Postgres；v0.1，年轻但模式成熟。
- 功能（README）：
  - **用户自定义 record type**：内置 Sample/Reagent/Primer，浏览器里加字段，无需迁移。
  - **存储树**：site → room → freezer → shelf → rack → box → well；开盒看占用/空位。
  - **谱系**：aliquot/extraction 链接到来源样本，双向查看。
  - **库存即事件**：consume/adjust/split/receive 是 movement，不是覆盖数字；低库存提醒/批次/过期。
  - **审计日志**：每次 create/edit/move/delete 追加 person/time/what changed；按记录/全 lab 查看。
  - **CSV/XLSX 导入导出**、**保存视图**、**⌘K 命令面板**、**QR/标签/打印**、**PWA/离线**。
  - **角色**：Owner/Admin/Member/Storage Manager/Read-only，**服务端强制**；项目级访问在每条读路径生效。
  - **API key**：每个 lab 独立 key，REST API 可脚本化。
  - **备份**：夜间 pg_dump、校验核心表、30 天异地保留；自托管有 restore drill。
  - **AI assistant**：走同一套权限检查的检索，不能看用户看不到的数据，不能改数据；支持 BYO model/Ollama。
- 可偷师（最高优先级）：
  1. **Audit log 作为一等公民**：LabFlow 的 `Blocker` 表是死的，任务/项目没有历史；先做 append-only 事件。
  2. **Stock as events**：LabFlow 资源状态是覆盖写；改成 movement 后自然有历史/统计。
  3. **服务端强制 RBAC + per-lab API key**：直接补 LabFlow 最大短板。
  4. **Saved views + command palette + QR/打印**：低成本高体验。
  5. **备份校验 + restore drill**：比“有备份”更可信。
  6. **权限一致的 AI 检索**：如果 LabFlow 未来加 AI，必须复用同一套 visibility 过滤。
- 不要照搬：动态 schema builder 对 LabFlow 现阶段太重；先固定字段 + JSON 扩展即可。
  BioLIMS 是 v0.1，别把它的“全功能”当成熟度证据。

### 3.6 LabGrid Flow

- 仓库：5★，MIT；React/TS + Python Flask + Postgres + Alembic；Auth0；Docker。
- 功能：可配置 workflow、拖拽 protocol widget、审计/报告、团队共享 protocol/run、面向受监管实验室的自托管。
- 可偷师：
  - **Workflow widget 化**：把“步骤”做成可配置组件，而不是硬编码表单。
  - **Auth0 scopes**：`read:protocols/write:protocols/read:runs/write:runs` 的 API 权限粒度。
  - **Alembic 迁移**：比 `db push` 更适合生产。
- 不要照搬：项目 2022 后不活跃；Auth0 依赖；Flask 栈。

### 3.7 openBIS

- 定位：ELN + LIMS + FAIR 数据管理；Java；Apache-2.0（第三方页面口径，仓库主页需再核）。
- 数据模型：Project → Experiment/Collection → Object/Sample → Dataset；自定义 metadata；ELN-LIMS 模板；XLS 导入导出。
- 可偷师：**分层数据模型 + 自定义元数据 + 数据集关联**；适合未来“项目→实验→样本/数据”扩展。
- 不要照搬：重型 Java 平台/机构级部署；对 LabFlow 当前阶段过重。

---

## 4. 文献 / 知识管理

### 4.1 Paperlib

- 仓库：2,330★，GPL-3.0；TypeScript/Electron 桌面端。
- 功能：多源 metadata scraper（会议论文/arXiv/DOI）、全文/高级搜索、smart filter、评分/旗标/标签/文件夹/
  Markdown 笔记、RSS、PDF 定位下载、Word/编辑器引用插件、云同步、扩展系统、LLM 摘要/自动标签/语义搜索。
- 可偷师：
  - **元数据抓取流水线**：DOI/Crossref/arXiv/DBLP + 自定义 scraper；LabFlow 的 Zotero URL 只是链接。
  - **Smart filter + 标签体系**：比自由文本 tags 更适合文献。
  - **扩展 API**：让实验室自己写 scraper/LLM 插件。
  - **引用即写**：与 Word/Overleaf 的复制引用流。
- 不要照搬：Electron 桌面应用；全量文献管理器；GPL 代码直接拷贝到 AGPL 项目需注意兼容性（两者都是 copyleft，但仍应走依赖/接口而非复制）。

### 4.2 HOB（Obsidian vault kit）

- 仓库：0★，AGPL-3.0；Python + Obsidian vault；AI、KPI 分析、语义索引、Mermaid Gantt。
- 可偷师：**本地优先 + Markdown 原生 + 语义索引 + 可 git diff**；如果 LabFlow 要“科研记录”，这是比数据库字段更 agent-friendly 的形态。
- 不要照搬：Obsidian 插件生态依赖；0★ 项目的成熟度。

---

## 5. 通用 PM 的可复用模式

不逐个拉仓库数据，列出 LabFlow 缺失但通用 PM 已验证的模式：

| 模式 | 价值 | LabFlow 现状 | 建议 |
| :--- | :--- | :--- | :--- |
| 局部 REST + 批量 reorder | 减少整库覆盖/冲突 | 整库 PUT | 先加 task/project PATCH + reorder |
| 活动流/审计 | 追责/回顾/交接 | 基础版（JSON 上限 5000） | P0 已做基础；补不可变链 |
| 评论/@提及 | 讨论不散落聊天 | 只有 1-on-1 请求 | P1 |
| 附件/文件 | 论文/图表/数据 | 只有外链 | P1 |
| 保存视图/过滤器 | 多项目切换 | 有筛选但不可保存 | P1 |
| 命令面板 ⌘K | 快速跳转 | 无 | P2 |
|  recurring tasks | 周会/例行 | 手动建周待办 | P1 |
| iCal/日历订阅 | 截止日进日历 | 无 | P1 |
| Webhook/API token | 自动化/集成 | 只有通知 webhook | P2 |
| 实时协作/presence | 多人同时编辑 | 无（整库覆盖） | P2，先做冲突/审计 |
| 插件/扩展 | 学科定制 | 无 | P2 |
| 导入/导出 CSV/XLSX | 迁移/报表 | JSON 备份 | P1 |
| 软删除/回收站 | 防误删 | 直接删 | P1 |
| 版本历史 | 记录演变 | 无 | P1 |

---

## 6. Agent 代码上下文工具对比（简版）

> 详细用法见 `docs/GRAPHIFY_AGENT_GUIDE.md`。这里只回答“graphify 在同类里是什么位置”。

| 工具 | 形态 | 强项 | 弱项 | 适合 LabFlow 的场景 |
| :--- | :--- | :--- | :--- | :--- |
| graphify | 持久图 + CLI + wiki + callflow | 结构导航、社区、路径、影响分析、离线 AST | 无运行时语义、需刷新、产物大 | 日常定位/交接/架构评审 |
| Repomix | 整仓打包 | 一次性 handoff、token 统计、Secretlint、Tree-sitter 压缩、MCP | 全量粘贴易超限、不持久 | 给外部 LLM 做一次性 review |
| Aider repo map | 符号摘要 + PageRank | 编辑时最相关符号、~1k token 预算 | 绑定 Aider、不持久 | 参考其“相关性排序”思路 |
| Serena MCP | LSP 语义工具 | 符号级 find/refs/rename、40+ 语言、memory | 需语言服务器、非知识图 | 大范围重命名/重构 |
| Sourcegraph/DeepWiki | 托管搜索/自动 wiki | 跨仓、托管、多人 | 网络/合规/私有代码 | 不适合默认本地流程 |

**结论**：graphify 是“地图”，Serena 是“手术刀”，Repomix 是“一次性复印”。三者互补，不要互相替代。

---

## 7. 对比矩阵

符号：● 强 / ◐ 部分 / ○ 无或很弱。

| 方案 | 学术流程 | ELN/Protocol | 库存 | 文献 | 多用户 | 权限/审计 | API | 自托管 | Agent 友好 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **LabFlow（本仓）** | ● | ○ | ◐ | ○ | ◐ | ◐ | ◐ | ● | ●（本方案） |
| LabTasker | ◐ | ○ | ○ | ○ | ○ | ○ | ● | ◐ | ○ |
| academic_project_tracker | ◐ | ○ | ○ | ○ | ○ | ○ | ○ | ● | ○ |
| acanban | ◐ | ○ | ○ | ○ | ◐ | ◐ | ◐ | ● | ○ |
| botsukosei777/LabFlow | ● | ● | ● | ● | ◐ | ○ | ◐ | ● | ○ |
| Vibe-Scholar | ● | ○ | ○ | ◐ | ○ | ○ | ● | ● | ◐ |
| eLabFTW | ◐ | ● | ● | ○ | ● | ● | ● | ● | ◐ |
| RSpace | ◐ | ● | ● | ○ | ● | ● | ● | ● | ◐ |
| SciNote | ◐ | ● | ● | ○ | ● | ● | ◐ | ◐ | ○ |
| OSF | ◐ | ○ | ○ | ○ | ● | ◐ | ● | ◐ | ○ |
| BioLIMS | ○ | ○ | ● | ○ | ● | ● | ● | ● | ◐ |
| LabGrid Flow | ◐ | ◐ | ○ | ○ | ● | ● | ◐ | ● | ○ |
| Paperlib | ○ | ○ | ○ | ● | ○ | ○ | ○ | ● | ○ |

> 评分是产品定位层面的定性判断，不是功能清单的逐项审计；“○”不等于没有该能力，而是不是核心。

---

## 8. 可偷师 backlog（按 ROI 排序）

### P0：先补底座（2–4 周量级）

> 实现状态（2026-11-29）：服务端鉴权/投影、成员会话、审计日志、409 三方合并、PIN 脱敏、
> revision/完整快照前置、限流/同源校验已完成；评论/@提及/附件尚未实现。

1. **服务端鉴权 + 权限强制** — ✅ 已完成
   - 现状：`PUT /api/labflow` 要求成员/管理员会话、完整快照、正 `expectedRevision`；
     `authorizeWorkspaceMutation` 做差异授权；`GET` 按 viewer 投影，匿名只看成员目录，
     响应不含 PIN 哈希（含任务嵌套 leadAuthor/pi）；登录/改 PIN 在服务端，带 sessionVersion 吊销。
   - 仍缺：CSRF token（目前同源校验允许缺失 Origin）、多实例 CAS、per-resource REST。
   - 偷师：BioLIMS 的“每条读路径都做项目级权限”；eLabFTW 的高级权限模型。
   - 文件：`src/app/api/labflow/route.ts`、`src/lib/auth.ts`、`src/lib/store.ts`、`src/lib/authz.ts`、`src/lib/workspaceAccess.ts`。

2. **Audit log（append-only）** — ✅ 基础版完成
   - 现状：`buildWorkspaceAuditEvents` 在保存时按集合 diff，追加到 `WorkspaceConfig.auditLog`（上限 5000）；
     PIN 变更/共享设置单独记录；`/api/audit` + AuditTab 可查。
   - 仍缺：hash chain/不可变存储、登录失败/403/429 记录、项目/任务时间线细粒度展示。
   - 偷师：BioLIMS 的 create/edit/move/delete 日志；RSpace 的版本/审计。

3. **冲突合并** — ✅ 基础版完成
   - 现状：客户端 `base/local/server` 三方合并并按服务器 revision 重试（最多 3 次）；
     离线 pending 备份到 `labflow_conflict_backup_v1`，服务器快照优先，不再静默覆盖。
   - 仍缺：字段级 PATCH、可视化冲突选择、跨实例锁。
   - 偷师：LabTasker 的批量 reorder 端点；通用 PM 的乐观更新。

4. **评论 / @提及 / 附件** — ⏳ 未实现
   - 现状：只有 1-on-1 请求和外链。
   - 做法：`Comment`（entityType/entityId/author/body/mentions） + `Attachment`（本地/S3，MIME/大小限制）；
     复用现有通知管道。
   - 偷师：通用 PM；eLabFTW 的文件/版本；BioLIMS 的审计+附件。

### P1：学术差异化（1–2 个月量级）

5. **轻量 Protocol / Experiment 模块**
   - `Protocol`（标题/步骤/预计时长/材料/模板）→ `ExperimentRun`（关联 project/task/资源/执行人/状态）。
   - 不做全量 ELN：不做电子签名/时间戳/合规，只做“可复用步骤 + 执行记录 + 链接”。
   - 偷师：botsukosei777 的 Type/Step/Block/Protocol；SciNote 的 protocol repository；eLabFTW 的模板。
   - 文件：新 `src/types`、`src/utils/protocol*`、`LabFlowContext`、`Settings` 的 Protocol tab。

6. **库存/资源事件化** — ◐ 基础 ledger 已实现
   - 已做：`ResourceMovement`（CLAIM/RELEASE/ADJUST）追加式事件、`WorkspaceConfig.resourceMovements` 持久化、
     claim/release 自动写入、`ResourceModal` 最近事件、非管理员只能追加自己的 CLAIM/RELEASE。
   - 待做：consume/restock、低库存/过期/批次、设备预约时间段；资源状态与事件目前不是单一事务。
   - 偷师：BioLIMS 的 stock-as-events；eLabFTW 的设备日历。
   - 价值：让 GPU/设备条从“展示”变成“可追溯”。

7. **文献模块（链接优先，不做全量管理器）** — ◐ 基础库已实现
   - 已做：`LiteratureItem`（标题/作者/venue/年份/DOI/URL/tags/笔记）→ 关联 project/task；
     Settings → Literature tab 支持搜索、增删改、DOI/URL 跳转、复制引用；owner/manager 权限；5000 条上限。
   - 待做：BibTeX/RIS/CSV 导入、DOI 元数据自动抓取、Zotero/Paperlib 上游同步。
   - 偷师：Paperlib 的 metadata pipeline/smart filter；Vibe-Scholar 的 CSV 导入。
   - 不要做：PDF 阅读器/引用编辑器；用链接到 Zotero/Overleaf。

8. **项目快照 / Registration** — ◐ 基础快照已实现
   - 已做：`POST /api/projects/[projectId]/snapshot` 服务端冻结 project+tasks+members，SHA-256；`GET ...?verify=1` 重算校验；`WorkspaceConfig.projectSnapshots` 持久化；项目编辑弹窗“冻结快照”。
   - 待做：JSON/Markdown/PDF 导出、Zenodo/OSF DOI、快照 diff/restore。
   - 偷师：OSF 的 registration；eLabFTW 的时间戳。

9. **日历/iCal + 重复任务** — ◐ iCal 已实现
   - 已做：`/api/calendar/feed.ics` 输出认证用户可见的项目/任务截止日（all-day VEVENT，转义/折行/去重）。
   - 待做：外部日历订阅的签名 token、组会/周待办事件、重复任务模板自动生成周待办、截止日聚合页。
   - 偷师：academic_project_tracker 的 deadline tracker；botsukosei777 的 routine/calendar。

### P2：规模化/体验（3–6 个月）

10. **实时协作**：Yjs/CRDT 或 SSE + presence；前提是 P0 的鉴权/审计/冲突已就位。
11. **保存视图 + 命令面板 + 批量操作 + CSV/XLSX 导入导出**（BioLIMS）— ◐ 命令面板 + 本地保存视图已实现
    - 已做：`Ctrl/Cmd+K` 命令面板，搜索视图/任务/项目/成员/文献/设置；Header 书签菜单按成员 ID 保存当前视图/scope/筛选/搜索到本浏览器 localStorage。
    - 待做：成员偏好跨设备同步、批量操作、CSV/XLSX 导入导出。
12. **动态自定义字段**：先 JSON `customFields`，不要一上来做 schema builder。
13. **API token + Webhook + MCP server**：让实验室脚本/agent 能读写任务/项目（BioLIMS/eLabFTW）。
14. **备份校验 + restore drill + GDPR 导出**（BioLIMS）。
15. **插件/扩展 API**：文献 scraper、报表模板、通知通道（Paperlib 模式）。

---

## 9. 不要照搬的东西

| 不要 | 原因 |
| :--- | :--- |
| 全量 ELN（21 CFR Part 11/电子签名/时间戳） | 合规成本极高；目标客户不是受监管药企 |
| 动态 schema builder（一开始就做） | 复杂度和迁移风险；先固定字段 + JSON 扩展 |
| 微服务拆分 | 当前单进程完全够用；拆了只会增加部署/调试成本 |
| Java/PHP/Ruby 技术栈 | 团队/生态不匹配；现有 TS 全栈是优势 |
| 机构级多租户 | LabFlow 是单实验室工具；多租户会重写权限/隔离 |
| 实时 CRDT 优先于鉴权/审计 | 顺序错了会把冲突/安全问题放大 |
| 整仓 Repomix 当持久记忆 | 每次全量、易过期；graphify 才是持久层 |
| 把 demo 数据当产品数据 | 首次启动的 mockData 必须可一键清空/替换 |

---

## 10. 对 LabFlow 的定位建议

**一句话**：做“学术论文流水线 OS”，不做“万能实验室平台”。

- **核心用户**：PI + 3–15 人的学术实验室（尤其管理/社科/交叉学科），需要跟踪多项目、多学期、多学生交接。
- **核心场景**：周会前 10 分钟看清谁卡在哪、论文离投稿还差什么、上学期谁交接了什么。
- **护城河**：6 阶段流水线 + 卡点升级 + Reverse DDL + 周待办验收 + 学期继承图 + 双语/主题。
- **补强顺序**：协作底座（P0）→ 轻量 protocol/库存（P1）→ 文献/快照/日历（P1）→ 实时/插件（P2）。
- **不要竞争**：ELN 全量记录、文献管理器、通用 PM、机构级合规平台。
- **集成策略**：Overleaf/GitHub/Zotero/OSF/Zenodo/Slack/Teams 作为链接与导出目标，而不是全部内建。

---

## 11. 来源

访问日期均为 2026-11-29。

### 仓库/README

- LabTasker frontend: https://github.com/BulutHamali/labtasker-frontend
- LabTasker backend: https://github.com/BulutHamali/labtasker-backend
- academic_project_tracker: https://github.com/jennamk14/academic_project_tracker
- acanban: https://github.com/Huy-Ngo/acanban ；文档 https://huy-ngo.github.io/acanban/
- botsukosei777/LabFlow: https://github.com/botsukosei777/LabFlow
- Vibe-Scholar: https://github.com/Mr-Tieguigui/Vibe-Scholar
- eLabFTW: https://github.com/elabftw/elabftw
- RSpace: https://github.com/rspace-os/rspace-web
- SciNote: https://github.com/scinote-eln/scinote-web
- OSF: https://github.com/CenterForOpenScience/osf.io
- BioLIMS: https://github.com/bioliams/bioliams
- LabGrid Flow: https://github.com/lab-grid/flow
- Paperlib: https://github.com/Future-Scholars/paperlib
- HOB: https://github.com/Bendlexane/HOB

### 官方产品/文档页

- eLabFTW 文档: https://doc.elabftw.net
- RSpace 文档: https://documentation.researchspace.com
- SciNote 产品页: https://www.scinote.net/product/
- OSF 产品页: https://www.cos.io/products/osf
- openBIS 文档: https://openbis.readthedocs.io
- Graphify: https://github.com/Graphify-Labs/graphify
- Repomix: https://github.com/yamadashy/repomix
- Aider repo map: https://aider.chat/docs/repomap.html
- Serena: https://github.com/oraios/serena

### 口径说明

- 星标/许可证来自 GitHub API 快照；许可证以仓库 `LICENSE` 为准，README 可能过时。
- 功能描述优先引用 README/官方文档；第三方对比页只用于补充，不作为唯一证据。
- “可偷师”是产品/工程模式建议，不代表可以直接复制代码；跨许可证复制需单独评估。
- LabFlow 本仓的 `README.md` 写 MIT，但 `LICENSE` 是 AGPL-3.0；对外分发前必须统一，否则会误导使用者。
