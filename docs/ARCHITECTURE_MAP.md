# LabFlow 架构测绘（Agent 版）

> 快照：`bcd3a730`（提交日期 2026-11-25；测绘 2026-11-29）· Next.js 14.2.35 / React 18 / TypeScript 5 / Prisma 6.19 / Tailwind 3 / Vitest 3
> 图谱：964 节点 · 3,299 边 · 37 社区（`graphify-out/graph.json`，code-only AST）
> 本文是人工测绘的权威入口；图谱用于定位，不替代读源码。

---

## 0. 结论先行

LabFlow 不是传统的“多页面 CRUD 应用”，而是一个**单页、单状态中心、整库快照同步**的实验室工作流 OS：

- 浏览器里的 `LabDataProvider` 持有整个工作区（成员、项目、任务、阶段、资源、周待办、请求、模板、通知设置）。
- 每次领域状态变化 → 写 `localStorage` 缓存 → 250ms 防抖 → `PUT /api/labflow` 整份 `LabWorkspaceData`；请求必须带成员/管理员会话、完整快照与正的 `expectedRevision`。
- 服务端只有一层薄存储适配器：本地 JSON 文件，或 Prisma/Postgres（事务内清空业务表再全量重建）。
- 权限已下沉到服务端：`GET` 按 viewer 投影（匿名只看成员目录），`PUT` 做 `authorizeWorkspaceMutation`；成员 PIN 在服务端校验，响应不含 PIN 哈希。RBAC 仍是“单工作区 + 角色规则”，不是多租户。
- 真正的差异化在领域模型：6 阶段论文流水线、卡点升级、Reverse DDL 里程碑、周待办验收、1-on-1 请求、学期交接/继承、外联工作坊。

**给 agent 的一句话**：改领域数据先看 `LabWorkspaceData` 与 `LabFlowContext`，改持久化同时看 `storeCore.ts` / `workspaceSanitize.ts` 与 `prisma/schema.prisma`；服务端权限与投影在 `lib/authz.ts` / `lib/workspaceAccess.ts`，不要只改 UI 组件。

---

## 1. 系统上下文

```mermaid
flowchart LR
  subgraph Browser["Browser (client component tree)"]
    UI["Header / 6 views / 15 mounted modals"]
    CTX["LabDataProvider<br/>all workspace state"]
    LS["localStorage<br/>per-slice cache + pending flag"]
    UI --> CTX
    CTX <--> LS
  end

  subgraph Next["Next.js 14 server"]
    PAGE["app/page.tsx"]
    API["/api/labflow<br/>GET / PUT"]
    AUTH["/api/auth/admin"]
    NOTIF["/api/notifications/*"]
    HEALTH["/api/health"]
    STORE["lib/store.ts<br/>sanitize + revision"]
    PAGE --> UI
    API --> STORE
    AUTH --> STORE
    NOTIF --> STORE
    HEALTH --> STORE
  end

  subgraph Persist["Persistence"]
    JSON[".data/labflow-state.json"]
    PG["PostgreSQL<br/>Prisma full-snapshot replace"]
    SECRETS[".data/labflow-integrations.json"]
  end

  CTX -- "GET on hydrate" --> API
  CTX -- "PUT debounce 250ms" --> API
  STORE --> JSON
  STORE --> PG
  NOTIF --> SECRETS
  NOTIF -- "Teams / Slack / Resend / SMTP" --> EXT["External channels"]
```

| 维度 | 事实 |
| :--- | :--- |
| 进程模型 | 单个 Next.js 进程；客户端组件树 + 同进程 API routes |
| 渲染 | `app/page.tsx` 是 `'use client'`，整棵树在浏览器渲染；首屏有 hydration splash |
| 存储 | 默认 `.data/labflow-state.json`；`DATABASE_URL` 非空切 Postgres |
| 状态 | 一个 React Context 持有全部领域数据；UI 状态与主题各自独立 Context |
| 同步 | 整库 PUT + 正 `expectedRevision`；409 时 base/local/server 三方合并并重试 |
| 部署 | `next build` standalone；Docker 多阶段；compose + GHCR + Watchtower |
| 测试 | 16 个 Vitest 文件，node 环境；CI 跑 test / tsc / lint 后再构建镜像 |

---

## 2. 启动与渲染链

```text
src/app/layout.tsx
  └─ <html> + local Geist fonts + <PWARegister />
     └─ src/app/page.tsx ('use client')
        └─ <LabFlowProvider>                    // src/context/LabFlowContext.tsx#LabFlowProvider
           ├─ <ThemeProvider>                   // src/context/ThemeContext.tsx#ThemeProvider
           ├─ <UIProvider>                      // src/context/UIContext.tsx#UIProvider
           └─ <LabDataProvider>                 // src/context/LabFlowContext.tsx#LabDataProvider
              └─ <MainApp />                    // src/components/MainApp.tsx#MainApp
                 ├─ !isHydrated        → splash
                 ├─ !isAuthenticated   → <AccountGate /> + modals + toasts
                 └─ authenticated      → <Header />
                                        + optional <ResourceStrip />
                                        + one of 6 views
                                        + 15 mounted modals（共 17 个组件，2 个孤儿）
                                        + <TaskDetailDrawer /> (非 kanban/requests)
```

### 2.1 MainApp 的视图路由

| `viewMode` | 组件 | 说明 |
| :--- | :--- | :--- |
| `kanban` | `KanbanBoard` | 默认；三布局：columns / grouped / matrix |
| `gantt` | `GanttView` | 项目/分类/阶段分组时间轴 |
| `architecture` | `ArchitectureCloudView` | 项目云、分类、词云、学期继承、外联 |
| `todos` | `WeeklyTodosView` | 周待办 + 验收 + 模板注入 |
| `requests` | `RequestsView` | 1-on-1 请求 inbox/sent/public |
| `meeting` | `GroupMeetingView` | 组会主持台 + 计时器 + 纪要 |

`TaskDetailDrawer` 仅在非 `kanban` 且非 `requests` 时挂载（`src/components/MainApp.tsx#MainApp`），但抽屉自身也检查 `viewMode === 'kanban'`（`src/components/TaskDetailDrawer.tsx#TaskDetailDrawer`）——双重门禁。

### 2.2 账户门禁

- `AccountGate` 是 `!isAuthenticatedSession` 时的唯一内容；支持登录/注册两种模式。
- PI 登录走 `POST /api/auth/admin`（管理员密码，scrypt 校验，HMAC cookie），同时可签发 PI 成员 cookie。
- 其他成员走 `POST /api/auth/member`：服务端 `authenticateMemberPin` 校验 scrypt PIN，签发 HttpOnly `labflow_member_session`（7 天，带 `sessionVersion`）。
- 首次认领已关闭：无 PIN 的预置/管理员创建账户返回 `ADMIN_PIN_RESET_REQUIRED`，必须由管理员在「成员管理」设置初始 PIN；`ADMIN_PI` 账户必须用管理员密码。这样避免仅凭可预测邮箱抢占账户。
- 当前用户不再只由 `localStorage` ID 决定；hydration 以服务端 `viewer` + 成员 cookie 为准。

---

## 3. 数据流（最关键）

### 3.1 权威数据形状

`LabWorkspaceData`（`src/types/index.ts#LabWorkspaceData`）：

```ts
interface LabWorkspaceData {
  stages: StageConfig[];
  tasks: TaskItem[];
  projects: ProjectItem[];
  members: LabMember[];
  venues: VenuePreset[];
  resources: LabResource[];
  resourceMovements?: ResourceMovement[];
  literatureItems?: LiteratureItem[];
  weeklyTodos?: WeeklyTodoItem[];
  directRequests?: DirectRequest[];
  allowPeerAcceptance?: boolean;
  outreachTracks?: string[];
  checklistTemplates?: ChecklistAcceptanceTemplate[];
  notificationSettings?: NotificationSettings;
}
```

持久化记录额外带 `adminPasswordHash`、`sessionSecret`、`revision`、`updatedAt`（`src/lib/storeCore.ts#PersistedWorkspaceRecord`）。

### 3.2 首屏 hydration（`src/context/LabFlowContext.tsx#hydrate`）

1. 清掉旧版明文凭据 key（`labflow_admin_password_v3`、`labflow_admin_unlocked_v3`）。
2. 从 `localStorage` 逐片读取缓存：stages/tasks/projects/members/venues/resources/resourceMovements/weeklyTodos/directRequests/allowPeerAcceptance/outreachTracks/checklistTemplates/notificationSettings/desktopNotify。
3. 读取语言：`?lang=` > 已保存 > 浏览器语言 > zh。
4. `GET /api/labflow`：
   - 成功：设置 `serverRevisionRef`、`storageMode`、`isAdminUnlocked`、`lastSyncedAt`。
   - 若存在 `PENDING_OFFLINE_SYNC=1` 且有缓存：保留本地，标记 `syncing`，交给后续 PUT。
   - 否则：服务器快照覆盖本地（`applyServerSnapshot`），清 pending，标记 `synced`。
5. 用 `savedUserId` 在成员列表里恢复会话；找不到则回到 AccountGate。
6. 请求失败：进入 `offline`，用缓存成员恢复离线会话；仍无匹配则回 AccountGate。
7. 最终 `setIsHydrated(true)`。

### 3.3 变更 → 缓存 → 同步（`src/context/LabFlowContext.tsx#flushWorkspaceToServer`）

任何领域依赖变化都会触发该 effect：

```text
state change
  → 把每个 slice 写回 localStorage（key 见 `src/context/workspaceCache.ts#CACHE_KEYS`）
  → serializeWorkspace(latestWorkspaceRef.current)
  → 与 lastSyncedSerializedRef 比较
      ├─ 相同：清 pending / 清错误 / 标记 synced
      └─ 不同：写 PENDING_OFFLINE_SYNC=1
               → clearTimeout + setTimeout(flushWorkspaceToServer, 250ms)
```

`src/context/LabFlowContext.tsx#flushWorkspaceToServer`：

| 情况 | 行为 |
| :--- | :--- |
| 已有请求在飞 | 设 `pendingResyncRef=true`，直接返回 false；完成后自动再刷 |
| 内容与上次成功一致且非手动 | 标记 `synced`，不发请求 |
| PUT 成功 | 更新 revision / lastSyncedAt / storageMode，重置 base snapshot，清 pending，标记 synced |
| PUT 409 | 用 `mergeWorkspaceData(base, local, server)` 三方合并；应用合并结果并按服务器 revision 重试（最多 3 次），冲突保留本地并提示 |
| PUT 非 2xx | 标记 offline，写 pending，toast 一次性警告 |
| 网络异常 | 同上 |
| 手动重试 | `retryServerSync()` → `flushWorkspaceToServer({manual:true})` |

页面隐藏/关闭时还有一次 `keepalive` 兜底 PUT（`src/context/LabFlowContext.tsx#flushPendingBeforeLeave`），`body.length < 60_000` 才带 `keepalive`。注意这里用的是 UTF-16 code units，不是字节数；中文/emoji 较多时实际字节会更大。

若 hydration 时发现 `PENDING_OFFLINE_SYNC`：把缓存切片写入 `labflow_conflict_backup_v1`，加载服务器快照并清 pending；**不会**把陈旧离线编辑自动 rebase 后覆盖服务器。

### 3.4 服务端保存（`src/lib/storeCore.ts#saveWorkspaceData`）

```text
saveWorkspaceData(nextData, expectedRevision, actor)
  withStoreLock
    current = readRecord()                 // 本地 JSON 或 Postgres
    if expectedRevision > 0 && current.revision !== expectedRevision
       return { ...current, conflict: true }
    next = sanitizeWorkspaceData(nextData)  // 保留未提交的 PIN、清洗外链
    audit = buildWorkspaceAuditEvents(current.data, next, actor, revision+1)
    updated = { ...current,
                data: next,
                auditLog: appendCappedAuditLog(current.auditLog, audit),
                revision: current.revision + 1,
                updatedAt: now }
    writeRecord(updated)                   // 原子文件写 / Postgres 全量事务
```

关键语义：

- **整库快照，不是字段级 patch**：顶层缺失的 slice 会回退默认值；但 `tasks` 里的对象是 `{...task}` 原样展开，`members` 数组原样透传，**缺失的 task/member 字段不会逐字段补默认值**。部分 PUT 可能留下 `undefined` 字段，未来做 PATCH 前要先补逐字段清洗。
- **版本前置条件**：`PUT` 路由强制要求正整数 `expectedRevision`，否则 428；完整快照缺任一顶层数组返回 400，避免部分数据清空隐藏集合。
- **409 三方合并**：客户端用 `base/local/server` 合并，冲突保留本地并重试；不再无条件丢弃本地。离线 pending 只做备份 + 服务器优先，不自动 rebase。
- **审计**：每次保存按集合生成审计事件，追加到 `auditLog`（上限 5000）；PIN 变更与共享设置单独记录；审计不写入 PIN 哈希。
- **本地文件**：写临时文件 + `rename`，进程内 Promise 链串行化（`withStoreLock`）；非 ENOENT 损坏会 quarantine 为 `.corrupt-<ts>` 并抛 `LOCAL_STORE_CORRUPT`，不再静默重建演示种子。
- **Postgres**：单事务内 `deleteMany` 所有业务表，再 `createMany` 全量重建（`src/lib/storeCore.ts#writePostgresRecord`）。

---

## 4. 领域模型

### 4.1 枚举与状态

| 类型 | 值 | 说明 |
| :--- | :--- | :--- |
| `WorkCategory` | `PAPER` / `VERTICAL_PROJECT` / `HORIZONTAL_PROJECT` | 三类工作；任务缺省时继承父项目 |
| 阶段 | `IDEATION` / `DATA_EXP` / `DRAFTING` / `PI_REVIEW` / `REVISION` / `ACCEPTED` | 可自定义 `StageConfig`；ACCEPTED 触发完成语义 |
| `Priority` | `LOW` / `MEDIUM` / `HIGH` / `URGENT` | |
| `VisibilityLevel` | `PUBLIC` / `TEAM_ONLY` / `PI_ONLY` | 任务和项目都有 |
| `AccessRole` | `ADMIN_PI`(5) / `SYS_ADMIN`(4) / `PROJECT_LEAD`(3) / `STUDENT_RA`(2) / `AUDITOR_GUEST`(1) | 数字为 `ACCESS_ROLE_RANK` |
| `BlockerCategory` | 7 类：数据不足/算法收敛/数学推导/算力不足/等待评审/复现差距/其他 | |
| `DirectRequestKind` | `REVIEW` / `BLOCKER_HELP` / `RESOURCE` / `PROJECT_SYNC` / `CHAT` | |
| 请求状态 | `OPEN` / `REPLIED` / `RESOLVED` | 可见性 `PRIVATE` / `PUBLIC` |
| 周待办验收 | `PENDING` / `SUBMITTED` / `ACCEPTED` / `REVISION_REQUESTED` | |
| 外联状态 | `NOT_STARTED` / `IN_PREP` / `WORKSHOP_READY` / `PRESENTED` | |

### 4.2 任务（`TaskItem`）

- 核心字段：`title/description/stage/projectId/projectTag/targetVenue/deadline/priority/leadAuthor/pi/assets/visibility`。
- 进度与排序：`progress 0-100`、`order`（同阶段内索引）。
- 卡点：`isBlocked` + `blocker { category, details, tried, escalatedTo, escalatedToId, reportedAt }`。
- 清单：`checklist: ChecklistItem[]`；验收模板：`ChecklistAcceptanceTemplate`。
- 逻辑树：`logicTree: TaskLogicNode`，节点类型 goal/hypothesis/method/experiment/validation/milestone，状态 todo/doing/done/blocked。
- 外链：`assets { overleaf, github, dataset, zotero, customLinks }`，所有 URL 走 `normalizeExternalUrl`。
- 标签：`tags: string[]`；完成时间：`completedAt`。

### 4.3 项目（`ProjectItem`）

- 论文/纵向/横向项目；`targetVenue/tag/submissionDeadline/status/visibility`。
- 研究叙事：`abstract/researchQuestion/sharedDataset`。
- 交接：`handoffHistory: ProjectHandoffEntry[]`（term/member/role/phase/status HANDED_OFF|ACTIVE|CO_LEAD）。
- 继承：`inheritedFrom: ProjectInheritanceLink[]`（CONTINUATION|SPINOFF|METHOD_OR_DATA，带 from/to term）。
- 外联：`workshopPrograms`、`workshopTranslationStatus`、`workshopTargetDate`。
- 成员：`memberIds` 显式成员 + `handoffHistory` 中非 `HANDED_OFF` 的成员 + lead/pi + 关联任务的 lead/pi（`getProjectMembers`）。
- 资产：同上。

### 4.4 其他实体

| 实体 | 关键点 |
| :--- | :--- |
| `LabMember` | `role` + `accessRole` + `pin` 哈希 + `preferredViews/defaultView`；邮箱/头像 |
| `StageConfig` | 自定义列：labelEn/labelZh/subtitle/color/badgeBg/borderColor |
| `VenuePreset` | 会议/期刊 + tag + URL + 默认 lead + `milestones: MilestoneTemplate[]` |
| `MilestoneTemplate` | `{ nameEn, nameZh, offsetDays, stageId }`；Reverse DDL 的 T-N 节点 |
| `LabResource` | GPU/SERVER/CLUSTER/EQUIPMENT；状态 IDLE/OCCUPIED/RESERVED/MAINTENANCE；currentUser/currentUserId/currentJob/remainingHours/vramUtilPercent；holder 以 `currentUserId` 为准，legacy 仅唯一姓名回退 |
| `ResourceMovement` | 追加式资源事件：CLAIM/RELEASE/ADJUST + actorId/actorName + hoursDelta + at；非管理员只能追加自己的 CLAIM/RELEASE |
| `LiteratureItem` | 标题/作者/年份/venue/DOI/URL/tags/笔记 + project/task 关联；DOI 归一化、URL 安全清洗；id 不 trim/截断（边界拒绝空白/超长 id）；owner/manager 可改 |
| `ProjectSnapshot` | 服务端冻结的 project+tasks+members payload + SHA-256 + actor/revision/createdAt；`WorkspaceConfig.projectSnapshots` 持久化 |
| `WeeklyTodoItem` | `weekKey`（周一 ISO 日期）+ 验收状态 + 关联 project/task/checklistItem |
| `DirectRequest` | 收发双方 + 可见性 + 回复数组 + 关联 project/task + dueDate |
| `NotificationSettings` | 主开关 + Teams/Slack 分通道 + digest 收件角色/窗口 |
| `ChecklistAcceptanceTemplate` | 模板条目带 acceptanceCriteria/priority |

### 4.5 关键领域规则

| 规则 | 位置 |
| :--- | :--- |
| `moveTaskToStage` 进入 `ACCEPTED` → `progress=100`、`completedAt=now`；离开 → 清 `completedAt` | `src/utils/taskOperations.ts#moveTaskToStage` |
| 同阶段拖拽重排保持隐藏任务相对顺序 | `src/utils/taskOperations.ts#reorderStageTasks` |
| 可见性：PUBLIC 全员；TEAM_ONLY 排除访客，SYS_ADMIN 全见，作者/项目 lead 可见；PI_ONLY 仅 lead/pi | `src/utils/rbac.ts#canViewTask` |
| 编辑：ADMIN 全权；SYS_ADMIN 不能编辑 PI_ONLY（除非本人）；PROJECT_LEAD 限本人/项目；STUDENT_RA 仅本人 | `src/utils/rbac.ts#canEditTask` |
| 删除：ADMIN 全权；SYS_ADMIN 不能删 PI_ONLY（除非本人）；PROJECT_LEAD 仅本人任务 | `src/utils/rbac.ts#canDeleteTask` |
| ACCEPTED 仅 ADMIN/SYS_ADMIN/PROJECT_LEAD 可推进 | `src/utils/rbac.ts#canAdvanceToStage` |
| 周待办去重分三条路径：手动添加不去重；从任务 checklist 注入按 member+week+taskId+checklistItemId 去重；批量指派按 member+week+title 去重。勾选会反算任务 checklist 进度（reviewer 无权编辑任务时跳过，避免 403） | `LabFlowContext.tsx`；`utils/weeklyTodos.ts` |
| 周待办验收：owner 不能自验收；manager/PROJECT_LEAD/项目 lead 或 `allowPeerAcceptance` 可验收；reviewer 不能管理同级/更高级角色的待办（PROJECT_LEAD 不能验收 PI/SYS_ADMIN/PROJECT_LEAD 的待办）；peer 只能改 acceptance/done/notes；任务负责人可同步 title | `lib/authz.ts` |
| 1-on-1 PRIVATE 仅收发双方；PUBLIC 在 MINE 仅参与者、PUBLIC_LAB 全员 | `utils/directRequests.ts` |
| 反向 DDL 默认 T-45/30/14/3 里程碑；≤7 天 URGENT；首任务 progress 30 | `src/utils/venues.ts` + `src/utils/taskOperations.ts#buildReverseDDLPipeline` |

> **ACCEPTED 语义只在 `moveTaskToStage` 中成立**：直接 `updateTask({ stage: 'ACCEPTED' })`
> 只设 `completedAt`，不会把 `progress` 设为 100（`src/context/LabFlowContext.tsx#updateTask`）。
> `KanbanCardInlineEditor` 改阶段会先 `updateTask`，stage 变化时再调用 `moveTask`；
> `TaskDetailDrawer` 只调用 `updateTask`，不调用 `moveTask`。所以从 Drawer 直接把 stage
> 改成 ACCEPTED 时，progress 不会自动变 100 —— “ACCEPTED 一定 100%”不能作为全局不变量。

---

## 5. 持久化与 Prisma

### 5.1 两套存储

| 模式 | 触发条件 | 路径/实现 | 特点 |
| :--- | :--- | :--- | :--- |
| `local-file` | 默认 | `LABFLOW_DATA_DIR || cwd/.data` + `labflow-state.json` | 原子写 + 进程内锁；只读宿主启动仅警告，PUT 时报 503 |
| `postgres` | `DATABASE_URL` 非空 | Prisma Client 单例 | 单事务全量替换；无 migrations，启动 `prisma db push` |
| `browser-local` | 类型中存在，但服务端从不返回 | `localStorage` | 只作离线缓存，不是正式存储模式 |

通知集成密钥**始终**写文件：`${LABFLOW_DATA_DIR || ./.data}/labflow-integrations.json`，即使主数据在 Postgres。密钥明文 JSON；环境变量优先于文件；`cronSecret` 只从环境读取。

本地 JSON 读取失败/文件损坏时，`readLocalRecord` 会把原文件 quarantine 为 `.corrupt-<ts>` 并抛 `LOCAL_STORE_CORRUPT`（`store.ts`），不再静默重建演示种子；只有文件不存在（ENOENT）才创建初始记录。生产环境仍应把 `.data/labflow-state.json` 纳入备份。

### 5.2 Prisma schema 的真实地位

`prisma/schema.prisma` 有 10 个模型：`WorkspaceConfig`、`Lab`、`User`、`Membership`、`Stage`、`VenuePreset`、`Project`、`Task`、`Blocker`、`ResourceSlot`。

**它不是权威模型，只是 `LabWorkspaceData` 的关系型投影**：

- `WorkspaceConfig` 存 `adminPasswordHash/sessionSecret/revision/allowPeerAcceptance` + 6 个 JSON 列：`outreachTracks/weeklyTodos/directRequests/checklistTemplates/notificationSettings/auditLog`。
- `Project`/`Task` 的 `memberIds/customAssets/tags/checklist/logicTree` 是 JSON 列；其余字段拆列。
- `Blocker` 表存在，但 `store.ts` 从不写入；卡点只存在 `Task` 的扁平字段里，**没有历史记录**。
- 没有 `AuditLog`、`NotificationLog`、`Session`、`IntegrationSecret` 表。
- 没有 migrations 目录；容器启动用 `prisma db push --skip-generate`。
- `Task.startDate` 是 `String`，`Project.submissionDeadline` 是 `DateTime`；读写时做字符串/Date 转换。
- **读映射有损**：`deadline` 为 null 时读回“今天”、`projectId` 为 null 时读回硬编码 `'proj-general'`（均在 `src/lib/storeCore.ts#readPostgresRecord`）；重复邮箱在写入时会被改名（`src/lib/storeCore.ts#writePostgresRecord` 的 `usedEmails`）。round-trip 测试不能假设绝对对称。
- `User` 有 7 条关系：membership、ledProjects、piProjects、assignedTasks、piTasks、escalatedBlockers、blockerLogs。

### 5.3 新增字段的完整链路

任何需要持久化的字段都必须同时经过：

```text
src/types/index.ts                         // 类型
src/lib/workspaceSanitize.ts              // 读/写清洗 + 默认数据
src/lib/storeCore.ts writePostgresRecord  // 写列或 JSON
src/lib/storeCore.ts readPostgresRecord   // 读回映射
prisma/schema.prisma                      // 若需要列：加字段 + db push
src/context/LabFlowContext.tsx            // hydrate / serialize / action
UI 组件                                    // 展示/编辑
src/__tests__/                            // 至少一个 round-trip 测试
```

漏掉任意一环的典型症状：本地 JSON 模式正常，切 Postgres 或重启后字段消失；或 `sanitizeWorkspaceData` 把字段洗掉。

### 5.4 迁移与并发

- 没有 schema 版本号；`LabWorkspaceData` 也没有 `version` 字段。老缓存/老备份由清洗器做**顶层 slice 默认与部分专有 slice 清洗**；task/member 不做逐字段默认，旧备份缺字段可能保留 `undefined`。
- 本地文件有进程内锁；Postgres 只有 revision 乐观检查，没有跨进程锁。
- 多实例同时写时，两个请求都可能读到同一 revision；后提交者成功，先提交者的修改被整库覆盖。
- `changeAdminPassword` 现在轮换 `sessionSecret`，所有 admin/member token 立即失效（包括已签发的 12h token）。

---

## 6. 认证与 RBAC

### 6.1 管理员

| 项目 | 实现 |
| :--- | :--- |
| 密码哈希 | `scrypt`，`scrypt$salt$hex`（`src/lib/auth.ts#hashPassword` / `src/lib/auth.ts#verifyPassword`） |
| Token | `expiresAtMs.HMAC-SHA256(payload)`（`src/lib/auth.ts#signAdminToken` / `src/lib/auth.ts#signMemberToken`） |
| Cookie | `labflow_admin_session`，HttpOnly，SameSite=Lax，12h，HTTPS 时 Secure |
| 登录 | `POST /api/auth/admin` → 设置 cookie |
| 改密 | `PUT /api/auth/admin`，需已有 admin cookie，新密码 ≥4 位 |
| 登出 | `DELETE /api/auth/admin` |
| 默认密码 | 生产必须设 `LABFLOW_DEFAULT_ADMIN_PASSWORD`；开发/测试未设时回退 `admin888`，仅首次建记录生效 |

### 6.2 成员

- PIN 哈希：服务端 scrypt（`src/lib/pinHash.ts`），格式 `scrypt$salt$digest`；旧 `sha256$` 登录后升级，明文 PIN 拒绝。
- 登录/注册/改 PIN 都在服务端：`POST /api/auth/member`、`POST /api/auth/register`、`PUT /api/auth/member`。
- 注册仅限邀请：管理员在「设置 → 成员管理」签发邀请，服务端发送带一次性令牌的链接（只存 sha256），受邀人打开后看到预填表单，只需设置 PIN。邀请与登录锁定状态存在服务端专属的 `.data/labflow-security.json`（`src/lib/securityStore.ts`），不进入工作区快照。
- 成员 cookie `labflow_member_session`：HttpOnly、SameSite=Lax、7 天，payload 含 `memberId/accessRole/exp/sv`；`sv` 与成员 `sessionVersion` 比对，改 PIN/登出会吊销旧 token 并 bump revision。
- `sessionVersion` 完全服务端管理：`GET` 不返回，`sanitizeWorkspaceData` 保留存储值，`authorizeWorkspaceMutation` 拒绝客户端创建/修改。
- `GET /api/labflow` 按 viewer 投影；匿名只返回成员目录（邮箱清空），认证成员只返回可见任务/项目/请求；`weeklyTodos` 只返回本人/管理员可见项；**任何响应都不含 PIN 哈希或 `sessionVersion`**（包括任务里嵌套的 `leadAuthor/pi`），嵌套 `email` 也清空。
- 无 PIN 的账户不可自助认领：`authenticateMemberPin` 返回 `ADMIN_PIN_RESET_REQUIRED`，管理员通过 `POST /api/auth/member/reset` 设置初始 PIN；`ADMIN_PI` 账户必须用管理员密码。新成员只能通过邀请链接注册。

### 6.3 RBAC 的边界

- `effectiveIsAdmin = currentAccessRole === 'ADMIN_PI' && isAdminUnlocked`（**AND**，不是 OR）：仅有 ADMIN_PI 角色不等于 effective admin，还必须完成服务端 admin 解锁。
- `requireAdminAuth` 会弹密码框；提交后 `unlockAdmin` POST `/api/auth/admin`，服务端 scrypt 校验并设置 HMAC cookie，所以它**确实**向服务端证明了身份。
- 服务端 `authorizeWorkspaceMutation` 现在对 tasks/projects/weekly todos/direct requests/members/shared settings 做当前→下一版的差异授权；`PUT` 不再依赖客户端 `requireAdmin`。
- 创建/推进规则：任务必须落在已知项目（或 `proj-general`）且 actor 是参与者/管理者，非管理员不能直接建 `ACCEPTED` 任务或指定任意 PI；项目创建需 PROJECT_LEAD+owner，非管理员不能建 `ACCEPTED`/`PI_ONLY` 项目；项目 ownership/lineage/visibility/assets/targetVenueUrl 仅管理员可改。
- 直聊：已有 reply 不可改，新增 reply 作者必须是本人；非管理员不能把含他人回复的 PRIVATE 线程改为 PUBLIC。
- 周待办：owner 可 PENDING→SUBMITTED，ACCEPTED 需 reviewer/manager/PROJECT_LEAD 或开启 `allowPeerAcceptance`；他人 todo 的指派/删除需管理者或 PROJECT_LEAD。
- `canEditTask/canDeleteTask/canManageLab/...` 仍是 UI 层体验；服务端是最终边界。两者规则要同步维护。
- 已知残留：项目 `assets` 的字段级规则仍较粗；多实例写仍只有 revision 乐观检查。

---

## 7. API 矩阵

| 路由 | 方法 | 鉴权 | 请求 | 响应/副作用 |
| :--- | :--- | :--- | :--- | :--- |
| `/api/labflow` | GET | 公开/成员/管理员，按 viewer 投影 | — | 匿名只返回成员目录（邮箱清空）；成员返回可见任务/项目/请求；管理员返回全量但无 PIN；可能触发首次种子写盘 |
| `/api/labflow` | PUT | 成员或管理员 cookie；same-origin；60/min | `{data, expectedRevision, requireAdmin?}` | 必须完整快照 + 正 revision；服务端 authz；409 冲突；503 只读/DB 不可达 |
| `/api/health` | GET | 公开 | — | `{ok, storageMode, revision, updatedAt}`；失败 500 |
| `/api/auth/admin` | GET | cookie 可选 | — | `{unlocked}` |
| `/api/auth/admin` | POST | 密码；30/min；连续 10 次失败锁定（`src/lib/loginGuard.ts#attemptAdminLogin`） | `{password, memberId?}` | 设置 admin cookie；`memberId` 为 PI 时同时签发成员 cookie；锁定期间 423 + `Retry-After` |
| `/api/auth/admin` | PUT | admin cookie；same-origin | `{newPassword}` | 改 scrypt 哈希并轮换 `sessionSecret`（所有旧 token 失效） |
| `/api/auth/admin` | DELETE | 无 | — | 清 admin cookie；吊销 admin 会话 epoch；只有 PI（`ADMIN_PI`，凭管理员密码登录）的成员会话随之结束，其他成员保持登录；返回 `memberSignedOut` |
| `/api/auth/member` | POST | PIN；每账户 10/min + 每客户端 30/min；连续 5 次错误锁定 15 分钟起、翻倍、上限 24h（`src/lib/loginGuard.ts#attemptMemberLogin`） | `{memberId, pin}` | 服务端校验；锁定 423 + `Retry-After`，审计 `MEMBER_LOCKED` 并邮件通知 PI/系统管理员；错误时返回 `failuresRemaining`；无 PIN 账户 `ADMIN_PIN_RESET_REQUIRED`；`ADMIN_PI` 返回 `ADMIN_PASSWORD_REQUIRED` |
| `/api/auth/member` | GET | 成员 cookie | — | 当前成员 + revision |
| `/api/auth/member` | PUT | 成员 cookie；10/min | `{currentPin, nextPin}` | 改 PIN、递增 `sessionVersion` 与 revision、签发新 token |
| `/api/auth/member` | DELETE | 成员 cookie | — | 递增 `sessionVersion` 与 revision、清 cookie |
| `/api/auth/member/reset` | POST | admin cookie；same-origin；20/min | `{memberId, newPin}` | 管理员重置 PIN；递增 `sessionVersion` 与 revision；审计 `MEMBER_PIN_RESET`；同时解除该账号的登录锁定 |
| `/api/auth/member/lock` | GET / DELETE | admin cookie 或 SYS_ADMIN；DELETE same-origin | DELETE `{memberId}` | 列出登录失败/锁定状态；解除锁定（SYS_ADMIN 不能解锁 PI/管理员）；审计 `MEMBER_UNLOCKED` |
| `/api/auth/register` | POST | **邀请令牌**（`src/lib/memberInvites.ts#registerWithInvite`）；same-origin；20/hour/client | `{inviteToken, nameZh, nameEn, pin, preferredViews?, defaultView?}` | 角色与邮箱取自邀请、忽略请求体；令牌一次性；无令牌 403 `INVITE_REQUIRED`，过期/已用/撤销 410；设置成员 cookie |
| `/api/auth/invite` | GET | 公开；30/10min/client | 请求头 `x-invite-token` | 返回邀请预填信息（姓名、邮箱、角色、到期、邀请人），不含令牌 |
| `/api/auth/invites` | GET / POST / PUT / DELETE | admin cookie 或 SYS_ADMIN；写操作 same-origin、30/hour | POST `{email, nameZh?, nameEn?, role, expiresInDays?}`；PUT/DELETE `{id}` | 签发（邮件发送链接；无邮件通道时把一次性链接返回给签发人）、列表（无令牌）、重发（轮换令牌）、撤销；审计 `MEMBER_INVITED` / `MEMBER_INVITE_REVOKED` |
| `/api/audit` | GET | admin cookie | `?limit=` | 审计事件倒序；上限 2000 |
| `/api/calendar/feed.ics` | GET | 成员/管理员 cookie | — | 可见项目/任务的 all-day ICS；`private, no-store` |
| `/api/projects/[projectId]/snapshot` | GET | 成员/管理员；项目可见；30/min | `?verify=1` | 返回按当前 viewer 过滤后的快照；`viewerFiltered=true` 时 `filteredHash` 对应当前 payload，`hash`/`valid` 始终对应完整 payload |
| `/api/projects/[projectId]/snapshot` | POST | admin / project lead/pi；`canViewProject`；same-origin；10/min | — | 服务端冻结 project+tasks+members；bump revision + `PROJECT_SNAPSHOT` 审计；响应只返回元数据，不回传 payload |
| `/api/literature/doi` | GET | 成员/管理员；20/min | `?doi=` | Crossref 元数据，8s timeout；不写库 |
| `/api/notifications/config` | GET | admin cookie | — | 掩码集成状态；`mailFrom`/`digestEmailTo`/`appBaseUrl` 明文，密钥掩码 |
| `/api/notifications/config` | PUT | admin cookie；same-origin；20/min | webhook/SMTP/Resend 字段 | 原子写 `labflow-integrations.json` |
| `/api/notifications/event` | POST | 成员/管理员；same-origin；按 actor 限流 | `{type,title,...}` | 外部 Teams/Slack POST；`test` 仅 admin；`appUrl` 必须匹配白名单 |
| `/api/notifications/digest` | GET | 仅 `CRON_SECRET`（`Authorization: Bearer` 或 `x-cron-secret` 请求头；不接受 query）；`?preview=1` 需 viewer | — | GET 不会凭 admin cookie 发送（防跨站 GET）；预览按 viewer 过滤 |
| `/api/notifications/digest` | POST | admin cookie（same-origin）或 `CRON_SECRET` 请求头；`previewOnly` 需 viewer | `{previewOnly?}` | 正式发送用全量；返回 report/outcome |

通知 dispatch 细节：

- Teams/Slack webhook POST 5s 超时；Resend 8s；SMTP 6-8s。
- **无重试、无队列、无投递记录、无幂等键**；Resend 失败不会回退 SMTP。
- `validateWebhookUrl` 只做字面量/私有 IP 判断，不做 DNS 解析；仍有 SSRF 余量。
- digest 排除 `PI_ONLY` 任务标题与 PRIVATE 请求标题，只统计私密请求数量。

---

## 8. 前端模块地图

### 8.1 目录统计

| 目录 | 文件数 | 角色 |
| :--- | ---: | :--- |
| `src/app` | 2 页面 + 10 API route + 字体/样式 | 入口、API、PWA |
| `src/components` | 52 个 `.tsx`（41 根 + 1 `icons/` + 10 `settings/`） | 全部 UI |
| `src/context` | 3 | LabData / UI / Theme |
| `src/utils` | 27 | 纯函数领域逻辑 |
| `src/lib` | 10 | 服务端存储/认证/通知/Prisma/授权/审计 |
| `src/data` | 2 | 默认种子 + CAB Lab 预设 |
| `src/locales` | 2 | en/zh 各 256 键 |
| `src/__tests__` | 16 | Vitest |
| `prisma` | 1 | schema |

### 8.2 Shell / 导航

| 文件 | 行数 | 职责 |
| :--- | ---: | :--- |
| `MainApp.tsx` | 113 | 组合根：hydration、鉴权分叉、视图路由、弹窗挂载 |
| `CommandPalette.tsx` | 280 | Ctrl/Cmd+K 搜索视图/任务/项目/成员/文献/设置 |
| `SavedViewsMenu.tsx` | 214 | 本浏览器保存/应用 view+scope+filters |
| `AccountGate.tsx` | 772 | 登录/注册门禁；PI 走 admin 密码 |
| `Header.tsx` | 942 | 三层导航、筛选、账户胶囊、设置、tour 锚点 |
| `ResourceStrip.tsx` | 145 | GPU/仪器占用条（可折叠） |
| `MyFocusBanner.tsx` | 200 | 今日聚焦：待办/请求/卡点/引导 |
| `Toast.tsx` | 56 | Toast 容器 |
| `PWARegister.tsx` | 25 | 生产环境注册 `/sw.js` |
| `icons/BrandIcons.tsx` | 27 | GitHub/Overleaf 内联 SVG |

### 8.3 六大视图

| 文件 | 行数 | 关键点 |
| :--- | ---: | :--- |
| `KanbanBoard.tsx` | 645 | 默认视图；`@hello-pangea/dnd`；columns/grouped/matrix 三布局；DDL 排序时禁用拖拽 |
| `GanttView.tsx` | 860 | 周/月尺度、项目/分类/阶段分组、progress slider、±7 天平移；CSS 百分比定位 |
| `ArchitectureCloudView.tsx` | 2372 | 最大单体；项目云/分类/词云/学期继承/外联；内嵌 `ProjectEditorModal`；Blob 导出 SVG/Markdown |
| `WeeklyTodosView.tsx` | 1289 | 周切换、成员筛选、快速添加、模板注入、验收/退回、互评模式 |
| `RequestsView.tsx` | 552 | inbox/sent/public feed；PRIVATE/PUBLIC 可见性 |
| `GroupMeetingView.tsx` | 525 | 计时器、成员轮询、卡点/任务汇总、Markdown 纪要 + 剪贴板 |

### 8.4 弹窗（17 个组件 / 15 个挂载）

`AdminPasswordModal`、`AIImportModal`、`BlockerModal`、`ChecklistTemplateModal`、`DirectRequestModal`、`FeatureGuideModal`、`MemberManagerModal`、`MemberRegisterModal`、`MyProfileModal`、`NewTaskModal`、`OnboardingTour`、`ResourceModal`、`ReverseDDLModal`、`SettingsModal`、`StageSettingsModal`、`TaskLogicTreeModal`、`ViewCustomizerModal`。

`src/components/MainApp.tsx#MainApp` 实际只挂载 15 个唯一 modal；`MemberManagerModal` 与 `StageSettingsModal` 无 importer，属于孤儿组件。`MemberRegisterModal` 虽被挂载，但全库没有 `setIsRegisterModalOpen(true)`，永远 `return null`。

层级约定：普通 modal `z-50`；逻辑树 `z-[75]`；新手引导 `z-80/81`。

**死入口（测绘发现）**：

- `StageSettingsModal` 与 `settings/StagesTab` 功能重复，且无 importer。
- `MemberRegisterModal` 的 `isRegisterModalOpen` flag 永远为 false；注册实际走 `AccountGate`。

### 8.5 设置 tabs（8 + 2 共享）

| Tab | 文件 | 职责 |
| :--- | :--- | :--- |
| Appearance | `AppearanceTab.tsx` | 主题/强调色/背景/字号/中英文字体/简单模式 |
| Members | `MembersTab.tsx` | 成员 CRUD、角色、工作量、重名合并 |
| Resources | `ResourcesTab.tsx` | 资源 CRUD、compute strip 开关 |
| Stages | `StagesTab.tsx` | 阶段 CRUD + 恢复默认 |
| Venues | `VenuesTab.tsx` | venue/里程碑/外联 track/批量导入 |
| Notifications | `NotificationsTab.tsx` | Teams/Slack/Resend/SMTP/桌面通知/digest 预览 |
| Literature | `LiteratureTab.tsx` | 文献库搜索/增删改、DOI/URL、项目关联、复制引用 |
| Backup | `BackupTab.tsx` | 导出/导入 JSON、改密、重置/清空、同步状态 |
| Audit | `AuditTab.tsx` | 读取 `/api/audit`，展示成员/任务/项目/配置审计事件 |
| 共享 | `MemberProfileEditor.tsx` | 被 MembersTab 与 MyProfileModal 复用 |
| 共享 | `NotificationTutorial.tsx` | Teams/Slack/Cron 配置片段 |

### 8.6 卡片 / 编辑器 / 子视图

| 文件 | 行数 | 职责 |
| :--- | ---: | :--- |
| `KanbanCard.tsx` | 467 | 卡片摘要 + 展开开关 + Draggable |
| `KanbanCardInlineEditor.tsx` | 588 | 看板内完整编辑（与 Drawer 字段重复） |
| `TaskDetailDrawer.tsx` | 700 | 非看板详情抽屉；basic/logicTree 两 tab |
| `TaskChecklistTemplateBar.tsx` | 169 | 模板注入/另存模板 |
| `TaskLogicTreeEditor.tsx` | 713 | 递归逻辑树；每次提交直接 `updateTask` |
| `AssetLinksEditor.tsx` | 191 | 受控外链行编辑器；预设 + 自定义 |
| `StageDragMatrix.tsx` | 607 | 项目×阶段矩阵；原生 HTML5 DnD（第二套 DnD） |
| `SemesterLineageView.tsx` | 709 | 学期列 + 继承/转交边 + 共享数据集；DOM 测量 + SVG |
| `OutreachWorkshopsView.tsx` | 581 | 外联/工作坊分桶、状态维护 |
| `ProjectHandoffSummary.tsx` | 162 | 只读 RQ/数据集/交接链 |
| `MemberAvatar.tsx` | 58 | 照片失败回退 initials SVG |

### 8.7 耦合热点

1. **单一 Context hub**：组件几乎不互相传状态，全部通过 `useLabFlow()` 翻 flag；任何组件都能打开任何弹窗。
2. **`selectedTask` 双重语义**：看板卡片用它判断展开；Drawer 用它决定内容；从其他视图切回看板时可能残留展开。
3. **两套编辑面**：`KanbanCardInlineEditor` 与 `TaskDetailDrawer` 字段/副作用高度重复，改一处必须双改。
4. **两套 DnD**：Kanban 用 `@hello-pangea/dnd`；StageDragMatrix 用原生 HTML5 drag；行为/可访问性不一致。
5. **Tour/Guide ↔ viewMode**：Tour 按步骤强制切视图，关闭时恢复；FeatureGuide 也能直接切视图/开弹窗。
6. **Architecture 父子回调**：`SemesterLineageView.onSpinOffProject` → 父组件 `projectSeedDraft` → 内嵌 `ProjectEditorModal`。

---

## 9. 工具层地图（27 个）

| 文件 | 作用 | 关键边界 |
| :--- | :--- | :--- |
| `aiDocumentParser.ts` | 把 AI 粘贴文本解析为成员/项目/任务/资源 | 去 ```json 围栏、取最外层 `{}`、删尾逗号；缺字段默认；不调用外部 AI |
| `assets.ts` | 外链清洗/预设/编辑行往返 | 拒绝 `javascript:`/`data:`；按 label+url 去重 |
| `avatar.ts` | initials SVG + canvas 压缩 | 浏览器 API；Node 测试不能压缩 |
| `confetti.ts` | 动态 import canvas-confetti | 仅浏览器；失败 warn |
| `date.ts` | 减天数/格式化/倒计时/会议纪要 | 纯日期字符串按 UTC 解析、本地取年月日，负时区可能差 1 天 |
| `desktopNotifications.ts` | 前后快照 diff → 浏览器通知 | 不提醒自己；只认最新回复 |
| `directRequests.ts` | 请求可见性 + 清洗 | PRIVATE 仅收发双方；非法值回退 |
| `i18n.ts` | 语言解析/角色标题/演示数据翻译 | `?lang` > 保存 > 浏览器 > zh；只翻译内置演示文案 |
| `ical.ts` | 生成 all-day ICS 日历 | 转义 `\ ; ,`、折行、UID 去重、跳过非法日期 |
| `memberWorkload.ts` | 成员工作量/重名检测 | 归档任务不计 taskCount，但升级卡点仍计 |
| `notificationPayloads.ts` | Teams/Slack 卡片、digest、SSRF 校验 | 仅 HTTPS；拒绝 localhost/私有 IP；摘要脱敏 |
| `outreachTracks.ts` | 外联 track/工作坊状态/日期 | 空数组回退默认 5 条 |
| `pin.ts` | 纯 TS SHA-256 + `hasMemberPin` 展示判断 | PIN 哈希/验证已移到 `lib/pinHash.ts` |
| `bibtex.ts` | BibTeX 解析（嵌套 braces、作者格式、keywords） | 只解析，不写库；malformed 条目跳过 |
| `doi.ts` | DOI 校验 + Crossref payload → 元数据 | 不做网络请求；非法/缺 title 返回 null |
| `literature.ts` | 文献清洗/DOI 归一/搜索/引用文本 | 5000 条上限；危险 URL 清除 |
| `resourceMovements.ts` | 资源事件清洗/追加/按资源过滤 | 5000 条上限；hoursDelta 夹取 |
| `projectAnalytics.ts` | 分类聚合/词云/交接/继承清洗 | 自引用过滤、去重、空数组合并 undefined |
| `rbac.ts` | 角色等级/可见/编辑/删除/推进 | UI 层规则；服务端 `lib/authz.ts` 是最终边界 |
| `semesterLineage.ts` | 学期解析/排序/继承图/聚焦子图 | 支持中英格式；无法解析年份回退 2026 |
| `taskLogicTree.ts` | 逻辑树 CRUD/重排/导出 Markdown | 根不可删；reparent 防环 |
| `taskOperations.ts` | 重排/移动/Reverse DDL | ACCEPTED 语义；非法 stage 回退 |
| `templates.ts` | 清单模板/多行解析/注入去重 | `undefined` 回退默认，显式 `[]` 保留空 |
| `theme.ts` | 字体栈/accent HSL/CSS 变量 | 自定义字体剥离注入字符；对比度阈值 0.38 |
| `tourPosition.ts` | coachmark 定位/翻转/夹取 | 默认 340×205，gap 14，margin 12 |
| `venues.ts` | venue 目录/URL 归一/批量导入 | 拒绝危险协议；无协议补 https |
| `viewPreferences.ts` | 视图白名单/默认视图 | 非数组回退默认 3 视图 |
| `weeklyDigest.ts` | 成员周报 Markdown | 缺失 venue/progress 会输出 undefined/0 |
| `weeklyTodos.ts` | 周键/验收/任务 checklist 同步 | 周起点本地周一；非法日期递归用当前时间 |
| `workCategory.ts` | 三类工作归一/继承 | 未知值回退 PAPER |
| `workspaceMerge.ts` | 3-way workspace merge | 按 id 合并数组、递归合并对象；冲突保留本地并返回列表 |

### 9.1 `src/lib`（核心）

| 文件 | 职责 |
| :--- | :--- |
| `store.ts` | 稳定门面：re-export `storeCore` / `storeAuth` / `workspaceSanitize`，调用方只依赖此入口 |
| `storeCore.ts` | 本地 JSON / Postgres 读写、revision、审计写入、保存路径、public projection、projectSnapshots 持久化 |
| `storeAuth.ts` | 成员 PIN/注册/会话、管理员密码、adminSessionVersion 吊销、PIN reset |
| `workspaceSanitize.ts` | `getDefaultWorkspaceData` + `sanitizeWorkspaceData` + 嵌套成员脱敏 |
| `projectSnapshot.ts` | 快照 payload 构建、stable stringify、SHA-256、verify |
| `projectSnapshots.ts` | 服务端创建/读取快照、权限检查、revision/audit |
| `prisma.ts` | `DATABASE_URL` 判断 + Prisma 单例 |
| `auth.ts` | scrypt 密码、admin/member HMAC token、cookie 常量 |
| `notificationDispatcher.ts` | Teams/Slack/Resend/SMTP 发送；事件/摘要管道 |
| `integrationStore.ts` | 集成密钥文件存储、环境变量优先级、掩码状态 |
| `requestSecurity.ts` | 进程内限流、同源校验、客户端 IP |
| `session.ts` | 从 admin/member cookie 解析请求 actor |
| `authz.ts` | 服务端 workspace 变更授权（任务/项目/请求/成员/配置） |
| `workspaceAccess.ts` | viewer 投影、隐藏集合回填、成员隐私字段恢复 |
| `audit.ts` | workspace diff → 审计事件、封顶追加 |

---

## 10. 数据、演示与 i18n

### 10.1 默认种子

`src/data/mockData.ts`（909 行）是**默认启动数据**，不是空库：

- 6 名成员：`Professor 1 / Postdoc 1 / Student 1..3 / Visiting Scholar 1`。
- 7 个项目（`proj-1..proj-7`）、12 个任务（`task-101..601`）、4 个资源。
- 3 条周待办、2 条 1-on-1 请求、8 个 venue、3 套清单模板。
- 项目/任务含具体论文标题、假 Overleaf/GitHub/Zenodo/Zotero URL、2026-10~2027-01 硬编码日期。

`getDefaultWorkspaceData()` 克隆这些常量，补 `allowPeerAcceptance:false`、5 条外联 track、默认通知设置。

### 10.2 CAB Lab 预设

- `src/data/cabLabPreset.ts`（1129 行）：10 名成员（Trey Malone 等）、10 个项目、11 个任务、2 个资源、3 条周待办、3 条请求、2 个 venue、3 套清单模板。
- `CABLab_2026_Import_Pack.json`（73KB）是 version 4 序列化产物。
- **运行时不被 app 引用，仅测试引用**；不会自动加载。默认启动仍是 mockData 泛化数据。

### 10.3 语言

- `src/locales/en.ts` / `zh.ts`：各 256 个扁平键，无嵌套命名空间/插值/复数。
- `en` 是类型源：`export type LocaleTranslations = typeof en`；`zh` 必须同键。
- 使用方只在 `LabFlowContext`：`const t = language === 'zh' ? zh : en`。
- 演示数据的中英转换在 `utils/i18n.ts` 的 `DEMO_ZH_TO_EN` 精确映射，不在 locale 中。

### 10.4 浏览器缓存 key（`CACHE_KEYS`）

`labflow_lang_v3`、`labflow_current_user_v3`、`labflow_stages_v3`、`labflow_tasks_v3`、`labflow_projects_v3`、`labflow_members_v3`、`labflow_venues_v3`、`labflow_resources_v3`、`labflow_resource_movements_v1`、`labflow_literature_items_v1`、`labflow_saved_views_v1:<memberId>`、`labflow_weekly_todos_v3`、`labflow_direct_requests_v3`、`labflow_peer_acceptance_v3`、`labflow_outreach_tracks_v1`、`labflow_checklist_templates_v3`、`labflow_notification_settings_v3`、`labflow_desktop_notify_v1`、`labflow_pending_offline_sync_v3`、`labflow_conflict_backup_v1`。

主题 key 在 `ThemeContext`：`labflow_theme_v3`、`labflow_accent_v3`、`labflow_bg_style_v3`、`labflow_font_size_v3`、`labflow_en_font_v3`、`labflow_zh_font_v3`、`labflow_enable_compute_v3`、`labflow_simple_mode_v1` 等。

---

## 11. 测试地图

浏览器端到端：`e2e/invite-registration.spec.ts`（Playwright，`npm run e2e`）。用 `scripts/e2e-server.mjs` 按 Docker 方式启动
standalone 服务器（绑定 `0.0.0.0`、从 `127.0.0.1` 访问），走完一份邀请的完整生命周期：签发 → 预填注册 → 重用被拒 →
连续输错锁定 → 管理员解锁 → 退出后浏览器不留数据。去掉同源修复后它会在第一步失败。

21 个文件，本机 `npm test -- --run` 实跑 **121 个测试全绿**（静态 `expect(` 计数 657；`lintPolicy.test.ts` 的 fixture 字符串会让 `it(` 正则略偏高）。全部 `environment: 'node'`。只有 9 个涉及 store/API 的文件设置临时目录或不连真实 Postgres；纯函数测试不碰 store。

| 文件 | 覆盖 |
| :--- | :--- |
| `aiDocumentParser.test.ts` | JSON 围栏/尾逗号/中英样例/坏 JSON 错误 |
| `apiLabflowRoute.test.ts` | GET 种子、PUT 落盘、409、requireAdmin 403、错误分类 |
| `authAndStore.test.ts` | scrypt、HMAC token（含 admin epoch）、revision 冲突、改密/登出吊销 |
| `date.test.ts` | 减天数、格式化、倒计时、会议纪要 |
| `newFeatures.test.ts` | 字体预设、分类/词云、周待办同步、逻辑树、交接、CAB 预设 |
| `notifications.test.ts` | SSRF、Teams/Slack 卡片、设置夹取、digest 隐私、legacy role 不作为 PI 收件人、桌面通知 |
| `rbac.test.ts` | 角色派生、可见性、编辑/删除/ACCEPTED、SYS_ADMIN 层级 |
| `semesterLineage.test.ts` | 学期解析/排序、继承清洗、列/边/聚焦子图 |
| `simplificationAndRequests.test.ts` | SHA-256/PIN、workCategory、请求可见性、视图偏好、i18n |
| `taskOperations.test.ts` | 重排、隐藏任务、ACCEPTED 语义、单成员 Reverse DDL |
| `templates.test.ts` | 模板清洗、多行解析、注入去重、中英切换 |
| `themeFonts.test.ts` | 字体栈、CSS 注入清洗、accent 变量 |
| `tourPosition.test.ts` | coachmark 定位/翻转/夹取 |
| `p0Security.test.ts` | 公开投影、PIN 脱敏、无 PIN 账户禁用自助认领、重复/空白/嵌套 id 拒绝、自改 role 拒绝、服务端 authz、revision 前置、审计、会话吊销、密钥轮换 |
| `resourceMovements.test.ts` | 账本清洗/追加、合法 claim/release、改名 holder 攻击、超范围 hours、伪造 actor/ADJUST/编辑删除 |
| `lintPolicy.test.ts` | 策略 lint fixture 自测（含空鉴权/否定空守卫/不可达断言/客户端服务端边界） |
| `ical.test.ts` | ICS 转义/折行/UID 去重/非法日期 |
| `universalV2Features.test.ts` | venue/assets/outreach/重名/workload/持久化往返 |

**未直接覆盖**：`/api/health`、`/api/notifications/digest`、`/api/auth/admin` 的 route handler；多实例并发写；真实 Postgres 往返；浏览器端 E2E。

---

## 12. 部署与运行

| 方式 | 命令/文件 | 说明 |
| :--- | :--- | :--- |
| 本地开发 | `npm run dev` | 3000 端口；默认本地 JSON |
| 局域网 | `npm run dev:lan` / `start:lan` | 绑定 `0.0.0.0` |
| Windows 快捷 | `Start-LabFlow.bat` / `.ps1` | 检查 Node，必要时 `npm install`，打开浏览器 |
| Docker 本地构建 | `docker compose up -d --build` | app + postgres:16-alpine + named volumes |
| Docker GHCR | `docker compose -f docker-compose.ghcr.yml up -d` | 拉 `ghcr.io/sh1dakayn/...:latest` + Watchtower |
| Linux 更新 | `./update.sh` | git pull/bundle、npm ci、db push、build、next start、健康检查 |
| Windows→Ubuntu | `deploy-ubuntu.ps1` | git bundle + scp + 远端 update.sh |
| Serverless | Vercel/Railway + `DATABASE_URL` | 不能写本地 FS；必须 Postgres |

Dockerfile 要点：`node:20-alpine`；`npm ci`；builder 跑 `prisma generate` + `npm run build`；runner 只拷 standalone/static/public/prisma/Prisma client；`USER nextjs`；启动时若有 `DATABASE_URL` 先 `prisma db push`。

**部署安全默认值（已加固）**：

- `docker-compose.yml` / `docker-compose.ghcr.yml` 用 `${POSTGRES_PASSWORD:?}`、`${LABFLOW_SESSION_SECRET:?}`、`${LABFLOW_DEFAULT_ADMIN_PASSWORD:?}`，缺变量直接拒绝启动。
- 生产未设 `LABFLOW_SESSION_SECRET` 会抛错；未设管理员密码会生成随机密码并打印一次（dev 才回退 `admin888`）。
- 持久化的 `sessionSecret` 是签名权威源；改管理员密码会轮换它，旧 admin/member token 立即失效。
- `.env.example` 全部注释，不会自动生成强密码；生产仍需限制 3000/5432 暴露面并定期备份。

---

## 13. 已知陷阱（按严重度）

| 级别 | 陷阱 | 证据/影响 |
| :--- | :--- | :--- |
| 高 | Postgres 全量删表重建 + 读事务缺失 | 保存期间其他读可能看到中间态；大工作区性能差；多实例仅 revision 乐观检查 |
| 高 | 整库快照架构 | 没有 per-resource REST/PATCH；409 合并是客户端整库合并，冲突提示粒度粗 |
| 中 | 资源 ledger 仍是整库数组 | 普通成员只能 claim IDLE/自己的 RESERVED、release 自己持有；hours 0-720、movement hoursDelta 必须匹配；事件与资源更新不是原子事务；5000 条上限 |
| 中 | 通知事件内容仍由客户端提供 | 非 `test` 事件可被任意成员伪造标题/内容（appUrl 已白名单）；无投递记录 |
| 中 | Prisma `Blocker` 表是死模型 | 卡点历史不持久化，只有当前状态 |
| 中 | 新字段容易在 store 映射中丢失 | 本地 JSON 直通，Postgres 需要显式列/JSON 映射 |
| 中 | `sanitizeWorkspaceData` 不是逐字段默认值 | `tasks` 用 `{...task}`、`members` 原样透传；部分 PUT 可能留下 `undefined` |
| 中 | Postgres 读映射有损 | `deadline:null` → 今天；`projectId:null` → `proj-general`；重复邮箱写入时改名 |
| 中 | 审计是可变 JSON 数组 | 上限 5000，无 hash chain/不可变性；登录失败/403/429 不记录 |
| 中 | `updateTask` 改到 ACCEPTED 不保证 progress=100 | 只有 `moveTaskToStage` 设置 100；两套编辑面行为不一致 |
| 中 | 默认种子是演示数据 | 首次部署即有 7 项目/12 任务/6 成员；不是空库 |
| 中 | 集成密钥明文落盘 | `labflow-integrations.json` 权限依赖文件系统 |
| 中 | 通知无重试/队列/投递记录 | 部分通道失败只能从响应看；Resend 失败不降级 SMTP |
| 中 | `validateWebhookUrl` 不做 DNS 解析 | 私有 IP 字面量被拦，但 DNS rebinding/重定向余量存在 |
| 低 | `importDataBackup` 无版本/大小校验 | 任意 JSON 可导入；需确认不含 PIN 哈希 |
| 低 | 通知 config GET 有明文元数据 | `mailFrom`/`digestEmailTo`/`appBaseUrl` 明文返回（密钥仍掩码） |
| 低 | `storageMode 'browser-local'` 从不返回 | 类型与实现不一致 |
| 低 | 日期 UTC/本地混用 | 负时区可能差 1 天 |
| 低 | `weeklyDigest` 缺字段输出 `undefined`/0 | 任务无 venue/progress 时 |
| 低 | keepalive 大小判断用 UTF-16 code units | 中文/emoji 多时实际字节超过 60KB |
| 低 | 两套编辑面/两套 DnD | 字段/行为漂移 |
| 低 | 死入口组件 | MemberManager/StageSettings 孤儿；MemberRegister 挂载但不可达 |
| 法务 | README 写 MIT，LICENSE 是 AGPL-3.0 | 分发/商用前必须统一 |

---

## 14. 改动配方

### 14.1 新增一个任务字段

1. `src/types/index.ts` 加字段（可选字段优先，避免旧数据崩溃）。
2. `src/lib/workspaceSanitize.ts` 的 `sanitizeWorkspaceData` 加清洗/默认值。
3. `writePostgresRecord` 加列或 JSON 映射；`readPostgresRecord` 加反向映射。
4. 若加列：`prisma/schema.prisma` + `npx prisma db push`（生产先备份）。
5. `LabFlowContext` 的 `serializeWorkspace` / hydrate 缓存 / action 更新。
6. `KanbanCardInlineEditor` 与 `TaskDetailDrawer` 双改；需要时加 Gantt/矩阵展示。
7. 加 round-trip 测试：local JSON 保存→读回；Postgres 映射单测（若有）。
8. 备份导出/导入 `exportDataBackup` / `importDataBackup` 同步字段。

### 14.2 新增一个视图

1. `ViewMode` 加值；`ALL_VIEW_MODES` / `VIEW_META` / `DEFAULT_STUDENT_VIEWS` 评估。
2. `UIContext` 的 `viewMode` 类型自动跟随；必要时加筛选状态。
3. `MainApp.tsx` switch 加分支。
4. `Header.tsx` 导航/More 菜单加入口；`FeatureGuideModal` 路线图可选。
5. 新组件用 `useLabFlow()` 取数；避免直接 `useLabUI/useLabTheme`（组件层当前零直接使用，但 `LabFlowContext` 内部会调用它们）。
6. `en.ts` / `zh.ts` 加 256 键之外的翻译；`LocaleTranslations` 会自动约束。
7. 加 Vitest（纯函数优先）或手工验收；更新 `OnboardingTour` 锚点（如需）。

### 14.3 新增一个 API route

1. `src/app/api/<name>/route.ts`，`export const dynamic = 'force-dynamic'`。
2. 明确鉴权：公开 / admin cookie / CRON secret；不要默认沿用“客户端会传 requireAdmin”。
3. 通过 `lib/store.ts` 读写，不要在 route 里直接 `fs`/Prisma。
4. 错误分类：只读 FS / DB 不可达 → 503；校验 → 400；权限 → 403。
5. 加 route 级测试（直接调用 GET/PUT handler，mock store 或临时 data dir）。
6. 更新 `docs/ARCHITECTURE_MAP.md` 的 API 矩阵。

### 14.4 新增一个持久化配置

1. 优先放 `WorkspaceConfig` 的 JSON 列（周待办/请求/模板/通知设置模式）。
2. `LabWorkspaceData` 加可选字段。
3. `sanitize*` 纯函数 + 默认值。
4. `writePostgresRecord` / `readPostgresRecord` 的 JSON 列映射。
5. `serializeWorkspace` 加入；`BackupTab` 导出/导入加入。
6. 测试：undefined/空数组/非法值/旧备份。

---

## 15. Graphify 索引

| 产物 | 用途 |
| :--- | :--- |
| `graphify-out/graph.json` | `query/path/explain/affected` 的数据源（规模见 `GRAPH_REPORT.md`） |
| `graphify-out/GRAPH_REPORT.md` | 社区、god nodes、知识缺口、建议问题 |
| `graphify-out/wiki/index.md` | 按社区的文章索引 |
| `graphify-out/graph.html` | 交互式图（浏览器） |
| `graphify-out/*-callflow.html` | 按 `docs/graphify/sections.json` 分区的 Mermaid 调用图 |
| `graphify-out/GRAPH_TREE.html` | 文件/符号可折叠树 |
| `docs/graphify/sections.json` | callflow 分区，**按路径**声明；社区名由成员文件自动生成，不人工维护 |

用之前先 `npm run agent-map:check`；过期就 `npm run agent-map`。命令与限制见 `docs/GRAPHIFY_AGENT_GUIDE.md`。

---

## 16. 一页速查

```text
入口            src/app/page.tsx → LabFlowProvider → MainApp
状态中心        src/context/LabFlowContext.tsx
权威类型        src/types/index.ts: LabWorkspaceData
服务端存储      src/lib/store.ts（门面）→ storeCore/storeAuth/workspaceSanitize
Prisma 映射     src/lib/storeCore.ts + prisma/schema.prisma
API             src/app/api/{labflow,auth/admin,auth/member,auth/member/lock,auth/register,auth/invite(s),audit,calendar,health,notifications/*}
领域纯函数      src/utils/*（rbac/taskOperations/weeklyTodos/...）
默认种子        src/data/mockData.ts（不是空库）
CAB 预设        src/data/cabLabPreset.ts（仅测试引用）
UI 组合根       src/components/MainApp.tsx
最大风险文件    ArchitectureCloudView.tsx (2372) / WeeklyTodosView.tsx (1289)
最该先修       resources claim 端点 + Postgres 读事务/增量写 + 审计不可变链
```

---

## 17. 维护本文

文件数变化后，用以下命令复核本文统计：

```powershell
(Get-ChildItem src\components -Recurse -Filter *.tsx).Count
(Get-ChildItem src\utils -Filter *.ts).Count
(Get-ChildItem src\lib -Filter *.ts).Count
(Get-ChildItem src\app\api -Recurse -Filter route.ts).Count
(Get-ChildItem src\__tests__ -Filter *.test.ts).Count
```

测试断言数：

```powershell
$files=Get-ChildItem src\__tests__ -Filter *.test.ts
$it=0;$desc=0;$exp=0
foreach($f in $files){
  $c=Get-Content $f.FullName -Raw
  $it+=([regex]::Matches($c,'\bit\(')).Count
  $desc+=([regex]::Matches($c,'\bdescribe\(')).Count
  $exp+=([regex]::Matches($c,'\bexpect\(')).Count
}
"files=$($files.Count) describe=$desc it=$it expect=$exp"
```

图谱统计与产物：

```bash
npm run agent-map
head -12 graphify-out/GRAPH_REPORT.md
```

引用代码一律写 `path#Symbol`，不写行号；`npm run lint` 的 `doc-*-reference` 规则会校验路径存在、符号确实在该文件声明。

---

*本文由人工测绘 + `graphify` AST 图谱 + 只读探索子代理交叉核对生成。文中目录/测试数字是某次快照的静态统计，会过时；以第 17 节命令的实时输出为准。*
