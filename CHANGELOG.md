# Changelog

## 0.2.0 — 2026-12-15

为 DSH 0.2.1-rc.2+（Node.js 24）与 dsh-ego-browser 0.17.2 适配，并修复同步链路的可靠性问题。

### 要求变化

- Node.js 最低版本由 22 提升到 **24.9**（DSH 0.2.1-rc.2 起不再支持 Node 22）。`package.json` 的 `engines.node`、`install.sh` 检查与 README 已同步。
- 声明 `engines.dsh` / `dsh.engines.dsh` 为 `>=0.2.1-rc.2`。

### 修复

- `bin/link.mjs` 不再破坏被 YAML 折成多行的 `chromePath`；注入与 `--undo` 都会正确吞掉续行。YAML 编辑逻辑抽到 `lib/patch.mjs`。
- 同一秒内连续执行 link/undo 时，备份文件不再互相覆盖（文件名带毫秒并在冲突时追加序号）。
- `chromeVersion(binary)` 不再忽略自定义 `--chrome` 路径：优先读取该二进制相邻的 `Contents/Info.plist`，读不到再执行 `--version`。
- 下载、索引请求与版本探测加上超时，避免后台同步挂死。
- 下载改为流式写盘并增量计算 SHA-256，避免把整包读进内存（8 GB 机器上更安全）。
- 写入 `chromePath` 时正确转义 Windows 路径的反斜杠。
- 同步改为加锁执行（`vendor/ego-headless-shell-sync.lock`，可按 pid 与时间回收陈旧锁），避免多个 DSH 同时下载/替换；若上次替换在两次 rename 之间中断，会先还原 `.old-*` 备份而不是删掉唯一副本。

### 改进

- 停止正在运行的 agent 浏览器改为分层策略：优先 dsh-ego-browser 自带的 `--stop`，其次按 `~/.local/state/ego-lite-linux/browser.json` 的 pid 发送 SIGTERM 并等待退出，最后才回退到 `pkill`。
- 启动同步的错误不再静默：子进程 stderr 写入 `$DSH_HOME/logs/ego-headless-shell-sync.log`，启动失败会通过 `ctx.logger` 报告；同步结果写入 `$DSH_HOME/vendor/ego-headless-shell-sync.json`。
- 原子替换更稳健：校验 `--version`、使用 Node 文件 API 设权限、失败时回滚、清理遗留的 `.old-*` 目录。

### 测试

- 新增 `node:test` 单元测试（`npm test`）：YAML 折行注入/移除/幂等、版本比较与 CfT 构建选择、Chrome 版本探测。
