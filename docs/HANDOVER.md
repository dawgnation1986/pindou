# 豆纸铺 · 交接文档（HANDOVER）

> 交接对象：后续维护者 / 运维。原理细节见 `docs/TECHNICAL.md`，本文聚焦「现在是什么状态、怎么用、坏了怎么修、还有哪些坑」。
> 最近更新：APK 构建修复 + App 开屏保险 + 隧道恢复（2026-12-20 晚）：① 真机打开只停在启动图 → 根因是 `assembleDebug` 不内嵌 JS、手机连不到 Metro；工作流改 `assembleRelease`（内嵌 Hermes `assets/index.android.bundle`，Expo 模板默认 debug.keystore 签名可直接安装），新增 `unzip -l` 校验 `assets/index.android.bundle`，Artifact 改名 `pindou-android-release-apk`（run #4 因校验步骤相对路径写成 `mobile/android/...` 失败；run #5 因 Gradle 插件仓库偶发解析 `foojay-resolver-convention` 失败，已给构建加 3 次重试 + 插件仓库重试参数 + IPv4 优先；**run #6（`4f291e1`）全部步骤成功，产物 27.5MB，zip 内 `app-release.apk` 已校验内嵌 JS**）。② `mobile/App.js` 加开屏保险：启动图最多 3.5 秒强制收起、存储读取 2.2 秒超时兜底、`AppErrorBoundary` 兜底页（重新加载 / 清除地址）、WebView 20 秒加载超时弹重试/更换地址，不再进不去。③ 原 Cloudflare quick tunnel 因 QUIC 长时间无网络活动掉线（URL 变 1016 无法解析），且本机出口 IP 创建新 quick tunnel 被 Cloudflare 返回 429/1015 限流；`start-tunnel.bat` 已加 `--protocol http2 --edge-ip-version 4`，期间临时用 SSH 隧道：Serveo 匿名隧道只能活 10 分钟已过期，现用 localhost.run `ssh -R 80:127.0.0.1:8190 nokey@localhost.run`（当前地址 `https://f4d67bde731a8c.app.lhr.life`，重连会换、免费档约 0.8 秒延迟）；`bin/tunnel-proxy.mjs` 已对非本机 Host 强制补 `X-Forwarded-Proto: https`（localhost.run 不传该头，否则 `/api/config` 会返回 `ws://域名:8081/ws`），稍后再重试回 Cloudflare。此前：第十一轮画室形状/对称工具（直线 L / 矩形 R / 圆形 C / 镜像对称 M，35/35 浏览器验证通过）与 App 地址页「测试并打开」/历史地址/自动补协议、`bin/tunnel-proxy.mjs` 单端口代理（HTTP→8188，`/ws`→8081，HTTPS 下 `App::wsUrl()` 自动返回同源 `wss://域名/ws`）。安卓 APK 云端构建（GitHub Actions `.github/workflows/android-apk.yml`，run #1 成功但为 debug 包）；**修正（同日）**：真机实测 debug APK（`assembleDebug`）不内嵌 JS、手机连不到 Metro 只会停在启动图，工作流已改为 `assembleRelease`（Expo 模板默认 debug.keystore 签名，JS 打进 APK）+ 校验 `assets/index.android.bundle`，Artifact 改名 `pindou-android-release-apk`（`app-release.apk`）；第十轮补丁（错色豆子不改图纸设计色，`patterns.bead_colors` 覆盖表，正式库图纸 29 两格已还原为 F18）。第十轮修订：云拼豆「填色本」式填色（半透明图纸 + 底部色号 → 填完变立体豆子 + 4 个显示开关 + 色板/用色搜索）。此前：第九轮、第八轮、第七轮、GitHub 公开仓库与 `mobile/` 安卓 App。
> 服务状态：正式 8188 / 8081 已于 2026-12-20 15:48 由项目主用 `start.bat` 启动，目前正在运行（Web PID 29992、实时协作 PID 20816，`/api/health` 正常）；第十轮及补丁测试仅在隔离副本 `storage/tmp-e2e` 进行并已清理，正式库仅由 `Db::migrate()` 自动新增了 `patterns.progress` / `progress_rev` / `bead_colors` 三列（`bead_colors` 目前全部为空），另对图纸 29 做过一次两格还原修复（见下）。

---

## 1. 当前状态一览

| 项目 | 状态 |
| --- | --- |
| 正式站点 | `http://127.0.0.1:8188`（PHP 内置服务器，`public/router.php`）；**运行中**（2026-12-20 15:48 项目主启动，PID 29992，16:05 复核 `/api/health` ok） |
| 正式实时协作 | `ws://127.0.0.1:8081/ws`（`bin/collab-server.php`）；**运行中**（PID 20816） |
| 临时外网隧道 | 单端口代理 `http://127.0.0.1:8190`（`node bin/tunnel-proxy.mjs`，HTTP→8188、WS `/ws`→8081）运行中。Cloudflare quick tunnel 于 17:31 后 QUIC 连续超时断开、旧地址 `harvard-carey-has-sit.trycloudflare.com` 已 1016 失效；重开时本机出口 IP 被 Cloudflare 限流（`429 Too Many Requests` / `error code: 1015`），待几分钟后再用 `start-tunnel.bat`（已加 `--protocol http2 --edge-ip-version 4`）重试。**当前可用临时隧道为 localhost.run**：`ssh -R 80:127.0.0.1:8190 nokey@localhost.run`（后台 SSH，日志地址 `https://f4d67bde731a8c.app.lhr.life`），已实测 `/api/health` 200、首页 200、`/api/config` 返回 `wss://f4d67bde731a8c.app.lhr.life/ws`（`tunnel-proxy.mjs` 对非本机 Host 强制 `X-Forwarded-Proto: https`，弥补 localhost.run 不传该头的问题）、`/ws` 升级返回 101 Switching Protocols。免费档延迟约 0.8~3 秒、域名会轮换/过期，重连会换新地址；Serveo 匿名隧道已实测仅存活 10 分钟（过期提示 anonymous tunnels last 10 minutes）不再作为首选。`tunnel-proxy.mjs` 已重启接管 8190。隧道进程重启即失效，临时目录/`.cache` 均指向 `D:\Pdou\.cache`，不写系统盘 |
| 数据目录 | `D:\Pdou\storage`（`pindou.sqlite`、`secret.key`、`installed.lock`、`users\{用户名}_{id}_{注册时间}\...`、`logs\`、`sessions\`、`tmp\`） |
| 是否已安装 | 是（`installed.lock` 存在；`/api/config` 返回 `installed:true`） |
| 正式库内容 | `users` 5 个：`demo`(admin) + `xiaoman`/`ali`/`lulu`（演示账号）+ `rain`（**项目主亲自在正式站点体验时注册的账号**，含其图纸、与 demo 的好友关系/私聊/房间密码测试数据，**不要当测试垃圾删除**）；项目主 15:48 起有新增图纸（如 `pattern 31` 等，以库为准）；`storage/users/` 5 个命名目录（`demo_1_20261119-151539` 等）。第十轮起 `patterns` 已自动迁移出 `progress`（空串=整张待填）/ `progress_rev`（0）/ `bead_colors`（错色豆子覆盖表，JSON 或空串）三列。补丁修复：图纸 29（`像素小橘猫 · 复刻`，user 11 / Rain，48×48）被旧版画笔误写的 idx 972 / 1020 两格由 A6(5) 还原为 F18(154)，对应进度位清零，写入系统修复 op（`actor_name='系统修复'`，`revision 7→8`、`progress_rev 15→16`、`placed=117`），封面已重建；其它图纸未动（图纸 32 有项目主自己当前测试的进度） |
| 临时测试产物 | 已清理：隔离 Web（8198）、WS（8098）、静态预览（8197）、无头 Chrome（9334）、`storage/tmp-e2e`、`.cache/chrome-*`、`.cache/t_fix_*.mjs`、`.cache/repair29.php`、`public/__bead_check.html`、`public/__export_check.html` 等均已删除；`storage/tmp` 为空。隔离端口已确认关闭；正式 8188/8081 运行中 |
| 语法检查 | 全量 `php -l` 26 个 PHP 文件通过；`node --check` 17 个 JS 模块通过；安卓 App `expo export --platform android` / `expo prebuild` / `expo-doctor 20/20` 通过 |
| 公开仓库 | <https://github.com/dawgnation1986/pindou>（`main` 分支；`storage/`、`mobile/node_modules/`、`mobile/android/`、`.cache/`、`.workbuddy/` 等已忽略） |
| 安卓 App | `mobile/`（React Native + Expo WebView 壳，包名 `com.douzhipu.pindou`，已装依赖并验证打包；未真机实测）；地址页支持**随时更换地址**（右上角「更换地址」）、`/api/health` 连接测试（失败可「仍然打开」）、最近 6 个历史地址芯片；未写协议时内网地址自动补 `http://`、其它域名补 `https://`；局域网访问用 `bin\start-web-lan.bat` + `bin\start-collab-lan.bat`，外网测试用根目录 `start-tunnel.bat`；**GitHub Actions** 工作流 `.github/workflows/android-apk.yml`（Node 22 + JDK 17 → `npm ci` → `expo prebuild --platform android --no-install` → `gradlew assembleRelease` → 校验内嵌 JS bundle → 上传），push `mobile/**` 自动触发或 Actions 页手动 Run workflow，Artifact `pindou-android-release-apk` 含 `app-release.apk`（release 构建，**内嵌 Hermes JS，装到手机可直接打开**；签名用 Expo 模板默认 `debug.keystore`，仅适合测试；30 天过期。旧 `assembleDebug` 的 `pindou-android-debug-apk` 因不内嵌 JS 只停在启动图，已弃用）。run #6（`4f291e1`）产物已验证（含 1,316,828 字节 `assets/index.android.bundle`），本机另存一份 `mobile/dist/pindou-android-release.apk`（68,543,200 字节，已 gitignore） |
| 体验账号 | `demo / pindou123`（管理员）；`xiaoman`、`ali`、`lulu` 密码同为 `pindou123`；`rain` 密码由本人设置 |

**第十六轮：正式部署到云服务器（2026-12-22 晚，pd.miyuku.dpdns.org）**

- **环境**：宝塔面板站点，站点根 `/www/wwwroot/pd.miyuku.dpdns.org`，Nginx 1.30.9 + PHP 8.2.37 FPM；`pdo_sqlite` / `gd` / `mbstring` / `curl` / `openssl` / `intl` 可用，`disable_functions` 禁用 `exec / proc_open` 等，`open_basedir` 限定站点根 + `/tmp`。面板提供的 MySQL 5.7 未使用（应用仍是 SQLite），数据目录为 `p.php/storage`。
- **部署布局（无需改 Nginx rewrite）**：站点根放 `index.html`、`assets/`、`api.php`、`media.php`、`404.html`；应用源码与 `storage/` 放在 `p.php/`（目录名以 `.php` 结尾，Nginx 的 PHP location 对 `/p.php/...` 返回 404，保证 `config.php`、`pindou.sqlite`、用户原图不能被直接下载）；根 `api.php` / `media.php` 仅 `require __DIR__.'/p.php/bootstrap.php'` 后调用 `Pindou\Api::handle()` / `Pindou\Media::serve()`；`p.php/public/assets/palette.json` 为 `Palette` 需要的色卡副本。
- **路由兼容（代码改动）**：`Api::handle()` 支持 PATH_INFO 形式 `/api.php/...`（剥掉 `/api.php` 还原 `/api`）；前端 `api.js` 与 `editor.js` 的直连 fetch 统一走 `/api.php/...`；媒体 URL 改为 `/media.php/cover/...`、`/media.php/avatar/...`（新增 `src/Media.php` 与 `public/media.php`，`router.php` 同步支持，旧 `/media/cover`、`/media/avatar` 仍兼容）；`PatternService::cleanAvatar` 与 `editor.js` / `ui.js` 头像校验正则兼容新旧前缀。本机内置服务器（8188）经 `public/router.php` 同样可用。
- **SPA 直达兜底**：站点根 `404.html` 检测到非静态资源、非 `p.php` / 接口 / 媒体的 404 时，用 JS 跳回 `/?__r=<原 path+search+hash>`；`app.js` 新增 `resolveInitialRoute()` 读取 `__r`、`history.replaceState` 还原真实地址再渲染，因此 `/explore`、`/studio/12` 等刷新与分享链接可用（HTTP 状态仍是 404，要 200 需在面板配 `try_files ... /index.html`）。
- **验证**：直连源站（`curl --resolve`）实测 `/` 200、`/api.php/health`、`/api.php/config`、`/api.php/install/status` 正常，`/p.php/config.php`、`/p.php/storage/pindou.sqlite` 均 404；安装向导在无头 Chrome 渲染正常；已通过安装接口初始化（管理员 `admin`，密码另行交付，未写入仓库；未勾选演示数据、开放注册）；创建 8×8 测试图纸 → 封面 `/media.php/cover/…png` 返回 200 PNG → 删除测试图纸；`/explore` 直达经 404 回退渲染正常。
- **必须的 Cloudflare 设置（当前域名打不开的原因）**：`pd.miyuku.dpdns.org` 由 Cloudflare 代理，模式为 Flexible（CF 用 HTTP 回源）而源站强制 HTTP→HTTPS，导致 CF 上 `https://…` → 301 到自身无限循环；源站 443 证书是有效的 Let's Encrypt 证书。请到 Cloudflare → 该域名 → SSL/TLS → 概述，将加密模式改为 **完全（Full）或完全（严格）**；或到宝塔关闭站点「强制 HTTPS」。改完后域名即可访问（部署不依赖本机隧道）。
- **实时协作降级**：服务器不能运行常驻 PHP 进程，`ws_url` 虽返回 `wss://pd.miyuku.dpdns.org/ws`，但 Nginx 未反代 `/ws`，画室会自动降级为 1.4 秒轮询（聊天、进度、光标广播仍可用）；以后在宝塔加 `/ws` 反代并用守护进程启动 `bin/collab-server.php`，前端会自动升级为 WebSocket。

**第十五轮修订摘要（2026-12-21，App 移除 20 秒加载超时）**

- **问题**：安卓 App 用 SSH 隧道等较慢地址时，页面其实已经打开并能操作，但 WebView 的 20 秒加载计时器（`loadTimerRef / armLoadTimer() / clearLoadTimer()`）仍会到期，弹出「连不上豆纸铺 · 页面打开超时了（大约 20 秒还没加载完）」整屏错误层盖住画布。
- **改动（`mobile/App.js`）**：删除 `loadTimerRef`、`clearLoadTimer()`、`armLoadTimer()` 及卸载清理 effect；`onLoadStart` 只 `setLoading(true); setLoadError('')`，`onLoadEnd` 只 `setLoading(false)`；`onError` / `onHttpError(>=500)` 不再清计时器，仍按原逻辑显示真正失败的错误层（重试 / 更换地址）；开屏 3.5 秒兜底、存储 2.2 秒兜底与 `AppErrorBoundary` 保持不变。
- **验证**：`@babel/parser`（plugins `jsx`）解析 `mobile/App.js` 通过；文件内已无 `loadTimer/armLoadTimer/clearLoadTimer` 与 20 秒文案。推送 `mobile/**` 会触发 GitHub Actions 重新构建 release APK，需在 Actions 下载新 Artifact 安装后生效。

**第十四轮修订摘要（2026-12-20 晚，导出当前拼好的进度）**

1. **预览成品与导出一致**：画布「预览成品」开关之前对导出无效（导出永远给完整设计）。现在 PNG 导出弹窗新增「导出内容」：**当前拼好的进度** / **完整成品**，默认跟随「预览成品」开关（开着导完整成品，关着导当前拼好的进度），也可在弹窗手动切换；选「色号图纸」时始终导完整图纸。
2. **进度 PNG**：`pixel.js` 的 `renderPatternArt()` 支持 `placed / guide / guideCodes`——已拼格按实际豆子色（含错色覆盖）画豆子，未拼设计格画半透明底稿（可标色号或留空），空白格留空；`exportPatternPng()` 支持 `content:'progress'`，信息行显示「已拼 X / Y 颗（pct%）」，文件名 `…_进度.png` / `…_纯进度.png`；弹窗有「未拼的格子也标上色号」「未拼的格子留空」两个勾选（留空时自动禁用标色号）。
3. **闪卡**：`openFlashcardExport(pattern, { progressPattern, placedCount, totalBeads })` 新增「只展示已经拼好的豆子（当前进度 X / Y 颗）」勾选，HTML / PNG 闪卡都可只画已拼豆子；未传参数时行为不变。
4. **验证**：隔离 8198 + 无头 Chrome 9335，21/21 通过、0 报错（默认跟随预览开关、切换显隐、进度/成品逐格像素对比、留空模式、闪卡不透明像素 5,550 vs 16,650、手机 390×844 与桌面 1440×960 截图走查）。

**第十三轮修订摘要（2026-12-20 晚，一键完成）**

1. **一键填满 → 一键完成（按图纸补全）**：`PatternService::autoFill()` 去掉 `mode`（`color|nearest`）与 `color` 入参和就近扩散，改为只处理「图纸上有设计色（`cells[i] >= 0`）但进度位为 0」的格子：逐格置进度位为 1 并清掉该格的错色覆盖，让它们按图纸原本颜色显示成豆子；**不改设计色 `cells`**，已填格（包括放错颜色的豆子）与空白格都不动。空白画布 422 `no_design`、已全部完成 422 `already_done`；写 `progress / bead_colors / progress_rev+1 / revision+1 / auto_filled=1 / auto_fill_at`（首次时间保留），不写 `cells / beads / colors_count`；`pattern_ops` 插入 `ops_json='[]'` 占位行保持 revision 连续；首次标记写系统聊天「用『一键完成』按图纸补全了 N 格…」，广播 `reset` 附带 `progress / progress_rev / progress_placed / bead_colors`；返回 `{filled, mode:'pattern', revision, beads, colors_count, auto_filled:true, auto_fill_at, progress, progress_rev, bead_colors, updated_at, cells}`。路由仍为 `POST /api/patterns/{id}/auto-fill`。
2. **不可用时的说明**：顶栏按钮文案改「一键完成」；只读 / 空白画布 / 已全部完成三种情况**不再 `disabled`**（会吞掉点击），改为 `.is-blocked`（变淡 + `cursor:not-allowed`）+ `aria-disabled="true"`，title 写明原因，点击弹 toast 说明具体原因；可用时才打开确认弹窗（弹窗去掉了模式与颜色选择，显示未填格数 / 完成百分比 / 作弊警告）。
3. **撤销与协作**：`applyAutoFillResult()` 把补全的进度位与清掉的错色覆盖记入该步的 `marks` / `tints`（`ops` 为空），撤销时经 `POST /progress` 还原为未填并恢复错色覆盖、重做再置回，作弊标记不受影响；其他成员经 WS `reset` / 轮询 `/ops`（`progress_rev` 变化时带位图）同步补全结果与作弊徽标，活动条与 toast 文案改为「一键完成」。
4. **文案统一**：`admin.js` / `explore.js` / `studio.js` / `collab.js` / `Admin.php` / `Db.php` / `enhance.css` / `README.md` 中残留的「一键填满」全部改为「一键完成」，历史测试记录标注为旧版。
5. **验证**：隔离数据目录 + Web 8198 实测（4×3 测试图 9 个设计格 / 3 个空格，预填 2 格且 1 格带错色、另 1 个未填设计格带错色）：`auto-fill` → `filled=7`、`mode='pattern'`、`cells` 不变、位图 9 个设计位全 1 且 3 个空格位为 0、`bead_colors` 只留已填格的错色覆盖、`revision+1`、`progress_rev+1`、`auto_filled=1`、占位 op 与系统聊天写入；再次调用 422 `already_done`；空白画布 422 `no_design`；已全部填完（含带错色）422 `already_done` 且不改字段；未登录 403；`node --check` 全量 JS 与 `php -l` 通过；隔离目录已清理。

**第十轮修订摘要（2026-12-20 晚，云拼豆填色）**

1. **半透明图纸 + 底部色号 → 填完变豆子**：`patterns` 新增 `progress`（base64 位图，每格 1 bit，`1`=已填/已拼成豆子、`0`=待填）与 `progress_rev`（进度版本号，与 `revision` 解耦，避免触发封面重生成与 ops 滚动）；`progress=''` 视为全 0，即打开就是整张待填图纸。`pixel.js` 新增 `drawGuideCell()`（`GUIDE_ALPHA=0.34` 半透明基色铺格透出纸底 `#F9F2E6`、`cell>=7` 加淡内描边、`cell>=9` 且字号 `>=5.9px` 用 `codeInkFor(mixHex(base,'#F9F2E6',0.34))` 自适应深浅在格底印色号）；`editor.js` 每格：`placed[i]` 或开启「预览成品」→ `drawPatternCell` 实心豆子，否则按「图纸」开关画 `drawGuideCell`（色号是否显示另受「色号」开关控制）。
2. **后端进度接口**：`PatternService::applyProgress($id,$input)`（`set[]`/`clear[]` 各 ≤6000、越界忽略、同一索引 clear 后写覆盖 set；权限/封禁/冻结与 `applyOps` 一致；`BEGIN IMMEDIATE` 事务置/清位后 `progress_rev+1`，广播 `Realtime::publish('pattern:'.$id, ['type'=>'progress', …])` 带完整 `progress` 位图、`progress_rev`、`placed` 计数、`set`/`clear`、`actor`）；新增 `POST /api/patterns/{id}/progress`（访客凭邀请令牌可用）；`detail()` 输出 `progress/progress_rev`；`getOps($id,$after,$token,$afterProgress)` 新增 `after_progress`，仅当 `$after<=0 || $afterProgress !== $progressRev` 时回传位图；`autoFill()` 事务内同步置进度位（撤销一键填满只还原格子，不清作弊标记的规则不变）。顶点位图约 2–6KB（48×48=288 字节、100×100=1,250 字节 base64 后约 1.7KB）。
3. **画室填色交互 / 撤销 / 保存**（**画笔/右键语义已被下方「第十轮补丁」修正**：画笔不再写 `cells`，错色记 `bead_colors`，右键取下恢复原设计色）：`editor.js` 状态 `placed`（`decodeProgressBits(p.progress||'', total)`）+ `progressRev`；`paintAt` 画笔在 `!placed[idx]` 时置 `placed[idx]=1` 并记 `pendingMarks`，橡皮/右键若 `placed[idx]` 先「取下」记 mark，否则才擦设计色；`doFill` 同色补齐/换色都带 `marks`；撤销栈记录 `{ops,marks,tints}`，`revertRecord`/`reapplyRecord`/`renderSteps` 同步回滚重放 `placed` / 错色覆盖 / `pendingMarks`；`flush()` 先分批 POST `/ops` 再分批 POST `/progress`（`{set,clear,colors}`），`flushBeacon()` 同步；接收 `progress` 广播更新 `applyProgressBits`（带 `bead_colors`），`reset` 带 `meta.progress`/`meta.bead_colors` 时同步，`collab.js` 的 WS `joined` 后 `syncProgressOnce()`、轮询 `pollOnce()` 带 `after_progress` 降级；`applyProgressMessage` 对他人改动画活动条（「某某 填上了 N 格豆子 / 取下了 N 颗豆子」）。
4. **4 个可切换开关**：画布左上 `.ed-view-toggles`（`图纸` / `色号` / `网格` / `预览成品`），`localStorage['pindou_editor_view_v2']` 本机记忆（不同步房间）；「预览成品」打开时整张按豆子渲染并忽略图纸/色号；「图纸」关=待填格留空只显示网格定位点；「色号」关=底部色号不印；「网格」关=不画细格线/29 格虚线（外框保留）。
5. **色板与用色面板搜索**：色板 `.ed-palette-search`（`data-palette-search` / `data-palette-clear`）实时按 `色号 / 色名 / 色系 / HEX` 多词过滤（空格分词语义为 AND），`Enter` 选中首个、`Esc` 清空，`.ed-palette-meta` 显示命中数/总数；「本图用色」新增 `data-usage-search` 与清空按钮，逐色显示「还差 N 颗」或 `✓ 已填完`（`.usage-row.is-done`），汇总「已填 X / Y 格 · N 色」。顶栏新增进度胶囊 `.ed-progress`（`已填 X / Y` + 进度条），`updateHoverInfo()` 对已填格显示「已拼好」、待填显示「待填色」、预览显示「成品预览」。
6. **样式**：`enhance.css` 末尾第十轮段（`.ed-progress`、`.ed-view-toggles`、`.ed-search-clear`（`[hidden]` 必须 `display:none`）、`.ed-palette-meta`、`.usage-row.is-done`、`<=720px` 开关组缩小）。
7. **验证与收尾**：只读拷贝正式库到 `storage/tmp-e2e`，隔离 Web 8198 / WS 8098 / 无头 Chrome CDP 9334 烟测 **32/32 通过**（默认开关、进度胶囊 3/2,304、悬停状态、半透明图纸采样 1,031 色、色板搜「云朵白」23 色与 `G16` 回车选中、用色搜「云朵白」H13/H6/H12、点填 (5,0) 落库位=1 且 rev 2、撤销/重做/右键取下保留设计色、开关本机记忆、成品预览 8,626 色、放大 330% 底色号 1,808 色、远端 API 标记经 WS 广播「已填 4」、刷新保持），页面 0 报错；交互脚本拖动 3 格 / 同色油漆桶 69→72 / 异色油漆桶 75、接口访客令牌 POST `/progress`、`after_progress` 条件回传、`auto-fill nearest` 位图 44 位与 `progress_rev 1` 均通过；截图走查 100% 半透明图纸、330% 格底色号 + 实心豆对比、预览成品、活动条正常。测试脚本/截图/`tmp-e2e`/Chrome profile 已清理，隔离进程已按 PID 停止，正式 8188/8081 全程运行、正式库未被写入测试数据。

**第十轮补丁（2026-12-20 晚，错色豆子不改设计色）**

1. **问题与修复**：初版 `paintAt` 画笔会把 `cells[idx]` 直接改成当前选中色——往 F18 图纸格误放 A6 豆子后设计色被永久改成 A6，右键「取下」只清进度位，于是露出 A6。补丁改为：`cells` 永远是图纸设计色；与设计色不同的豆子（或放在空白格上的豆子）记入新列 `patterns.bead_colors`（JSON `{格索引: 色号索引}`，默认 `''`）；右键/橡皮取下时 `clear` 位并自动清掉该格覆盖，原设计色（F18）立即复现；悬停该格提示「A6 奶油黄 · 已拼好 · 图纸原色 F18 莓果红（取下豆子恢复）」；`pickColor` 吸实际豆子色；`currentPattern()` 导出/闪卡按「已填格用实际豆子色、未填格用设计色」合并。
2. **接口与同步**：`POST /progress` 新增 `colors` 字段（`-1`=去覆盖，≤6000 项，非法色号 400，仅 `colors` 无 marks 也可提交）；`clear` 自动删覆盖；`detail` / `getOps`（与 `progress` 同条件）/ `progress` 广播 / `autoFill` 的 `reset` 广播与回包均带 `bead_colors`；`autoFill` 补全空白格时清掉这些格覆盖；`duplicate` / `fork` 不继承。`collab.js` 的 `pollOnce` / `syncProgressOnce` 透传 `bead_colors`。`editor.js` 新增 `beadColors` / `pendingTints` / `beadIndexAt`，撤销记录加 `tints: [[i,before,after]]`（`-1` 无覆盖），`summarizeOps` 对错色追加「A6 ×N」，所有未保存判断加 `pendingTints.size`，`flush` 合并 `pendingMarks ∪ pendingTints` 分批提交，`applyProgressBits(str, beadStr)` / `applyReset` / `applyAutoFillResult` 同步覆盖表。
3. **语义变化（注意）**：画笔不再改图纸设计色；要改图纸本身颜色请用**油漆桶**（整片改设计色并清区域内覆盖）。错色豆子想改回正确色：选中图纸色点该格（去掉覆盖）或右键取下再按图纸色放上。
4. **验证与正式库修复**：隔离实例（8198/8098 + 无头 Chrome CDP 9334）接口 **33/33** + 浏览器 **14/14** 通过（放 A6 后 `cells[5]` 仍 154、覆盖 `{"5":5}`；右键取下回 F18、覆盖空、位 0；撤销/重做/刷新保持；非法色号/空提交 400；auto-fill 清覆盖；复制件不带进度与覆盖；页面 0 报错）。正式库只读比对来源图纸 5 确认图纸 29 的 idx 972 / 1020 原色为 F18，用一次性脚本事务还原 `[[972,154],[1020,154]]`、清两格进度位、写系统修复 op、重建封面并 `Realtime::publish` 广播；修复后 `revision 8`、`progress_rev 16`、`placed 117`、`bead_colors=''`。临时脚本、隔离副本、Chrome profile 已清理；正式 8188/8081 全程运行。

**第十一轮摘要（2026-12-20 晚，画室形状/对称工具 + Cloudflare 隧道 + App 换地址）**

0. **后续补丁（同日）**：① 真机只停在启动图：debug APK 不内嵌 JS（需 Metro），工作流改 `./gradlew assembleRelease --no-daemon --stacktrace`，新增 `unzip -l` 校验 `assets/index.android.bundle`（run #4 编译成功但校验步骤用错相对路径 `mobile/android/…` 而失败，已改为 `android/app/build/outputs/apk/release/app-release.apk`；run #5 因 Gradle 插件仓库偶发解析 `org.gradle.toolchains.foojay-resolver-convention` 失败，已加 3 次重试 + 插件仓库重试参数 + IPv4 优先，**run #6（`4f291e1`，job 156165002230）全部步骤成功，Artifact `pindou-android-release-apk` 27,542,975 字节，内含 `assets/index.android.bundle`，可下载安装**），上传 `app-release.apk`，Artifact `pindou-android-release-apk`。② App 开屏保险：`SplashScreen.hideAsync()` 立即收起 + 3.5 秒兜底定时器；存储读取 `Promise.race` 2.2 秒超时也进地址页；`AppErrorBoundary` 捕获界面异常显示「重新加载 / 清除地址并重新填写」；WebView 20 秒加载超时（`armLoadTimer` / `clearLoadTimer`）弹错误层可「重试 / 更换地址」。③ 隧道：Cloudflare quick tunnel 因 QUIC 超时断线（旧 URL 1016），再创建遭 429/1015 限流；`start-tunnel.bat` 加 `--protocol http2 --edge-ip-version 4`；临时用 Serveo（`ssh -R 80:127.0.0.1:8190 serveo.net`）提供可用 HTTPS+WSS 地址（但匿名隧道 10 分钟即过期，后改用 localhost.run `https://f4d67bde731a8c.app.lhr.life`；`tunnel-proxy.mjs` 对非本机 Host 强制 `X-Forwarded-Proto: https`，隧道下 `/api/config` 返回同源 `wss://域名/ws`）。

1. **画室新增工具（`editor.js` / `ui.js` / `styles.css`）**：直线 (L)、矩形 (R)、圆形/实心椭圆 (C) 三种形状工具——拖动时只画半透明预览 + 虚线外框，松开在 `endStroke()` 一次性按 `shapeCellList` 逐格 `paintAt`（错色覆盖、步骤摘要、单步撤销/重做、协作广播完全沿用）；右键拖拽 = 形状橡皮（区域取下并清覆盖）。`ellipseCells()` 以格中心相对外接框中心做椭圆方程判定（6×6 → 32 格）。镜像对称开关 (M)：`viewPrefs.mirror ∈ off/h/v/hv`（`localStorage['pindou_editor_view_v2']`），`mirrorPoints()` 按 W-1-x / H-1-y 展开，`paintMirrored()` 用于画笔/橡皮，形状在 `shapeCellList` 展开去重，`drawMirrorGuides()` 画橙色虚线对称轴；按钮 `.tool-toggle.is-on` 焦糖色高亮，文案 对称/左右/上下/四向；油漆桶与吸管不做对称。快捷键 `L / R / C / M`。
2. **隧道与同源 WebSocket**：`App::wsUrl()` 检测 `HTTPS` 或 `X-Forwarded-Proto: https` 且 `ws_same_origin`（默认 true，`PINDOU_WS_SAME_ORIGIN=0` 关闭）→ `wss://host/ws`（`ws_public_url` 仍最优先）；`Auth::setCookie()` 在 `X-Forwarded-Proto: https` 时带 Secure。新增 `bin/tunnel-proxy.mjs`（Node 单进程，8190：HTTP→8188，`Upgrade` `/ws`→8081 原始转发）与 `start-tunnel.bat`（起代理 + 查找 cloudflared + `cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8190`；`TMP/TEMP/HOME` 指向 `.cache`）。正式站实测隧道 `/api/health` 200、`/api/config` 返回 `wss://harvard-carey-has-sit.trycloudflare.com/ws`、经 Node 22 全局 WebSocket 连 `wss://<隧道>/ws` 打开并收到 `ticket_invalid` 业务错误包。
3. **App 地址更换增强（`mobile/App.js`）**：`normalizeBaseUrl()` 智能补协议（内网/带端口 → http，其它域名 → https）；`probeServer()` 请求 `/api/health` 带 7 秒超时，`SetupScreen` 新增「测试并打开」/失败后「仍然打开这个地址」与历史地址芯片（`pindou.baseUrlHistory`，最多 6 个，`ScrollView` 适配小屏）；顶栏与错误页按钮改为「更换地址」；`saveBaseUrl()` 同步写入历史。`@babel/parser` JSX 解析通过。
4. **验证**：隔离副本（8198/8098 + 无头 Chrome CDP 9334，16×12 图）浏览器脚本 **35/35 通过**、0 报错：工具条 8 工具 + 对称按钮、悬停坐标正确、直线 9 格与覆盖表逐格正确 / 1 步撤销重做、矩形 15 格、椭圆 32 格、左右对称 2 格 / 四向对称合计 18 格、右键矩形橡皮单格取下清覆盖、快捷键 L/R/C/M、刷新保持、对称偏好写入本机。正式隧道 HTTP/WS 实测通过（见上）。临时脚本、`t_ctx.json`、截图、`storage/tmp-e2e`、`.cache/chrome-t12` 与隔离进程已清理；正式 8188/8081 与隧道代理 8190/cloudflared 保持运行。

**第九轮修订摘要（2026-12-20，云拼豆主视觉）**

1. **画室只画豆子，不印色号**：`editor.js` 移除 `viewMode` / `VIEW_MODE_KEY` / `chartAutoZoom` / `setViewMode` / `renderViewMode` / `.ed-viewmode` 按钮 / `V` 快捷键 / `drawChartCell` 导入 / `wrap.dataset.displayMode`；`resizeCanvas()` 首次固定 100%；`draw()` 单一豆子分支（底板 `#F9F2E6`、空格定位点、`drawPatternCell(..., false)`、豆子下方细格线 + 29 格虚线 + 外框、悬停浅色垫底 + 墨/红/虚线选框）；提示条「把一颗颗豆子拼上去 · …」，悬停时仍显示行列与色号名称。`enhance.css` 删除 `.ed-viewmode*`。
2. **立体拼豆渲染（`pixel.js`）**：`drawPatternCell` 默认 `bead` 改三档——`<6.5px` 纯色圆豆；`6.5–<11px` 轻量圆豆 + 阴影 + 高光 + 孔；`>=11px` `paintRichBead()` 径向渐变豆身 + 外沿描边 + 高光片/弧形亮边/白点 + 穿孔（暗孔壁、纸色孔底、右下受光内壁、孔内阴影）+ 接触阴影，经 `richBeadSprite()` 0.5px 量化、2× 像素离屏精灵缓存（上限 2400，超出清空）。其余 7 种样式不变。
3. **色号图纸改为导出专属**：`openPngDialog()` 版式值改为 `bead | chart`，默认「豆子效果」；选「色号图纸」才显示 `[data-png-codes-row]`（标注色号）复选；「色号图纸」文案为「单独做图纸：色块 + 色号 + 网格线，打印对照拼」。`renderPatternArt` / `exportPatternPng` 的 `chart` 只认 `options.chart === true || options.style === 'chart'`，`flat` 样式不再误走色号图纸而作为「像素方格」豆子样式导出；标题/副标题/底部说明/文件名（`…_豆子效果.png` / `…_图纸.png` / `…_纯…`）随版式切换。
4. **验证与收尾**：只读拷贝正式库到 `storage/tmp-e2e`，隔离 Web 8198 + 无头 Chrome CDP 9334 烟测：`/studio/1`（48×48 小熊）无任何视图切换按钮与画布色号、缩放 100%、画布采样 6,391 色、放大 402% 后 5,577 色、悬停提示 `G16 焦糖棕`、橡皮点击后步骤徽标 1 / 「已保存」/ `/ops` revision 1→2、页面 0 报错；静态页截图走查 cell 96 / 15 / 11 / 8 / 6 与 chart cell 40 外观正常；无头浏览器导出 5 组组合 0 异常（豆子效果带框、色号图纸带/不带色号、2× 纯豆子效果、`flat` 样式豆子效果）。测试期间误停过一次正式服务（15:48 项目主已启动），已用 `bin\start-web.bat` 与 `bin\start-collab.bat` 立即恢复并复核 8188/8081 与 `/api/health`；临时文件与进程均已清理。

**第七、八轮新增/修复摘要（2026-12-19 晚 ～ 2026-12-20）**（注：其中画室双视图与默认色号图纸导出已被第九轮取代，见上）

1. **存储目录命名与访问隔离（第七轮）**：`storage/users/` 下用户目录改为 `{用户名}_{id}_{注册时间}`（如 `rain_11_20261219-155332`），旧的纯数字目录在首次连接数据库时一次性迁移并写 `storage/.userdirs_v2`；`storage/` 整目录（数据库、`secret.key`、原图/封面/头像、会话、日志）及 `/src`、`/bin`、`/docs`、隐藏文件等经 HTTP/HTTPS 一律 404（`public/router.php` 拦截 + `storage/.htaccess`、`storage/users/.htaccess` 兜底）；封面与头像只通过 `/media/cover/{token}.png`、`/media/avatar/{id}/{token}.png` 白名单令牌访问。目录命名与迁移集中在 `App::userDirName()` / `App::userDirCandidates()` / `App::userDirNameFor()`（`src/App.php`），删除用户时由 `Admin.php` 按候选目录一并清理。
2. **全站路由过渡动画（第七轮）**：SPA 切换时为 `.route-view` 加 `is-ready` 触发 `pageReveal`（淡入 + 上浮 0.42s），顶部进度条同步；同一页面局部重绘不重播；`prefers-reduced-motion` 下瞬时完成；顶栏/按钮/卡片悬浮按压微交互统一。
3. **全息 3D 拼豆闪卡重做（第七轮）**：`card.js` 重写为卡砖结构——HTML 自包含（深紫星空舞台、约 22px 厚的透明卡砖、正面奶油手帐卡 + 背面深空「豆纸铺」大字与图纸水印、虹彩镀膜随指针流动、拖动 360° 旋转、轻点卡面/「翻面」/方向键、「居中」复位）；PNG 固定 1080×1512。**卡面不印任何作弊/成就标记**（中性文案，站内详情页印章保留）。
4. **色号图纸视图（第八轮）**：`pixel.js` 新增 `codeInkFor()`（按底色亮度在深墨 `#3F2A1D` 与奶白 `#FFFBF3` 间选自适应字色）、`fitCodeFont()`（测量超宽自动缩字号，3 位色号可塞进格）、`drawChartCell()`（整格铺基色 + 色号，`cell>=9` 且字号 `>=6.1` 才画、否则自动省略）；`renderPatternArt()` 支持 `chart` 模式（底纸 `#FFFDF8`、不画豆子底格、格线压在色块之上：细线 `rgba(63,42,29,0.13)`、每 5 格计数线 `0.28`、29 格分板虚线 `0.55` 宽 1.6 dash `[5,4]`、外框 `0.62`）；`exportPatternPng()` 新增 `style: 'flat'|'bead'`（`flat` = 色号图纸，`bead` = 豆子效果），默认 `showCodes=true`。
5. **画室双视图（第八轮）**：`editor.js` `viewMode = 'chart' | 'bead'`（`localStorage['pindou_editor_view']` 本机记忆，不同步房间）；`.ed-viewmode` 分段按钮在画布右上角 + 快捷键 `V`；默认「色号图纸」并 `chartAutoZoom()` 按 22px 最小格宽自动放大（`CHART_MIN_CELL=22`、上限 `2.5×`，48×48 桌面约 128%）；`renderViewMode()` 写 `wrap.dataset.displayMode`（**别改回 `dataset.viewMode`**，会覆盖按钮的 `data-view-mode` 属性导致切换失效）；「适应画面」回 100% 时色号按字号自动隐藏（约 14px 格）、放大重现；豆子效果视图保持 8 种豆子样式与穿线孔。
6. **PNG 导出弹窗加版式选择（第八轮）**：`openPngDialog()` 增 `.export-style-row[data-png-styles]` 两个单选项 `.export-opt[data-png-style="flat"|"bead"]`（默认「色号图纸」），色号复选保留（关掉只留色块）；toast 显示实际导出的版式；`enhance.css` 末尾追加 `.ed-viewmode` / `.export-style-row` / 手机适配。
7. **GitHub 公开仓库**：根目录 `git init -b main`，`.gitignore` 排除运行数据与依赖；提交 `0cf88c5`（257 文件）推送至 <https://github.com/dawgnation1986/pindou>（`private=false`）；推送用的 PAT 未写入 `.git/config`（以一次性 `-c http.https://github.com/.extraheader` 传入）；随后提交补充 `mobile/` 与第八轮文档。
8. **安卓 App `mobile/`**：Expo SDK 58（RN 0.88 / React 19）WebView 壳：首次启动填站点地址（AsyncStorage 持久化、`normalizeBaseUrl` 校验）、顶栏（刷新/地址/host/加载态）、安全区与返回键、外链交系统、失败遮罩与重试；注入 `DOWNLOAD_BRIDGE` 拦截 `<a download>` 的 `blob:`/`data:` 点击 → 读成 base64 → 原生 `expo-file-system` 写入 `Paths.cache/pindou-exports/` → `expo-sharing` 系统分享；`<input type="file">` 由 `react-native-webview` 自带选择器处理。`app.json`：名称「豆纸铺」、slug `pindou`、包名 `com.douzhipu.pindou`、`usesCleartextTraffic: true`（`expo-build-properties`）、启动图底色 `#FFF9EF`、自适应图标三件套（GD 重绘）；新增 `bin/start-web-lan.bat` / `bin/start-collab-lan.bat` 供手机同 Wi-Fi 访问（默认脚本仍只监听 127.0.0.1）。验证：`expo export`（638 模块）、`expo prebuild`（确认 Manifest 明文开关与包名）、`expo-doctor` 20/20；**真机/模拟器未实测**。
9. **验证**：第八轮隔离实例（8198/8098）+ 无头 Chrome CDP 脚本 `t8.mjs` **48/48 通过**（默认图纸视图与 128% 自动缩放、色号深浅自适应与 17px 迷你 / 14px 隐藏 / 25.6px 清晰、5 格计数线与 29 格虚线/外框、空格底纸与定位点、V 键与按钮切换及刷新持久化、豆子效果穿线孔保留、图纸视图下点击编辑自动保存落库、PNG 两种版式与关闭色号（2× 2644×2760）、手机 390×844 按钮不遮挡与色号可读、桌面与手机 0 报错）；第七轮为 48/48 通过（存储目录命名与 404 隔离、过渡动画 `pageReveal`、全息闪卡离线 3D 翻面与 PNG 1080×1512）；全量 `php -l` 26 与 `node --check` 17 通过；测试脚本、隔离目录、Chrome profile 均已清理。

**第六轮新增/修复摘要**

1. **一键填满（作弊存档式标记）**：`patterns` 新增 `auto_filled`、`auto_fill_at` 列（`Db::migrate()` 自动补）；`PatternService::autoFill()` 提供两种模式——`color`（统一颜色填满所有空格）与 `nearest`（从已有有色格多源 BFS 就近扩散）；首次使用时写 `auto_filled=1` 与首次时间戳并广播系统消息，此后**永久保留**，继续手绘、擦除、撤销都不会清除；`duplicate()` / `fork()` 通过 `inheritCheatFlag()` 让副本继承标记与原始 `auto_fill_at`（`inheritCheatFlag()` 仅在源 `auto_filled=1` 时回写 `auto_filled=1, auto_fill_at=?`）。接口 `POST /api/patterns/{id}/auto-fill`，返回 `{filled, mode, color, revision, beads, colors_count, auto_filled:true, auto_fill_at, updated_at, cells}`；空画布 / 已填满 / 颜色缺失 / 冻结 / 封禁分别返回明确的 4xx 错误码（`empty_canvas` / `already_full` / 400 / `frozen` / `kicked`）。
2. **实时同步与轮询降级**：`autoFill()` 在 `BEGIN IMMEDIATE` 事务内落库（`cells`、`revision`、`beads`、`colors_count`、`auto_filled`、首次 `auto_fill_at`），写 `pattern_ops`（仅记被填格），经 `Realtime::publish('pattern:'.$id, ['type'=>'reset', ...])` 广播给房间内所有人；`collab.js` 新增 `reset` 消息分发与 `getOps()` 三个分支附带 `auto_filled/auto_fill_at`，WS 离线时轮询也能同步徽标；`editor.js` 的 `applyMeta()` 处理 `auto_filled/auto_fill_at`，他人操作时弹活动气泡与 toast「XX 使用了「一键填满」…」。
3. **画室 / 豆仓 / 详情页的作弊标识**：画室标题下方的红色虚线胶囊 `.ed-cheat-chip`「作弊补全 · 成就已锁定」（`title` 含首次时间）、顶栏新增 `一键填满` 按钮（已填满 / 只读 / 冻结 / 非成员自动禁用，作弊后按钮变红 `is-cheat`）；弹窗 `.modal-autofill` 含 272 色色板、模式切换与红色警告（说明一旦使用将永久锁定纯手工成就）；豆仓卡片 `.badge.is-cheat`「作弊补全」；详情页标题下 `.cheat-stamp.is-cheat`「作弊补全 · 成就已锁定」或 `.cheat-stamp.is-clean`「纯手工制作」（供纯手工作品展示成就印章）。
4. **撤销模型接入**：`settlePendingBeforeFill()` 先刷新并等待待保存 ops 清空，`applyAutoFillResult(res, before, self)` 用请求前快照与返回的 `cells` 逐格比较生成一条可撤销步骤（摘要「一键填满 · 补全 N 格（作弊补全）」）压入步骤面板；撤销/删除此步只还原格子，不清除作弊标记。`flush()` 升级为**每批 ≤6000 条顺序提交**（应对大图 8,400 格撤销的 `applyOps` 单请求上限；同一批重试复用同 `op_id`，400/401/403/422 不重试；每批成功即从 `pending` 移除并更新 `rev/beads/cover`）。
5. **拼豆闪卡导出（`card.js` 新模块）**：`openFlashcardExport(pattern)` 弹窗（`.modal-card-export` / `.export-dialog.fc-export`）可选两种格式——**自包含 HTML 收藏卡**（`buildFlashcardHtml()`：内联全部 CSS/JS/画面 `data:image/png;base64`，离线双击即可打开，含深棕星点背景、纸面圆角卡、镭射渐变 `foilSweep`、`.foil` 混合、随鼠标 3D 倾斜 `--rx/--ry`、`prefers-reduced-motion` 降级与 `@media print`）；**PNG 闪卡**（`drawCardPng()`：固定 1080×1512，Canvas 手绘卡面、点阵、编号 `NO.xxxx`、等比画面、标题与简介省略、四格统计、作者头像/昵称/时间、旋转印章、底部标语）。作弊图纸盖红章「作弊补全 · CHEAT SAVE / 成就已锁定」，纯手工图纸盖金印「手工制作 · HANDMADE / 已达成」；下载文件名 `{标题}_闪卡.html` / `{标题}_闪卡.png`。详情页操作区新增「导出闪卡」按钮（`[data-export-card]`）。
6. **样式**：`enhance.css` 末尾追加第六轮段（`.ed-cheat-chip`、`.ed-fill-btn.is-cheat`、`.modal-autofill` 及色点网格/警告盒、`.fc-export .fc-note`、`.cheat-stamp`、`.badge.is-cheat`、夜间隔离与 `<=640px` 适配）。
7. **验证**：隔离实例（8198 / 8098）+ 无头 Chrome CDP：接口回归 18/18 通过（新建未标记 → 统一色填满并标记 → `already_full` → 擦除后标记保留 → ops 带 flag → duplicate/fork 继承且时间一致 → 空图 `nearest` 422 → 缺色/非法色 400 → 就近扩散填满）；无头 Chrome 端到端 67 PASS / 1 项为断言字符串格式差异（`fmtNum(8400)` 输出 `8,400`，界面正确，非缺陷），全部页面控制台 0 报错，覆盖入口/弹窗 272 色/填满/徽标/步骤撤销/HTML 与 PNG 闪卡下载并离线打开验证/豆仓徽标/详情页印章与按钮/双人协作 `reset` 同步/100×100 大图 8,400 格填满后撤销分批保存/手机 390×844 弹窗在屏内。全量 `php -l` 26 与 17 个 JS `node --check` 通过。正式 8188（PID 20804）与 8081（PID 25560）全程未停、本轮未改 `collab-server.php`。

**第五轮新增/修复摘要**

1. **极致清晰 PRO 真正提分辨率**：`create.js` 新增 `effDims()`，`clarity=3` 时自动把目标尺寸放大到约 2 倍（`PRO_MAX_DIM=256` 长边上限，如 116×73 → 232×146，豆子约 4 倍）；`pixel.js` PRO 下采样率 `K = clamp(ceil(1600/max(w,h)),2,12)`（原 1100），锐化系数改为 `0.38`（保边轻锐化，不再勾轮廓）；`PatternService::create()` 允许尺寸上限 `max(站点 max_dimension, 256)`。警告确认弹窗文案改为说明 4 倍豆子 / 256 格上限 / 耗时开销，确认后立刻切 PRO 预览，可随时切回。实测 1920×1212 原图：清晰档 8,468 颗、MAE 9.57；PRO 33,872 颗、MAE 5.18 / RMSE 10.97（误差约减半），保存后 `w=232,h=146,beads=33872` 正常入画室。
2. **小格子颜色保真**：`drawPatternCell` 的 `bead` 样式在 `cell < 9.5px` 时直接铺满豆子本色（此前 5px 格里深色描边占 66% 面积，整图压暗约 20% 发灰，导致预览/导出 PNG 看起来不像原图）；`>= 9.5px` 保留豆子造型但加大色面（`r - max(1, cell*0.06)`）。创建页 PRO 预览、9px 导出 PNG 立即变亮变准。
3. **豆仓协作徽标动态化**：新增 `room_presence` 表 + `PRESENCE_TTL=35` 秒心跳；`PatternService` 新增 `heartbeatPresence / leavePresence / liveStatus / livePresenceCounts`，`summary()` 增加 `live_total / live_others`，新增 `GET /api/patterns/live` 与 `POST /api/patterns/{id}/presence`、`presence-leave` 路由；`editor.js` 进房即每 12 秒心跳、离页 `keepalive` 注销；`studio.js` 的 `collabBadge()` 按 `collab_enabled / collab_frozen / live_others` 输出三态（「可协作」→ 有他人「正在多人协作」→ 冻结「正在多人协作冻结中」），每 6 秒轮询 `/api/patterns/live` 自动刷新（后台标签页暂停）；`enhance.css` 加脉冲圆点与冻结虚线框样式。被请出者心跳 403 `kicked` 且立刻不计在线；关闭协作 / 关闭房间 / 请出 / 删图纸都会清理对应 presence。

**第四轮新增/修复摘要**

1. **请求安全**：`Api::assertSameOrigin()` 写接口同源校验（`X-Pindou-Api: 1` 或同源 Origin，否则 403 `csrf_check` / `bad_origin`），`api.js` 与 `editor.js` 离页补交统一带头。
2. **限流**：新增 `RateLimiter`（`rate_limits` 固定窗口）：注册 6/小时/IP；登录失败 6 次/10 分钟（IP+账号锁定）与 30 次/10 分钟/IP；画室 ops 600/分钟/IP；聊天 45/分钟；超限 429 + `Retry-After`；登录失败写审计 `login.fail`。
3. **账号封禁与封禁列表**：后台用户管理可封禁（1/3/7/30/90 天或永久 + 原因，立即清会话）、解封；新增「封禁列表」页签；`Auth` 登录/鉴权返回 `banned` 并到期自动解封；管理员不可封自己。
4. **发布管理（公告）**：新增 `NoticeService` + `announcements` 表与后台「发布管理」页签（新建/编辑/置顶/启用停用/删除、4 种语气）；前台顶栏按多条公告展示（置顶优先最多 5 条、单条关闭、多条可打开列表弹窗），保存后当前页面同步刷新。
5. **画室成员封禁升级**：请出支持 10 分钟 / 30 分钟 / 1 小时 / 6 小时 / 1 天 / 7 天 / 永久 + 原因；成员管理弹窗内与独立弹窗均可查看「封禁列表」并随时解除；被解除者即时恢复可编辑；`ops`、聊天、实时票据三处均拦截被封禁者。
6. **主人离开流程重做**：三段式弹窗——① 离开方式（退出画室界面 / 不退出界面·暂离）② 画室策略（允许继续编辑 / 冻结画室 / 关闭房间）③ 伙伴通知（聊天室系统消息 / 强制阅读弹窗 / 不额外通知）+ 可选留言；点确认前不改变任何状态；暂离后顶栏显示「主人暂时走开了」，主人可「回到画室」一键恢复；强制阅读弹窗同一公告只弹一次。
7. **极致清晰模式（第五轮已重做为 PRO 2× 超采样，见上）**：创建页清晰度新增第 4 档「极致清晰」（第四轮为锐化系数 1.75，轮廓勾边加强，线稿/大图专用），切换前弹风险警告确认，确认后才生效。
8. **好友页改版**：顶部三块可点击统计卡（好友/待处理/我发出的）+ 两栏布局（好友卡片网格 + 收到的申请 / 我发出的申请），搜索时展示结果列表；手机单列。
9. **全站手机端适配**：新增 `public/assets/css/enhance.css` 增量层，覆盖顶栏汉堡菜单与次要入口收纳、好友页、后台横向页签与弹窗、创建页、画室工具栏横滚与视口高度、离开/成员管理/封禁列表/强制阅读弹窗的「固定头底 + 内容滚动」、触屏 hover 处理与禁止横向溢出。
10. **toast 治理**：`toast()` 按类型+文案去重并最多同时 3 条，避免堆叠遮挡。
11. **验证**：全新隔离库接口回归 **76/76** 通过；桌面 + 手机截图走查（后台各新页、公告、好友页、画室、离开弹窗、强制阅读弹窗、极致清晰警告等）控制台 0 报错；选择器修复后重新截图确认手机离开弹窗底部按钮可见。

---

## 2. 快速开始

```bat
:: 启动（Web + 实时协作，并打开浏览器）
D:\Pdou\start.bat
:: 停止
D:\Pdou\stop.bat
```

- 单独启动：`bin\start-web.bat`（8188）、`bin\start-collab.bat`（8081）。
- 改端口：`config.php` 的 `port` / `ws_port`（或环境变量 `PINDOU_PORT` / `PINDOU_WS_PORT`）；页面里的硬编码地址仅出现在启动脚本的提示文字与 URL 推导，实际端口以 `/api/config` 的 `ws_url` 为准。
- PHP 路径固定为 `D:\phpstudy\phpstudy_pro\Extensions\php\php8.2.9nts\php.exe`（各 `.bat` 与本文以它为准）。
- 首次部署到空目录：启动后访问任意页面都会被带到 `/install`，按向导填站点名、管理员账号密码，可选勾选演示数据；完成后直接登录并进入 `/admin`。

---

## 3. 功能入口对照

| 功能 | 前端路由 | 主要模块 | 主要接口 |
| --- | --- | --- | --- |
| 安装向导 | `/install` | `install.js` | `GET /api/install/status`、`POST /api/install/run` |
| 首页 | `/` | `home.js` | `GET /api/home` |
| 照片变图纸 | `/create` | `create.js` + `pixel.js` | `POST /api/uploads`、`POST /api/patterns` |
| 创作广场 / 图纸详情 | `/explore`、`/pattern/:id` | `explore.js` | `GET /api/explore`、`GET /api/patterns/:id`、`like/fork/duplicate/publish`；详情页「导出闪卡」走前端 `card.js`（`GET /api/patterns/:id` 已有 `cells`） |
| 我的豆仓 | `/studio` | `studio.js` | `GET /api/patterns`、`PUT /api/me`、`POST/DELETE /api/me/avatar`、`PUT /api/me/appearance`、`PUT /api/me/password` |
| 画室编辑 | `/studio/:id` | `editor.js` + `collab.js` | `ops`、`auto-fill`（一键填满）、`messages`、`chat`、`realtime-ticket`、`PATCH /patterns/:id`、`collab`、`room-password`、`room-unlock`、`freeze`、`leave`、`room-return`、`room-mute`、`room-kick`、`room-bans`、`room-unban`、`publish`、`unpublish` |
| 好友与申请 | `/friends` | `social.js` | `GET /api/users/search`、`GET /api/friends`、`POST /api/friends/request`、`/accept`、`/reject`、`DELETE /api/friends/:id` |
| 私聊 | `/messages`（可带 `?peer=用户id`） | `social.js` | `GET /api/messages/conversations`、`GET/POST /api/messages/:peer`、`POST /api/messages/:peer/share` |
| 通知 | 顶栏铃铛（不占路由） | `ui.js` | `GET /api/notifications`、`POST /api/notifications/read`、`GET /api/social/summary` |
| 用户主页 | `/u/:id` | `social.js` | `GET /api/users/:id` |
| 管理员后台 | `/admin`（8 页签：概览 / 用户 / 封禁列表 / 图纸 / 发布管理 / 存储 / 站点设置 / 日志） | `admin.js` | `/api/admin/overview|users|users/:id/ban|users/:id/unban|bans|announcements|announcements/:id|patterns|storage|maintenance|settings|logs` |
| 站点公告 | 顶栏公告条 / 公告列表弹窗（所有页面） | `ui.js` | `GET /api/config`（返回 `announcements`） |

**房间权限速查**

| 谁能做什么 | 主人 | 持邀请链接的访客 | 只看公开图纸的观众 |
| --- | --- | --- | --- |
| 查看图纸 / 聊天记录 | ✅ | ✅（房间有密码时需先解锁） | ✅ |
| 涂改（ops）/ 实时票据 / 发聊天 | ✅ | ✅（被禁言可涂不能聊；被封禁期间 ops / 聊天 / 新票据全部拒绝） | ❌ |
| 一键完成（`auto-fill`，按图纸补全） | ✅ | ✅（被封禁 403 `kicked` / 冻结 403 `frozen` / 只读组态拒绝） | ❌ |
| 改标题 / 切样式 / 发布 / 开关协作 / 设房间密码 / 冻结 / 禁言 / 请出 / 封禁列表与解除 / 离开与返回 | ✅ | ❌（403） | ❌ |
| 账号封禁 / 解封 / 发布公告 | 管理员后台 | ❌ | ❌ |
| 导出拼豆闪卡（HTML / PNG） | ✅ | ✅（画室右上「导出」菜单；详情页「导出闪卡」对所有能看图纸的人开放） | ✅（仅详情页按钮） |

**一键完成（原一键填满）与拼豆闪卡速查**

| 项 | 说明 |
| --- | --- |
| 画室入口 | 顶栏「一键完成」按钮（按图纸把还没填的格子补上对应颜色；只读 / 空白画布 / 已全部完成时变淡 `.is-blocked` + `aria-disabled`，**仍可点击**并弹 toast 说明原因，title 也写明；用过之后变红 `is-cheat`）；标题下红色胶囊「作弊补全 · 成就已锁定」显示并带首次时间提示 |
| 弹窗内容 | 不再选模式或颜色：显示未填格数 / 完成百分比，确认后按图纸补全（不改设计色，已填格与错色豆子、空白格都不动）；红色警告说明永久锁定；`already_done` / `no_design` / `frozen` / `kicked` 均给明确 toast |
| 是否永久 | 图纸内永久：`patterns.auto_filled=1` 与首次 `auto_fill_at` 落库，之后手绘、擦除、撤销、复制、复刻都不会清除；只有管理员可在后台「图纸管理」手动标记 / 撤销作弊（`POST /api/admin/patterns/{id}/cheat`，写审计日志） |
| 跨页面标识 | 豆仓卡片 `.badge.is-cheat`「作弊补全」；详情页 `.cheat-stamp.is-cheat`（红章）/ `.cheat-stamp.is-clean`（手工金印）；闪卡红章 / 金印按 `pattern.auto_filled` 区分 |
| 闪卡导出位置 | 画室「导出」菜单 →「导出拼豆闪卡…」（`[data-export-flashcard]`）；图纸详情操作区「导出闪卡」（`[data-export-card]`）→ 同一弹窗 `.modal-card-export`（`[data-fc-kind="html"]` / `"image"`、`[data-fc-go]`、`[data-fc-cancel]`） |
| 下载文件名 | `{标题}_闪卡.html`（自包含，约 60–130KB，随图纸尺寸增长）/ `{标题}_闪卡.png`（1080×1512，约 1.2MB） |

---

## 4. 日常运维

### 4.1 备份与恢复

- 备份：停掉两个进程后整目录复制 `D:\Pdou\storage`（至少包含 `pindou.sqlite`、`-wal`、`-shm`、`secret.key`、`installed.lock`、`users\`）。在线热备可先执行一次 `PRAGMA wal_checkpoint(TRUNCATE);` 再复制。
- 恢复：覆盖回 `storage` 后启动即可。**`secret.key` 必须与数据库一起备份**，否则所有登录会话、房间票据失效（用户重新登录、访客重新输房间密码），但数据不丢。
- 单张图纸的备份：`patterns.cells`（JSON 数组，`-1` 为空）与 `storage/users/{owner}/covers/{cover_name}.png` 即可还原外观。

### 4.2 重置管理员密码 / 忘记密码

- 若仍有管理员能登录：后台「用户管理」里对该用户直接重置密码。
- 若唯一管理员忘了密码：用 PHP 改库即可（把 `新密码123` 换成自己的强密码；建议在 UTF-8 终端或写成临时 `.php` 文件执行）：
  ```bat
  D:\phpstudy\phpstudy_pro\Extensions\php\php8.2.9nts\php.exe -r "$p=new PDO('sqlite:D:/Pdou/storage/pindou.sqlite');$s=$p->prepare('UPDATE users SET password_hash=? WHERE username=?');$s->execute([password_hash('新密码123',PASSWORD_DEFAULT),'demo']);"
  ```
  然后到网站重新登录（旧会话可在后台「存储空间 → 维护清理」里清掉，或删除 `sessions` 表对应行）。

### 4.3 常用维护

- 清临时文件 / 过期会话：后台「存储空间 → 维护工具」一键清理（删除过期 `sessions` 与 2 小时前 `storage/tmp` 文件）；也可手工清空 `storage/tmp`（不要删 `storage` 本身）。
- 释放磁盘：先看后台「存储空间」里用户占用排行，再决定在「用户管理」里降配额或删除用户（会连带删除其图纸、封面、头像、原图与目录，不可恢复）。
- 重启实时服务：改过 `bin/collab-server.php` 后必须重启；`stop.bat` 会一并停掉 Web 与 collab，`start.bat` 拉起两者。只重启 collab 也可在任务管理器结束 `collab-server.php` 进程后再跑 `bin\start-collab.bat`。
- 查看日志：`storage/logs/collab.log`（实时服务输出，启动脚本重定向）、Web 日志在 `bin\start-web.bat` 里被追加到 `storage/logs/web.log`；PHP 业务错误同时进 `error_log`（内置服务器默认输出到 stderr 即 web.log）。后台「操作日志」是审计日志，不是错误日志。

### 4.4 升级与迁移注意

- 代码可以直接覆盖（`src/`、`public/`、`config.php`、`bin/`、`docs/`）；数据库结构通过 `Db::migrate()` 在首次请求时自动补表 / 补列（第六轮新增 `patterns.auto_filled INTEGER NOT NULL DEFAULT 0`、`patterns.auto_fill_at INTEGER NOT NULL DEFAULT 0`，经 `ensureColumn()` 增量添加；此前已有 `owner_away`、`owner_away_at`、`users.ban_reason`、`users.banned_until`、`room_controls.actor_name`、`room_controls.reason` 等列与 `announcements`、`room_notices`、`rate_limits`、`room_presence` 四张新表，加上 `cell_style`、`room_password_hash`、`collab_frozen`、`sender_avatar` 与社交表），无需手工 SQL。老图纸首次迁移后 `auto_filled=0`，会自然显示为「纯手工」——如果老数据里其实用过类似补全，只能人工核对，属预期。
- 已有老数据库（无 `installed.lock` 且有用户）首次访问会自动补写锁并保留数据；**不要**把旧版本的全新空库（0 用户、无锁）误当成已安装，它会进入安装向导。
- 升级 `bin/collab-server.php` 后记得重启实时服务，否则在线成员/头像字段等新能力在 WS 层不生效（前端会退回轮询，功能仍可用）。第五、六轮均未修改 `collab-server.php`，正式 8081 无需重启。
- 搬服务器：改 `config.php` 的 `storage`（或设 `PINDOU_STORAGE`）与端口 / `PINDOU_WS_URL`，复制 `storage` 整个目录；PHP 版本 ≥ 8.0 且启用 `pdo_sqlite`、`gd`、`mbstring`。

---

## 5. 故障排查

| 现象 | 可能原因 | 处理 |
| --- | --- | --- |
| 所有接口 503 `not_installed` | 全新库尚未安装，或 `storage/installed.lock` 被误删且 users 为空 | 打开 `/install` 完成向导 |
| 页面正常但所有人登录态丢失 | `secret.key` 或 `sessions` 表被清，或备份恢复时漏了 `secret.key` | 重新登录即可，不影响数据 |
| 画室不同步、右上角一直「轮询中」 | `bin/collab-server.php` 没启动 / 8081 端口被占 / 改代码后没重启 | 看 `storage/logs/collab.log`、确认 8081 监听；轮询降级下功能仍可用（1.4s 延迟） |
| 画室访客提示「这间画室设置了房间密码…」但密码是对的 | 旧版本曾出现解锁弹窗先关后结算的 bug（本轮已修）；如果复现请确认浏览器未缓存旧 `editor.js`（强刷） | 强刷页面；检查 `editor.js` 中 `askRoomPassword` 提交分支是否先 `finish` 再 `m.close()` |
| 访客被禁言/请出后还能操作 | 浏览器缓存旧 `editor.js`，或 `room_controls` 记录的 `actor_key` 与当前身份不一致（清过 localStorage 的 `guest_id` 会变成新访客键） | 强刷；请出对匿名访客按 `guest_id` 生效，清除本地存储会换新身份，必要时让主人改用房间密码 |
| 访客被请出后仍能看到页面（只是不能改） | 设计如此：被封禁者会切为只读（聊天禁用并显示原因与剩余时间），不是踢出页面 | 需要彻底不让进：在封禁列表保持封禁，或关闭房间协作并更换邀请链接；解除封禁后对方可立即恢复编辑 |
| 登录提示「密码连续输错次数过多，账号登录已暂时锁定」 | `RateLimiter` 对「IP + 账号」10 分钟内失败 6 次触发 429；同 IP 累计 30 次也会锁 | 等约 10 分钟自动解锁，或换网络 / 管理员确认非他人爆破后由用户稍后重试；账号桶在登录成功后自动清零（可查 `rate_limits` 表 `login:acct:*` / `login:ip:*`） |
| 登录提示「这个账号已被管理员封禁」 | 后台用户管理封禁了该账号（`status='banned'`，附原因与到期时间） | 到后台「封禁列表」查看原因并解封，或等到期自动恢复；永久封禁 `banned_until=0` |
| 后台写操作返回 403 `csrf_check` / `bad_origin` | 请求未带 `X-Pindou-Api: 1` 且不是同源来源（浏览器插件、脚本直连、跨站页面） | 用站内页面操作；脚本调用需带 `X-Pindou-Api: 1` 头并保持同源 Cookie；检查反向代理是否改写了 `Host` |
| 手机端弹窗底部按钮看不到 / 弹窗超出屏幕 | `enhance.css` 未加载或被缓存；或卡片选择器被改成后代写法 | 强刷；确认 `index.html` 引入了 `enhance.css`，且规则是 `.modal-card.modal-leave`（卡片自身类名）而非 `.modal-leave .modal-card` |
| 离开画室后弹窗反复弹 / 强制阅读弹窗重复出现 | 强制阅读弹窗按 `sessionStorage['pindou_room_notice_{id}']` 对同一公告去重，新公告 id 会再弹一次 | 同一公告只弹一次属设计；若确实重复，检查公告是否被重新生成（每次 `notify=popup` 的离开都会新建一条 `room_notices`） |
| 切到「极致清晰」提示警告 | 设计如此：PRO 会用约 2 倍格数（最多 256 格长边）重新采样，豆子/小板/耗时约 4 倍，未确认前保持原清晰度 | 点「我知道了，开启极致清晰 PRO」启用；觉得太重就切回「清晰」档，尺寸与预览会恢复原样 |
| 豆仓图纸一直显示「可协作」/ 不变成「正在多人协作」 | 需画室里确实有**其他**人在线（主人自己在房不计入 `live_others`）；`editor.js` 每 12 秒心跳、豆仓每 6 秒轮询，最多约 6 秒延迟；对方离开超过 35 秒自动离线 | 刷新豆仓页；确认对方画室页在前后台未休眠（后台标签会继续心跳，但豆仓轮询在 `document.hidden` 时暂停，切回即刷新）；若仍异常查 `room_presence` 是否有该 `pattern_id` 行 |
| 冻结后徽标一直「正在多人协作冻结中」 | 冻结只有主人回画室（`room-return` 或重新进入画室）/ 主人重新设策略才解除，伙伴无法自行解冻 | 主人回画室或打开该图纸即自动恢复；状态在 `patterns.collab_frozen` |
| 切换豆子样式后封面还是旧图 | 浏览器缓存；本轮已给所有封面 URL 加 `?v={revision}-{updated_at}` | 强刷一次；若仍旧，确认 `CoverService::generate` 被调用及 `patterns.updated_at` 已更新 |
| 上传图片报错 / 413 | `bin/start-web.bat` 的 `upload_max_filesize`、`post_max_size` 不足，或后台「站点设置」上传上限超过 PHP 配置 | 停止后改 `.bat` 参数重启；后台上限不超过 PHP 值 |
| 后台概览卡片错位 | 浏览器缓存旧 `admin.css` | 强刷；确认 `admin.css` 中 `.adm-two-col` 为两列等宽 grid 且 `.adm-card` 为 flex 列 |
| 换完头像顶栏没变、画室里没头像 | 旧 `ui.js` 未监听 `pindou:profile`，或旧 `collab-server.php` 未输出 `avatar_url` | 确认前端为新代码并强刷；重启实时服务；画室里需重新进入页面（`prepare()` 会带 `actor_avatar`） |
| 注册报「暂时关闭了新用户注册」 | 后台「站点设置 → 开放注册」被关闭 | 管理员到 `/admin` 站点设置重新开启 |
| 数据库锁错误 `database is locked` | 多请求并发 + 长事务；WAL 与 `busy_timeout=6000` 已开启 | 一般重试即恢复；避免把大 SQL 直接跑在正式库上，备份时停机或 checkpoint |
| 画室/豆仓「作弊补全」徽标不显示 | 旧缓存；或图纸 `auto_filled` 仍为 0（没用过一键完成、也没被管理员标记）；或轮询降级时旧 `collab.js` 没处理 `/ops` 返回的 flag | 强刷；查 `SELECT id,auto_filled,auto_fill_at FROM patterns WHERE id=?`；确认 `getOps()` 三个 return 都带 `auto_filled/auto_fill_at` |
| 想清除「作弊补全」标记 | 图纸侧不可逆（Minecraft 开作弊存档式）；管理员可在后台「图纸管理」点「撤销作弊」或调用 `POST /api/admin/patterns/{id}/cheat {cheat:false}`（写操作日志） | 普通用户需新建 / 重新生成一张；不要直接改数据库，会与页面缓存不一致 |
| 一键完成按钮变淡 / 点了提示不能使用 | 只读模式 / 空白画布（`no_design`）/ 图纸已经全部填完（`already_done`）；按钮不设 `disabled`，点击会 toast 具体原因，悬停 title 也写明 | 按提示处理：只读需主人给权限；空白画布先画点东西；已全部完成无需再操作 |
| 一键完成提示被冻结 / 被请出 / 已被禁言 | 冻结 403 `frozen`、封禁 403 `kicked` 由 `access()` 返回；主人可回画室或解封 | 主人回画室 / 解除封禁 / 等冻结解除后重试（见第 5 节前几条） |
| 大图一键完成后点撤销保存失败或很慢 | 补全撤销走 `/progress` 的 `marks` / `tints`，单批 ≤6000 格，大图会分批提交 | `flush()` 已自动每批 ≤6000 顺序提交；若仍旧，强刷确认加载的是最新 `editor.js` |
| 闪卡 HTML 打开后没有倾斜/镭射动效 | 系统开了「减少动态效果」（`prefers-reduced-motion: reduce`）会禁用动效，属预期；或文件被邮件/聊天软件截断 | 用浏览器直接打开下载的原文件；需要动效时关闭系统减弱动态效果 |
| 闪卡 HTML 文件偏大 / 图片不显示 | 画面以内嵌 `data:image/png;base64` 保存，体积随图纸尺寸增长（常规 60–130KB）；旧版本或手工编辑可能导致 dataURL 断裂 | 不要用文本编辑器改 HTML；需要分享压缩可以改用 PNG 闪卡 |
| 导出的闪卡 PNG 不是 1080×1512 | PNG 闪卡固定 1080×1512 竖版卡面，和画室「导出 PNG（成品图 1×/2×/3×）」不是同一个功能 | 要成品大图用导出菜单里的 PNG 导出；要收藏卡用「导出拼豆闪卡 → PNG」 |
| 点击导出无反应 / 没看到下载 | 浏览器拦截了程序触发的多文件下载，或下载目录权限不足 | 允许本站下载；一次只导出一个文件；换 Chrome / Edge 重试 |

---

## 6. 已知限制与后续建议

1. **透明 PNG 去底**：本轮重写 `photoToPattern()` 后改为白底合成（移除了旧版 `alpha < 24` 跳过与 `removeBg` 中对透明像素的忽略）。透明背景 PNG 目前会按白底处理，去背景仍靠「粗去背景」开关；**未用透明 PNG 专项回归**。如业务需要，建议在降采样阶段保留 alpha 数组，`removeBg` 时把 `alpha < 24` 直接计为 `removed`（约 15 行改动）+ 补一个透明图用例。
2. **限流是单库固定窗口**：`RateLimiter` 用 SQLite `rate_limits` 表计数，窗口从第一次命中开始固定，不是精确滑动窗口；多机 / 多实例部署时各库独立计数，必要时改为 Redis 等共享存储。当前未接验证码（登录锁定 10 分钟、注册 6 次/小时/IP 已能挡住常规爆破与灌水）；账号登录锁定的键是「IP + 用户名」，攻击者换 IP 可绕过账号桶（但仍受该 IP 30 次/10 分钟限制），高安全场景建议再按纯用户名计数。
3. **访客身份基于 localStorage 的 `guest_id`**：匿名访客清缓存/换浏览器会变成新成员，主人对其的禁言/请出记录（`g:...` 键）随之失效；登录用户（`u:{id}`）不受影响。可后续要求访客登录后才可进房来根治。
4. **封禁与禁言记录不自动清理**：`room_controls` 里过期 `banned_until` 只在读取时判定失效（`0` 未封禁、`-1` 永久、`>0` 到期时间戳），可定期在维护任务里删 `banned_until > 0 AND banned_until < now AND muted = 0` 的行；画室请出时长白名单为 `RoomService::KICK_MINUTES = [10, 30, 60, 360, 1440, 10080, 0]`，需要更多档位改这里与前端 `KICK_DURATIONS` 即可。后台账号封禁时长白名单为 `[0,1,3,7,30,90]` 天（`Admin::banUser` 与 `admin.js` 的 `BAN_DAY_OPTIONS`）。`room_notices`、`rate_limits`、`room_presence`、已读 `notifications` 等也会随使用缓慢增长（`room_presence` 心跳时约 1/30 概率清理 600 秒前旧行，关闭协作 / 关闭房间 / 请出 / 删图纸也会清对应行），可在后续维护工具里加批量清理策略。
5. **通知与私聊无 WebSocket**：依赖约 22s（角标）与 2.8s（私聊页）轮询，不是即时推送；量小时够用，用户多了建议复用 `collab-server.php` 扩展私聊房间或在 `/messages` 里加 SSE。
6. **实时服务为单进程内存房间**：在线状态不持久化，collab 重启后客户端自动重连并重新 `presence`；房间内消息走数据库不受影响。若需多实例水平扩展，需把房间广播改为外部消息总线（当前通过本机 TCP `/publish`）。
7. **CSRF / 同源校验**：写接口现由 `Api::assertSameOrigin()` 要求 `X-Pindou-Api: 1` 头或同源 `Origin`（无头且 `Sec-Fetch-Site` 非 `same-origin` 一律 403），配合 `SameSite=Lax` Cookie；不是随机 Token 方案，若后续要给第三方开放 API 或嵌入跨站表单，需改为显式 Token / 签名。`<a>` 式 GET 接口均为只读。反向代理必须保留原始 `Host`（或正确设置 `X-Forwarded-Host` 且让 PHP 识别），否则 `Origin` 与 `Host` 不匹配会导致写请求被拒。
    - **公开可读面**：`/api/config` 输出站点名、公告、上传/尺寸限制等非敏感配置，`/media/*` 按正则白名单提供封面与头像；不要往 `settings` 里放密钥类信息（`secret.key` 独立存放在 storage）。
    - **上传文件**：仅做类型 / 大小校验，头像与封面经 GD 重新编码后输出；原图保存在 `storage/users/{id}/uploads`，不在 `public` 下、不直接对外提供访问路径，因此不依赖扩展名拦截即可避免被当作脚本执行。
8. **`removeBg` 只在照片模式可用**，且是为纯色背景设计；复杂背景效果有限，属产品预期。
9. **步骤面板的撤销栈仅当前页面内存有效**：`undoStack/redoStack` 最多 60 步，刷新页面后清空（改动已落库，不受影响）；远端协作者的 op 不会进本地栈，避免撤销掉别人的修改。
10. **演示账号**：正式上线前请在后台修改 `demo` 等体验账号密码或停用它们，并在「站点设置」按需关闭开放注册。
11. **广场 / 列表封面不体现 8 种样式**：`CoverService.php` 的封面是 GD 手绘卡片，固定豆子串珠画法、不读取 `cell_style`；切换样式会触发封面重生成与地址版本变化（避免缓存），但封面外观不会随样式改变。完整样式效果在画室、创建页预览与导出 PNG 中。若产品要求封面同步样式，在 `CoverService::generate()` 里按 `cell_style` 分支即可（属增强项，非缺陷）。
12. **一键完成的 `pattern_ops` 与进度体积**：按图纸补全不再改 `cells`，`pattern_ops` 只写一条 `ops_json='[]'` 占位行（保持 revision 连续），不会再出现上万组 `[i,c]` 的大 op；实际改动在 `progress` 位图（100×100 约 1.25KB）与 `bead_colors` 覆盖表里，撤销经 `/progress` 分批提交（单批 ≤6000 格）。
13. **作弊标记**：图纸自身操作不会清除 `auto_filled`（只增不减，含复制/复刻继承），老数据迁移后默认 `auto_filled=0` 会被视为手工；管理员可在后台「图纸管理」标记 / 撤销作弊（`POST /api/admin/patterns/{id}/cheat`，严格布尔校验，写审计日志 `admin.pattern.cheat`，不改 cells/进度）。后台改动目前不主动向在线画室广播，画室下次刷新或收到 `reset`/轮询 `/ops` 时同步。
14. **闪卡是纯前端生成**：`card.js` 依赖画室/详情页已加载的 `pattern.cells` 与 `state.palette`，HTML 内嵌画面是 `data:image/png;base64`（体积随图纸尺寸增长，常规 60–130KB；100×100 约 300KB+）；卡面标题/简介按长度自动省略，字体回退到 `KaiTi` / `Microsoft YaHei`（缺字时浏览器回退），不是服务端出图；PNG 闪卡固定 1080×1512，不与成品 PNG 导出的 1×/2×/3× 尺寸联动。导出后不能从服务端重新渲染旧卡面（无存档），只能重新导出。
15. **一键完成的广播为全量 `reset`**：为了让所有客户端一次到位，`autoFill()` 广播整张 `cells` 数组外加 `progress / bead_colors`（万格级 JSON），在线房间人数很多时会瞬时放大大消息体积；轮询客户端则在下次 `/ops` 因 `progress_rev` 变化拿到位图。当前定位为小房间协作，如要支撑几十人房间可改为增量广播。
16. **色号图纸已移出画室，仅作导出打印版式**：第九轮起画室不再有「色号图纸视图」（`viewMode` / `.ed-viewmode` / `V` 快捷键 / `wrap.dataset.displayMode` 均已删除），画布只渲染立体拼豆、不印色号；要色号图纸请在「导出 PNG」里把版式切到「色号图纸」（默认是「豆子效果」）。导出色号仍在 `cell >= 9` 且自适应字号 `>= 6.1px` 时绘制（约 14px 格宽以下自动只留色块），大图关闭「标注色号」或提高倍率即可。若以后要求小格也显示色号，需要给色号做像素字形（点阵）而不是靠 Canvas `fillText` 缩放（PNG 导出每格最小 9px，受 3800px 单边上限约束时可能更小）。色号图纸只是导出渲染分支，`cells`、样式、封面、闪卡都不受影响。
17. **安卓 App 未真机实测**：`mobile/` 仅通过 Metro 打包、prebuild 配置展开与 expo-doctor 检查，真机上的 WebView 导出桥（blob → base64 → 缓存 → 系统分享）、`<input type=file>` 选图、触屏手势与启动图/自适应图标观感尚未验证；本机没有 Android SDK / 模拟器，首次 `npm run run:android` 或 EAS 构建后请按 `mobile/README.md` 清单走一遍。App 是纯 WebView 壳，不内置站点，电脑关机/地址变化就打不开；安卓 9+ 默认禁止明文 HTTP，已在 `expo-build-properties` 打开 `usesCleartextTraffic`（仅适合局域网/调试，公网请上 HTTPS）。闪卡 HTML 导出后在 App 内点击会交系统浏览器或其他应用打开。`npm audit` 对 Expo 依赖链提示 3 个 moderate 告警，未处理。
18. **局域网暴露面**：`bin\start-web-lan.bat` 与 `bin\start-collab-lan.bat` 会把 8188/8081 监听到 `0.0.0.0`（供同 Wi-Fi 手机访问），同一局域网内任何设备都能访问站点与实时服务，且无 HTTPS；公共 Wi-Fi 下不要使用，用完改回 `start.bat` / `bin\start-*.bat`（仅 127.0.0.1）。Windows 防火墙首次会弹窗要求放行。
19. **立体拼豆的渲染开销与精灵缓存**：`pixel.js` 画豆子按格宽三档——`< 6.5px` 纯圆点、`6.5–11px` 轻量圆豆（阴影 + 高光 + 孔）、`≥ 11px` 精细立体豆（径向渐变豆身 + 柔光高光 + 孔壁/孔环受光），近景按 `${base}|${rim}|${q}`（`q` 量化到 0.5px）缓存到离屏 canvas `BEAD_SPRITES`，上限 `BEAD_SPRITE_LIMIT = 2400` 个，超出即 `clear()` 重建（换样式/换色/再缩放时会重新生成）。低端机超大面积画布高倍放大首次绘制可能有一两帧卡顿；若以后要优化，可调大上限或改为 LRU 淘汰。`flat` 样式（像素方格）现在就是普通豆子样式，不再与色号图纸联动；画布初始缩放固定 100%（不再自动放大到 22px 格宽）。

20. **进度位图、错色覆盖与图纸色解耦**：`patterns.progress` 只记「这一格是否已放上豆子」，`patterns.bead_colors` 只记「这一格放上去的豆子与图纸设计色不同的颜色」（正常按图纸填对色不占项），两者都不改设计色 `cells`；画笔只放豆子/换豆子色（覆盖表），图纸改色走油漆桶，橡皮/右键点已填格是「取下豆子并清覆盖 → 露出图纸原色」，再点一次才擦设计色（`cells=-1` 的 op）。跨图纸复制/复刻/fork 默认不带进度与覆盖（新图纸打开仍是整张图纸）；`reset`（一键完成）会置进度位并清掉补全格的覆盖，撤销还原进度与覆盖，**不会**清除 `auto_filled` 作弊标记。`progress` / `progress_rev` / `bead_colors` 均为 `Db::migrate()` 自动补列，老图 `progress=''`、`bead_colors=''` 即全待填/无覆盖。
21. **进度写入是幂等位操作**：`/progress` 的 `set`/`clear` 是「把位设为 1/0」而非增量，重复提交/乱序到达都不会破坏最终状态（与 op_id 去重无关）；单批 ≤6000 格，大图整图填色由前端分批（`flush()` 的 BATCH）。`getOps` 仅在 `after_progress !== progress_rev` 时回传整张位图（约 2–6KB），协作轮询每 1.4s 会带 `after_progress`，未变化时不传位图。
22. **色号显示阈值与半透明可读性**：`drawGuideCell` 在 `cell >= 9` 且计算字号 `>= 5.9px` 才画色号（约 20px 格宽以下自动省略，仅留半透明色块）；100% 缩放下 48×48 图纸色号偏细淡属预期，**放大到约 150%+ 或开「预览成品」对照**最清楚。`GUIDE_ALPHA=0.34` 是折中值（透出纸底又能分辨尚未填的半透明色）；若后续觉得太淡/太浓改这一个常量即可（`codeInkFor` 会按混色后底色自适应深浅）。小格（宽<~14px）仍靠色块与悬停条读色号。
23. **显示开关是本机偏好**：`pindou_editor_view_v2`（`{guide,codes,grid,preview}` 默认 `true,true,true,false`）存在浏览器 `localStorage`，不随账号同步、不进房间广播；换设备/清站点数据会恢复默认。「图纸 / 色号 / 网格」只在非预览态生效；打开「预览成品」不改任何数据，只是整张按最终豆子渲染。
24. **「本图用色」与色板搜索为前端过滤**：色板 272 色一次性在内存（`state.palette`），搜索是对 `code / name / series_name / series / hex` 的大写子串 AND 匹配，不增加请求；用色清单搜索同理只过滤当前图纸已用颜色。用色清单的「还差 N 颗」按 `placed && cells>=0` 逐格统计（`recountPlaced()` 在每次改动/接收广播后重算），大图改动频繁时是 O(格数) 遍历，万格级无感。

---

## 7. 二次开发指引

### 7.1 新增一种豆子样式（4 步）

1. `public/assets/js/pixel.js`：在 `CELL_STYLES` 加一项 `{key, name, note}`，并在 `drawPatternCell()` 里按 `style` 画出新形状（`renderPatternArt`、缩略图、导出 PNG 都会自动走这里）；`normalizeCellStyle()` 会自动接受新 key；
2. `src/PatternService.php`：把 key 加进 `STYLES` 数组（后端白名单；否则 `normalizeStyle()` 会回退 `bead`，保存不上）；
3. 前端选择器无需手改：创建页 `create.js` 的 `.pv-styles` 与画室 `editor.js` 的 `openStylePicker()` 都是遍历 `CELL_STYLES` 生成的，新 key 自动出现（缩略图由 `renderPatternArt` 绘制）；
4. 封面（可选）：`src/CoverService.php` 的 GD 封面目前固定为豆子串珠画法、不读 `cell_style`；若希望广场封面也体现新样式，需要在 `generate()` 里按 `$pattern['cell_style']` 分支绘制。导出 / 导入 `.pindou.json` 已默认透传 `cell_style`。

### 7.2 新增一种通知类型（如「图纸被复刻」）

1. 后端在触发点调用 `SocialService::notify($userId, 'forked', $actorId, ['pattern_id'=>...])`（当前为 private，可改为 public，或新增一个包装方法）；
2. `summary()` 若希望未读通知数增长，无需改动（它统计 `notifications.read_at IS NULL`）；若想独立角标则扩展 `summary()` 与前端 `state.js` 的角标字段；
3. `ui.js` 的 `openNotificationsModal()` / `actions()` 按 `type` 补文案与按钮（`actionable` 机制可复用）；
4. `social.css` 补对应样式。

### 7.3 新增页面路由

1. `public/assets/js/app.js` 在 `render()` 的分支里加 `path === '/xxx'` 并 `await renderXxx(view, ctx, query)`，新建 `public/assets/js/xxx.js` 导出 `renderXxx(view, ctx, query)`；在 `public/index.html` 不需要额外改入口（`app.js` 静态 import 新模块即可）。
2. 样式追加到对应 CSS：主样式 `styles.css`、主题 `theme.css`、社交流 `social.css`、后台 `admin.css`，而**移动端适配与本次新增组件（公告条、好友页新结构、后台封禁/公告、离开弹窗、封禁列表、强制阅读弹窗等）统一放 `enhance.css`**（`index.html` 已引入，加载顺序在最后）；新弹窗优先复用 `.modal-card.modal-*` 结构以自动获得移动端高度约束。
3. 站内链接用普通 `<a href="/xxx">` 即可被 `app.js` 拦截做 SPA 跳转；需要拦截离开时用 `ctx.setCleanup()` / `window.__pindouNavGuard`。

### 7.4 修改测试方法（本轮 e2e 已清理，如何复刻）

本轮（第四、五、六轮）同样采用「隔离数据目录 + 无头 Chrome CDP」：以 `PINDOU_STORAGE=D:/Pdou/storage/tmp-e2e`、`PINDOU_PORT=8198`、`PINDOU_WS_PORT=8098` 启动隔离 Web（`php -S 127.0.0.1:8198 -t public public/router.php`）与隔离 collab（`bin/collab-server.php`）；Node 脚本直接调 REST 断言（第四轮从零安装跑 76 项，第五轮补 presence / live / PRO 数据校验，第六轮 `api-test.mjs` 18 项覆盖一键填满与继承），另用无头 Chrome（`--remote-debugging-port=9333 --user-data-dir=D:/Pdou/storage/tmp-chrome`）通过 CDP `Runtime.evaluate` 驱动页面点击并 `Page.captureScreenshot` 截图（第六轮 `ui-test.mjs` 覆盖闪卡与填满全流程）。第六轮额外经验：
- **下载捕获**：该版本无头 Chrome 下 `Browser.setDownloadBehavior {behavior:"allow"}` 的 blob 下载会被取消（`downloadWillBegin` 后立刻 `canceled`）。改用页面内 hook `HTMLAnchorElement.prototype.click`：遇到 `this.download && /^blob:/` 的链接时 `fetch(this.href)` 读成 Blob 经 `FileReader` 存 `window.__downloads`（base64），再由 Node 侧 `Runtime.evaluate` 取回写盘；离线打开下载的 HTML 用 `file:///D:/...` 正斜杠路径。
- **无头 Chrome** 用独立 `--user-data-dir`，第二用户用 `Target.createBrowserContext` 隔离 Cookie，模拟访客进房验收实时 `reset`。
- 测试脚本假定隔离库是全新的（安装接口只能成功一次、用户名不能重复），重跑前先停止隔离实例并删除 `tmp-e2e` 再重启；
- 启动隔离实例时 Web 与 collab 都要设相同的 `PINDOU_WS_PORT`，Web 进程还要设 `PINDOU_PORT`，否则 `Realtime::publish` 会推到正式 8081；
- 正式库 `D:\Pdou\storage\pindou.sqlite` 全程不参与；测完停止隔离进程、杀掉无头 Chrome 并删除 `storage/tmp-e2e*`、`tmp-shots*`、`tmp-chrome*` 等临时文件（第六轮已全部清理，`storage/tmp` 为空）。

### 7.5 调整闪卡卡面 / 新增导出格式（第六轮）

- 闪卡逻辑全部在 `public/assets/js/card.js`：`cardData(pattern)` 汇总标题/作者/画面/统计/是否作弊；`buildFlashcardHtml(pattern)` 拼自包含 HTML（CSS 与倾斜脚本都内联在模板字符串内，改样式时同步改内联 `<style>` 而不是 `enhance.css`）；`drawCardPng(pattern)` 用 Canvas 2D 画 1080×1512 PNG，尺寸常量在函数开头，改版式时同步调整坐标即可。
- 入口统一在 `openFlashcardExport(pattern)`：画室 `editor.js` 的 `openFlashcardDialog()` 与详情页 `explore.js` 的 `[data-export-card]` 都调它；弹窗按钮 `[data-fc-kind]` 与 `[data-fc-go]` 在 `enhance.css` 有样式。
- 新增一种导出格式（如 WebP 卡面）：在 `cardData` 之后复用 `renderCardArt()` 画到离屏 Canvas，`canvas.toBlob(..., 'image/webp')` 再走 `downloadBlob()`，并在 `openFlashcardExport` 的弹窗里多放一个 `[data-fc-kind]` 按钮。
- 作弊 / 手工的卡面差异只在 `cardData().cheat`（取 `pattern.auto_filled`）：HTML 里控制 `.fc-stamp`、`.fc-seal`、`.fc-note`；PNG 里控制角标文案与印章颜色（红 / 绿）。不要在前端其他地方另存一份标记。

---

## 8. 交接检查表

- [x] 正式服务 8188（127.0.0.1，PID 29992）与实时协作 8081（127.0.0.1，PID 20816）当前运行中，`/api/health` 返回 `{"ok":true,"service":"豆纸铺"}`；此前第九轮测试中误停过一次，已用 `bin\start-web.bat` / `bin\start-collab.bat` 重启并核对。重新启动请运行 `D:\Pdou\start.bat`，数据与代码完好。
- [x] GitHub Actions `Build Android APK` 第 1 次运行（run #1 / id `50603183815`，push `d580101`）成功：全部步骤通过，产出 Artifact `pindou-android-debug-apk`（50,486,749 字节 zip，含 `app-debug.apk`，2026-12-20T08:48:57Z 生成，未过期）；触发方式为 push 工作流文件本身（`paths` 含 `.github/workflows/android-apk.yml`），同时支持改动 `mobile/**` 与手动 `workflow_dispatch`。
- [x] 第十轮补丁验证（隔离 8198/8098 + 无头 Chrome CDP 9334，正式库只读拷贝）：接口 33/33（错色覆盖写入/取下自动清除/`colors:-1`/非法色号与空提交 400/`after_progress` 条件回传/`auto-fill` 清覆盖/复制不继承）+ 浏览器 14/14（8×8 全 F18 上放 A6 → `cells` 仍 F18、悬停提示图纸原色、右键取下回 F18、撤销/重做/刷新保持、0 报错）全部通过；正式库图纸 29 的 idx 972/1020 已还原 F18（系统修复 op，rev 7→8，progress_rev 15→16，placed 117，封面重建）并广播；临时脚本、隔离副本、Chrome profile 与隔离进程已清理，正式 8188/8081 运行中。
- [x] 第十轮验证在隔离实例（8198 / 8098 / 无头 Chrome CDP 9334）+ 只读拷贝的正式库 `storage/tmp-e2e` 完成：主脚本 32/32 通过（4 开关默认态、进度胶囊 3/2,304、半透明图纸/成品预览/放大 330% 采样色数、色板搜「云朵白」→23 色与 `G16` 回车选中、用色搜「云朵白」→H13/H6/H12、点填 (5,0) → 4 且服务端位=1 / rev 2、撤销 3 → 重做 4、右键取下后颜色保留、开关本机记忆、远端 API 标记经 WS 广播「已填 4」、刷新后进度与偏好保持、0 报错）；交互脚本（拖动 3 格、同色油漆桶 69→72、异色油漆桶 75）；接口（访客令牌 POST `/progress`、`after_progress` 条件回传、`auto-fill nearest` 位图 44 位 / `progress_rev 1`）；截图走查 100% / 330% / 预览成品 / 活动条；临时脚本、截图、`tmp-e2e`、Chrome profile 与隔离进程已清理，隔离端口已关闭，正式 8188/8081 全程运行、正式库仅自动迁移两空列未被写入测试数据。
- [x] 第九轮验证在隔离实例（8198 / 无头 Chrome CDP 9334）+ 只读拷贝的正式库 `storage/tmp-e2e` 完成：`/studio/1`（48×48）无任何视图切换按钮与画布色号、初始缩放 100%、画布采样 6,391 色、放大到 402% 后 5,577 色、悬停提示「第 24 行 · 第 25 列 · G16 焦糖棕」、橡皮点击后步骤徽标 1 / 「已保存」/ `/ops` revision 1→2、页面 0 报错；静态度图走查近景/中景/极小格、色号图纸、`flat` 像素方格均正常；导出回归 5 组文件名正确（豆子效果 / 色号图纸 / 关色号 / 2× 纯豆子效果 / flat 样式）；临时脚本、截图、`tmp-e2e` 与隔离进程均已清理、隔离端口已关闭，正式库未被写入。
- [x] 第七、八轮验证全部在隔离实例（8198 / 8098）+ 无头 Chrome（CDP）完成，各 48/48 通过；控制台 0 报错；脚本（`t7.mjs`、`t8.mjs`）、隔离库 `storage/tmp-e2e`、`storage/tmp-chrome`、`storage/tmp/*` 已清理，隔离端口与 Chrome 进程已关闭；正式库与正式服务未受测试污染。全量语法检查通过（26 PHP + 17 JS，本轮改动的 `pixel.js` / `editor.js` 已 `node --check`）。
- [x] 全量语法检查通过（26 PHP + 17 JS）；安卓 App `expo export --platform android`（638 模块）、`expo prebuild --platform android`（Manifest 含 `usesCleartextTraffic="true"`、包名 `com.douzhipu.pindou`、启动页 `#FFF9EF`）、`expo-doctor` 20/20 通过，验证用 `mobile/android` 与 `mobile/dist` 已删除。
- [x] GitHub 公开仓库已推送（<https://github.com/dawgnation1986/pindou>，`main`）；`.gitignore` 已排除 `storage/`、`node_modules/`、`mobile/node_modules/`、`mobile/android/`、`.cache/`、`.workbuddy/` 等；提交前用 `git status` / `git ls-files` 复核不包含任何密钥、数据库、用户文件或访问令牌。
- [x] 历史回归（第六轮及更早）：接口回归 18/18、页面端到端 67 项通过（1 项仅为格式断言差异）、第四轮全新隔离库接口 76/76；PRO 还原度 MAE 9.57 → 5.18；各轮桌面 + 手机截图走查控制台 0 报错（详见 `docs/TECHNICAL.md` 第 16 节）。
- [ ] 安卓 App 真机安装与 WebView 内「导出 PNG → 分享」「选图上传」「画室触摸绘制」实测（需 Android SDK/模拟器或真机）。
- [ ] **安全**：曾用于推送的 GitHub PAT 已通过对话明文暴露，请到 GitHub → Settings → Developer settings → Personal access tokens 吊销/重新生成，并检查仓库 Settings → Security 是否有异常登录或部署密钥。
- [ ] 对外正式部署前：绑域名 / 上 HTTPS 与 `PINDOU_WS_URL`、确认反代保留原始 `Host`（同源校验依赖）、改演示账号密码、配置 `storage` 备份、按第 6 节评估是否接入共享限流存储与验证码。

---

## 9. GitHub 仓库、安卓 App 与局域网访问

### 9.1 仓库

- 地址：<https://github.com/dawgnation1986/pindou>（公开仓库，`main` 分支，`origin` 指向 `https://github.com/dawgnation1986/pindou.git`）。
- 首次提交 `0cf88c5` 含网站全部源码与文档（257 文件）；后续提交补充 `mobile/` Expo 工程、`bin/start-*-lan.bat` 与第七/八轮文档。
- `.gitignore` 规则：`/storage/`（数据库、`secret.key`、`installed.lock`、用户原图/封面/头像、会话、日志）、`.cache/`、`.workbuddy/`、`node_modules/`、`/mobile/node_modules/`、`/mobile/.expo/`、`/mobile/dist/`、`/mobile/android/`、`/mobile/ios/`、`*.log`、`.env*`、`*.pem`、`*.key`、系统/编辑器杂项。
- **凭证**：不要把 PAT 写进仓库、`.git/config` 或任何脚本；推送时用系统凭证管理器，或临时 `git -c http.extraheader=...` 一次性传入（参考前次推送方式）。仓库里没有 `.github` CI，也没有任何密钥。

### 9.2 安卓 App（`mobile/`）

- 详见 `mobile/README.md` 与 `docs/TECHNICAL.md` 第 18 节。要点：Expo SDK 58；`App.js` 单文件 WebView 壳；地址存 AsyncStorage（`pindou.baseUrl`）；导出经注入脚本拦截 blob 下载 → 原生写缓存 `pindou-exports/` → 系统分享；包名 `com.douzhipu.pindou`。
- 本机运行：`cd mobile && npm run run:android`（首次会 prebuild 生成 `android/`，需要 JDK 17 + Android SDK / 模拟器或真机）。仅验证打包：`npm run export:android`；体检：`npm run doctor`。
- **云端出 APK（GitHub Actions，无需本机 Android SDK）**：`.github/workflows/android-apk.yml` 定义 `Build Android APK`：`on.push.paths = mobile/**, .github/workflows/android-apk.yml` + `workflow_dispatch`；ubuntu-latest + Node 22 + temurin JDK 17，`npm ci` → `npx expo prebuild --platform android --no-install` → `./gradlew assembleRelease --no-daemon --stacktrace` → `unzip -l` 校验含 `assets/index.android.bundle` → `actions/upload-artifact@v4` 上传 `app-release.apk`（Artifact 名 `pindou-android-release-apk`，保留 30 天）。**必须用 release 而不是 debug**：`assembleDebug` 的调试包不内嵌 JS，靠设备连接 Metro（`localhost:8081`），手机独立打开只会停在启动图（用户真机截图即此现象）；release 包的 `buildTypes.release` 在 Expo 预生成模板中默认用 `signingConfigs.debug`（`debug.keystore`，密码 `android`），可直接安装离线运行，正式上架时替换为自己的 keystore。去仓库 Actions 页 → 选该次运行 → 底部 Artifacts 下载 zip 解压安装；包名 `com.douzhipu.pindou`。`mobile/README.md` 已补充该流程与排错说明。
- 云端打包（无需本机 Android SDK）：`npx eas-cli` 登录后 `eas build:configure`，`eas build -p android --profile preview` 出 APK。仓库未提交 `android/` 与 `node_modules/`，克隆后 `npm install` 即可。
- 手机连接电脑局域网站点：先跑 `bin\start-web-lan.bat`（0.0.0.0:8188）与 `bin\start-collab-lan.bat`（0.0.0.0:8081，`PINDOU_WS_HOST=0.0.0.0`），放行 Windows 防火墙，在 App 里填 `http://<电脑局域网IP>:8188`。实时 WS 地址由 `App::wsUrl()` 按请求 `HTTP_HOST` 推出 `ws://<IP>:8081/ws`；连不上会自动降级为轮询，不影响编辑与聊天。
- 已知未验证项与限制见第 6 节第 17、18 条。
