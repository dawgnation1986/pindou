<?php
declare(strict_types=1);

namespace Pindou;

final class Api
{
    public static function handle(): never
    {
        $method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
        $path = (string) parse_url((string) ($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH);
        // 兼容 /api.php/xxx 形式：部分 Nginx/虚拟主机部署不配置 rewrite 时，
        // 前端把接口根地址改为 /api.php，通过 PATH_INFO 传入具体路由。
        if (str_starts_with($path, '/api.php')) {
            $path = '/api' . substr($path, strlen('/api.php'));
        }
        $path = '/' . trim($path, '/');
        $input = in_array($method, ['POST', 'PUT', 'PATCH', 'DELETE'], true) ? Http::body() : [];

        // 跨站请求防护：写操作必须来自同源页面（Origin 校验 + 自定义头 / Sec-Fetch-Site 兜底）
        if (!in_array($method, ['GET', 'HEAD', 'OPTIONS'], true)) {
            self::assertSameOrigin();
        }

        try {
            // 读取后台可维护的站点设置，并同步到运行配置（上传上限、尺寸范围、配额等）
            $installed = App::isInstalled();
            Settings::applyToConfig();
            if (!$installed) {
                $allowed = $path === '/api/config' || $path === '/api/health'
                    || str_starts_with($path, '/api/install/')
                    || $path === '/api/install';
                if (!$allowed) {
                    Http::fail('站点还没有完成安装，请先打开安装向导', 503, ['code' => 'not_installed']);
                }
            }
            self::dispatch($method, $path, $input);
        } catch (\Throwable $e) {
            if ($e instanceof \PDOException) {
                error_log('[pindou] db error: ' . $e->getMessage());
                Http::fail('数据存取出了点小状况，请稍后再试', 500);
            }
            error_log('[pindou] error: ' . $e->getMessage() . ' @ ' . $e->getFile() . ':' . $e->getLine());
            Http::fail('服务开了个小差，请稍后再试', 500);
        }
        Http::fail('接口不存在', 404);
    }

    /**
     * 校验写操作是否来自本站页面：拒绝跨站来源，并要求自定义请求头或同源 Fetch 元数据。
     * 旧缓存页面若没有 X-Pindou-Api 头，提示刷新即可（api.js 已统一附带该头）。
     */
    private static function assertSameOrigin(): void
    {
        $origin = trim((string) ($_SERVER['HTTP_ORIGIN'] ?? ''));
        $host = strtolower(trim((string) ($_SERVER['HTTP_HOST'] ?? '')));
        $apiHeader = (string) ($_SERVER['HTTP_X_PINDOU_API'] ?? '');
        if ($origin !== '') {
            $parts = parse_url($origin);
            $oHost = strtolower((string) ($parts['host'] ?? ''));
            if ($oHost !== '' && !empty($parts['port'])) {
                $oHost .= ':' . $parts['port'];
            }
            // 默认端口可省略（http:80 / https:443）
            $scheme = strtolower((string) ($parts['scheme'] ?? ''));
            if ($oHost !== '' && $host !== '' && $oHost !== $host) {
                $defaultPort = ($scheme === 'https' ? 443 : 80);
                $hNoPort = preg_replace('/:\d+$/', '', $host) ?? $host;
                $hPort = (int) ($parts['port'] ?? 0);
                if (!($hNoPort === $oHost || ($hPort === $defaultPort && $hNoPort . ':' . $defaultPort === $oHost))) {
                    Http::fail('请求来源不被允许', 403, ['code' => 'bad_origin']);
                }
            }
        }
        $fetchSite = strtolower((string) ($_SERVER['HTTP_SEC_FETCH_SITE'] ?? ''));
        if ($apiHeader !== '1' && $origin === '' && $fetchSite !== 'same-origin') {
            Http::fail('页面版本可能有点旧，请刷新页面后再试一次', 403, ['code' => 'csrf_check']);
        }
    }

    private static function dispatch(string $method, string $path, array $input): void
    {
        // 基础信息
        if ($method === 'GET' && $path === '/api/health') {
            Http::json(['ok' => true, 'time' => App::now(), 'service' => '豆纸铺']);
        }
        if ($method === 'GET' && $path === '/api/config') {
            $demo = Db::one("SELECT id FROM users WHERE username = 'demo' LIMIT 1");
            Http::json([
                'ok' => true,
                'installed' => App::isInstalled(),
                'ws_url' => App::wsUrl(),
                'ws_port' => (int) App::config('ws_port'),
                'max_upload_mb' => round((int) App::config('max_upload_bytes') / 1048576, 1),
                'max_dimension' => (int) App::config('max_dimension'),
                'min_dimension' => (int) App::config('min_dimension'),
                'quota_mb' => round((int) App::config('quota_bytes') / 1048576),
                'site_name' => Settings::get('site_name'),
                'site_tagline' => Settings::get('site_tagline'),
                'announcement' => Settings::get('announcement'),
                'announcements' => NoticeService::publicList(),
                'registration_open' => Settings::get('registration_open') === '1',
                'demo' => $demo ? ['username' => 'demo', 'password' => 'pindou123'] : null,
            ]);
        }

        // 安装向导（仅未安装时可用）
        if ($method === 'GET' && $path === '/api/install/status') {
            Http::json(InstallService::status());
        }
        if ($method === 'POST' && $path === '/api/install/run') {
            $res = InstallService::run($input);
            Http::json(['ok' => true, 'user' => $res['user'], 'redirect' => '/admin']);
        }
        if ($method === 'GET' && $path === '/api/palette') {
            Http::json(['ok' => true, 'colors' => Palette::all()]);
        }

        // 认证
        if ($method === 'POST' && $path === '/api/auth/register') {
            $user = Auth::register($input);
            Http::json(['ok' => true, 'user' => Auth::payload($user)]);
        }
        if ($method === 'POST' && $path === '/api/auth/login') {
            $user = Auth::login($input);
            Http::json(['ok' => true, 'user' => Auth::payload($user)]);
        }
        if ($method === 'POST' && $path === '/api/auth/logout') {
            Auth::logout();
            Http::json(['ok' => true]);
        }
        if ($method === 'GET' && $path === '/api/auth/me') {
            $user = Auth::current();
            if (!$user) {
                Http::json(['ok' => true, 'user' => null]);
            }
            Http::json([
                'ok' => true,
                'user' => Auth::payload($user),
                'storage' => PatternService::storageInfo((int) $user['id']),
                'social' => SocialService::summary((int) $user['id']),
            ]);
        }
        if ($method === 'PUT' && $path === '/api/me') {
            $user = Auth::requireUser();
            $updated = Auth::updateProfile((int) $user['id'], $input);
            Http::json(['ok' => true, 'user' => Auth::payload($updated)]);
        }
        if ($method === 'PUT' && $path === '/api/me/password') {
            $user = Auth::requireUser();
            Auth::changePassword((int) $user['id'], Http::str($input['old_password'] ?? ''), Http::str($input['new_password'] ?? ''));
            Http::json(['ok' => true]);
        }
        if ($method === 'PUT' && $path === '/api/me/appearance') {
            $user = Auth::requireUser();
            $theme = Auth::updateAppearance((int) $user['id'], $input['theme'] ?? null);
            Http::json(['ok' => true, 'theme' => $theme, 'user' => Auth::payload(Auth::find((int) $user['id']) ?? $user)]);
        }
        if ($method === 'POST' && $path === '/api/me/avatar') {
            $user = Auth::requireUser();
            if (!isset($_FILES['image'])) {
                Http::fail('没有收到头像图片');
            }
            AvatarService::store($_FILES['image'], (int) $user['id']);
            $fresh = Auth::find((int) $user['id']);
            Audit::log('avatar.update', 'user', (int) $user['id'], '上传了新的头像图片');
            Http::json(['ok' => true, 'user' => Auth::payload($fresh ?? $user)]);
        }
        if ($method === 'DELETE' && $path === '/api/me/avatar') {
            $user = Auth::requireUser();
            AvatarService::clear((int) $user['id']);
            $fresh = Auth::find((int) $user['id']);
            Http::json(['ok' => true, 'user' => Auth::payload($fresh ?? $user)]);
        }

        // 首页与广场
        if ($method === 'GET' && $path === '/api/home') {
            $user = Auth::current();
            Http::json(['ok' => true] + PatternService::homeData($user ? (int) $user['id'] : null));
        }
        if ($method === 'GET' && $path === '/api/explore') {
            $user = Auth::current();
            $data = PatternService::listPublic([
                'sort' => $_GET['sort'] ?? 'hot',
                'tag' => $_GET['tag'] ?? '',
                'q' => $_GET['q'] ?? '',
                'limit' => $_GET['limit'] ?? 24,
                'offset' => $_GET['offset'] ?? 0,
            ], $user ? (int) $user['id'] : null);
            Http::json(['ok' => true] + $data);
        }

        // 图纸集合
        if ($path === '/api/patterns') {
            $user = Auth::requireUser();
            if ($method === 'GET') {
                Http::json(['ok' => true] + PatternService::listOwn((int) $user['id']));
            }
            if ($method === 'POST') {
                $pattern = PatternService::create((int) $user['id'], $input);
                Http::json(['ok' => true, 'pattern' => PatternService::summary($pattern, true, PatternService::ownerOf($pattern))]);
            }
        }

        // 豆仓实时状态轮询（轻量：协作开关 / 冻结 / 在线人数）
        if ($method === 'GET' && $path === '/api/patterns/live') {
            $user = Auth::requireUser();
            Http::json(['ok' => true] + PatternService::liveStatus((int) $user['id']));
        }

        // 图片上传
        if ($method === 'POST' && $path === '/api/uploads') {
            $user = Auth::requireUser();
            if (!isset($_FILES['image'])) {
                Http::fail('没有收到图片文件');
            }
            Http::json(['ok' => true, 'upload' => UploadService::store($_FILES['image'], (int) $user['id'])]);
        }

        // 单张图纸
        if (preg_match('#^/api/patterns/(\d+)$#', $path, $m)) {
            $id = (int) $m[1];
            if ($method === 'GET') {
                $token = PatternService::tokenFromRequest($_GET);
                $roomTicket = PatternService::roomTicketFromRequest($_GET);
                $access = PatternService::access($id, $token, $roomTicket);
                Http::json(['ok' => true, 'pattern' => PatternService::detail($access)]);
            }
            $user = Auth::requireUser();
            if ($method === 'PATCH') {
                $p = PatternService::updateMeta($id, (int) $user['id'], $input);
                Http::json(['ok' => true, 'pattern' => PatternService::summary($p, true, PatternService::ownerOf($p))]);
            }
            if ($method === 'DELETE') {
                Http::json(['ok' => true] + PatternService::delete($id, (int) $user['id']));
            }
        }

        // 图纸动作
        if (preg_match('#^/api/patterns/(\d+)/([a-z\-]+)$#', $path, $m)) {
            $id = (int) $m[1];
            $action = $m[2];

            if ($action === 'publish' && $method === 'POST') {
                $user = Auth::requireUser();
                $p = PatternService::publish($id, (int) $user['id'], $input);
                Http::json(['ok' => true, 'pattern' => PatternService::summary($p, true, PatternService::ownerOf($p))]);
            }
            if ($action === 'unpublish' && $method === 'POST') {
                $user = Auth::requireUser();
                $p = PatternService::unpublish($id, (int) $user['id']);
                Http::json(['ok' => true, 'pattern' => PatternService::summary($p, true, PatternService::ownerOf($p))]);
            }
            if ($action === 'collab' && $method === 'POST') {
                $user = Auth::requireUser();
                $enabled = !empty($input['enabled']);
                $p = PatternService::setCollab($id, (int) $user['id'], $enabled);
                Http::json(['ok' => true, 'pattern' => PatternService::summary($p, true, PatternService::ownerOf($p))]);
            }
            if ($action === 'duplicate' && $method === 'POST') {
                $user = Auth::requireUser();
                $p = PatternService::duplicate($id, (int) $user['id']);
                Http::json(['ok' => true, 'pattern' => PatternService::summary($p, true, PatternService::ownerOf($p))]);
            }
            if ($action === 'fork' && $method === 'POST') {
                $user = Auth::requireUser();
                $p = PatternService::fork($id, (int) $user['id']);
                Http::json(['ok' => true, 'pattern' => PatternService::summary($p, true, PatternService::ownerOf($p))]);
            }
            if ($action === 'like' && $method === 'POST') {
                $user = Auth::requireUser();
                Http::json(['ok' => true] + PatternService::toggleLike($id, (int) $user['id']));
            }
            if ($action === 'ops') {
                if ($method === 'POST') {
                    Http::json(['ok' => true] + PatternService::applyOps($id, $input));
                }
                if ($method === 'GET') {
                    $after = Http::int($_GET['after'] ?? 0);
                    $afterProgress = Http::int($_GET['after_progress'] ?? -1);
                    $token = PatternService::tokenFromRequest($_GET);
                    $roomTicket = PatternService::roomTicketFromRequest($_GET);
                    Http::json(['ok' => true] + PatternService::getOps($id, $after, $token, $roomTicket, $afterProgress));
                }
            }
            if ($action === 'progress' && $method === 'POST') {
                Http::json(['ok' => true] + PatternService::applyProgress($id, $input));
            }
            if ($action === 'messages' && $method === 'GET') {
                $after = Http::int($_GET['after'] ?? 0);
                $token = PatternService::tokenFromRequest($_GET);
                $roomTicket = PatternService::roomTicketFromRequest($_GET);
                Http::json(['ok' => true] + PatternService::messages($id, $after, $token, $roomTicket));
            }
            if ($action === 'chat' && $method === 'POST') {
                Http::json(['ok' => true, 'message' => PatternService::addMessage($id, $input)]);
            }
            if ($action === 'realtime-ticket' && $method === 'POST') {
                Http::json(['ok' => true] + PatternService::realtimeTicket($id, $input));
            }
            if ($action === 'presence' && $method === 'POST') {
                Http::json(['ok' => true] + PatternService::heartbeatPresence($id, $input));
            }
            if ($action === 'presence-leave' && $method === 'POST') {
                Http::json(['ok' => true] + PatternService::leavePresence($id, $input));
            }
            if ($action === 'auto-fill' && $method === 'POST') {
                Http::json(['ok' => true] + PatternService::autoFill($id, $input));
            }
            if ($action === 'room-password' && $method === 'POST') {
                $user = Auth::requireUser();
                $p = PatternService::setRoomPassword($id, (int) $user['id'], Http::str($input['password'] ?? ''));
                Http::json(['ok' => true, 'pattern' => PatternService::summary($p, true, PatternService::ownerOf($p))]);
            }
            if ($action === 'room-unlock' && $method === 'POST') {
                Http::json(['ok' => true] + PatternService::unlockRoom($id, $input));
            }
            if ($action === 'freeze' && $method === 'POST') {
                $user = Auth::requireUser();
                $frozen = !empty($input['frozen']);
                $p = PatternService::setFrozen($id, (int) $user['id'], $frozen);
                Http::json(['ok' => true, 'pattern' => PatternService::summary($p, true, PatternService::ownerOf($p))]);
            }
            if ($action === 'room-mute' && $method === 'POST') {
                $user = Auth::requireUser();
                $res = RoomService::setMuted($id, (int) $user['id'], Http::str($input['actor_key'] ?? ''), !empty($input['muted']));
                Http::json(['ok' => true] + $res);
            }
            if ($action === 'room-kick' && $method === 'POST') {
                $user = Auth::requireUser();
                $res = RoomService::kick(
                    $id,
                    (int) $user['id'],
                    Http::str($input['actor_key'] ?? ''),
                    Http::str($input['client_id'] ?? ''),
                    Http::int($input['minutes'] ?? 30),
                    Http::str($input['reason'] ?? ''),
                    Http::str($input['actor_name'] ?? '')
                );
                Http::json(['ok' => true] + $res);
            }
            if ($action === 'room-bans' && $method === 'GET') {
                $user = Auth::requireUser();
                Http::json(['ok' => true] + RoomService::bans($id, (int) $user['id']));
            }
            if ($action === 'room-unban' && $method === 'POST') {
                $user = Auth::requireUser();
                Http::json(['ok' => true] + RoomService::unban($id, (int) $user['id'], Http::str($input['actor_key'] ?? '')));
            }
            if ($action === 'leave' && $method === 'POST') {
                $user = Auth::requireUser();
                Http::json(['ok' => true] + PatternService::leaveRoom($id, (int) $user['id'], $input));
            }
            if ($action === 'room-return' && $method === 'POST') {
                $user = Auth::requireUser();
                Http::json(['ok' => true] + PatternService::returnToRoom($id, (int) $user['id']));
            }
        }

        // 社交：用户搜索、好友、私聊、通知
        if ($method === 'GET' && $path === '/api/users/search') {
            $user = Auth::requireUser();
            Http::json(['ok' => true] + SocialService::search((int) $user['id'], (string) ($_GET['q'] ?? '')));
        }
        if ($method === 'GET' && preg_match('#^/api/users/(\d+)$#', $path, $m)) {
            $user = Auth::requireUser();
            Http::json(['ok' => true] + SocialService::profile((int) $user['id'], (int) $m[1]));
        }
        if ($method === 'GET' && $path === '/api/friends') {
            $user = Auth::requireUser();
            Http::json(['ok' => true] + SocialService::friends((int) $user['id']));
        }
        if ($method === 'POST' && $path === '/api/friends/request') {
            $user = Auth::requireUser();
            Http::json(['ok' => true] + SocialService::requestFriend((int) $user['id'], $input));
        }
        if ($method === 'POST' && preg_match('#^/api/friends/(\d+)/accept$#', $path, $m)) {
            $user = Auth::requireUser();
            Http::json(['ok' => true] + SocialService::acceptFriend((int) $user['id'], (int) $m[1]));
        }
        if ($method === 'POST' && preg_match('#^/api/friends/(\d+)/reject$#', $path, $m)) {
            $user = Auth::requireUser();
            Http::json(['ok' => true] + SocialService::rejectFriend((int) $user['id'], (int) $m[1]));
        }
        if ($method === 'DELETE' && preg_match('#^/api/friends/(\d+)$#', $path, $m)) {
            $user = Auth::requireUser();
            Http::json(['ok' => true] + SocialService::removeFriend((int) $user['id'], (int) $m[1]));
        }
        if ($method === 'GET' && $path === '/api/social/summary') {
            $user = Auth::requireUser();
            Http::json(['ok' => true] + SocialService::summary((int) $user['id']));
        }
        if ($method === 'GET' && $path === '/api/messages/conversations') {
            $user = Auth::requireUser();
            Http::json(['ok' => true] + SocialService::conversations((int) $user['id']));
        }
        if ($method === 'GET' && preg_match('#^/api/messages/(\d+)$#', $path, $m)) {
            $user = Auth::requireUser();
            Http::json(['ok' => true] + SocialService::messages((int) $user['id'], (int) $m[1], Http::int($_GET['after'] ?? 0)));
        }
        if ($method === 'POST' && preg_match('#^/api/messages/(\d+)$#', $path, $m)) {
            $user = Auth::requireUser();
            Http::json(['ok' => true] + SocialService::send((int) $user['id'], (int) $m[1], $input));
        }
        if ($method === 'POST' && preg_match('#^/api/messages/(\d+)/share$#', $path, $m)) {
            $user = Auth::requireUser();
            Http::json(['ok' => true] + SocialService::share((int) $user['id'], (int) $m[1], $input));
        }
        if ($method === 'GET' && $path === '/api/notifications') {
            $user = Auth::requireUser();
            Http::json(['ok' => true] + SocialService::notifications((int) $user['id']));
        }
        if ($method === 'POST' && $path === '/api/notifications/read') {
            $user = Auth::requireUser();
            Http::json(['ok' => true] + SocialService::readNotifications((int) $user['id'], $input['ids'] ?? 'all'));
        }

        // 管理员后台
        if (str_starts_with($path, '/api/admin/')) {
            $sub = substr($path, strlen('/api/admin'));
            Admin::handle($method, $sub === '' ? '/' : $sub, $input);
        }

        Http::fail('接口不存在', 404);
    }
}
