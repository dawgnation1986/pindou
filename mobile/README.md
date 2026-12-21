# 豆纸铺 · 安卓 App（React Native + Expo）

把豆纸铺网站装进安卓手机的一个轻量 WebView 壳：打开 App 填上你的豆纸铺地址（局域网 `http://192.168.x.x:8188` 或已部署的 `https://` 域名），就能在手机上浏览、画室协作、导出图纸。

> 定位与网站一致：**拼豆为主，色号图纸是辅助拼豆的对照工具**。App 只是壳，图纸算法、色号图纸视图、闪卡、协作全部由网站提供，改网站即改 App。

## 目录

```
mobile/
├─ App.js            唯一页面：地址设置/持久化、顶栏、WebView、下载桥、错误重试
├─ index.js          Expo 入口（registerRootComponent）
├─ app.json          应用名「豆纸铺」、包名 com.douzhipu.pindou、权限与插件配置
├─ assets/           图标（icon / adaptive icon / splash / favicon，均由网站 favicon 风格重绘）
├─ package.json      依赖与脚本
└─ README.md
```

## 功能

- **服务器地址（随时可换）**：首次启动填写地址（没写协议时：本机 / 局域网 IP / 带端口默认补 `http://`，其它域名如 `xxx.trycloudflare.com` 默认补 `https://`），点「测试并打开」会先请求 `/api/health` 检查能不能连上并显示用时，失败会给提示但仍可点「仍然打开这个地址」；保存后记在本机（AsyncStorage）。顶栏右上角随时点「更换地址」回到地址页，地址页会列出最近用过的地址（最多 6 个，点一下填入），失败页也有「重试 / 更换地址」。
- **安全区与状态栏**：`react-native-safe-area-context` 处理刘海/挖孔与手势条，状态栏与顶栏统一奶油纸色 `#FBF2E3`。
- **安卓返回键**：网页可后退时后退；在地址页时返回画布；否则退出。
- **外链处理**：站外链接、`mailto:`、`tel:` 交给系统打开；站内路由留在 WebView。
- **导出与分享（关键桥接）**：豆纸铺的 PNG / `.pindou.json` / 闪卡 HTML 都是 blob 下载，安卓 WebView 原生不支持。`App.js` 注入脚本拦截 `<a download>` 的 `blob:`/`data:` 点击，把文件读成 base64 交给原生写进缓存目录 `pindou-exports/`，再唤起系统分享面板（保存到相册 / 文件 / 发好友）。
- **图片上传**：创建页选照片、头像/封面、导入 `.pindou.json` 使用网页的 `<input type="file">`，`react-native-webview` 自带文件选择器，直接调系统相册/文件。
- **明文 HTTP**：通过 `expo-build-properties` 配置 `android.usesCleartextTraffic = true`，局域网 `http://…:8188` 可直接访问（正式公网部署请上 HTTPS）。

## 运行与打包

环境要求：Node.js 18+、JDK 17、Android Studio（含 Android SDK 与模拟器，或 USB 调试真机）。

```bash
cd mobile
npm install

# 1) 开发运行（首次自动 prebuild 生成 android/ 并编译安装到模拟器或真机）
npm run run:android

# 2) 只想先在 Expo Go 里预览界面（需手机安装 Expo Go 且能访问 Metro）
npm run start

# 3) 只验证 JS 能否打包（不依赖 Android SDK）
npm run export:android

# 4) 检查依赖与配置
npm run doctor
```

### 打正式安装包（APK / AAB）

最省事的方式是 EAS Build（云端构建，无需本机装 Android SDK）：

```bash
npm install -g eas-cli
eas login
eas build:configure          # 生成 eas.json
eas build -p android --profile preview     # 输出可安装的 APK
eas build -p android --profile production  # 输出上架用 AAB
```

或本机离线构建（已装 Android SDK）：

```bash
npx expo prebuild --platform android
cd android && ./gradlew assembleRelease
# 产物：android/app/build/outputs/apk/release/app-release.apk
```

### 用 GitHub Actions 云端出 APK（无需本机 Android SDK）

仓库自带工作流 `.github/workflows/android-apk.yml`：

- **触发**：推送到 `main` 且改动 `mobile/**`（或工作流文件本身）自动运行；也可以在 GitHub 仓库的 **Actions** 页选「Build Android APK」→「Run workflow」手动触发。
- **流程**：ubuntu-latest → Node 22（npm 缓存）→ JDK 17（temurin）→ `npm ci` → `npx expo prebuild --platform android --no-install` → `./gradlew assembleRelease --no-daemon` → 校验 APK 内含 `assets/index.android.bundle` → 上传 Artifact。
- **下载**：打开该次运行详情页，页面底部 **Artifacts** 下载 `pindou-android-release-apk`（zip 内 `app-release.apk`，默认保留 30 天）。
- **说明**：这里用的是 **release 构建**（不是 debug）：Expo 预生成的 `android/app/build.gradle` 里 `release` 默认用 `debug.keystore` 签名，APK 内已经打包好 Hermes 压缩后的 JS，**装到手机直接可用、不需要电脑开 Metro**；要正式上架/长期使用请换成自己的 keystore（或走上方 EAS Build）。
- **为什么以前那个 `app-debug.apk` 打开只停在启动图？** `assembleDebug` 是调试包，按 React Native 规则**不内嵌 JS**，运行时要去 `localhost:8081` 找 Metro 开发服务器，手机上连不到就只剩启动图。所以请改用 release 产物（Artifact 名带 `release`）。

### 开屏与加载保险（不会卡死在启动图）

- 原生启动图 `SplashScreen.hideAsync()` 在进入界面后立即收起，并有 3.5 秒兜底定时器：就算初始化卡住也会强制收起启动图，露出应用内界面。
- 读取已保存地址（AsyncStorage）最多等 2.2 秒，超时也直接进入地址页，不会因为存储异常卡在开屏。
- `AppErrorBoundary`：界面渲染抛错时显示兜底页（「重新加载」或「清除地址并重新填写」），不会只剩 logo。
- WebView 只在真正加载失败（`onError` / 服务器 HTTP 5xx）时弹出错误层提供「重试 / 更换地址」；**20 秒加载超时提示已移除**（页面已经打开但资源未全部结束时它会误弹，挡在画布上）。
- 注意：这些保险都在 JS 里生效；如果安装的是**不带 JS bundle 的 debug 包**（如旧 `app-debug.apk`），JavaScript 根本不会执行，所以必须用 release 产物 `app-release.apk`。

### 备用隧道（Cloudflare 临时隧道被限流时）

`cloudflared` 创建 quick tunnel 的接口偶尔会返回 `429 Too Many Requests` / `error code: 1015`（共享出口 IP 限流），等几分钟再试即可；急着测试时可以临时用 SSH 隧道（本机有 OpenSSH 客户端）：

```bash
# 当前可用：localhost.run（都经 127.0.0.1:8190 单端口代理）
ssh -R 80:127.0.0.1:8190 nokey@localhost.run
# 输出类似：https://f4d67bde731a8c.app.lhr.life tunneled with tls termination
# 注意：localhost.run 请求多了会限速（日志出现 slowed by N seconds），等不及可换 Tunnelmole：
npx tunnelmole 8190
# 输出类似：https://xxxx-ip-<ip>.tunnelmole.net（无警告页，但不转发 WebSocket，实时协作会降级为轮询）

# Serveo 也可，但匿名隧道只活 10 分钟（会提示 anonymous tunnels last 10 minutes）
ssh -R 80:127.0.0.1:8190 serveo.net
```

把它打印的 `https://…` 填进 App 地址页即可（支持 `wss://域名/ws` 实时协作）；`Ctrl+C` 关闭，地址每次重连都会变。localhost.run 免费档有约 0.8 秒延迟且域名会轮换。`tunnel-proxy.mjs` 会对非本机 Host 强制补 `X-Forwarded-Proto: https`（localhost.run 不传这个头，不补的话 `/api/config` 会返回 `ws://域名:8081/ws`）。`start-tunnel.bat` 里的 cloudflared 已加 `--protocol http2 --edge-ip-version 4`，避免部分网络封 QUIC/UDP 导致隧道连上又掉线。

## 真机安装前须知（GitHub Actions 产物）

- Artifact 需登录 GitHub 账号下载；下载 zip 解压得到 `app-release.apk`，传到手机（或 `adb install app-release.apk`）即可安装（需允许「安装未知来源应用」）。
- 建议先卸载旧的 debug 版再装 release 版（两者包名同为 `com.douzhipu.pindou`，签名相同都是 debug.keystore，一般可直接覆盖，若提示安装失败就先卸载旧的）。
- 首次打开会进入地址页：按上方「Cloudflare 免费隧道」填 `https://xxxx.trycloudflare.com`，或按「手机上怎么连到电脑上的豆纸铺」填局域网地址，点「测试并打开」。

## 手机不在同一 Wi-Fi / 没有局域网 IP 时：Cloudflare 免费隧道

`127.0.0.1` 只能电脑自己访问，手机测试推荐用电脑上现成的隧道脚本（无需公网服务器、无需改路由器）：

1. 电脑上先正常运行 `D:\Pdou\start.bat`（网站 8188 + 实时协作 8081）。
2. 再双击（或命令行运行）`D:\Pdou\start-tunnel.bat`，它会：
   - 启动 `bin\tunnel-proxy.mjs` 单端口代理（`127.0.0.1:8190`：网页/接口转给 8188，WebSocket `/ws` 转给 8081）；
   - 启动 `cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8190`（需本机已安装 `cloudflared`，当前这台电脑已装在 `C:\Program Files (x86)\cloudflared\cloudflared.exe`，脚本会自动找到）。
3. 等日志出现 `https://xxxx-xxxx.trycloudflare.com`，把这个地址填进 App 地址页（会自动按 `https://` 处理），点「测试并打开」。**隧道地址每次重启都会变**，变了就在 App 里点「更换地址」重新粘贴，历史地址列表留着旧地址方便对照。
4. HTTPS 访问时后端自动返回同源 `wss://域名/ws`，实时协作走 `/ws` 升级请求；若隧道/代理不支持 WebSocket，画室会自动降级成轮询，填色与聊天仍可用。
5. 测完在 `start-tunnel.bat` 窗口按 `Ctrl+C` 停隧道，并关掉最小化的「豆纸铺 隧道代理」窗口。quick tunnel 没有可用性保证，且地址随机、知道链接就能访问，只适合临时测试；长期公网使用请用命名隧道或自己的 HTTPS 反向代理，并设置 `PINDOU_WS_URL`。

## 手机上怎么连到电脑上的豆纸铺

1. 电脑上用**局域网模式**启动服务（默认脚本只监听 `127.0.0.1`，手机访问不到）：
   - `D:\Pdou\bin\start-web-lan.bat`（网站监听 `0.0.0.0:8188`）
   - `D:\Pdou\bin\start-collab-lan.bat`（实时协作监听 `0.0.0.0:8081`）
   - 首次运行 Windows 防火墙会弹窗，需允许「专用网络」访问；实时的 WS 地址会自动按手机访问的 Host 推导为 `ws://192.168.x.x:8081/ws`，连不上时仍可降级轮询；
2. 手机与电脑连同一个 Wi-Fi，在电脑上用 `ipconfig` 找到局域网 IPv4（如 `192.168.1.5`）；
3. 打开 App 地址填 `http://192.168.1.5:8188`。

> 安全提示：局域网脚本会把网站暴露给同一 Wi-Fi 下的设备，公共 Wi-Fi 下建议改回默认的本机脚本 `bin\start-web.bat` / `bin\start-collab.bat`；公网使用请走 HTTPS 反向代理并设置 `PINDOU_WS_URL=wss://域名/ws`。

## 已验证 / 未验证

- 已通过：`node --check index.js`、`expo export --platform android`（Metro 638 模块打包成功）、`npx expo config --type prebuild` 插件展开无报错、`npx expo prebuild --platform android`（生成的 `AndroidManifest.xml` 含 `android:usesCleartextTraffic="true"`、包名 `com.douzhipu.pindou`、启动页底色 `#FFF9EF`）、`npx expo-doctor` 20/20 通过；第十一轮 App 地址页增强（地址历史 / 测试连接 / 自动补协议 / 右上角「更换地址」）已用 `@babel/parser` 做 JSX 语法校验通过，推送 `mobile/**` 后 GitHub Actions 会重新出 APK。Cloudflare 免费隧道已实测：`/api/health` 200、`/api/config` 返回 `wss://域名/ws`、`wss://域名/ws` 经隧道升级成功并收到业务错误包 `ticket_invalid`（说明 HTTP 与 WebSocket 都打通）。
- 未验证：本机没有 Android SDK / 模拟器 / 真机，**新版 APK 真机安装、在 App 内填隧道地址打开、WebView 内导出与分享、文件选择器尚未在设备上实测**；首次在真机跑时请重点走一遍「更换地址 → 测试并打开隧道地址」「导出 PNG → 分享」「创建页上传照片」「画室触摸绘制 / 新工具（直线/矩形/圆形/对称） / 缩放」。

## 已知限制

- 依赖网站可达：App 不内置站点，电脑关机或地址变了就打不开（失败页可改地址）。
- 闪卡 HTML 导出后在 App 内点击会交给系统浏览器/其他应用打开，离线收藏效果与网站一致。
- 画室在手机上的缩放/平移沿用网站的触屏适配（单指绘制、双指手势），若在真机上发现手势冲突，优先在网站 `editor.js` 调整，App 侧不用改。
- 未接入推送通知；网站站内铃铛/私聊仍靠轮询。
- 当前图标与启动图由 GD 脚本生成（`assets/*.png`），改图后重新 `prebuild` / 重新打包即可。
