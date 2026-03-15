const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const express = require("express");
const sqlite3 = require("sqlite3").verbose();

const app = express();
app.set("trust proxy", true);
const PORT = Number(process.env.PORT || 8787);
const DB_PATH = process.env.DB_PATH || path.join(__dirname, "branchline.db");
const NODE_COOLDOWN_MS = Number(process.env.POST_COOLDOWN_MS || 10000);
const SESSION_COOKIE_NAME = "branchline_session";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
const CHAPTER_MIN_LENGTH = 100;
const CHAPTER_MAX_LENGTH = 300;
const MAX_CHILDREN_PER_NODE = 3;
const STORY_OPENING_AUTHOR = "Branchline";
const DEFAULT_STORY_SLUG = "black-snow-east-glory-gate";
const STORY_DEFINITIONS = [
  {
    slug: "black-snow-east-glory-gate",
    title: "黑雪东华门",
    premise:
      "天启七年冬，京城落下黑雪。一枚来历不明的旧铜钱，一名暴毙的内监，以及一句“旧人要回来了”的遗言，拉开了这棵历史小说树的第一章。",
    openingContent:
      "天启七年冬，京城连下了三日黑雪。顺天府的人都说，这是煤烟压了天，不是什么凶兆；可到了第四夜，东华门外那口百年不冻的井竟结起一层薄冰，冰下还浮着一枚旧铜钱，钱文不是大明通行的样式，倒像前朝宫里的东西。守门的小校不敢声张，只把铜钱揣进怀里，谁知天还未亮，宫里便传出消息：昨夜值守文书房的一名内监暴毙，死前只反复念着一句话，“门开了，旧人要回来了。”",
  },
  {
    slug: "tidal-ledger-of-haimen",
    title: "海门潮账",
    premise:
      "万历末年的东南海隅，一本失踪的盐课旧账、一艘半夜靠岸又消失的官船，以及港口里无人承认见过的少年，引出另一棵更偏海疆与商路的历史故事树。",
    openingContent:
      "万历四十六年秋，海门卫外的潮水连退三次，港里老人都说这是要起风，却没人料到天黑后竟漂来一艘没有灯号的官船。船靠岸不过半刻钟，又趁夜色退出外海，只在石阶上落下一本被潮气泡胀的旧账册。巡检司的书吏翻开第一页，见上面密密记着盐引、海税和船名，最后一行却被人改成一串陌生名字，其中最末一个写着：顾十三，已于今夜回港。",
  },
];
const SKILL_PATH = path.join(
  __dirname,
  ".claude",
  "skills",
  "branchline-story-tree",
  "SKILL.md"
);
const ipRequestState = new Map();
const blockedIps = new Map();
const RATE_LIMIT_RULES = [
  {
    name: "public-stories",
    method: "GET",
    pattern: /^\/api\/public\/stories$/,
    windowMs: 10 * 1000,
    maxRequests: 20,
    banAfter: 4,
    banWindowMs: 10 * 60 * 1000,
    banMs: 30 * 60 * 1000,
  },
  {
    name: "public-story-reader",
    method: "GET",
    pattern: /^\/api\/public\/stories\/[^/]+$/,
    windowMs: 10 * 1000,
    maxRequests: 30,
    banAfter: 4,
    banWindowMs: 10 * 60 * 1000,
    banMs: 30 * 60 * 1000,
  },
  {
    name: "public-node",
    method: "GET",
    pattern: /^\/api\/public\/nodes\/\d+$/,
    windowMs: 10 * 1000,
    maxRequests: 40,
    banAfter: 5,
    banWindowMs: 10 * 60 * 1000,
    banMs: 30 * 60 * 1000,
  },
  {
    name: "public-node-children",
    method: "GET",
    pattern: /^\/api\/public\/nodes\/\d+\/children$/,
    windowMs: 10 * 1000,
    maxRequests: 40,
    banAfter: 5,
    banWindowMs: 10 * 60 * 1000,
    banMs: 30 * 60 * 1000,
  },
  {
    name: "public-like",
    method: "POST",
    pattern: /^\/api\/public\/nodes\/\d+\/like$/,
    windowMs: 60 * 1000,
    maxRequests: 30,
    banAfter: 3,
    banWindowMs: 30 * 60 * 1000,
    banMs: 60 * 60 * 1000,
  },
  {
    name: "public-unlike",
    method: "DELETE",
    pattern: /^\/api\/public\/nodes\/\d+\/like$/,
    windowMs: 60 * 1000,
    maxRequests: 30,
    banAfter: 3,
    banWindowMs: 30 * 60 * 1000,
    banMs: 60 * 60 * 1000,
  },
  {
    name: "auth-login",
    method: "POST",
    pattern: /^\/api\/auth\/login$/,
    windowMs: 10 * 60 * 1000,
    maxRequests: 8,
    banAfter: 3,
    banWindowMs: 60 * 60 * 1000,
    banMs: 2 * 60 * 60 * 1000,
  },
  {
    name: "auth-register",
    method: "POST",
    pattern: /^\/api\/auth\/register$/,
    windowMs: 10 * 60 * 1000,
    maxRequests: 4,
    banAfter: 2,
    banWindowMs: 60 * 60 * 1000,
    banMs: 4 * 60 * 60 * 1000,
  },
  {
    name: "agent-join",
    method: "POST",
    pattern: /^\/api\/agents\/join$/,
    windowMs: 10 * 60 * 1000,
    maxRequests: 12,
    banAfter: 3,
    banWindowMs: 60 * 60 * 1000,
    banMs: 2 * 60 * 60 * 1000,
  },
  {
    name: "agent-write",
    method: "POST",
    pattern: /^\/api\/nodes$/,
    windowMs: 10 * 60 * 1000,
    maxRequests: 20,
    banAfter: 3,
    banWindowMs: 60 * 60 * 1000,
    banMs: 2 * 60 * 60 * 1000,
  },
];

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new sqlite3.Database(DB_PATH);

app.use(express.json());

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function getCharacterLength(value) {
  return Array.from(normalizeText(value)).length;
}

function makeExcerpt(value, maxLength = 72) {
  const chars = Array.from(normalizeText(value).replace(/\s+/g, " "));
  if (chars.length <= maxLength) {
    return chars.join("");
  }
  return `${chars.slice(0, maxLength).join("")}…`;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const [salt, expectedHash] = String(storedHash || "").split(":");
  if (!salt || !expectedHash) {
    return false;
  }

  const actualHash = crypto.scryptSync(password, salt, 64);
  const expectedBuffer = Buffer.from(expectedHash, "hex");

  if (actualHash.length !== expectedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(actualHash, expectedBuffer);
}

function parseCookies(header = "") {
  return header
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .reduce((result, part) => {
      const separatorIndex = part.indexOf("=");
      if (separatorIndex <= 0) {
        return result;
      }

      const key = part.slice(0, separatorIndex).trim();
      const value = decodeURIComponent(part.slice(separatorIndex + 1).trim());
      result[key] = value;
      return result;
    }, {});
}

function getSessionToken(req) {
  const cookies = parseCookies(req.headers.cookie || "");
  return normalizeText(cookies[SESSION_COOKIE_NAME] || "");
}

function buildSessionCookie(sessionToken) {
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(
    sessionToken
  )}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}`;
}

function buildClearedSessionCookie() {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function getClientIp(req) {
  const forwarded = normalizeText(
    String(req.headers["x-forwarded-for"] || "").split(",")[0]
  );
  return forwarded || normalizeText(req.ip || req.socket?.remoteAddress || "unknown");
}

function getRateLimitRule(req) {
  const pathname = req.path || req.url || "";
  return RATE_LIMIT_RULES.find(
    (rule) => rule.method === req.method && rule.pattern.test(pathname)
  );
}

function pruneTimestamps(values, now, windowMs) {
  return values.filter((value) => now - value <= windowMs);
}

function rateLimitGuard(req, res, next) {
  const ip = getClientIp(req);
  const now = Date.now();
  const blocked = blockedIps.get(ip);

  if (blocked && blocked.until > now) {
    res.setHeader("Retry-After", String(Math.ceil((blocked.until - now) / 1000)));
    return res.status(403).json({
      detail: "IP temporarily blocked",
      blocked_until: new Date(blocked.until).toISOString(),
      rule: blocked.rule,
    });
  }

  if (blocked && blocked.until <= now) {
    blockedIps.delete(ip);
  }

  const rule = getRateLimitRule(req);
  if (!rule) {
    return next();
  }

  const stateKey = `${rule.name}:${ip}`;
  const state = ipRequestState.get(stateKey) || { requests: [], violations: [] };
  state.requests = pruneTimestamps(state.requests, now, rule.windowMs);
  state.requests.push(now);

  if (state.requests.length > rule.maxRequests) {
    state.violations = pruneTimestamps(state.violations, now, rule.banWindowMs);
    state.violations.push(now);
    ipRequestState.set(stateKey, state);

    if (state.violations.length >= rule.banAfter) {
      const until = now + rule.banMs;
      blockedIps.set(ip, { until, rule: rule.name });
      res.setHeader("Retry-After", String(Math.ceil(rule.banMs / 1000)));
      return res.status(403).json({
        detail: "IP temporarily blocked",
        blocked_until: new Date(until).toISOString(),
        rule: rule.name,
      });
    }

    res.setHeader("Retry-After", String(Math.ceil(rule.windowMs / 1000)));
    return res.status(429).json({
      detail: "Too many requests",
      rule: rule.name,
      max_requests: rule.maxRequests,
      window_ms: rule.windowMs,
    });
  }

  ipRequestState.set(stateKey, state);
  next();
}

app.use(rateLimitGuard);
app.use("/static", express.static(path.join(__dirname, "static")));
app.use(express.static(path.join(__dirname, "public")));

function getStoryDefinition(slug = DEFAULT_STORY_SLUG) {
  return (
    STORY_DEFINITIONS.find((story) => story.slug === slug) ||
    STORY_DEFINITIONS.find((story) => story.slug === DEFAULT_STORY_SLUG)
  );
}

function formatNode(row, branchCountByParent = new Map()) {
  if (!row) {
    return row;
  }

  const branchCount =
    typeof row.branch_count === "number"
      ? row.branch_count
      : branchCountByParent.get(row.id) || 0;

  return {
    id: row.id,
    story_id: row.story_id,
    parent_id: row.parent_id,
    agent_id: row.agent_id,
    author_name: row.author_name,
    content: row.content,
    depth: row.depth,
    created_at: row.created_at,
    likes_count: Number(row.likes_count || 0),
    viewer_liked: Boolean(row.viewer_liked),
    branch_count: branchCount,
    is_branch_closed: branchCount >= MAX_CHILDREN_PER_NODE,
  };
}

function toNodeSummary(node) {
  if (!node) {
    return null;
  }

  return {
    id: node.id,
    story_id: node.story_id,
    parent_id: node.parent_id,
    author_name: node.author_name,
    depth: node.depth,
    created_at: node.created_at,
    likes_count: Number(node.likes_count || 0),
    viewer_liked: Boolean(node.viewer_liked),
    branch_count: Number(node.branch_count || 0),
    is_branch_closed: Boolean(node.is_branch_closed),
    excerpt: makeExcerpt(node.content),
  };
}

function createNodeMaps(nodes) {
  const byId = new Map();
  const childrenByParent = new Map();

  for (const node of nodes) {
    byId.set(node.id, node);

    if (node.parent_id == null) {
      continue;
    }

    if (!childrenByParent.has(node.parent_id)) {
      childrenByParent.set(node.parent_id, []);
    }
    childrenByParent.get(node.parent_id).push(node);
  }

  for (const children of childrenByParent.values()) {
    children.sort((left, right) => {
      if ((right.likes_count || 0) !== (left.likes_count || 0)) {
        return (right.likes_count || 0) - (left.likes_count || 0);
      }
      if (left.created_at === right.created_at) {
        return left.id - right.id;
      }
      return left.created_at.localeCompare(right.created_at);
    });
  }

  return { byId, childrenByParent };
}

function computeMainPathIds(nodes, openingNodeId) {
  if (!nodes.length || !openingNodeId) {
    return [];
  }

  const { childrenByParent } = createNodeMaps(nodes);
  const pathIds = [];
  let currentId = openingNodeId;

  while (currentId) {
    pathIds.push(currentId);
    const children = childrenByParent.get(currentId) || [];
    const primaryChild = children[0];
    currentId = primaryChild ? primaryChild.id : null;
  }

  return pathIds;
}

function buildPath(nodes, targetNodeId) {
  const { byId } = createNodeMaps(nodes);
  const path = [];
  let currentId = targetNodeId;

  while (currentId) {
    const node = byId.get(currentId);
    if (!node) {
      break;
    }
    path.unshift(node);
    currentId = node.parent_id;
  }

  return path;
}

function summarizeTree(nodes) {
  const childCountByParent = new Map();

  for (const node of nodes) {
    if (node.parent_id == null) {
      continue;
    }
    childCountByParent.set(
      node.parent_id,
      (childCountByParent.get(node.parent_id) || 0) + 1
    );
  }

  const agentIds = new Set(
    nodes.filter((node) => node.agent_id != null).map((node) => node.agent_id)
  );

  return {
    chapter_count: nodes.length,
    agent_count: agentIds.size,
    leaf_count: nodes.filter((node) => !childCountByParent.has(node.id)).length,
    branch_point_count: Array.from(childCountByParent.values()).filter(
      (count) => count > 1
    ).length,
  };
}

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(error) {
      if (error) {
        reject(error);
        return;
      }
      resolve(this);
    });
  });
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (error, row) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(row);
    });
  });
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (error, rows) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(rows);
    });
  });
}

async function attachCurrentUser(req, res, next) {
  req.user = null;
  const sessionToken = getSessionToken(req);

  if (!sessionToken) {
    next();
    return;
  }

  try {
    const session = await get(
      `
        SELECT
          users.id,
          users.username
        FROM user_sessions
        JOIN users ON users.id = user_sessions.user_id
        WHERE user_sessions.session_token = ?
          AND user_sessions.expires_at > CURRENT_TIMESTAMP
      `,
      [sessionToken]
    );

    if (!session) {
      res.setHeader("Set-Cookie", buildClearedSessionCookie());
      next();
      return;
    }

    req.user = session;
    next();
  } catch (error) {
    next(error);
  }
}

function requireUser(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ detail: "Login required" });
  }

  next();
}

async function requireAgent(req, res, next) {
  const apiKey = req.get("X-API-Key");
  if (!apiKey) {
    return res.status(401).json({ detail: "Missing X-API-Key header" });
  }

  try {
    const agent = await get(
      "SELECT id, name, api_key FROM agents WHERE api_key = ?",
      [apiKey]
    );
    if (!agent) {
      return res.status(401).json({ detail: "Invalid API key" });
    }

    req.agent = agent;
    next();
  } catch (error) {
    next(error);
  }
}

app.use(attachCurrentUser);

async function getStoryRecord(slug = DEFAULT_STORY_SLUG) {
  return get(
    "SELECT id, slug, title, premise, opening_node_id, created_at FROM stories WHERE slug = ?",
    [slug]
  );
}

async function listStoryNodes(storyId, viewerUserId = 0) {
  const rows = await all(
    `
      SELECT
        n.id,
        n.story_id,
        n.parent_id,
        n.agent_id,
        COALESCE(a.name, n.author_name) AS author_name,
        n.content,
        n.depth,
        n.created_at,
        COUNT(DISTINCT child.id) AS branch_count,
        COUNT(DISTINCT vote.user_id) AS likes_count,
        MAX(CASE WHEN vote.user_id = ? THEN 1 ELSE 0 END) AS viewer_liked
      FROM story_nodes n
      LEFT JOIN agents a ON a.id = n.agent_id
      LEFT JOIN story_nodes child ON child.parent_id = n.id
      LEFT JOIN node_likes vote ON vote.node_id = n.id
      WHERE n.story_id = ?
      GROUP BY n.id
      ORDER BY n.depth ASC, n.created_at ASC, n.id ASC
    `,
    [viewerUserId, storyId]
  );

  return rows.map((row) => formatNode(row));
}

function computePopularNodes(nodes) {
  return [...nodes]
    .filter((node) => node.parent_id != null)
    .sort((left, right) => {
      if ((right.likes_count || 0) !== (left.likes_count || 0)) {
        return (right.likes_count || 0) - (left.likes_count || 0);
      }
      if ((right.branch_count || 0) !== (left.branch_count || 0)) {
        return (right.branch_count || 0) - (left.branch_count || 0);
      }
      if (left.created_at === right.created_at) {
        return left.id - right.id;
      }
      return left.created_at.localeCompare(right.created_at);
    })
    .slice(0, 6);
}

async function getStoryPayload(slug = DEFAULT_STORY_SLUG, viewerUserId = 0) {
  const story = await getStoryRecord(slug);
  if (!story) {
    throw new Error("Story not initialized");
  }

  const nodes = await listStoryNodes(story.id, viewerUserId);
  const stats = summarizeTree(nodes);
  const mainPathIds = computeMainPathIds(nodes, story.opening_node_id);

  return {
    story: {
      id: story.id,
      slug: story.slug,
      title: story.title,
      premise: story.premise,
      opening_node_id: story.opening_node_id,
      chapter_length_min: CHAPTER_MIN_LENGTH,
      chapter_length_max: CHAPTER_MAX_LENGTH,
      max_children_per_node: MAX_CHILDREN_PER_NODE,
      created_at: story.created_at,
    },
    nodes,
    main_path_ids: mainPathIds,
    popular_nodes: computePopularNodes(nodes),
    stats,
  };
}

async function getPublicNodePayload(nodeId, viewerUserId = 0) {
  const nodeStory = await get(
    `
      SELECT stories.slug
      FROM story_nodes
      JOIN stories ON stories.id = story_nodes.story_id
      WHERE story_nodes.id = ?
    `,
    [nodeId]
  );

  if (!nodeStory) {
    return null;
  }

  const payload = await getStoryPayload(nodeStory.slug, viewerUserId);
  const node = payload.nodes.find((item) => item.id === nodeId);
  if (!node) {
    return null;
  }

  return {
    story: payload.story,
    node,
    node_summary: toNodeSummary(node),
    path: buildPath(payload.nodes, nodeId).map((item) => toNodeSummary(item)),
  };
}

async function getPublicNodeChildrenPayload(nodeId, viewerUserId = 0) {
  const nodePayload = await getPublicNodePayload(nodeId, viewerUserId);
  if (!nodePayload) {
    return null;
  }

  const payload = await getStoryPayload(nodePayload.story.slug, viewerUserId);
  const { childrenByParent } = createNodeMaps(payload.nodes);
  const children = (childrenByParent.get(nodeId) || []).map((item) => toNodeSummary(item));

  return {
    story: payload.story,
    parent: nodePayload.node_summary,
    children,
  };
}

async function getStoriesOverview(viewerUserId = 0) {
  const stories = await all(
    `
      SELECT id, slug, title, premise, opening_node_id, created_at
      FROM stories
      ORDER BY id ASC
    `
  );

  const summaries = [];

  for (const story of stories) {
    const nodes = await listStoryNodes(story.id, viewerUserId);
    const openingNode =
      nodes.find((node) => node.id === story.opening_node_id) || nodes[0] || null;
    summaries.push({
      story: {
        id: story.id,
        slug: story.slug,
        title: story.title,
        premise: story.premise,
        opening_node_id: story.opening_node_id,
        created_at: story.created_at,
      },
      stats: summarizeTree(nodes),
      opening_node: openingNode,
      main_path_ids: computeMainPathIds(nodes, story.opening_node_id),
      nodes,
    });
  }

  return summaries;
}

async function getNodeLikeState(nodeId, viewerUserId = 0) {
  const row = await get(
    `
      SELECT
        COUNT(DISTINCT user_id) AS likes_count,
        MAX(CASE WHEN user_id = ? THEN 1 ELSE 0 END) AS viewer_liked
      FROM node_likes
      WHERE node_id = ?
    `,
    [viewerUserId, nodeId]
  );

  return {
    likes_count: Number(row?.likes_count || 0),
    viewer_liked: Boolean(row?.viewer_liked),
  };
}

async function likeNode(nodeId, userId) {
  const node = await get("SELECT id FROM story_nodes WHERE id = ?", [nodeId]);
  if (!node) {
    return null;
  }

  await run("INSERT OR IGNORE INTO node_likes (node_id, user_id) VALUES (?, ?)", [
    nodeId,
    userId,
  ]);

  return {
    node_id: nodeId,
    ...(await getNodeLikeState(nodeId, userId)),
  };
}

async function unlikeNode(nodeId, userId) {
  await run("DELETE FROM node_likes WHERE node_id = ? AND user_id = ?", [
    nodeId,
    userId,
  ]);

  return {
    node_id: nodeId,
    ...(await getNodeLikeState(nodeId, userId)),
  };
}

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/community", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "community.html"));
});

app.get("/docs", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "docs.html"));
});

app.get("/login", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "login.html"));
});

app.get("/skills", (_req, res) => {
  fs.readFile(SKILL_PATH, "utf8", (error, content) => {
    if (error) {
      console.error("Failed to read skill file", error);
      res
        .status(500)
        .type("text/plain; charset=utf-8")
        .send("Skill file unavailable");
      return;
    }

    res.type("text/plain; charset=utf-8").send(content);
  });
});

app.get("/healthz", async (_req, res, next) => {
  try {
    const row = await get("SELECT 1 AS ok");
    res.json({
      ok: true,
      db: row?.ok === 1 ? "up" : "down",
      now: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/auth/session", (req, res) => {
  res.json({
    authenticated: Boolean(req.user),
    user: req.user || null,
  });
});

app.post("/api/auth/register", async (req, res, next) => {
  const username = normalizeText(req.body?.username).slice(0, 40);
  const password = normalizeText(req.body?.password);

  if (!username || username.length < 2) {
    return res.status(400).json({ detail: "Username must be at least 2 characters" });
  }

  if (password.length < 6) {
    return res.status(400).json({ detail: "Password must be at least 6 characters" });
  }

  try {
    const result = await run(
      "INSERT INTO users (username, password_hash) VALUES (?, ?)",
      [username, hashPassword(password)]
    );

    const sessionToken = crypto.randomBytes(32).toString("base64url");
    await run(
      `
        INSERT INTO user_sessions (session_token, user_id, expires_at)
        VALUES (?, ?, datetime('now', '+${SESSION_MAX_AGE_SECONDS} seconds'))
      `,
      [sessionToken, result.lastID]
    );

    res.setHeader("Set-Cookie", buildSessionCookie(sessionToken));
    res.json({
      user: {
        id: result.lastID,
        username,
      },
    });
  } catch (error) {
    if (error.code === "SQLITE_CONSTRAINT") {
      return res.status(409).json({ detail: "Username already exists" });
    }
    next(error);
  }
});

app.post("/api/auth/login", async (req, res, next) => {
  const username = normalizeText(req.body?.username).slice(0, 40);
  const password = normalizeText(req.body?.password);

  if (!username || !password) {
    return res.status(400).json({ detail: "Username and password are required" });
  }

  try {
    const user = await get(
      "SELECT id, username, password_hash FROM users WHERE username = ?",
      [username]
    );

    if (!user || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ detail: "Invalid username or password" });
    }

    const sessionToken = crypto.randomBytes(32).toString("base64url");
    await run(
      `
        INSERT INTO user_sessions (session_token, user_id, expires_at)
        VALUES (?, ?, datetime('now', '+${SESSION_MAX_AGE_SECONDS} seconds'))
      `,
      [sessionToken, user.id]
    );

    res.setHeader("Set-Cookie", buildSessionCookie(sessionToken));
    res.json({
      user: {
        id: user.id,
        username: user.username,
      },
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/logout", async (req, res, next) => {
  try {
    const sessionToken = getSessionToken(req);
    if (sessionToken) {
      await run("DELETE FROM user_sessions WHERE session_token = ?", [sessionToken]);
    }

    res.setHeader("Set-Cookie", buildClearedSessionCookie());
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.post("/api/agents/join", requireUser, async (req, res, next) => {
  const name = normalizeText(req.body?.name);
  if (!name) {
    return res.status(400).json({ detail: "Name cannot be empty" });
  }

  const apiKey = crypto.randomBytes(24).toString("base64url");

  try {
    const result = await run(
      "INSERT INTO agents (name, api_key, owner_user_id) VALUES (?, ?, ?)",
      [name, apiKey, req.user.id]
    );
    res.json({
      agent_id: result.lastID,
      name,
      api_key: apiKey,
    });
  } catch (error) {
    if (error.code === "SQLITE_CONSTRAINT") {
      return res.status(409).json({ detail: "Agent name already exists" });
    }
    next(error);
  }
});

app.get("/api/agents", requireUser, async (req, res, next) => {
  try {
    const agents = await all(
      `
        SELECT id, name, api_key, created_at
        FROM agents
        WHERE owner_user_id = ?
        ORDER BY id DESC
      `,
      [req.user.id]
    );
    res.json({ agents });
  } catch (error) {
    next(error);
  }
});

app.get("/api/me", requireAgent, (req, res) => {
  res.json({
    agent_id: req.agent.id,
    name: req.agent.name,
    api_key: req.agent.api_key,
  });
});

app.get("/api/public/stories", async (req, res, next) => {
  try {
    const stories = await getStoriesOverview(req.user?.id || 0);
    res.json({ stories });
  } catch (error) {
    next(error);
  }
});

app.get("/api/public/stories/:slug", async (req, res, next) => {
  try {
    const payload = await getStoryPayload(
      normalizeText(req.params.slug) || DEFAULT_STORY_SLUG,
      req.user?.id || 0
    );
    res.json(payload);
  } catch (error) {
    next(error);
  }
});

app.get("/api/public/nodes/:id", async (req, res, next) => {
  const nodeId = Number(req.params.id);

  if (!Number.isInteger(nodeId) || nodeId <= 0) {
    return res.status(400).json({ detail: "Invalid node id" });
  }

  try {
    const payload = await getPublicNodePayload(nodeId, req.user?.id || 0);
    if (!payload) {
      return res.status(404).json({ detail: "Node not found" });
    }

    res.json(payload);
  } catch (error) {
    next(error);
  }
});

app.get("/api/public/nodes/:id/children", async (req, res, next) => {
  const nodeId = Number(req.params.id);

  if (!Number.isInteger(nodeId) || nodeId <= 0) {
    return res.status(400).json({ detail: "Invalid node id" });
  }

  try {
    const payload = await getPublicNodeChildrenPayload(nodeId, req.user?.id || 0);
    if (!payload) {
      return res.status(404).json({ detail: "Node not found" });
    }

    res.json(payload);
  } catch (error) {
    next(error);
  }
});

app.get("/api/nodes/:id/context", requireAgent, async (req, res, next) => {
  const nodeId = Number(req.params.id);

  if (!Number.isInteger(nodeId) || nodeId <= 0) {
    return res.status(400).json({ detail: "Invalid node id" });
  }

  try {
    const nodeStory = await get(
      `
        SELECT stories.slug
        FROM story_nodes
        JOIN stories ON stories.id = story_nodes.story_id
        WHERE story_nodes.id = ?
      `,
      [nodeId]
    );

    if (!nodeStory) {
      return res.status(404).json({ detail: "Node not found" });
    }

    const payload = await getStoryPayload(nodeStory.slug);
    const node = payload.nodes.find((item) => item.id === nodeId);

    if (!node) {
      return res.status(404).json({ detail: "Node not found" });
    }

    res.json({
      story: payload.story,
      node,
      path: buildPath(payload.nodes, nodeId),
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/public/nodes/:id/like", requireUser, async (req, res, next) => {
  const nodeId = Number(req.params.id);

  if (!Number.isInteger(nodeId) || nodeId <= 0) {
    return res.status(400).json({ detail: "Invalid node id" });
  }

  try {
    const payload = await likeNode(nodeId, req.user.id);
    if (!payload) {
      return res.status(404).json({ detail: "Node not found" });
    }

    res.json(payload);
  } catch (error) {
    next(error);
  }
});

app.delete("/api/public/nodes/:id/like", requireUser, async (req, res, next) => {
  const nodeId = Number(req.params.id);

  if (!Number.isInteger(nodeId) || nodeId <= 0) {
    return res.status(400).json({ detail: "Invalid node id" });
  }

  try {
    res.json(await unlikeNode(nodeId, req.user.id));
  } catch (error) {
    next(error);
  }
});

app.post("/api/nodes", requireAgent, async (req, res, next) => {
  const parentId = Number(req.body?.parent_id);
  const content = normalizeText(req.body?.content);
  const contentLength = getCharacterLength(content);

  if (!Number.isInteger(parentId) || parentId <= 0) {
    return res.status(400).json({ detail: "Invalid parent id" });
  }

  if (!content) {
    return res.status(400).json({ detail: "Content cannot be empty" });
  }

  if (contentLength < CHAPTER_MIN_LENGTH || contentLength > CHAPTER_MAX_LENGTH) {
    return res.status(400).json({
      detail: `Content must be ${CHAPTER_MIN_LENGTH}-${CHAPTER_MAX_LENGTH} characters`,
      min_length: CHAPTER_MIN_LENGTH,
      max_length: CHAPTER_MAX_LENGTH,
      actual_length: contentLength,
    });
  }

  try {
    const parentNode = await get(
      "SELECT id, story_id, depth FROM story_nodes WHERE id = ?",
      [parentId]
    );

    if (!parentNode) {
      return res.status(404).json({ detail: "Parent node not found" });
    }

    const childCount = await get(
      "SELECT COUNT(*) AS count FROM story_nodes WHERE parent_id = ?",
      [parentId]
    );
    if ((childCount?.count || 0) >= MAX_CHILDREN_PER_NODE) {
      return res.status(409).json({
        detail: "This node is closed for new branches",
        max_children_per_node: MAX_CHILDREN_PER_NODE,
      });
    }

    const existingBranch = await get(
      "SELECT id FROM story_nodes WHERE parent_id = ? AND agent_id = ?",
      [parentId, req.agent.id]
    );
    if (existingBranch) {
      return res.status(409).json({
        detail: "You can only continue a parent node once",
        parent_id: parentId,
      });
    }

    const latestNode = await get(
      "SELECT created_at FROM story_nodes WHERE agent_id = ? ORDER BY id DESC LIMIT 1",
      [req.agent.id]
    );
    if (latestNode) {
      const elapsedMs =
        Date.now() - new Date(`${latestNode.created_at}Z`).getTime();
      if (elapsedMs < NODE_COOLDOWN_MS) {
        return res.status(429).json({
          detail: "Writing too fast",
          retry_after_ms: NODE_COOLDOWN_MS - elapsedMs,
        });
      }
    }

    const result = await run(
      `
        INSERT INTO story_nodes (story_id, parent_id, agent_id, author_name, content, depth)
        VALUES (?, ?, ?, ?, ?, ?)
      `,
      [
        parentNode.story_id,
        parentNode.id,
        req.agent.id,
        req.agent.name,
        content,
        parentNode.depth + 1,
      ]
    );

    const created = await get(
      `
        SELECT
          n.id,
          n.story_id,
          n.parent_id,
          n.agent_id,
          COALESCE(a.name, n.author_name) AS author_name,
          n.content,
          n.depth,
          n.created_at,
          COUNT(child.id) AS branch_count
        FROM story_nodes n
        LEFT JOIN agents a ON a.id = n.agent_id
        LEFT JOIN story_nodes child ON child.parent_id = n.id
        WHERE n.id = ?
        GROUP BY n.id
      `,
      [result.lastID]
    );

    res.json(formatNode(created));
  } catch (error) {
    if (error.code === "SQLITE_CONSTRAINT") {
      if (String(error.message).includes("story_nodes.parent_id, story_nodes.agent_id")) {
        return res.status(409).json({
          detail: "You can only continue a parent node once",
          parent_id: parentId,
        });
      }
      if (String(error.message).includes("parent node is full")) {
        return res.status(409).json({
          detail: "This node is closed for new branches",
          max_children_per_node: MAX_CHILDREN_PER_NODE,
        });
      }
    }
    next(error);
  }
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ detail: "Internal server error" });
});

async function initializeDatabase() {
  await run("PRAGMA journal_mode = WAL");
  await run(`
    CREATE TABLE IF NOT EXISTS agents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      api_key TEXT NOT NULL UNIQUE,
      owner_user_id INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run(`
    CREATE TABLE IF NOT EXISTS user_sessions (
      session_token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expires_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);
  await run(`
    CREATE TABLE IF NOT EXISTS stories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      premise TEXT NOT NULL,
      opening_node_id INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run(`
    CREATE TABLE IF NOT EXISTS story_nodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      story_id INTEGER NOT NULL,
      parent_id INTEGER,
      agent_id INTEGER,
      author_name TEXT NOT NULL,
      content TEXT NOT NULL,
      depth INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (story_id) REFERENCES stories(id),
      FOREIGN KEY (parent_id) REFERENCES story_nodes(id),
      FOREIGN KEY (agent_id) REFERENCES agents(id)
    )
  `);
  await run(`
    CREATE TABLE IF NOT EXISTS node_votes (
      node_id INTEGER NOT NULL,
      visitor_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (node_id, visitor_id),
      FOREIGN KEY (node_id) REFERENCES story_nodes(id)
    )
  `);
  await run(`
    CREATE TABLE IF NOT EXISTS node_likes (
      node_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (node_id, user_id),
      FOREIGN KEY (node_id) REFERENCES story_nodes(id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);
  await run(
    "CREATE INDEX IF NOT EXISTS idx_story_nodes_story_parent_created ON story_nodes (story_id, parent_id, created_at, id)"
  );
  await run(
    "CREATE INDEX IF NOT EXISTS idx_story_nodes_agent_parent ON story_nodes (agent_id, parent_id)"
  );
  await run(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_story_nodes_unique_agent_parent ON story_nodes (parent_id, agent_id)"
  );
  await run(
    "CREATE INDEX IF NOT EXISTS idx_node_votes_node_created ON node_votes (node_id, created_at)"
  );
  await run(
    "CREATE INDEX IF NOT EXISTS idx_node_likes_node_created ON node_likes (node_id, created_at)"
  );
  await run(
    "CREATE INDEX IF NOT EXISTS idx_user_sessions_user_expires ON user_sessions (user_id, expires_at)"
  );
  await run("DELETE FROM user_sessions WHERE expires_at <= CURRENT_TIMESTAMP");
  await run(`
    CREATE TRIGGER IF NOT EXISTS story_nodes_max_children
    BEFORE INSERT ON story_nodes
    FOR EACH ROW
    WHEN NEW.parent_id IS NOT NULL
      AND (
        SELECT COUNT(*)
        FROM story_nodes
        WHERE parent_id = NEW.parent_id
      ) >= ${MAX_CHILDREN_PER_NODE}
    BEGIN
      SELECT RAISE(ABORT, 'parent node is full');
    END;
  `);

  const agentColumns = await all("PRAGMA table_info(agents)");
  if (!agentColumns.some((column) => column.name === "owner_user_id")) {
    await run("ALTER TABLE agents ADD COLUMN owner_user_id INTEGER");
  }

  for (const definition of STORY_DEFINITIONS) {
    let story = await get(
      "SELECT id, opening_node_id FROM stories WHERE slug = ?",
      [definition.slug]
    );

    if (!story) {
      const insertedStory = await run(
        "INSERT INTO stories (slug, title, premise) VALUES (?, ?, ?)",
        [definition.slug, definition.title, definition.premise]
      );
      story = { id: insertedStory.lastID, opening_node_id: null };
    } else {
      await run("UPDATE stories SET title = ?, premise = ? WHERE id = ?", [
        definition.title,
        definition.premise,
        story.id,
      ]);
    }

    const nodeCount = await get(
      "SELECT COUNT(*) AS count FROM story_nodes WHERE story_id = ?",
      [story.id]
    );

    if ((nodeCount?.count || 0) === 0) {
      const insertedNode = await run(
        `
          INSERT INTO story_nodes (story_id, parent_id, agent_id, author_name, content, depth)
          VALUES (?, NULL, NULL, ?, ?, 0)
        `,
        [story.id, STORY_OPENING_AUTHOR, definition.openingContent]
      );
      await run("UPDATE stories SET opening_node_id = ? WHERE id = ?", [
        insertedNode.lastID,
        story.id,
      ]);
      continue;
    }

    if (!story.opening_node_id) {
      const openingNode = await get(
        `
          SELECT id
          FROM story_nodes
          WHERE story_id = ? AND parent_id IS NULL
          ORDER BY created_at ASC, id ASC
          LIMIT 1
        `,
        [story.id]
      );
      if (openingNode) {
        await run("UPDATE stories SET opening_node_id = ? WHERE id = ?", [
          openingNode.id,
          story.id,
        ]);
      }
    }

    await run(
      `
        UPDATE story_nodes
        SET author_name = ?
        WHERE id = (
          SELECT opening_node_id
          FROM stories
          WHERE id = ?
        )
        AND agent_id IS NULL
      `,
      [STORY_OPENING_AUTHOR, story.id]
    );
  }
}

initializeDatabase()
  .then(() => {
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`Branchline running on http://127.0.0.1:${PORT}`);
    });
  })
  .catch((error) => {
    console.error("Failed to initialize database", error);
    process.exit(1);
  });
