# 无头 Chrome 管理器（agent 浏览器）

## 作用

- 维护一份与「本机 Google Chrome」版本对齐的 `chrome-headless-shell`，默认位置 `$DSH_HOME/vendor/chrome-headless-shell-<platform>-<arch>/`。
- 每次 DSH 启动时后台比对版本；不一致才从 Chrome for Testing 下载并原子替换，一致则直接返回。
- 附带 `link.mjs`，把 `ego-browser` 的 `chromePath` 指到这份二进制（幂等、带备份）。

## 为什么需要

macOS 上直接运行 `Google Chrome.app` 的二进制，即使带 `--headless=new` 也会注册为 Foreground GUI 应用，Dock 里出现无法关闭的 Chrome 图块（Chromium bug 458409060）。`chrome-headless-shell` 没有 app bundle，因此没有 Dock 图块；副作用是它必须自己跟踪 Chrome 版本。

## 环境要求

- Node.js ≥ 24.9（DSH 0.2.1-rc.2 起要求 Node 24，Node 22 已不受支持）
- DSH CLI ≥ 0.2.1-rc.2
- 本机安装 Google Chrome（默认 `/Applications/Google Chrome.app`）

## 使用

```bash
node bin/sync.mjs        # 对齐版本
node bin/link.mjs        # 写入 profile patch 的 chromePath
# 重启 DSH Desktop
```

`ego_doctor` 里应看到：

```
browser binary: <DSH_HOME>/vendor/chrome-headless-shell-mac-arm64/chrome-headless-shell (from settings)
headless setting: on
```

## 运行细节

- 同步前先比对本机 Chrome 与已装 shell 的主/次版本；一致时不访问网络。
- 需要更新时从 Chrome for Testing 的 known-good 索引挑选同一主版本的最新构建；索引尚未收录刚发布的 Chrome 时，会探测该版本对应的存储 URL。
- 下载、校验（`--version`）、替换都是原子操作并保留回滚；失败时清理临时文件，旧安装保持不变。
- 每个网络请求都有超时；多个 DSH 同时启动时用 `vendor/ego-headless-shell-sync.lock` 串行化，崩溃遗留的锁按 pid/时间回收。
- 替换完成后停止正在运行的 agent 浏览器：优先执行 dsh-ego-browser 自带的 `--stop`，其次按 `~/.local/state/ego-lite-linux/browser.json` 的 pid 发送 SIGTERM 并等待退出，最后回退 `pkill`。
- 同步结果写入 `$DSH_HOME/vendor/ego-headless-shell-sync.json`；后台日志写入 `$DSH_HOME/logs/ego-headless-shell-sync.log`。
- `link.mjs` 正确识别并替换 `cordis.patch.yml` 中被 YAML 折成多行的 `chromePath`，不会再留下损坏的续行。

## 限制

- `chrome-headless-shell` 无窗口，ego-browser 的「弹出窗口」不可用；需要人工接管时临时把 `chromePath` 指回 Chrome.app，或用 `ego_login_import` 导入登录态。
- 需要本机装有 Google Chrome（默认 `/Applications/Google Chrome.app`）；否则用 `--chrome` 指定路径。指定自定义二进制时按它相邻的 `Info.plist` 读取版本，读不到再执行 `--version`。
- 下载来源：`https://googlechromelabs.github.io/chrome-for-testing/`，二进制与 Chrome 同源（Chrome for Testing）。
