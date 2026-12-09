# 无头 Chrome 管理器（agent 浏览器）

## 作用

- 维护一份与「本机 Google Chrome」版本对齐的 `chrome-headless-shell`，默认位置 `$DSH_HOME/vendor/chrome-headless-shell-<platform>-<arch>/`。
- 每次 DSH 启动时后台比对版本；不一致才从 Chrome for Testing 下载并原子替换，一致则直接返回。
- 附带 `link.mjs`，把 `ego-browser` 的 `chromePath` 指到这份二进制（幂等、带备份）。

## 为什么需要

macOS 上直接运行 `Google Chrome.app` 的二进制，即使带 `--headless=new` 也会注册为 Foreground GUI 应用，Dock 里出现无法关闭的 Chrome 图块（Chromium bug 458409060）。`chrome-headless-shell` 没有 app bundle，因此没有 Dock 图块；副作用是它必须自己跟踪 Chrome 版本。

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

## 限制

- `chrome-headless-shell` 无窗口，ego-browser 的「弹出窗口」不可用；需要人工接管时临时把 `chromePath` 指回 Chrome.app，或用 `ego_login_import` 导入登录态。
- 需要本机装有 Google Chrome（默认 `/Applications/Google Chrome.app`）；否则用 `--chrome` 指定路径。
- 下载来源：`https://googlechromelabs.github.io/chrome-for-testing/`，二进制与 Chrome 同源（Chrome for Testing）。
