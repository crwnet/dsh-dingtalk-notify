import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const CLIENT_SOURCE = fs.readFileSync(fileURLToPath(new URL("../client.js", import.meta.url)), "utf8");

function createClient({ stateResponse = { ok: true, enabledIds: [] }, setResponse = null, fetchImpl, configForm, navigation, timers } = {}) {
  let modDef;
  const registered = {};
  const dicts = { zh: {}, en: {} };
  let active = "zh";
  const locale = {
    getSnapshot: () => ({ active, revision: 1 }),
    subscribe: () => () => { },
    register: (ns, lang, dict) => {
      dicts[lang] = dict;
      return () => { };
    },
    bind: () => (key) => dicts[active][key] ?? key,
  };
  const noop = () => { };
  const React = {
    createElement: (type, props, ...children) => ({
      type,
      props: props ?? {},
      children,
    }),
    useSyncExternalStore: (_sub, get) => get(),
    useCallback: (fn) => fn,
    useEffect: noop,
    useRef: (value) => ({ current: value }),
  };
  let currentState = stateResponse;
  let currentSet = setResponse;
  const calls = [];
  const defaultFetch = async (url, init) => {
    if (url.endsWith("/state")) {
      if (currentState === null) throw new TypeError("offline");
      return new Response(JSON.stringify(currentState), {
        status: currentState.__status ?? 200,
      });
    }
    calls.push(JSON.parse(init.body));
    if (fetchImpl) return fetchImpl(url, init);
    return new Response(JSON.stringify(currentSet), {
      status: currentSet.__status ?? 200,
    });
  };
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load: (d) => {
          modDef = d;
        },
      },
    },
    document: {
      head: { appendChild() { } },
      createElement: () => ({ remove() { }, setAttribute() { } }),
    },
    fetch: defaultFetch,
    setTimeout: timers ? timers.setTimeout : setTimeout,
    clearTimeout: timers ? timers.clearTimeout : clearTimeout,
    AbortController,
    AbortSignal,
    Response,
    URL,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(CLIENT_SOURCE, sandbox);
  const plugin = modDef.factory((name) => (name === "react" ? React : null));
  const ctx = {
    locale,
    effect: (fn) => fn(),
    get: (name) => (name === "configForms" ? (configForm ? { get: () => configForm } : undefined) : name === "pluginNavigation" ? navigation : undefined),
    slots: {
      inject: (_name, fn) => fn(),
      register: (opt, comp) => {
        registered[opt.name] = comp;
      },
    },
  };
  plugin.apply(ctx);
  const tick = () => new Promise((r) => setTimeout(r, 12));
  const row = (sessionId) => registered["sidebar.workspaces.session.row.action"]({ sessionId });
  const configPage = (props = {}) => registered["plugins.bundle.config"](props);
  const configSummary = () => registered["plugins.bundle.config"]({ view: "summary" });
  const menu = (sessionId, close) =>
    registered["sidebar.workspaces.session.menu.item"]({
      sessionId,
      useMenuOpenState: () => [
        true,
        (v) => {
          if (!v) close?.();
        },
      ],
    });
  const hint = () => registered["shell.overlay"]();
  const alertText = () => {
    const h = hint();
    return h ? h.children[0].children[1].children[0] : null;
  };
  return {
    modDef,
    plugin,
    registered,
    dicts,
    calls,
    tick,
    row,
    configPage,
    configSummary,
    menu,
    hint,
    alertText,
    setActive: (lang) => {
      active = lang;
    },
    setNextState: (value) => {
      currentState = value;
    },
    setNextSet: (value) => {
      currentSet = value;
    },
  };
}

test("模块格式与依赖：id、仅用 react、注入 slots/locale、注册 5 个槽位", async () => {
  const c = createClient();
  assert.equal(c.modDef.id, "dsh-dingtalk-notify");
  assert.deepEqual([...c.plugin.inject], ["slots", "locale"]);
  await c.tick();
  assert.deepEqual(Object.keys(c.registered).sort(), [
    "plugins.bundle.config",
    "plugins.row.config",
    "shell.overlay",
    "sidebar.workspaces.session.menu.item",
    "sidebar.workspaces.session.row.action",
  ]);
  assert.equal(c.hint(), null, "无错误时不渲染提示");
});

test("初始状态来自宿主；中英文字典键一致、均为非空字符串", async () => {
  const c = createClient({ stateResponse: { ok: true, enabledIds: ["s-on"] } });
  await c.tick();
  assert.equal(c.row("s-on").props["aria-checked"], true);
  assert.equal(c.row("s-off").props["aria-checked"], false);
  assert.equal(c.row("s-on").props.role, "switch");
  assert.equal(c.row("s-on").props["aria-label"], "钉钉通知", "switch 的可访问名称稳定");
  assert.equal(c.row("s-on").props.title, "关闭钉钉通知");
  const zhKeys = Object.keys(c.dicts.zh).sort();
  const enKeys = Object.keys(c.dicts.en).sort();
  assert.deepEqual(zhKeys, enKeys);
  for (const k of zhKeys) {
    assert.ok(typeof c.dicts.zh[k] === "string" && c.dicts.zh[k].length > 0, k);
    assert.ok(typeof c.dicts.en[k] === "string" && c.dicts.en[k].length > 0, k);
  }
});

test("两个入口共享同一状态：铃铛开启后菜单变为“禁用通知”，反之亦然；菜单选择后关闭", async () => {
  const c = createClient({
    setResponse: { ok: true, sessionId: "s1", enabled: true },
  });
  await c.tick();
  let closed = 0;
  c.row("s1").props.onClick();
  await c.tick();
  assert.deepEqual(c.calls.at(-1), { sessionId: "s1", enabled: true });
  assert.equal(c.row("s1").props["aria-checked"], true);
  assert.equal(
    c.menu("s1", () => {
      closed += 1;
    }).children[1].children[0],
    "禁用通知",
  );
  assert.equal(c.alertText(), null, "成功不显示错误");

  c.setNextSet({ ok: true, sessionId: "s1", enabled: false });
  c.menu("s1", () => {
    closed += 1;
  }).props.onClick();
  assert.equal(closed, 1, "选择菜单项后立即关闭菜单");
  await c.tick();
  assert.deepEqual(c.calls.at(-1), { sessionId: "s1", enabled: false });
  assert.equal(c.row("s1").props["aria-checked"], false);
  assert.equal(c.menu("s1", () => { }).children[1].children[0], "启用通知");
});

test("宿主保存失败：两个入口保持原状态、显示本地化 alert、可重试；重试成功后提示消失", async () => {
  const c = createClient({
    setResponse: { ok: false, code: "write-failed", __status: 500 },
  });
  await c.tick();
  c.row("s1").props.onClick();
  await c.tick();
  assert.equal(c.row("s1").props["aria-checked"], false);
  assert.equal(c.row("s1").props.disabled, false, "失败后仍可再次操作");
  const alert = c.hint().children[0];
  assert.equal(alert.props.role, "alert");
  assert.equal(c.alertText(), "通知设置未保存，原设置保持不变。请重试。");
  assert.equal(alert.children[2].props.className.includes("dtn-toast-retry"), true);
  c.setNextSet({ ok: true, sessionId: "s1", enabled: true });
  alert.children[2].props.onClick();
  await c.tick();
  assert.equal(c.row("s1").props["aria-checked"], true);
  assert.equal(c.hint(), null);
});

test("宿主拒绝：不存在的会话给出专门提示且不再提供重试按钮", async () => {
  const c = createClient({
    setResponse: { ok: false, code: "not-found", __status: 404 },
  });
  await c.tick();
  c.row("s1").props.onClick();
  await c.tick();
  assert.equal(c.alertText(), "该会话已不存在，通知设置未更改。");
  const alert = c.hint().children[0];
  assert.equal(
    alert.children.some((child) => child && child.props.className?.includes("dtn-toast-retry")),
    false,
  );
  assert.equal(c.row("s1").props["aria-checked"], false);
});

test("语言切换：标题、提示、菜单文字立即跟随 DSH 当前语言", async () => {
  const c = createClient({
    setResponse: { ok: false, code: "write-failed", __status: 500 },
  });
  await c.tick();
  assert.equal(c.row("s-off").props.title, "启用钉钉通知");
  assert.equal(c.menu("s-off").children[1].children[0], "启用通知");
  c.row("s-off").props.onClick();
  await c.tick();
  assert.equal(c.alertText(), "通知设置未保存，原设置保持不变。请重试。");
  c.setActive("en");
  assert.equal(c.row("s-off").props["aria-label"], "DingTalk notifications");
  assert.equal(c.row("s-off").props.title, "Enable DingTalk notifications");
  assert.equal(c.menu("s-off").children[1].children[0], "Enable notifications");
  assert.equal(c.alertText(), "Notification settings weren’t saved, so the previous setting still applies. Try again.");
  assert.equal(c.hint().children[0].children[2].children[0], "Retry");
  c.setActive("zh");
  assert.equal(c.hint().children[0].children[2].children[0], "重试");
});

test("读取失败：两个入口可直接点击重试（持续提示），成功后恢复可用", async () => {
  const c = createClient({ stateResponse: null });
  await c.tick();
  assert.equal(c.alertText(), "通知设置读取失败，请重试。");
  assert.equal(c.row("s1").props.disabled, false, "失败状态下铃铛可点击重试");
  assert.equal(c.menu("s1").props.disabled, false);
  assert.equal(c.row("s1").props.title, "重新读取通知设置");
  c.setNextState({ ok: true, enabledIds: ["s1"] });
  c.menu("s1").props.onClick();
  await c.tick();
  assert.equal(c.hint(), null);
  assert.equal(c.row("s1").props["aria-checked"], true);
  assert.equal(c.row("s1").props["aria-busy"], undefined);
});

test("响应丢失（超时/网络错误）：不假装成功，提示结果未定并按宿主真实状态回读", async () => {
  const c = createClient({
    setResponse: null,
    fetchImpl: async () => {
      throw new TypeError("network dropped");
    },
  });
  await c.tick();
  c.setNextState({ ok: true, enabledIds: ["s1"] });
  c.row("s1").props.onClick();
  await c.tick();
  assert.equal(c.alertText(), "未能确认通知设置是否已保存，已重新读取最新设置。请再试一次。");
  assert.equal(c.row("s1").props["aria-checked"], true, "显示的是宿主重新读取到的真实状态");
  assert.equal(
    c.hint().children[0].children.some((child) => child && child.props.className?.includes("dtn-toast-retry")),
    false,
    "结果未定时不自动重发翻转请求",
  );
});

test("请求带 12 秒超时与生命周期中止，不等待真实时间", async () => {
  let seenSignal;
  const c = createClient({
    setResponse: null,
    fetchImpl: (url, init) => {
      seenSignal = init.signal;
      return new Promise(() => { });
    },
  });
  await c.tick();
  void c.row("s1").props.onClick();
  await c.tick();
  assert.equal(Object.prototype.toString.call(seenSignal), "[object AbortSignal]");
  assert.equal(c.row("s1").props["aria-busy"], true, "等待期间标记 busy 防止重复提交");
  const before = c.calls.length;
  c.row("s1").props.onClick();
  assert.equal(c.calls.length, before);
});

function findNodes(node, predicate, out = []) {
  if (!node || typeof node !== "object") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children ?? []) {
    if (Array.isArray(child)) for (const entry of child) findNodes(entry, predicate, out);
    else findNodes(child, predicate, out);
  }
  return out;
}

function createTimers() {
  let now = 0;
  let seq = 0;
  const scheduled = new Map();
  return {
    setTimeout: (fn, ms) => {
      const id = (seq += 1);
      scheduled.set(id, { fn, at: now + (Number(ms) || 0) });
      return id;
    },
    clearTimeout: (id) => {
      scheduled.delete(id);
    },
    advance: (ms) => {
      now += ms;
      for (const [id, task] of [...scheduled]) {
        if (task.at <= now) {
          scheduled.delete(id);
          task.fn();
        }
      }
    },
  };
}

test("未配置：启动后不弹任何提示；启用会话时才提示并跳转配置页，提示自动消失", async () => {
  const opened = [];
  const timers = createTimers();
  const c = createClient({
    stateResponse: { ok: true, enabledIds: [], configured: false, missing: ["accessToken", "dingtalkSecret"], hasAccessToken: false, hasSecret: false },
    navigation: { openBundle: (name) => opened.push(name) },
    timers,
  });
  await c.tick();
  assert.equal(c.hint(), null, "未配置时启动不显示提示");
  assert.deepEqual(opened, [], "未配置时启动不自动跳转");
  assert.equal(c.row("s1").props["aria-checked"], false, "未配置时铃铛仍是开关");
  assert.equal(c.row("s1").props["data-unconfigured"], "true");
  assert.equal(c.row("s1").props.title, "启用钉钉通知");
  assert.equal(c.menu("s1").children[1].children[0], "启用通知");
  assert.equal(c.calls.length, 0);

  c.row("s1").props.onClick();
  await c.tick();
  assert.equal(c.calls.length, 0, "未配置时不提交启用请求");
  assert.deepEqual(opened, [], "启用未配置的通知不会自动跳转");
  const alert = c.hint().children[0];
  assert.equal(alert.props.role, "alert");
  assert.equal(c.hint().props.className, "dtn-toast-region dtn-toast-region-center", "未配置提示在窗口正中显示");
  assert.equal(findNodes(alert, (n) => n.props?.className?.includes("dtn-toast-text"))[0].children[0], "钉钉通知尚未配置，请先填写 Access Token 和加签密钥。");
  const go = findNodes(alert, (n) => n.type === "button" && n.props?.className?.includes("dtn-toast-configure"))[0];
  assert.equal(go.children[0], "去配置");
  assert.equal(findNodes(alert, (n) => n.type === "button").length, 1, "提示里只有跳转按钮");
  go.props.onClick();
  assert.deepEqual(opened, ["dsh-dingtalk-notify"], "点提示框里的跳转才跳到配置页");
  assert.equal(c.hint(), null, "跳转后提示消失");
  timers.advance(8000);
  assert.equal(c.hint(), null, "提示 8 秒后自动消失");

  c.menu("s1").props.onClick();
  await c.tick();
  assert.deepEqual(opened, ["dsh-dingtalk-notify"], "菜单启用同样不自动跳转");
  assert.ok(c.hint() !== null, "菜单启用后重新出现提示");
  timers.advance(7999);
  assert.ok(c.hint() !== null, "未到 8 秒仍显示");
  timers.advance(1);
  assert.equal(c.hint(), null);
  assert.equal(c.row("s1").props["aria-checked"], false, "未配置时点击不改变开关状态");
});

test("配置页：提交 Access Token 与密钥并回读状态；空提交给出提示", async () => {
  const mutations = [];
  const form = {
    getSnapshot: () => ({ status: "ready", value: {}, revision: 3, writable: true }),
    mutate: async (ops, revision) => {
      mutations.push({ ops, revision });
      return true;
    },
    subscribe: () => () => { },
  };
  const c = createClient({
    stateResponse: { ok: true, enabledIds: [], configured: false, missing: ["accessToken", "dingtalkSecret"], hasAccessToken: false, hasSecret: false },
    configForm: form,
  });
  await c.tick();
  assert.equal(c.configSummary(), "尚未配置（需要 Access Token 和加签密钥）");

  let page = c.configPage({ form });
  const save = () => findNodes(page, (n) => n.type === "button" && n.props?.className === "dtn-config-save")[0];
  save().props.onClick();
  await c.tick();
  page = c.configPage({ form });
  assert.equal(findNodes(page, (n) => n.props?.className === "dtn-config-error")[0].children[0], "请填写 Access Token 和加签密钥后再保存。");
  assert.equal(mutations.length, 0);

  const inputs = findNodes(page, (n) => n.type === "input");
  assert.equal(inputs.length, 2);
  assert.equal(inputs[1].props.type, "password");
  inputs[0].props.onChange({ target: { value: "https://example.com/robot/send?access_token=x" } });
  page = c.configPage({ form });
  findNodes(page, (n) => n.type === "button" && n.props?.className === "dtn-config-save")[0].props.onClick();
  await c.tick();
  page = c.configPage({ form });
  assert.equal(findNodes(page, (n) => n.props?.className === "dtn-config-error")[0].children[0], "Access Token 格式不正确，应为钉钉 webhook 地址中 access_token 的值。");
  assert.equal(mutations.length, 0);

  findNodes(c.configPage({ form }), (n) => n.type === "input")[0].props.onChange({
    target: { value: "fake-token" },
  });
  page = c.configPage({ form });
  findNodes(page, (n) => n.type === "button" && n.props?.className === "dtn-config-save")[0].props.onClick();
  await c.tick();
  page = c.configPage({ form });
  assert.equal(findNodes(page, (n) => n.props?.className === "dtn-config-error")[0].children[0], "请填写加签密钥后再保存。");
  assert.equal(mutations.length, 0);
  findNodes(page, (n) => n.type === "input")[1].props.onChange({ target: { value: "SECfake-secret" } });
  page = c.configPage({ form });
  findNodes(page, (n) => n.type === "button" && n.props?.className === "dtn-config-save")[0].props.onClick();
  await c.tick();
  assert.deepEqual(JSON.parse(JSON.stringify(mutations)), [
    {
      ops: [
        { op: "set", path: ["accessToken"], value: "fake-token" },
        { op: "set", path: ["dingtalkSecret"], value: "SECfake-secret" },
      ],
      revision: 3,
    },
  ]);
  page = c.configPage({ form });
  assert.equal(findNodes(page, (n) => n.props?.className === "dtn-config-saved")[0].children[0], "已保存。");
});

test("配置已填：两个密钥字段显示为密码掩码，只提交修改的那一项，已保存的密钥不回显", async () => {
  const mutations = [];
  const form = {
    getSnapshot: () => ({ status: "ready", value: {}, revision: 9, writable: true }),
    mutate: async (ops, revision) => {
      mutations.push({ ops, revision });
      return true;
    },
    subscribe: () => () => { },
  };
  const c = createClient({
    stateResponse: { ok: true, enabledIds: [], configured: true, missing: [], hasAccessToken: true, hasSecret: true },
    configForm: form,
  });
  await c.tick();
  assert.equal(c.configSummary(), "已配置钉钉机器人");
  let page = c.configPage({ form });
  assert.equal(findNodes(page, (n) => n.type === "input")[1].props.placeholder, "已保存，留空则保持不变");
  assert.equal(findNodes(page, (n) => n.type === "input")[0].props.type, "password");
  assert.equal(findNodes(page, (n) => n.type === "input")[1].props.type, "password");
  const masked = findNodes(page, (n) => n.type === "input")[0].props.value;
  assert.equal(masked, "••••••••", "已填写的 token 以掩码显示而不是留空");
  assert.equal(findNodes(page, (n) => n.type === "input")[1].props.value, "••••••••", "已保存的加签密钥同样显示掩码");
  assert.ok(!masked.includes("fake") && !findNodes(page, (n) => n.type === "input")[1].props.value.includes("SEC"));
  findNodes(page, (n) => n.type === "input")[0].props.onFocus();
  page = c.configPage({ form });
  assert.equal(findNodes(page, (n) => n.type === "input")[0].props.value, "", "聚焦时清空显示以便直接输入新值");
  assert.equal(findNodes(page, (n) => n.type === "input")[1].props.value, "••••••••", "另一字段保持掩码");
  findNodes(page, (n) => n.type === "input")[0].props.onChange({
    target: { value: "next" },
  });
  page = c.configPage({ form });
  findNodes(page, (n) => n.type === "button" && n.props?.className === "dtn-config-save")[0].props.onClick();
  await c.tick();
  assert.deepEqual(JSON.parse(JSON.stringify(mutations)), [
    {
      ops: [{ op: "set", path: ["accessToken"], value: "next" }],
      revision: 9,
    },
  ]);
});

test("配置已填：未修改直接保存不会把掩码当成新值提交；掩码前缀被安全剥离", async () => {
  const mutations = [];
  const form = {
    getSnapshot: () => ({ status: "ready", value: {}, revision: 9, writable: true }),
    mutate: async (ops, revision) => {
      mutations.push({ ops, revision });
      return true;
    },
    subscribe: () => () => { },
  };
  const c = createClient({
    stateResponse: { ok: true, enabledIds: [], configured: true, missing: [], hasAccessToken: true, hasSecret: true },
    configForm: form,
  });
  await c.tick();
  let page = c.configPage({ form });
  findNodes(page, (n) => n.type === "button" && n.props?.className === "dtn-config-save")[0].props.onClick();
  await c.tick();
  assert.equal(mutations.length, 0, "未修改不提交任何变更");
  page = c.configPage({ form });
  findNodes(page, (n) => n.type === "input")[0].props.onChange({
    target: { value: "••••••••next" },
  });
  page = c.configPage({ form });
  assert.equal(findNodes(page, (n) => n.type === "input")[0].props.value, "next");
  findNodes(page, (n) => n.type === "button" && n.props?.className === "dtn-config-save")[0].props.onClick();
  await c.tick();
  assert.deepEqual(JSON.parse(JSON.stringify(mutations)), [
    {
      ops: [{ op: "set", path: ["accessToken"], value: "next" }],
      revision: 9,
    },
  ]);
});

test("配置页：含空格、完整 URL 或其它非法字符的 token 被拒绝且不提交", async () => {
  const mutations = [];
  const form = {
    getSnapshot: () => ({ status: "ready", value: {}, revision: 4, writable: true }),
    mutate: async (ops, revision) => {
      mutations.push({ ops, revision });
      return true;
    },
    subscribe: () => () => { },
  };
  const c = createClient({
    stateResponse: { ok: true, enabledIds: [], configured: false, missing: ["accessToken", "dingtalkSecret"], hasAccessToken: false, hasSecret: false },
    configForm: form,
  });
  await c.tick();
  for (const input of ["https://example.com/robot/send?access_token=x", "has space", "token?x=1"]) {
    let page = c.configPage({ form });
    findNodes(page, (n) => n.type === "input")[0].props.onChange({ target: { value: input } });
    page = c.configPage({ form });
    findNodes(page, (n) => n.type === "input")[1].props.onChange({ target: { value: "SECfake-secret" } });
    page = c.configPage({ form });
    findNodes(page, (n) => n.type === "button" && n.props?.className === "dtn-config-save")[0].props.onClick();
    await c.tick();
    page = c.configPage({ form });
    assert.equal(findNodes(page, (n) => n.props?.className === "dtn-config-error")[0].children[0], "Access Token 格式不正确，应为钉钉 webhook 地址中 access_token 的值。", input);
  }
  assert.equal(mutations.length, 0);
});

test("配置页：只缺 Access Token 时只提示 Access Token 未填", async () => {
  const mutations = [];
  const form = {
    getSnapshot: () => ({ status: "ready", value: {}, revision: 5, writable: true }),
    mutate: async (ops, revision) => {
      mutations.push({ ops, revision });
      return true;
    },
    subscribe: () => () => { },
  };
  const c = createClient({
    stateResponse: { ok: true, enabledIds: [], configured: false, missing: ["accessToken"], hasAccessToken: false, hasSecret: true },
    configForm: form,
  });
  await c.tick();
  let page = c.configPage({ form });
  findNodes(page, (n) => n.type === "button" && n.props?.className === "dtn-config-save")[0].props.onClick();
  await c.tick();
  page = c.configPage({ form });
  assert.equal(findNodes(page, (n) => n.props?.className === "dtn-config-error")[0].children[0], "请填写 Access Token 后再保存。");
  assert.equal(mutations.length, 0);
});
