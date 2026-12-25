import z from "@deepseek-ai/schemastery";
import { DingtalkNotifier, UNIT, WAITING_DELAY_MS } from "./host.js";
import { questionWaitKind } from "./logic.js";
import { configStatus, validateConfig } from "./notify.js";

export const name = "dingtalk-notify";

export const inject = ["sessions", "workspaceRegistry"];

export const Config = z.object({
  accessToken: z.string().role("secret").volatile().description("钉钉机器人「WebHook地址」中 access_token= 后面的值。"),
  dingtalkSecret: z.string().role("secret").volatile().description("钉钉机器人「加签密钥」的值，以 SEC 开头。"),
});

const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MAX_BODY_BYTES = 16 * 1024;
const API_PREFIX = "/api/dsh-dingtalk-notify";

function jsonResponse(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

async function readJson(request) {
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) throw new Error("payload-too-large");
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("bad-json");
  }
}

function registerRoutes(connection, sub, getNotifier, log) {
  const register = (route) => {
    sub.effect(() => connection.fetch.register(route), "dsh-dingtalk-notify: client route");
  };
  register({
    path: `${API_PREFIX}/state`,
    methods: ["GET"],
    requestBody: "buffered",
    fetch: async () => {
      const notifier = getNotifier();
      if (!notifier) return jsonResponse({ ok: false, code: "unavailable" }, 503);
      const status = configStatus(notifier.cfg);
      return jsonResponse({
        ok: true,
        enabledIds: notifier.enabledIds(),
        configured: status.configured,
        missing: status.missing,
        hasAccessToken: status.hasAccessToken,
        hasSecret: status.hasSecret,
      });
    },
  });
  register({
    path: `${API_PREFIX}/set`,
    methods: ["POST"],
    requestBody: "buffered",
    fetch: async (request) => {
      const notifier = getNotifier();
      if (!notifier) return jsonResponse({ ok: false, code: "unavailable" }, 503);
      let body;
      try {
        body = await readJson(request);
      } catch (error) {
        const code = error?.message === "payload-too-large" ? "payload-too-large" : "bad-json";
        return jsonResponse({ ok: false, code }, 400);
      }
      const sessionId = typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
      const enabled = body?.enabled;
      if (!SESSION_ID_RE.test(sessionId) || typeof enabled !== "boolean") {
        return jsonResponse({ ok: false, code: "invalid-input" }, 400);
      }
      let records;
      try {
        records = await sub.sessionQuery.listSessions();
      } catch {
        return jsonResponse({ ok: false, code: "session-list-unavailable" }, 503);
      }
      if (!Array.isArray(records)) return jsonResponse({ ok: false, code: "session-list-unavailable" }, 503);
      const record = records.find((entry) => entry?.header?.id === sessionId);
      if (!record) return jsonResponse({ ok: false, code: "not-found" }, 404);
      const header = record.header;
      if (header.origin === "subagent" || (header.delegationDepth ?? 0) > 0) {
        return jsonResponse({ ok: false, code: "not-allowed" }, 409);
      }
      try {
        await notifier.setEnabled(sessionId, enabled);
        return jsonResponse({ ok: true, sessionId, enabled });
      } catch {
        log?.warn?.("dsh-dingtalk-notify: 会话开关写入失败，已保留原状态。");
        return jsonResponse({ ok: false, code: "write-failed" }, 500);
      }
    },
  });
}

export async function apply(ctx, rawConfig) {
  const log = ctx.logger;
  const cfg = rawConfig ?? {};
  const validation = validateConfig(cfg);
  if (!validation.ok) {
    log.warn(`dsh-dingtalk-notify: 尚未配置（${validation.error}），请在 插件 → 钉钉通知 中填写后使用。`);
  }

  let notifierRef;
  ctx.inject(["connection", "sessionQuery", "webServer"], (sub) => {
    const connection = sub.get("connection");
    if (!connection?.fetch?.register) return;
    registerRoutes(connection, sub, () => notifierRef, log);
  });

  const storage = ctx.get("storage");
  if (!storage) {
    log.warn?.("dsh-dingtalk-notify: storage 服务不可用，会话开关无法保存。");
    return;
  }
  let kv;
  try {
    const backend = storage.backend.get("json");
    if (!backend?.kv?.open) throw new Error("json-kv-unavailable");
    kv = await backend.kv.open(UNIT);
  } catch (error) {
    log.warn?.(`dsh-dingtalk-notify: 打开通知存储失败：${error?.message ?? String(error)}`);
    return;
  }

  const notifier = new DingtalkNotifier({
    kv,
    cfg: {
      accessToken: cfg.accessToken,
      dingtalkSecret: cfg.dingtalkSecret,
    },
    sessions: ctx.sessions,
    workspaceRegistry: ctx.workspaceRegistry,
    sessionQuery: {
      listSessions: (...args) => {
        const service = ctx.get("sessionQuery");
        if (!service) return Promise.reject(new Error("session-query-unavailable"));
        return service.listSessions(...args);
      },
    },
    log,
    now: () => Date.now(),
    waitingDelayMs: WAITING_DELAY_MS,
  });
  notifierRef = notifier;
  if (ctx.fiber?.uid === null) {
    await notifier.close();
    notifierRef = undefined;
    return;
  }

  ctx.effect(
    () => async () => {
      notifierRef = undefined;
      await notifier.close();
    },
    "dsh-dingtalk-notify: notifier",
  );
  if (ctx.fiber?.uid === null) {
    await notifier.close();
    return;
  }

  try {
    await notifier.load();
  } catch (error) {
    log.warn?.(`dsh-dingtalk-notify: 读取通知存储失败：${error?.message ?? String(error)}`);
    await notifier.close();
    notifierRef = undefined;
    return;
  }
  if (ctx.fiber?.uid === null) {
    await notifier.close();
    return;
  }

  ctx.on("agent/status", (payload) => {
    if (payload?.status !== "idle") return;
    const sessionId = payload.agent?.id;
    if (typeof sessionId !== "string" || !notifier.isEnabled(sessionId)) return;
    void notifier.notifyOnIdle(sessionId).catch((error) => {
      log.warn?.(`dsh-dingtalk-notify: 处理 idle 通知出错：${error?.message ?? String(error)}`);
    });
  });

  const observeWaiting = (sessionId, kind, settlement) => {
    try {
      notifier.trackWaiting(sessionId, kind, settlement);
    } catch (error) {
      log.warn?.(`dsh-dingtalk-notify: 记录等待通知失败：${error?.message ?? String(error)}`);
    }
  };
  ctx.on(
    "approval/request",
    (req, next) => {
      const pending = next();
      observeWaiting(req?.agent?.id, "approval", pending);
      return pending;
    },
    { prepend: true },
  );
  ctx.on(
    "user-questions/request",
    (req, next) => {
      const pending = next();
      observeWaiting(req?.agent?.id, questionWaitKind(req), pending);
      return pending;
    },
    { prepend: true },
  );

  void notifier.reconcileOnce().catch(() => { });
  log.info?.("dsh-dingtalk-notify: 就绪（仅钉钉，单会话手动启用，idle 与等待用户操作时通知）。");
}
