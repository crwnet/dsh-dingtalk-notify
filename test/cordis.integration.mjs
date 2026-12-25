import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const scope = process.env.DSH_ASAR_SCOPE ?? (process.env.DSH_INSTALL_DIR ? path.resolve(process.env.DSH_INSTALL_DIR, "..") : undefined);
if (!scope) throw new Error("DSH_INSTALL_DIR or DSH_ASAR_SCOPE required");
const { Context } = await import(pathToFileURL(path.join(scope, "cordis/lib/index.js")).href);
const plugin = await import("../index.js");

const CFG = {
  accessToken: "fake-token",
  dingtalkSecret: "SECfake-secret",
};

function makeRuntime() {
  const ctx = new Context();
  const state = {
    routes: new Map(),
    stored: {},
    closed: 0,
    events: new Map(),
    idles: [],
  };
  const sessions = new Map();
  ctx.provide("sessions", { get: (id) => sessions.get(id) });
  ctx.provide("workspaceRegistry", { list: () => [] });
  ctx.provide("sessionQuery", {
    listSessions: async () => [...sessions.values()].map((s) => ({ header: s.header })),
  });
  ctx.provide("connection", {
    fetch: {
      register: (route) => {
        assert.equal(state.routes.has(route.path), false, "duplicate route " + route.path);
        state.routes.set(route.path, route);
        return () => {
          if (state.routes.get(route.path) === route) state.routes.delete(route.path);
        };
      },
    },
  });
  ctx.provide("webServer", {});
  ctx.provide("storage", {
    backend: {
      get: (name) => {
        assert.equal(name, "json");
        return {
          kv: {
            open: async (unit) => {
              assert.deepEqual(unit.tables, ["sessions"]);
              let isClosed = false;
              return {
                loadAll: async () => ({
                  tables: { sessions: { ...state.stored } },
                  global: null,
                }),
                putRecord: async (table, key, value) => {
                  assert.equal(table, "sessions");
                  assert.equal(isClosed, false);
                  state.stored[key] = value;
                },
                deleteRecords: async (table, keys) => {
                  assert.equal(isClosed, false);
                  for (const k of keys) delete state.stored[k];
                },
                close: async () => {
                  isClosed = true;
                  state.closed += 1;
                },
              };
            },
          },
        };
      },
    },
  });
  const realLog = ctx.logger;
  const logs = [];
  Object.defineProperty(ctx, "logger", {
    value: {
      info: (m) => logs.push(["info", m]),
      warn: (m) => logs.push(["warn", m]),
      error: (e) => logs.push(["error", e?.message ?? String(e)]),
    },
  });
  return { ctx, state, sessions, logs };
}

test("真实 Cordis：按 Config 校验激活、注册两条接口、状态默认空", async () => {
  const { ctx, state, logs } = makeRuntime();
  const fiber = ctx.plugin(plugin, CFG);
  await fiber.await();
  assert.ok(state.routes.size === 2, "plugin is active: routes registered");
  assert.deepEqual([...state.routes.keys()].sort(), ["/api/dsh-dingtalk-notify/set", "/api/dsh-dingtalk-notify/state"]);
  const res = await state.routes.get("/api/dsh-dingtalk-notify/state").fetch(new Request("http://x/api/dsh-dingtalk-notify/state"));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    ok: true,
    enabledIds: [],
    configured: true,
    missing: [],
    hasAccessToken: true,
    hasSecret: true,
  });
  assert.ok(logs.some(([, m]) => m.includes("就绪")));
  await fiber.dispose();
  assert.equal(state.routes.size, 0);
  assert.equal(state.closed, 1, "dispose closes the storage unit");
  assert.ok(!state.routes.has("/api/dsh-dingtalk-notify/state"));
});

test("真实 Cordis：设置接口通过子上下文的 sessionQuery 校验会话；状态持久化并在两个调用间共享；非法会话被拒绝", async () => {
  const { ctx, state, sessions, logs } = makeRuntime();
  const now = Date.now();
  const main = {
    id: "session-main",
    header: { id: "session-main", cwd: "/Users/x/secret" },
    snapshotEvents: () => [
      {
        type: "session/title",
        seq: 1,
        time: now - 9000,
        data: { title: "真实上下文测试" },
      },
      { type: "turn/start", seq: 2, time: now - 5000, data: { turn: 3 } },
      {
        type: "turn/end",
        seq: 3,
        time: now - 1000,
        data: { turn: 3, reason: { kind: "completed" } },
      },
    ],
  };
  const subagent = {
    id: "session-sub",
    header: {
      id: "session-sub",
      origin: "subagent",
      parentSession: "session-main",
      delegationDepth: 1,
    },
    snapshotEvents: () => [],
  };
  sessions.set(main.id, main);
  sessions.set(subagent.id, subagent);
  const fiber = ctx.plugin(plugin, CFG);
  await fiber.await();
  assert.equal(state.routes.size, 2, "active");
  const set = state.routes.get("/api/dsh-dingtalk-notify/set");
  const getState = state.routes.get("/api/dsh-dingtalk-notify/state");
  const post = (body) =>
    set.fetch(
      new Request("http://x/api/dsh-dingtalk-notify/set", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    );
  let res = await post({ sessionId: "missing", enabled: true });
  assert.equal(res.status, 404);
  res = await post({ sessionId: "session-sub", enabled: true });
  assert.equal(res.status, 409);
  res = await post({ sessionId: "session-main", enabled: true });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    ok: true,
    sessionId: "session-main",
    enabled: true,
  });
  assert.deepEqual(state.stored, { "session-main": true });
  assert.deepEqual((await (await getState.fetch(new Request("http://x/api/dsh-dingtalk-notify/state"))).json()).enabledIds, ["session-main"]);

  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response('{"errcode":0,"errmsg":"ok"}', { status: 200 });
  };
  try {
    let release;
    const approvalResult = new Promise((resolve) => {
      release = resolve;
    });
    const returned = ctx.waterfall("approval/request", { agent: { id: "session-user" }, toolName: "bash" }, () => approvalResult);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(calls.length, 0);
    release("allowed-once");
    assert.equal(await returned, "allowed-once");
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(calls.length, 0, "等待已解决，不发等待通知");

    let releaseSub;
    const subResult = new Promise((resolve) => {
      releaseSub = resolve;
    });
    ctx.waterfall("approval/request", { agent: { id: "session-sub" }, toolName: "bash" }, () => subResult);
    await new Promise((r) => setTimeout(r, 3_100));
    const waitingCall = calls.find((call) => JSON.parse(call.init.body).markdown.title === "⏳ 真实上下文测试");
    assert.ok(waitingCall, "子代理等待应归并到根会话并发送等待通知");
    const waitingBody = JSON.parse(waitingCall.init.body);
    assert.ok(waitingBody.markdown.text.includes("- 等待授权"));
    assert.ok(!waitingCall.init.body.includes("bash"));
    assert.ok(!waitingCall.init.body.includes("/Users/x/secret"));
    releaseSub("allowed-once");
    await new Promise((r) => setTimeout(r, 30));
    const beforeIdle = calls.length;

    ctx.emit("agent/status", {
      agent: { id: "session-main" },
      status: "running",
    });
    ctx.emit("agent/status", { agent: { id: "session-main" }, status: "idle" });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(calls.length, beforeIdle + 1);
    const body = JSON.parse(calls[beforeIdle].init.body);
    assert.equal(body.markdown.title, "✅ 真实上下文测试");
    assert.ok(body.markdown.text.includes("- 回合：第 3 轮"));
    assert.ok(!calls[beforeIdle].init.body.includes("/Users/x/secret"));
    assert.ok(!calls[beforeIdle].init.body.includes("SECfake-secret"));
    ctx.emit("agent/status", { agent: { id: "session-main" }, status: "idle" });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(calls.length, beforeIdle + 1);
  } finally {
    globalThis.fetch = realFetch;
  }

  res = await post({ sessionId: "session-main", enabled: false });
  assert.equal(res.status, 200);
  assert.deepEqual(state.stored, {});
  for (const [, m] of logs) assert.ok(!m.includes("fake-token") && !m.includes("SECfake-secret"));
  await fiber.dispose();
  assert.equal(state.routes.size, 0);
});

test("真实 Cordis：缺少配置时仍激活，由状态接口报告未配置而不是加载失败", async () => {
  const { ctx, state, logs } = makeRuntime();
  const fiber = ctx.plugin(plugin, {});
  await fiber.await();
  assert.equal(state.routes.size, 2, "plugin stays active without credentials");
  const res = await state.routes.get("/api/dsh-dingtalk-notify/state").fetch(new Request("http://x/api/dsh-dingtalk-notify/state"));
  assert.deepEqual(await res.json(), {
    ok: true,
    enabledIds: [],
    configured: false,
    missing: ["accessToken", "dingtalkSecret"],
    hasAccessToken: false,
    hasSecret: false,
  });
  assert.ok(logs.some(([, m]) => m.includes("尚未配置")));
  await fiber.dispose();
});

test("真实 Cordis：服务延迟就绪时接口随 inject 出现/消失；restart 后不重复注册", async () => {
  const ctx = new Context();
  const routes = new Map();
  const state = { stored: {}, closed: 0 };
  ctx.provide("sessions", { get: () => undefined });
  ctx.provide("workspaceRegistry", { list: () => [] });
  ctx.provide("storage", {
    backend: {
      get: () => ({
        kv: {
          open: async () => ({
            loadAll: async () => ({ tables: { sessions: {} } }),
            putRecord: async () => { },
            deleteRecords: async () => { },
            close: async () => {
              state.closed += 1;
            },
          }),
        },
      }),
    },
  });
  Object.defineProperty(ctx, "logger", {
    value: { info() { }, warn() { }, error() { } },
  });
  const fiber = ctx.plugin(plugin, CFG);
  await fiber.await();
  assert.equal(routes.size, 0, "no connection yet");

  let unregisterConnection;
  unregisterConnection = ctx.provide("connection", {
    fetch: {
      register: (route) => {
        assert.equal(routes.has(route.path), false);
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      },
    },
  });
  ctx.provide("webServer", {});
  const removeSessionQuery = ctx.provide("sessionQuery", {
    listSessions: async () => [],
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(routes.size, 2, "routes registered after services appear");

  removeSessionQuery();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(routes.size, 0, "routes withdrawn when sessionQuery disappears");
  ctx.provide("sessionQuery", { listSessions: async () => [] });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(routes.size, 2, "routes restored when sessionQuery returns");

  await fiber.restart();
  await fiber.restart();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(routes.size, 2, "no duplicate routes after restarts");
  await fiber.dispose();
  assert.equal(routes.size, 0);
  assert.ok(state.closed >= 1, "each lifecycle closed its storage unit");
});
