# Headless Chrome for agent browser

`dsh-ego-headless-shell` 让 [dsh-ego-browser](https://github.com/omdsh-dev/dsh-ego-browser) 用 **Chrome for Testing 的 `chrome-headless-shell`** 来跑 agent 浏览器，从而在 macOS 上**不出现 Dock 图标**；同时每次 DSH 启动时自动把 shell 版本对齐到本机 Chrome，Chrome 升级后不用再手动换二进制。

## 环境要求

- Node.js **≥ 24.9**（DSH 0.2.1-rc.2 起要求 Node.js 24，已不再支持 Node 22）
- DSH Desktop，CLI **≥ 0.2.1-rc.2**（`dsh.engines.dsh` 声明）
- 本机已安装 Google Chrome（默认读取 `/Applications/Google Chrome.app`；其他路径在同步时用 `--chrome <path>` 指定，并会按该二进制的相邻 `Info.plist` 读取版本）

## 它解决什么

- 内置浏览器（ego-lite）默认直接跑 `Google Chrome.app`。即使加了 `--headless=new`，macOS 上 Chrome 仍会注册成一个 Foreground GUI 应用，Dock 里留下一个点不掉的 Chrome 图标（Chromium bug [458409060](https://issues.chromium.org/issues/458409060)）。
- `chrome-headless-shell` 是纯命令行二进制，没有 app bundle，因此没有 Dock 图块；但它需要单独下载，而且版本必须跟本机 Chrome 大致一致。
- 本插件把「对齐版本」这件事自动化：DSH 启动时后台跑 `sync.mjs`，版本一致就直接退出，不一致才从 Chrome for Testing 下载并原子替换。

## 安装（DSH 桌面版）

```bash
git clone https://github.com/Kc-j7/dsh-ego-headless-shell.git
cd dsh-ego-headless-shell
sh install.sh          # 对齐版本 + 写入 chromePath（幂等、带备份）
```

然后：

1. 重启 DSH Desktop；
2. 在「插件」页把该目录添加为本地插件（或让 DSH 助手执行 `plugin_manager install_bundle`，target 指向该目录）——这样每次 DSH 启动都会自动做版本同步。

也可以只下载 ZIP（仓库页 Code → Download ZIP），解压后同样跑 `sh install.sh`。

装好后的行为：

- 每次 DSH 启动后台检查一次 `Google Chrome` 版本，与 `vendor/chrome-headless-shell-*` 不一致时自动下载、替换、并结束正在运行的 agent 浏览器进程（下一次 `ego_*` 调用会用新二进制冷启动）。停止浏览器时优先调用 `dsh-ego-browser` 自带的 `--stop`，其次按 `browser.json` 的 pid 优雅结束，最后才回退到 `pkill`。
- 版本一致时不联网、不下载二进制，只做一次本地版本比对并更新状态文件。
- 同步结果写在 `$DSH_HOME/vendor/ego-headless-shell-sync.json`，后台日志在 `$DSH_HOME/logs/ego-headless-shell-sync.log`；多个 DSH 同时启动时由 `vendor/ego-headless-shell-sync.lock` 保证只有一个同步在跑（崩溃留下的锁会自动回收）。

## 手动命令

```bash
node bin/sync.mjs            # 对齐版本（需要时下载）
node bin/sync.mjs --check    # 只检查；过期返回退出码 2
node bin/sync.mjs --force    # 强制重新下载
node bin/sync.mjs --json     # 机器可读输出
node bin/link.mjs --undo     # 撤销 chromePath 注入
```

`--home` 可覆盖 `DSH_HOME`（默认 `~/Library/Application Support/dsh-desktop/harness`）；`--chrome <path>` 可指定非默认位置的 Chrome。

## 状态与排查

```bash
node bin/sync.mjs --check              # 是否过期（2 = 需要更新）
cat "$DSH_HOME/vendor/ego-headless-shell-sync.json"
tail -n 50 "$DSH_HOME/logs/ego-headless-shell-sync.log"
```

## 配置项

插件本身没有配置；它会修改 profile patch 里的这一条：

```yaml
- id: ego-browser
  name: dsh-ego-browser
  config:
    chromePath: "/Users/<you>/Library/Application Support/dsh-desktop/harness/vendor/chrome-headless-shell-mac-arm64/chrome-headless-shell"
```

`headless: true` 等其他字段保持原样。

## 已知取舍

- **`chrome-headless-shell` 没有窗口模式**：ego-browser 面板里的「弹出窗口（Pop out）」接管功能在它上面不可用。需要亲手操作/登录时，把 `chromePath` 临时指回 `Google Chrome.app`（`node bin/link.mjs --undo` 后重启，或手动改那一行），或者用 `ego_login_import` 从自己的 Chrome 导入 Cookie。
- 实时画面（CDP screencast）不受影响，右栏照常显示。
- 主要是 macOS 的问题修复；Linux/Windows 逻辑同样可用，但那边 Chrome 本来就不注册 Dock 图块。
- macOS 上需要装有 `/Applications/Google Chrome.app` 才能确定目标版本；装了但不在默认路径时，用 `--chrome <path>` 指定。

## 目录结构

```
bin/sync.mjs      版本同步 CLI（也是插件的后台任务）
bin/link.mjs      向 profile patch 注入/撤销 chromePath
lib/chromium.mjs  版本探测、CfT 索引匹配、下载、原子替换、停止浏览器
lib/patch.mjs     cordis.patch.yml 的 chromePath 编辑（处理 YAML 折行）
index.js          DSH Host 插件：启动时后台同步（日志写入 $DSH_HOME/logs）
test/             node:test 单元测试（npm test）
cordis.patch.yml  bundle 补丁
```

## License

MIT
