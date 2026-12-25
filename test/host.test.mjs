import test from "node:test";
import assert from "node:assert/strict";
import { DingtalkNotifier, STALE_MS, UNIT, WAITING_DELAY_MS } from "../host.js";
import { isSubagent, latestTurnEnd, questionWaitKind, rootSessionId, sessionTitleOf, workspaceTitleFor, staleSessionIds } from "../logic.js";

const CFG = {
  accessToken: "fake-token",
  dingtalkSecret: "SECfake-secret",
};

class MemoryKv {
  constructor(records = {}) {
    this.records = { ...records };
    this.closed = false;
    this.failPut = false;
    this.failDelete = false;
    this.puts = [];
  }
  async loadAll() {
    return { tables: { sessions: { ...this.records } }, global: null };
  }
  async putRecord(table, key, value) {
    assert.equal(table, "sessions");
    if (this.failPut) throw new Error("disk full");
    this.puts.push([key, value]);
    this.records[key] = value;
  }
  async deleteRecords(table, keys) {
    assert.equal(table, "sessions");
    if (this.failDelete) throw new Error("disk error");
    let changed = false;
    for (const key of keys)
      if (key in this.records) {
        delete this.records[key];
        changed = true;
      }
    if (!changed) return;
  }
  async close() {
    this.closed = true;
  }
}

function makeSession(id, { events = [], origin, delegationDepth } = {}) {
  return {
    id,
    header: {
      id,
      origin,
      ...(delegationDepth === undefined ? {} : { delegationDepth }),
    },
    snapshotEvents: () => events,
  };
}

function turnEvents({ seq = 1, time, start, turn = 2, reason = "completed" } = {}) {
  const events = [];
  if (start !== undefined)
    events.push({
      type: "turn/start",
      seq: seq - 1,
      time: start,
      data: { turn },
    });
  events.push({
    type: "turn/end",
    seq,
    time,
    data: { turn, reason: { kind: reason } },
  });
  return events;
}

function setup({ kv = new MemoryKv(), sessions = new Map(), records, workspaces = [], now = 1_000_000, fetch, waitingDelayMs = 0 } = {}) {
  const logs = [];
  const log = {
    info: (m) => logs.push(["info", m]),
    warn: (m) => logs.push(["warn", m]),
  };
  const calls = [];
  const fetchImpl =
    fetch ??
    (async (url, init) => {
      calls.push({ url, init });
      return new Response('{"errcode":0,"errmsg":"ok"}', { status: 200 });
    });
  const notifier = new DingtalkNotifier({
    kv,
    cfg: CFG,
    sessions: { get: (id) => sessions.get(id) },
    workspaceRegistry: { list: () => workspaces },
    sessionQuery: {
      listSessions: async () =>
        records ??
        [...sessions.values()].map((s) => ({
          header: s.header,
          live: true,
          persisted: true,
        })),
    },
    log,
    fetchImpl,
    now: () => now,
    waitingDelayMs,
  });
  return { notifier, kv, logs, calls };
}

test("全新状态：默认全部关闭", async () => {
  const { notifier } = setup();
  await notifier.load();
  assert.deepEqual(notifier.enabledIds(), []);
  assert.equal(notifier.isEnabled("session-a"), false);
});

test("开关持久化：启用写入 true，关闭删除记录；写入失败不改变内存状态", async () => {
  const kv = new MemoryKv();
  const { notifier } = setup({ kv });
  await notifier.load();
  await notifier.setEnabled("session-a", true);
  assert.equal(notifier.isEnabled("session-a"), true);
  assert.deepEqual(kv.records, { "session-a": true });

  kv.failPut = true;
  await assert.rejects(notifier.setEnabled("session-b", true), /disk full/);
  assert.equal(notifier.isEnabled("session-b"), false, "失败不能假装已启用");

  kv.failDelete = true;
  await assert.rejects(notifier.setEnabled("session-a", false), /disk error/);
  assert.equal(notifier.isEnabled("session-a"), true, "取消失败仍保持开启");

  kv.failDelete = false;
  await notifier.setEnabled("session-a", false);
  assert.equal(notifier.isEnabled("session-a"), false);
  assert.deepEqual(kv.records, {});

  const { notifier: second } = setup({ kv });
  await second.load();
  assert.deepEqual(second.enabledIds(), []);
});

test("重新加载保留已启用会话；存储里只有 true 才算开启", async () => {
  const kv = new MemoryKv({
    "session-on": true,
    "session-off": false,
    "session-weird": "yes",
  });
  const { notifier } = setup({ kv });
  await notifier.load();
  assert.deepEqual(notifier.enabledIds(), ["session-on"]);
});

test("关闭的会话在 idle 时不发送任何请求", async () => {
  const events = turnEvents({ time: 1_000_000, start: 990_000 });
  const session = makeSession("session-off", { events });
  let fetched = 0;
  const { notifier } = setup({
    sessions: new Map([[session.id, session]]),
    fetch: async () => {
      fetched += 1;
      return new Response("{}");
    },
  });
  await notifier.load();
  const result = await notifier.notifyOnIdle("session-off");
  assert.equal(result.sent, false);
  assert.equal(result.reason, "disabled");
  assert.equal(fetched, 0);
});

test("已启用主会话：idle 时发一条，内容取标题/工作区名称/耗时/回合，不带任何路径或回复正文", async () => {
  const events = [
    {
      type: "session/title",
      seq: 1,
      time: 900_000,
      data: { title: "整理本周计划" },
    },
    ...turnEvents({
      seq: 3,
      time: 1_000_000,
      start: 866_000,
      turn: 2,
      reason: "completed",
    }),
    {
      type: "assistant/message",
      seq: 4,
      time: 999_000,
      data: {
        message: { content: [{ type: "text", text: "机密回复正文不应发送" }] },
      },
    },
  ];
  const session = makeSession("session-on", { events });
  const workspaces = [
    {
      id: "w1",
      title: "默认工作区",
      path: "~/secret-project",
      sessionIds: ["session-on"],
    },
  ];
  const { notifier, calls } = setup({
    kv: new MemoryKv({ "session-on": true }),
    sessions: new Map([[session.id, session]]),
    workspaces,
  });
  await notifier.load();
  const r = await notifier.notifyOnIdle("session-on");
  assert.equal(r.sent, true);
  assert.equal(calls.length, 1);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.msgtype, "markdown");
  assert.equal(body.markdown.title, "✅ 整理本周计划");
  assert.equal(body.markdown.text, "### ✅ 整理本周计划\n\n- 会话：整理本周计划\n- 工作区：默认工作区\n- 耗时：2 分 14 秒\n- 回合：第 2 轮\n- 时间：" + new Date(1_000_000).toLocaleString("zh-CN", { hour12: false }));
  assert.ok(!calls[0].init.body.includes("机密回复正文"));
  assert.ok(!calls[0].init.body.includes("~/"));
  assert.ok(!calls[0].init.body.includes("secret-project"));
  assert.ok(calls[0].url.startsWith("https://oapi.dingtalk.com/robot/send?access_token=fake-token&timestamp=1000000&sign="));
});

test("同一回合只通知一次；下一回合结束再通知", async () => {
  const events = turnEvents({ seq: 5, time: 1_000_000, start: 990_000 });
  const session = makeSession("session-on", { events });
  const { notifier, calls } = setup({
    kv: new MemoryKv({ "session-on": true }),
    sessions: new Map([[session.id, session]]),
  });
  await notifier.load();
  assert.equal((await notifier.notifyOnIdle("session-on")).sent, true);
  assert.equal((await notifier.notifyOnIdle("session-on")).reason, "duplicate");
  assert.equal(calls.length, 1);
  events.push({
    type: "turn/start",
    seq: 6,
    time: 1_001_000,
    data: { turn: 2 },
  });
  events.push({
    type: "turn/end",
    seq: 7,
    time: 1_005_000,
    data: { turn: 2, reason: { kind: "error" } },
  });
  assert.equal((await notifier.notifyOnIdle("session-on")).sent, true);
  assert.equal(calls.length, 2);
  assert.ok(JSON.parse(calls[1].init.body).markdown.title.startsWith("❌ "));
  assert.ok(!JSON.parse(calls[1].init.body).markdown.text.includes("任务出错"));
});

test("子代理会话永不发送（origin=subagent 或 delegationDepth>0）", async () => {
  for (const options of [{ origin: "subagent" }, { delegationDepth: 1 }]) {
    const events = turnEvents({ time: 1_000_000, start: 990_000 });
    const session = makeSession("session-sub", { events, ...options });
    const { notifier, calls } = setup({
      kv: new MemoryKv({ "session-sub": true }),
      sessions: new Map([[session.id, session]]),
    });
    await notifier.load();
    const r = await notifier.notifyOnIdle("session-sub");
    assert.equal(r.sent, false);
    assert.equal(calls.length, 0);
  }
});

test("forked 原因不发送", async () => {
  const events = turnEvents({
    time: 1_000_000,
    start: 990_000,
    reason: "forked",
  });
  const session = makeSession("session-on", { events });
  const { notifier, calls } = setup({
    kv: new MemoryKv({ "session-on": true }),
    sessions: new Map([[session.id, session]]),
  });
  await notifier.load();
  const r = await notifier.notifyOnIdle("session-on");
  assert.equal(r.sent, false);
  assert.equal(r.reason, "no-notifiable-turn");
  assert.equal(calls.length, 0);
});

test("陈旧的 turn/end（超过 STALE_MS）不补发", async () => {
  const events = turnEvents({ time: 1_000_000 - STALE_MS - 1, start: 990_000 });
  const session = makeSession("session-on", { events });
  const { notifier, calls } = setup({
    kv: new MemoryKv({ "session-on": true }),
    sessions: new Map([[session.id, session]]),
  });
  await notifier.load();
  const r = await notifier.notifyOnIdle("session-on");
  assert.equal(r.reason, "stale");
  assert.equal(calls.length, 0);
});

test("没有 turn/end 或会话不存在时不发送", async () => {
  const session = makeSession("session-on", { events: [] });
  const { notifier, calls } = setup({
    kv: new MemoryKv({ "session-on": true }),
    sessions: new Map([[session.id, session]]),
  });
  await notifier.load();
  assert.equal((await notifier.notifyOnIdle("session-on")).reason, "no-notifiable-turn");
  assert.equal((await notifier.notifyOnIdle("session-missing")).sent, false);
  assert.equal(calls.length, 0);
});

test("缺少配置时不发请求，并给出非成功结果", async () => {
  const events = turnEvents({ time: 1_000_000, start: 990_000 });
  const session = makeSession("session-on", { events });
  const logs = [];
  const calls = [];
  const notifier = new DingtalkNotifier({
    kv: new MemoryKv({ "session-on": true }),
    cfg: { accessToken: "", dingtalkSecret: "" },
    sessions: { get: () => session },
    workspaceRegistry: { list: () => [] },
    sessionQuery: { listSessions: async () => [] },
    log: { info() { }, warn: (m) => logs.push(m) },
    fetchImpl: async (...a) => {
      calls.push(a);
      return new Response("{}");
    },
    now: () => 1_000_000,
  });
  await notifier.load();
  const r = await notifier.notifyOnIdle("session-on");
  assert.equal(r.sent, false);
  assert.equal(r.reason, "not-configured");
  assert.equal(calls.length, 0);
  assert.ok(logs.some((m) => m.includes("缺少配置")));
});

test("发送失败只记警告、不影响调用方（不抛出）", async () => {
  const events = turnEvents({ time: 1_000_000, start: 990_000 });
  const session = makeSession("session-on", { events });
  const { notifier, logs } = setup({
    kv: new MemoryKv({ "session-on": true }),
    sessions: new Map([[session.id, session]]),
    fetch: async () => {
      throw new Error("network down");
    },
  });
  await notifier.load();
  const r = await notifier.notifyOnIdle("session-on");
  assert.equal(r.sent, false);
  assert.equal(r.reason, "send-failed");
  assert.ok(logs.some(([level, m]) => level === "warn" && m.includes("通知发送失败")));
  for (const [, m] of logs) {
    assert.ok(!m.includes("fake-token"));
    assert.ok(!m.includes("SECfake-secret"));
  }
  assert.equal((await notifier.notifyOnIdle("session-on")).reason, "duplicate");
});

test("启动对账：只清理完整清单里不存在的 id，保留仍在的；归档/未加载的会话仍在清单里所以保留", async () => {
  const kv = new MemoryKv({
    live: true,
    "persisted-archived": true,
    deleted: true,
  });
  const { notifier } = setup({
    kv,
    records: [
      { header: { id: "live" }, live: true, persisted: true },
      { header: { id: "persisted-archived" }, live: false, persisted: true },
    ],
  });
  await notifier.load();
  const { removed } = await notifier.reconcileOnce();
  assert.deepEqual(removed, ["deleted"]);
  assert.deepEqual(kv.records, { live: true, "persisted-archived": true });
  assert.deepEqual(notifier.enabledIds().sort(), ["live", "persisted-archived"]);
});

test("启动对账失败或清单异常时不清理任何记录", async () => {
  const kv = new MemoryKv({ a: true, b: true });
  const logs = [];
  const notifier = new DingtalkNotifier({
    kv,
    cfg: CFG,
    sessions: { get: () => undefined },
    workspaceRegistry: { list: () => [] },
    sessionQuery: {
      listSessions: async () => {
        throw new Error("persistence unavailable");
      },
    },
    log: { info() { }, warn: (m) => logs.push(m) },
    fetchImpl: async () => new Response("{}"),
    now: () => 0,
  });
  await notifier.load();
  assert.deepEqual((await notifier.reconcileOnce()).removed, []);
  assert.deepEqual(kv.records, { a: true, b: true });
  assert.ok(logs.some((m) => m.includes("启动对账跳过")));

  const bad = new DingtalkNotifier({
    kv,
    cfg: CFG,
    sessions: { get: () => undefined },
    workspaceRegistry: { list: () => [] },
    sessionQuery: { listSessions: async () => null },
    log: { info() { }, warn: (m) => logs.push(m) },
    fetchImpl: async () => new Response("{}"),
    now: () => 0,
  });
  await bad.load();
  assert.deepEqual((await bad.reconcileOnce()).removed, []);
  assert.deepEqual(kv.records, { a: true, b: true });
});

test("对账只执行一次、且与开关写入串行：不会删掉对账期间新启用的会话", async () => {
  const kv = new MemoryKv({ deleted: true });
  let releaseList;
  const listPromise = new Promise((resolve) => {
    releaseList = resolve;
  });
  const logs = [];
  const notifier = new DingtalkNotifier({
    kv,
    cfg: CFG,
    sessions: { get: () => undefined },
    workspaceRegistry: { list: () => [] },
    sessionQuery: { listSessions: async () => listPromise },
    log: { info: () => { }, warn: (m) => logs.push(m) },
    fetchImpl: async () => new Response("{}"),
    now: () => 0,
  });
  await notifier.load();
  const reconciling = notifier.reconcileOnce();
  const enabling = notifier.setEnabled("deleted", true);
  releaseList([{ header: { id: "live" } }]);
  const { removed } = await reconciling;
  await enabling;
  assert.deepEqual(removed, [], "对账不能删掉之后重新启用的会话");
  assert.equal(notifier.isEnabled("deleted"), true);
  assert.deepEqual(kv.records, { deleted: true });
});

test("close 幂等：等待排队写入并关闭 kv", async () => {
  const kv = new MemoryKv();
  const { notifier } = setup({ kv });
  await notifier.load();
  const p = notifier.setEnabled("s", true);
  await notifier.close();
  await p;
  assert.equal(kv.closed, true);
  await assert.rejects(notifier.setEnabled("t", true), /closed/);
  await notifier.close();
});

test("纯函数：latestTurnEnd / sessionTitleOf / workspaceTitleFor / staleSessionIds / isSubagent", () => {
  const events = [
    { type: "session/title", seq: 1, time: 1, data: { title: "旧标题" } },
    { type: "turn/start", seq: 2, time: 100, data: { turn: 1 } },
    {
      type: "turn/end",
      seq: 3,
      time: 200,
      data: { turn: 1, reason: { kind: "completed" } },
    },
    { type: "session/title", seq: 4, time: 300, data: { title: "新标题" } },
    { type: "turn/start", seq: 5, time: 400, data: { turn: 2 } },
    {
      type: "turn/end",
      seq: 6,
      time: 900,
      data: { turn: 2, reason: { kind: "aborted" } },
    },
  ];
  assert.deepEqual(latestTurnEnd(events), {
    seq: 6,
    time: 900,
    turn: 2,
    reason: "aborted",
    startTime: 400,
  });
  assert.equal(sessionTitleOf(events), "新标题");
  assert.equal(latestTurnEnd([]), undefined);
  assert.equal(sessionTitleOf([]), undefined);
  assert.equal(latestTurnEnd([{ type: "turn/end", seq: 1, time: 2, data: { turn: 1 } }]).reason, "completed");
  assert.equal(workspaceTitleFor([{ title: "工作区", path: "/p", sessionIds: ["s1"] }], "s1"), "工作区");
  assert.equal(workspaceTitleFor([{ title: "/p", path: "/p", sessionIds: ["s1"] }], "s1"), undefined);
  assert.equal(workspaceTitleFor([{ title: "C:\\proj", sessionIds: ["s1"] }], "s1"), undefined);
  assert.equal(workspaceTitleFor([{ title: "任务/项目 A", sessionIds: ["s1"] }], "s1"), "任务/项目 A");
  assert.equal(workspaceTitleFor([{ title: "", path: "/p", sessionIds: ["s1"] }], "s1"), undefined);
  assert.equal(workspaceTitleFor([{ title: "其他", sessionIds: ["s2"] }], "s1"), undefined);
  assert.equal(workspaceTitleFor(null, "s1"), undefined);
  assert.deepEqual(staleSessionIds(["a", "b", "c"], ["b", "c", "d"]), ["a"]);
  assert.deepEqual(staleSessionIds([], []), []);
  assert.equal(isSubagent({ header: { origin: "subagent" } }), true);
  assert.equal(isSubagent({ header: { delegationDepth: 2 } }), true);
  assert.equal(isSubagent({ header: {} }), false);
  assert.equal(isSubagent(null), false);
});

test("存储单元描述符合命名约束、仅一张 sessions 表", () => {
  assert.match(UNIT.name, /^[a-z][a-z0-9_]*$/);
  assert.deepEqual(UNIT.tables, ["sessions"]);
  assert.equal(UNIT.version, 1);
  assert.equal(UNIT.hasGlobal, false);
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("等待通知：已启用会话等待超过延迟才发，文案只有类别、工作区名称与时间，不带审批内容", async () => {
  const events = [
    {
      type: "session/title",
      seq: 1,
      time: 900_000,
      data: { title: "整理本周计划" },
    },
  ];
  const session = makeSession("session-on", { events });
  const workspaces = [
    {
      id: "w1",
      title: "默认工作区",
      path: "~/secret",
      sessionIds: ["session-on"],
    },
  ];
  const { notifier, calls } = setup({
    kv: new MemoryKv({ "session-on": true }),
    sessions: new Map([[session.id, session]]),
    workspaces,
    waitingDelayMs: 15,
  });
  await notifier.load();
  const pending = deferred();
  notifier.trackWaiting("session-on", "approval", pending.promise);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls.length, 1);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.markdown.title, "⏳ 整理本周计划");
  assert.equal(body.markdown.text, "### ⏳ 整理本周计划\n\n- 等待授权\n- 工作区：默认工作区\n- 时间：" + new Date(1_000_000).toLocaleString("zh-CN", { hour12: false }));
  assert.ok(!calls[0].init.body.includes("~/"));
  assert.ok(!calls[0].init.body.includes("secret"));
  pending.resolve("allowed-once");
});

test("等待通知：延迟内解决就不发，随后新的等待重新计时", async () => {
  const session = makeSession("session-on", {
    events: [{ type: "session/title", seq: 1, time: 0, data: { title: "t" } }],
  });
  const { notifier, calls } = setup({
    kv: new MemoryKv({ "session-on": true }),
    sessions: new Map([[session.id, session]]),
    waitingDelayMs: 25,
  });
  await notifier.load();
  const first = deferred();
  notifier.trackWaiting("session-on", "approval", first.promise);
  first.resolve("rejected");
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(calls.length, 0);

  const second = deferred();
  notifier.trackWaiting("session-on", "choice", second.promise);
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(calls.length, 1);
  assert.ok(JSON.parse(calls[0].init.body).markdown.text.includes("- 等待你的选择"));
  second.resolve({ answers: [] });
});

test("等待通知：共用会话开关；关闭的会话不发，等待期间关闭也不发", async () => {
  const session = makeSession("session-on", { events: [] });
  const { notifier, calls } = setup({
    kv: new MemoryKv(),
    sessions: new Map([[session.id, session]]),
    waitingDelayMs: 10,
  });
  await notifier.load();
  const p1 = deferred();
  notifier.trackWaiting("session-on", "answer", p1.promise);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls.length, 0, "未启用的会话不发");

  await notifier.setEnabled("session-on", true);
  const p2 = deferred();
  notifier.trackWaiting("session-on", "answer", p2.promise);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls.length, 1);
  p2.resolve({});
  await new Promise((r) => setTimeout(r, 5));
  const p3 = deferred();
  notifier.trackWaiting("session-on", "approval", p3.promise);
  await notifier.setEnabled("session-on", false);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls.length, 1, "等待期间关闭开关后不发");
  p1.resolve({});
  p3.resolve({});
});

test("等待通知：同一根会话的并发等待只发一条并合并类别；全部结束后的新等待重新通知", async () => {
  const session = makeSession("session-on", {
    events: [{ type: "session/title", seq: 1, time: 0, data: { title: "t" } }],
  });
  const { notifier, calls } = setup({
    kv: new MemoryKv({ "session-on": true }),
    sessions: new Map([[session.id, session]]),
    waitingDelayMs: 15,
  });
  await notifier.load();
  const a = deferred();
  const b = deferred();
  notifier.trackWaiting("session-on", "approval", a.promise);
  notifier.trackWaiting("session-on", "choice", b.promise);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls.length, 1);
  assert.ok(JSON.parse(calls[0].init.body).markdown.text.includes("- 等待你的操作"), "类别不同时用兜底文案");
  a.resolve("rejected");
  b.resolve({ answers: [] });
  await new Promise((r) => setTimeout(r, 5));
  const c = deferred();
  notifier.trackWaiting("session-on", "answer", c.promise);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls.length, 2);
  c.resolve({});
});

test("等待通知：每个请求各自计时，早先请求解决后后到的请求重新等满延迟", async () => {
  const session = makeSession("session-on", {
    events: [{ type: "session/title", seq: 1, time: 0, data: { title: "t" } }],
  });
  const { notifier, calls } = setup({
    kv: new MemoryKv({ "session-on": true }),
    sessions: new Map([[session.id, session]]),
    waitingDelayMs: 40,
  });
  await notifier.load();
  const first = deferred();
  const second = deferred();
  notifier.trackWaiting("session-on", "approval", first.promise);
  await new Promise((r) => setTimeout(r, 25));
  first.resolve("rejected");
  notifier.trackWaiting("session-on", "choice", second.promise);
  await new Promise((r) => setTimeout(r, 22));
  assert.equal(calls.length, 0);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls.length, 1);
  second.resolve({ answers: [] });
});

test("等待通知：子代理的等待归并到根会话，用根会话的开关、标题与工作区名称", async () => {
  const root = makeSession("root", {
    events: [{ type: "session/title", seq: 1, time: 0, data: { title: "根会话标题" } }],
  });
  const child = makeSession("child", {
    events: [{ type: "session/title", seq: 1, time: 0, data: { title: "子代理标题" } }],
    origin: "subagent",
    delegationDepth: 1,
  });
  child.header.parentSession = "root";
  const grandchild = makeSession("grandchild", {
    events: [],
    origin: "subagent",
    delegationDepth: 2,
  });
  grandchild.header.parentSession = "child";
  const workspaces = [{ title: "根工作区", path: "/x", sessionIds: ["root"] }];
  const { notifier, calls } = setup({
    kv: new MemoryKv({ root: true }),
    sessions: new Map([
      [root.id, root],
      [child.id, child],
      [grandchild.id, grandchild],
    ]),
    workspaces,
    waitingDelayMs: 10,
  });
  await notifier.load();
  const pending = deferred();
  notifier.trackWaiting("grandchild", "approval", pending.promise);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(calls.length, 1);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.markdown.title, "⏳ 根会话标题");
  assert.ok(body.markdown.text.includes("- 工作区：根工作区"));
  assert.ok(body.markdown.text.includes("- 等待授权"));
  pending.resolve("allowed-once");

  await notifier.setEnabled("root", false);
  const p2 = deferred();
  notifier.trackWaiting("child", "approval", p2.promise);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(calls.length, 1);
  p2.resolve("rejected");
});

test("等待通知：重载不补报（不扫描历史等待）；关闭后取消计时器不再发", async () => {
  const session = makeSession("session-on", {
    events: [{ type: "session/title", seq: 1, time: 0, data: { title: "t" } }],
  });
  const { notifier, calls } = setup({
    kv: new MemoryKv({ "session-on": true }),
    sessions: new Map([[session.id, session]]),
    waitingDelayMs: 15,
  });
  await notifier.load();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls.length, 0);
  const pending = deferred();
  notifier.trackWaiting("session-on", "approval", pending.promise);
  await notifier.close();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls.length, 0);
  pending.resolve("cancelled");
});

test("等待通知：缺少配置记警告但不发；waitingDelayMs 默认导出", async () => {
  assert.equal(WAITING_DELAY_MS, 3000);
  const session = makeSession("session-on", { events: [] });
  const logs = [];
  const calls = [];
  const notifier = new DingtalkNotifier({
    kv: new MemoryKv({ "session-on": true }),
    cfg: { accessToken: "", dingtalkSecret: "" },
    sessions: { get: () => session },
    workspaceRegistry: { list: () => [] },
    sessionQuery: { listSessions: async () => [] },
    log: { info() { }, warn: (m) => logs.push(m) },
    fetchImpl: async (...a) => {
      calls.push(a);
      return new Response("{}");
    },
    now: () => 0,
    waitingDelayMs: 10,
  });
  await notifier.load();
  const pending = deferred();
  notifier.trackWaiting("session-on", "approval", pending.promise);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(calls.length, 0);
  assert.ok(logs.some((m) => m.includes("缺少配置")));
  pending.resolve("rejected");
});

test("纯函数：等待类别与根会话解析", () => {
  assert.equal(questionWaitKind({ questions: [{ intent: { kind: "approval" } }] }), "question-approval");
  assert.equal(questionWaitKind({ questions: [{ intent: { kind: "plan-review" } }] }), "plan-review");
  assert.equal(
    questionWaitKind({
      questions: [{ options: [{ label: "A" }] }, { options: [{ label: "B" }] }],
    }),
    "choice",
  );
  assert.equal(
    questionWaitKind({
      questions: [{ options: [{ label: "A" }] }, { question: "free" }],
    }),
    "answer",
  );
  assert.equal(questionWaitKind({ questions: [{}, {}] }), "answer");
  assert.equal(
    questionWaitKind({
      questions: [{ intent: { kind: "approval" } }, { intent: { kind: "plan-review" } }],
    }),
    "generic",
  );
  assert.equal(questionWaitKind({ questions: [{ intent: { kind: "other" } }] }), "generic");
  assert.equal(questionWaitKind({}), "generic");
  assert.equal(questionWaitKind(null), "generic");

  const headers = new Map([
    ["root", { id: "root" }],
    [
      "child",
      {
        id: "child",
        origin: "subagent",
        delegationDepth: 1,
        parentSession: "root",
      },
    ],
    [
      "grandchild",
      {
        id: "grandchild",
        origin: "subagent",
        delegationDepth: 2,
        parentSession: "child",
      },
    ],
    ["orphan", { id: "orphan", origin: "subagent", delegationDepth: 1 }],
    [
      "missing-parent",
      {
        id: "missing-parent",
        origin: "subagent",
        delegationDepth: 1,
        parentSession: "nope",
      },
    ],
  ]);
  const headerOf = (id) => headers.get(id);
  assert.equal(rootSessionId("root", headerOf), "root");
  assert.equal(rootSessionId("grandchild", headerOf), "root");
  assert.equal(rootSessionId("orphan", headerOf), "orphan");
  assert.equal(rootSessionId("missing-parent", headerOf), "missing-parent");
  const loop = new Map([
    ["a", { id: "a", origin: "subagent", parentSession: "b" }],
    ["b", { id: "b", origin: "subagent", parentSession: "a" }],
  ]);
  assert.equal(
    rootSessionId("a", (id) => loop.get(id)),
    "b",
  );
});
