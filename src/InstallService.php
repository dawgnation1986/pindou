<?php
declare(strict_types=1);

namespace Pindou;

/**
 * 安装向导：全新站点首次访问 /install 时完成初始化。
 * - 检查运行环境（PHP 版本、扩展、目录可写）
 * - 创建管理员账号（可同时写入演示数据）
 * - 写入站点设置与 storage/installed.lock
 */
final class InstallService
{
    public static function status(): array
    {
        $checks = [
            'php' => [
                'label' => 'PHP 版本（需要 8.0 以上）',
                'ok' => version_compare(PHP_VERSION, '8.0.0', '>='),
                'detail' => '当前 ' . PHP_VERSION,
            ],
            'pdo_sqlite' => [
                'label' => 'PDO SQLite 数据库扩展',
                'ok' => extension_loaded('pdo_sqlite'),
                'detail' => extension_loaded('pdo_sqlite') ? '已加载' : '未加载',
            ],
            'gd' => [
                'label' => 'GD 图像扩展（生成封面、处理头像）',
                'ok' => extension_loaded('gd'),
                'detail' => extension_loaded('gd') ? '已加载' : '未加载',
            ],
            'mbstring' => [
                'label' => 'mbstring 字符串扩展',
                'ok' => extension_loaded('mbstring'),
                'detail' => extension_loaded('mbstring') ? '已加载' : '未加载',
            ],
            'storage' => [
                'label' => 'storage 目录可写',
                'ok' => is_dir(App::config('storage')) && is_writable(App::config('storage')),
                'detail' => (string) App::config('storage'),
            ],
            'users_dir' => [
                'label' => '用户存储目录可写',
                'ok' => is_dir(App::config('users_dir')) && is_writable(App::config('users_dir')),
                'detail' => (string) App::config('users_dir'),
            ],
        ];
        $ok = true;
        foreach ($checks as $c) {
            if (!$c['ok']) {
                $ok = false;
                break;
            }
        }
        return [
            'ok' => true,
            'installed' => App::isInstalled(),
            'ready' => $ok,
            'checks' => array_map(static fn($k, $c) => ['key' => $k] + $c, array_keys($checks), $checks),
            'defaults' => [
                'site_name' => Settings::get('site_name', '豆纸铺'),
                'site_tagline' => Settings::get('site_tagline', '把喜欢的瞬间，拼成一颗一颗的小确幸'),
            ],
        ];
    }

    public static function run(array $input): array
    {
        if (App::isInstalled()) {
            Http::fail('站点已经安装过了，不需要重复安装', 403, ['code' => 'already_installed']);
        }
        $status = self::status();
        if (!$status['ready']) {
            Http::fail('运行环境还有未满足的条件，请先按清单处理后再安装', 422, ['code' => 'env_not_ready']);
        }

        $siteName = trim(preg_replace('/\s+/u', ' ', strip_tags(Http::str($input['site_name'] ?? ''))) ?? '');
        if ($siteName === '' || mb_strlen($siteName) > 20) {
            Http::fail('站点名称需要 1–20 个字', 422);
        }
        $tagline = trim(strip_tags(Http::str($input['site_tagline'] ?? '')));
        if (mb_strlen($tagline) > 60) {
            Http::fail('站点标语最多 60 个字', 422);
        }
        $username = strtolower(trim(Http::str($input['username'] ?? '')));
        if (!preg_match('/^[a-z0-9_]{3,20}$/', $username)) {
            Http::fail('管理员用户名需要 3–20 位，只支持小写字母、数字和下划线', 422);
        }
        $displayName = trim(preg_replace('/\s+/u', ' ', strip_tags(Http::str($input['display_name'] ?? ''))) ?? '');
        if ($displayName === '') {
            $displayName = $username;
        }
        $displayName = mb_substr($displayName, 0, 16);
        $password = Http::str($input['password'] ?? '');
        if (mb_strlen($password) < 6 || mb_strlen($password) > 72) {
            Http::fail('管理员密码需要 6–72 位', 422);
        }
        $seedDemo = !empty($input['seed_demo']) && $input['seed_demo'] !== '0';
        if ($seedDemo && in_array($username, ['demo', 'xiaoman', 'ali', 'lulu'], true)) {
            Http::fail('勾选演示数据时，管理员用户名不能和演示账号（demo / xiaoman / ali / lulu）重名，换一个或取消勾选', 422);
        }

        $pdo = Db::pdo();
        $now = App::now();
        $emojis = ['🧸', '🌷', '🍄', '🐱', '🍋', '🌈', '🍰', '🍓', '🐰', '🌙', '✨', '🧵', '🍪', '🐥'];

        try {
            if ($seedDemo) {
                Seed::run($pdo);
            }
            // 重新读取一次，确认用户名仍未被占用
            $exists = Db::one('SELECT id FROM users WHERE username = ?', [$username]);
            if ($exists) {
                Http::fail('这个用户名已经存在了，换一个试试', 409);
            }
            Db::run(
                'INSERT INTO users (username, display_name, password_hash, avatar_color, avatar_emoji, bio, quota_bytes, role, status, created_at, last_login_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [
                    $username,
                    $displayName,
                    password_hash($password, PASSWORD_DEFAULT),
                    '#D98E5F',
                    $emojis[array_rand($emojis)],
                    '豆纸铺的站长，正在认真打理这间小店。',
                    (int) App::config('quota_bytes'),
                    'admin',
                    'active',
                    $now,
                    $now,
                ]
            );
            $adminId = Db::lastId();
            Settings::save([
                'site_name' => $siteName,
                'site_tagline' => $tagline,
                'registration_open' => !empty($input['registration_open']) && $input['registration_open'] !== '0',
            ]);
            Db::writeInstallLock($pdo, $username);
            Auth::issueSession($adminId);
            Audit::log('install', 'site', $adminId, '完成了站点安装，管理员：@' . $username . ($seedDemo ? '（含演示数据）' : ''), $adminId, $displayName);
            $user = Auth::find($adminId);
            return ['user' => $user ? Auth::payload($user) : null];
        } catch (\Throwable $e) {
            if ($e instanceof \RuntimeException) {
                throw $e;
            }
            throw $e;
        }
    }
}
