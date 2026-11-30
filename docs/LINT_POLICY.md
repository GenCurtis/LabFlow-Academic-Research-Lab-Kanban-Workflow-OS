# Policy Lint

> 目标：把“人类 review 时反复纠正的同类错误”变成会失败的机器检查，而不是继续写更长的 AGENTS.md。
> 入口：`npm run lint` = ESLint + `scripts/lint-policy.mjs`。
> 自测：`src/__tests__/lintPolicy.test.ts` 用临时仓库 fixture 证明每条规则真的会失败。

## 1. 分层原则（pstack）

从强到弱：

1. **架构/类型让错误写不出来**：服务端模块只在服务端导入；状态只有一个所有者；非法状态用类型排除。
2. **Lint/CI 让错误合不进来**：本文件的规则；错误信息必须直接说出正确做法。
3. **测试证明行为**：`p0Security`、`lintPolicy` 等；测试必须在还原修复后失败。
4. **文档只写判断题**：能结构化的规则不写进 AGENTS.md。

## 2. 规则表

| Rule | 检查 | 为什么 | 自证 fixture |
| :--- | :--- | :--- | :--- |
| `client-server-boundary` | `'use client'`/`components`/`context`/`utils`/`data` 不得导入 `@/lib/store|storeCore|storeAuth|workspaceSanitize|prisma|auth|authz|session|audit|workspaceAccess|requestSecurity|projectSnapshot|projectSnapshots`、`@/app/api/*`、`fs`、`crypto`、`@prisma/client`；支持相对路径、动态 `import()`、`require()` | 防止 Node 内置模块/密钥进入浏览器 bundle | `Leak.tsx`、`RelativeLeak.tsx`、`DynamicLeak.ts`、`StoreCoreLeak.tsx` |
| `client-process-env` | 客户端安全代码不得引用 `process`（`process.env.NODE_ENV` 例外；含 `globalThis['process'].env` 与 `process['env']`） | 防止把服务端 secret 打包进客户端 | `Env.ts`、`EnvBracket.ts` |
| `hardcoded-admin-password` | 客户端/组件不得出现开发回退密码 `admin888` | 防止生产 UI 继续提示默认弱密码 | `Admin.ts` |
| `no-eval` / `no-new-function` / `no-string-timer` | 禁止 `eval`（含 `(0, eval)`）、`new Function`（含 `globalThis['Function']`）、字符串 `setTimeout/setInterval` | 代码注入/难以审计 | `Forbidden.ts` |
| `no-console-log` | 禁止 `console.log`（含 `console['log']`）；允许 `warn/error` | 生产日志应结构化 | `Forbidden.ts` |
| `no-dangerous-html` | 禁止 `dangerouslySetInnerHTML`，包括对象属性形式 | XSS 面 | 文本扫描 |
| `api-mutation-auth` | 每个 `POST/PUT/PATCH/DELETE` 必须**赋值**认证 helper 的返回值；支持 import alias；嵌套未调用 callback 不算 | 防止新增无鉴权 mutation | `thing/route.ts`、`alias/route.ts`、`callback/route.ts` |
| `api-auth-result-unchecked` | 赋值的认证结果必须在 `if` 条件中读取结果属性，且该 `if` 的 then/else 分支必须以 `return`/`throw` 终止；`getMemberBySession`/`isAdminSessionValid` 这类 nullable/boolean helper 允许直接真假判断；`if (actor) {}`、`if (actor.member) {}`、`if (!actor.member) { console.warn() }`、`if (actor.member === undefined) {}` 都不算；`if (!actor.member) return 401` / `if (actor.member) { return 401 }` 合法 | 防止“调用了但没判断”或空 if 的假鉴权 | `unchecked/route.ts`、`empty-auth/route.ts`、`property-auth/route.ts`、`negated-empty/route.ts`、`compare-empty/route.ts` |
| `required-guard-call` | `labflow PUT` 必须调 `authorizeWorkspaceMutation`；`saveWorkspaceData` 必须调 `preserveMemberPins` + `sanitizeWorkspaceData`；digest 必须调 `authorizeDigestTrigger`；config GET 必须调 `isAdminSessionValid` | 把已发生的 Critical（PIN 覆盖、无 authz、secret 读取）钉死 | fixture 中缺调用的 route/store |
| `required-guard-pattern` | audit GET 必须使用 `actor.isAdmin` | 防止审计日志被普通成员读取 | fixture audit route |
| `test-focus-or-skip` | 禁止 `it.only`/`it.skip`/`describe.only`/`describe.skip` | 跳过/聚焦会隐藏回归 | `bad.test.ts` |
| `test-without-assertion` | 每个 `it` 至少有一个 `expect` | 空测试永远绿 | `bad.test.ts` |
| `test-assertion-only-in-callback` | 至少一个 `expect` 在测试函数体顶层，不能只在未执行的嵌套 callback 里 | 防止 `const unused = () => expect(1).toBe(1)` | `bad.test.ts` |
| `tautological-assertion` | 禁止 `expect(true).toBe(true)`、`expect(1).toEqual(1)`、`expect(true).toBeTruthy()` 等恒真断言 | 让测试看起来有断言但永不失败 | `bad.test.ts` |
| `unreachable-assertion` | 禁止 `if (false)`/`while (false)` 分支里的 `expect` | 断言永远不会执行 | `bad.test.ts` |
| `weak-only-assertion` | 一个测试的全部断言不能都是 `toBeDefined`/`toBeTruthy`/`not.toBeNull` 等存在性检查 | 存在性检查无法证明行为 | `bad.test.ts` |
| `file-size-ratchet` | 新文件 ≤1000 行；已超限文件只允许基线 +50 行 | 防止单文件继续膨胀 | `Big.ts` |
| `file-byte-ratchet` | 新文件 ≤150KB；已超限文件只允许基线 +10% | 防止用压缩/单行绕过行数限制 | `Minified.ts` |
| `expired-allowlist` | 公开 mutation 例外必须有 `expires`，过期即失败 | 例外不会永久化 | `scripts/lint-allowlist.json` |
| `doc-line-reference` | 所有 Markdown 与 `src/`、`scripts/` 的代码注释里，不得用行号指代代码：`文件:行`、`#L行`、`L起-L止`、`(:行)`、`第 N 行`、`line N` | 行号在上方任何一次编辑后就漂移，且没有任何东西会发现；agent 照着旧行号读会读错代码 | `colon.md`、`anchor.md`、`range.md`、`paren.md`、`zh.md`；注释 fixture |
| `doc-symbol-reference` | `path#Symbol` 中的文件必须存在，且该文件（按 TS AST）**声明**了 Symbol；只是 import/调用不算 | 让引用可验证：符号搬家/改名时引用立即失败，并逼着引用指向定义处而不是转发门面 | `missing-symbol.md`、`mention-only.md`、`missing-file.md` |
| `doc-path-reference` | 文档里写出的 `src/`、`scripts/`、`prisma/`、`docs/`、`public/`、`.github/` 下的文件路径必须存在 | 删除/搬家文件后，文档不能继续指向不存在的位置 | `missing-file.md` |

### 2.1 怎么引用代码

- 指向具体代码：`src/lib/storeCore.ts#saveWorkspaceData`（文件 + 该文件里声明的符号）。函数内部的局部常量也算声明，
  例如 `src/context/LabFlowContext.tsx#hydrate`。
- 指向整个文件：直接写路径 `src/lib/authz.ts`。
- 需要更细的位置：写清“`saveWorkspaceData` 里写入前的 revision 检查”这类语义描述，而不是行号。
- 门面文件（如 `src/lib/store.ts` 只做 `export *`）不声明符号，引用要指向真正定义它的文件。

## 3. 例外规则

- API 公开 mutation：`scripts/lint-allowlist.json`，必须写 `file`、`exportName`、`reason`、`expires`（YYYY-MM-DD）。
- 文件大小：`scripts/lint-baseline.json` 只为已有超限文件记录基线；新文件不进入基线。基线更新必须在 PR 说明“为什么不拆”。
- 不要在源码里用注释压掉规则；规则本身没有 `eslint-disable` 通道。
- 需要新的合法模式时，先加 fixture（证明当前会误报），再改规则，再跑 `npm run lint` + `npm test`。

## 4. 红队已攻击的绕过面

- import alias：`import { getRequestActor as auth }` → 解析别名后仍要求赋值 + `if` 检查。
- 认证调用放进未执行 callback → 只收集路由函数本体的调用，不算。
- 认证结果赋值但不判断 → `api-auth-result-unchecked`。
- 相对路径/动态 import 服务端模块 → 路径归一化后拦截。
- `(0, eval)`、`globalThis['Function']`、`console['log']` → callee 递归匹配。
- `globalThis.process.env`、`globalThis['process'].env`、`process['env']` → 进程引用检查。
- 只做 `if (actor) {}`、`if (actor.member) {}`、`if (!actor.member) { console.warn() }`、`if (actor.member === undefined) {}` 的空鉴权 → 非 nullable helper 的分支必须以 `return`/`throw` 终止。
- `if (false) expect(...)` 的不可达断言 → `unreachable-assertion`。
- 客户端导入 `@/lib/storeCore` 绕过门面 → 内部模块列入 server-only 列表。
- 用单行 160KB 文件绕过行数 → byte ratchet。
- 用空 `it`/恒真 `expect`/`.only` 通过测试 → 测试质量规则。
- 在测试文件字符串里写 `'use client'` 诱导误判 → 只认 AST 顶层 directive。

## 5. 已知边界（仍需 review）

- `api-auth-result-unchecked` 只证明条件读取了结果属性且分支以 `return`/`throw` 终止，不证明权限分支写对；权限等级仍靠 authz + 测试。
- nullable helper 白名单是硬编码；新增返回 `T | null` 的认证 helper 时要同步加入 `NULLABLE_AUTH_CALLS`，否则会误报。
- `unreachable-assertion` 只识别字面量 `false`/`0` 条件，不识别常量折叠或环境变量导致的不可达。
- `Reflect.construct(Function, ...)` 等间接构造未覆盖；ESLint `no-new-func` + review 兜底。
- `admin888` 通过字符串拼接构造不会被发现；当前靠禁止客户端出现该字面量 + API 层弱密码拒绝。
- `doc-line-reference` 是模式匹配：像 “第三行” 这样不含数字的写法、或把行号写进图片/表格截图都抓不到；
  代码里的字符串（非注释）不检查。
- `doc-symbol-reference` 只校验“该文件声明了这个名字”，不区分同名的局部变量与导出函数。
- `doc-path-reference` 只校验带扩展名的文件路径；目录路径和不带仓库前缀的短路径（如 `utils/rbac.ts`）不校验，
  建议写完整路径以获得校验。
- 文件大小基线是“防增长”，不是“拆分完成”；超限文件仍需后续拆模块。
