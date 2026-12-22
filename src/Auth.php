<?php
declare(strict_types=1);

namespace Pindou;

final class Auth
{
    private const COOKIE = 'pindou_session';
    private const TTL = 2592000; // 30 天

    /** 用户公开字段（不含密码哈希） */
    private const USER_COLS = 'id, username, display_name, avatar_color, avatar_emoji, avatar_image, bio, quota_bytes, role, status, theme_json, created_at, last_login_at';

    private static ?array $user = null;
    private static bool $resolved = false;

    public static function current(): ?array
    {
        if (self::$resolved) {
            return self::$user;
        }
        self::$resolved = true;
        $token = (string) ($_COOKIE[self::COOKIE] ?? '');
        if ($token === '' || !preg_match('/^[a-f0-9]{64}$/', $token)) {
            return null;
        }
        $row = Db::one(
            'SELECT u.id, u.username, u.display_name, u.avatar_color, u.avatar_emoji, u.avatar_image, u.bio, u.quota_bytes, u.role, u.status, u.theme_json, u.created_at, u.last_login_at, u.banned_until, s.expires_at
             FROM sessions s JOIN users u ON u.id = s.user_id
             WHERE s.token = ? AND s.expires_at > ?',
            [$token, App::now()]
        );
        // 被停用 / 封禁的账号即使还留着旧 Cookie，也不再放行；临时封禁到期后自动解封
        if ($row) {
            $status = (string) ($row['status'] ?? 'active');
            if ($status === 'banned') {
                $until = (int) ($row['banned_until'] ?? 0);
                if ($until > 0 && $until <= App::now()) {
                    self::releaseExpiredBans((int) $row['id']);
                    $status = 'active';
                }
            }
            if ($status === 'active') {
                self::$user = $row;
            }
        }
        return self::$user;
    }

    /**
     * 把已到期的临时封禁恢复为正常账号；传入 $userId 时只处理该用户。
     */
    public static function releaseExpiredBans(?int $userId = null): int
    {
        $now = App::now();
        if ($userId !== null) {
            return Db::run(
                "UPDATE users SET status = 'active', banned_until = 0, ban_reason = '' WHERE id = ? AND status = 'banned' AND banned_until > 0 AND banned_until <= ?",
                [$userId, $now]
            );
        }
        return Db::run(
            "UPDATE users SET status = 'active', banned_until = 0, ban_reason = '' WHERE status = 'banned' AND banned_until > 0 AND banned_until <= ?",
            [$now]
        );
    }

    public static function requireUser(): array
    {
        $user = self::current();
        if (!$user) {
            Http::fail('请先登录，再继续这一步', 401, ['code' => 'unauthorized']);
        }
        return $user;
    }

    public static function isAdmin(?array $user = null): bool
    {
        $u = $user ?? self::current();
        return $u !== null && ($u['role'] ?? 'user') === 'admin' && ($u['status'] ?? 'active') === 'active';
    }

    public static function requireAdmin(): array
    {
        $user = self::requireUser();
        if (!self::isAdmin($user)) {
            Http::fail('只有管理员可以进入后台', 403, ['code' => 'forbidden']);
        }
        return $user;
    }

    public static function register(array $input): array
    {
        RateLimiter::hit('reg:ip:' . App::clientIp(), 6, 3600, '注册请求有点频繁');
        if (Settings::get('registration_open', '1') !== '1') {
            Http::fail('站点暂时关闭了新用户注册，过一阵再来看看吧', 403, ['code' => 'registration_closed']);
        }
        $username = strtolower(trim(Http::str($input['username'] ?? '')));
        $displayName = trim(Http::str($input['display_name'] ?? ''));
        $password = Http::str($input['password'] ?? '');

        if (!preg_match('/^[a-z0-9_]{3,20}$/', $username)) {
            Http::fail('用户名需要 3–20 位，只支持小写字母、数字和下划线');
        }
        if ($displayName === '') {
            $displayName = $username;
        }
        $displayName = self::cleanName($displayName);
        if (mb_strlen($password) < 6 || mb_strlen($password) > 72) {
            Http::fail('密码需要 6–72 位');
        }
        $exists = Db::one('SELECT id FROM users WHERE username = ?', [$username]);
        if ($exists) {
            Http::fail('这个用户名已经被拿走了，换一个试试', 409);
        }

        $palette = ['#D98E5F', '#8FA36B', '#D8786B', '#7C9DB1', '#C99A4E', '#B184B0', '#D58FA4', '#6FA39A'];
        $emojis = ['🧸', '🌷', '🍄', '🐱', '🍋', '🌈', '🍰', '🍓', '🐰', '🌙', '✨', '🧵', '🍪', '🐥'];
        $color = $palette[array_rand($palette)];
        $emoji = $emojis[array_rand($emojis)];
        $now = App::now();
        Db::run(
            'INSERT INTO users (username, display_name, password_hash, avatar_color, avatar_emoji, bio, quota_bytes, role, status, created_at, last_login_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [$username, $displayName, password_hash($password, PASSWORD_DEFAULT), $color, $emoji, '', (int) App::config('quota_bytes'), 'user', 'active', $now, $now]
        );
        $id = Db::lastId();
        self::startSession($id);
        self::$resolved = false;
        self::$user = null;
        $user = self::current() ?? self::find($id);
        Audit::log('register', 'user', $id, '新用户注册：' . $displayName . ' (@' . $username . ')', $id, $displayName);
        return $user;
    }

    public static function login(array $input): array
    {
        $username = strtolower(trim(Http::str($input['username'] ?? '')));
        $password = Http::str($input['password'] ?? '');
        $ip = App::clientIp();
        $acctKey = 'login:acct:' . $ip . ':' . substr($username, 0, 24);
        $ipKey = 'login:ip:' . $ip;
        // 先检查是否已被锁定（连续失败 6 次锁 10 分钟；同 IP 累计失败 30 次锁 10 分钟）
        RateLimiter::guard($acctKey, 6, 600, '密码连续输错次数过多，账号登录已暂时锁定');
        RateLimiter::guard($ipKey, 30, 600, '这个地址的登录失败次数过多，请稍后再试');
        $row = Db::one('SELECT * FROM users WHERE username = ?', [$username]);
        if (!$row || !password_verify($password, (string) $row['password_hash'])) {
            RateLimiter::hit($acctKey, 6, 600);
            RateLimiter::hit($ipKey, 30, 600);
            Audit::log('login.fail', 'user', $username, '登录失败：用户名或密码错误', 0, '未登录');
            Http::fail('用户名或密码不太对，再检查一下？', 401, ['code' => 'bad_credentials']);
        }
        $status = (string) ($row['status'] ?? 'active');
        if ($status === 'banned') {
            $until = (int) ($row['banned_until'] ?? 0);
            if ($until > 0 && $until <= App::now()) {
                self::releaseExpiredBans((int) $row['id']);
                $status = 'active';
            } else {
                RateLimiter::clear($acctKey);
                $reason = trim((string) ($row['ban_reason'] ?? ''));
                $when = $until > 0
                    ? '预计 ' . date('Y-m-d H:i', $until) . ' 自动解封'
                    : '永久封禁';
                Http::fail(
                    '这个账号已被管理员封禁' . ($reason !== '' ? '：' . $reason : '') . '（' . $when . '），如有疑问请联系管理员',
                    403,
                    ['code' => 'banned', 'reason' => $reason, 'banned_until' => $until]
                );
            }
        }
        if ($status !== 'active') {
            Http::fail('这个账号已被停用，如有疑问请联系管理员', 403, ['code' => 'disabled']);
        }
        RateLimiter::clear($acctKey);
        $now = App::now();
        Db::run('UPDATE users SET last_login_at = ? WHERE id = ?', [$now, (int) $row['id']]);
        self::startSession((int) $row['id']);
        self::$resolved = false;
        self::$user = null;
        Audit::log('login', 'user', (int) $row['id'], '登录成功', (int) $row['id'], (string) $row['display_name']);
        return self::current() ?? self::find((int) $row['id']);
    }

    public static function logout(): void
    {
        $token = (string) ($_COOKIE[self::COOKIE] ?? '');
        if ($token !== '') {
            Db::run('DELETE FROM sessions WHERE token = ?', [$token]);
        }
        self::setCookie('', App::now() - 3600);
        self::$resolved = true;
        self::$user = null;
    }

    public static function updateProfile(int $userId, array $input): array
    {
        $name = self::cleanName(Http::str($input['display_name'] ?? ''));
        $bio = trim(strip_tags(Http::str($input['bio'] ?? '')));
        $bio = mb_substr($bio, 0, 80);
        $emoji = trim(Http::str($input['avatar_emoji'] ?? ''));
        $color = strtoupper(trim(Http::str($input['avatar_color'] ?? '')));
        if (!preg_match('/^#[0-9A-F]{6}$/', $color)) {
            $color = '#D98E5F';
        }
        if (mb_strlen($emoji) > 4 || $emoji === '') {
            $emoji = '🙂';
        }
        Db::run('UPDATE users SET display_name = ?, bio = ?, avatar_emoji = ?, avatar_color = ? WHERE id = ?', [$name, $bio, $emoji, $color, $userId]);
        $user = self::find($userId);
        self::$user = $user;
        self::$resolved = true;
        return $user;
    }

    /**
     * 修改密码：校验旧密码，更新哈希并踢掉其它设备的会话。
     */
    public static function changePassword(int $userId, string $oldPassword, string $newPassword): void
    {
        $row = Db::one('SELECT password_hash FROM users WHERE id = ?', [$userId]);
        if (!$row || !password_verify($oldPassword, (string) $row['password_hash'])) {
            Http::fail('当前密码不正确，请再检查一下', 422, ['code' => 'bad_password']);
        }
        if (mb_strlen($newPassword) < 6 || mb_strlen($newPassword) > 72) {
            Http::fail('新密码需要 6–72 位', 422);
        }
        if (hash_equals($oldPassword, $newPassword)) {
            Http::fail('新密码不能和原来的一样', 422);
        }
        Db::run('UPDATE users SET password_hash = ? WHERE id = ?', [password_hash($newPassword, PASSWORD_DEFAULT), $userId]);
        $token = (string) ($_COOKIE[self::COOKIE] ?? '');
        Db::run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', [$userId, $token]);
        Audit::log('password.change', 'user', $userId, '用户修改了登录密码', $userId);
    }

    public static function updateAppearance(int $userId, mixed $theme): ?array
    {
        $clean = self::sanitizeTheme($theme);
        $json = $clean === null ? '' : json_encode($clean, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        Db::run('UPDATE users SET theme_json = ? WHERE id = ?', [(string) $json, $userId]);
        $user = self::find($userId);
        self::$user = $user;
        self::$resolved = true;
        return $clean;
    }

    /** 只保存白名单里的外观字段，避免任意内容写进账户 */
    public static function sanitizeTheme(mixed $theme): ?array
    {
        if (!is_array($theme)) {
            return null;
        }
        $out = [];
        $preset = Http::str($theme['preset'] ?? '');
        if (preg_match('/^[a-z0-9_-]{1,24}$/', $preset)) {
            $out['preset'] = $preset;
        }
        $pattern = Http::str($theme['pattern'] ?? '');
        if (in_array($pattern, ['dots', 'grid', 'lines', 'plain', 'cross'], true)) {
            $out['pattern'] = $pattern;
        }
        foreach (['accent', 'paper', 'ink'] as $key) {
            $hex = strtoupper(trim(Http::str($theme[$key] ?? '')));
            if ($hex === '') {
                $out[$key] = '';
            } elseif (preg_match('/^#[0-9A-F]{6}$/', $hex)) {
                $out[$key] = $hex;
            }
        }
        $scale = Http::str($theme['density'] ?? '');
        if (in_array($scale, ['cozy', 'compact'], true)) {
            $out['density'] = $scale;
        }
        return $out;
    }

    public static function find(int $id): ?array
    {
        return Db::one('SELECT ' . self::USER_COLS . ' FROM users WHERE id = ?', [$id]);
    }

    public static function setCurrent(array $user): void
    {
        self::$user = $user;
        self::$resolved = true;
    }

    public static function avatarUrl(array $user): ?string
    {
        $token = (string) ($user['avatar_image'] ?? '');
        $id = (int) ($user['id'] ?? 0);
        if ($id <= 0 || !preg_match('/^[a-f0-9]{16}$/', $token)) {
            return null;
        }
        return '/media.php/avatar/' . $id . '/' . $token . '.png';
    }

    public static function payload(array $user): array
    {
        $theme = null;
        if (!empty($user['theme_json'])) {
            $decoded = json_decode((string) $user['theme_json'], true);
            $theme = is_array($decoded) ? $decoded : null;
        }
        $user['id'] = (int) ($user['id'] ?? 0);
        $user['quota_bytes'] = (int) ($user['quota_bytes'] ?? 0);
        $user['role'] = ($user['role'] ?? 'user') === 'admin' ? 'admin' : 'user';
        $user['status'] = (string) ($user['status'] ?? 'active');
        $user['created_at'] = (int) ($user['created_at'] ?? 0);
        $user['last_login_at'] = isset($user['last_login_at']) && $user['last_login_at'] !== null ? (int) $user['last_login_at'] : null;
        $user['avatar_url'] = self::avatarUrl($user);
        $user['theme'] = $theme;
        unset($user['password_hash'], $user['expires_at'], $user['avatar_image'], $user['theme_json']);
        return $user;
    }

    /**
     * 安装向导等内部流程使用：为指定用户签发登录会话。
     */
    public static function issueSession(int $userId): void
    {
        self::startSession($userId);
        self::$resolved = false;
        self::$user = null;
    }

    private static function startSession(int $userId): void
    {
        $token = App::randomToken(32);
        $now = App::now();
        Db::run('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', [$token, $userId, $now, $now + self::TTL]);
        // 顺手清理过期会话
        Db::run('DELETE FROM sessions WHERE expires_at <= ?', [$now]);
        self::setCookie($token, $now + self::TTL);
    }

    private static function setCookie(string $token, int $expires): void
    {
        if (headers_sent()) {
            return;
        }
        setcookie(self::COOKIE, $token, [
            'expires' => $expires,
            'path' => '/',
            'httponly' => true,
            'samesite' => 'Lax',
            'secure' => (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
                || (strtolower((string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https'),
        ]);
    }

    private static function cleanName(string $name): string
    {
        $name = trim(preg_replace('/\s+/u', ' ', strip_tags($name)) ?? '');
        if ($name === '') {
            $name = '拼豆搭子';
        }
        return mb_substr($name, 0, 16);
    }
}
