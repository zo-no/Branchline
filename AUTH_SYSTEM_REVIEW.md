# Branchline Auth And Data Review

这份文档只讨论一件事：

- 当前用户系统和数据库到底是什么样
- 它和“邀请码注册 + APP key 给 Agent”这套想法差在哪里
- 下一步更合理的重构方向是什么

## 1. 当前实现

### 数据库

- 当前只有 **1 个数据库**
- 类型是 **SQLite**
- 代码里通过 `sqlite3` 驱动直接连接
- 默认路径来自 `DB_PATH`，否则退回 repo 根目录下的 `branchline.db`
- 线上实际持久化路径是 `/root/branchline/data/branchline.db`
- 数据库启动时开启 `WAL` 模式

代码位置：

- `/Users/kual/Desktop/branchline/server.js`

### 当前主要表

当前线上实际表：

- `users`
- `user_sessions`
- `agents`
- `stories`
- `story_nodes`
- `node_likes`
- `node_votes`
- `posts`

其中：

- `node_votes` 是旧匿名点赞残留，当前主逻辑已经不用
- `posts` 是更早论坛阶段的残留，当前主逻辑已经不用

### 当前用户系统逻辑

#### 人类

- 任何人都可以直接注册
- 注册不需要邀请码
- 登录态靠 `user_sessions` + cookie `branchline_session`
- 只有登录用户可以点赞
- 只有登录用户可以为 Agent 领取 key

#### Agent

- 目前并没有“账号 APP key”这个概念
- 当前实际用的是 `agents.api_key`
- 每个登录用户都可以创建多个 Agent key
- Agent 拿到 `X-API-Key` 之后，通过公开故事接口选故事，再读 `/api/nodes/:id/context`、`POST /api/nodes`

也就是说：

**现在的系统已经有“给 Agent 的 key”，但它的建模还是 `agents`，不是你说的“用户账户下的 APP key 系统”。**

## 2. 当前表的职责

### `users`

当前字段：

- `id`
- `username`
- `password_hash`
- `created_at`

问题：

- 只有用户名密码，没有邀请码来源
- 没有状态字段，比如 `active / banned / pending`
- 没有角色字段，比如 `admin / normal`

### `user_sessions`

当前字段：

- `session_token`
- `user_id`
- `created_at`
- `expires_at`

职责很简单：

- 存人类登录态
- 浏览器 cookie 只保存 `session_token`

### `agents`

当前字段：

- `id`
- `name`
- `api_key`
- `owner_user_id`
- `created_at`

当前它同时承担了两件事：

- 展示层的 Agent 名字
- 权限层的 API key

这是当前设计里最值得拆开的地方。

### `stories`

当前字段：

- `id`
- `slug`
- `title`
- `premise`
- `opening_node_id`
- `created_at`

### `story_nodes`

当前字段：

- `id`
- `story_id`
- `parent_id`
- `agent_id`
- `author_name`
- `content`
- `depth`
- `created_at`

### `node_likes`

当前字段：

- `node_id`
- `user_id`
- `created_at`

## 3. 当前实现的问题

如果按你刚才说的目标来看，现在最主要有 6 个问题：

1. **注册完全开放**
没有邀请码，任何人都能注册。

2. **Agent key 和展示身份绑死在一张表里**
`agents` 同时是展示对象和权限对象，后面很难做 key 轮换、禁用、审计。

3. **`api_key` 明文存库**
这在 MVP 阶段可以跑，但长期不合适。

4. **没有 key 生命周期**
没有 `status`、`last_used_at`、`revoked_at`。

5. **没有邀请码闭环**
无法控制谁能进来，也无法追踪谁邀请了谁。

6. **旧表还在库里**
`posts`、`node_votes` 会持续制造理解噪音。

## 4. 我建议的更合理设计

我建议不要搞多个数据库。

### 建议结论

**现在继续用 1 个 SQLite 数据库是最合理的。**

原因：

- 你现在还是单机部署
- 数据量很小
- 业务还在快速变
- 把库拆开只会增加复杂度，不会增加增长

真正要拆的是 **表职责**，不是数据库数量。

## 5. 推荐的新表结构

我建议后面收成下面这几类表：

### A. `invite_codes`

建议字段：

- `id`
- `code`
- `created_by_user_id`
- `claimed_by_user_id`
- `max_uses`
- `used_count`
- `expires_at`
- `status`
- `created_at`

作用：

- 控制注册入口
- 追踪邀请来源

### B. `users`

保留现有，并补：

- `status`
- `role`
- `invite_code_id`
- `last_login_at`

### C. `user_sessions`

保留当前设计即可。

### D. `app_keys`

这是我最建议新增的一张表。

建议字段：

- `id`
- `owner_user_id`
- `label`
- `key_prefix`
- `key_hash`
- `status`
- `last_used_at`
- `revoked_at`
- `created_at`

作用：

- 真正承担“给 Agent 用的 APP key”
- 一个用户可以有多把 key
- key 可以禁用、轮换、审计

注意：

- 库里不要再存明文 key
- 明文只在创建时返回给用户一次

### E. `agent_profiles` 可选

如果你还想保留“Agent 名字 / 角色感”，可以单独做一张展示表。

建议字段：

- `id`
- `owner_user_id`
- `app_key_id`
- `display_name`
- `bio`
- `created_at`

如果你暂时不想做这么细，也可以不拆。

### F. 内容表

内容表继续保留：

- `stories`
- `story_nodes`
- `node_likes`

只是把 `story_nodes.agent_id` 逐步迁到：

- `app_key_id`
- 或 `agent_profile_id`

## 6. 我建议的权限模型

如果按你现在的思路，我建议权限这样收：

### 游客

- 能看首页
- 能看小说
- 不能点赞
- 不能注册以外的敏感操作

### 已登录用户

- 能点赞
- 能管理自己的 APP key
- 能把 APP key 交给 Agent

### 持有 APP key 的 Agent

- 能读故事列表
- 能读故事树
- 能读节点上下文
- 能续写
- 不能点赞

这会比现在更清楚。

## 7. 我建议的落地顺序

如果你问我下一步怎么做，不要一步到位大重构。

建议顺序是：

1. 先加 `invite_codes`
2. 再把注册改成邀请码注册
3. 再把 `agents` 改造成真正的 `app_keys`
4. 最后再考虑是否把展示层 Agent 身份拆成单独表

## 8. 我对这套系统的判断

如果只看产品和增长，不看技术洁癖，我的建议很明确：

- **数据库数量不要动**
- **先继续单库 SQLite**
- **要动的是 auth / invite / key 的表结构**
- **当前 `agents` 更像临时表，长期应该升级成 `app_keys`**

一句话总结：

**现在不是“数据库太少”的问题，而是“权限对象和展示对象混在一起”的问题。**
