# 豆纸铺 · 技术文档（原理与实现）

> 适用版本：第三轮迭代完成后的代码（安装向导 / 房间密码与成员管理 / 离开弹窗与冻结 / 步骤面板撤销 / 8 种豆子样式 / 高精度图片转图纸 / 好友·通知·私聊·分享 / 头像即时刷新 / 后台概览布局）。
> 面向读者：接手维护、二次开发与排障的工程师。配合 `docs/HANDOVER.md`（交接手册）阅读。

---

## 1. 项目概览

豆纸铺（Pindou Paper）是一个手绘卡片风格的在线拼豆（perler beads）网站：

- 上传照片自动生成带色号的拼豆图纸（尺寸、清晰度、颜色数、感知色差、抖动、去背景可调），可导出 PNG / `.pindou.json`；
- 支持多人实时协作的「画室」：共同涂改、在线成员、光标、聊天、房间密码、成员管理、离开提醒与冻结；
- 图纸可保存到个人「豆仓」、发布到「创作广场」、被点赞 / 复刻 / 互动；
- 站内社交：按唯一 ID 搜人加好友、好友申请与通知、一对一私聊、分享豆仓 / 图纸卡片，带微信式「你们已经成功添加为好友」系统气泡；
- 完整的「管理员后台」：概览、用户与存储、图纸、存储空间、站点设置、操作日志；
- 完整的「外观个性化」：10 套配色、底纹、自定义主色 / 纸色、夜间模式、图片头像。

**硬约束（贯穿全部代码）**

| 约束 | 落地方式 |
| --- | --- |
| 不使用 Node.js / 框架 / Composer | 后端为原生 PHP 8.2 + SQLite(PDO) + GD；前端为原生 HTML / CSS / ES Modules，无构建步骤 |
| 所有运行产物不写 C 盘 / 系统盘 | `php.ini` 的 `sys_temp_dir`、`upload_tmp_dir`、`session.save_path` 在启动脚本里统一重定向到 `D:\Pdou\storage\*`；数据库、日志、上传、封面、头像都在 `storage` 内 |
| 首次初始化可控 | 全新库不自动灌种子数据，必须先走 `/install` 安装向导；完成标志是 `storage/installed.lock` |
| 单一数据权威 | 所有图纸改动、聊天先落 SQLite（REST），WebSocket 仅做低延迟广播；实时服务不可用时自动降级为 1.4 秒轮询 |

---

## 2. 运行架构

### 2.1 进程模型

| 进程 | 启动方式 | 默认地址 | 职责 |
| --- | --- | --- | --- |
| Web（PHP 内置服务器） | `bin/start-web.bat` → `-S 127.0.0.1:8188 -t public public/router.php` | `http://127.0.0.1:8188` | 提供 SPA 静态文件、`/api/*` REST 接口、`/media/*` 图片流 |
| 实时协作（纯 PHP CLI 常驻） | `bin/start-collab.bat` → `php bin/collab-server.php` | `ws://127.0.0.1:8081/ws` | 维护 WebSocket 连接、房间在线成员、转发光标 / 操作 / 聊天 / meta 事件 |
| 数据库 | 文件式 SQLite（WAL 模式，`busy_timeout=6000`、`foreign_keys=ON`） | `storage/pindou.sqlite` | 唯一权威数据源 |

两个进程彼此独立：`bin/start.bat` 一次拉起两者并打开浏览器；`bin/stop.bat` 按命令行特征结束它们。

> **重启示警**：Web 内置服务器每个请求都会重新加载 PHP 文件，改 PHP 代码不用重启 Web；但 `collab-server.php` 是常驻进程，改动后必须重启实时服务才会生效（本次收尾已重启正式 8081）。

### 2.2 请求链路

```
浏览器
 ├─ GET /pattern/12 等页面地址 ──▶ router.php：非 /api、非 /media、无同名静态文件 ─▶ index.html（SPA 外壳）
 │                                     └─ assets/js/app.js 读 location.pathname 渲染对应页面
 ├─ GET /api/... ──▶ router.php ─▶ public/api.php ─▶ Pindou\Api::handle()
 │      ├─ 读取 Settings::applyToConfig()（把数据库里的上传上限/尺寸/配额写回 App::config）
 │      ├─ 未安装闸门：只放行 /api/config、/api/health、/api/install/*，其余 503 {code:'not_installed'}
 │      ├─ 写请求来源校验（Api::assertSameOrigin）：无 X-Pindou-Api: 1 且非同一来源 → 403 csrf_check / bad_origin
 │      └─ dispatch(method, path, input) ─▶ 各 Service（RateLimiter 限流、封禁校验）─▶ SQLite；需要广播时调用 Realtime::publish()
 ├─ GET /media/cover/{name}.png ─▶ CoverService::serve()
 ├─ GET /media/avatar/{uid}/{token}.png ─▶ AvatarService::serve()
 └─ WebSocket ws://127.0.0.1:8081/ws ─▶ collab-server.php
        └─ PHP 侧通过本机 TCP 发 POST /publish（带 X-Pindou-Secret: HMAC-SHA256("publish", secret)）让它向房间广播
```

- **路由（`public/router.php`）**：`/api/*` → `public/api.php`；`/media/cover/([a-f0-9]{16,64}).png` → `CoverService::serve`；`/media/avatar/(\d+)/([a-f0-9]{16}).png` → `AvatarService::serve`；存在的静态文件 `return false` 交给内置服务器；不存在的静态资源（`.js/.css/.png/...` 后缀）直接 404 文本，避免回落成 HTML 造成 MIME 错误；其余路径返回 `index.html`。
- **自动加载**：`bootstrap.php` 注册 `Pindou\` 命名空间并从 `config.php` 取配置调用 `App::boot()`（创建 storage 子目录）。核心类命名为 `Pindou\{Class}` 即自动加载。
- **输出**：`Http::json()` 统一输出 JSON；`Http::fail($msg, $code, $extra)` 抛异常并带 HTTP 状态与额外字段（如 `code`），前端 `api.js` 把它包装成 `err.status / err.code / err.message`。

### 2.3 前端单页路由

`public/assets/js/app.js` 拦截站内 `<a>` 点击（`shouldHandleLink`）与 `popstate`，调用 `render(target)`。每次导航创建全新的 `.route-view` 容器（旧页面的异步任务只会写进已脱离文档的旧容器，避免串页）。路由表：

| 路径 | 渲染模块 | 说明 |
| --- | --- | --- |
| `/install` | `install.js` | 安装向导；`state.config.installed === false` 时无论访问哪都被强制改写到 `/install` |
| `/` | `home.js` | 首页落地页 |
| `/create` | `create.js` | 照片变图纸 |
| `/explore` | `explore.js` | 创作广场（搜索、标签、排序、分页） |
| `/pattern/:id` | `explore.js` | 图纸详情（含点赞、复刻、好友操作、主人分享给好友） |
| `/studio` | `studio.js` | 我的豆仓（资料卡、存储用量、图纸列表、头像上传、外观） |
| `/studio/:id` | `editor.js` | 画室编辑器（核心） |
| `/friends` | `social.js` | 好友与申请（按唯一 ID 搜人并申请） |
| `/messages` | `social.js` | 私聊（会话列表 + 聊天窗，可分享豆仓 / 图纸） |
| `/u/:id` | `social.js` | 用户主页（关系操作、公开图纸） |
| `/admin` | `admin.js` | 管理员后台（8 个页签：概览 / 用户 / 封禁列表 / 图纸 / 发布管理 / 存储 / 站点设置 / 日志） |

**导航守卫**：`render()` 在真正切换页面前会 `await window.__pindouNavGuard(target)`。返回 `false` 时放弃本次导航；若 `push === false`（浏览器前进后退触发的渲染）还会 `history.pushState` 把地址栏恢复原样。画室主人离开时的「离开提醒弹窗」就是通过这个钩子实现的。

**全局事件（`window` 上的 CustomEvent）**

| 事件 | 触发 | 监听方 |
| --- | --- | --- |
| `pindou:auth` | 登录 / 退出 / 资料变化（`state.emitAuth`） | `ui.js` 重绘顶栏、`app.js` 同步外观 |
| `pindou:profile` | 头像上传 / 移除成功（`studio.js`） | `ui.js` 仅重绘顶栏（不打断当前页面或弹窗） |
| `pindou:open-theme` | 顶栏或豆仓的「外观与配色」按钮 | `app.js` 打开主题弹窗 |
| `pindou:social` | 社交角标刷新（`state.refreshSocial`） | `ui.js` 更新好友 / 私聊 / 通知角标 |

---

## 3. 目录与模块职责

```
D:\Pdou
├─ config.php                  全局配置（storage 可被 PINDOU_STORAGE 覆盖；端口/主机支持 env）
├─ bootstrap.php               PSR-4 风格自动加载 + App::boot()
├─ start.bat / stop.bat        一键启停 Web + 实时协作
├─ bin\
│  ├─ start-web.bat            启动 Web（把临时目录、session 全部重定向到 storage）
│  ├─ start-collab.bat         启动实时协作服务
│  └─ collab-server.php        纯 PHP WebSocket 服务（GET /ws 升级、POST /publish 内部推送）
├─ public\
│  ├─ index.html               单页外壳（引入 styles/theme/social/admin/enhance 五份 CSS 与 app.js）
│  ├─ router.php               前端控制器（API、媒体、静态文件、SPA 回落）
│  ├─ api.php                  只 require bootstrap.php 并调用 Api::handle()
│  └─ assets\
│     ├─ fonts\                手写体字体（文楷）
│     ├─ css\styles.css        全站主样式 + 设计变量（:root 与 html[data-dark='1']）
│     ├─ css\theme.css         个性化主题（配色、底纹、夜间）
│     ├─ css\social.css        安装向导、好友/私聊/主页、画室弹窗（房间锁、步骤、样式、成员管理）
│     ├─ css\admin.css         管理员后台
│     ├─ css\enhance.css       增量层：移动端适配、公告条/公告列表、后台封禁/公告、离开弹窗、封禁列表、强制阅读弹窗、好友页新版式、豆仓协作徽标三态（第五轮）、一键填满弹窗/作弊徽标/闪卡导出（第六轮）、路由入场与全站过渡动画（第七轮）
│     └─ js\
│        ├─ api.js             统一 fetch 封装（同源 Cookie、JSON、自动携带 X-Pindou-Api 头）
│        ├─ state.js           全局状态（config/user/palette/social/announcements）与事件派发
│        ├─ app.js             路由、导航守卫、启动、路由入场过渡（MutationObserver → `.route-view.is-ready`）
│        ├─ ui.js              顶栏、公告条与公告列表弹窗、角标、通知面板、模态框、图标、去重 toast、头像工具
│        ├─ home.js / explore.js / studio.js / create.js
│        ├─ editor.js          画室编辑器（本轮改动最多，约 3000 行）
│        ├─ collab.js          实时协作客户端（WS + 轮询降级，轮询携带 notice）
│        ├─ pixel.js           图像算法：照片转图纸、8 种豆子样式、PNG / JSON 导出与导入
│        ├─ card.js            全息拼豆闪卡导出（第七轮重做）：自包含 HTML 立体卡砖（拖动旋转 / 轻点翻面 / 虹彩流光）+ 1080×1512 PNG 全息卡面（不印任何成就标记）
│        ├─ share.js           分享与邀请弹窗（含房间密码设置）
│        ├─ install.js         安装向导页面
│        ├─ social.js          好友（新版三卡布局）/ 私聊 / 用户主页 / 添加好友弹窗
│        ├─ theme.js           外观与配色弹窗
│        └─ admin.js           管理员后台（封禁/解封、封禁列表、发布管理）
├─ src\
│  ├─ App.php                  配置读取、密钥、安装锁、用户目录、wsUrl 推导
│  ├─ Db.php                   PDO 单例、建表与增量迁移、安装锁写入
│  ├─ Http.php                 请求体解析、参数清洗、JSON 输出与失败退出
│  ├─ Auth.php                 会话 Cookie、注册/登录/改密/资料/外观、avatarUrl、封禁校验与到期解封
│  ├─ Settings.php             站点设置读写并同步到运行配置
│  ├─ InstallService.php       安装向导：环境检查、创建管理员、写锁
│  ├─ PatternService.php       图纸 CRUD / 权限 / 房间密码与冻结 / 主人离开与返回 / 实时票据 / 增量 ops / 聊天 / 配额
│  ├─ RoomService.php          画室成员管理：禁言、按时长/永久请出、封禁列表、解除封禁、成员标识 actorKey
│  ├─ RateLimiter.php          本轮新增：固定窗口计数限流（hit / guard / clear / waitText）
│  ├─ NoticeService.php        本轮新增：站点公告 CRUD、语气归一化、公开列表与后台列表
│  ├─ SocialService.php        好友关系、用户搜索、通知、私聊、分享卡片
│  ├─ CoverService.php         封面 PNG 生成（按图纸当前样式）与输出
│  ├─ AvatarService.php        头像 256×256 裁切与输出
│  ├─ UploadService.php        参考原图上传与隔离
│  ├─ Palette.php / PixelGrid.php / Realtime.php / Audit.php / Seed.php
│  └─ Admin.php                后台接口（overview/users/bans/patterns/storage/maintenance/logs/settings/announcements）
├─ docs\TECHNICAL.md / HANDOVER.md
├─ README.md
└─ storage\                    运行数据（不纳入版本管理）
   ├─ pindou.sqlite(+wal/shm) / secret.key / installed.lock
   ├─ users\{id}\covers|uploads|avatars
   ├─ sessions\ logs\ tmp\ users\
```

---

## 4. 数据层

### 4.1 表结构

`Db::migrate()` 在每次建立连接时执行（`pdo()` 单例，一次请求只跑一次）：先 `CREATE TABLE IF NOT EXISTS`，再用 `ensureColumn()` 做增量加列，最后处理安装锁逻辑。

| 表 | 关键字段 | 说明 |
| --- | --- | --- |
| `users` | `id, username UNIQUE, display_name, password_hash, avatar_color, avatar_emoji, avatar_image, bio, quota_bytes, role, status, theme_json, created_at, last_login_at` + 本轮新增 `ban_reason, banned_until` | `role`: user / admin；`status`: active / disabled / banned；`banned_until` 0 表示非封禁或永久（`status='banned'` 且 `banned_until=0` 为永久），>0 为到期时间戳，到期后 `Auth::releaseExpiredBans()` 自动恢复 active；`ban_reason` ≤80 字 |
| `sessions` | `token PK, user_id, created_at, expires_at` | token 为 64 位十六进制随机串，Cookie 名 `pindou_session`，30 天有效 |
| `patterns` | `id, user_id, title, description, tags, width, height, cells(LONGTEXT JSON 数组，-1 表示空), visibility(private/public), collab_enabled, collab_token, cover_name, revision, likes, views, forks, beads, colors_count, source_upload_id, fork_of, created_at, updated_at, published_at` + 既有新增 `cell_style, room_password_hash, collab_frozen` + 此前新增 `owner_away, owner_away_at, auto_filled, auto_fill_at` + 第十轮新增 `progress, progress_rev` | `collab_token` 是协作邀请令牌；`revision` 是 op 增量版本号；`owner_away=1` 表示主人暂离（不退出界面、人走开了），`owner_away_at` 为暂离时间；`collab_frozen=1` 表示画室被冻结；**`auto_filled=1` 表示使用过「一键填满」，是永久性的作弊补全标记（创建新图纸不设置，复制 / 复刻通过 `inheritCheatFlag()` 继承），`auto_fill_at` 记录首次启用时间（`COALESCE` 保留首次）**；**`progress` 是云拼豆填色进度（base64 位图，每格 1 bit：1=已填色/已拼成豆子，0=仍显示半透明图纸引导层；长度 `ceil(W*H/8)` 字节；默认 `''`），`progress_rev` 每次进度写入 +1（与 `revision` 独立，避免填色触发封面重算与设计 ops 轮询）** |
| `pattern_ops` | `id, pattern_id, revision, op_id, actor_id, actor_name, actor_color, client_id, ops_json, created_at`；`UNIQUE(pattern_id, op_id)` | 每次保存一条，`ops_json` 为 `[[idx, color], ...]`；每个图纸保留最近 `OPS_KEEP=500` 条 |
| `pattern_likes` | `pattern_id, user_id, created_at` PK(pattern_id,user_id) | 点赞去重 |
| `collab_messages` | `id, pattern_id, user_id, sender_name, sender_color, body, kind(user/system), client_id, created_at` + 本轮新增 `sender_avatar` | 每个图纸保留最近 `MESSAGES_KEEP=200` 条 |
| `uploads` | 参考原图记录 | 原图存 `storage/users/{用户名}_{id}_{注册时间}/uploads`（见 12.3.1 存储目录规范） |
| `settings` | `key PK, value, updated_at` | 站点设置键：site_name / site_tagline / announcement / registration_open / quota_mb / max_upload_mb / max_dimension / min_dimension |
| `audit_logs` | `id, user_id, actor_name, action, target_type, target_id, detail, ip, created_at` | 操作日志 |
| `friendships`（新） | `id, requester_id, addressee_id, status(pending/accepted), message, created_at, updated_at`；`UNIQUE(requester_id, addressee_id)` | 好友关系；实际查询按「双向 accepted」判定 |
| `direct_messages`（新） | `id, from_id, to_id, body, kind(text/system/share_pattern/share_warehouse), meta_json, read_at, created_at` | 私聊消息与分享卡片；`system` 类型用作加入气泡 |
| `notifications`（新） | `id, user_id, type(friend_request/friend_accept/dm), actor_id, payload_json, read_at, created_at` | 站内通知；私聊未读合并为一条最新 `dm` 通知 |
| `room_controls` | `pattern_id, actor_key, muted, banned_until, updated_at` PK(pattern_id, actor_key) + 本轮新增 `actor_name, reason` | 画室成员控制（禁言 / 封禁到期时间，`banned_until=0` 未封禁，`-1` 永久封禁，>0 为到期时间戳）；`actor_name` 记录执行请出的主人昵称，`reason` 记录请出原因 |
| `announcements`（新） | `id, title, body, tone(info/good/warn/urgent), pinned, active, created_by, created_at, updated_at` | 站点公告；`NoticeService::publicList()` 取 `active=1` 且 `pinned DESC, id DESC` 最多 5 条 |
| `room_notices`（新） | `id, pattern_id, kind(owner_away/owner_leave), title, body, actor_name, created_at` | 画室「强制阅读弹窗」公告：主人离开时 `notify=popup` 写入，前端 `showRoomNotice()` 强制弹窗并按 sessionStorage `pindou_room_notice_{patternId}` 去重；`PatternService::latestNotice()` 返回 24 小时内最新一条 |
| `room_presence`（新） | `pattern_id, client_id, actor_key, user_id, last_seen` PK(`pattern_id, client_id`)，索引 `idx_room_presence_seen(pattern_id, last_seen)` | 画室在线心跳（第五轮）：`POST /api/patterns/{id}/presence` 写入 / 刷新 `last_seen`，`presence-leave` 删除；`PRESENCE_TTL=35` 秒内视为在线，用于豆仓「正在多人协作」徽标与 `/api/patterns/live` |
| `rate_limits`（新） | `bucket PK, count, reset_at` | `RateLimiter` 固定窗口计数（见第 6 节），key 会清洗为 `[A-Za-z0-9:_.-]` 并截断 140 字符 |

### 4.2 迁移与安装锁策略

- **新增列**（`ensureColumn`，仅当列不存在时 `ALTER TABLE ADD COLUMN`）：`users.role/status/avatar_image/theme_json/last_login_at/ban_reason/banned_until`、`patterns.cell_style('bead')/room_password_hash('')/collab_frozen(0)/owner_away(0)/owner_away_at(0)/auto_filled(0)/auto_fill_at(0)/progress('')/progress_rev(0)`、`collab_messages.sender_avatar('')`、`room_controls.actor_name('')/reason('')`。老数据库升级后零手工操作；`auto_filled/auto_fill_at` 默认 0，旧图纸一律视为未作弊的纯手工图纸；`progress` 默认空串（0 字节位图=全部待填色，旧图纸打开即呈半透明图纸引导层），`progress_rev` 是进度版本号（只在填色进度变化时递增，与设计 `revision` 解耦）。
- **安装锁**：`storage/installed.lock`（JSON：`installed_at / admin / php`）。
  - 无锁且 `users > 0` → 老站点，自动补写锁（并确保至少一位管理员，把 `demo` 或最早用户提为 admin）；
  - 无锁且 `users = 0` → 全新站点，**不**灌演示数据，`Db::migrate()` 提前返回，等待安装向导；
  - 有锁但 `users = 0` → 数据被清空，自动 `Seed::run()` 补回演示数据，避免空壳；
  - 有锁且有用户但无管理员 → 自动提升一位管理员。
- 新表与索引全部 `IF NOT EXISTS`，对老库幂等。

---

## 5. 安装向导

**目标**：全新部署第一次打开站点时，由向导检查环境、设置站点信息、创建管理员（可选灌演示数据），避免把默认账号密码带进正式环境。

- **入口闸门**：`Api::handle()` 开头 `App::isInstalled()`；未安装时仅放行 `/api/config`、`/api/health`、`/api/install/*`，其余接口一律 `503 {code:'not_installed'}`。`/api/config` 返回 `installed:false` 与各项限额。
- **前端**：`app.js` 发现 `state.config.installed === false` 时把任意路径改写到 `/install` 并渲染 `install.js`；已安装后访问 `/install` 由 `install.js` 调 `GET /api/install/status` 得到 `installed:true` 并展示「已安装」状态页。
- **`GET /api/install/status`（`InstallService::status`）**：逐项检查并返回明细：`php >= 8.0`、`pdo_sqlite`、`gd`、`mbstring`、`storage` 可写、`users_dir` 可写；`ready` 为全部通过；`defaults` 带默认站点名与标语。
- **`POST /api/install/run`（`InstallService::run`）**：
  1. 已安装 → `403 already_installed`；环境未就绪 → `422 env_not_ready`；
  2. 校验站点名（1–20 字）、标语（≤60 字）、管理员用户名（`^[a-z0-9_]{3,20}$`）、显示名（≤16 字，默认同用户名）、密码（6–72 位）；若勾选演示数据，管理员用户名不得与 `demo/xiaoman/ali/lulu` 重名；
  3. 可选 `Seed::run($pdo)` 写入演示数据；再次检查用户名占用；
  4. 插入 `role='admin'` 用户 → `Settings::save()` 写站点名、标语、注册开关 → `Db::writeInstallLock($pdo, $username)` → `Auth::issueSession($adminId)` 直接登录 → `Audit::log('install', ...)`；
  5. 返回 `{ok, user, redirect:'/admin'}`。
- **锁文件写入**：`Db::writeInstallLock()` 以 JSON 写 `storage/installed.lock`（含安装时间、管理员名、PHP 版本）。

---

## 6. 认证、会话与账号安全

- **会话**：登录/注册成功后 `Auth::issueSession()` 生成 32 字节随机 token（64 位十六进制），存 `sessions` 表，`setcookie('pindou_session', token, ...)`（HttpOnly / SameSite=Lax / 30 天）。`Auth::current()` 每次请求按 token 查 `sessions JOIN users`，要求未过期且 `status='active'`（停用账号即使持有旧 Cookie 立即失效）。
- **密码**：`password_hash(..., PASSWORD_DEFAULT)`，校验用 `password_verify`。改密后 `DELETE FROM sessions WHERE user_id = ? AND token <> ?`，踢出其它设备。
- **角色**：`Auth::requireUser()` 401；`Auth::requireAdmin()` 要求 `role='admin' && status='active'`，后台所有 `/api/admin/*` 在 `Admin::handle()` 内再次校验（前端隐藏入口不能替代后端校验）。
- **头像地址**：`Auth::avatarUrl($user)` 仅在 `avatar_image` 符合 `/^[a-f0-9]{16}$/` 时返回 `/media/avatar/{id}/{token}.png`。
- **会话与状态**：`Auth::current()` 对 `banned` 用户若 `banned_until > 0` 且已过期，先自动恢复为 `active` 并清空 `ban_reason/banned_until`（`Auth::releaseExpiredBans(?userId)` 亦在后台入口调用），只放行 `status='active'`；`Auth::login()` 对 `banned` 返回 `403 {code:'banned', reason, banned_until}`（`banned_until=0` 为永久），对 `disabled` 返回 `403 disabled`；封禁时后台同时 `DELETE FROM sessions WHERE user_id = ?` 立即踢出全部设备。
- **请求来源校验（CSRF 防护）**：`Api::assertSameOrigin()` 在每个写请求（非 GET/HEAD/OPTIONS）进入业务前执行——请求带 `X-Pindou-Api: 1` 头则放行（前端 `api.js` 与 `editor.js` 的离页补交 `fetch` 自动携带；跨站页面无法在无预检的情况下伪造该自定义头）；否则要求 `Origin` 与当前 `Host` 同源；既无自定义头又无 `Origin` 时，仅当 `Sec-Fetch-Site` 为 `same-origin`/`none` 才放行，否则 `403 {code:'csrf_check'}`；`Origin` 跨域返回 `403 {code:'bad_origin'}`。`navigator.sendBeacon` 无法设置自定义头，作为页面卸载兜底依赖浏览器自动发送的 `Sec-Fetch-Site: same-origin`。
- **接口限流（`RateLimiter`，`rate_limits(bucket, count, reset_at)` 固定窗口）**：
  - `hit($key, $limit, $window, $message)`：窗口内计数 +1，超过 `$limit` 即返回 `429 {code:'rate_limited', retry_after}` 并带 `Retry-After`，约 1/250 概率顺带清理过期桶；限流自身异常时放行不阻断业务。
  - `guard($key, ...)`：只查不计数（登录 / 房间解锁先判断是否已锁定）；`clear($key)` 成功后清零（登录成功清除账号失败计数）。
  - 当前策略：注册 `reg:ip:{ip}` 6 次/3600s（进入注册流程即计数）；登录失败按「IP + 账号」`login:acct:{ip}:{username}` 6 次/600s（超限后该账号在该 IP 下暂时锁定，正确密码也先返回 429 并提示等待），同 IP 累计失败 `login:ip:{ip}` 30 次/600s，登录成功 `clear` 账号桶；画室批量提交 `ops:{ip}` 600 次/60s；聊天 `chat:u{userId}`（匿名 `chat:ip{ip}`）45 条/60s。登录失败与锁定仅对密码错误计数，已封禁 / 停用提示不计入。
- **参数清洗与输出**：`Http::str()` 统一转字符串并去控制字符；标题、简介、聊天、昵称、公告均 `strip_tags` + 长度截断；所有 SQL 使用预处理绑定；后台 `ban` 原因 ≤80 字、`days` 仅允许 `0/1/3/7/30/90`（0 为永久）；公告语气白名单 `info/good/warn/urgent`。
- **审计**：`Audit::log($action, $targetType, $targetId, $detail, $actorId, $actorName)` 记录安装、注册、登录、登录失败、改密、头像、房间操作、公告与全部后台操作。

---

## 7. 图纸生成与图像算法（`pixel.js` + `CoverService.php`）

### 7.1 高精度「照片 → 图纸」流程（`photoToPattern`）

旧实现按最近邻抽样，大图生成小尺寸（例如 1080×680 → 58×37 或 87×55）时会丢线、发糊。本轮改为**先高精度降采样、再逐格面积平均**，随后才做调色与抖动：

1. **居中裁切**：按目标宽高比取原图最大内接区域（`scale = max(w/iw, h/ih)`，居中裁切）。
2. **高精度缩放**：先算放大系数：普通档 `K = clamp(ceil(720 / max(w, h)), 2, 10)`；PRO 档（`clarity >= 3`）提高采样精度为 `K = clamp(ceil(1600 / max(w, h)), 2, 12)`（例如 PRO 232×146 时 K=7，每格取 49 个采样点）。把裁切后的区域以 `imageSmoothingQuality='high'` 绘到 `(w·K) × (h·K)` 的工作 canvas（底色先填白）。每一格正好对应 `K × K` 个工作像素。
3. **面积平均**：每格取 `K×K` 像素的 R/G/B 均值作为该格颜色。因为工作画布长边约 720 像素起（例如 87 格时 K=9，工作画布 783 像素；116 格时工作画布 928 像素），细节保留远好于单点抽样。
   - 在创建页侧的预览端，也按 `cellSize = clamp(floor(1200 / maxDim), 4, 30)` 渲染，保证画布分辨率足够，视觉不再被压扁发糊。
4. **颜色调整**：亮度（×1.5）、对比度（`cf = 259(c+255)/(255(259-c))`，c 为 ×1.7 后的值）、饱和度（线性围绕亮度）在逐格均值上计算。
5. **去背景（可选）**：从四边取平均色作背景色，`tol = tolerance × 2.6`，从边缘做 BFS 洪泛，与背景色距离 ≤ 容差的格子标记为 `removed`，最终输出 `-1`（空豆格）。
6. **清晰度四档**：`clarity` 0 / 1 / 2 / 3 的锐化系数分别为 `-0.25 / 0.55 / 1.15 / 0.38`，用 3×3 加权均值（中心权重 4、十字 2、对角 1）做反锐化；跳过 `removed` 格。
   - **3 档「极致清晰 PRO」不是单纯锐化**：`create.js` 的 `effDims()` 在此档自动把目标尺寸放大到约 2 倍（`k = clamp(2, PRO_MAX_DIM(256) / max(w0, h0))`，长边不超过 256 格，例如 116×73 → 232×146、豆子约 4 倍）；`photoToPattern` 收到 2× 尺寸后按 PRO 采样率（K 基准 1600）做超采样，只保留 `sharp = 0.38` 的极轻保边锐化（避免把线条勾成生硬轮廓）。`PatternService::create()` 的尺寸上限改为 `max(站点 max_dimension, PRO_MAX_DIMENSION=256)`，所以普通站点（默认 128）也能保存 PRO 大图；DATABASE 仍由 `beads/colors_count` 统计。
   - 切换到 3 档前 `create.js` 先弹 `confirmDialog` 警告（说明格数约 2 倍、豆子约 4 倍、最多 256 格长边、预览/保存/拼豆更耗时、低配设备可能卡，确认后才切到 PRO 预览，取消保持原档位）；选中后预览角标 `清晰度 · 极致清晰 PRO`、尺寸/颗数/小板/用色清单都按 PRO 尺寸（`result.w/h`）刷新；切回其它档位会完全恢复原尺寸与预览。
7. **限色（`limitColors`）**：先就近匹配统计整图高频色，保留前 N 种作为候选集。可选 **CIELAB 感知色差**（`rgbToLab` + `perceptual` 开关）或加权 RGB 距离匹配到 272 色色板。
8. **抖动（可选）**：Floyd–Steinberg 误差扩散（蛇形扫描，误差只扩散到未移除格）。
9. 返回 `cells`（`Int16Array`，色板索引或 `-1`）与尺寸。

**已知差异（交接注意）**：新实现把透明像素绘到白色底上（白底合成），不再保留旧版 `alpha < 24` 跳过逻辑；透明 PNG 的去背效果尚未专项验证（见 `HANDOVER.md`）。

### 7.2 尺寸推荐（`create.js`）

`loadPhoto()` 上传后按原图长边推荐尺寸：长边 ≥1600 → 116 格；≥900 → 87 格；否则 58 格（其余预设 29/48/58/87/自定义仍可选，上限由站点设置 `max_dimension` 决定）。`effDims()` 仅在 `clarity === 3`（极致清晰 PRO）时把目标尺寸放大到约 2 倍且长边不超过 `PRO_MAX_DIM = 256`（取整后若超过 256 则逐步减较长边），其它档位原样返回；PRO 结果保存时也用放大后的 `width/height`。创建页预览 `renderPatternArt(canvas, {...}, {style: st.style, ...})` 实时套用所选豆子样式，样式 chips 下方的小缩略画布用 3×3 索引示意绘制。

### 7.3 8 种豆子样式（`CELL_STYLES` in `pixel.js`）

| key | 名称 | 特点 |
| --- | --- | --- |
| `bead` | 经典拼豆 | 圆角豆子 + 穿线孔 + 高光（默认） |
| `flat` | 平整豆片 | 圆角方块、无孔、轻微内阴影 |
| `dot` | 小圆点 | 实心小圆点，留白多 |
| `ring` | 圆环 | 空心圆环 |
| `square` | 方块 | 直角方块 |
| `diamond` | 菱形 | 旋转 45° 方块 |
| `hex` | 六边形 | 正六边形 |
| `cross` | 十字 | 十字形（像素/绣感） |

- 后端 `PatternService::STYLES` 与 `normalizeStyle()` 做白名单校验（非法值回退 `bead`），存于 `patterns.cell_style`。
- 创建页（生成前）可选样式；**生成保存后**在画室侧栏「样式」按钮可随时切换（`PATCH /api/patterns/{id}` 传 `cell_style`）。样式变化时：
  - `updateMeta()` 重新生成封面 PNG 并更新 `updated_at`（封面本身是服务端 GD 画的手绘卡片，当前固定为豆子串珠画法，**不随 8 种样式改变外观**；8 种样式的完整渲染在浏览器画布与导出的 PNG 里）；
  - 推送 `meta {title, cell_style}` 给房间内所有人（`applyMeta` 重绘画布）；
  - 图纸 `summary()` 中的封面地址带 `?v=revision-updated_at`，标题/样式/内容变化后 URL 变化，避免浏览器拿旧缓存。
- **封面生成口径差异**：列表/广场/分享卡片里的封面是 `CoverService::generate()` 用 GD 手绘的卡片（固定豆子串珠画法，不读 `cell_style`）；画室、创建页预览与导出 PNG 才按 `cell_style` 用 `pixel.js` 绘制 8 种样式。这是有意取舍（GD 性能 + 视觉统一），已在交接文档「已知限制」注明。
- 小格子渲染保真（第五轮）：在 `bead` 样式下，`cell < 9.5px`（PRO 大图纸的创建页预览 `cellSize=5`、232 格导出 `cellSize=9` 等）直接以豆子本色画满圆（≥7px 时叠一个 0.16 透明度的极小高光点），不再画 `shadeHex(hex,-0.3)` 的粗描边与穿线孔——此前 5px 格子里描边面积占 66%，整张图会被压暗约 20% 发灰，看起来不像原图。`>= 9.5px` 仍保留完整豆子造型（底圈半径改为 `r - max(1, cell*0.06)`，色面更大）。`cell < 4.5px` 仍旧是纯色方块。
- 导出/导入：`exportPatternPng` 与 `exportPatternJson` 均带样式；`parsePatternFile()` 解析 `.pindou.json` 时识别 `cell_style`。
- 画室迁移互通：`applyMeta` 处理 `cell_style`，`openStylePicker()` 弹窗内 8 个选项带小预览 canvas。

### 7.4 封面缓存与版本化

- 封面文件：`storage/users/{用户名}_{uid}_{注册时间}/covers/{name}.png`（`App::userDir($uid, 'covers')` 解析，见 12.3.1）；对外 URL 统一为 `/media/cover/{cover_name}.png?v={revision}-{updated_at}`。
- 修改点：`PatternService::summary()`、`Admin`（概览/图纸列表）、`SocialService::share()` 全部带上该版本串；`CoverService::serve()` 设置缓存头，参数变化即绕过旧缓存。
- `editor.js` 本地保存后也会把 `pattern.cover` 里的 `v=` 更新为最新 revision。

---

## 8. 画室编辑器与实时协作

### 8.1 本地状态与保存（`editor.js` + `PatternService::applyOps`）

- `cells`：本地权威的 `Int16Array(w*h)`（`-1` 为空）。涂改只改 `cells` 并把最终颜色写入 `pending: Map<idx, color>`（同一格多次修改合并为最新值）。
- `flush()`：去抖 500ms 后把 `pending` 拍成 `entries = [[idx, color], ...]`，POST `/api/patterns/{id}/ops`，带 `{ops, op_id, client_id, actor_name, actor_color, guest_id, actor_avatar?, token?, room_ticket?}`（`authBody()` 组装）。请求进行中 `saving` 互斥；成功后删除已确认的 pending 项，更新 `rev`、`beads`、`colors_count` 与封面版本；失败按 800ms 起、×1.6 递增至 6s 重试（401/403 走专门分支，见 8.5）。**第六轮起 `flush()` 按每批 ≤6000 条拆分提交**：`applyOps` 单请求硬上限 6000，而大图撤销「一键填满」可能有 8,400+ 格改动；`flush()` 用 `for (off = 0; off < entries.length; off += 6000)` 顺序提交（同一批重试沿用同一 `op_id`，绝对赋值幂等；业务 400/401/403/422 不重试），每批成功即从 `pending` 移除对应项并更新 `rev/beads/cover`，任一批失败保留剩余 pending 走外层重试。
- **服务端 `applyOps()` 事务**（`BEGIN IMMEDIATE`）：
  1. `access()` 校验身份（owner / guest / viewer），`can_edit=false` → 403 `readonly`；冻结且非主人 → 403 `frozen`；
  2. 参数校验：`ops` 1–6000 项、下标不越界、颜色为 `-1` 或合法色板索引；同一批里后写覆盖先写（以 `final[idx]` 去重）；
  3. `op_id` 幂等：若已存在直接返回 `{revision, duplicate:true}`；
  4. 更新 `patterns`：合并 cells、重算 `beads/colors_count`、`revision+1`、`updated_at`；插入 `pattern_ops` 行；裁剪超过 500 条的旧记录；
  5. 提交事务后重生成封面 `CoverService::generate()`，再 `Realtime::publish('pattern:'.$id, {type:'op', revision, opId, clientId, ops, actor, beads, colors_count, updated_at})`；
  6. 返回 `{revision, beads, colors_count, updated_at}`。
- **`getOps($id, $after)`**：`after=0` 返回全量 cells（`reset:true`）；`after >= revision` 返回空；否则取 `revision > after` 的 ops，如果首条不是 `after+1`（说明已被 500 条截断）则返回 `reset:true` 全量 cells，保证客户端最终一致。**第六轮：三个 return 分支都附带 `auto_filled(bool)` 与 `auto_fill_at(int)`**，让轮询降级的客户端也能感知作弊补全标记。
- **一键完成（`POST /api/patterns/{id}/auto-fill` → `PatternService::autoFill($patternId, $input)`；原名「一键填满」，第十三轮改为按图纸补全）**：
  - 权限与限流：`access()` 必须 `can_edit`；非主人先查 `RoomService::isBanned()` → 403 `kicked`，冻结期非主人 → 403 `frozen`；与 ops 共用 `RateLimiter::hit('ops:'.$ip, 600, 60)`。
  - 入参：不再需要 `mode` / `color`；只读 `client_id`（清洗为字母数字下划线短横），主人取登录用户昵称与头像色，访客取 `actor_name/actor_color/guest_id`。
  - 事务（`BEGIN IMMEDIATE`）：读最新 `cells`、`progress` 位图与 `bead_colors` 覆盖表；逐格统计图纸上有设计色（`cells[i] >= 0`）的格数 `$designCount`，其中进度位为 0 的加入 `$todo`。
    - `$designCount === 0`（空白画布）→ 422 `{code:'no_design'}`「空白画布没有图纸色块，没法一键完成；先画点东西或换一张有图纸的再试」。
    - `$todo` 为空（已全部完成）→ 422 `{code:'already_done'}`「图纸已经按图纸全部完成了，没有还需要填的格子」。
    - 其余：对 `$todo` 逐格 `setProgressBit($bytes, $i, true)` 并 `unset($overrides[$i])`（清掉压在这些格上的错色覆盖，补完即按图纸原本颜色显示成豆子）；**不改 `cells`**、不动已填格（包括放错颜色的豆子）、空白格不处理；`filled = count($todo)`。
  - 落库：`revision+1`、`progress_rev+1`，`UPDATE patterns SET revision=?, auto_filled=1, auto_fill_at = CASE WHEN auto_filled=1 THEN auto_fill_at ELSE ? END, progress=?, bead_colors=?, progress_rev=?, updated_at=? WHERE id=?`（**不写 cells / beads / colors_count**）；插入一条 `pattern_ops` 占位行（`ops_json='[]'`，保持 revision 连续）并裁剪超过 `OPS_KEEP=500` 的旧 op；提交事务。
  - 提交后：`CoverService::generate($updated)` 重生成封面；**首次**由未作弊变为作弊（`$wasAutoFilled === false`）时 `pushSystemMessage()` 写入系统聊天「{昵称} 用「一键完成」按图纸补全了 N 格，这张图纸被标记为作弊补全（纯手工成就已锁定）」；通过 `Realtime::publish('pattern:'.$id, [...])` 广播 `{type:'reset', revision, cells(全量), progress, progress_rev, progress_placed, bead_colors, clientId, auto_filled:true, auto_fill_at, filled, beads, colors_count, updated_at, actor:{name,color,role}}`。
  - 返回 `{filled, mode:'pattern', revision, beads, colors_count, auto_filled:true, auto_fill_at, progress, progress_rev, bead_colors, updated_at, cells(全量)}`。

  - **继承**：`duplicate()` 与 `fork()` 在创建副本后调用 `inheritCheatFlag($source, $new)`，若源图 `auto_filled=1` 则把副本更新为 `auto_filled=1, auto_fill_at=源首次时间` 并写回返回数组；新 `create()` 不设置该字段（默认 0）。
  - 标记没有清除接口：`applyOps`、撤销、`updateMeta`、`publish`、`setCollab` 都不修改 `auto_filled`；`summary()/detail()` 输出 `auto_filled(bool)` 与 `auto_fill_at(int)` 供前端各页面展示。
- **客户端应用远端 op**（`applyOpMessage`）：按 `opId` 去重，把 `ops` 写进 `cells` 并重绘、更新 stats；如果本地 `pending` 里还有同一格尚未保存，则以本地为准（避免自己刚涂的格子被别人的旧 op 覆盖）。
- **离页兜底**：`flushBeacon()` 在 `pagehide` 与 `visibilitychange→hidden` 时用 `fetch(..., {keepalive:true})`（不行再 `navigator.sendBeacon`）把 pending 发出去。
- **聊天**：`POST /patterns/{id}/chat` 先查 `banned`、`muted`（主人不受禁言），`strip_tags` 后 ≤300 字，落库后推 `{type:'chat', message}`；保留最近 200 条。

### 8.2 实时服务协议（`bin/collab-server.php`）

WebSocket 握手（`GET /ws`）后客户端发送：

| 客户端 → 服务端 | 说明 |
| --- | --- |
| `{type:'join', ticket}` | `ticket` 为 `POST /patterns/{id}/realtime-ticket` 返回的 HMAC 签名票据（有效期 `ws_ticket_ttl`=8h，负载含 `pid, uid, gid, name, color, avatar, actor_key, role, client_id, exp`）。校验失败回 `{type:'error', error:'ticket_invalid'}` |
| `{type:'cursor', x, y}` | 广播给同房间其他成员 |
| `{type:'ping'}` | 心跳（客户端 20s 一次） |
| `{type:'leave'}` / 断开 | 离开房间，更新在线列表 |

服务端 → 客户端：

| 消息 | 触发 |
| --- | --- |
| `{type:'joined', cid, clientId, users}` | join 成功，附当前在线列表 |
| `{type:'presence', users:[...]}` | 成员进出时 |
| `{type:'cursor', ...}` | 他人光标 |
| `{type:'op', ...}` | 图纸操作（来自 `/publish`） |
| `{type:'chat', message}` | 新聊天 / 系统消息 |
| `{type:'meta', ...}` | 房间元信息（`collab_enabled`、`collab_frozen`、`title/cell_style`、`has_password`、`room_mute`、`room_kick`） |
| `{type:'reset', ...}` | 一键完成后的全量画面重置（第六轮起；第十三轮改为按图纸补全）：`{type:'reset', revision, cells, progress, progress_rev, progress_placed, bead_colors, clientId, auto_filled:true, auto_fill_at, filled, beads, colors_count, updated_at, actor:{name,color,role}}`，由 `PatternService::autoFill()` 经 `Realtime::publish` 广播给房间里的所有客户端（含发起者） |

- `presenceList()` 每位成员输出：`cid, clientId, name, color, role, avatar_url, actor_key, muted, cursor`。
- HTTP 进程 → 实时服务：`Realtime::publish($room, $event)` 直接 TCP 连 `ws_host:ws_port` 发 `POST /publish`，请求头带 `X-Pindou-Secret: hash_hmac('sha256','publish',App::secret())`；body `{room:'pattern:{id}', event}`。实时服务挂了 `publish` 静默返回 false，不影响 REST 成功。
- 服务端 fail 后无需客户端干预：`collab.js` 的 `ws.onclose` 会进入轮询并指数退避重连（2s 起，最大 8s）。

### 8.3 客户端 `collab.js`

- `prepare()`：向 `/realtime-ticket` 发 `{client_id, guest_name, guest_id, actor_color, actor_avatar, token?, room_ticket?}`，把返回的 `name/color/role/avatar/actor_key/guest_id` 写回 `identity` 并回调 `onIdentity`。`actor_avatar` 只接受登录用户的 `/media/avatar/...` 路径，访客头像由 `PatternService::cleanAvatar()` 白名单过滤。
- `connect()`：打开 WS，`onopen` 发 `join`；`onmessage` 分发到 `onPresence / onCursor / onOp / onMessage / onMeta`。**`reset` 消息（第六轮）同时触发 `onReset(msg.cells, msg.revision)` 与 `onMeta(msg)`**（`editor.js` 中 `onReset → applyReset()` 重绘全量画面并应用附带的 `progress / bead_colors`，`onMeta → applyMeta()` 处理 `auto_filled/auto_fill_at/beads/colors_count/updated_at`，其他成员还会看到「XX 用『一键完成』按图纸补全了 N 格…」的活动气泡与 toast；发起者自己通过 `clientId` 判断不重复提示）。
- WS 不可用或断开：`enterPolling()` 立刻切到 1.4 秒轮询：`GET /patterns/{id}/ops?after=rev`（带 `token`、`room_ticket`）与 `GET /patterns/{id}/messages?after=lastMsgId`，把结果交给同一组回调；WS 恢复后 `startPolling` 停止。**第六轮：轮询拿到 `/ops` 后若带 `auto_filled/auto_fill_at`，先合成 `{type:'meta', auto_filled, auto_fill_at}` 交给 `onMeta`**，再处理 `reset` 或 `ops` 列表，因此实时服务离线时也能在客户端显示作弊补全徽标。
- 票据失效（`ticket_invalid`）：自动 `prepare()` 换新票 → `scheduleReconnect(500)`。

### 8.4 访问权限矩阵（`PatternService::access()`）

| 请求者 | 条件 | role | can_edit |
| --- | --- | --- | --- |
| 主人（登录且 user_id 匹配） | — | owner | ✅ |
| 持有效邀请 token 的访客 | `collab_enabled=1`、`token` 与 `collab_token` 恒定时间比较、且房间未设密码或 `room_ticket` 校验通过 | guest | ✅ |
| 其他持有效邀请 token 但房间有密码且无有效票据 | — | — | 403 `room_locked` |
| 任何人（含未登录） | 图纸为 `public` | viewer | ❌（只读、可看、可聊天？否：仅 `can_edit` 才可聊天 / 实时票据） |
| 其他 | 私密或邀请失效 | — | 403 `forbidden` |

- 注入令牌的途径：请求头 `X-Collab-Token` / body `token` / 查询参数 `token`；房间票据：`X-Room-Ticket` / body `room_ticket` / 查询 `room_ticket`。
- 主人查看自己的图纸（`detail()`）若 `collab_frozen=1` 会自动解除冻结并推送 `{collab_frozen:false}` 与系统聊天消息——这就是「主人回来自动解冻」。
- 视图访问（`role='viewer'`）会让 `views+1`；停用作者的作品一律拒绝。
- 一键完成 `autoFill()` 复用 `access()` 的 `can_edit` 判定，并额外校验画室封禁（`kicked`）与冻结（`frozen`），权限矩阵与 `applyOps()` 完全一致：主人 / 持有效邀请的未封禁访客可用，观众 / 私密非成员 / 冻结期访客 / 被封禁者均 403。**前端按钮在不可用时不再 `disabled`**（避免吞掉点击）：只读、空白画布、已全部完成三种情况给按钮加 `.is-blocked`（变淡 + `cursor: not-allowed`）与 `aria-disabled="true"`，点击弹出 toast 说明具体原因，title 也写明原因。

### 8.5 失败分支与只读态（前端）

`flush()` 的 401/403 分支：

| `err.code` | 处理 |
| --- | --- |
| `frozen` | 置 `frozen=true`、`applyFrozenUI(true)`，**保留 pending 不清空**；等解冻后（收到 meta 或重新可编辑）`scheduleFlush(220)` 自动补交 |
| `room_locked` | 仅访客：弹出房间密码框重新解锁，成功后更新 `roomTicket`、重连协作、补交改动 |
| `banned` / `kicked` | 置 `kickedOut=true`，`setReadonly(..., code)`，`renderMuteBanner()` 置灰聊天输入 |
| 其他 | `setReadonly(err.message, code)`，toast 提示 |

`renderMuteBanner()` 统一决定聊天输入框与发送按钮是否禁用，依据：`blocked = muted && !isOwner`、`closedRoom = readonlyCode === 'collab_off'`、`kicked = kickedOut || closedRoom`，并切换 placeholder（关闭协作 / 被请出 / 被禁言 / 正常）。`applyMeta()` 处理 `collab_enabled=false` 时调用 `setReadonly('主人关闭了实时协作，图纸现在只能查看', 'collab_off')` 并重算横幅，修复了「关闭房间后访客仍能输入聊天」的问题。

---

## 9. 撤销 / 重做与「步骤面板」（无快捷键依赖）

用户诉求：不要只靠快捷键，要有可点的步骤面板——可以删除某一步、撤到某一步、再恢复回来，也可以常规撤回/重做。

**数据结构**：每条本地操作记录 `record = { seq, at, summary, ops: [[idx, before, after], ...] }`。`undoStack` 保存可撤回的步骤（上限 `MAX_UNDO=60`），`redoStack` 保存已撤回可重做的步骤。每次本地改动提交后 `afterLocalChange(record)` 给记录编 `seq`、时间、`summary = summarizeOps(ops)`（如「A3 ×12、B2 ×4」「擦除 3 格」），清空 `redoStack`。

**各操作语义**：

| 操作 | 实现 | 说明 |
| --- | --- | --- |
| 撤回（`undo`） | 弹出 `undoStack` 顶，`revertRecord(rec)` 把所有 `cells[idx] === after` 的格子改回 `before` 并写入 `pending`；记录压入 `redoStack` | 若某格已被更晚的手动修改覆盖（`cells[idx] !== after`），撤回不会动它 |
| 重做（`redo`） | 弹出 `redoStack` 顶，`reapplyRecord(rec)` 把 `cells[idx] = after` 并写入 `pending` | 同上，只覆盖与记录一致的格子 |
| 删除此步（`deleteStep(seq)`） | 在 `undoStack` 里找到并移除该步，调用 `revertRecord(rec, onlyUntouched=true)`：只撤回当前仍等于 `after` 的格子；被后续步骤改过的格子跳过并提示数量 | 只影响这一步，不撤回后面步骤；即使该步所有格已被覆盖，也从列表移除并提示 |
| 撤到此处（`undoToStep(seq)`） | 从栈顶循环弹出直到包含 `seq` 的这一步，每步 `revertRecord()` 后压入 `redoStack` | 等价于连续撤回多步；提示「已撤回 N 步、共 M 格改动」 |
| 恢复到此处（`redoToStep(seq)`） | 从 `redoStack` 弹出直到包含 `seq` 的这一步，逐步 `reapplyRecord()` 并压回 `undoStack` | 对应「撤到此处」的反向恢复 |

- 每个步骤行渲染在侧栏「步骤」页签：进行中的步骤只读显示 `seq / summary / 时间 / 格数`，每行带「删除此步」「撤到此处」按钮；已撤回区块（`.steps-section-redo`）每行带「恢复到此处」按钮。顶部还保留无快捷键的「撤回 / 重做」小按钮与计数徽标。
- 每次撤销/重做/删除都会把改动写入 `pending` 并通过 `scheduleFlush()` 落库（仍走正常的 op 增量同步与封面重生成）。远端 op 不会进入本地 `undoStack`（`applyOpMessage` 直接改 `cells`），避免多人协作时撤销到别人的操作；`afterLocalChange` 只由本地绘制/填充/擦除/步骤面板触发。
- **一键完成作为一步撤销（第六轮起；第十三轮改为按图纸补全）**：`autoFill` 成功后 `applyAutoFillResult(res, before, self)` 用请求前快照 `before`（`cells / placed / beadColors`）与服务端返回结果逐格比较，生成一条 `{seq, at, ops（设计色变化，按图纸补全时为空）, marks:[[i,wasPlaced,nowPlaced],...], tints:[[i,wasTint,nowTint],...], summary:'一键完成 · 按图纸补全 N 格（作弊补全）'}` 压入 `undoStack` 并清空 `redoStack`（同时 `pending.clear()`、`saveState='saved'`）。之后点「撤回 / 删除此步」把补上的格子清回未填并恢复错色覆盖（走 `POST /progress` 的 `marks` / `tints` 增量，超过 6000 格由 `flush()` 分批提交），**不会清除 `pattern.auto_filled`**；重做则重新按图纸补全。步骤面板摘要与格数正常显示。

---

## 10. 房间密码、冻结、成员管理与离开提醒

### 10.1 房间密码（`patterns.room_password_hash`）

- **设置/清除**：仅主人，`POST /api/patterns/{id}/room-password`。密码 4–32 位、不含空白；空串表示清除。存 `password_hash(..., PASSWORD_DEFAULT)`。写入后推送 `meta {has_password}` 并记审计 `room.password.set/clear`。
- **解锁**：访客在画室打开或保存失败收到 `code:'room_locked'` 时弹密码框，`POST /api/patterns/{id}/room-unlock`（带邀请 `token` 与 `password`）。校验通过签发**房间票据** `room_ticket`；错误返回 `403 wrong_password`。
- **房间票据算法**（`issueRoomTicket` / `verifyRoomTicket`）：
  - 负载 `{pid, ph: substr(sha256(password_hash),0,24), exp: now+12h}` → base64url(JSON) 作 `encoded`；
  - 票据 `encoded . '.' . HMAC-SHA256(encoded, storage/secret.key)`；
  - 校验：拆两段、HMAC 恒定时间比较、JSON 解析、`exp` 未过期、`pid` 匹配、`ph` 与当前 `room_password_hash` 的哈希前缀一致（改密后旧票据自动失效）。
  - 票据随请求通过 `room_ticket` 参数 / `X-Room-Ticket` 头提交，用于 `access()` 放行以及后续 ops、messages、realtime-ticket。
- **前端**：`askRoomPassword()` 弹窗（`room-lock-*` 样式）；注意先 `finish({ok:true, ticket})` 再 `m.close()`——否则 `onClose` 会先以 `ok:false` 结算 Promise（曾出现的 bug，已修复）。`share.js` 的分享弹窗内有「房间密码」输入（`data-room-pass`）供主人设置。

### 10.2 主人离开弹窗与画室冻结

- **触发**：画室主人进行**站内跳转**时，`editor.js` 的 `leaveGuard(target)`（挂到 `window.__pindouNavGuard`，由 `app.js` 渲染前调用）在目标仍是同一画室时放行；否则若房间里有其他在线成员或本地仍有未保存改动，先 `flushBeacon()` 把改动送出，再 `await openLeaveModal(others)`。画室顶栏的「离开画室」按钮同样调用该弹窗。**关闭 / 刷新标签页**不走此弹窗（`beforeunload` 原生确认 + `flushBeacon` 兜底）。只有弹窗确认结果为 `exit`（退出画室界面）才放行导航；`away`（暂离）与 `stay`（先不走了）都返回 `false` 取消本次导航、主人留在画室页面。
- **三段式弹窗 `openLeaveModal()`**（`.modal-card.modal-leave`）：
  1. **离开方式 `mode`**——`exit`「退出画室界面」：确认后真正跳转（如回我的豆仓）；`away`「不退出界面 · 人走开了（暂离）」：界面保留在画室不跳转，只把房间标成主人暂离。手机上轻触画布时若 `ownerAway` 会自动调 `returnToRoomFlow(true)` 回房。
  2. **你离开后画室怎么继续 `policy`**——`allow` 允许继续编辑；`freeze` 冻结画室（伙伴只能看和聊，主人回来自动解冻）；`close` 关闭房间（`collab_enabled=0`，邀请链接失效）。暂离（`away`）时 `policy` 仍可选 `allow / freeze`；`close` 会清掉暂离标记（`owner_away=0`）。
  3. **怎么告诉画室里的伙伴 `notify`**——`system` 聊天室系统消息（`pushSystemMessage` 写入 `collab_messages(kind='system')` 并广播）；`popup` 强制阅读弹窗（写 `room_notices`，随 `meta.room_notice` 与轮询 `messages.notice` 下发）；`none` 不额外通知。可选留言（≤120 字，空则用默认文案）。
  - 底部按钮：`先不走了，继续留在画室`（`stay`，直接关窗不改任何状态）与 `确认退出画室 / 确认暂离`（提交 `POST /api/patterns/{id}/leave`）。关闭弹窗（× / 遮罩 / Esc）等同 `stay`。
- **服务端 `PatternService::leaveRoom($patternId, $ownerId, $input)`**（仅主人，`POST /api/patterns/{id}/leave`）：
  - 白名单清洗 `mode ∈ {exit, away}`、`policy ∈ {allow, freeze, close}`、`notify ∈ {system, popup, none}`，留言 `strip_tags` 合并空白截 120 字；
  - 更新 `patterns`：`collab_enabled`（`close` 时 0，否则保持原值）、`collab_frozen`（`freeze` 时 1）、`owner_away`（未关闭即 1）、`owner_away_at`（未关闭为当前时间）；
  - 按 `notify` 推系统聊天或插入 `room_notices(kind=owner_away|owner_leave, title, body, actor_name)`；
  - 广播 `meta {collab_enabled, collab_frozen, owner_away, owner_away_at, room_notice?}`，记审计 `room.leave`，返回 `{mode, policy, notify, left_at, collab_enabled, collab_frozen, owner_away, notice, body}`。
- **强制阅读弹窗 `showRoomNotice()`**：伙伴收到 `notice` 后弹出 `.modal-room-notice`（`dismissible:false`，只有「我知道了」按钮），并把公告 `id` 记入 `sessionStorage['pindou_room_notice_{patternId}']` 去重，同一公告不重复打扰；主人自己发出的不弹。`PatternService::latestNotice()` 返回 24 小时内最新一条，随 `detail()` 与 `messages()` 一并下发。
- **暂离与返回**：`owner_away=1` 时画室顶栏对伙伴显示「主人暂时走开了」提示（`.ed-away-chip`，主人侧可点「回到画室」）。`POST /api/patterns/{id}/room-return` 调 `returnToRoom()`：清 `owner_away / owner_away_at / collab_frozen`，若此前处于暂离或冻结则推系统消息「主人回到画室啦，画室已恢复…」、广播 `meta {owner_away:false, owner_away_at:0, collab_frozen:false}` 并记审计 `room.return`。主人下次打开画室（`detail()`）若检测到 `owner_away` 或 `collab_frozen`，也会自动调用 `returnToRoom()` 恢复。
- **冻结期间**：`applyOps()` 对非主人返回 `403 {code:'frozen'}`；访客收到 `meta.collab_frozen` 后锁定编辑、保留未保存 pending，等解冻/主人返回后自动补交；聊天仍可用。

### 10.3 成员管理（仅主人，`RoomService`）

- **成员标识 `actorKey`**：登录用户 `u:{id}`；匿名访客 `g:{sha256(guest_id) 前 16 位}`（`cleanKey()` 用 `^(u:\d+|g:[a-f0-9]{16})$` 白名单校验）。所有后端控制（`room_controls`）与实时广播都以此为准。
- **禁言**：`POST /api/patterns/{id}/room-mute {actor_key, muted:true|false}` → `RoomService::setMuted()` 校验主人身份（非主人 403）、禁止禁言自己、upsert `room_controls`、广播 `meta {room_mute:{actor_key, muted}}`。被禁言用户发言 `addMessage()` → `403 {code:'muted'}`；禁言仅限制聊天，不限制编辑。
- **请出（按时长或永久）**：`POST /api/patterns/{id}/room-kick {actor_key, client_id, minutes, reason, actor_name}`：
  - `minutes` 仅允许 `10 / 30 / 60 / 360 / 1440 / 10080 / 0`（0 = 永久，写入 `banned_until=-1`；否则 `now + minutes*60`）；`reason` ≤80 字（默认「违反画室秩序」）；`actor_name` 记录主人昵称。
  - `RoomService::kick()` 写 `room_controls(banned_until, actor_name, reason)`，推系统聊天消息，广播 `meta {room_kick:{actor_key, client_id, actor_name, banned_until, permanent, reason}}`，记审计 `room.kick`；
  - 被封禁者 `isBanned()`（`banned_until < 0` 永久或 `> now`）后：打开页面立即只读 + `renderMuteBanner()` 并显示剩余时间/永久与原因；申请 `realtime-ticket` 返回 `403 {code:'kicked', banned_until, permanent, reason}`；`applyOps()` 返回 `403 {code:'kicked', banned_until}`；`addMessage()` 返回 `403 {code:'banned'}`；
  - 到期自动失效（无定时任务，读取时比较 `banned_until`）；请出前会推一条系统聊天（`room.kick` 审计）。
- **封禁列表与解除**：
  - `GET /api/patterns/{id}/room-bans`（仅主人）→ `RoomService::bans()` 列出 `banned_until = -1 或 > now` 的记录（`actor_key, actor_name, reason, banned_until, permanent, remaining, is_muted` 等），成员管理弹窗内的「封禁列表」区与独立封禁列表弹窗共用 `loadBanList(el, emptyText)` 渲染。
  - `POST /api/patterns/{id}/room-unban {actor_key}`（仅主人）→ `RoomService::unban()` 把 `banned_until` 置 0（若本来就未封禁或已到期返回 422），广播 `meta {room_unban:{actor_key, actor_name}}`，记审计 `room.unban`；若被解除者正在页面且处于 `kickedOut` 只读态，`applyMeta` 收到后会恢复可编辑并重连协作通道；主人侧弹出 toast 并刷新封禁列表。
- **前端入口**：`renderMembers()` 中仅主人对非自己的成员显示管理按钮（`[data-mem-manage]`），点开 `openMemberManage(m)` 弹窗（`.modal-card.modal-member-manage`）：禁言/解除禁言、请出区（时长 chip `.mm-dur`、原因输入 `.mm-reason`、`[data-mm-kick]` 按钮）以及内嵌封禁列表 `.mm-ban-list`；主人还可从成员卡头部 `[data-open-bans]` 打开独立的 `openBanListModal()`（`.modal-card.modal-ban-list`）。成员头像用 `m.avatar_url` 渲染 `<img>`，无图则首字圆头像；被禁言成员带「已禁言」标签。

### 10.4b 在线心跳与豆仓协作徽标（第五轮）

- **表 `room_presence(pattern_id, client_id, actor_key, user_id, last_seen)`**（PK `pattern_id, client_id`，索引 `pattern_id, last_seen`）：只记录「谁正在画室里」，不参与权限判定。
- **上报**：`POST /api/patterns/{id}/presence`（`PatternService::heartbeatPresence`）：`access()` 要求 `can_edit`（未登录需协作邀请令牌 + 昵称；被封禁返回 403 `kicked`），`client_id` 为浏览器本地 `guest_id`（或用户 `u{id}`），`actor_key = RoomService::actorKey(user, guest_id)`，`UPSERT room_presence` 刷新 `last_seen`（1/30 概率顺带清理 600 秒前的旧行），返回 `{ok:true, tracked:true, ttl:35, at}`。`editor.js` 进入画室即启动 `startPresence()`（立即上报一次，之后每 12 秒一次），离页 `cleanup()` 调 `sendPresence(true)` 走 `POST /api/patterns/{id}/presence-leave`（`keepalive` + `X-Pindou-Api: 1`）删除自己的行。
- **统计与下发**：`PatternService::PRESENCE_TTL = 35` 秒；`livePresenceCounts($patternIds, $ownerId)` 按 `pattern_id` 统计 `live_total = COUNT(DISTINCT actor_key)`、`live_others = COUNT(DISTINCT actor_key <> 'u:'.$ownerId)`（只统计 `last_seen >= now - 35`）。`summary()` 增加 `live_total / live_others` 字段，`listOwn()`（豆仓列表）自动填充；新增 `GET /api/patterns/live`（登录用户）→ `PatternService::liveStatus($userId)` 返回名下所有图纸的 `{items:[{id, collab_enabled, collab_frozen, owner_away, owner_away_at, live_total, live_others}], at, presence_ttl}`。
- **徽标三态**（`studio.js` `collabBadge(p)`）：`!collab_enabled` 不显示协作徽标；`collab_frozen=1` → `.badge.is-collab.is-frozen` 虚线框 + `lock` 图标「正在多人协作冻结中」；否则 `live_others > 0` → `.badge.is-collab.is-live` 绿色脉冲圆点 + `users` 图标「正在多人协作」；否则「可协作」。`startLiveWatch()` 在渲染豆仓页时启动，每 6 秒（`document.hidden` 时跳过）拉 `/api/patterns/live`，仅把变化字段写回 `items` 对应项，有变化才 `refreshDashboard()`；离开页面 `stopLiveWatch()`。样式在 `enhance.css`（`.badge.is-collab.is-live` / `::before` 脉冲圆点 `pdLivePulse`、`.badge.is-collab.is-frozen`，`prefers-reduced-motion` 时关闭动画）。
- **清理**：`setCollab(false)`、`leaveRoom(policy=close)` 删除非主人 presence；`delete()` 删该图纸全部 presence 与 notices；`RoomService::kick()` 删除被请出者的 presence 行（立刻不计在线）。

### 10.5 头像、存在感与聊天头像

- 成员列表、聊天消息、在线光标标签均优先显示 `avatar_url`（`PatternService::ownerOf` / `realtimeTicket` / `addMessage` / `presenceList` 输出），否则退回首字圆头像。
- 访客头像只接受 `/media/avatar/\d+/[a-f0-9]{16}\.png`（`cleanAvatar()`），外链会被清空；登录用户头像以服务端 `Auth::avatarUrl()` 为准。
- 顶栏头像刷新：`studio.js` 头像上传/移除成功后 `window.dispatchEvent(new CustomEvent('pindou:profile'))`，`ui.js` 的 `mountHeader` 监听后仅重绘顶栏，不刷新页面、不关闭弹窗，因此头像立即生效；进入画室时 `collab.prepare()` 会带 `actor_avatar`，房间内成员/聊天也能看到新头像。

---

## 11. 社交系统：好友、通知、私聊、分享卡片

### 11.1 关系模型（`SocialService`）

- 好友关系存 `friendships(requester_id, addressee_id, status)`，`relation($me, $other)` 返回 `self | friends | outgoing | incoming | none`（双向查找）。
- **搜人**：`GET /api/users/search?q=` —— 若 `q` 为纯数字则先按 ID 精确匹配（`id = ?`），再按 `username` / `display_name` `LIKE` 模糊匹配；排除停用账号与自己（或保留自己但标注）。返回用户卡（含 `avatar_url`、`relation`）。
- **用户主页**：`GET /api/users/{id}` → `profile()` 返回用户卡、与我的关系、统计、公开图纸列表。
- **申请好友**：`POST /api/friends/request {user_id, message?}`：
  - 已是好友 → `409 already_friends`；我已发出待处理 → `409 already_pending`；对方已向我发出待处理 → 直接视为接受（调 `acceptFriend`）；否则插入 `pending` 并向对方写通知 `friend_request`。
- **接受**：`POST /api/friends/{id}/accept`（`id` 为对方 ID）：把关系置 `accepted`，**插入一条 `direct_messages` 系统消息**「你们已经成功添加为好友，现在可以开始聊天了」（`kind='system'`，作为私聊里的微信式加入气泡），同时把对方那条 `friend_request` 通知标已读，并向申请人发 `friend_accept` 通知。这样接受方再打开通知面板时，旧通知的「接受/忽略」按钮自动消失（`notifications()` 返回 `actionable`，前端 `ui.js` 对 `actionable===false` 不渲染按钮）。
- **拒绝 / 解除**：`POST /api/friends/{id}/reject`、`DELETE /api/friends/{id}`；解除后 `relation` 变 `none`，互相不能再发私聊（`assertFriend` 403 `not_friends`）。

### 11.2 通知与角标

- `notifications` 表存三类：`friend_request`（载荷含申请人信息与留言）、`friend_accept`、`dm`（私聊未读，合并为对方最新一条）。
- `GET /api/notifications` → `{items:[{id,type,actor,payload,read,actionable,created_at}], unread}`，最多 60 条；`actionable` 仅对 `friend_request` 且关系仍为 `pending` 时为 true。
- `POST /api/notifications/read {ids:'all' | [id,...]}` 标已读。
- `GET /api/social/summary` → `{friend_requests, unread_messages, unread_notifications, friends, total}`，登录后 `state.refreshSocial()` 定时（约 22s）刷新并把数字写到顶栏角标 `[data-badge="friends|messages|notices"]`。
- 顶栏「通知」按钮打开 `openNotificationsModal()`：好友申请可「接受 / 忽略」，接受后刷新列表与角标；私聊通知可「回复」跳到 `/messages`；支持「全部已读」。

### 11.3 私聊与分享

- 会话列表 `GET /api/messages/conversations`：最近一条消息 + 未读数；好友中尚未聊过的也会列出（`last:null`），方便直接打招呼。
- 拉取消息 `GET /api/messages/{peer}?after=`：`after=0` 取最近 120 条，否则取增量；**任何一次拉取都会把对方发给我的未读消息标为已读**，并把我名下该 peer 的 `dm` 通知标已读。
- 发送 `POST /api/messages/{peer} {body}`：仅好友；≤800 字，`strip_tags`；插入 `direct_messages`（`kind='text'`），并 `notifyDm()`——同一发送者只保留最新一条未读 `dm` 通知（先删旧未读再插入）。
- 分享 `POST /api/messages/{peer}/share {kind:'warehouse'}` 或 `{kind:'pattern', pattern_id}`：
  - `share_warehouse`：载荷 `{warehouse:{user:我, public_count, patterns:[最多 4 张公开图纸摘要]}}`；
  - `share_pattern`：只能分享自己的图纸；要求 `pattern_id` 属于我，载荷 `{pattern:{id,title,cover,width,height,beads,colors_count,visibility,room_token(若开启协作),cell_style,owner_name}}`；`cover` 带版本参数。
  - 分享消息同样落库为 `direct_messages` 并触发 `notifyDm()`。
- **前端**（`social.js`）：`/messages` 左侧会话列表 `.dm-row`，右侧消息流；系统消息渲染成居中气泡 `.dm-sys-bubble`；分享消息渲染成卡片 `.dm-card`（豆仓卡片 / 图纸卡片，图纸卡片带「去逛逛」链接指向 `/studio/{id}?room={token}` 或详情页）；输入框旁「分享」按钮展开菜单（分享豆仓 / 分享图纸→ `openPatternPicker()` 选图纸）；2.8 秒轮询刷新新消息。`openShareToFriendModal()` 在图纸详情/豆仓里选好友直接分享；`explore.js` 图纸详情的 `[data-owner-actions]` 对好友显示「私聊 / TA 的主页」，对陌生人显示「加为好友」，主人显示「分享给好友」。

---

## 12. 外观、主题与头像

- **设计变量**：`styles.css :root` 定义 `--ink / --ink-rgb / --ink-2..4 / --brown / --brown-rgb / --caramel / --link / --card / --card-2 / --card-rgb / --line / --green-ink / --red / --cream-1..8 / --sand-1..19 / --mint-1 / --sky-1 / --yellow / --shadow-ink / --glow-1..3 / --font-hand / --font-body / --ease`；`html[data-dark='1']` 为夜间覆盖。`theme.css` 定义 10 套配色（CSS 变量组）、5 种底纹与夜间切换。
- **主题持久化**：`theme.js` 首屏前 `applyStoredTheme()` 读 `localStorage` 立即套用避免闪烁；登录后 `GET /api/auth/me` 带 `theme_json`，`syncThemeFromUser()` 以账号为准；修改时 `PUT /api/me/appearance` 写入 `users.theme_json`（`Auth::sanitizeTheme()` 白名单清洗）。
- **图片头像**：`POST /api/me/avatar`（multipart `image`）→ `AvatarService::store()`（类型/大小校验，GD 居中裁成 256×256 PNG，写入 `storage/users/{用户名}_{id}_{注册时间}/avatars/{token}.png`（`App::userDir` 解析），`avatar_image` 存 token）；`DELETE /api/me/avatar` 清除；`router.php` 用 `/media/avatar/{id}/{token}.png` 输出（`AvatarService::serve()` 用 `App::userDirPath()` 定位文件）。前端 `ui.js` 的 `avatar(user, size)` / `miniAvatar(owner)` 统一在有 `avatar_url` 时渲染 `<img class="avatar-img">`。
- **组件修复记录**：`styles.css` 的 `.ed-side-tabs button` 缩小字号/内边距并 `white-space: nowrap`，修复侧栏「步骤」等两字标签被换行；`.ico` 设 `flex:none`。

### 12.1 移动端适配层（`enhance.css`）与界面增强

- **引入顺序**：`public/index.html` 在 `admin.css` 之后加载 `enhance.css`，作为纯增量覆盖层（不改原四份 CSS），所有规则要么是新组件样式，要么位于 `@media` 断点内。
- **全局**：`img, canvas { max-width: 100% }`、`.page { overflow-x: clip }`；`@media (hover: none)` 关闭 hover 位移。
- **顶栏**：`<=980px` 展开的 `.site-nav` 内渲染 `.nav-mobile-extra`（来自 `ui.js` 的 `mountHeader`）承载次要入口；`<=760px` 隐藏顶栏上的 `.nav-user / .nav-create / [data-open-theme] / [data-logout] / .nav-admin`（样式均限定在 `.nav-actions` 内，好友/私聊/通知按钮仍保留），`.nav-toggle` 通过 `order` 排到右侧，`.nav-actions` 紧随其后，避免挤爆或露出半个图标。
- **好友页**：`ui.js` 顶部公告条与公告列表弹窗；`enhance.css` 定义 `.friends-hero / .friends-stats / .fs-tile`（三块统计卡可点击滚动到对应区 `[data-friend-scroll]`）、`.friends-layout` 两栏、`.friend-card` 与 `.req-card / .out-row`；`social.js` 的 `renderFriends` 输出新结构，事件委托仍走 `data-copy-id / data-accept-friend / data-reject-friend / data-remove-friend / data-add-friend`。1040 / 860 / 720px 逐级折行，手机单列且按钮铺满。
- **公告条**：`ui.js` 的 `mountHeader` 优先读取 `state.config.announcements`（无新公告时回退旧 `announcement` 单条），支持 `tone-info/good/warn/urgent`、置顶标记、单条关闭（`sessionStorage['pindou_notice_off']` 存 `n:{id}:{updated_at}` 拼接的 key，多条以 `.` 连接，公告更新后 key 变化会重新出现）；多条时显示「共 N 条公告」按钮，打开 `openAnnouncementsModal()`（`.modal-card.modal-announce`），`noticeTime(ts)` 渲染相对时间。
- **后台**：`enhance.css` 中 `.admin-nav` 在 `<=1024px` 改为横向滚动页签、`.admin-top` / `.admin-top-actions` 折行；`<=720px` 工具栏折行；`<=560px` 弹窗几乎铺满、`.toast-root` 下移到 `top:68px`。新增组件类 `.adm-status-cell / .adm-ban-cell / .modal-user-ban / .modal-notice / .adm-ban-day / .adm-notice-tone / .adm-notice-hero / .adm-notice-row / .adm-badge.is-tone-*`。
- **画室与弹窗**：`.modal-card.modal-leave` 在桌面为三栏 `flex` 列（`max-height: calc(100dvh - 24px)`，`.modal-content` 独立滚动，`.leave-foot` 固定底部）；`<=620px` 选项单列、隐藏图标、`.leave-foot` 改为 `column-reverse` 纵向按钮。同理约束 `.modal-card.modal-member-manage / .modal-ban-list / .modal-room-notice / .modal-announce / .modal-notice / .modal-user-ban`（注意选择器必须是卡片自身类名而非后代，`<div class="modal-card modal-leave">` 是同一个元素）。`<=1024 / 900 / 640px` 画室顶栏换行、`.ed-tools` 横向滚动、stage 高度 `52vh / 46vh`、窄屏隐藏 `.ed-members`。
- **创建页**：`<=760px` `.drop-layout` 单列、`.preset-chip / .opt-chip` 两列；`<=560px` `.clarity-chip` 两列；`.clarity-chip[data-clarity='3']` 带 PRO 强调色与「极致清晰」label。
- **toast**：`ui.js` 的 `toast()` 按 `type|text` 去重（重复时重置倒计时并重播入场动画），最多同时保留 3 条，避免连续调用堆叠遮挡。
- **豆仓协作徽标（第五轮）**：`enhance.css` 末尾新增 `.badge.is-collab.is-live { background: var(--mint-1); border-color: #4d7a50 }` 与 `::before` 绿色圆点 + `@keyframes pdLivePulse 1.8s` 脉冲；`.badge.is-collab.is-frozen { background:#dfeaf3; border-color:#43647a; border-style:dashed; color:#2c4659 }`；`@media (prefers-reduced-motion: reduce)` 关闭脉冲动画。文案与图标由 `studio.js` 的 `collabBadge()` 输出。

### 12.2 一键填满与拼豆闪卡（第六轮；其中「一键填满」已于第十三轮改名「一键完成」并改为按图纸补全，见 21.6）

- **画室入口（`editor.js`）**：顶栏 `.ed-subline` 新增 `<button class="ed-cheat-chip" data-cheat-chip hidden>作弊补全 · 成就已锁定</button>`；顶栏右侧在导出前新增 `[data-auto-fill]`「一键填满」按钮（`syncAutoFillBtn()` 在只读、图纸已满、未进入可编辑时禁用，用过之后加 `.is-cheat` 虚线样式）；导出菜单 `[data-export-menu]` 顶部新增 `[data-export-flashcard]`「导出拼豆闪卡…」。
- **一键填满弹窗 `openAutoFillDialog()`**（`.modal-card.modal-autofill`，复用 `.export-dialog / .export-options / .export-opt` 结构）：
  - 头部展示图纸名、当前空格数 `total - statsSnapshot.beads` 与已涂百分比；两种模式 `[data-fill-mode="color"|"nearest"]`（全空画布时 `nearest` 禁用并提示先画几颗豆子；切到 `nearest` 隐藏颜色选择面板 `[data-fill-color-box]`）；
  - 颜色选择 `[data-fill-color]` 列出全部 272 种豆子（圆形色点，默认当前画笔 `tool.color`，`[data-fill-color-label]` 显示色号与色系名）；
  - 红色警告框 `.fill-warn` 说明「像 Minecraft 开作弊的存档一样：用了就无法回头」、永久标记与纯手工成就锁定、撤销 / 涂改不恢复、复制 / 复刻 / 分享会继承；
  - 确认按钮 `[data-fill-go]`（`.btn.btn-danger`）：先 `settlePendingBeforeFill()`（清防抖计时器、`flush()` 并最多轮询 24×150ms 直到 `pending` 清空且 `saving=false`，保证刚画的格子先落库），再 `POST /api/patterns/${id}/auto-fill`，body `{mode, color?(仅 color 模式), ...authBody()}`；成功调用 `applyAutoFillResult(res, before, true)`（写入 `cells`、`pending.clear()`、更新 `rev/beads/colors_count/updated_at/封面版本`、`pattern.auto_filled=true`、`pattern.auto_fill_at`、压入可撤销步骤、重绘 + `refreshStats()` + `refreshMetaUI()` + toast「已补全 N 格，图纸被永久标记为『作弊补全』，纯手工成就已锁定」）；错误分支处理 `already_full`（关闭并刷新）、`empty_canvas`（保留弹窗重试）、`frozen / kicked / banned / 403`（切只读或冻结 UI）与普通失败。
  - **状态同步**：`renderCheatUI()` 由 `refreshMetaUI()` 调用，按 `pattern.auto_filled` 显示 / 隐藏顶栏徽标并更新 `title`（含 `fmtDate(auto_fill_at)` 与永久说明）；点击徽标 toast 解释；`applyMeta(msg)` 处理 `msg.auto_filled !== undefined` 更新 `pattern` 并触发 `refreshMetaUI()`；对 `msg.type==='reset'` 额外同步 `beads/colors_count/updated_at/rev`，若 `msg.auto_filled && msg.filled !== undefined && msg.clientId !== identity.clientId` 则 `showActivity()` + toast 提示其他成员使用了「一键填满」。
- **其他页面标记**：
  - `studio.js` 的 `renderGrid()` 在 `.sc-badges` 内为 `p.auto_filled` 追加 `<span class="badge is-cheat">作弊补全</span>`（`enhance.css` 红棕虚线样式）；
  - `explore.js` 的 `renderPatternView()` 在标题下显示 `.cheat-stamp.is-cheat`（「作弊补全 · 成就已锁定 / 用过『一键填满』补全空格，不算纯手工作品」）或 `.cheat-stamp.is-clean`（「纯手工制作 / 一颗一颗画出来的，纯手工成就已达成」）；`.pattern-actions` 新增 `[data-export-card]`「导出闪卡」按钮，点击 `openFlashcardExport(p)`。
- **闪卡模块 `public/assets/js/card.js`**（第六轮新建，第七轮重做为全息卡砖）：
  - `cardData(pattern)`：从 `pattern.owner || state.user` 取作者名 / 用户名 / 头像色，计算 `serial`（`id` 左补零 4 位）、`W/H/beads/colors/boards/timeText/date/tags/desc/style`；**不再包含 `cheat` 字段，卡面与作弊标记无关**。`renderCardArt(pattern, maxPx)` 复用 `pixel.js` 的 `renderPatternArt()`，固定传 `background:false, grid:false`，得到纯透明底（无纸面底纹、无网格底、无空格占位点）的豆子画面，供 HTML 内嵌或 PNG 绘制；`pixel.js` 为此新增 `options.grid` 开关（默认 `true`，不影响创建页预览）。
  - **全息闪卡 HTML `buildFlashcardHtml(pattern)` / `exportFlashcardHtml(pattern)`**：生成自包含 `<!DOCTYPE html>`（内联全部 CSS/JS/画面）：
    - 舞台：深紫星空背景（径向渐变 + 两层星点 + 三团彩色柔光斑），`.stage{perspective:1300px}` → `.float-wrap`（`cardBob` 6.5s 上下轻浮）→ `.card`（`aspect-ratio:1/1.4`，`transform-style:preserve-3d`，宽 `min(78vw,382px,calc((100svh-186px)/1.4))`）。画面只以 CSS 变量 `--art:url("data:image/png;base64,...")` 出现一次（正面 `.art-img` 与背面 `.back-art` 共用，避免重复内嵌）；`.art-img` 用 `background-image:var(--art)`、contain 居中。
    - 卡砖厚度：`--slab:22px`；四面 `.wall-r/.wall-l/.wall-t/.wall-b` 用 `translateX(-50%) rotateY(±90deg)` / `translateY(-50%) rotateX(±90deg)` 贴在卡片四边，虹彩金属渐变；正面 `.front{transform:translateZ(calc(var(--slab)/2))}`、背面 `.back{transform:rotateY(180deg) translateZ(calc(var(--slab)/2))}`，两面 `backface-visibility:hidden`。
    - 正面：深紫卡框（`.front` 渐变 + 星点 + 内描边）内嵌 `.front-paper`（奶油纸面、点阵、墨线边、内虚线框）：品牌「豆纸铺 / PINDOU · BEAD CARD」+ `NO.xxxx` → `.fc-art` 画面 → 标题 / 标签简介 → 四格统计（`.fc-stats`）→ 作者圆头像首字 + 昵称 + `@用户名 · 制作于 · 预计用时` + 虹彩 `HOLO` 小标 → 底部小字「豆纸铺 · 每一颗都算数 · 收藏卡 NO.xxxx」。
    - 背面 `.back`：深空径向渐变 + 星点 + 半透明图纸水印（`.back-art`，`opacity:.24`、`filter:saturate(1.5) drop-shadow`）+ 虚线内框 `.back-inner`：顶栏 `PINDOU · BEAD CARD / NO.xxxx`、彩色渐变裁切文字「豆纸铺」（`.back-word`）、标题、`W×H 格 · N 颗豆子 · N 个颜色 · N 块小板`、作者与日期、底部提示「翻回正面，看看这张拼豆图纸」。
    - 全息层：`.holo`（`mix-blend-mode:color-dodge`，彩虹线性渐变 `background-position:var(--mx) var(--my)` 跟随指针）+ `.holo::after`（`holoDrift 7.5s` 自动漂移光带）+ `.glare`（`soft-light` 径向镜面高光，圆心 `var(--mx) var(--my)`）。
    - 交互脚本：`--mx/--my` 由 `pointermove` 按卡片包围盒归一化写入；`pointerdown/move/up` 拖动旋转（`ty = 起点 + dx*0.42`、`tx = clamp(起点 - dy*0.34, -42, 42)`），松手后 rAF 缓动收敛（`ease=0.17`）；`moved<7 && 按下<380ms` 视为轻点 → 目标 `tf += 180` 翻面；`#flipBtn` 翻面、`#resetBtn` 居中（`tx=-8, ty=-14, tf` 归整到 360 的整数倍回到正面）；方向键 `←→↑↓` 微调、`event.preventDefault()`；`prefers-reduced-motion` 时 `ease = 1` 直接跳变，并关闭 `cardBob` 与 `holoDrift`。
    - 操作条：`.controls` 只有「翻面」「居中」两个胶囊按钮和一行提示「拖动旋转 · 轻点翻面 · 方向键微调 · 50 毫米全息卡砖」，不印在卡面上；`@media print` 隐藏背景、操作条与全息层。
    - 不包含任何作弊 / 成就 / 纯手工相关文案或印章；文件名 `${safeFileName(title)}_闪卡.html`，由 `downloadBlob()` 触发下载。
  - **全息 PNG 闪卡 `drawCardPng(pattern)` / `exportFlashcardImage(pattern)`**：离屏 canvas 1080×1512。深紫径向夜空 + 两团彩色柔光 + 120 颗星点 → 卡砖侧面（`M+2, M+14` 偏移的虹彩金属渐变圆角块）与投影 → 卡面深紫渐变 + 星点 + 5px 虹彩描边 → 内嵌奶油纸面（`M+30` 起，点阵、墨线边、虚线内框）→ 品牌 / 编号 / 虚线分隔 → 画面框（`#FFFBF3` + 墨线边，`renderCardArt(pattern,840)` 透明豆子画面等比居中，`scale ≤ 2.4`）→ 标题（`fitSize` 58→缩）、标签简介（`ellipsis`）→ 四格统计 → 作者圆头像 + 昵称 + `@用户名 · 制作于 · 预计用时` → 右侧渐变 `H O L O` 胶囊标 → 底部小字 → 整张卡面裁切内叠加 `soft-light` 斜向彩虹渐变 + `screen` 斜向镜面高光（全息镀膜）。**不绘制任何作弊红章 / 手工金印**。`toBlob('image/png')` 后 `${safeFileName(title)}_闪卡.png` 下载（约 1.3MB）。
  - **导出弹窗 `openFlashcardExport(pattern)`**（`.modal-card-export`，内容 `.export-dialog.fc-export`）：标题「导出拼豆闪卡」，说明「三维全息收藏卡：透明卡砖厚度、虹彩光泽、拖动旋转还能翻到背面」+ 尺寸 / 豆数 / 色数；中性提示 `.fc-note.is-clean`「卡面只展示图纸、作者与统计信息，不会印任何成就或作弊标记，送给朋友更自在」；`.export-options` 两个 `.export-opt[data-fc-kind="html"|"image"]` 单选（默认 `html`，文案分别为「全息闪卡 HTML 文件」「闪卡图片 PNG」）；`[data-fc-cancel]` / `[data-fc-go]`，生成中禁用并显示「正在生成闪卡…」，成功后 toast 并关闭弹窗。不再按 `auto_filled` 区分提示或卡面。

### 12.3 第七轮：存储目录规范与访问隔离、全站过渡动画、全息闪卡

#### 12.3.1 用户存储目录（`App.php`）

- **命名规则** `App::userDirName(array $user)`：`{小写用户名}_{id}_{Ymd-His 注册时间}`，例如 `rain_11_20261219-155332`（时间取 `users.created_at`，`Asia/Shanghai`）。用户名本来就限定 `[a-z0-9_]{3,20}`，仍会过滤其它字符。
- **路径解析 API**：
  - `App::userDirNameFor(int $id)`：按 ID 查 `users(id, username, created_at)` 并做请求内静态缓存（`self::$userDirNames`）；查不到用户（安装前 / 已删除）退回旧版 `{id}`。
  - `App::userDir(int $id, string $sub = '')`：取得并确保目录存在；若目标不存在而旧版 `users/{id}` 存在，先 `@rename()` 升级；写操作（上传、头像、封面）都走这里。
  - `App::userDirPath(int $id, string $sub = '')`：只算路径、不建目录、不产生副作用；供只读场景（`AvatarService::serve/deleteFiles`、`PatternService::storageUsed`）使用。
  - `App::userDirCandidates(array $user)`：返回 `[命名目录, 旧数字目录]`，供统计与删除兼容。
  - `App::forgetUserDir($id)`：删除用户后清缓存。
- **一次性迁移** `App::migrateUserDirs(PDO $pdo)`：`Db::migrate()` 末尾调用。`storage/.userdirs_v2` 标记不存在时遍历 `users`：旧目录存在且新目录不存在 → `rename()`；两者都在 → `mergeDirInto()` 递归并入新目录后清理旧目录；全部成功才写标记文件（失败下次请求重试）；最后 `clearstatcache()`。正常请求只多一次 `is_file(标记)`。
- **删除用户**（`Admin::deleteUser`）：必须**在 `DELETE FROM users` 之前**用 `App::userDirCandidates($target)` 算好路径（用户名与注册时间都在 `$target` 行里），删除后 `forgetUserDir()` 并逐个 `removeDir()`（同时兼容旧数字目录残留）。
- **统计**（`PatternService::storageUsed`）：遍历 `userDirCandidates()` 中存在的目录累加文件字节数，再加速度库内 `patterns` 文本长度。
- **媒体接口**：`/media/cover/{token}.png`、`/media/avatar/{id}/{token}.png` 仍只按白名单与令牌读取，`CoverService` 走 `App::userDir($uid,'covers')`，`AvatarService::serve()` 走 `App::userDirPath($uid,'avatars')`；原始上传路径记在 `uploads.path`（仅审计用途，不参与访问）。

#### 12.3.2 禁止直接 HTTP / HTTPS 访问私有目录

- **部署隔离**：站点根始终是 `public/`（`php -S -t public public/router.php`），`storage/`、`src/`、`bin/`、`docs/` 不在 Web 根内。
- **路由层闸门（`public/router.php` 顶部）**：`/storage|src|bin|docs|node_modules|vendor` 前缀、任意路径段以 `.` 开头的隐藏文件 / 目录、`/config.php`、`/bootstrap.php`、`/start.bat`、`/stop.bat`、`README.md`、`composer.*` 一律 **404 纯文本**（`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`），在 `/api/*` 与静态文件判定之前执行——即使有人把 DocumentRoot 误设为项目根目录，也读不到 `storage/users` 或数据库。
- **Apache 兜底**：`storage/.htaccess` 与 `storage/users/.htaccess` 用 `mod_authz_core` `Require all denied`（兼容 `Order allow,deny / Deny from all`）+ `Options -Indexes -ExecCGI`；整目录复制部署也带着这两份文件。
- **Nginx**：文档明确要求 `location ^~ /storage { deny all; }`（`src/bin/docs` 同理）。
- **敏感文件**：`storage/.userdirs_v2` 是隐藏文件，同样被隐藏段规则拦截。

#### 12.3.3 全站过渡动画（`app.js` + `enhance.css` 第七轮段）

- **路由入场**：`render()` 创建 `.route-view` 后挂 `MutationObserver({childList:true})`，第一次有节点写入（同步渲染或异步数据回来后的 `innerHTML`）即加 `is-ready` 并断开监听；`finally` 里在路由序号仍有效时兜底补一次并 `stopProgress()`。CSS `.route-view.is-ready{animation:pageReveal .42s cubic-bezier(.22,.72,.24,1) backwards}`：`opacity 0→1`、`translate3d(0,16px,0)→none`，`backwards` 填充避免结束后残留 `transform`（防止 `.route-view` 成为 fixed 子元素的包含块而影响画室固定栏）。同一页面内的局部重绘不会再次触发。
- **工作台例外**：`.route-view.is-ready .editor-page[data-editor]{animation:editorFade .32s ease backwards}`，只淡入不位移，避免全屏画室工具栏抖动。
- **微交互**：`.site-nav a` 悬浮 `translateY(-1px)` / 按下 `scale(.97)`；`.btn` 统一缓动 + `:active` 下压 `translateY(1px) scale(.985)` 与阴影收缩；`.icon-btn:active scale(.92)`；`.pattern-card .pc-cover img:hover scale(1.055)`；`.bento-grid > * / .friend-card / .req-card / .sc-card` 统一缓动曲线。
- **首屏文案**：首页 `.hero-copy > *` 与安装页 `.install-wrap` 用 `softRise` 0.5s 依次上浮（`nth-child` 延迟 0.05/0.1/0.15s）；顶栏公告条 `.site-announce` 入场 `noticeDrop` 下滑；`.route-bar.is-active` 叠加 `routeGlow` 呼吸。
- **降级**：`@media (prefers-reduced-motion: reduce)` 显式对上述动画设 `animation:none`（`styles.css` 既有全局 `animation-duration:.001ms` 兜底）。

## 13. 管理员后台

- **接口入口**：`Api` 把所有 `/api/admin/*` 交给 `Admin::handle($method, $sub, $input)`；每个请求进 `handle()` 先 `Auth::requireAdmin()` 并执行 `Auth::releaseExpiredBans()`，确保到期封禁在后台操作前已恢复。
  - `GET /api/admin/overview`：运营概览统计卡（用户 / 管理员 / 图纸 / 近 7 天新增 / 获赞 / 消息等，另返回 `banned_users` 计数）、7 天新增趋势、存储占用（按用户排行前 6）、最近加入用户、最近更新图纸；
  - `/api/admin/users`：搜索、按角色/状态（`active / disabled / banned`）筛选、排序、分页；`userRow()` 统一输出 `banned_until, ban_reason, is_banned`；`PATCH /api/admin/users/{id}` 改昵称/简介/角色/状态/配额/重置密码（状态离开 `banned` 时清空封禁字段）；`DELETE` 删除用户（连带其图纸、封面、头像、原图、目录、会话、好友与通知等）；保护规则：不能停用/封禁/降级/删除当前登录管理员、至少保留一位管理员、不能删除自己；
  - `POST /api/admin/users/{id}/ban {days, reason}`：`days ∈ {0,1,3,7,30,90}`（0 永久，默认 7），`reason` 默认「违反社区规范」截 80 字；不可封禁自己（422）、已封禁返回 409 `already_banned`；写 `status='banned', banned_until, ban_reason` 并删除该用户全部 `sessions`，记审计 `admin.user.ban`，返回 `userRow`；
  - `POST /api/admin/users/{id}/unban`：非封禁状态 422；恢复 `status='active', banned_until=0, ban_reason=''`，记审计 `admin.user.unban`，返回 `userRow`；
  - `GET /api/admin/bans`：`bans()` 返回 `{items, total}`，按「永久优先、到期时间升序、新封禁优先」排序，每项为 `userRow` + `permanent`（`banned_until=0`）、`remaining` 秒、`reason` 别名；
  - `/api/admin/announcements`：`GET` 列表、`POST` 新建（标题、正文、语气、置顶、启用）；`PUT|PATCH|DELETE /api/admin/announcements/{id}` 编辑 / 快速切换 / 删除；由 `NoticeService` 校验（标题 1–40 字、正文 1–300 字、语气白名单、HTML 过滤），记审计 `admin.notice.create/update/delete`；
  - `/api/admin/patterns`：搜索、可见性筛选、`PATCH` 切换公开/私密（带隐私确认）、`DELETE`；停用与封禁用户的作品在广场与详情接口隐藏；
  - `/api/admin/storage`：展示各类目录占用、逻辑配额用量、用户存储排行；`POST /api/admin/maintenance` 清理过期会话与 2 小时前临时文件；
  - `/api/admin/logs`：分页审计日志（覆盖 `admin.user.ban/unban`、`admin.notice.*`、`room.*`、`login.fail` 等动作）；
  - `GET/PUT /api/admin/settings`：站点名称、标语、公告、开放注册、默认配额、上传上限、图纸最小/最大边长；写入 `settings` 后经 `Settings::applyToConfig()` 在下一请求生效。
- **前端（`admin.js`）**：`TABS` 新增「封禁列表」（`bans`，锁图标）与「发布管理」（`notices`，铃铛图标）；`ACTION_META` 为新动作补中文标签；`renderUsers` 状态列支持「已封禁」（显示到期时间/永久与原因），行操作新增 `[data-user-ban]` / `[data-user-unban]`，并新增状态筛选「已封禁」；`openBanModal(u)`（天数选择 `.adm-ban-day`、原因输入，`.modal-card.modal-user-ban`）、`unbanFlow(u)`（确认框后调 unban）；`renderBans` 调 `GET /api/admin/bans` 渲染表头（当前生效封禁数量）与表格列（用户 / 封禁原因 / 封禁时长·到期 / 最近登录 / 操作：`[data-user-unban]` 解封、`data-goto-user` 跳用户管理）；`renderNotices` 渲染 `.adm-notice-hero` 与列表（编辑/置顶/启用停用/删除），`openNoticeModal(item)` 为新建/编辑共用表单（`.modal-card.modal-notice`），保存成功后调 `syncPublicNotices()` 刷新 `state.config.announcements`、清 `pindou_notice_off` 并重绘顶栏，使当前页面立即看到新公告。
- **后台布局修正（`admin.css` + `enhance.css`）**：概览页统计卡与两行双列卡片保持等高满宽（`.adm-two-col` 两列 `align-items:stretch`，子卡片 `display:flex;flex-direction:column;height:100%`）；窄屏由 `enhance.css` 接管导航与表格折行。

---

## 14. 部署、多实例与环境变量

`config.php` 支持以下环境变量（便于正式部署、预发与隔离测试共存而互不污染数据）：

| 环境变量 | 默认 | 说明 |
| --- | --- | --- |
| `PINDOU_STORAGE` | `D:\Pdou\storage` | 数据根目录（数据库、secret.key、installed.lock、users、sessions、tmp） |
| `PINDOU_HOST` / `PINDOU_PORT` | `127.0.0.1` / `8188` | 站点主机与端口（仅用于推导 wsUrl 与启动脚本约定） |
| `PINDOU_WS_HOST` / `PINDOU_WS_PORT` | `127.0.0.1` / `8081` | 实时协作服务监听地址与端口 |
| `PINDOU_WS_URL` | 空（自动推导） | 对外 WebSocket 完整地址（如 `wss://pindou.example.com/ws`），写入 `config.php` 的 `ws_public_url`；填写后 `App::wsUrl()` 直接返回它，反向代理 / HTTPS 场景必配 |

**多实例示例（隔离测试用）**：
```powershell
# 实例 A（拷贝正式数据）
$env:PINDOU_STORAGE='D:\Pdou\storage\tmp\e2e-data'
php -S 127.0.0.1:8199 -t D:\Pdou\public D:\Pdou\public\router.php
$env:PINDOU_WS_PORT=8082; php D:\Pdou\bin\collab-server.php
# 实例 B（全新空库，走安装向导）
$env:PINDOU_STORAGE='D:\Pdou\storage\tmp\e2e-fresh'
php -S 127.0.0.1:8098 -t D:\Pdou\public D:\Pdou\public\router.php
```
> 注意：`Realtime::publish()` 读的是同一进程的 `ws_port` 配置（来自环境变量），所以隔离实例需要给 Web 与 collab **同时**设置对应的 `PINDOU_WS_PORT`。

**反向代理**：将 `/` 交给 PHP 站点（需支持 `router.php` 的 SPA 回落），`/media/*` 可缓存但注意 `?v=` 版本参数；WebSocket `/ws` 反代到 `127.0.0.1:8081` 并在 `config.php` 或环境变量 `PINDOU_WS_URL` 指定 `wss://域名/ws`。

**备份**：停机或低峰期复制整个 `D:\Pdou\storage`（SQLite 用 WAL 模式，最稳妥是拷贝 `pindou.sqlite` + `-wal` + `-shm` 或先 `PRAGMA wal_checkpoint(TRUNCATE)`）与 `docs`。恢复时覆盖回 `storage` 即可，`secret.key` 必须一起备份（丢失会使所有会话、房间票据和实时 publish 签名失效，需要重新登录/重新解锁）。

---

## 15. 安全要点与边界

- 所有写接口有身份/角色/归属校验：`ownPattern()`、`assertOwner()`、`assertFriend()`、`requireAdmin()`；前端隐藏按钮不替代后端校验。被后台封禁 / 停用的账号其作品在广场与详情接口隐藏。
- **写请求同源校验**（第 6 节）：`assertSameOrigin()` 默认拒绝无法证明同源的写请求，前端统一带 `X-Pindou-Api: 1`；跨站表单 / 跨源 fetch 分别被 `csrf_check` / `bad_origin` 拦截。
- **限流与锁定**（第 6 节）：注册、登录失败、画室 ops、聊天均有限流；账号被连续猜错 6 次在该 IP 锁定 10 分钟；登录失败写审计 `login.fail`。
- **账号封禁**：`users.status='banned'` + `banned_until/ban_reason`；封禁即清空会话；`Auth::current()` / `login()` 在读取时判定到期自动解封（`Auth::releaseExpiredBans`）；管理员不可封禁自己，至少保留一位管理员。
- **画室成员封禁**：`room_controls.banned_until`（0 未封、-1 永久、>0 到期）；`ops`、聊天、`realtime-ticket` 三处都校验 `RoomService::isBanned()`；解封后 `meta.room_unban` 让被解除者恢复编辑。
- 令牌/票据：协作邀请 `collab_token` 为 32 位十六进制；房间票据与实时票据均为 `base64url(payload) + '.' + HMAC-SHA256(secret)`，比较用 `hash_equals`；`secret.key` 权限 0600；房间票据绑定 `room_password_hash` 前缀，改密即失效。
- 输入清洗：标题/简介/标签/公告/封禁原因/离开留言等 `strip_tags` + 长度上限；聊天 `strip_tags` 合并空白；颜色值白名单；头像 URL 白名单；ops 索引与色板索引范围检查、批量上限 6000；一键完成 `auto-fill` 不再接收 `mode` / `color`（只接受 `client_id / token / room_ticket / guest_id / actor_*`），空白画布 / 已全部完成分别 422 `no_design / already_done`，并在事务内重新读取最新 `cells`、`progress`、`bead_colors` 防止并发覆盖；公告正文过滤 HTML。
- 防 XSS：前端所有用户内容渲染走 `esc()`；`ui.js` 的 `icon()` 只接受内置图标名；后端输出 JSON 不拼接 HTML。
- 文件隔离：上传文件名服务端生成，静态资源经过 `realpath` 前缀校验，`/media/*` 只按白名单正则提供；用户目录按 `storage/users/{用户名}_{id}_{注册时间}` 隔离（删除用户时按 `userDirCandidates()` 整目录清理）；`storage`、`src`、`bin`、`docs`、隐藏文件与根目录配置 / 脚本由 `router.php` 一律 404 拦截，并有 `storage/.htaccess`、`storage/users/.htaccess`（`Require all denied`）在 Apache 下兜底（详见 12.3.2）。
- SQL 注入：全部预处理绑定；排序字段等由服务端白名单映射；`RateLimiter::key()` 清洗桶名。
- 已知边界：`/api/config` 公开站点基本配置与公告（不含敏感字段）；限流为单库固定窗口，多机部署需改为共享缓存；匿名访客标识依赖本机 `guest_id`（可在浏览器端清除），仅影响画室临时身份而非登录安全。

---

## 16. 验证方式与结果（测试脚手架已清理，思路可复刻）

统一采用「隔离数据目录 + 独立端口（Web 8198 / WS 8098）」，不影响正式 8188 / 8081 与正式库；脚本为临时 Node 脚本（REST 断言 + 无头 Chrome CDP 驱动页面与截图），验证后已清理。

### 16.1 最新一轮（第七轮：存储目录命名与访问隔离 / 全站过渡动画 / 全息闪卡）

隔离脚本 `t7.mjs`（Node REST + 无头 Chrome CDP，48 项断言全部通过；隔离目录 `storage/tmp-e2e`、Web 8198、无头 Chrome 9333；正式 8188/8081 全程未停）：

- **存储目录**：全新安装 + 注册 `tester` 后创建 16×16 图纸（触发封面生成），`storage/users` 下出现 `tester_2_20261219-193646`（匹配 `^tester_\d+_\d{8}-\d{6}$`，内含 `covers/`），无纯数字目录；`GET /storage/users/<目录>/`、`/storage/users/<目录>/covers/x.png`、`/storage/pindou.sqlite`、`/storage/`、`/src/App.php`、`/storage/.userdirs_v2` 全部 **404**；`storage/.htaccess`、`storage/users/.htaccess` 存在；后台以管理员删除 `tester` 返回 200 且命名目录被整体删除（`/api/admin/users` 的 `storage.used` 正常统计为 10805）。
- **正式库迁移**：CLI 触发 `Db::pdo()` 后 `storage/users/1,2,3,4,11` → `demo_1_20261119-151539`、`xiaoman_2_20261120-151539`、`ali_3_20261121-151539`、`lulu_4_20261122-151539`、`rain_11_20261219-155332`；`storage/.userdirs_v2` 写入；迁移后 `/media/cover/cbd51aaa….png` 200（19,753B）、`/media/avatar/11/71206461….png` 200（79,164B）正常；`/storage/users/rain_11_20261219-155332/`、`/src/App.php`、`/.htaccess` 经正式 8188 访问均 404，首页 200。
- **页面过渡**：打开首页后 `.route-view.is-ready .home-page` 出现，计算样式 `animationName=pageReveal`、`duration=0.42s`；点击导航 `/explore` 后新 `.route-view` 重新带 `is-ready`，`getAnimations()` 中可见 `pageReveal` 正在播放；全流程无页面报错；桌面截图 `shot-home.png` 正常。
- **全息闪卡导出**：详情页 `.cheat-stamp.is-clean` 正向印章保留；打开导出弹窗文案不含「作弊补全 / 成就已锁定 / 会盖上」，明确「不会印任何成就或作弊标记」；默认下载 `奶棕小熊_闪卡.html`（解码前 98KB，文件 73KB）含 `url("data:image/png;base64,…` 内嵌画面、`wall-r` 卡砖、`flipBtn`、`rotateY(180deg)` 背面、`NO.0001`，**不含**「作弊 / 成就已锁定 / CHEAT / 纯手工成就 / 已达成」；选择 PNG 后下载 `奶棕小熊_闪卡.png`，PNG 头校验 **1080×1512**（1.32MB）；对 `auto_filled=true` 的图纸（`POST /api/patterns/{cheatId}/auto-fill {mode:'nearest'}` 填 60 格成功）导出 HTML 同样干净（31KB 文件、无任何作弊字样），其详情页 `.cheat-stamp.is-cheat` 仍保留站内提示。
- **离线打开闪卡**：`file:///D:/Pdou/storage/tmp-e2e/dl/card.html` 加载成功；`.card` 计算 `transform` 为 `matrix3d(...)`，包围盒 382×546（比例 0.699≈1:1.4）；`.art-img` 背景以 `url("data:image/png` 开头；鼠标拖动后内联 transform 由 `rotateX(-8deg) rotateY(-14deg)` → `rotateX(2.88deg) rotateY(26.32deg)`，指针位置写入 `--mx`；点「翻面」后 `rotateY(206.22deg)`，背面可见（宽 350、含「豆纸铺」）；点「居中」后回到正面（`rotateX(-8deg) rotateY(346deg)`，-14° 等价）；轻点卡面后 `rotateY(523.24deg)` 再次翻面；卡片页面 0 JS 报错；手机视口 390×844 下卡片 302×432、`top 170 / bottom 602`、`scrollWidth=390` 完整可见无横向溢出。
- **收尾**：全量 `php -l`（26 个 PHP）与 `node --check`（17 个 JS）通过；隔离 Web / Chrome 停止，`storage/tmp-e2e`、`storage/tmp-chrome`、`storage/tmp/t7.*` 清理。

### 16.2 第六轮（一键填满作弊标记 / 拼豆闪卡初版）

- **接口回归（隔离库 Node REST 断言 18 项全通过）**：登录；新建 10×10 图纸 `auto_filled=false / auto_fill_at=0`；`auto-fill {mode:'color',color:77}` 200 且 `filled=80`、全部 100 格非空、其中 80 格为 77 号色；`GET /patterns/{id}` 返回 `auto_filled=true` 与首次时间；再次 `auto-fill` → 422 `already_full`；`ops` 擦除 3 格后 `auto_filled/auto_fill_at` 保持不变、`beads=97`；`GET ops?after=0` 与 `after=rev` 均带标记；`duplicate` 返回副本 `auto_filled=true` 且 `auto_fill_at` 相同；公开图纸由另一用户 `fork` 同样继承 `auto_filled/auto_fill_at`；新空图 `nearest` → 422 `empty_canvas`、`color` 缺省 / 非法 → 400；8×8 局部 4 格同色就近扩散 → `filled=60` 全图统一为该色；新建干净图纸保持 `auto_filled=false`。
- **无头 Chrome CDP 端到端（67 项断言通过 + 1 项断言仅因 `fmtNum(8400)` 显示为 `8,400` 与测试字符串不匹配，界面实际正确显示「8,400 个空格子」；全流程 0 JS/控制台报错）**：
  - 入口：初始 `[data-auto-fill]` 可用、`[data-cheat-chip]` 隐藏、导出菜单含 `[data-export-flashcard]`；
  - 弹窗：20×20 小熊图（174 颗 / 226 空格）展示 272 个颜色圆点、Minecraft 警告全文、统一颜色 ↔ 就近扩散切换时颜色面板显隐正确、选色激活状态正确；
  - 填满：统一颜色（背景色）填满 400 格、`auto_filled=true`、`auto_fill_at` 写入、封面与 UI 同步；顶栏红色徽标「作弊补全 · 成就已锁定」出现，title 说明永久锁定；按钮变虚线并因无空格自动禁用；步骤面板出现「一键填满 · 补全 226 格（作弊补全）」；本端仅 1 条成功 toast；
  - 永久性：擦除 1 格（399 颗）→ 撤销擦除 → 撤销填满（回到 174 颗，徽标仍在、按钮恢复可用）→ 重做填满（400 颗，标记保持）；
  - 闪卡：画室导出弹窗 `.fc-note.is-cheat` 正确；默认 HTML 下载捕获内容（约 125KB）含 `作弊补全 · CHEAT SAVE`、`fc-seal is-cheat`、`NO.0001`、`@admin`、`20×20`、`data:image/png;base64,`，不含「纯手工成就 / HANDMADE」印章；用 `file://` 离线打开渲染正常、内嵌画面 `naturalWidth=568`、印章文案正确，鼠标移到右上后 `transform` 变为 `matrix3d(...)`（`--ry=6.19deg, --rx=5.32deg, --mx=94.2%`）；选择图片导出得到 1080×1512 PNG（约 1.23MB）；
  - 豆仓与详情：`/studio` 卡片为小熊图显示 `.badge.is-cheat`「作弊补全」、干净图不显示；发布后 `/pattern/1` 显示 `.cheat-stamp.is-cheat` 与「导出闪卡」按钮，弹窗提示作弊印章；干净图 `/pattern/4` 显示 `.cheat-stamp.is-clean`「纯手工制作」，其闪卡 HTML（约 62KB）与离线打开均为绿色金印「纯手工成就 · 已达成 / 手工制作 · HANDMADE」，不含作弊字样；
  - 多人实时：另一登录用户（`collab2`）经邀请链接进入 16×16 图纸画室（112 颗 / 144 空格），主人选「智能补全」后 256 格全部填满；访客端约 1 秒内经 WS `reset` 出现作弊徽标，toast 显示「admin 使用了『一键填满』，图纸已填满并永久标记为作弊补全（纯手工成就已锁定）」；
  - 大图分批：100×100（1,600 颗 / 8,400 空格）一键填满后撤销，前端分 6,000 + 2,400 两批保存成功，`beads` 回到 1,600，`auto_filled=true`、`auto_fill_at` 不变，保存状态「已保存」，无 JS 报错；
  - 手机 390×844：页面无横向溢出、顶栏一键填满可见；填满弹窗宽 370 高 790 在屏幕内、不溢出。
- 收尾：全量 `php -l` 26 个 PHP 文件、`node --check` 17 个 JS 模块全部通过；隔离实例（8198 / 8098）、无头 Chrome 与 `storage/tmp-*` 已清理；正式 8188 / 8081 未受影响且无需重启。

### 16.3 第五轮（PRO 成图还原度 / 豆仓协作徽标）

- **PRO 生成与保存**：隔离库自定义 116×73 上传 1920×1212 原图 → 标准/清晰/极致清晰（旧）预览均为 116×73、8,468 颗；点「极致清晰」弹确认、取消保持原档；确认后 377ms 出 232×146、33,872 颗、108 色、`清晰度 · 极致清晰 PRO`、提示「基准尺寸 116×73 → PRO 超采样 232×146…约 4 倍…48 块小板」；保存后后端 `width=232, height=146, beads=33872, colors_count=108`，画室正常打开；再切回「清晰」正确恢复 116×73 / 8,468 颗 / `清晰度 · 清晰`。
- **还原度量化**（每格中心色 vs 原图居中裁切缩到同格数的像素，统计 R/G/B 平均绝对差）：清晰 116×73 → MAE 9.57、RMSE 17.37、接近原图（通道平均差 <12）格子 80.5%；PRO 232×146 → MAE 5.18、RMSE 10.97、85.1%（误差约降一半，成图白底保持白、发色更接近原图）。
- **协作徽标与在线状态**：仅主人在线「可协作」→ 访客 `POST /api/patterns/1/presence` 后豆仓轮询自动更新为「正在多人协作」→ 主人 `leave {mode:'exit', policy:'freeze'}` 后「正在多人协作冻结中」→ 访客 `presence-leave` + 主人 `room-return` 后回到「可协作」；`/api/patterns/live` 返回 `live_total/live_others`（访客离开后 `1/0`）；被请出者再上报 presence 返回 403 `{code:'kicked'}`、不计在线，`room-unban` 后恢复；桌面 1440 截图确认徽标样式（脉冲圆点 / 虚线框），全流程控制台 0 报错。
- 收尾：`php -l` 26 个 PHP 文件、`node --check` 16 个 JS 模块通过；隔离进程与 `storage/tmp-*` 临时产物已清理。

### 16.4 第四轮（安全 / 后台 / 画室离开 / 极致清晰 / 手机端）

- **接口回归 76 项全通过（全新隔离库，从安装开始跑）**：同源头与 CSRF（无自定义头且无来源 403、跨站 Origin 403）、注册限流、登录失败 6 次锁定 429 且其它账号不受影响、账号封禁（清会话、登录 403 `banned`、重复封禁 409、不可封自己、到期自动解封、手动解封）、公告 CRUD / 置顶 / 启用停用 / 前台列表 / HTML 过滤、画室按分钟数请出（含原因）→ 封禁列表 → 解除、被请出者 ops / 聊天 / 实时票据均被拒、主人离开 `mode(exit|away) × policy(allow|freeze|close) × notify(system|popup|none)` 与系统消息 / `room_notices` 生成、`room-return` 恢复与广播、私聊越权防护（非好友 403、第三人不可读）等。
- **页面截图走查（桌面 + 手机，控制台 0 报错）**：
  - 后台：概览、用户管理（已封禁徽章、到期/永久、原因、解封按钮）、封禁列表、发布管理与公告编辑弹窗、封禁用户弹窗；
  - 前台：公告条与多条公告列表弹窗、好友页新版式（桌面两栏 / 手机单列 / 顶栏菜单展开）、画室桌面与手机、成员管理内封禁列表、独立封禁列表弹窗（手机）、离开弹窗桌面三栏与手机单列且底部按钮固定可见（确认退出后真实跳转 `/studio/1 → /studio`，暂离/取消留在原地）、强制阅读弹窗首次弹出且重载不重复、创建页四档清晰度与「极致清晰」警告确认弹窗、手机创建参数页；
  - 回归：toast 去重最多 3 条、图片头像与页面横向溢出检查。
- 收尾全量 `php -l` 26 个 PHP 文件、`node --check` 16 个 JS 模块全部通过。

### 16.5 更早轮次（回归保留）

1. 安装向导与后台布局（10 项）：未安装 503 闸门、环境检查、表单校验、安装成功写锁/管理员/设置、概览对齐等高、无横向溢出。
2. 接口级（16 项）：注册、8 种样式校验/切换、ID 搜索、非好友 403、申请→通知→接受→系统气泡、私聊未读/已读、分享豆仓/图纸、通知已读、用户主页、房间密码/错密码/伪造票据、实时票据头像与 actor_key、禁言/解除、请出、冻结/只读/主人回来自动解冻、关闭协作降级 viewer、解除好友再申请。
3. 创建页（5 项）：1080×680 上传推荐 87×55、预览不压扁、高分辨率、8 样式切换画布变化、缩略图非空、生成保存进入画室。
4. 双人画室（12 项）：头像即时刷新、带密码进入、成员/聊天图片头像、仅主人可见管理按钮、禁言 UI 禁用/解除、步骤面板删除此步/撤到此处/恢复到此处/撤回重做、样式切换双方重绘与封面 URL 变化、离开弹窗、冻结/解冻、关闭房间后访客只读且聊天禁用、请出后只读且重进被拒、无脚本错误。
5. 社交（9 项）：ID 搜索加好友带留言、接受方角标与旧按钮消失、通过通知、私聊加入气泡与双向实时文本、分享豆仓/图纸卡片及链接、用户主页、图纸详情操作、解除好友、无脚本错误。

---

## 17. 色号图纸与 PNG 两种版式（第八轮提出；第九轮起画室不再切换视图，色号图纸仅作为导出功能保留）

> 第九轮调整（见 §19）：画室去掉「色号图纸 / 豆子效果」视图切换与 `V` 快捷键，画布只画豆子且不印任何色号；`drawChartCell` / `fitCodeFont` / `codeInkFor` 与 `exportPatternPng` 的 `chart` 分支保留，用于「导出 PNG → 色号图纸」单独做打印对照图纸。下面 17.1 的绘制原语与 17.4 的导出验证仍有效；17.2 的画室视图部分（`viewMode` / `.ed-viewmode` / `chartAutoZoom` / `wrap.dataset.displayMode`）已被 §19 移除。

产品定位：**拼豆为主，色号图纸是辅助拼豆的对照图纸**。两者共用同一份 `cells` 数据、同一套 `palette`，只是「画法」不同，视图切换与导出选择都不改变数据模型；豆仓、详情、闪卡、广场封面与协作画室中他人的主视觉保持豆子效果。

### 17.1 `pixel.js`：色号图纸的绘制原语

- `codeInkFor(hex)`：按 WCAG 相对亮度（`relativeLum`）比较深墨 `#3F2A1D` 与奶白 `#FFFBF3` 与底色的对比度，取更高者，保证浅色豆（如 `P13` 奶白、`C29`）用深字、深色豆用浅字。
- `fitCodeFont(g, code, cell, ratio = 0.86, weight = 700)`：字族 `CODE_FONT = "Bahnschrift", "DIN Alternate", "Arial Narrow", "Helvetica Neue", Arial, sans-serif`；初始字号 `cell * 0.36`，若测量宽度超过 `cell * ratio` 则按比例缩小（保证 3 位色号也能塞进格子），返回最终像素字号。
- `drawChartCell(g, x, y, cell, col, showCode = true)`：
  - 整格铺基色 `fillRect(x, y, cell + 0.4, cell + 0.4)`（多出的 0.4px 防止格线间出现纸色细缝）；
  - 仅当 `cell >= 9`、`showCode` 为真且色号非空时绘制色号：`fitCodeFont(..., 0.86, 700)`，若最终字号 `< 6.1` 则自动省略（小格不糊成一团）；文字居中 `x + cell/2, y + cell/2 + max(0.4, font * 0.04)`；
  - 返回是否真的画出了色号（供测试与调用方判断「字号自适应隐藏」）。
- `drawPatternCell(g, ...)`：8 种豆子样式的成品画法不变；其内部的 `drawCode` 也改用 `fitCodeFont(..., 0.82)` + `codeInkFor`，`flat` 样式在 `showCode` 时直接委托 `drawChartCell`，着色器/导出与画室视图的色号外观保持一致。
- `renderPatternArt(canvas, pattern, options)`：
  - `chart = options.chart === true || style === 'flat'`；图纸模式底纹 `#FFFDF8`，不画豆子底格（`if (!chart) drawGridLines(false)`）；
  - 每格 `chart ? drawChartCell(..., showCodes) : drawPatternCell(...)`；
  - `drawGridLines(over)`：豆子模式下格线铺在豆子**下面**（`rgba(63,42,29,0.09)`）+ 29 格分板虚线 `0.3`；色号图纸模式下格线压在色块**上面**——细线 `rgba(63,42,29,0.13)`、每 5 格计数线 `rgba(63,42,29,0.28)`（跳过 29 倍数处）、29×29 分板虚线 `rgba(63,42,29,0.55)` 线宽 1.6 dash `[5,4]`、外框 `strokeRect(ox+0.8, oy+0.8, gw-1.6, gh-1.6)` `rgba(63,42,29,0.62)`；图纸模式不画空格子占位点。
- `exportPatternPng(pattern, { palette, scale, showCodes, withFrame, style })`：`style = 'flat'` 走色号图纸，`bead`（或未传且图案无样式时）走豆子效果；默认 `showCodes = true`。导出每格像素 `max(9, min(3800/maxDim, max(9, min(26, floor(1860/maxDim))) * scale))`，例如 48×48 2× → cell = 52、画布 2644×2760。文件名为 `{标题}_{W}x{H}[_{scale}x]_{纯图纸|图纸}.png`。

### 17.2 `editor.js`：画室双视图

- 状态：`VIEW_MODE_KEY = 'pindou_editor_view'`（`localStorage` 存 `'chart' | 'bead'`，默认 `'chart'`）；`CHART_MIN_CELL = 22`、`CHART_MAX_AUTO_ZOOM = 2.5`。视图是**本地显示偏好**，不写库、不同步给房间其他成员。
- `chartAutoZoom() = clamp(CHART_MIN_CELL / view.fit, 1, CHART_MAX_AUTO_ZOOM)`：`resizeCanvas()` 首次按视图设置 `tool.zoom`——图纸模式尽量让格宽达到 22px 保证色号可读（常见 48×48 桌面约 128%），豆子模式为 100%。
- `setViewMode(next, { force, keepZoom })`：切换后写 `localStorage`、按需重设缩放、重绘并 `renderViewMode()`；`renderViewMode()` 更新 `[data-view-mode]` 按钮的 `.is-active` / `aria-pressed`，并写 **`wrap.dataset.displayMode = viewMode`**（注意不是 `dataset.viewMode`，否则会覆盖 `[data-canvas-wrap]` 上的按钮选择器属性）。
- `draw()`：`chartMode = viewMode === 'chart'`：
  - 底板 `#FFFDF8`（图纸）/ `#F9F2E6`（豆子）；空格子在图纸模式画更小更淡的定位点；
  - 格子 `chartMode ? drawChartCell(g, x, y, cell, styleOf(idx), true) : drawPatternCell(g, x, y, cell, styleOf(idx), false)`；
  - 网格：图纸模式画细网格 + 5 格计数线 + 29 格分板虚线 + 外框；豆子模式保持原样；
  - 悬停高亮在图纸模式下先描一圈 `rgba(255,253,248,0.95)` 再画主题色框，避免被色块吞掉；
  - `updateHoverInfo()` 无悬停时按模式给出提示（图纸：「色号图纸：每格色块 + 色号 · 滚轮缩放看色号 · 按 V 切换豆子效果」）。
- 交互：右上角 `.ed-viewmode` 分段按钮 `[data-view-mode="chart"]`「色号图纸」/ `[data-view-mode="bead"]`「豆子效果」；快捷键 `V` 切换；「适应画面」`fitView()` 回到 100%（格宽小于 ~9–15px 时色号按字号规则自动隐藏，放大后重现）。
- 导出弹窗 `openPngDialog()`：`.export-style-row[data-png-styles]` 两个单选项 `.export-opt[data-png-style="flat"|"bead"]`（默认 `flat`「色号图纸」；`bead`「豆子效果」），`styleKey` 与倍率、色号复选、标题底纹复选互不影响；点 `[data-png-go]` 时 `style = styleKey === 'bead' ? normalizeCellStyle(pattern.cell_style) : 'flat'`，调用 `exportPatternPng(..., { palette, scale, showCodes, withFrame, style })`。

### 17.3 样式（`enhance.css`）

`.ed-viewmode` 绝对定位在 `.ed-canvas-wrap` 右上角 14px，2px 墨色描边、圆角 14px 的奶油分段按钮，`.is-active` 深底奶字；`.export-style-row` 两列 grid，`.export-opt b` 图标与文字对齐；`<=560px` 缩小内边距并改为单列。

### 17.4 验证（脚本 `t8.mjs`，48/48 通过）

隔离数据目录（`storage/tmp-e2e`）+ 8198/8098 + 无头 Chrome 9333，通过 CDP `Network.setCacheDisabled` 避免旧缓存干扰；像素采样取格子中心区域与基色色距 > 70 视为「字迹像素」。覆盖：默认视图与自动缩放 128%、色号深浅自适应与 3 位色号填充度、5 格计数线/29 格虚线/外框、空格底纸与定位点、17px 仍印迷你色号而 14px 隐藏、25.6px 更清晰、`fitView` 100% 重现、按钮与 `V` 键切换、刷新持久化、豆子效果保持穿线孔、图纸视图下点击编辑自动保存并落库（悬停时先把鼠标移出画布再采样，避免高亮框污染像素）、PNG 两种版式与关闭色号（2644×2760、标题/信息行/底部说明）、手机 390×844 按钮不遮挡与色号可读、桌面与手机控制台 0 报错。

---

## 18. 安卓 App（`mobile/`，React Native + Expo）

### 18.1 形态与依赖

`mobile/` 是独立 Expo 工程（SDK 58；React Native 0.88 / React 19），**不参与网站运行**，也不被 PHP 站点引用。核心依赖：`react-native-webview`、`@react-native-async-storage/async-storage`、`expo-file-system`（新版 `File`/`Directory`/`Paths` API）、`expo-sharing`、`expo-splash-screen`、`react-native-safe-area-context`、`expo-build-properties`。应用名「豆纸铺」，`slug: pindou`，Android 包名 `com.douzhipu.pindou`，`scheme: pindou`。

### 18.2 页面结构（`App.js` 单文件）

- **启动**：模块顶层 `SplashScreen.preventAutoHideAsync()`；从 AsyncStorage 读 `pindou.baseUrl`，读取完成（无论成败）后 `hideAsync()`。未设地址时显示「地址设置页」。
- **地址设置页 `SetupScreen`**：说明豆纸铺是自托管站点；`TextInput` 填地址（`http://192.168.1.5:8188` 或 `https://域名`），`normalizeBaseUrl()` 自动补 `http://`、去尾斜杠、校验 host 与协议；保存到 AsyncStorage 后 `setWebKey(k+1)` 强制重建 WebView 加载；失败页可「换个地址」并保留原地址作初始值。
- **主界面**：`SafeAreaView`（top/left/right/bottom）+ 46px 顶栏（品牌圆点、标题、当前 host、加载时的小转圈、「刷新」「地址」按钮）+ 全屏 `WebView`。
- **WebView 参数**：`originWhitelist=['*']`、`javaScriptEnabled`、`domStorageEnabled`、`allowFileAccess`、`allowsBackForwardNavigationGestures`、`allowsInlineMediaPlayback`、`setSupportMultipleWindows={false}`、`mixedContentMode="always"`、`textZoom={100}`（防止系统字体缩放破坏画布布局）。
- **导航策略 `onShouldStartLoadWithRequest`**：`about:/data:/blob:/javascript:` 放行；同源（`baseUrl` 前缀或 `origin/`）放行；`http(s)/mailto/tel` 外链交给 `Linking.openURL`；其余拦截。
- **错误与重试**：`onError` / `onHttpError(5xx)` 记录描述并显示奶油色遮罩卡片「连不上豆纸铺」+ 当前地址 + 原因 + 排查提示 + 「重试 / 换个地址」；`onLoadStart` 清错误并显示加载态。
- **安卓返回键**：`BackHandler`——在地址设置页时返回画布，网页 `canGoBack` 时 `webRef.goBack()`，否则默认退出。
- **导出桥（关键）**：网页的 PNG / `.pindou.json` / 闪卡 HTML 都经 `downloadBlob()` 生成 `blob:` URL 再点 `<a download>`，安卓 WebView 不支持 blob 下载。`injectedJavaScript` 注入 `DOWNLOAD_BRIDGE` 覆盖 `HTMLAnchorElement.prototype.click`：只拦截带 `download` 属性的 `blob:`/`data:` 链接，`fetch` 取 Blob → `FileReader.readAsDataURL` → 通过 `window.ReactNativeWebView.postMessage({type:'pindou-download', filename, mime, data})` 发回原生；非 blob 链接维持原行为；错误回传 `pindou-download-error` 用 Toast 提示。原生侧 `handleMessage`：在 `Paths.cache/pindou-exports/` 创建目录，`new File(dir, sanitizeFileName(name))`、`file.write(base64, { encoding: 'base64' })`，随后 `Sharing.isAvailableAsync()` → `Sharing.shareAsync(file.uri, { mimeType, dialogTitle, UTI })` 唤起系统分享面板（保存相册 / 文件 / 发好友）；不可用时弹窗告知缓存路径。
- **文件上传**：创建页照片、头像/封面、导入 `.pindou.json` 仍是网页原生 `<input type="file">`，由 `react-native-webview` 的 `onShowFileChooser` 调起系统选择器（无需额外权限）。

### 18.3 工程配置

- `app.json`：`name: 豆纸铺`、`slug: pindou`、`icon: ./assets/icon.png`、`scheme: pindou`；`android.package = com.douzhipu.pindou`、`versionCode: 1`、`softwareKeyboardLayoutMode: resize`、adaptiveIcon 背景 `#FFF9EF` + foreground/background/monochrome 三图（由网站 `favicon.svg` 风格用 GD 重绘：奶油底六颗彩豆围一颗带孔深色中心豆）；`plugins`：`expo-sharing`、`["expo-build-properties", { android: { usesCleartextTraffic: true } }]`（局域网明文 HTTP 必需）、`["expo-splash-screen", { image: ./assets/splash-icon.png, imageWidth: 176, resizeMode: contain, backgroundColor: #FFF9EF }]`。
- `package.json`：`pindou-mobile`，脚本 `start` / `android` / `run:android` / `prebuild:android` / `export:android` / `doctor` / `ios` / `web`。
- 图标与启动图：`mobile/assets/{icon,android-icon-foreground,android-icon-background,android-icon-monochrome,splash-icon,favicon}.png`，均为 D 盘内临时 GD 脚本生成，脚本已删除；改图后重新 prebuild/打包生效。
- 局域网访问辅助：新增 `bin/start-web-lan.bat`（`PINDOU_HOST=0.0.0.0` + `php -S 0.0.0.0:8188`）与 `bin/start-collab-lan.bat`（`PINDOU_WS_HOST=0.0.0.0`，实时服务监听 0.0.0.0:8081）。Web 端 `App::wsUrl()` 会用请求的 `HTTP_HOST` 推导 WS 地址，所以手机拿到的是 `ws://<电脑局域网IP>:8081/ws`；`Realtime::publish()` 从 PHP 连本机仍走 `127.0.0.1:8081`。默认 `start.bat` / `bin\start-*.bat` 保持仅 127.0.0.1 不变。

### 18.4 已验证 / 未验证

- 通过：`node --check index.js`；`npx expo export --platform android`（Metro 638 modules，产出 Hermes `.hbc`）；`npx expo config --type prebuild --json`（name 豆纸铺 / slug pindou / package com.douzhipu.pindou / adaptiveIcon `#FFF9EF`）；`npx expo prebuild --platform android --no-install` 生成的 `AndroidManifest.xml` 确认 `android:usesCleartextTraffic="true"`、`applicationId/namespace = com.douzhipu.pindou`、`android/app/src/main/res/values/colors.xml` 的 `splashscreen_background=#FFF9EF`（验证后删除了 `android/` 与 `dist/`）；`npx expo-doctor` 20/20 通过；`package-lock.json` 项目名已同步为 `pindou-mobile`。
- 未验证（本机无 Android SDK/模拟器）：真机/模拟器安装运行、WebView 内导出→系统分享链路、`<input type=file>` 相册选图、触摸绘制与缩放、Splash 与自适应图标真机观感。首次 `npm run run:android` 时需按 `mobile/README.md` 的清单实测一遍。
- npm 审计提示 Expo 依赖链有 3 个 moderate 级别告警，未处理（不影响构建，待上游更新）。

---

## 19. 第九轮：云拼豆主视觉（画布不再印色号 + 立体豆子渲染）

用户方向：**「我们主要做的是云拼豆，拼豆为主；图纸可以单独做」**——画室是大家一起把豆子拼上去的地方，格子看起来必须像已经/正在拼的豆子，而不是一张印着色号的平面图纸；印色号的色号图纸只作为「导出 PNG」里的一个独立版式。

### 19.1 画室：移除色号图纸视图

`public/assets/js/editor.js`：

- 删除 `VIEW_MODE_KEY`、`CHART_MIN_CELL`、`CHART_MAX_AUTO_ZOOM`、`viewMode`、`chartAutoZoom()`、`setViewMode()`、`renderViewMode()`、`wrap.dataset.displayMode`、`.ed-viewmode` 按钮（`[data-view-mode]`）、`V` 快捷键与 `drawChartCell` 导入；`resizeCanvas()` 首次固定 `tool.zoom = 1`（100% 适应画面，不再自动放大到 22px 格宽）。
- `draw()`：单一豆子分支——底板 `#F9F2E6`、空格定位点 `rgba(150,118,86,0.26)`（cell ≥ 8）、每格 `drawPatternCell(g, ox + ix*cell, y, cell, styleOf(idx), cellStyle, false)`（`cellStyle = normalizeCellStyle(pattern.cell_style)`，8 种样式均可）；网格线回到「铺在豆子底下」的细格线（0.075）+ 29 格分板虚线（0.34，dash 5,4）+ 外框（0.5）；悬停格统一使用浅色垫底 + 墨色/红色（橡皮）/ 虚线（填充）描边，深色豆子上也清晰。
- 提示条：无悬停时显示「把一颗颗豆子拼上去 · 按住拖动连续涂色 · 滚轮缩放 · 空格拖动画面 · 右键擦除」；有悬停时仍显示行列与色号名称（信息条，不是画布内容）。样式选择弹窗说明同步改为「画室画布、豆子效果导出、封面、闪卡和创作广场一起用新样式」。
- `public/assets/css/enhance.css`：删除全部 `.ed-viewmode*` 规则，保留 `.export-style-row*` 与 `<=560px` 单列适配。

### 19.2 导出 PNG：豆子效果（默认） / 色号图纸（单独做图纸）

- `openPngDialog()` 版式值从 `flat|bead` 改为 `bead|chart`，**默认 `bead`（豆子效果）**；「色号图纸」说明为「单独做图纸：色块 + 色号 + 网格线，打印对照拼」；「在每个格子上标注色号」复选行只在选中色号图纸时显示（`[data-png-codes-row]` 内联 `display` 切换）。
- 提交：`exportPatternPng(currentPattern(), { palette, scale, showCodes: chart ? showCodes : false, withFrame, chart, style: chart ? 'chart' : normalizeCellStyle(pattern.cell_style) })`。
- `public/assets/js/pixel.js` 的 `exportPatternPng()`：`chart = options.chart === true || options.style === 'chart'`；`style` 不再把 `flat` 当作色号图纸（`flat` 现为「像素方格」豆子样式，按豆子效果正常导出）；`showCodes = chart && options.showCodes !== false`；标题右侧 `豆纸铺 · 拼豆色号图纸 / 拼豆效果图`、副标题与底部说明按版式切换、文件名 `…_图纸.png` / `…_纯图纸.png`（色号图纸）与 `…_豆子效果.png` / `…_纯豆子效果.png`（豆子效果）。
- `renderPatternArt()`：`chart = options.chart === true || options.style === 'chart'`（不再 `|| style === 'flat'`）；`flat` 样式走 `drawPatternCell` 的像素方格分支；色号图纸仍由 `drawChartCell`（`codeInkFor` + `fitCodeFont`，`cell >= 9` 且字号 ≥ 6.1）绘制，验证其 cell 40 渲染正常。

### 19.3 立体拼豆（`drawPatternCell` 默认 `bead` 分支重写）

按格宽三档分级，兼顾观感与性能：

| 格宽 cell | 画法 |
| --- | --- |
| `< 6.5px` | 极小格（PRO 大图预览、小尺寸导出）：填满豆子本色圆形 `r = 0.5 cell`，不描边，避免整图压暗发灰 |
| `6.5–10.9px` | 中景小豆：轻量接触阴影椭圆 + 豆身圆（`R = 0.46 cell`）+ 高光片（cell ≥ 8）+ 外沿细描边 + 穿线孔（外环 `rim`、孔心 `#F8EFE1`，`holeR = 0.4R`、`holeIn = 0.6 holeR`） |
| `>= 11px` | 近景立体豆：`paintRichBead()` —— ① 接触阴影 `rgba(50,32,16,0.18)`；② `createRadialGradient` 豆身（左上 `shadeHex(base, hlAmt)` → `base` → 右下 `rim`，暗色 hlAmt=0.24、常规 0.42，避免纯黑豆发灰）；③ 外沿描边 `rgbaOf(rim, 0.8)`；④ 高光柔光片（按底色亮度 alpha 0.5/0.82）+ 左上弧形亮边（`rgba(255,255,255,0.3/0.45)`，角 1.08π–1.46π）+ 小白点；⑤ 穿线孔：深色孔壁环、孔底纸色 `#F8EFE1`、右下受光内壁弧（clip 在孔环内）、孔底左上阴影弧（clip 在孔内） |

- **离屏精灵缓存 `richBeadSprite()`**：键为 `base|rim|q`，`q = max(11, round(cell*2)/2)`（0.5px 量化）；精灵 canvas 像素为 `ceil(q*2)`（2× 绘制 → 高分屏 1:1 锐利、1× 屏缩小平滑），`paintRichBead(sg, q, q/2, q/2, col)` 只画一次；上限 `BEAD_SPRITE_LIMIT = 2400`，超出整表清空重建；`drawPatternCell` 以 `(cell - q)/2` 居中 `drawImage`，保持与原网格对齐。`typeof document === 'undefined'` 时降级直接绘制。
- 其余 7 种样式（flat / dot / ring / square / diamond / hex / cross）未改；`flat` 样式在画布与非色号导出中为像素方格（顶部 10% 提亮 + 底部 8% 暗边，cell ≥ 9）。

### 19.4 验证

- **画室实机烟测**（正式库只读拷贝到 `storage/tmp-e2e`，隔离 Web 8198，无头 Chrome CDP 9334）：登录 `demo` → 打开 `/studio/1`（48×48 小熊，2304 颗）→ 无 `[data-view-mode]` / `.ed-viewmode`、无 `wrap.dataset.displayMode`、页面文本不含「色号图纸」、缩放标签 100%；首屏画布采样 6,391 种颜色（立体豆渐变/阴影）、7 次点击放大到 402% 后 5,577 种；悬停提示「第 24 行 · 第 25 列 · G16 焦糖棕」；切橡皮点击中心豆子后步骤徽标 1、`[data-save-state]` 显示「已保存」、`/api/patterns/1/ops?after=0` 的 `revision` 由 1 变 2；控制台与异常 0 条；截图确认 100% 与 402% 豆子外观。
- **静态渲染走查**（临时页 + 无头 Chrome 截图，已删）：`cell 96` 近景（白/纯黑/灰/橙/蓝/粉各色高光、孔洞、阴影正常）、48×48 `size 760`（cell≈15 精灵缓存，整体色调未被压暗）、`cell 11 / 8 / 6` 中景与极小格、`chart cell 40` 色号图纸（色号、网格、计数线正常）、`style='flat', chart=false` 走像素方格。
- **导出函数回归**（无头浏览器执行 5 组，0 异常）：`导出检查_48x48_豆子效果.png`、`导出检查_48x48_图纸.png`（带色号）、`导出检查_48x48_图纸.png`（关色号）、`导出检查_48x48_2x_纯豆子效果.png`、`导出检查_48x48_豆子效果.png`（`flat` 样式）。
- 收尾：`node --check` 17 个 JS 全通过；测试副本、临时页、无头 Chrome（9334）、静态预览服务（8197）与隔离 Web（8198）均已清理/关闭；正式服务 8188/8081 保持运行（测试期间曾误停一次，已立即用 `bin\start-web.bat` 与 `bin\start-collab.bat` 恢复并确认 `/api/health` 返回 `ok:true`）。

---

## 20. 第十轮：云拼豆填色（半透明图纸 + 底部色号 → 填完变豆子 + 显示开关 + 搜索）

> 用户方向（原话）：「现在是一张图纸，图纸的底部需要有色号，并且图纸是那种半透明样式的。然后我填完色之后该区域就不再会显示色号了。……并且颜色色号的那个面板可以进行搜索。还有有些功能你做成可切换的才好」。
> 即把画室做成「数字油画 / 填色本」式的云拼豆体验：**整张图一开始是一张半透明图纸**（每格底部压着色号），用户挑对应色号往上一涂，**那一格就变成拼好的立体豆子、色号消失**；色号/图纸/网格等显示层做成**可切换开关**；色板与用色清单都能搜索。

### 20.1 数据模型与取舍

- **设计色与填色进度分离**：`patterns.cells` 仍是完整设计（图纸目标色）；新增 **`patterns.progress`**（base64 位图，每格 1 bit：`1`=已填色/已拼成豆子，`0`=未填、显示图纸引导层）与 **`progress_rev`**（进度版本号）。这样封面、豆仓、广场、详情、闪卡、导出 PNG 全部沿用 `cells`，不受进度影响；导出永远是完整图纸/成品。
- **默认全为待填色**：`progress` 默认 `''`（等同全 0），所以所有老图纸打开画室即呈「整张半透明图纸 + 底部色号」的填色底稿状态，符合「现在是一张图纸」的预期；`progress_rev` 与 `revision` 分离，填色不会触发 `CoverService::generate()` 和设计 ops 的 500 条滚动清理。
- **填色即落笔**：画笔落到哪一格就把该格标为已填；**画笔不再改写设计色 `cells`**——若当前选中的豆子颜色与图纸设计色不同（放错色），只把颜色记进进度层的错色覆盖表 `bead_colors`，图纸原本的设计色保持不变；**橡皮 / 右键**采用两段语义——对已填格先「取下豆子」并清掉覆盖，露出图纸原本设计色，对还未放豆子的图纸格再擦一次才把图纸设计色擦掉（`cells=-1`）；**油漆桶**同色点击把相连未填区域一次填满，异色则整片改图纸设计色并清掉这些格的错色覆盖、全部标为已填；**吸管**吸的是画面上看到的颜色（已填格取实际豆子色，未填格取图纸色）。画笔/油漆桶/橡皮都支持拖动连续操作。
- **一键完成（按图纸补全）**：只把图纸上有设计色（`cells[i] >= 0`）但进度位为 0 的格子置为已填并清掉这些格的错色覆盖，补完即按图纸原本颜色显示成豆子；`cells` 设计色不变，已填格（包括错色豆子）与空白格都不动，因此不会凭空多出图纸上没有的豆子。

### 20.2 后端实现

- `src/Db.php`：`patterns` 增量列 `progress TEXT NOT NULL DEFAULT ''`、`progress_rev INTEGER NOT NULL DEFAULT 0`、`bead_colors TEXT NOT NULL DEFAULT ''`（补丁新增，见 20.8）。
- `src/PatternService.php`：
  - 位图辅助：`progressBytes($b64,$total)`（base64 解码并补/截到 `ceil(total/8)` 字节）、`setProgressBit(&$bytes,$i,$on)`（`$bytes[$i>>3]` 的 `1<<($i&7)` 位）、`countProgressBits($bytes,$total)`（末字节按 `total & 7` 掩码 + `v &= v-1` 计数）。
  - **`applyProgress($patternId,$input)`**：权限/封禁/冻结校验与 `applyOps` 一致（`access()['can_edit']`、`RoomService::isBanned`、`collab_frozen`），`RateLimiter::hit('ops:'.ip,600,60)`；读取 `set[]` / `clear[]` 索引（各 ≤ 6000，越界忽略，同一索引出现两次以 `clear` 后写为准），`BEGIN IMMEDIATE` 事务中在最新位图上置位/清位 → `UPDATE patterns SET progress=?, progress_rev=progress_rev+1, updated_at=?`；提交后 `Realtime::publish('pattern:'.$id, ['type'=>'progress','progress'=>完整 base64,'progress_rev','placed'=>已填数,'set','clear','clientId','actor'=>...])`；返回 `{progress, progress_rev, placed, set, clear, updated_at}`。**写入是幂等 set/clear 位操作**，多人同时填色由 SQLite 事务串行化，不依赖 op_id 去重。
  - `detail()` 输出 `progress`、`progress_rev`；`getOps($id,$after,$token,$roomTicket,$afterProgress=-1)` 增加 `after_progress` 参数：返回 `progress_rev`，且仅当 `after<=0` 或 `after_progress !== progress_rev` 时才回传整幅 `progress`（轮询开销仅在一次位图变化时约 2–6KB）；`reset` 分支同样带进度。
  - `autoFill()`：事务里对 `$todo`（有设计色但还没填的格索引）逐格置进度位为 1 并清错色覆盖，`progress_rev+1`；`cells` 不变，`reset` 广播与返回值都带 `progress`、`progress_rev`、`progress_placed`、`bead_colors`。
- `src/Api.php`：`GET /api/patterns/{id}/ops` 读取 `after_progress` 传入 `getOps`；新增 `POST /api/patterns/{id}/progress`（`applyProgress`），权限/限流/错误语义与 `ops` 一致（访客凭邀请令牌可用）。
- `public/assets/js/collab.js`：`handleMessage` 新增 `case 'progress'` → `handlers.onProgress(msg)`；`case 'reset'` 把整条消息作为第三参数传给 `onReset(cells, revision, msg)`；轮询 `pollOnce()` 的 `/ops` 带 `after_progress=${getProgressRev()}`，响应带 `progress` 时触发 `onProgress({...,silent:true})`；WS `joined` 后调用 `syncProgressOnce()` 补拉断线期间遗漏的进度；`getProgressRev` 由编辑器提供。

### 20.3 渲染：半透明图纸引导格（`public/assets/js/pixel.js`）

- `GUIDE_ALPHA = 0.34`、内部 `mixHex(a,b,t)`；新增导出 **`drawGuideCell(g,x,y,cell,col,showCode)`**：
  - 半透明色块：`rgbaOf(base, 0.34)` 铺整格（透出下面 `#F9F2E6` 底板，形成数字油画底稿感）；`cell >= 7` 时加一圈 `rgbaOf(base, 0.55)` 极淡内描边（线宽 `0.6–1.2px`）。
  - **色号在格子底部**：`cell >= 9` 且 `showCode` 时，先 `fitCodeFont(g, code, cell, 0.84)` 求按宽度可容纳的字号，再限制到 `cell * 0.3` 高度以内；字号 `< 5.9` 自动省略（约格宽不足 20px）；墨色用 `codeInkFor(mixHex(base,'#F9F2E6',0.34))`（按半透明叠色后的实际底色挑深墨/奶白），`globalAlpha 0.96`，`textBaseline='alphabetic'`，基线 `y + cell - max(1.1, cell*0.075)`（贴格子下沿）。
- `editor.js draw()` 每格分支：`preview || placed[i]` → `drawPatternCell(..., cellStyle, false)`（实心豆子，不印色号）；否则 `showGuide` → `drawGuideCell(..., showCodes)`；否则留空（仅底点）。网格细线（`viewPrefs.grid && cell >= 7`，alpha 0.075）与 29 格分板虚线（`grid && cell >= 4`）可开关，外框保留；豆子绘制仍为第九轮三档 + `richBeadSprite` 精灵缓存。

### 20.4 画室交互、撤销与保存（`public/assets/js/editor.js`）

- 状态：`placed = decodeProgressBits(p.progress, total)`（`Uint8Array`）、`beadColors = decodeBeadColors(p.bead_colors, total, palette.length)`（`Map<index, colorIndex>`，错色豆子覆盖）、`progressRev`、`pendingMarks: Map<index,0|1>`（未提交进度）、`pendingTints: Map<index,colorIndex|-1>`（未提交覆盖，-1=去掉覆盖）、`placedCount`、`placedByColor`；`placed` 只在 `cells[i] >= 0 || beadColors.has(i)` 时计入进度（图纸色被擦掉的格子不算）。`beadIndexAt(i)` 返回该格实际豆子色（覆盖优先，否则设计色）。
- 步骤记录扩展为 `{ ops: [[i,beforeColor,afterColor]], marks: [[i,beforePlaced,afterPlaced]], tints: [[i,beforeOverride,afterOverride]] }`（`tints` 为 20.8 补丁新增，见下）：`endStroke`/`doFill` 同时产出这些数组；`summarizeOps` 追加「填上 N 格 / 取下 N 颗 / 覆盖色 ×N」；`revertRecord` / `reapplyRecord` 同时回滚/重放颜色、进度位与错色覆盖；`renderSteps` 按格去重计数；撤销/重做/删除此步/撤到此处/恢复到此处都沿用同一记录；`afterLocalChange`、离开守卫、冻结恢复、`leaveGuard`、`settlePendingBeforeFill` 都以 `pending.size || pendingMarks.size || pendingTints.size` 判断未保存。
- 保存 `flush()`：先照旧分批（6000）`POST /ops`；再把 `pendingMarks ∪ pendingTints` 的索引分批（6000）转成 `{set:[...], clear:[...], colors:{...}}` `POST /progress`，成功后移除已确认项并 `progressRev = max(progressRev, res.progress_rev)`、`applyProgressBits(res.progress, res.bead_colors)`（重解码服务端位图与覆盖表后把仍未提交的本地 marks/tints 盖回去）；任一批失败沿用原有 401/403/frozen/room_locked 处理与退避重试；页面隐藏 / 卸载用 `flushBeacon()` 同时 keepalive 提交 ops 与 progress。
- 接收：`onProgress(msg)` → `applyProgressMessage`（更新 `progressRev`、`applyProgressBits`、`recountPlaced`，非本人且非 silent 时弹 `showActivity('某某 填上了 N 格豆子 / 取下了 N 颗豆子')`）；`onReset(list, revision, meta)` → `applyReset` 在覆盖 `cells` 后若带 `meta.progress` 同步进度；自身回包同样走 `applyProgressBits`，幂等。
- 统计与 UI：`refreshStats()` 增加 `recountPlaced()`、`updateProgressUI()`（顶栏胶囊 `已填 X / 总数` + 底部淡色进度条，满格加 `.is-done`）并调用 `updateHoverInfo()`；`renderUsage()` 每色显示「还差几颗」（填完显示 ✓ 并 `.is-done` 变淡），汇总行 `已填 X / Y 格 · N 色`；`renderCurrentColor()` 显示 `待填 K / 共 M` 或 `已填完 M`；悬停文案追加 `待填色 / 已拼好 / 成品预览`； `applyAutoFillResult` 接收 `res.progress` 直接更新 `placed` 并清空 `pendingMarks`。
- 显示开关：`viewPrefs = {guide:true, codes:true, grid:true, preview:false}`，存 `localStorage['pindou_editor_view_v2']`；画布左上 `.ed-view-toggles` 四个按钮 `[data-view-toggle=guide|codes|grid|preview]`（`aria-pressed` + `.is-on`，`toggleView` 即时重绘并刷新悬停条）；`preview` 打开时忽略进度与引导层，整张按豆子样式渲染（只预览，不影响进度与保存）。
- 搜索：`matchColorQuery(c, q)` 把 `code + series_name + series + hex` 拼成大写串，按空白拆词全包含匹配；色板输入实时过滤并在 `.ed-palette-meta` 显示「找到 N 个色号 / 当前色系 N 个 / 共 272 个」；清空按钮 `[data-palette-clear]` / `[data-usage-clear]`；色板与用色搜索框都支持 `Enter` 选中首个结果、`Esc` 清空；`renderUsage()` 用同一匹配函数过滤，并同步 `usageQuery`。

### 20.5 样式（`public/assets/css/enhance.css` 末尾「第十轮」段）

`.ed-progress`（顶栏进度胶囊，内嵌绝对定位 `i` 进度条 + `is-done` 绿色描边）、`.ed-view-toggles`（纸面半透明圆角开关组，`button.is-on` 墨色底奶白字，`<=720px` 缩小内边距与字号）、`.ed-search-clear`（圆形清空按钮，`[hidden]{display:none}`）、`.ed-palette-meta`、`.usage-row.is-done`（变淡、`.usage-count` 绿色打勾、进度条降透明）。原有 `.ed-palette-search` 由 `<label>` 改为 `<div role="search">`（样式类不变，内部多一个清空按钮）。

### 20.6 验证

- 隔离环境：正式库与 `users/` 只读拷贝到 `storage/tmp-e2e`，Web 8198 + WS 8098 + 无头 Chrome CDP 9334（`Emulation` 1440×960），测试后全部清理；正式库只新增两列（19 张图纸，`31/32` 进度为空）。
- **主脚本 32/32**：4 开关与默认值、初始「已填 3 / 2,304」（预置位 0/1/2）、100%、悬停「待填色/已拼好」、引导模式采样 1,031 色；色板搜「云朵白」→ 23 个色号、搜 `G16` → 唯一 + 回车选中（当前色更新）、清空恢复 272；用色汇总「已填 3 / 2,304 格 · 15 色」、搜「云朵白」→ H13/H6/H12、清空恢复 15/15；点击未填格（5,0）→ 进度 4、已拼好、已保存、服务端位图位=1、`progress_rev` 增长；撤销→3 且待填色；重做→4；右键取下→3、位图位清零、颜色保留 195；开关写入 `pindou_editor_view_v2` 且预览采样 8,626 色；恢复三开；放大 330% 后采样 1,808 色；远端 API 标记第 20 格 → WS 广播后「已填 4」；刷新后进度与偏好保持；页面 0 报错。
- **交互脚本**（12×12 双色测试图）：拖动 3 格→进度 3、位图 `1110`；同色油漆桶左半边→一次填好 69 格（3→72）；撤销→3；异色油漆桶右半边→72 格换色 + 已填（3+72=75，唯一失败断言为测试预期误写 72）；0 报错。
- **接口补充**：访客凭邀请令牌（无 Cookie）`POST /progress` → `placed 23 / rev 14` 成功；`GET /ops?after=1&after_progress=0` 回传位图（`len 384`，`placed 3`），`after_progress=1` 时 `hasProgress:false`；8×8 小图（20 彩格 + 44 空格）`auto-fill nearest` → `filled 44`、位图 44 位、`progress_rev 1`、`beads 64`。
- **截图走查**：100% 整张为半透明图纸（淡色块、网格、进度胶囊）；330% 每格底部色号（M13/G16/H6/F11…）+ 实心立体豆同屏对比清晰；预览成品整张豆子；活动条弹出「豆豆酱 填上了 18 格豆子」。

### 20.7 边界与注意

- **进度位与图纸色解耦**：若远端把人已填的格子擦成空格（`cells=-1`），进度位不会自动清（该格不绘制、也不计入进度）；之后该格被重新上色时会直接显示为已填。属可接受的边界，若需严格清理可在远端 `op c=-1` 时顺带提交 `clear` 位。
- **错色豆子覆盖（补丁，见 20.8）**：`bead_colors` 只在「放上去的豆子与图纸设计色不同」或「图纸格为空格却放了豆子」时才占一项，正常按图纸填对色不会增长（空串）。后端在 `clear` 位时自动删覆盖、被油漆桶/一键填满改写设计色的格子覆盖自动清空；`bead_colors` 随 `progress` 一起在 `detail` / `/ops`（仅进度版本变化时）/ 进度广播 / 重置广播 / 回包中整表传输。旧版画室把错色直接写进 `cells` 的历史数据（如正式库图纸 29 曾有两格被写成 A6）已用一次系统修复 op 还原为 F18（见 HANDOVER），新代码不会再产生此类数据。
- **一键完成的撤销**：补全写入的进度位与清除的错色覆盖会分别记入该步的 `marks`（`[i, 0, 1]`）与 `tints`（`[i, 错色索引, -1]`），撤销时经 `POST /progress` 把这些格清回未填并恢复错色覆盖（设计色不变），重做再置回已填；作弊补全标记与成就锁定不受撤销影响。
- **色号显示阈值**：格子小于约 20px（`cell*0.3 < 5.9`）时不画色号，只看半透明色块；放大或「适应画面」后自动出现，与「图纸底部色号」的定位一致。
- **位图体积**：116×116 → 1,682 字节（base64 ≈ 2.3KB），232×146 → 4,234 字节（≈ 5.7KB），随 `detail`/广播/进度变化的轮询各传一次，本地无压力。
- **预览成品** 只改画布渲染，不写入任何数据；开关是每台设备各自的本机偏好，不随房间同步。
- `renderUsage()` 的 `.usage-rank` 不再使用（保留 CSS 无害）；`.ed-search-clear[hidden]` 必须显式 `display:none`，否则会覆盖原生 `hidden`。

### 20.8 补丁：错色豆子不改写图纸设计色（2026-12-20）

- **问题**：初版 `paintAt` 的画笔分支无论格子是否已填都把 `cells[idx]` 改成 `tool.color` 并记入 ops。于是往 F18 图纸格放一颗 A6 豆子时，设计色本身被永久改成 A6；右键「取下」只清进度位，露出的就是被改坏的 A6，而不是原来的 F18。油漆桶之外，任何「放错色豆子」都会污染图纸。
- **修复思路**：严格遵守 20.1 的「`cells` 永远是设计色」——豆子的实际颜色与设计色不同时，单独记进进度层 `patterns.bead_colors`（JSON 对象 `{格索引: 色号索引}`，默认 `''`）。取下/撤销/重做只需增删覆盖，`cells` 始终不动。
- **数据与后端（`Db.php` / `PatternService.php`）**：
  - `Db::migrate()` 新增 `ensureColumn($pdo,'patterns','bead_colors',"TEXT NOT NULL DEFAULT ''")`；`detail()` 输出 `bead_colors`；`getOps()` 在回传 `progress` 的同一条件分支里回传 `bead_colors`；`autoFill()` / `applyProgress()` 的广播与回包都带 `bead_colors`。
  - `decodeBeadColors($json)` 宽容解析（空串/非法 JSON → 空数组，只收 `i>=0 && c>=0`）；`encodeBeadColors($map)` 排序后用 `(object)` 强制 JSON 对象（空 → `''`）。
  - `applyProgress()` 新增请求字段 `colors: { "格索引": 色号索引 }`（≤6000 项；`-1` = 去掉覆盖；色号非法 400「填色里出现了不存在的色号」；`set/clear/colors` 全空才 400「没有收到要保存的填色进度」）。事务里：置/清位 → 应用 `colors` → **对所有 `clear` 的索引自动 `unset($overrides[$i])`**（即使请求没带 `colors`，取下豆子也一定清覆盖）→ `UPDATE patterns SET progress=?, bead_colors=?, progress_rev=?, updated_at=?`；广播与回包追加 `bead_colors`（整表 JSON）与 `colors`（本次增量）。
  - `autoFill()` 按图纸补全未填格时同步 `unset` 这些格子的错色覆盖（补完按图纸色显示），已填格的覆盖保持不变，把结果写回 `bead_colors` 并随 `reset` 广播/回包返回。
  - 复制 / 复刻 / 新建走 `create()` 显式列插入，`bead_colors` 取默认空串，不继承进度与覆盖。
- **画室（`editor.js`）**：
  - `decodeBeadColors(raw,total,paletteSize)` 解析服务端 JSON；状态 `beadColors` 与 `pendingTints`；`beadIndexAt(i)` 取实际豆子色；绘制时已填格按 `beadIndexAt` 画豆子、未填格按 `cells` 画半透明图纸/豆子预览；空白格定位点跳过已填格。
  - `paintAt`：未填格落笔 → 置已填（mark 0→1），仅当 `tool.color !== cells[idx]` 才写入/保留覆盖（与设计同色不写覆盖）；已填格换色 → 改覆盖或涂回设计色时删除覆盖；**不再写 `cells`/ops**。橡皮 / 右键对已填格 → 清已填位并删除覆盖（`pendingTints=-1`），设计色自然复现；对未放豆子的图纸格仍可擦成 `-1`（ops）。`doFill` 异色改设计色时清掉区域内覆盖并记 `tints`；同色填充仅标已填。
  - 撤销记录扩展为 `{ ops, marks, tints: [[i, beforeOverride, afterOverride]] }`（`-1` 表示无覆盖），`revertRecord` / `reapplyRecord` / `summarizeOps` / `renderSteps` / `afterLocalChange` 全部接入；`summarizeOps` 对非空覆盖色追加「A6 ×N」，右键取下错色豆子显示「取下 N 颗」。
  - 保存：`flush()` 把 `pendingMarks ∪ pendingTints` 的索引合并分批（6000），每批 `POST /progress {set, clear, colors}`；`flushBeacon()` 同步；所有「是否还有未保存改动」判断统一加 `pendingTints.size`。
  - 接收：`applyProgressBits(str, beadStr)` 解码覆盖表并盖回 `pendingTints`；`applyProgressMessage` 在只收到 `bead_colors` 时也能更新；`applyReset` 处理 `meta.bead_colors`；`applyAutoFillResult` 清空 `pendingTints` 并接收 `res.bead_colors`。
  - 展示与导出：`updateHoverInfo` 对已填且带覆盖的格子追加「图纸原色 F18 莓果红（取下豆子恢复）」；`pickColor` 吸实际豆子色；`recountPlaced` 计入「设计空格 + 覆盖」的豆子；`currentPattern()` 合并覆盖供 PNG / 闪卡导出当前成品颜色，`cells` 设计数据不变。
- **协作（`collab.js`）**：`pollOnce()` 与 `syncProgressOnce()` 组装 `onProgress` 消息时透传 `bead_colors`（WS 广播由服务端原样转发）。
- **验证**：
  - 接口（隔离 8198）：**33/33 通过**——初始 `cells` 全 F18 且 `bead_colors=''`；`POST /progress {set:[5],colors:{5:5}}` 回包位=1、`bead_colors={"5":5}`、`placed=1`，详情 `cells[5]` 仍 154；`/ops?after=0` 与 `after_progress` 落后时回传覆盖表、版本一致时不重复传；`clear:[5]` 后位=0 且覆盖自动清空、`cells[5]` 仍 154；仅 `colors:{5:-1}` 可保存且豆子保留；非法色号 400、空提交 400；`ops` 改设计色不影响其它格覆盖；空白格放覆盖 → `auto-fill nearest` 补全后覆盖清空；复制件不继承进度与覆盖。
  - 浏览器（隔离 8198/8098 + 无头 Chrome CDP 9334，8×8 全 F18 图纸）：**14/14 通过**——选 A6（index 5）点 F18 格 → 悬停「A6 奶油黄 · 已拼好 · 图纸原色 F18 莓果红（取下豆子恢复）」、服务端 `cells[5]=154`、`bead_colors={"5":5}`、位=1；右键取下 → 悬停回「F18 莓果红 · 待填色」、服务端 F18 / 覆盖空 / 位 0；再放 A6 → 撤销回 F18 未填 → 重做回 A6 已填且设计仍 F18；刷新后仍显示「A6 已拼好 · 图纸原色 F18」，右键取下仍恢复 F18；页面 0 报错。
  - 正式库修复：图纸 29（像素小橘猫 · 复刻）复刻自图纸 5，比对确认 idx 972 / 1020 原设计均为 F18，被旧画笔误写为 A6；用一次性脚本（事务 + 标准 op 记录 + 重建封面 + `Realtime::publish` 通知）还原为 `[[972,154],[1020,154]]` 并将两格进度位清零、`progress_rev 15→16`、`revision 7→8`、`placed=117`；正式库其余图纸未动。
- **注意**：此补丁后画笔不再改设计色，想改图纸本身的颜色请用**油漆桶**（整片改色）；错色豆子若想「变回正确颜色」可选中图纸色再点该格（或右键取下再按图纸色放上）。终端验证临时脚本、隔离副本与 Chrome profile 已清理，正式 8188/8081 全程运行。

---

## 21. 第十一轮：画室形状 / 对称工具 + 单端口隧道 + App 更换地址

### 21.1 画室工具增强（`editor.js` / `ui.js` / `styles.css`）

- **新增工具**：左侧 `.ed-tools` 在画笔 (B) / 橡皮 (E) / 吸管 (I) / 填充 (G) / 拖动 (H) 之后新增 **直线 (L)** `data-tool="line"`、**矩形 (R)** `data-tool="rect"`、**实心椭圆/圆形 (C)** `data-tool="ellipse"`，以及开关型按钮 **镜像对称 (M)** `data-mirror-toggle`（不占当前工具）。`ui.js` 的 `ICONS` 新增 `line / rect / ellipse / mirror` 四个线性图标；`.tool-btn.tool-toggle.is-on` 用焦糖色 `var(--caramel)` 高亮以区别「当前选中的画具」（深墨色）。`setTool()` 白名单加入三种形状工具，`cursorForTool()` 统一光标。
- **形状工具状态机**：`pointerdown` 在格内时只创建 `stroke.shape = { kind, x0, y0, x1, y1 }`，不立刻落笔；`pointermove` 更新终点的同时 `requestDraw()`，`draw()` 末尾按 `shapeCellList(shape)` 逐格铺 `globalAlpha 0.48` 的当前色（橡皮/右键为莓果红）圆角预览并画虚线外框（直线画对角线，矩形/椭圆画外接框）；`pointerup` 的 `endStroke()` 先按最终形状对每格调用 `paintAt(i, erase)` 再走原有记录数组汇总，整条线 / 矩形 / 椭圆合成**一步**撤销记录（错色覆盖、`marks`、`tints`、摘要、协作广播全部沿用）。右键拖动即形状橡皮（区域内逐格取下豆子并清覆盖）。
- **形状栅格化**：`lineCells()` Bresenham 整数直线；`rectCells()` 实心矩形；`ellipseCells()` 以每格中心相对外接矩形中心做椭圆方程 `((x+0.5-cx)/rx)² + ((y+0.5-cy)/ry)² ≤ 1`（`rx=bw/2, ry=bh/2`）逐行扫描，6×6 外接框得 32 格。
- **镜像对称**：`viewPrefs.mirror ∈ {off,h,v,hv}`（存入 `localStorage['pindou_editor_view_v2']`，默认 `off`，`loadViewPrefs()` 校验合法值）；`mirrorPoints(ix,iy)` 按 `W-1-ix` / `H-1-iy` 展开（中心轴自动去重）；`paintMirrored()` 供画笔/橡皮与自由拖动使用；形状在 `shapeCellList()` 里展开并 Set 去重；`drawMirrorGuides()` 在对称轴位置画 `rgba(226,121,63,0.82)` 虚线；`cycleMirror()` 按 关 → 左右 → 上下 → 四向 循环、写偏好、`toast` 提示，`applyMirrorUI()` 同步按钮文本（对称 / 左右 / 上下 / 四向）、`is-on` + `aria-pressed` 与 title；`updateHoverInfo()` 在无悬停时提示当前对称状态。油漆桶与吸管不做对称。
- **快捷键**：`l / r / c / m`（不与已有 `b/e/i/g/h`、`+/-/0/[ ]`、Ctrl+Z/Y 冲突）；阶段提示条文案更新为「按住拖动填色 · 直线 L / 矩形 R / 圆形 C · 对称 M · 滚轮缩放 · 右键取下」。

### 21.2 HTTPS 反向代理 / 隧道下的同源 WebSocket

- `App::wsUrl()`：`ws_public_url` 仍然最优先；其次当 `HTTPS` 或 `X-Forwarded-Proto: https` 且配置 `ws_same_origin`（默认 `true`，环境变量 `PINDOU_WS_SAME_ORIGIN=0` 可关闭）时返回 `wss://<HTTP_HOST 去掉端口>/ws`，否则保持旧行为 `ws(s)://host:ws_port/ws`。这样 Cloudflare Tunnel 等只暴露一个端口的反向代理也能实时协作；若代理不转 WebSocket，`collab.js` 依旧自动降级为 1.4 秒轮询。
- `Auth::setCookie()`：`secure` 判定增加 `X-Forwarded-Proto: https`，隧道 HTTPS 下登录 Cookie 带 Secure。
- `bin/tunnel-proxy.mjs`（Node 内置 `http`/`net`，无第三方依赖）：监听 `127.0.0.1:8190`（`TUNNEL_PROXY_PORT` 可改）；普通 HTTP 请求流式转发到 `127.0.0.1:8188`（保留原始 `Host`，追加 `X-Forwarded-For` / `X-Real-IP`）；`upgrade` 请求中 `/ws` 开头的原始升级请求按字节转发到 `127.0.0.1:8081`（保留 `Sec-WebSocket-*` 等头）。`start-tunnel.bat` 负责起代理最小化窗口 + 设置 `TMP/TEMP/HOME` 到 `.cache\`（不写系统盘）+ 查找 `cloudflared.exe` + 运行 `cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8190`；日志中打印的 `https://xxxx.trycloudflare.com` 即为临时入口（每次重启都变）。
- **验证**：隔离/正式环境实测 `curl https://<隧道>/api/health` 200、`/api/config` 返回 `ws_url=wss://<隧道>/ws`、Node 22 全局 `WebSocket` 连接 `wss://<隧道>/ws` 成功 open 并收到 `{"type":"error","error":"ticket_invalid"}`（证明 HTTP 与 WebSocket 升级均穿过隧道与代理）；本地 `http://127.0.0.1:8190/api/health` 正常；本地直连 `http://127.0.0.1:8188/api/config` 仍返回 `ws://127.0.0.1:8081/ws`（不影响局域网/本机）。

### 21.3 安卓 App 地址更换增强（`mobile/App.js`）

- `normalizeBaseUrl()`：未写协议时，本机 / 内网 IP（`localhost` / `127.` / `10.` / `192.168.` / `172.16-31.` / `[::1]`）或带 `:端口` 的地址补 `http://`，其余域名（如 `xxxx.trycloudflare.com`）补 `https://`；仍会去掉多余空白与尾部 `/`。
- `probeServer(base, timeoutMs=7000)`：请求 `${base}/api/health`（AbortController 超时），校验 `{ok:true}`，返回耗时或失败原因（超时 / 非豆纸铺 / HTTP 状态码）。
- `SetupScreen`：新增「测试并打开」（先测试，成功提示「连接成功 · 用时 N ms，正在打开…」并进入；失败保留地址并提示，按钮变为「仍然打开这个地址」再点才跳过测试直接打开）；新增「用过的地址」历史芯片（最多 6 个，点一下填入当前输入）；内容改为 `ScrollView` 以适配小屏。
- `MainApp`：新增 `HISTORY_KEY='pindou.baseUrlHistory'` 历史读写（`readHistory()` 规范化并去重），启动时与当前地址合并；`saveBaseUrl()` 保存地址同时更新历史；顶栏「地址」按钮改为「更换地址」，错误浮层按钮同步改名；错误文案补充「start-tunnel.bat 生成的 https 隧道地址」说明。
- **验证**：`@babel/parser`（`plugins:['jsx']`）解析 `App.js` 通过；未在真机 / 模拟器运行（推送到 `mobile/**` 后 GitHub Actions 重新构建 APK 供真机安装测试）。



### 21.4 补丁：开屏 / 加载保险、APK 改用 release 构建、隧道限流备用

- **开屏保险（`mobile/App.js`）**：
  - 模块顶部 `SplashScreen.preventAutoHideAsync()` 后再挂一个 3.5 秒 `setTimeout(() => SplashScreen.hideAsync())`，防止任何异常路径让原生启动图永不收起。
  - `MainApp` 初始化 `useEffect` 第一行即 `SplashScreen.hideAsync()`；读取 `AsyncStorage` + 历史地址使用 `Promise.race([..., 2100ms 超时返回空])`，另有 `failsafe` 2.2 秒计时器兜底 `setHydrated(true)`，`finally` 再次 `hideAsync()`，保证不会停留在「启动图或空白」。
  - 新增 `AppErrorBoundary`（class 组件）：`getDerivedStateFromError` 接管渲染错误、`componentDidCatch` 收起启动图；兜底界面显示「界面没有正常启动」+ 错误详情 + 「重新加载」（`resetKey+1` 重新挂载子树）与「清除地址并重新填写」（删除 `pindou_base_url` 后重试）。`App()` 返回 `<AppErrorBoundary><MainApp /></AppErrorBoundary>`。
  - WebView 加载超时：`loadTimerRef/armLoadTimer()/clearLoadTimer()`，`onLoadStart` 起 20 秒计时器，到期 `setLoading(false)` + `setLoadError('页面打开超时了…可以更换地址')`；`onLoadEnd` 清计时器并清除超时类错误；`onError` / `onHttpError(>=500)` 也清计时器；卸载时清理。地址页映射：`onError` 展示原因 + 「更换地址」「重试」。**（2026-12-21 已按要求移除 20 秒超时检测：`loadTimerRef / armLoadTimer() / clearLoadTimer()`、`onLoadStart` 起计时、`onLoadEnd` 清计时与超时错误清理全部删除；现在仅 `onError` / `onHttpError(statusCode >= 500)` 才会弹出「连不上豆纸铺」错误层，页面已经打开时不会再被 20 秒计时器挡上。）**
- **APK 必须 release 构建**：`assembleDebug` 调试包按 RN 规则不内嵌 JS，只连 Metro（`localhost:8081`），独立安装只会停在启动图。工作流改为 `./gradlew assembleRelease --no-daemon --stacktrace`（Expo 模板默认用 `debug.keystore` 签名，可直接安装离线运行），新增校验步骤 `unzip -l android/app/build/outputs/apk/release/app-release.apk | grep assets/index\.android\.bundle`（步骤工作目录是 `mobile`，路径不能写 `mobile/android/...`），Artifact `pindou-android-release-apk` 内含 `app-release.apk`。
- **隧道**：Cloudflare quick tunnel 本机出现 QUIC 掉线（`Failed to dial a quic connection … timeout: no recent network activity`）后重开被限流（`429 Too Many Requests` / `error code: 1015`）；`start-tunnel.bat` 改为 `--protocol http2 --edge-ip-version 4` 以避开 UDP/QUIC。限流期间备用 Serveo SSH 反向隧道 `ssh -tt -o ServerAliveInterval=30 -R 80:127.0.0.1:8190 serveo.net`（地址形如 `https://<hash>-<ip>.serveousercontent.com`，断线重连会变），同样经 `bin/tunnel-proxy.mjs` 单端口转发，实测 `/api/health` 200、`/api/config` 的 `ws_url` 为 `wss://<域名>/ws`、WebSocket 升级可握手。
- **隧道代理补丁（`bin/tunnel-proxy.mjs`）**：对非本机 Host（`Host` 不是 `localhost` / `127.0.0.1` / `[::1]`）的请求强制设置 `X-Forwarded-Proto: https`。原因：localhost.run 等 SSH 隧道不传该头，后端会以为仍是 HTTP，`/api/config` 返回 `ws://域名:8081/ws`（浏览器/App 无法连 8081，且 Cookie 不带 Secure）；补齐后返回 `wss://域名/ws`。直接访问 `http://127.0.0.1:8190` 调试不受影响。Serveo 匿名隧道仅存活 10 分钟（`anonymous tunnels last 10 minutes`），备用首选 localhost.run（`ssh -R 80:127.0.0.1:8190 nokey@localhost.run`）。
- **Gradle 解析偶发失败**：run #5 在 `Settings file …/@react-native/gradle-plugin/settings.gradle.kts:16` 报 `Plugin … foojay-resolver-convention:1.0.0 was not found`（Gradle 插件仓库临时波动；同配置 run #4 成功）。工作流构建步骤改为最多 3 次重试、失败后 `rm -rf .gradle build` 并间隔 15 秒、附带 `-Dorg.gradle.internal.repository.max.tentatives=5 -Dorg.gradle.internal.repository.initial.backoff=1000` 与 `GRADLE_OPTS=-Djava.net.preferIPv4Stack=true`，job 超时 45 分钟。run #6（`4f291e1`）首次尝试即成功（10m45s），Artifact `pindou-android-release-apk` 27,542,975 字节。
- **备用 SSH 隧道对比（2026-12-20 实测）**：localhost.run（`ssh -R 80:127.0.0.1:8190 nokey@localhost.run`）支持 WebSocket 升级（`/ws` 返回 101），但免费档在短时间请求多时会计时限速（`slowed by 30/60 seconds`，随后 502），需要重开新会话换域名；Tunnelmole（`npx tunnelmole 8190`）无插页、接口正常，但不转发 `Upgrade`（`/ws` 被当普通 GET 由 Web 服务返回首页），实时协作只能走前端自动降级的轮询；Pinggy 免费版会对浏览器 UA 返回提示页（约 15KB）并拦截接口，不适合。Serveo 匿名隧道 10 分钟过期。

### 21.5 标数（同色连块序号）与空白画布提示修复

- **编号算法（`pixel.js` `numberLabels(w,h,cells)`）**：按 4 邻域（上下左右）把颜色索引相同的相邻格合并成一块，块内按 `idx` 升序（行优先，从左到右、从上到下）依次编号 `1..n`；空格返回 `0`。`drawBeadNumber(g,x,y,cell,label,baseHex)` 在豆子中心写字：字号 `cell*0.44`（最小 5px，超宽按宽度收缩），`codeInkFor(base)` 选深墨/奶白字，外圈加反色描边提高深浅豆子上的对比度；`cell < 7` 不画。
- **`renderPatternArt(canvas, pattern, options)` 新增 `options.numbers`**：非色号图纸模式下，画完所有豆子后按 `numberLabels` 叠加编号，创建页实时预览直接传 `numbers: st.showNumbers`，且用 `st.showNumbers` 状态 + `[data-pv-numbers]` 按钮（位于 `.pv-badges` 徽章行末尾，样式 `.pv-number-toggle` / `.is-on`）开关，切换只重绘预览不重算像素。
- **画室（`editor.js`）**：`loadViewPrefs()` 增加 `numbers: false`（持久化在 `pindou_editor_view_v2`）；`.ed-view-toggles` 新增 `data-view-toggle="numbers"` 按钮（图标 `ICONS.numbers` 为圆圈 1）。`draw()` 在网格线/外框之后、悬停高亮之前绘制：按 `placed[i] ? beadIndexAt(i) : cells[i]` 构建有效颜色网格求 `numberLabels`，对已显示的豆子（`placed` 或 `viewPrefs.preview` 成品预览全图）调用 `drawBeadNumber`；制作时未放豆子的引导格不标号，避免和格底色号重叠。`ui.js` 新增 `numbers` 图标。
- **空白画布提示修复**：空白画布 `cells` 全为 `-1`，落笔后颜色记在 `beadColors`、`placed=1`，`statsSnapshot.beads`（只统计 `cells` 设计格）仍为 0，导致 `draw()` 的提示条件 `statsSnapshot.beads === 0` 一直成立。现改为 `statsSnapshot.beads === 0 && placedCount === 0`，并在 `refreshStats()` 检测 `placedCount` 变化时 `requestDraw()`，放下第一颗豆子后提示立即消失；`recountPlaced()` 本身已把「空白格上的错色豆子」计入 `placedCount`。

- **按色编号/色序模式（`editor.js` + `pixel.js` `drawGuideCell`）**：`viewPrefs.colorNumbers`（默认 `false`，同步存 `pindou_editor_view_v2`），画室视图开关组在「标数」后新增 `data-view-toggle="colorNumbers"`「色序」按钮（`ICONS.hash`），开启时 `toast` 提示用法。`draw()` 先按 `cells[i] === tool.color`（以及空白画布上已放且颜色为当前色的 `cells[i] < 0 && placed[i] && beadIndexAt(i) === tool.color`）行优先生成 `selectedLabels`（1、2、3…）；未填色引导格调用 `drawGuideCell(g, x, y, cell, col, showCodes || !!seqLabel, seqLabel)`，由新增参数 `codeText` 把底部色号替换成序号（即使「色号」开关关闭也显示，其他颜色不受影响）；预览成品（`previewAll`）时在选中颜色的豆子上也叠加对应序号。`selectColor()` 末尾新增 `requestDraw()`，点色卡或左下用色清单换颜色时序号立即切到新颜色。

- **高亮框选模式（`pixel.js` `drawHighlightWash` / `drawHighlightOutline` + `editor.js`）**：`viewPrefs.highlight`（默认 `false`，同存 `pindou_editor_view_v2`），画室视图开关组在「色序」后新增 `data-view-toggle="highlight"`「高亮」按钮（`ICONS.frame`），`toggleView` 对 `highlight` 弹 toast 说明。开启且正在显示图纸引导层（非成品预览）时，`hlColor = tool.color`、`hlAt(ix,iy)` 判断「未填色（`!placed`）且 `cells[i] === tool.color`」的格子：先在 `drawGuideCell` 之前调用 `drawHighlightWash` 铺一层 `HIGHLIGHT_WASH_ALPHA = 0.42` 的同色底（与图纸 0.34 叠成约 0.62），`drawGuideCell` 新增末尾参数 `washAlpha` 并用 `totalWashAlpha(washAlpha)` 计算叠色后的对比墨色；底板外框之后、标数叠加之前调用 `drawHighlightOutline(g, ox, oy, cell, W, H, ix0, ix1, iy0, iy1, hlAt)`，按 4 邻域找外轮廓（相邻高亮格合并成一片），以格线为中线画两遍线：浅色光晕 `rgba(255,253,248,0.95)` 宽 `baseW + max(1.8, cell*0.08)`，深墨线 `rgba(63,42,29,0.92)` 宽 `baseW = max(1.8, min(3.2, cell*0.1))`，`lineCap/lineJoin = round`，`cell < 5` 不画。换颜色走 `selectColor()` 的 `requestDraw()` 立即重绘。已验证：无头 Chrome 离屏页 `pixel.js` 直接渲染 10×7 混合配色，选中的灰色格子明显点亮、相邻聚成一片并带清晰外框，浅色/深色格上的色号与序号仍清晰。

- **「画布显示」面板移到侧栏并可展开/收起（`editor.js` + `enhance.css`）**：原浮在画布左上角的 `.ed-view-toggles`（absolute 定位、遮挡画面）整体移入右侧 `.ed-side-panel[data-panel="palette"]`，紧跟在「当前颜色」卡片（`.ed-current-color`）之后、色板搜索框之前；外层新增 `.ed-view-panel`（圆角卡片）+ 标题按钮 `[data-view-panel-toggle]`（`icon('sliders')` +「画布显示」+ 状态 `[data-view-panel-state]`「已开 N/7」+ 旋转箭头 `.evp-caret`），内层 `.ed-view-toggles` 改为静态 flex 换行按钮组（不再 absolute/半透明浮层）。展开/收起状态 `viewPanelOpen` 由 `loadViewPanelOpen()/saveViewPanelOpen()` 读写 `localStorage['pindou_editor_view_panel_v1']`（默认展开，`'0'` 收起）；`applyViewToggleUI()` 统一刷新按钮 `is-on`/aria-pressed、状态计数、`panel.is-collapsed`、标题 aria-expanded 与 body 的 `hidden`。移动端侧栏本就在画布下方，面板随色板 tab 展示，`@media (max-width:720px)` 仅缩小按钮间距字级。已用无头 Chrome 渲染展开/收起两种状态 mock 校验样式。

- **侧栏「填色计数」卡片（`editor.js` `updateFillCounter` + `enhance.css` `.ed-fill-counter`）**：紧贴 `.ed-current-color` 下方（`.ed-view-panel` 之前）新增计数块：标题 + 百分比 `[data-fc-pct]`，三个 `.efc-stat` 格分别 `[data-fc-filled]` / `[data-fc-unfilled]` / `[data-fc-total]`（颗），进度条 `[data-fc-bar] > i[data-fc-bar-fill]`（role=progressbar + aria-valuenow），说明行 `[data-fc-note]`。`updateProgressUI()` 末尾调用 `updateFillCounter()`，取 `statsSnapshot.beads` 为总数、`filled = min(placedCount, beads)`、`unfilled = beads - filled`，按色（`usageCounts` + `placedByColor`）统计已填色数并输出「已填 d / n 色 · 未填的格子在图纸上是半透明色块」，全部填完加 `.is-done`（整块泛绿、提示「全部填完啦 · N 个颜色都填好了」），空白画布提示先挑颜色。随填色 / 协作进度 / 撤销重做经 `refreshStats()` 实时刷新。已用无头 Chrome 渲染进行中 / 完成 / 空白三种状态 mock 校验。

- **修正：`画布显示` 开关组回到画布左上悬浮并可折叠（`editor.js` + `enhance.css`）**：上一版误把开关组放进了侧栏，现改回 `.ed-canvas-wrap` 内、画板外空白处的悬浮 `.ed-view-dock[data-view-panel]`（`position: absolute; top/left: 14px; z-index: 6`，圆角胶囊 + 半透明卡纸底 + 轻微毛玻璃），左侧为折叠把手 `.ed-view-dock-toggle[data-view-panel-toggle]`（`icon('sliders')` + `.evd-label`「画布显示」+ `.evd-count[data-view-panel-state]`「N/7」+ 可旋转箭头 `.evd-caret`），右侧 `.ed-view-toggles#ed-view-panel-body` 放 7 个 `data-view-toggle` 按钮。状态键改为 `pindou_editor_view_dock_v2`：`loadViewPanelOpen()` 读 localStorage，未存过时按 `window.innerWidth > 860` 决定默认（宽屏展开、手机窄屏先收成小胶囊）；`applyViewToggleUI()` 同步 `is-collapsed` / `aria-expanded` / body `hidden` / 计数，并动态设置把手 `title`。窄屏 `@media (max-width:720px)` 隐藏 `.evd-label`、缩小按钮到 26px 与 13px 图标、`max-width: calc(100% - 16px)` 自动换行。侧栏 `.ed-view-panel` / `.evp-*` 相关 HTML 与样式已移除。
- **`填色计数` 改为按当前选中颜色统计（`updateFillCounter`）**：数据改为 `countsMap.get(tool.color)`（该色总颗数）、`placedByColor.get(tool.color)`（该色已填，`filled = min(total, placed)`）、`unfilled = total - filled`；head 新增色点 + 色号 `.efc-color[data-fc-color] > i[data-fc-swatch] + b[data-fc-code]`；底部说明改为「A2 · 糖果色：已填 X 颗，还差 Y 颗」/「已经填完啦」/「图纸没用到这个颜色」；`updateFillCounter()` 从 `updateProgressUI()` 移到 `renderCurrentColor()`（`selectColor()` 与 `refreshStats()` 都会调用），点色卡 / 用色清单 / 吸管换色时计数立即跟着切到新颜色。已用无头 Chrome 校验桌面展开/收起、窄屏收起态与按色计数卡片样式。

- **修复「画布显示」折叠失效**：`applyViewToggleUI()` 找开关行用的是 `$('[data-view-panel-body]', panel)`，但模板里只写了 `id="ed-view-panel-body"`，导致 `body.hidden` 从未生效（只有箭头转了、开关行还在）。现在模板补上 `data-view-panel-body`，JS 加 `.ed-view-toggles` 兜底，CSS 增加 `.ed-view-dock.is-collapsed .ed-view-toggles { display: none }` 双重保险；点胶囊即收起只剩「画布显示 N/7 ▸」，再点展开。

- **后台「图纸管理」支持查看 / 添加 / 撤销作弊补全状态**：`Admin::patterns()` 新增 `cheat` 筛选（`'1'` → `p.auto_filled = 1`、`'0'` → `= 0`），列表项新增 `auto_filled` / `auto_fill_at`；`Admin::handle()` 新增 `POST /api/admin/patterns/{id}/cheat`（body `{"cheat": true|false}`，严格校验：只接受布尔或 0/1/true/false 字符串，其它返回 422）→ `setPatternCheat()`：标记时 `auto_filled = 1` 且 `auto_fill_at` 保留原值或取当前时间，撤销时两者清零，不改 `cells` / 进度 / `updated_at`，写审计日志 `admin.pattern.cheat`（「被标记为作弊补全（成就锁定）」/「被撤销作弊补全标记（恢复纯手工成就）」），返回 `PatternService::summary()`。`admin.js`：`ACTION_META` 加 `admin.pattern.cheat`；`stateByTab.patterns` 增加 `cheat`（含 URL query 同步与重置）；筛选栏新增「全部来源 / 仅作弊补全 / 仅纯手工」下拉；表格可见性列用 `.adm-flag-cell` 并排显示「作弊补全」徽标（`.adm-badge.is-cheat` 胶带黄底，title 带时间）；操作列新增 `data-pattern-cheat` 按钮（未标记显示「标记作弊」、已标记显示「撤销作弊」）→ `togglePatternCheat()` 二次确认后 POST。已确认接口受登录 / CSRF 保护（未登录 GET 401、无 token POST 403 csrf_check），PHP 与 JS 语法检查通过。


### 21.6 一键填满改名「一键完成」并按图纸补全（第十三轮）

- **需求**：原「一键填满」可以选颜色或就近扩散，会把图纸上没有的空格也填满，和「按图纸拼豆」不是一回事；改名「一键完成」，改为只按图纸补全对应色块，并在不可用时给出明确说明。
- **后端（`PatternService::autoFill()`，路由仍为 `POST /api/patterns/{id}/auto-fill`）**：删除 `mode` / `color` 与多源 BFS，改为在事务内读取 `cells` / `progress` / `bead_colors`，找出「有设计色（`cells[i] >= 0`）但进度位为 0」的格子 `$todo`，逐格置进度位并清掉该格错色覆盖；`cells`、已填格（含错色豆子）、空白格都不动；`designCount === 0` → 422 `no_design`，`$todo` 为空 → 422 `already_done`；写 `progress / bead_colors / progress_rev+1 / revision+1 / auto_filled=1 / auto_fill_at`（首次时间保留），不写 `cells / beads / colors_count`；插入 `ops_json='[]'` 占位 op 以保持 revision 连续；首次标记时写系统聊天，广播 `reset` 附带 `progress / progress_rev / progress_placed / bead_colors / filled`；返回 `mode:'pattern'` 与同样字段。
- **前端（`editor.js`）**：顶栏按钮文案改「一键完成」，`countUnfilledDesign()` 统计 `cells[i] >= 0 && !placed[i]`；`autoFillBlockReason()` 返回只读原因 / 空白画布 / 已全部完成三种说明；`syncAutoFillBtn()` 不再设 `disabled`，改切 `.is-blocked`（`enhance.css`：`opacity:.5; filter:saturate(.55); cursor:not-allowed`）与 `aria-disabled`，title 带原因；点击时若被阻止直接 `toast(reason,'info',3400)`，可用才打开弹窗；弹窗去掉模式与颜色选择，只显示未填格数 / 完成百分比与作弊警告；`applyAutoFillResult()` 应用 `res.cells/progress/bead_colors`，并把进度位与错色覆盖变化记成可撤销步骤（`marks` / `tints`），撤销可还原未填与错色；实时 `reset` 的活动条与 toast 文案改为「用『一键完成』按图纸补全了 N 格」。
- **文案统一**：`admin.js`（标记作弊确认与按钮 title）、`explore.js` / `studio.js`（作弊补全徽标 title）、`collab.js` 注释、`Admin.php` / `Db.php` 注释、`enhance.css` 注释、`README.md` 同步改为「一键完成」；历史测试记录中的「一键填满」标注为旧版。
- **验证（隔离数据目录 + 8198）**：4×3 测试图（9 个设计格、3 个空格，预填 2 格且其中 1 格带错色覆盖、另有 1 个未填设计格带错色覆盖）调用 `auto-fill` → `filled=7`、`mode='pattern'`、`cells` 原样不变、`progress` 位图 9 个设计位全为 1 且 3 个空格位仍为 0、`bead_colors` 只保留已填格的错色覆盖（未填格的覆盖被清）、`revision+1`、`progress_rev+1`、`auto_filled=1`、`auto_fill_at` 写入、`pattern_ops` 写入 `[]` 占位行、系统聊天记录「用『一键完成』按图纸补全了 7 格…」；再次调用 → 422 `already_done`；空白画布 → 422 `no_design`；已全部填完（含带错色版本）→ 422 `already_done` 且不修改任何字段；未登录调用 403；`node --check` 全部前端 JS 与 `php -l`（PatternService / Admin / Db）通过；隔离目录已清理。


### 21.7 导出当前拼好的进度（预览成品与导出一致，第十四轮）

- **需求**：原来 PNG / 闪卡导出永远按完整设计 `cells` 出图（成品），画布上的「预览成品」开关对导出无效，用户没法导出「已经拼好的」当前进度；「色号图纸」又只用于打印。
- **`pixel.js` `renderPatternArt(canvas, pattern, options)`**：新增 `options.placed`（长度 `w*h` 的 0/1 数组或 `Uint8Array`）、`options.guide`（默认 `true`）、`options.guideCodes`（默认 `false`）。传入 `placed` 时：`placed[i]` 为 1 的格子照常按豆子渲染（颜色取传入 `cells[i]`，即已合并错色覆盖的实际豆子色）；`placed[i]` 为 0 的设计格在 `guide !== false` 时用 `drawGuideCell()` 画半透明底稿（`guideCodes` 为真时在格底标色号），`guide === false` 时直接留空；空格只留定位点；`chart` 模式忽略 `placed`，始终完整图纸；`numbers` 叠加跳过未拼格。
- **`pixel.js` `exportPatternPng(pattern, options)`**：新增 `options.content`（`'progress' | 'full'`，默认 `full`）、`options.placed`、`options.guide`、`options.guideCodes`。`chart` 为真或未传 `placed` 时退回完整成品；进度模式下：画布渲染传 `placed/guide/guideCodes`；信息行改为「`W×H 格 · 已拼 X / Y 颗（pct%） · N 个颜色 · M 块小板`」；右上副标「豆纸铺 · 当前拼豆进度」；底部说明区分「未拼保留半透明底稿 / 只含已拼豆子（留空）」；文件名 `…_进度.png`（带框）/ `…_纯进度.png`（无框）。完整成品与色号图纸的文件名与文案不变。
- **`editor.js` `openPngDialog()`**：新增「导出内容」二选一 `[data-png-content="progress"|"full"]`（`当前拼好的进度` / `完整成品`），**默认值跟随 `viewPrefs.preview`**（预览成品开着 → `full`，关着 → `progress`），弹窗说明写明可手动切换；进度模式显示两个勾选 `[data-png-guide-codes]`「未拼的格子也标上色号」（默认勾选）与 `[data-png-guide-blank]`「未拼的格子留空（只画已经拼好的豆子）」（勾选后自动禁用标色号）；选「色号图纸」时隐藏内容选择与进度勾选、只显示「标注色号」（始终导完整图纸）；导出调用传 `content / placed / guide / guideCodes`，toast 文案区分「当前拼好的进度 / 当前拼好的豆子 / 完整成品 / 色号图纸」。导出菜单按钮文案改为「导出 PNG（进度 / 成品 / 色号图纸）…」。
- **`editor.js` `openFlashcardDialog()` + `card.js` `openFlashcardExport(pattern, options)`**：新增可选第二参数 `{ progressPattern, placedCount, totalBeads }`；`progressPattern` 为未拼设计格全部置 `-1` 的副本（保留已拼豆子实际颜色），闪卡弹窗在 `placedCount > 0` 时显示勾选 `[data-fc-progress]`「只展示已经拼好的豆子（当前进度 X / Y 颗）」；勾选后 HTML / PNG 闪卡均改用 `progressPattern` 渲染（透明背景上只画已拼豆子），toast 追加「（只含已拼好的豆子）」。未传第二参数时行为与原来一致。
- **验证**：隔离数据目录 + Web 8198 + 无头 Chrome CDP 9335，**21/21 通过、页面 0 报错**：6×6 测试图（30 设计格 / 6 空格；10 格已拼、2 格带错色覆盖；1 个未拼设计格带错色覆盖）——默认内容跟随预览成品开关（关→progress、开→full）；切换 content / style 时各行显隐正确；进度 PNG 与成品 PNG 逐格均色对比（已拼格一致、未拼设计格为底稿 vs 豆子、底稿用设计色不带错色覆盖、空白格一致）；勾选留空后未拼格与空白格同色、标色号自动禁用；闪卡进度版不透明像素 5,550 vs 完整版 16,650；手机 390×844 弹窗不横向溢出（卡片内滚动）、桌面 1440×960 正常。
