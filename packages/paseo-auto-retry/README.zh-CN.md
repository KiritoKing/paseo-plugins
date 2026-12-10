# @chlrc/paseo-auto-retry

[English README](README.md)

Paseo 插件：在主会话的 agent harness 返回可恢复的瞬态错误时，自动按退避策略向同一会话发送续跑消息。

## 功能

- **内置可恢复错误规则**（可在设置中逐项开关）：
  - Codex：`Selected model is at capacity` 等容量不足错误
  - Antigravity / AGY：`User location is not supported for the API use`（`FAILED_PRECONDITION` 400）
  - Antigravity / AGY：`MODEL_CAPACITY_EXHAUSTED` / `No capacity available`（503）
  - Claude / 通用：529 `overloaded_error`（含 Claude 尾条报错文本）与 502/503/504/断流等瞬态传输错误
- **自定义正则规则**：支持在设置页添加、启停、删除忽略大小写的正则表达式，并按需限定 Provider。
- **安全护栏**：
  - 仅作用于主会话，自动跳过 subagent（`parentAgentId !== null`）与 background agent。
  - 硬排除用户取消、鉴权失败（401/403）、额度/账单耗尽、上下文超长等不可自动恢复错误。
  - 发送前复查会话状态：若会话已归档、正在运行、等待权限确认或有新的用户消息，则自动取消待发重试。
- **会话内倒计时控制**：仅在存在待执行重试时于输入框栏显示 Composer Pill，点击弹出面板支持「立即继续」与「取消」。

## 语义边界

Paseo 插件无法拦截 harness 内部单次 HTTP 请求做无消息原地重试。本插件通过 `agent.turn.after` 识别失败回合，再经 `paseo.agents.ref(id).send(...)` 发送续跑提示词以沿用当前会话上下文。

## 开发与检查

在仓库根目录执行：

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @chlrc/paseo-auto-retry typecheck
pnpm --filter @chlrc/paseo-auto-retry test
paseo plugin install ./packages/paseo-auto-retry
```
