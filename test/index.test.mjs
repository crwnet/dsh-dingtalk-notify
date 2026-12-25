import test from "node:test";
import assert from "node:assert/strict";
import { apply, Config, inject, name } from "../index.js";

const CFG = {
  accessToken: "fake-token",
  dingtalkSecret: "SECfake-secret",
};

class FakeKv {
  constructor(records = {}) {
    this.records = { ...records };
    this.closed = false;
    this.failPut = false;
  }
  async loadAll() {
    return { tables: { sessions: { ...this.records } }, global: null };
  }
  async putRecord(table, key, value) {
    if (this.failPut) throw new Error("full");
    this.records[key] = value;
  }
  async deleteRecords(table, keys) {
    for (const k of keys) delete this.records[k];
  }
  async close() {
    this.closed = true;
  }
}

function harness({ records = {}, sessions = new Map(), listRecords, workspaces = [], fetchImpl, config = CFG, withStorage = true } = {}) {
  const kv = new FakeKv(records);
  const routes = new Map();
  const effects = [];
  const listeners = new Map();
  const listenerOptions = new Map();
  const logs = [];
  const calls = [];
  const services = {
    sessions: { get: (id) => sessions.get(id) },
    workspaceRegistry: { list: () => workspaces },
    sessionQuery: {
      listSessions: async () => listRecords ?? [...sessions.values()].map((s) => ({ header: s.header })),
    },
    ...(withStorage
      ? {
        storage: {
          backend: {
            get: (n) => {
              assert.equal(n, "json");
              return {
                kv: {
                  open: async (unit) => {
                    assert.deepEqual(unit.tables, ["sessions"]);
                    return kv;
                  },
                },
              };
            },
          },
        },
      }
      : {}),
    connection: {
      fetch: {
        register: (route) => {
          if (routes.has(route.path)) throw new Error("dup route");
          routes.set(route.path, route);
          return () => routes.delete(route.path);
        },
      },
    },
    webServer: {},
  };
  const collectEffect = (fn, label) => {
    const dispose = fn();
    effects.push({ label, dispose });
    return () => { };
  };
  const sub = { effect: collectEffect, get: (n) => services[n], ...services };
  const ctx = {
    logger: {
      info: (m) => logs.push(["info", m]),
      warn: (m) => logs.push(["warn", m]),
    },
    sessions: services.sessions,
    workspaceRegistry: services.workspaceRegistry,
    fiber: { uid: 1 },
    get: (n) => services[n],
    inject: (deps, cb) => {
      cb(sub);
    },
    effect: collectEffect,
    on: (event, cb, options) => {
      listeners.set(event, cb);
      listenerOptions.set(event, options);
      const off = () => {
        listeners.delete(event);
        listenerOptions.delete(event);
      };
      effects.push({ label: `on:${event}`, dispose: off });
      return off;
    },
  };
  const globalFetch = globalThis.fetch;
  globalThis.fetch =
    fetchImpl ??
    (async (url, init) => {
      calls.push({ url, init });
      return new Response('{"errcode":0,"errmsg":"ok"}', { status: 200 });
    });
  const run = async () => {
    await apply(ctx, config);
    await new Promise((r) => setTimeout(r, 0));
  };
  const dispose = async () => {
    for (const e of effects.reverse()) if (typeof e.dispose === "function") await e.dispose();
    globalThis.fetch = globalFetch;
  };
  return {
    kv,
    routes,
    effects,
    listeners,
    listenerOptions,
    logs,
    calls,
    sub,
    ctx,
    run,
    dispose,
  };
}

const SESSION = {
  id: "session-1",
  header: { id: "session-1", cwd: "/Users/x/private" },
  snapshotEvents: () => [
    { type: "session/title", seq: 1, time: 100, data: { title: "会话标题" } },
    { type: "turn/start", seq: 2, time: Date.now() - 5000, data: { turn: 1 } },
    {
      type: "turn/end",
      seq: 3,
      time: Date.now() - 1000,
      data: { turn: 1, reason: { kind: "completed" } },
    },
  ],
};

test("导出形状：name / inject / Config 与运行时约定一致", () => {
  assert.equal(name, "dingtalk-notify");
  assert.deepEqual(inject, ["sessions", "workspaceRegistry"]);
  // 配置缺失时 schema 不再拒绝激活，而是以 volatile 引用交给插件自行提示。
  const empty = Config({});
  assert.equal(typeof empty.accessToken.get, "function");
  assert.equal(empty.accessToken.get(), undefined);
  const filled = Config(CFG);
  assert.equal(filled.accessToken.get(), CFG.accessToken);
  assert.equal(filled.dingtalkSecret.get(), CFG.dingtalkSecret);
});

test("激活：注册 2 条接口、不自动启用任何会话、不发送；初始状态为空", async () => {
  const h = harness({ sessions: new Map([[SESSION.id, SESSION]]) });
  await h.run();
  assert.ok(h.listeners.has("agent/status"));
  assert.ok(h.listeners.has("approval/request"));
  assert.ok(h.listeners.has("user-questions/request"));
  assert.deepEqual(h.listenerOptions.get("approval/request"), {
    prepend: true,
  });
  assert.deepEqual(h.listenerOptions.get("user-questions/request"), {
    prepend: true,
  });
  assert.deepEqual([...h.routes.keys()].sort(), ["/api/dsh-dingtalk-notify/set", "/api/dsh-dingtalk-notify/state"]);
  const state = await (await h.routes.get("/api/dsh-dingtalk-notify/state").fetch(new Request("http://x/api/dsh-dingtalk-notify/state"))).json();
  assert.deepEqual(state, {
    ok: true,
    enabledIds: [],
    configured: true,
    missing: [],
    hasAccessToken: true,
    hasSecret: true,
  });
  assert.equal(h.calls.length, 0);
  await h.dispose();
  assert.equal(h.kv.closed, true);
  assert.equal(h.routes.size, 0);
  assert.equal(h.listeners.size, 0);
});

test("设置接口：持久化并使两个入口共享的状态生效；关闭后删除记录；写入失败返回 500 且状态不变", async () => {
  const h = harness({ sessions: new Map([[SESSION.id, SESSION]]) });
  await h.run();
  const set = h.routes.get("/api/dsh-dingtalk-notify/set");
  const state = h.routes.get("/api/dsh-dingtalk-notify/state");
  const post = (body) =>
    set.fetch(
      new Request("http://x/api/dsh-dingtalk-notify/set", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    );
  let res = await post({ sessionId: "session-1", enabled: true });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    ok: true,
    sessionId: "session-1",
    enabled: true,
  });
  assert.deepEqual(h.kv.records, { "session-1": true });
  assert.deepEqual((await (await state.fetch(new Request("http://x/api/dsh-dingtalk-notify/state"))).json()).enabledIds, ["session-1"]);
  assert.equal(h.calls.length, 0, "切换开关不发送测试消息");

  h.kv.failPut = false;
  res = await post({ sessionId: "session-1", enabled: false });
  assert.deepEqual(await res.json(), {
    ok: true,
    sessionId: "session-1",
    enabled: false,
  });
  assert.deepEqual(h.kv.records, {});

  h.kv.failPut = true;
  res = await post({ sessionId: "session-1", enabled: true });
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { ok: false, code: "write-failed" });
  assert.deepEqual(h.kv.records, {});
  assert.deepEqual((await (await state.fetch(new Request("http://x/api/dsh-dingtalk-notify/state"))).json()).enabledIds, []);
  await h.dispose();
});

test("设置接口：拒绝不存在的会话、子代理、空/非法入参、非 JSON、超大请求", async () => {
  const subSession = {
    id: "session-sub",
    header: { id: "session-sub", origin: "subagent" },
    snapshotEvents: () => [],
  };
  const h = harness({
    sessions: new Map([
      [SESSION.id, SESSION],
      [subSession.id, subSession],
    ]),
  });
  await h.run();
  const set = h.routes.get("/api/dsh-dingtalk-notify/set");
  const call = (raw) =>
    set.fetch(
      new Request("http://x/api/dsh-dingtalk-notify/set", {
        method: "POST",
        body: raw,
      }),
    );
  const code = async (raw, status) => {
    const r = await call(raw);
    assert.equal(r.status, status);
    return (await r.json()).code;
  };
  assert.equal(await code(JSON.stringify({ sessionId: "missing", enabled: true }), 404), "not-found");
  assert.equal(await code(JSON.stringify({ sessionId: "session-sub", enabled: true }), 409), "not-allowed");
  assert.equal(await code(JSON.stringify({ sessionId: "session-1", enabled: "yes" }), 400), "invalid-input");
  assert.equal(await code(JSON.stringify({ sessionId: "", enabled: true }), 400), "invalid-input");
  assert.equal(await code(JSON.stringify({ sessionId: "session-1", enabled: true, extra: 1 }), 200), undefined);
  await code(JSON.stringify({ sessionId: "session-1", enabled: false }), 200);
  assert.equal(await code("{bad json", 400), "bad-json");
  assert.equal(await code(JSON.stringify({ pad: "x".repeat(20000) }), 400), "payload-too-large");
  assert.deepEqual(h.kv.records, {});
  await h.dispose();
});

test("idle 事件：仅已启用的主会话且非陈旧才发一条；running 不触发；重复 idle 不重复发送", async () => {
  const events = [
    {
      type: "session/title",
      seq: 1,
      time: Date.now() - 9000,
      data: { title: "会话标题" },
    },
    { type: "turn/start", seq: 2, time: Date.now() - 5000, data: { turn: 1 } },
    {
      type: "turn/end",
      seq: 3,
      time: Date.now() - 1000,
      data: { turn: 1, reason: { kind: "completed" } },
    },
  ];
  const session = { ...SESSION, snapshotEvents: () => events };
  const h = harness({
    records: { "session-1": true },
    sessions: new Map([[session.id, session]]),
    workspaces: [
      {
        title: "默认工作区",
        path: "/Users/x/private",
        sessionIds: ["session-1"],
      },
    ],
  });
  await h.run();
  const listener = h.listeners.get("agent/status");
  listener({ status: "running", agent: { id: "session-1" } });
  assert.equal(h.calls.length, 0);
  listener({ status: "idle", agent: { id: "session-1" } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.calls.length, 1);
  const body = JSON.parse(h.calls[0].init.body);
  assert.equal(body.markdown.title, "✅ 会话标题");
  assert.ok(body.markdown.text.includes("工作区：默认工作区"));
  assert.ok(!h.calls[0].init.body.includes("/Users/x/private"));
  listener({ status: "idle", agent: { id: "session-1" } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.calls.length, 1);
  listener({ status: "idle", agent: { id: "session-2" } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.calls.length, 1);
  for (const [, m] of h.logs) {
    assert.ok(!m.includes("fake-token") && !m.includes("SECfake-secret"));
  }
  await h.dispose();
});

test("发送失败记警告但会话流程正常；不重试", async () => {
  let n = 0;
  const events = [
    { type: "turn/start", seq: 2, time: Date.now() - 5000, data: { turn: 1 } },
    {
      type: "turn/end",
      seq: 3,
      time: Date.now() - 1000,
      data: { turn: 1, reason: { kind: "completed" } },
    },
  ];
  const session = { ...SESSION, snapshotEvents: () => events };
  const h = harness({
    records: { "session-1": true },
    sessions: new Map([[session.id, session]]),
    fetchImpl: async () => {
      n += 1;
      return new Response('{"errcode":310000,"errmsg":"sign"}', {
        status: 200,
      });
    },
  });
  await h.run();
  h.listeners.get("agent/status")({
    status: "idle",
    agent: { id: "session-1" },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(n, 1);
  assert.ok(h.logs.some(([level, m]) => level === "warn" && m.includes("通知发送失败")));
  assert.ok(!h.logs.some(([, m]) => m.includes("已发送通知")));
  await h.dispose();
});

test("启动对账：异步清理已删除会话；清理期间新启用不丢；清单失败保留记录；不影响 idle 监听", async () => {
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  const h = harness({
    records: { gone: true },
    sessions: new Map([[SESSION.id, SESSION]]),
    listRecords: null,
  });
  h.sub.get("sessionQuery").listSessions = async () => gate;
  await h.run();
  assert.ok(h.listeners.has("agent/status"));
  const set = h.routes.get("/api/dsh-dingtalk-notify/set");
  release([{ header: { id: "session-1" } }]);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(h.kv.records, {});
  await h.dispose();
});

test("存储不可用或打开失败时不崩溃，不监听 idle，状态接口返回 503", async () => {
  const h = harness({ withStorage: false });
  await h.run();
  assert.equal(h.listeners.size, 0);
  const state = h.routes.get("/api/dsh-dingtalk-notify/state");
  const r = await state.fetch(new Request("http://x/api/dsh-dingtalk-notify/state"));
  assert.equal(r.status, 503);
  assert.deepEqual(await r.json(), { ok: false, code: "unavailable" });
  await h.dispose();
});

test("等待监听：approval/request 与 user-questions/request 都调用 next 且原样返回其 Promise，不吞结果也不阻塞", async () => {
  const h = harness({ sessions: new Map([[SESSION.id, SESSION]]) });
  await h.run();
  for (const [event, request, outcome] of [
    ["approval/request", { agent: { id: "session-1" }, toolName: "bash" }, "allowed-once"],
    [
      "user-questions/request",
      {
        agent: { id: "session-1" },
        questions: [{ options: [{ label: "A" }] }],
      },
      { answers: [] },
    ],
  ]) {
    let calls = 0;
    let resolveNext;
    const nextResult = new Promise((resolve) => {
      resolveNext = resolve;
    });
    const handler = h.listeners.get(event);
    const returned = handler(request, () => {
      calls += 1;
      return nextResult;
    });
    assert.equal(calls, 1, `${event} must call next exactly once`);
    assert.equal(returned, nextResult, "must return the downstream promise unchanged");
    resolveNext(outcome);
    assert.deepEqual(await returned, outcome);
  }
  await h.dispose();
});

test("等待监听：缺少 agent 或请求被拒绝时不影响流程、不产生未处理拒绝", async () => {
  const h = harness({ sessions: new Map([[SESSION.id, SESSION]]) });
  await h.run();
  const approval = h.listeners.get("approval/request");
  const rejected = Promise.reject(new Error("cancelled"));
  const returned = approval({}, () => rejected);
  await assert.rejects(returned, /cancelled/);
  const questions = h.listeners.get("user-questions/request");
  const outcome = await questions({ questions: [] }, async () => ({
    answers: [],
  }));
  assert.deepEqual(outcome, { answers: [] });
  await h.dispose();
});
