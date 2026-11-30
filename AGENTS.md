# AGENTS.md — LabFlow 仓库导航

本文件是 AI agent 进入本仓库的最短路径。详细测绘见 `docs/ARCHITECTURE_MAP.md`，
代码图谱用法见 `docs/GRAPHIFY_AGENT_GUIDE.md`，同类方案对比见 `docs/COMPETITIVE_LANDSCAPE.md`。

## 先读什么

1. `docs/ARCHITECTURE_MAP.md`：系统边界、数据流、领域模型、文件地图、改动配方、已知陷阱。
2. `docs/SECURITY_P0.md`：P0 安全模型、已实现控制、验证记录与残留风险。
3. `docs/P1_P2_STATUS.md`：P1/P2 模块状态、入口、剩余项与结构性约束。
4. 用代码图谱前先 `npm run agent-map:check`：过期图谱会把你带到已搬走的文件；不新鲜就 `npm run agent-map`（数秒）。
5. 只改一个功能时，用 `graphify explain "Symbol"` / `graphify affected "Type"` 看调用方与引用方；
   已知名字直接 grep。用法与边界见 `docs/GRAPHIFY_AGENT_GUIDE.md`。

## 本仓库的五个硬事实

1. **单一状态中心**：`src/context/LabFlowContext.tsx`（约 4k 行）持有整个工作区；
   `LabWorkspaceData`（`src/types/index.ts`）是唯一权威数据形状。
2. **整库快照同步**：任何领域状态变化都会在 250ms 防抖后 `PUT /api/labflow` 整份工作区；
   请求必须带成员/管理员会话、完整快照与正的 `expectedRevision`；409 时客户端做 base/local/server
   三方合并并重试，冲突保留本地。离线 pending 只备份本地、服务器快照优先。
3. **两套持久化**：默认 `.data/labflow-state.json`；设置 `DATABASE_URL` 后走 Prisma/Postgres。
   Postgres 写入是“事务内清空业务表再全量重建”，不是增量更新；审计日志存在 `WorkspaceConfig.auditLog` JSON。
   `store.ts` 是稳定门面，持久化在 `storeCore.ts`，会话/PIN 在 `storeAuth.ts`，边界清洗在 `workspaceSanitize.ts`。
4. **权限在服务端收口**：`GET /api/labflow` 按 viewer 投影（匿名只看成员目录），`PUT` 调
   `authorizeWorkspaceMutation`；成员 PIN 在服务端校验并签发 HttpOnly `labflow_member_session`，
   响应不含 PIN 哈希（包括任务里嵌套的 leadAuthor/pi）；`PUT` 永不接受成员 PIN 哈希或
   客户端写入的 `sessionVersion`。注册仅限邀请（`src/lib/memberInvites.ts`），登录有连续失败锁定
   （`src/lib/loginGuard.ts`）；两者状态在服务端专属的 `src/lib/securityStore.ts`，不进工作区快照。
   RBAC 仍是单工作区角色规则，不是多租户。
5. **Prisma schema 不是权威模型**：它只是 `LabWorkspaceData` 的关系型投影；
   `Blocker` 表当前从未写入，周待办/请求/模板/通知设置/审计存在 `WorkspaceConfig` 的 JSON 列。

## 改动纪律

- 新增持久化字段必须同时改：TS 类型 → 清洗器 → store 的 Postgres 写/读映射（或 JSON 列）
  → `LabFlowContext` 的 hydrate/serialize → UI → 测试。漏一处就会在保存/重启后静默丢失。
- `KanbanCardInlineEditor` 与 `TaskDetailDrawer` 是两套并行编辑面；改字段/校验要双改。
- 新增视图要改：`ViewMode` → `UIContext` → `MainApp` 的 switch → `Header` 导航 → 组件 → 翻译。
- 破坏性操作（清空、重置、改密码）必须先确认；已有 `requireAdminAuth` 模式可复用。
- 不要把服务端专属模块（`fs`、`prisma`）导入客户端组件。
- 在文档或代码注释里指代代码时写 `path#Symbol`（如 `src/lib/storeCore.ts#saveWorkspaceData`），
  **不要写行号**（`文件:行`、`#L…`、“第 N 行”都会被 lint 拒绝）。lint 会检查路径存在、符号确实在该文件声明，
  所以符号搬家后引用会直接报错而不是悄悄失效。

## 验证

依赖安装后运行：

```bash
npm test
npx tsc --noEmit
npm run lint
npm run build
```

四项都应通过后再交付。CI（`.github/workflows/docker.yml`）以 Node 20 跑 test/tsc/lint，并在 Ubuntu 上跑
Playwright Chromium 端到端测试（`e2e` 任务）；两者都通过才会构建并推送 Docker 镜像。

改了登录、注册、权限、同步或部署相关代码时，再跑浏览器端到端测试（Playwright，约 15 秒，不消耗模型 token）：

```bash
npm run e2e            # next build + playwright test
npm run e2e:nobuild    # 已构建时直接跑
```

## 驱动真实应用（给 agent）

完整步骤与命令表见 `.claude/skills/run-labflow/SKILL.md`（Claude Code 中为 `/run-labflow`）。
无头驱动：`node .claude/skills/run-labflow/driver.mjs`，每行一条命令（`admin`、`invite`、`person`、`register`、`ss` …）。

- 启动：`npm run build` 后 `npm run e2e:server`。它按 Docker 的方式跑 standalone 服务器（绑定 `0.0.0.0:3210`），
  复制静态资源，每次用全新的临时数据目录与本地文件存储，并清掉邮件/Webhook 凭据，测试不会真的发信。
  管理员：在登录页选 PI 账号（`member-pi`），密码 `E2e-Admin-Pass-2026`（`E2E_ADMIN_PASSWORD` 可改）。
- **从 `127.0.0.1` 访问，不要只用绑定地址**：服务端按浏览器实际使用的 Host 判断同源，用别的地址访问才能测到这一点。
  两个不同主机名（`127.0.0.1` 与 `127.0.0.2`）各有一套 cookie，可以在同一个浏览器里扮演两个人。
- 新手指引会在首次登录约 0.5 秒后弹出并挡住页面。Playwright 测试已在 `e2e/fixtures.ts` 里默认跳过；
  在真实浏览器里（Browse），登录前先执行下面这段，**每次 goto/reload 之后都要重新执行**：

  ```js
  await page.evaluate(() => {
    localStorage.setItem('labflow_onboarding_tour_seen_v1', '1'); // 跳过新手指引
    if (!document.querySelector('meta[name="darkreader-lock"]')) {  // 让 Dark Reader 停用本页
      const meta = document.createElement('meta');
      meta.name = 'darkreader-lock';
      document.head.appendChild(meta);
    }
  });
  ```

  Dark Reader 会改写配色并往 DOM 注入属性，截图和颜色判断都会失真；`darkreader-lock` 是它支持的站点级停用开关，
  运行时插入即生效，刷新后需重新插入。
- 设置面板不是 `role=dialog`；标签页是按钮（如 “Lab Members”“Audit Log”）。用 Browse 时把 snapshot 限定在
  具体区域（`within` + `find`），整页 snapshot 很费 token。

`npm run lint` 除 ESLint 外还运行 `scripts/lint-policy.mjs`（API 鉴权、客户端/服务端边界、
测试有效性、文件大小 ratchet、文档里的代码引用）。规则表与红队绕过面见 `docs/LINT_POLICY.md`；不要用注释压规则，
先加 fixture 再改规则。

## 代码图谱

```bash
npm run agent-map:check   # 新鲜度检查（逐文件内容哈希）；非 0 表示需要刷新
npm run agent-map         # 刷新（AST，无需 API key；需先 uv tool install graphifyy）

graphify query "workspace sync"
graphify path "LabDataProvider" "serializeWorkspace"
graphify explain "serializeWorkspace"
graphify affected "TaskItem" --depth 2
```

`graphify-out/` 是生成物（已 gitignore）。社区名由成员文件自动生成；callflow 分区在
`docs/graphify/sections.json` 里按路径声明。不要手写按社区编号的配置，编号每次重聚类都会变。
图谱默认是 **code-only AST**，没有 LLM 语义边；不要把它当作运行时调用图或安全分析。
