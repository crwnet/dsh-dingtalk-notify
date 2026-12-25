# 钉钉通知（DingTalk notifications）

在 DSH 会话任务结束或等待你操作时，向钉钉自定义机器人发送一条简短消息。每个会话单独开关，默认全部关闭。

## 功能

- **完成通知**：会话进入空闲且最近一回合正常结束（`completed`、`error`、`blocked`、`aborted`、`interrupted`、`max-tokens`）时发送；同一回合只发一次，过期（超过 2 分钟）不补发。
- **等待通知**：审批或提问请求持续 3 秒未处理时发送；同一会话的并发等待只通知一次，子代理使用根会话的设置与名称。
- **隐私**：只发送标题、工作区名称、耗时、回合、时间和固定类别词，不发送回复正文、目录路径、审批原因、工具名或问题内容。
- 新会话、分叉会话和子代理会话默认关闭通知。

## 配置

在「插件 → 钉钉通知」中填写两项（均为密钥字段）：

- `accessToken`：钉钉机器人「WebHook地址」中 access_token= 后面的值。
- `dingtalkSecret`：钉钉机器人「加签密钥」的值，以 SEC 开头。

## 发送与安全

- 请求：`HMAC-SHA256(key=secret, data=timestamp + "\n" + secret)`，Base64 并 URL 编码；消息为钉钉 Markdown。
- 只发往钉钉固定端点，单次尝试、不重试、不跟随重定向、10 秒超时；HTTP 2xx 且 `errcode === 0` 才算成功。
- 日志和诊断信息经 `redactSensitive` 擦除 webhook、token、`sign` 参数和加签密钥。
- 不读取文件、环境变量或凭据文件；工作区名称只取登记的 `title`，形似绝对路径时省略。

## 存储

- 使用插件自己的 DSH JSON 单元 `dsh_dingtalk_notify`（`version: 1`，表 `sessions`），只保存已启用的会话 id。
- 写入先持久化再更新内存；失败保持原状态。启动时异步清理已不存在的会话记录，清理过程不会覆盖期间的用户改动。

## 接口

- `GET /api/dsh-dingtalk-notify/state` → `{ ok, enabledIds, configured, missing, hasAccessToken, hasSecret }`
- `POST /api/dsh-dingtalk-notify/set`，请求体 `{ sessionId, enabled }` → `{ ok, sessionId, enabled }`

接口走 DSH 自身连接认证；会话 id 需符合 `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`，请求体上限 16 KiB，非法会话或子代理返回失败码。

## 开发

- 格式化：`npm run format` / `npm run format:check`。
