import { NOTIFIABLE_REASONS, buildMessage, buildWaitingMessage, deliver, readConfig, validateConfig } from "./notify.js";
import { isSubagent, latestTurnEnd, rootSessionId, sessionTitleOf, workspaceTitleFor, staleSessionIds } from "./logic.js";

export const STALE_MS = 120000;

export const WAITING_DELAY_MS = 3000;

export const UNIT = Object.freeze({
  name: "dsh_dingtalk_notify",
  version: 1,
  tables: ["sessions"],
  hasGlobal: false,
});

export class DingtalkNotifier {
  constructor({ kv, cfg, sessions, workspaceRegistry, sessionQuery, log, fetchImpl, now = () => Date.now(), waitingDelayMs = WAITING_DELAY_MS, setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout }) {
    this.kv = kv;
    this.cfg = cfg;
    this.sessions = sessions;
    this.workspaceRegistry = workspaceRegistry;
    this.sessionQuery = sessionQuery;
    this.log = log;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.waitingDelayMs = waitingDelayMs;
    this.setTimeoutImpl = setTimeoutImpl;
    this.clearTimeoutImpl = clearTimeoutImpl;
    this.enabled = new Set();
    this.revision = 0;
    this.enabledAt = new Map();
    this.handled = new Map();
    this.waiting = new Map();
    this.waitingSeq = 0;
    this.closed = false;
    this.chain = Promise.resolve();
  }

  async load() {
    const snapshot = await this.kv.loadAll();
    const records = snapshot?.tables?.sessions ?? {};
    for (const [id, value] of Object.entries(records)) {
      if (value === true) {
        this.enabled.add(id);
        this.enabledAt.set(id, 0);
      }
    }
  }

  enabledIds() {
    return [...this.enabled];
  }

  isEnabled(sessionId) {
    return this.enabled.has(sessionId);
  }

  enqueue(run) {
    const result = this.chain.then(run, run);
    this.chain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  setEnabled(sessionId, next) {
    if (this.closed) return Promise.reject(new Error("notifier closed"));
    return this.enqueue(async () => {
      if (next) await this.kv.putRecord("sessions", sessionId, true);
      else await this.kv.deleteRecords("sessions", [sessionId]);
      this.revision += 1;
      if (next) {
        this.enabled.add(sessionId);
        this.enabledAt.set(sessionId, this.revision);
      } else {
        this.enabled.delete(sessionId);
        this.enabledAt.delete(sessionId);
      }
      return next;
    });
  }

  async reconcileOnce() {
    if (this.closed) return { removed: [] };
    const snapshot = [...this.enabled].map((id) => [id, this.enabledAt.get(id) ?? 0]);
    try {
      const records = await this.sessionQuery.listSessions();
      if (!Array.isArray(records)) {
        this.log?.warn?.("dsh-dingtalk-notify: 启动对账跳过：会话清单格式异常。");
        return { removed: [] };
      }
      const existing = new Set(records.map((record) => record?.header?.id).filter((id) => typeof id === "string"));
      const stale = staleSessionIds(
        snapshot.map(([id]) => id),
        existing,
      );
      if (stale.length === 0) return { removed: [] };
      const removed = await this.enqueue(async () => {
        if (this.closed) return [];
        const still = stale.filter((id) => this.enabled.has(id) && this.enabledAt.get(id) === snapshot.find(([sid]) => sid === id)?.[1]);
        if (still.length === 0) return [];
        await this.kv.deleteRecords("sessions", still);
        for (const id of still) {
          this.enabled.delete(id);
          this.enabledAt.delete(id);
        }
        return still;
      });
      if (removed.length > 0) this.log?.info?.(`dsh-dingtalk-notify: 启动对账清理了 ${removed.length} 条已删除会话的记录。`);
      return { removed };
    } catch (error) {
      this.log?.warn?.(`dsh-dingtalk-notify: 启动对账跳过：${error?.message ?? String(error)}`);
      return { removed: [] };
    }
  }

  hasCredentials() {
    return validateConfig(this.cfg).ok;
  }

  currentConfig() {
    return readConfig(this.cfg);
  }

  resolveWaitingSession(sessionId) {
    const headerOf = (id) => {
      try {
        return this.sessions.get(id)?.header;
      } catch {
        return undefined;
      }
    };
    let session;
    try {
      session = this.sessions.get(sessionId);
    } catch {
      session = undefined;
    }
    if (!session) return undefined;
    const rootId = rootSessionId(sessionId, headerOf);
    let rootSession = session;
    if (rootId !== sessionId) {
      try {
        rootSession = this.sessions.get(rootId) ?? session;
      } catch {
        rootSession = session;
      }
    }
    return { rootId, rootSession };
  }

  trackWaiting(sessionId, kind, settlement) {
    if (this.closed) return;
    if (typeof sessionId !== "string" || sessionId.length === 0) return;
    const resolved = this.resolveWaitingSession(sessionId);
    if (!resolved) return;
    const { rootId, rootSession } = resolved;
    if (!this.isEnabled(rootId)) return;
    let episode = this.waiting.get(rootId);
    if (!episode) {
      episode = { pending: new Map(), notified: false, session: rootSession };
      this.waiting.set(rootId, episode);
    } else if (!episode.session && rootSession) {
      episode.session = rootSession;
    }
    const entryId = (this.waitingSeq += 1);
    const entry = { kind: kind ?? "generic", timer: null };
    episode.pending.set(entryId, entry);
    if (!episode.notified) {
      entry.timer = this.setTimeoutImpl(() => {
        entry.timer = null;
        if (this.waiting.get(rootId) !== episode || !episode.pending.has(entryId)) return;
        void this.fireWaiting(rootId).catch((error) => {
          this.log?.warn?.(`dsh-dingtalk-notify: 等待通知处理出错：${error?.message ?? String(error)}`);
        });
      }, this.waitingDelayMs);
    }
    const settle = () => {
      const current = this.waiting.get(rootId);
      if (current !== episode) return;
      const pendingEntry = current.pending.get(entryId);
      if (pendingEntry?.timer !== null && pendingEntry?.timer !== undefined) {
        this.clearTimeoutImpl(pendingEntry.timer);
        pendingEntry.timer = null;
      }
      current.pending.delete(entryId);
      if (current.pending.size === 0) {
        this.waiting.delete(rootId);
      }
    };
    Promise.resolve(settlement).then(settle, settle);
  }

  async fireWaiting(rootId) {
    const episode = this.waiting.get(rootId);
    if (this.closed || !episode || episode.pending.size === 0 || episode.notified) {
      return { sent: false, reason: "not-waiting" };
    }
    episode.notified = true;
    for (const entry of episode.pending.values()) {
      if (entry.timer !== null) {
        this.clearTimeoutImpl(entry.timer);
        entry.timer = null;
      }
    }
    if (!this.isEnabled(rootId)) return { sent: false, reason: "disabled" };
    const cfg = this.currentConfig();
    const validation = validateConfig(cfg);
    if (!validation.ok) {
      this.log?.warn?.(`dsh-dingtalk-notify: 等待通知不会发送：${validation.error}。`);
      return { sent: false, reason: "not-configured" };
    }
    let session;
    try {
      session = this.sessions.get(rootId) ?? episode.session;
    } catch {
      session = episode.session;
    }
    if (!session) return { sent: false, reason: "ineligible" };
    const kinds = new Set([...episode.pending.values()].map((entry) => entry.kind));
    const kind = kinds.size === 1 ? [...kinds][0] : "generic";
    let workspaceName;
    try {
      workspaceName = workspaceTitleFor(this.workspaceRegistry?.list?.() ?? [], rootId);
    } catch {
      workspaceName = undefined;
    }
    let sessionTitle;
    try {
      sessionTitle = sessionTitleOf(session.snapshotEvents());
    } catch {
      sessionTitle = undefined;
    }
    const time = this.now();
    const message = buildWaitingMessage({
      kind,
      sessionTitle,
      workspaceName,
      time,
    });
    let result;
    try {
      result = await deliver(cfg, message, {
        fetch: this.fetchImpl,
        now: time,
      });
    } catch (error) {
      result = { ok: false, detail: error?.message ?? String(error) };
    }
    if (result.ok) {
      this.log?.info?.(`dsh-dingtalk-notify: 已发送等待通知（${message.label}）。`);
      return { sent: true, message, result };
    }
    this.log?.warn?.(`dsh-dingtalk-notify: 等待通知发送失败：${result.detail}`);
    return { sent: false, reason: "send-failed", message, result };
  }

  async notifyOnIdle(sessionId) {
    if (this.closed || !this.isEnabled(sessionId)) return { sent: false, reason: "disabled" };
    let session;
    try {
      session = this.sessions.get(sessionId);
    } catch {
      session = undefined;
    }
    if (!session || isSubagent(session)) return { sent: false, reason: "ineligible" };
    let end;
    try {
      end = latestTurnEnd(session.snapshotEvents());
    } catch {
      end = undefined;
    }
    if (!end || !NOTIFIABLE_REASONS.has(end.reason)) return { sent: false, reason: "no-notifiable-turn" };
    if (this.handled.get(sessionId) === end.seq) return { sent: false, reason: "duplicate" };
    const time = this.now();
    if (time - end.time > STALE_MS) return { sent: false, reason: "stale" };
    const cfg = this.currentConfig();
    const validation = validateConfig(cfg);
    if (!validation.ok) {
      this.log?.warn?.(`dsh-dingtalk-notify: 通知不会发送：${validation.error}。`);
      return { sent: false, reason: "not-configured" };
    }
    this.handled.set(sessionId, end.seq);

    let workspaceName;
    try {
      workspaceName = workspaceTitleFor(this.workspaceRegistry?.list?.() ?? [], sessionId);
    } catch {
      workspaceName = undefined;
    }
    const message = buildMessage({
      reason: end.reason,
      sessionId,
      sessionTitle: sessionTitleOf(session.snapshotEvents()),
      workspaceName,
      turn: end.turn,
      durationMs: Number.isFinite(end.startTime) ? end.time - end.startTime : undefined,
      time,
    });
    let result;
    try {
      result = await deliver(cfg, message, {
        fetch: this.fetchImpl,
        now: time,
      });
    } catch (error) {
      result = { ok: false, detail: error?.message ?? String(error) };
    }
    if (result.ok) {
      this.log?.info?.(`dsh-dingtalk-notify: 已发送通知（${result.detail}）。`);
      return { sent: true, message, result };
    }
    this.log?.warn?.(`dsh-dingtalk-notify: 通知发送失败：${result.detail}`);
    return { sent: false, reason: "send-failed", message, result };
  }

  async close() {
    this.closed = true;
    for (const episode of this.waiting.values()) {
      for (const entry of episode.pending.values()) {
        if (entry.timer !== null) {
          this.clearTimeoutImpl(entry.timer);
          entry.timer = null;
        }
      }
    }
    this.waiting.clear();
    await this.chain.catch(() => { });
    try {
      await this.kv.close();
    } catch (error) {
      this.log?.warn?.(`dsh-dingtalk-notify: 关闭存储失败：${error?.message ?? String(error)}`);
    }
  }
}
