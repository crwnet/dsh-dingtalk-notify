window.__ModuleLoader__.load({
  id: "dsh-dingtalk-notify",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const NS = "dsh-dingtalk-notify";
    const STATE_URL = "api/dsh-dingtalk-notify/state";
    const SET_URL = "api/dsh-dingtalk-notify/set";
    const TOAST_MS = 8000;
    const REQUEST_TIMEOUT_MS = 12000;
    const PACKAGE_NAME = "dsh-dingtalk-notify";
    const ROW_ID = "dingtalk-notify";
    const CONFIG_NAMESPACE = "dingtalk-notify";
    const SAVED_MASK = "••••••••";

    const zh = {
      switchName: "钉钉通知",
      enable: "启用钉钉通知",
      disable: "关闭钉钉通知",
      retryLoad: "重新读取通知设置",
      menuEnable: "启用通知",
      menuDisable: "禁用通知",
      loading: "正在读取通知设置…",
      errorLoad: "通知设置读取失败，请重试。",
      errorSave: "通知设置未保存，原设置保持不变。请重试。",
      errorSaveUncertain: "未能确认通知设置是否已保存，已重新读取最新设置。请再试一次。",
      errorNotFound: "该会话已不存在，通知设置未更改。",
      errorNotAllowed: "子代理会话不会发送通知，设置未更改。",
      errorInvalid: "请求无效，通知设置未更改。",
      retry: "重试",
      dismiss: "关闭提示",
      configurePrompt: "钉钉通知尚未配置，请先填写 Access Token 和加签密钥。",
      goConfigure: "去配置",
      configSummaryOff: "尚未配置（需要 Access Token 和加签密钥）",
      configSummaryOn: "已配置钉钉机器人",
      configTitle: "钉钉机器人设置",
      tokenLabel: "Access Token",
      tokenPlaceholder: "access_token",
      tokenHint: "钉钉机器人「WebHook地址」中 access_token= 后面的值。",
      tokenInvalid: "Access Token 格式不正确，应为钉钉 webhook 地址中 access_token 的值。",
      secretLabel: "加签密钥",
      secretPlaceholder: "SEC…",
      secretHint: "钉钉机器人「加签密钥」的值，以 SEC 开头。",
      fieldSaved: "已配置",
      fieldMissing: "未配置",
      savedPlaceholder: "已保存，留空则保持不变",
      save: "保存",
      saving: "正在保存…",
      saveFailed: "保存失败，配置未更改。请检查填写内容后重试。",
      saveSuccess: "已保存。",
      needAccessToken: "请填写 Access Token 后再保存。",
      needSecret: "请填写加签密钥后再保存。",
      needAccessTokenAndSecret: "请填写 Access Token 和加签密钥后再保存。",
      configUnavailable: "当前环境无法保存此配置。",
      configLoading: "正在读取配置…",
      configLoadFailed: "配置读取失败，请重试。",
    };
    const en = {
      switchName: "DingTalk notifications",
      enable: "Enable DingTalk notifications",
      disable: "Disable DingTalk notifications",
      retryLoad: "Reload notification settings",
      menuEnable: "Enable notifications",
      menuDisable: "Disable notifications",
      loading: "Loading notification settings…",
      errorLoad: "Couldn’t load notification settings. Try again.",
      errorSave: "Notification settings weren’t saved, so the previous setting still applies. Try again.",
      errorSaveUncertain: "Couldn’t confirm whether notification settings were saved. The latest setting has been reloaded. Try again.",
      errorNotFound: "This session no longer exists. Nothing was changed.",
      errorNotAllowed: "Subagent sessions don’t send notifications. Nothing was changed.",
      errorInvalid: "The request was invalid. Nothing was changed.",
      retry: "Retry",
      dismiss: "Dismiss",
      configurePrompt: "DingTalk notifications aren’t configured yet. Add an access token and signing secret first.",
      goConfigure: "Configure",
      configSummaryOff: "Not configured (access token and signing secret required)",
      configSummaryOn: "DingTalk robot configured",
      configTitle: "DingTalk robot settings",
      tokenLabel: "Access token",
      tokenPlaceholder: "access_token",
      tokenHint: "The value after access_token= in the DingTalk robot WebHook URL.",
      tokenInvalid: "The access token is invalid. Use the access_token value from the DingTalk webhook URL.",
      secretLabel: "Signing secret",
      secretPlaceholder: "SEC…",
      secretHint: "The DingTalk robot signing secret value, starting with SEC.",
      fieldSaved: "Configured",
      fieldMissing: "Not configured",
      savedPlaceholder: "Saved — leave blank to keep",
      save: "Save",
      saving: "Saving…",
      saveFailed: "Couldn’t save. The configuration is unchanged; check the values and try again.",
      saveSuccess: "Saved.",
      needAccessToken: "Enter the access token before saving.",
      needSecret: "Enter the signing secret before saving.",
      needAccessTokenAndSecret: "Enter the access token and signing secret before saving.",
      configUnavailable: "Configuration can’t be saved in this environment.",
      configLoading: "Loading configuration…",
      configLoadFailed: "Couldn’t load the configuration. Try again.",
    };

    const listeners = new Set();
    const store = {
      version: 0,
      phase: "loading",
      enabled: new Set(),
      busy: new Set(),
      error: null,
      configured: true,
      missing: [],
      prompt: null,
      hasAccessToken: false,
      hasSecret: false,
    };
    let errorSeq = 0;
    let promptSeq = 0;
    let promptTimer = null;
    const lifecycle = { disposed: false, controller: null };
    let configForms = null;
    let configForm = null;
    let navigation = null;
    const configUi = {
      tokenDraft: "",
      secretDraft: "",
      focusedField: null,
      saving: false,
      error: null,
      saved: false,
    };

    function emit() {
      store.version += 1;
      for (const listener of [...listeners]) listener();
    }
    function subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
    function getVersion() {
      return store.version;
    }
    function isStale(signal) {
      return lifecycle.disposed || signal.aborted || lifecycle.controller?.signal !== signal;
    }
    function clearError() {
      if (store.error === null) return;
      store.error = null;
      emit();
    }
    function clearPrompt() {
      if (promptTimer !== null) {
        clearTimeout(promptTimer);
        promptTimer = null;
      }
      if (store.prompt === null) return;
      store.prompt = null;
      emit();
    }
    function promptConfigure() {
      clearError();
      if (promptTimer !== null) clearTimeout(promptTimer);
      const id = (promptSeq += 1);
      store.prompt = { id };
      emit();
      promptTimer = setTimeout(() => {
        promptTimer = null;
        if (store.prompt && store.prompt.id === id) {
          store.prompt = null;
          emit();
        }
      }, TOAST_MS);
    }
    function errorKey(error) {
      if (error.code === "not-found") return "errorNotFound";
      if (error.code === "not-allowed") return "errorNotAllowed";
      if (error.code === "invalid-input" || error.code === "bad-json" || error.code === "payload-too-large") return "errorInvalid";
      if (error.code === "save-uncertain") return "errorSaveUncertain";
      if (error.code === "configUnavailable") return "configUnavailable";
      return error.context === "load" ? "errorLoad" : "errorSave";
    }
    function fail(code, context, sessionId) {
      const retryable = code !== "save-uncertain" && code !== "not-found" && code !== "not-allowed" && code !== "invalid-input" && code !== "bad-json" && code !== "payload-too-large";
      store.error = {
        id: (errorSeq += 1),
        code,
        context,
        sessionId,
        retryable,
      };
      emit();
    }

    async function resyncAfterUncertain(errorId) {
      const signal = lifecycle.controller.signal;
      const { response, data } = await request(
        STATE_URL,
        {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        },
        signal,
      );
      if (isStale(signal) || !store.error || store.error.id !== errorId) return;
      if (response && response.ok && data && data.ok === true && Array.isArray(data.enabledIds) && !data.enabledIds.some((id) => typeof id !== "string")) {
        store.enabled = new Set(data.enabledIds);
        applyConfigStatus(data);
        store.phase = "ready";
      } else {
        store.phase = "error";
      }
      emit();
    }
    async function readJson(response) {
      try {
        return await response.json();
      } catch {
        return null;
      }
    }

    async function request(url, init, lifecycleSignal) {
      const controller = new AbortController();
      let timedOut = false;
      const onLifecycleAbort = () => controller.abort();
      if (lifecycleSignal.aborted) controller.abort();
      else
        lifecycleSignal.addEventListener("abort", onLifecycleAbort, {
          once: true,
        });
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(url, {
          ...init,
          signal: controller.signal,
        });
        const data = await readJson(response);
        return { response, data, timedOut: false };
      } catch (error) {
        return { response: null, data: null, timedOut, error };
      } finally {
        clearTimeout(timer);
        lifecycleSignal.removeEventListener("abort", onLifecycleAbort);
      }
    }

    async function loadState() {
      if (lifecycle.disposed) return;
      const signal = lifecycle.controller.signal;
      store.phase = "loading";
      clearError();
      emit();
      const { response, data } = await request(
        STATE_URL,
        {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        },
        signal,
      );
      if (isStale(signal)) return;
      if (!response) {
        store.phase = "error";
        fail("load-failed", "load");
        return;
      }
      if (!response.ok || !data || data.ok !== true || !Array.isArray(data.enabledIds) || data.enabledIds.some((id) => typeof id !== "string")) {
        store.phase = "error";
        fail(typeof data?.code === "string" ? data.code : "load-failed", "load");
        return;
      }
      store.enabled = new Set(data.enabledIds);
      applyConfigStatus(data);
      store.phase = "ready";
      store.error = null;
      emit();
    }

    function applyConfigStatus(data) {
      const missing = Array.isArray(data?.missing) ? data.missing.filter((key) => typeof key === "string") : [];
      store.missing = missing;
      store.hasAccessToken = data?.hasAccessToken !== false && !missing.includes("accessToken");
      store.hasSecret = data?.hasSecret !== false && !missing.includes("dingtalkSecret");
      store.configured = data?.configured !== false && missing.length === 0;
      if (store.configured) {
        if (promptTimer !== null) {
          clearTimeout(promptTimer);
          promptTimer = null;
        }
        store.prompt = null;
      }
    }

    function openConfig() {
      if (navigation && typeof navigation.openBundle === "function") {
        navigation.openBundle(PACKAGE_NAME);
        return true;
      }
      try {
        const registered = typeof ctx.get === "function" ? ctx.get("pluginNavigation") : undefined;
        if (registered && typeof registered.openBundle === "function") {
          registered.openBundle(PACKAGE_NAME);
          return true;
        }
      } catch {
        // fall through
      }
      return false;
    }

    function needsConfig() {
      return store.phase === "ready" && !store.configured;
    }

    function markerSet(snapshot, field) {
      const value = snapshot?.value;
      if (typeof value?.[field] === "string" && value[field].trim().length > 0) return true;
      if (store.phase !== "ready") return false;
      if (field === "accessToken") return store.hasAccessToken === true;
      if (field === "dingtalkSecret") return store.hasSecret === true;
      return false;
    }

    function isValidAccessToken(value) {
      return /^[A-Za-z0-9._~+/=-]+$/.test(value);
    }

    async function saveConfig(slotForm) {
      if (configUi.saving) return;
      const form = resolveForm(slotForm);
      if (!form) {
        configUi.error = "configUnavailable";
        emit();
        return;
      }
      const draft = configUi.tokenDraft.trim();
      const token = draft;
      const secret = configUi.secretDraft.trim();
      if (token && !isValidAccessToken(token)) {
        configUi.error = "tokenInvalid";
        emit();
        return;
      }
      const tokenSet = markerSet(form.state, "accessToken");
      const secretSet = markerSet(form.state, "dingtalkSecret");
      const needToken = !token && !tokenSet;
      const needSecret = !secret && !secretSet;
      if (needToken || needSecret) {
        configUi.error = needToken && needSecret ? "needAccessTokenAndSecret" : needToken ? "needAccessToken" : "needSecret";
        emit();
        return;
      }
      const ops = [];
      if (token) ops.push({ op: "set", path: ["accessToken"], value: token });
      if (secret) ops.push({ op: "set", path: ["dingtalkSecret"], value: secret });
      if (ops.length === 0) {
        configUi.saved = true;
        configUi.error = null;
        emit();
        return;
      }
      configUi.saving = true;
      configUi.error = null;
      configUi.saved = false;
      emit();
      let accepted = false;
      try {
        accepted = await form.mutate(ops, form.state?.revision);
      } catch {
        accepted = false;
      }
      configUi.saving = false;
      if (!accepted) {
        configUi.error = "saveFailed";
        emit();
        return;
      }
      configUi.tokenDraft = "";
      configUi.secretDraft = "";
      configUi.saved = true;
      configUi.error = null;
      emit();
      void loadState();
    }

    async function toggleSession(sessionId) {
      if (lifecycle.disposed || store.phase !== "ready" || store.busy.has(sessionId)) return;
      const signal = lifecycle.controller.signal;
      const target = !store.enabled.has(sessionId);
      store.busy.add(sessionId);
      store.error = null;
      emit();
      const { response, data } = await request(
        SET_URL,
        {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sessionId, enabled: target }),
        },
        signal,
      );
      if (isStale(signal)) return;
      store.busy.delete(sessionId);
      if (!response) {
        fail("save-uncertain", "save", sessionId);
        const errorId = store.error.id;
        store.phase = "loading";
        emit();
        await resyncAfterUncertain(errorId);
        return;
      }
      if (!response.ok || !data || data.ok !== true || data.enabled !== target) {
        const code = typeof data?.code === "string" ? data.code : "save-failed";
        fail(code, "save", sessionId);
        return;
      }
      if (data.enabled) store.enabled.add(sessionId);
      else store.enabled.delete(sessionId);
      store.error = null;
      emit();
    }

    function retryError() {
      const error = store.error;
      if (!error || !error.retryable) return;
      if (error.context === "load") void loadState();
      else if (typeof error.sessionId === "string" && store.phase === "ready") void toggleSession(error.sessionId);
    }

    function useStore() {
      return React.useSyncExternalStore(subscribe, getVersion, getVersion);
    }
    function resolveForm(slotForm) {
      if (slotForm && typeof slotForm.mutate === "function") {
        if (slotForm.state) return slotForm;
        if (typeof slotForm.getSnapshot === "function") {
          return {
            state: slotForm.getSnapshot(),
            mutate: (ops, revision) => slotForm.mutate(ops, revision),
          };
        }
        return slotForm;
      }
      if (configForm && typeof configForm.getSnapshot === "function") {
        return {
          state: configForm.getSnapshot(),
          mutate: (ops, revision) => configForm.mutate(ops, revision),
        };
      }
      return null;
    }

    function attachConfigForm(forms) {
      if (!forms || typeof forms.get !== "function") return () => { };
      configForms = forms;
      const form = forms.get(CONFIG_NAMESPACE);
      if (!form || typeof form.getSnapshot !== "function") return () => { };
      configForm = form;
      const unsubscribe = typeof form.subscribe === "function" ? form.subscribe(() => emit()) : () => { };
      emit();
      return () => {
        unsubscribe();
        if (configForm === form) configForm = null;
      };
    }
    function useLocaleRevision() {
      const locale = ctx.locale;
      return React.useSyncExternalStore(
        React.useCallback((callback) => locale.subscribe(callback), [locale]),
        () => locale.getSnapshot().revision,
        () => 0,
      );
    }

    let ctx;

    function translate(key) {
      return ctx.locale.bind(NS)(key);
    }

    function BellIcon({ filled }) {
      const svgProps = {
        viewBox: "0 0 24 24",
        width: 14,
        height: 14,
        "aria-hidden": true,
        focusable: false,
        style: { display: "block" },
      };
      if (filled) {
        return h(
          "svg",
          { ...svgProps, fill: "currentColor" },
          h("path", {
            d: "M12 2.5c-3.45 0-6.25 2.8-6.25 6.25v3.1c0 1.55-.55 2.85-1.23 3.76-.28.38-.02.94.45.94h14.06c.47 0 .73-.56.45-.94-.68-.91-1.23-2.21-1.23-3.76v-3.1c0-3.45-2.8-6.25-6.25-6.25Z",
          }),
          h("path", { d: "M9.95 18.9a2.05 2.05 0 0 0 4.1 0h-4.1Z" }),
        );
      }
      const stroke = {
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.8,
        strokeLinecap: "round",
        strokeLinejoin: "round",
      };
      return h(
        "svg",
        { ...svgProps, ...stroke },
        h("path", {
          d: "M18 8.75a6 6 0 0 0-12 0c0 6-2.2 7.2-2.2 8.5 0 .8.7 1.5 1.6 1.5h13.2c.9 0 1.6-.7 1.6-1.5 0-1.3-2.2-2.5-2.2-8.5Z",
        }),
        h("path", { d: "M9.8 20.2a2.4 2.4 0 0 0 4.4 0" }),
      );
    }

    function RowBell(props) {
      useStore();
      useLocaleRevision();
      const { sessionId } = props;
      const ready = store.phase === "ready";
      const enabled = store.enabled.has(sessionId);
      const busy = store.busy.has(sessionId);
      const failed = store.phase === "error";
      const name = translate("switchName");
      let tooltip;
      if (ready) tooltip = translate(enabled ? "disable" : "enable");
      else if (store.phase === "loading") tooltip = translate("loading");
      else tooltip = translate("retryLoad");
      return h(
        "button",
        {
          type: "button",
          className: "dtn-row-button",
          role: "switch",
          "aria-checked": enabled,
          "aria-label": name,
          "aria-busy": busy || undefined,
          title: tooltip,
          disabled: busy || (!ready && !failed),
          "data-enabled": enabled ? "true" : "false",
          "data-unconfigured": needsConfig() ? "true" : undefined,
          "data-failed": failed ? "true" : undefined,
          onClick: () => {
            if (failed) void loadState();
            else if (needsConfig()) promptConfigure();
            else void toggleSession(sessionId);
          },
        },
        h(BellIcon, { filled: enabled }),
      );
    }

    function MenuToggle(props) {
      useStore();
      useLocaleRevision();
      const { sessionId, useMenuOpenState } = props;
      const menuState = useMenuOpenState();
      const setMenuOpen = menuState[1];
      const ready = store.phase === "ready";
      const enabled = store.enabled.has(sessionId);
      const busy = store.busy.has(sessionId);
      const failed = store.phase === "error";
      let label;
      if (ready) label = translate(enabled ? "menuDisable" : "menuEnable");
      else if (store.phase === "loading") label = translate("loading");
      else label = translate("retryLoad");
      const onSelect = () => {
        if (busy || (!ready && !failed)) return;
        setMenuOpen(false);
        if (needsConfig()) promptConfigure();
        else if (failed) void loadState();
        else void toggleSession(sessionId);
      };
      return h(
        "button",
        {
          type: "button",
          role: "menuitem",
          className: "dtn-menu-item",
          disabled: busy || (!ready && !failed),
          "aria-busy": busy || undefined,
          "data-failed": failed ? "true" : undefined,
          "data-enabled": enabled ? "true" : "false",
          onClick: onSelect,
        },
        h("span", { className: "dtn-menu-icon", "aria-hidden": true }, h(BellIcon, { filled: enabled })),
        h("span", { className: "dtn-menu-label" }, label),
      );
    }

    function ErrorHint() {
      useStore();
      useLocaleRevision();
      const error = store.error;
      const errorId = error ? error.id : undefined;
      const autoDismiss = error !== null && error.context !== "load";
      const holding = React.useRef(false);
      const timerRef = React.useRef(null);
      const arm = React.useCallback(() => {
        if (!autoDismiss || holding.current || errorId === undefined) return;
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          if (store.error && store.error.id === errorId) clearError();
        }, TOAST_MS);
      }, [autoDismiss, errorId]);
      React.useEffect(() => {
        arm();
        return () => {
          if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
          }
        };
      }, [arm]);
      const hold = () => {
        holding.current = true;
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
      };
      const release = () => {
        holding.current = false;
        arm();
      };
      const prompt = store.prompt;
      if (!error && !prompt) return null;
      const promptOnly = !error;
      const content = error
        ? [
          h("span", { key: "mark", className: "dtn-toast-mark", "aria-hidden": true }, "!"),
          h("span", { key: "text", className: "dtn-toast-text" }, translate(errorKey(error))),
          error.retryable
            ? h(
              "button",
              {
                key: "retry",
                type: "button",
                className: "dtn-toast-action dtn-toast-retry",
                onClick: retryError,
              },
              translate("retry"),
            )
            : null,
          h(
            "button",
            {
              key: "dismiss",
              type: "button",
              className: "dtn-toast-action",
              onClick: clearError,
            },
            translate("dismiss"),
          ),
        ]
        : [
          h("span", { key: "mark", className: "dtn-toast-mark dtn-toast-mark-info", "aria-hidden": true }, "i"),
          h("span", { key: "text", className: "dtn-toast-text" }, translate("configurePrompt")),
          h(
            "button",
            {
              key: "configure",
              type: "button",
              className: "dtn-toast-action dtn-toast-configure",
              onClick: () => {
                clearPrompt();
                openConfig();
              },
            },
            translate("goConfigure"),
          ),
        ];
      return h(
        "div",
        {
          className: promptOnly ? "dtn-toast-region dtn-toast-region-center" : "dtn-toast-region",
          onMouseEnter: hold,
          onMouseLeave: release,
          onFocus: hold,
          onBlur: release,
        },
        h(
          "div",
          { className: promptOnly ? "dtn-toast dtn-toast-prompt" : "dtn-toast", role: "alert" },
          ...content,
        ),
      );
    }

    function ConfigPage(props) {
      useStore();
      useLocaleRevision();
      const view = props?.view === "summary" ? "summary" : "page";
      if (view === "summary") {
        return translate(store.configured ? "configSummaryOn" : "configSummaryOff");
      }
      const form = resolveForm(props?.form);
      const tokenSet = markerSet(form?.state, "accessToken");
      const secretSet = markerSet(form?.state, "dingtalkSecret");
      const setDraft = (key) => (event) => {
        let next = event?.target?.value ?? "";
        if (next.includes(SAVED_MASK)) next = next.split(SAVED_MASK).join("");
        configUi[key] = next;
        configUi.error = null;
        configUi.saved = false;
        emit();
      };
      const displayValue = (draftKey, fieldSet) => configUi[draftKey] || (fieldSet && configUi.focusedField === draftKey ? "" : fieldSet ? SAVED_MASK : "");
      const focusField = (draftKey) => () => {
        if (configUi.focusedField === draftKey) return;
        configUi.focusedField = draftKey;
        emit();
      };
      const blurField = (draftKey) => () => {
        if (configUi.focusedField !== draftKey) return;
        configUi.focusedField = null;
        emit();
      };
      const field = (options) =>
        h(
          "label",
          { key: options.key, className: "dtn-config-field" },
          h(
            "span",
            { className: "dtn-config-label" },
            options.label,
            h("span", { className: "dtn-config-state" }, translate(options.fieldSet ? "fieldSaved" : "fieldMissing")),
          ),
          h("input", {
            type: options.type,
            className: "dtn-config-input",
            value: options.value,
            placeholder: options.placeholder,
            autoComplete: "off",
            spellCheck: false,
            onChange: setDraft(options.draftKey),
            onFocus: focusField(options.draftKey),
            onBlur: blurField(options.draftKey),
          }),
          h("span", { className: "dtn-config-hint" }, options.hint),
        );
      return h(
        "div",
        { className: "dtn-config" },
        h("div", { className: "dtn-config-title" }, translate("configTitle")),
        field({
          key: "token",
          label: translate("tokenLabel"),
          hint: translate("tokenHint"),
          placeholder: tokenSet ? translate("savedPlaceholder") : translate("tokenPlaceholder"),
          value: displayValue("tokenDraft", tokenSet),
          fieldSet: tokenSet,
          draftKey: "tokenDraft",
          type: "password",
        }),
        field({
          key: "secret",
          label: translate("secretLabel"),
          hint: translate("secretHint"),
          placeholder: secretSet ? translate("savedPlaceholder") : translate("secretPlaceholder"),
          value: displayValue("secretDraft", secretSet),
          fieldSet: secretSet,
          draftKey: "secretDraft",
          type: "password",
        }),
        configUi.error
          ? h("p", { className: "dtn-config-error", role: "alert" }, translate(configUi.error))
          : configUi.saved
            ? h("p", { className: "dtn-config-saved", role: "status" }, translate("saveSuccess"))
            : null,
        h(
          "button",
          {
            type: "button",
            className: "dtn-config-save",
            disabled: configUi.saving,
            onClick: () => void saveConfig(props?.form),
          },
          translate(configUi.saving ? "saving" : "save"),
        ),
      );
    }

    const CSS = [
      ".dtn-row-button{box-sizing:border-box;border-radius:var(--dsw-radius-xs);cursor:pointer;width:24px;height:24px;color:var(--dsw-alias-label-tertiary);background:transparent;border:none;flex:none;justify-content:center;align-items:center;margin:-4px;padding:0;display:inline-flex}",
      '.dtn-row-button[data-enabled="true"]{color:var(--dsw-alias-brand-primary)}',
      '.dtn-row-button[data-failed="true"]{color:var(--dsw-alias-state-error-primary)}',
      ".dtn-row-button:disabled{opacity:.4;cursor:default}",
      ".dtn-row-button:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:-2px}",
      '@media (hover:hover){.dtn-row-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.dtn-row-button[data-enabled="false"]:hover:not(:disabled){color:var(--dsw-alias-label-primary)}}',
      ".dtn-menu-item{box-sizing:border-box;width:100%;min-height:var(--dsh-menu-row-height,32px);border-radius:var(--dsw-radius-md);cursor:pointer;color:var(--dsw-alias-label-primary);text-align:left;background:transparent;border:none;align-items:center;gap:6px;padding:6px 8px;font-size:13px;line-height:20px;display:flex;font-family:inherit}",
      ".dtn-menu-item:disabled{opacity:.4;cursor:default}",
      ".dtn-menu-item:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:-2px}",
      "@media (hover:hover){.dtn-menu-item:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}",
      ".dtn-menu-icon{width:14px;height:14px;flex:none;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-menu-icon,var(--dsw-alias-label-secondary))}",
      '.dtn-menu-item[data-enabled="true"] .dtn-menu-icon{color:var(--dsw-alias-brand-primary)}',
      ".dtn-menu-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".dtn-toast-region{position:fixed;right:16px;bottom:16px;z-index:10000;display:flex;flex-direction:column;gap:8px;max-width:min(380px,calc(100vw - 32px));pointer-events:none}",
      ".dtn-toast-region-center{left:50%;top:50%;right:auto;bottom:auto;transform:translate(-50%,-50%);align-items:center;width:max-content;max-width:min(420px,calc(100vw - 32px))}",
      ".dtn-toast{pointer-events:auto;display:flex;align-items:center;gap:8px;padding:10px 12px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);font-size:13px;line-height:20px}",
      ".dtn-toast-prompt{padding:12px 16px;box-shadow:var(--dsw-shadow-lv3,0 8px 24px rgba(0,0,0,.18))}",
      ".dtn-toast-mark{flex:none;width:18px;height:18px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:600;color:var(--dsw-alias-bg-overlay);background:var(--dsw-alias-state-error-primary)}",
      ".dtn-toast-text{flex:1;min-width:0}",
      ".dtn-toast-action{flex:none;cursor:pointer;border:none;background:transparent;border-radius:var(--dsw-radius-sm);padding:2px 6px;font:inherit;font-size:12px;line-height:18px;color:var(--dsw-alias-link)}",
      ".dtn-toast-action:hover{background:var(--dsw-alias-interactive-bg-hover)}",
      ".dtn-toast-action:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:1px}",
      ".dtn-config{display:flex;flex-direction:column;gap:14px;max-width:560px;padding:4px 0}",
      ".dtn-config-title{font-size:14px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary)}",
      ".dtn-config-field{display:flex;flex-direction:column;gap:6px;min-width:0}",
      ".dtn-config-label{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}",
      ".dtn-config-state{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}",
      ".dtn-config-input{box-sizing:border-box;width:100%;height:34px;padding:0 10px;border:0.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;outline:none}",
      ".dtn-config-input:focus{border-color:var(--dsw-alias-brand-primary)}",
      ".dtn-config-hint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}",
      ".dtn-config-error{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}",
      ".dtn-config-saved{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-success-primary)}",
      ".dtn-config-save{align-self:flex-start;height:32px;padding:0 14px;border:none;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);font:inherit;font-size:13px;line-height:20px;cursor:pointer}",
      ".dtn-config-save:disabled{opacity:.5;cursor:default}",
    ].join("\n");

    return {
      inject: ["slots", "locale"],
      apply(appCtx) {
        ctx = appCtx;
        lifecycle.disposed = false;
        lifecycle.controller = new AbortController();
        store.phase = "loading";
        store.enabled = new Set();
        store.busy = new Set();
        store.error = null;
        store.prompt = null;
        store.version = 0;
        configForms = null;
        configUi.tokenDraft = "";
        configUi.secretDraft = "";
        configUi.focusedField = null;
        configUi.saving = false;
        configUi.error = null;
        configUi.saved = false;

        ctx.effect(() => {
          const style = document.createElement("style");
          style.setAttribute("data-dsh-plugin", NS);
          style.textContent = CSS;
          document.head.appendChild(style);
          return () => style.remove();
        }, "dsh-dingtalk-notify: styles");

        ctx.effect(() => {
          const offZh = ctx.locale.register(NS, "zh", zh);
          const offEn = ctx.locale.register(NS, "en", en);
          return () => {
            offEn();
            offZh();
          };
        }, "dsh-dingtalk-notify: locale");

        ctx.slots.inject("sidebar.workspaces.session.row.action", () =>
          ctx.slots.register(
            {
              name: "sidebar.workspaces.session.row.action",
              id: "dsh-dingtalk-notify-bell",
              order: 210,
            },
            RowBell,
          ),
        );
        ctx.slots.inject("sidebar.workspaces.session.menu.item", () =>
          ctx.slots.register(
            {
              name: "sidebar.workspaces.session.menu.item",
              id: "dsh-dingtalk-notify-menu",
              order: 405,
            },
            MenuToggle,
          ),
        );
        ctx.slots.inject("shell.overlay", () =>
          ctx.slots.register(
            {
              name: "shell.overlay",
              id: "dsh-dingtalk-notify-error",
            },
            ErrorHint,
          ),
        );

        try {
          const configService = typeof ctx.get === "function" ? ctx.get("configForms") : undefined;
          if (configService && typeof configService.get === "function") {
            ctx.effect(() => {
              configForms = configService;
              return attachConfigForm(configService);
            }, "dsh-dingtalk-notify: shared config forms");
          }
        } catch {
          configForms = null;
        }
        if (ctx.inject) {
          try {
            ctx.inject(["configForms"], (scope) => {
              if (scope?.configForms && typeof scope.configForms.get === "function") {
                configForms = scope.configForms;
                scope.effect?.(() => attachConfigForm(scope.configForms), "dsh-dingtalk-notify: config forms");
              }
            });
          } catch {
            // optional service
          }
        }
        if (ctx.inject) {
          try {
            ctx.inject(["pluginNavigation"], (scope) => {
              if (scope?.pluginNavigation && typeof scope.pluginNavigation.openBundle === "function") {
                navigation = scope.pluginNavigation;
                scope.effect?.(() => () => {
                  navigation = null;
                }, "dsh-dingtalk-notify: navigation");
              }
            });
          } catch {
            // optional service
          }
        }
        ctx.slots.inject("plugins.row.config", () =>
          ctx.slots.register(
            {
              name: "plugins.row.config",
              key: `${PACKAGE_NAME}#${ROW_ID}`,
            },
            ConfigPage,
          ),
        );
        ctx.slots.inject("plugins.bundle.config", () =>
          ctx.slots.register(
            {
              name: "plugins.bundle.config",
              key: PACKAGE_NAME,
            },
            ConfigPage,
          ),
        );

        ctx.effect(
          () => () => {
            lifecycle.disposed = true;
            lifecycle.controller?.abort();
            if (promptTimer !== null) {
              clearTimeout(promptTimer);
              promptTimer = null;
            }
          },
          "dsh-dingtalk-notify: requests",
        );

        void loadState();
      },
    };
  },
});
