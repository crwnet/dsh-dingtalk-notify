import { createHmac } from "node:crypto";

const REASON_TABLE = {
  completed: { icon: "✅", label: "任务完成" },
  error: { icon: "❌", label: "任务出错" },
  blocked: { icon: "⛔", label: "任务被阻塞" },
  aborted: { icon: "⏹️", label: "任务已中止" },
  interrupted: { icon: "⏹️", label: "任务被中断" },
  "max-tokens": { icon: "⚠️", label: "达到输出上限" },
};

export const NOTIFIABLE_REASONS = new Set(Object.keys(REASON_TABLE));

export function describeReason(reason) {
  return (
    REASON_TABLE[reason] ?? {
      icon: "🔔",
      label: reason ? `回合结束（${reason}）` : "回合结束",
    }
  );
}

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total} 秒`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return seconds > 0 ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

export function formatTime(time, locale = "zh-CN") {
  return new Date(time).toLocaleString(locale, { hour12: false });
}

export function buildMessage(info) {
  const reason = describeReason(info.reason);
  const sessionLabel = info.sessionTitle || info.sessionId || "任务";
  const title = `${reason.icon} ${info.sessionTitle || "任务"}`;
  const rows = [`会话：${sessionLabel}`];
  if (typeof info.workspaceName === "string" && info.workspaceName.trim().length > 0) {
    rows.push(`工作区：${info.workspaceName.trim()}`);
  }
  const duration = formatDuration(info.durationMs);
  if (duration) rows.push(`耗时：${duration}`);
  if (Number.isFinite(info.turn) && info.turn > 0) rows.push(`回合：第 ${info.turn} 轮`);
  rows.push(`时间：${formatTime(info.time ?? Date.now())}`);
  return {
    icon: reason.icon,
    title,
    body: rows.join("\n"),
    md: rows.map((row) => `- ${row}`).join("\n"),
  };
}

const WAIT_LABELS = {
  approval: "等待授权",
  "question-approval": "等待你授权",
  "plan-review": "等待你审阅计划",
  choice: "等待你的选择",
  answer: "等待你的回答",
  generic: "等待你的操作",
};

export function waitingLabel(kind) {
  return WAIT_LABELS[kind] ?? WAIT_LABELS.generic;
}

export function buildWaitingMessage(info) {
  const label = waitingLabel(info.kind);
  const title = `⏳ ${info.sessionTitle || "任务"}`;
  const rows = [label];
  if (typeof info.workspaceName === "string" && info.workspaceName.trim().length > 0) {
    rows.push(`工作区：${info.workspaceName.trim()}`);
  }
  rows.push(`时间：${formatTime(info.time ?? Date.now())}`);
  return {
    icon: "⏳",
    title,
    label,
    body: rows.join("\n"),
    md: rows.map((row) => `- ${row}`).join("\n"),
  };
}

const DINGTALK_HOST = "oapi.dingtalk.com";
const DINGTALK_PATH = "/robot/send";
const DINGTALK_ENDPOINT = `https://${DINGTALK_HOST}${DINGTALK_PATH}`;
const ACCESS_TOKEN_RE = /^[A-Za-z0-9._~+/=-]+$/;

function configValue(value) {
  return value && typeof value.get === "function" ? value.get() : value;
}

export function readConfig(cfg) {
  const token = configValue(cfg?.accessToken);
  return {
    accessToken: typeof token === "string" ? token.trim() : "",
    dingtalkSecret: configValue(cfg?.dingtalkSecret),
  };
}

export function configStatus(cfg) {
  const plain = readConfig(cfg);
  const missing = [];
  const hasAccessToken = plain.accessToken.length > 0;
  const hasSecret = typeof plain.dingtalkSecret === "string" && plain.dingtalkSecret.trim().length > 0;
  if (!hasAccessToken) missing.push("accessToken");
  if (!hasSecret) missing.push("dingtalkSecret");
  const validation = validateConfig(plain);
  return { configured: validation.ok, hasAccessToken, hasSecret, missing, error: validation.ok ? undefined : validation.error };
}

export function validateConfig(cfg) {
  const plain = readConfig(cfg);
  const secret = plain.dingtalkSecret;
  if (plain.accessToken.length === 0) {
    return {
      ok: false,
      error: "缺少配置 accessToken（钉钉机器人 webhook 地址中的 access_token 值）",
    };
  }
  if (typeof secret !== "string" || secret.trim().length === 0) {
    return {
      ok: false,
      error: "缺少配置 dingtalkSecret（钉钉机器人加签密钥）",
    };
  }
  if (!ACCESS_TOKEN_RE.test(plain.accessToken)) {
    return {
      ok: false,
      error: "accessToken 不是有效的钉钉机器人访问令牌（只填写 access_token 的值，不要带空白或其它 URL 内容）",
    };
  }
  return { ok: true };
}

export function redactSensitive(text, cfg) {
  let out = String(text ?? "");
  const plain = readConfig(cfg);
  const exact = [plain.accessToken, plain.dingtalkSecret].filter((v) => typeof v === "string" && v.trim().length >= 8).map((v) => v.trim());
  for (const value of exact) out = out.split(value).join("<redacted>");
  out = out.replace(/https?:\/\/[^\s"'<>]+/gi, "<url>");
  out = out.replace(/(access_token|sign)=[^&\s"']+/gi, "$1=<redacted>");
  out = out.replace(/SEC[0-9A-Za-z]{8,}/g, "<redacted>");
  return out.slice(0, 400);
}

export function buildRequest(cfg, message, now = Date.now()) {
  const validation = validateConfig(cfg);
  if (!validation.ok) throw new Error(validation.error);
  const plain = readConfig(cfg);
  const secret = plain.dingtalkSecret.trim();
  const timestamp = Number(now);
  const sign = encodeURIComponent(createHmac("sha256", secret).update(`${timestamp}\n${secret}`).digest("base64"));
  const url = `${DINGTALK_ENDPOINT}?access_token=${encodeURIComponent(plain.accessToken)}&timestamp=${timestamp}&sign=${sign}`;
  return {
    url,
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      msgtype: "markdown",
      markdown: {
        title: message.title,
        text: `### ${message.title}\n\n${message.md}`,
      },
    }),
  };
}

function readBody(response) {
  return Promise.resolve()
    .then(() => response.text())
    .then((text) => String(text ?? "").slice(0, 600))
    .catch(() => "");
}

export function interpretResponse(response, text) {
  const status = response.status;
  if (!response.ok)
    return {
      ok: false,
      status,
      detail: `HTTP ${status} ${String(text).slice(0, 300)}`,
    };
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return { ok: false, status, detail: `HTTP ${status}（响应不是 JSON）` };
  }
  if (!payload || typeof payload !== "object") {
    return { ok: false, status, detail: `HTTP ${status}（响应格式异常）` };
  }
  const code = payload.errcode;
  if (code !== 0) {
    const label = typeof code === "number" ? `errcode=${code}` : "缺少 errcode";
    return {
      ok: false,
      status,
      detail: `HTTP ${status} ${label} ${String(payload.errmsg ?? "").slice(0, 200)}`,
    };
  }
  return { ok: true, status, detail: `HTTP ${status}` };
}

export async function deliver(cfg, message, deps = {}) {
  const fetchImpl = deps.fetch === undefined ? globalThis.fetch : deps.fetch;
  let request;
  try {
    request = buildRequest(cfg, message, deps.now ?? Date.now());
  } catch (error) {
    return { ok: false, detail: error?.message ?? String(error) };
  }
  if (typeof fetchImpl !== "function") return { ok: false, detail: "当前运行环境没有 fetch" };
  const timeoutMs = 10000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(request.url, {
      method: "POST",
      headers: request.headers,
      body: request.body,
      signal: controller.signal,
      redirect: "error",
    });
    const text = await readBody(response);
    const result = interpretResponse(response, text);
    if (!result.ok) result.detail = redactSensitive(result.detail, cfg);
    return result;
  } catch (error) {
    const reason = error?.name === "AbortError" ? `请求超时（${timeoutMs}ms）` : (error?.message ?? String(error));
    return { ok: false, detail: redactSensitive(`请求失败：${reason}`, cfg) };
  } finally {
    clearTimeout(timer);
  }
}
