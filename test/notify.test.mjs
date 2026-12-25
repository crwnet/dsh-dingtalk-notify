import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { buildMessage, buildWaitingMessage, waitingLabel, buildRequest, deliver, formatDuration, interpretResponse, describeReason, NOTIFIABLE_REASONS, validateConfig, redactSensitive } from "../notify.js";

const CFG = {
  accessToken: "fake-token",
  dingtalkSecret: "SECfake-secret",
};

test("文案：完成回合只含约定的字段，带工作区名称，不带路径", () => {
  const msg = buildMessage({
    reason: "completed",
    sessionId: "session-1234",
    sessionTitle: "整理本周计划",
    workspaceName: "默认工作区",
    turn: 3,
    durationMs: 134000,
    time: new Date(2026, 11, 25, 13, 5, 9).getTime(),
  });
  assert.equal(msg.icon, "✅");
  assert.equal(msg.title, "✅ 整理本周计划");
  assert.equal(msg.head, undefined);
  assert.equal(msg.md, "- 会话：整理本周计划\n- 工作区：默认工作区\n- 耗时：2 分 14 秒\n- 回合：第 3 轮\n- 时间：2026/12/25 13:05:09");
  assert.ok(!msg.md.includes("任务完成"));
  assert.ok(!msg.md.includes("✅"));
  assert.ok(!msg.body.includes("/Users"));
});

test("文案：没有工作区名称时省略，而不是退回路径或空行", () => {
  const msg = buildMessage({
    reason: "error",
    sessionId: "session-abcd",
    sessionTitle: "",
    workspaceName: undefined,
    turn: undefined,
    durationMs: undefined,
    time: 0,
  });
  assert.equal(msg.title, "❌ 任务");
  assert.ok(msg.md.startsWith("- 会话：session-abcd\n- 时间："));
  assert.ok(!msg.md.includes("任务出错"));
  assert.ok(!msg.md.includes("工作区"));
  assert.ok(!msg.md.includes("耗时"));
  assert.ok(!msg.md.includes("回合"));
});

test("文案：工作区名称只有空白同样省略", () => {
  const msg = buildMessage({
    reason: "blocked",
    sessionId: "s",
    sessionTitle: "t",
    workspaceName: "   ",
    time: 0,
  });
  assert.ok(!msg.md.includes("工作区"));
});

test("所有可通知原因都有原插件对应的图标与中文标签；forked 绝不通知", () => {
  assert.equal(describeReason("completed").label, "任务完成");
  assert.equal(describeReason("error").label, "任务出错");
  assert.equal(describeReason("blocked").label, "任务被阻塞");
  assert.equal(describeReason("aborted").label, "任务已中止");
  assert.equal(describeReason("interrupted").label, "任务被中断");
  assert.equal(describeReason("max-tokens").label, "达到输出上限");
  assert.equal(NOTIFIABLE_REASONS.has("forked"), false);
  for (const reason of NOTIFIABLE_REASONS) {
    const msg = buildMessage({
      reason,
      sessionId: "s",
      sessionTitle: "任务",
      time: 0,
    });
    assert.ok(!msg.title.includes("DSH"));
    assert.ok(!msg.title.trimStart().startsWith("DSH"));
    assert.equal(msg.title, `${msg.icon} 任务`);
    assert.equal(msg.head, undefined);
    assert.ok(!msg.md.includes(msg.icon));
    assert.ok(!msg.md.includes(describeReason(reason).label));
  }
});

test("耗时格式", () => {
  assert.equal(formatDuration(900), "1 秒");
  assert.equal(formatDuration(59000), "59 秒");
  assert.equal(formatDuration(60000), "1 分");
  assert.equal(formatDuration(134000), "2 分 14 秒");
  assert.equal(formatDuration(3600000), "1 小时");
  assert.equal(formatDuration(3900000), "1 小时 5 分");
  assert.equal(formatDuration(NaN), "");
  assert.equal(formatDuration(-5), "");
});

test("等待文案：标题是 ⏳ + 会话标题，正文只有固定类别词、工作区名称与时间，不带具体内容", () => {
  const time = new Date(2026, 11, 25, 16, 30, 5).getTime();
  const msg = buildWaitingMessage({
    kind: "approval",
    sessionTitle: "整理本周计划",
    workspaceName: "默认工作区",
    time,
  });
  assert.equal(msg.icon, "⏳");
  assert.equal(msg.title, "⏳ 整理本周计划");
  assert.equal(msg.label, "等待授权");
  assert.equal(msg.md, "- 等待授权\n- 工作区：默认工作区\n- 时间：2026/12/25 16:30:05");
  assert.ok(!msg.md.includes("工具") && !msg.md.includes("bash"));
});

test("等待文案：没有工作区名称或标题时使用兜底，不退回路径", () => {
  const msg = buildWaitingMessage({
    kind: "generic",
    sessionTitle: "",
    workspaceName: "   ",
    time: 0,
  });
  assert.equal(msg.title, "⏳ 任务");
  assert.ok(msg.md.startsWith("- 等待你的操作\n- 时间："));
  assert.ok(!msg.md.includes("工作区"));
  const path = buildWaitingMessage({
    kind: "answer",
    sessionTitle: "t",
    workspaceName: undefined,
    time: 0,
  });
  assert.equal(path.label, "等待你的回答");
  assert.ok(!path.md.includes("工作区"));
});

test("等待文案：user-questions 各类别与兜底标签", () => {
  assert.equal(waitingLabel("approval"), "等待授权");
  assert.equal(waitingLabel("question-approval"), "等待你授权");
  assert.equal(waitingLabel("plan-review"), "等待你审阅计划");
  assert.equal(waitingLabel("choice"), "等待你的选择");
  assert.equal(waitingLabel("answer"), "等待你的回答");
  assert.equal(waitingLabel("generic"), "等待你的操作");
  assert.equal(waitingLabel("unknown-kind"), "等待你的操作");
});

test("钉钉加签：HMAC-SHA256(secret, `${timestamp}\\n${secret}`) Base64 并 URL 编码", () => {
  const msg = buildMessage({
    reason: "completed",
    sessionId: "s",
    sessionTitle: "t",
    time: 0,
  });
  const now = 1766639109000;
  const req = buildRequest(CFG, msg, now);
  const expected = encodeURIComponent(createHmac("sha256", CFG.dingtalkSecret).update(`${now}\n${CFG.dingtalkSecret}`).digest("base64"));
  assert.equal(req.url, `https://oapi.dingtalk.com/robot/send?access_token=fake-token&timestamp=${now}&sign=${expected}`);
  assert.equal(req.headers["content-type"], "application/json; charset=utf-8");
  const body = JSON.parse(req.body);
  assert.deepEqual(body, {
    msgtype: "markdown",
    markdown: { title: msg.title, text: `### ${msg.title}\n\n${msg.md}` },
  });
  assert.ok(!req.body.includes(CFG.dingtalkSecret), "请求正文不得泄露加签密钥");
  const parsed = new URL(req.url);
  assert.equal(parsed.searchParams.get("access_token"), "fake-token");
  assert.equal(parsed.searchParams.has("secret"), false);
  assert.ok(!decodeURIComponent(parsed.search).includes(CFG.dingtalkSecret));
});

test("accessToken 前后空白会被去除，内部空白被拒绝", () => {
  const msg = buildMessage({
    reason: "completed",
    sessionId: "s",
    sessionTitle: "t",
    time: 0,
  });
  const padded = buildRequest({ ...CFG, accessToken: "  fake-token  " }, msg, 1);
  assert.ok(padded.url.startsWith("https://oapi.dingtalk.com/robot/send?access_token=fake-token&timestamp=1&sign="));
});

test("缺少 accessToken 或加签密钥时 buildRequest 抛出，不发请求", async () => {
  const msg = buildMessage({
    reason: "completed",
    sessionId: "s",
    sessionTitle: "t",
    time: 0,
  });
  for (const bad of [{}, { accessToken: CFG.accessToken }, { dingtalkSecret: CFG.dingtalkSecret }, { accessToken: "  ", dingtalkSecret: " " }]) {
    assert.throws(() => buildRequest(bad, msg, 1), /缺少配置/);
    let called = false;
    const r = await deliver(bad, msg, {
      fetch: async () => {
        called = true;
        return new Response("{}");
      },
      now: 1,
    });
    assert.equal(r.ok, false);
    assert.equal(called, false);
  }
  for (const bad of [{ accessToken: "https://oapi.dingtalk.com/robot/send?access_token=x", dingtalkSecret: CFG.dingtalkSecret }, { accessToken: "has space", dingtalkSecret: CFG.dingtalkSecret }]) {
    assert.throws(() => buildRequest(bad, msg, 1), /不是有效/);
  }
});

test("响应判定：HTTP 2xx 且 errcode=0 才算成功", () => {
  assert.equal(interpretResponse({ ok: true, status: 200 }, '{"errcode":0,"errmsg":"ok"}').ok, true);
  assert.equal(interpretResponse({ ok: true, status: 200 }, '{"errcode":310000,"errmsg":"sign not match"}').ok, false);
  assert.equal(interpretResponse({ ok: false, status: 500 }, '{"errcode":0}').ok, false);
  assert.equal(interpretResponse({ ok: true, status: 200 }, "not json").ok, false);
  assert.equal(interpretResponse({ ok: true, status: 200 }, "null").ok, false);
  assert.equal(interpretResponse({ ok: true, status: 200 }, "{}").ok, false);
  assert.equal(interpretResponse({ ok: true, status: 200 }, '{"errcode":"0"}').ok, false);
});

test("deliver 成功只调用一次，带加签 URL 与 JSON 正文", async () => {
  const msg = buildMessage({
    reason: "completed",
    sessionId: "s",
    sessionTitle: "任务A",
    workspaceName: "工作区B",
    time: 0,
  });
  const calls = [];
  const r = await deliver(CFG, msg, {
    now: 1234,
    fetch: async (url, init) => {
      calls.push({ url, init });
      return new Response('{"errcode":0,"errmsg":"ok"}', { status: 200 });
    },
  });
  assert.equal(r.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, "POST");
  assert.ok(calls[0].url.includes("timestamp=1234&sign="));
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});

test("deliver 失败（网络错误、非 2xx、errcode 非零）都不重试、不抛异常", async () => {
  const msg = buildMessage({
    reason: "completed",
    sessionId: "s",
    sessionTitle: "t",
    time: 0,
  });
  let count = 0;
  const network = await deliver(CFG, msg, {
    fetch: async () => {
      count += 1;
      throw new Error("offline");
    },
  });
  assert.equal(network.ok, false);
  assert.equal(count, 1);
  assert.match(network.detail, /offline/);
  count = 0;
  const http = await deliver(CFG, msg, {
    fetch: async () => {
      count += 1;
      return new Response("busy", { status: 503 });
    },
  });
  assert.equal(http.ok, false);
  assert.equal(count, 1);
  assert.match(http.detail, /503/);
  count = 0;
  const business = await deliver(CFG, msg, {
    fetch: async () => {
      count += 1;
      return new Response('{"errcode":310000,"errmsg":"sign"}', {
        status: 200,
      });
    },
  });
  assert.equal(business.ok, false);
  assert.equal(count, 1);
  assert.match(business.detail, /310000/);
});

test("deliver 缺少 fetch 实现时安全失败", async () => {
  const msg = buildMessage({
    reason: "completed",
    sessionId: "s",
    sessionTitle: "t",
    time: 0,
  });
  const r = await deliver(CFG, msg, { fetch: null, now: 1 });
  assert.equal(r.ok, false);
  assert.match(r.detail, /没有 fetch/);
});

test("配置校验：accessToken 只接受 token 值或钉钉 HTTPS 机器人地址，拒绝其他目标与空值（错误信息不含凭据）", () => {
  assert.equal(validateConfig(CFG).ok, true);
  for (const accessToken of ["", "   ", "https://oapi.dingtalk.com/robot/send?access_token=fake-token", "has space", "line\nbreak", "token?x=1", "token#frag"]) {
    const v = validateConfig({ accessToken, dingtalkSecret: "SECfake-secret" });
    assert.equal(v.ok, false, accessToken);
    assert.ok(!v.error.includes("fake-token") && !v.error.includes("SECfake-secret"));
  }
  assert.equal(validateConfig({ accessToken: CFG.accessToken, dingtalkSecret: "" }).ok, false);
  assert.equal(validateConfig(null).ok, false);
});

test("accessToken 含 URL 内容时 deliver 不发出请求", async () => {
  const msg = buildMessage({
    reason: "completed",
    sessionId: "s",
    sessionTitle: "t",
    time: 0,
  });
  let called = false;
  const r = await deliver(
    {
      accessToken: "https://example.com/robot/send?access_token=x",
      dingtalkSecret: "SECx",
    },
    msg,
    {
      now: 1,
      fetch: async () => {
        called = true;
        return new Response('{"errcode":0}');
      },
    },
  );
  assert.equal(r.ok, false);
  assert.equal(called, false);
});

test("token 校验：只接受单段 token 字符，拒绝端口、账号密码、片段等 URL 残留", () => {
  for (const accessToken of ["https://oapi.dingtalk.com:444/robot/send?access_token=fake-token", "https://user:pass@oapi.dingtalk.com/robot/send?access_token=fake-token", "https://oapi.dingtalk.com/robot/send?access_token=fake-token#frag"]) {
    assert.equal(validateConfig({ accessToken, dingtalkSecret: "SECfake-secret" }).ok, false, accessToken);
  }
});

test("deliver 不跟随重定向，并要求 fetch 显式禁止 redirect", async () => {
  const msg = buildMessage({
    reason: "completed",
    sessionId: "s",
    sessionTitle: "t",
    time: 0,
  });
  const seen = [];
  const r = await deliver(CFG, msg, {
    now: 1,
    fetch: async (url, init) => {
      seen.push(init);
      throw new TypeError(`redirect to ${url} access_token=fake-token sign=abc SECfake-secret`);
    },
  });
  assert.equal(r.ok, false);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].redirect, "error");
  assert.ok(!r.detail.includes("fake-token"), "诊断信息不得泄露 token");
  assert.ok(!r.detail.includes("SECfake-secret"), "诊断信息不得泄露加签密钥");
});

test("redactSensitive：擦除完整 webhook、密钥、URL 与签名参数", () => {
  const text = `https://oapi.dingtalk.com/robot/send?access_token=${CFG.accessToken} ${CFG.dingtalkSecret} https://x.invalid/p?a=1 access_token=abc&sign=xyz SECabcdefgh12345`;
  const out = redactSensitive(text, CFG);
  for (const forbidden of ["fake-token", "SECfake-secret", "x.invalid", "access_token=abc", "sign=xyz", "SECabcdefgh12345"]) {
    assert.ok(!out.includes(forbidden), `still contains ${forbidden}: ${out}`);
  }
});
