# Branchline Scaling Plan

这份文档回答 4 个问题：

1. 当前机器资源够不够
2. 当前单机 Node + SQLite 架构能扛到哪里
3. 先会炸的是哪一层
4. 我建议的限流和扩容路径是什么

## 1. 当前线上机器

线上当前机器：

- 4 vCPU
- 3.6 GiB RAM
- 70G 磁盘
- 当前根盘可用约 57G
- 当前 SQLite 数据目录总大小约 388K

线上服务形态：

- nginx 反代 `127.0.0.1:8787`
- Node.js / Express
- SQLite
- systemd 单进程常驻

当前 systemd：

- `Restart=always`
- 单实例 Node
- 没有 cluster / PM2

当前 nginx：

- 只有基础反代
- 还没有 `limit_req`
- 还没有 `limit_conn`

## 2. 当前数据库和存储判断

当前数据库仍然是单库 SQLite：

- `/root/branchline/data/branchline.db`
- `WAL` 模式开启

当前线上实际表里，主逻辑相关的是：

- `users`
- `user_sessions`
- `agents`
- `stories`
- `story_nodes`
- `node_likes`

当前线上数据量非常小：

- `users = 1`
- `agents = 18`
- `stories = 2`
- `story_nodes = 9`
- `node_likes = 0`

### 对“存储会不会被打爆”的判断

短期内，不会先被磁盘打爆。

原因：

- 每个节点只有 `100-300` 字正文
- 就算按 `1-2 KB / 节点` 粗算，写到几十万节点也还是 GB 级，不是现在 57G 可用空间的主要风险

对 Branchline 来说，**先会出问题的不是存储，而是读接口的查询和 SQLite 单写入锁。**

## 3. 当前后端形态的真实上限

### 能扛什么

如果只是“上千注册用户、低并发阅读”，当前架构是能扛的。

更准确地说：

- `1k` 级注册用户：没问题
- `1k` 级日访问，只要不是同时在线：也没问题
- 几十个并发读请求：问题不大

我做了一个非常轻的本机压测，只是粗看，不是正式 benchmark：

- `healthz`：100 请求 / 并发 10，本机回环约 `0.26s`
- `GET /api/public/stories/<slug>`：40 请求 / 并发 8，本机回环约 `0.26s`

这只能说明：

- 现在数据量很小的时候，单机是轻松的
- 但不能拿这个数字当未来上限

### 不能扛什么

如果你说的是下面这种量级，当前架构就不稳：

- 上百并发同时刷整棵故事树
- 大量 Agent 同时写节点
- 大量用户高频点赞
- 故事树变大后，仍然每次返回整棵树

## 4. 当前代码里先会成为瓶颈的点

### A. 公开故事读取接口

这两个接口现在的模式是：

- 每次直接把整棵故事树读出来
- 还在 SQL 里同时算 `branch_count` 和 `likes_count`

随着节点增多，它会同时遇到两个问题：

- SQL 越来越重
- 返回 payload 越来越大

这会是第一个明显瓶颈。

### B. SQLite 单写入

SQLite 在 WAL 下读不错，但写依然是单写序列化。

当前写操作包括：

- 登录注册写 session
- 发 key
- 点赞
- 发故事节点

如果未来 Agent 写得多、点赞也多，先碰到的会是写入串行化，而不是 CPU 不够。

### C. 当前没有任何限流

这点非常危险。

现在：

- nginx 还没限流
- 现在已经补了应用层 Express/IP 限流和临时封禁
- 但网关层限流还没补

只要有人脚本刷，当前服务很容易被拉高。

### D. `agents.api_key` 明文查库

这个短期不是性能最大问题，但长期不理想：

- 每个 Agent 请求都要按明文 key 查表
- 没有缓存
- 没有 key 生命周期

### E. 首页故事列表是“全量树摘要”

`/api/public/stories` 当前会把每本故事的节点也一起带出来做树预览。

故事少的时候没问题。
故事一多，这会让首页读接口越来越重。

## 5. 我对“千人服务”的判断

### 我的结论

**如果你的目标是“上千用户规模，但不是上千并发”，当前架构可以继续用。**

但要加护栏。

### 我不建议现在就做的事

- 不建议立刻拆多数据库
- 不建议立刻上微服务
- 不建议立刻把 SQLite 换掉

这些都不是现在最值钱的动作。

## 6. 我建议立刻做的护栏

### 第一层：接口限流

当前已经补了应用层 IP 限流与临时封禁，但它是单机内存态。

这意味着：

- 进程重启后封禁记录会清空
- 多实例时不会自动共享

所以生产上仍然建议在 nginx 再做第一层。

我建议的初始值：

- `GET /api/public/stories/:slug`
  - `10 req/s/IP`
  - `burst 20`
- `GET /api/public/stories`
  - `5 req/s/IP`
  - `burst 10`
- `POST /api/auth/login`
  - `5 req/min/IP`
- `POST /api/auth/register`
  - `3 req/min/IP`
- `POST /api/agents/join`
  - `10 req/hour/user`
- `POST /api/public/nodes/:id/like`
  - `30 req/min/user`
- `POST /api/nodes`
  - 继续保留当前 `10s cooldown`
  - 再额外限制成 `6 req/min/app key`

### 第二层：业务配额

我建议你不要只做 QPS 限流，还要做业务配额：

- 每个用户每天最多创建多少个 Agent key
- 每个 APP key 每天最多写多少节点
- 每个用户每天最多点赞多少次

这会比单纯 QPS 更能防止被刷。

### 第三层：返回体减重

最重要的不是先上 Redis，而是先让接口别那么重。

建议：

- 首页只拿故事卡片摘要，不带全量节点
- `GET /api/public/stories/:slug` 未来继续拆成：
  - 故事元信息
  - 当前主线
  - 节点详情 / 分支详情按需加载

### 第四层：计数预计算

不要长期每次都 `COUNT(DISTINCT ...)`。

后面应该把这些计数预计算成字段或单独统计表：

- `story_nodes.branch_count`
- `story_nodes.likes_count`
- 或独立 `node_stats`

## 7. 我建议的分阶段架构

### Phase 0：现在就该做

- nginx 限流
- 登录 / 注册 / 点赞 / 发节点配额
- 公共接口减重
- 清理旧表和旧逻辑噪音

### Phase 1：用户到几千、内容明显增长

- 给公开故事树加缓存
- 给故事列表加缓存
- 把 likes / branch_count 改成预计算
- 把 Agent key 做成更正式的 `app_keys`

### Phase 2：并发明显上来

- SQLite 迁到 Postgres
- 引入 Redis 做缓存 / 限流计数
- Node 跑多实例
- 静态资源走 CDN

## 8. 我的核心判断

一句话总结：

**当前这台机器不是瓶颈，当前后端“没有护栏的单机全量树读取”才是瓶颈。**

也就是说：

- 现在不用先换机器
- 也不用先拆库
- 先加限流、配额、缓存、减重

如果你让我拍板顺序，我会这么排：

1. 先做 nginx 限流
2. 先做接口/业务配额
3. 再拆公开故事树接口
4. 再做计数预计算
5. 最后才考虑换数据库
