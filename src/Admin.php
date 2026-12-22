<?php
declare(strict_types=1);

namespace Pindou;

/**
 * 管理员后台接口：概览、用户、图纸、存储、站点设置与操作日志。
 * 所有入口都会先经过 Auth::requireAdmin()。
 */
final class Admin
{
    public static function handle(string $method, string $path, array $input): never
    {
        $admin = Auth::requireAdmin();
        Auth::releaseExpiredBans();

        if ($path === '/overview' && $method === 'GET') {
            Http::json(['ok' => true] + self::overview());
        }
        if ($path === '/users' && $method === 'GET') {
            Http::json(['ok' => true] + self::users([
                'q' => trim((string) ($_GET['q'] ?? '')),
                'role' => (string) ($_GET['role'] ?? ''),
                'status' => (string) ($_GET['status'] ?? ''),
                'sort' => (string) ($_GET['sort'] ?? ''),
                'page' => Http::int($_GET['page'] ?? 1),
                'per_page' => Http::int($_GET['per_page'] ?? 12),
            ]));
        }
        if ($path === '/bans' && $method === 'GET') {
            Http::json(['ok' => true] + self::bans());
        }
        if (preg_match('#^/users/(\d+)$#', $path, $m)) {
            $id = (int) $m[1];
            if ($method === 'PUT' || $method === 'PATCH') {
                Http::json(['ok' => true, 'user' => self::updateUser($id, $input, $admin)]);
            }
            if ($method === 'DELETE') {
                Http::json(['ok' => true] + self::deleteUser($id, $admin));
            }
        }
        if (preg_match('#^/users/(\d+)/ban$#', $path, $m) && $method === 'POST') {
            Http::json(['ok' => true, 'user' => self::banUser((int) $m[1], $input, $admin)]);
        }
        if (preg_match('#^/users/(\d+)/unban$#', $path, $m) && $method === 'POST') {
            Http::json(['ok' => true, 'user' => self::unbanUser((int) $m[1], $admin)]);
        }
        if ($path === '/announcements') {
            if ($method === 'GET') {
                Http::json(['ok' => true] + NoticeService::adminList());
            }
            if ($method === 'POST') {
                Http::json(['ok' => true, 'announcement' => NoticeService::create($input, (int) $admin['id'])]);
            }
        }
        if (preg_match('#^/announcements/(\d+)$#', $path, $m)) {
            $nid = (int) $m[1];
            if ($method === 'PUT' || $method === 'PATCH') {
                Http::json(['ok' => true, 'announcement' => NoticeService::update($nid, $input)]);
            }
            if ($method === 'DELETE') {
                Http::json(['ok' => true] + NoticeService::delete($nid));
            }
        }
        if ($path === '/patterns' && $method === 'GET') {
            Http::json(['ok' => true] + self::patterns([
                'q' => trim((string) ($_GET['q'] ?? '')),
                'visibility' => (string) ($_GET['visibility'] ?? ''),
                'cheat' => (string) ($_GET['cheat'] ?? ''),
                'page' => Http::int($_GET['page'] ?? 1),
                'per_page' => Http::int($_GET['per_page'] ?? 12),
            ]));
        }
        if (preg_match('#^/patterns/(\d+)/visibility$#', $path, $m) && $method === 'POST') {
            Http::json(['ok' => true, 'pattern' => self::setPatternVisibility((int) $m[1], (string) ($input['visibility'] ?? ''), $admin)]);
        }
        if (preg_match('#^/patterns/(\d+)/cheat$#', $path, $m) && $method === 'POST') {
            Http::json(['ok' => true, 'pattern' => self::setPatternCheat((int) $m[1], $input, $admin)]);
        }
        if (preg_match('#^/patterns/(\d+)$#', $path, $m) && $method === 'DELETE') {
            Http::json(['ok' => true] + self::deletePattern((int) $m[1], $admin));
        }
        if ($path === '/storage' && $method === 'GET') {
            Http::json(['ok' => true] + self::storage());
        }
        if ($path === '/maintenance' && $method === 'POST') {
            Http::json(['ok' => true] + self::maintenance((string) ($input['action'] ?? ''), $admin));
        }
        if ($path === '/logs' && $method === 'GET') {
            Http::json(['ok' => true] + Audit::page(Http::int($_GET['page'] ?? 1), 25));
        }
        if ($path === '/settings') {
            if ($method === 'GET') {
                Http::json(['ok' => true, 'settings' => Settings::all()]);
            }
            if ($method === 'PUT') {
                $saved = Settings::save($input);
                Settings::applyToConfig();
                Audit::log('admin.settings', 'settings', 'site', '更新站点设置：' . self::settingsSummary($saved));
                Http::json(['ok' => true, 'settings' => $saved]);
            }
        }
        Http::fail('后台接口不存在', 404);
    }

    /* ------------------------------------------------------------------ */
    /* 概览                                                                */
    /* ------------------------------------------------------------------ */

    private static function overview(): array
    {
        $now = App::now();
        $weekAgo = $now - 7 * 86400;
        $stats = [
            'users' => (int) Db::one('SELECT COUNT(*) AS c FROM users')['c'],
            'active_users' => (int) Db::one("SELECT COUNT(*) AS c FROM users WHERE status = 'active'")['c'],
            'admins' => (int) Db::one("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'")['c'],
            'patterns' => (int) Db::one('SELECT COUNT(*) AS c FROM patterns')['c'],
            'public_patterns' => (int) Db::one("SELECT COUNT(*) AS c FROM patterns WHERE visibility = 'public'")['c'],
            'private_patterns' => (int) Db::one("SELECT COUNT(*) AS c FROM patterns WHERE visibility = 'private'")['c'],
            'likes' => (int) Db::one('SELECT COALESCE(SUM(likes), 0) AS c FROM patterns')['c'],
            'views' => (int) Db::one('SELECT COALESCE(SUM(views), 0) AS c FROM patterns')['c'],
            'uploads' => (int) Db::one('SELECT COUNT(*) AS c FROM uploads')['c'],
            'messages' => (int) Db::one('SELECT COUNT(*) AS c FROM collab_messages')['c'],
            'banned_users' => (int) Db::one("SELECT COUNT(*) AS c FROM users WHERE status = 'banned'")['c'],
            'new_users_7d' => (int) Db::one('SELECT COUNT(*) AS c FROM users WHERE created_at >= ?', [$weekAgo])['c'],
            'new_patterns_7d' => (int) Db::one('SELECT COUNT(*) AS c FROM patterns WHERE created_at >= ?', [$weekAgo])['c'],
        ];

        $users = Db::all('SELECT id, quota_bytes FROM users');
        $used = 0;
        $top = [];
        foreach ($users as $u) {
            $s = PatternService::storageInfo((int) $u['id']);
            $used += $s['used'];
            $top[] = ['id' => (int) $u['id']] + $s;
        }
        usort($top, static fn(array $a, array $b): int => $b['used'] <=> $a['used']);
        $top = array_slice($top, 0, 6);
        $nameMap = [];
        foreach (Db::all('SELECT id, username, display_name, avatar_color, avatar_emoji, avatar_image FROM users') as $u) {
            $nameMap[(int) $u['id']] = $u;
        }
        foreach ($top as &$t) {
            $u = $nameMap[$t['id']] ?? null;
            $t['username'] = $u['username'] ?? '';
            $t['display_name'] = $u['display_name'] ?? '已删除用户';
            $t['avatar_url'] = $u ? Auth::avatarUrl($u) : null;
            $t['avatar_color'] = $u['avatar_color'] ?? '#D98E5F';
            $t['avatar_emoji'] = $u['avatar_emoji'] ?? '🙂';
        }
        unset($t);

        // 近 7 天趋势（按天统计新增用户与图纸）
        $trend = [];
        for ($i = 6; $i >= 0; $i--) {
            $day = strtotime(date('Y-m-d', $now - $i * 86400));
            $trend[date('m-d', $day)] = ['date' => date('m-d', $day), 'weekday' => ['日', '一', '二', '三', '四', '五', '六'][(int) date('w', $day)], 'users' => 0, 'patterns' => 0];
        }
        $since = strtotime(date('Y-m-d', $now - 6 * 86400));
        foreach (Db::all('SELECT created_at FROM users WHERE created_at >= ?', [$since]) as $r) {
            $k = date('m-d', (int) $r['created_at']);
            if (isset($trend[$k])) {
                $trend[$k]['users']++;
            }
        }
        foreach (Db::all('SELECT created_at FROM patterns WHERE created_at >= ?', [$since]) as $r) {
            $k = date('m-d', (int) $r['created_at']);
            if (isset($trend[$k])) {
                $trend[$k]['patterns']++;
            }
        }
        $trend = array_values($trend);

        $recentUsers = [];
        foreach (Db::all('SELECT ' . 'id, username, display_name, avatar_color, avatar_emoji, avatar_image, role, status, created_at, last_login_at' . ' FROM users ORDER BY created_at DESC, id DESC LIMIT 6') as $u) {
            $recentUsers[] = [
                'id' => (int) $u['id'],
                'username' => $u['username'],
                'display_name' => $u['display_name'],
                'avatar_color' => $u['avatar_color'],
                'avatar_emoji' => $u['avatar_emoji'],
                'avatar_url' => Auth::avatarUrl($u),
                'role' => $u['role'],
                'status' => $u['status'],
                'created_at' => (int) $u['created_at'],
                'last_login_at' => $u['last_login_at'] !== null ? (int) $u['last_login_at'] : null,
            ];
        }
        $recentPatterns = [];
        foreach (Db::all('SELECT p.id, p.title, p.visibility, p.cover_name, p.revision, p.width, p.height, p.beads, p.updated_at, p.user_id, u.display_name AS owner_name FROM patterns p LEFT JOIN users u ON u.id = p.user_id ORDER BY p.updated_at DESC, p.id DESC LIMIT 8') as $p) {
            $recentPatterns[] = [
                'id' => (int) $p['id'],
                'title' => $p['title'],
                'visibility' => $p['visibility'],
                'cover' => '/media.php/cover/' . $p['cover_name'] . '.png?v=' . (int) $p['revision'] . '-' . (int) $p['updated_at'],
                'width' => (int) $p['width'],
                'height' => (int) $p['height'],
                'beads' => (int) $p['beads'],
                'updated_at' => (int) $p['updated_at'],
                'owner_id' => (int) $p['user_id'],
                'owner_name' => $p['owner_name'] ?? '已删除用户',
            ];
        }

        return [
            'stats' => $stats,
            'storage' => ['used' => $used, 'capacity' => (int) Db::one('SELECT COALESCE(SUM(quota_bytes), 0) AS c FROM users')['c'], 'top' => $top],
            'trend' => $trend,
            'recent_users' => $recentUsers,
            'recent_patterns' => $recentPatterns,
        ];
    }

    /* ------------------------------------------------------------------ */
    /* 用户管理                                                            */
    /* ------------------------------------------------------------------ */

    private static function userRow(array $u): array
    {
        $id = (int) $u['id'];
        $s = PatternService::storageInfo($id);
        $counts = Db::one("SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN visibility = 'public' THEN 1 ELSE 0 END), 0) AS pub FROM patterns WHERE user_id = ?", [$id]);
        return [
            'id' => $id,
            'username' => $u['username'],
            'display_name' => $u['display_name'],
            'bio' => $u['bio'],
            'avatar_color' => $u['avatar_color'],
            'avatar_emoji' => $u['avatar_emoji'],
            'avatar_url' => Auth::avatarUrl($u),
            'role' => ($u['role'] ?? 'user') === 'admin' ? 'admin' : 'user',
            'status' => $u['status'] ?? 'active',
            'banned_until' => (int) ($u['banned_until'] ?? 0),
            'ban_reason' => (string) ($u['ban_reason'] ?? ''),
            'is_banned' => ($u['status'] ?? 'active') === 'banned',
            'quota_bytes' => (int) $u['quota_bytes'],
            'created_at' => (int) $u['created_at'],
            'last_login_at' => $u['last_login_at'] !== null ? (int) $u['last_login_at'] : null,
            'patterns' => (int) ($counts['total'] ?? 0),
            'public_patterns' => (int) ($counts['pub'] ?? 0),
            'storage' => $s,
        ];
    }

    private static function users(array $opts): array
    {
        $q = $opts['q'];
        $where = [];
        $params = [];
        if ($q !== '') {
            if (ctype_digit($q)) {
                $where[] = '(id = ? OR username LIKE ? OR display_name LIKE ?)';
                array_push($params, (int) $q, '%' . $q . '%', '%' . $q . '%');
            } else {
                $where[] = '(username LIKE ? OR display_name LIKE ?)';
                array_push($params, '%' . $q . '%', '%' . $q . '%');
            }
        }
        if (in_array($opts['role'], ['admin', 'user'], true)) {
            $where[] = 'role = ?';
            $params[] = $opts['role'];
        }
        if (in_array($opts['status'], ['active', 'disabled', 'banned'], true)) {
            $where[] = 'status = ?';
            $params[] = $opts['status'];
        }
        $sql = 'SELECT id, username, display_name, bio, avatar_color, avatar_emoji, avatar_image, role, status, banned_until, ban_reason, quota_bytes, created_at, last_login_at FROM users'
            . ($where ? ' WHERE ' . implode(' AND ', $where) : '')
            . ' ORDER BY created_at DESC, id DESC';
        $rows = array_map([self::class, 'userRow'], Db::all($sql, $params));
        if ($opts['sort'] === 'storage') {
            usort($rows, static fn(array $a, array $b): int => $b['storage']['used'] <=> $a['storage']['used']);
        } elseif ($opts['sort'] === 'patterns') {
            usort($rows, static fn(array $a, array $b): int => $b['patterns'] <=> $a['patterns']);
        }
        $total = count($rows);
        $per = max(5, min(50, (int) $opts['per_page']));
        $pages = max(1, (int) ceil($total / $per));
        $page = min(max(1, (int) $opts['page']), $pages);
        $items = array_slice($rows, ($page - 1) * $per, $per);
        $me = Auth::current();
        foreach ($items as &$item) {
            $item['is_self'] = $me && (int) $me['id'] === $item['id'];
        }
        unset($item);
        return ['items' => $items, 'total' => $total, 'page' => $page, 'pages' => $pages, 'per_page' => $per];
    }

    /** 封禁列表：当前处于封禁状态的账号（永久封禁优先，其次按到期时间升序） */
    private static function bans(): array
    {
        $now = App::now();
        $rows = Db::all(
            "SELECT id, username, display_name, bio, avatar_color, avatar_emoji, avatar_image, role, status, banned_until, ban_reason, quota_bytes, created_at, last_login_at
             FROM users WHERE status = 'banned'
             ORDER BY CASE WHEN banned_until = 0 THEN 0 ELSE 1 END, banned_until ASC, id DESC"
        );
        $items = [];
        foreach ($rows as $r) {
            $row = self::userRow($r);
            $until = (int) $row['banned_until'];
            $row['permanent'] = $until === 0;
            $row['remaining'] = $until > $now ? $until - $now : 0;
            $row['reason'] = $row['ban_reason'];
            $items[] = $row;
        }
        return ['items' => $items, 'total' => count($items)];
    }

    private static function updateUser(int $id, array $input, array $admin): array
    {
        $target = Db::one('SELECT * FROM users WHERE id = ?', [$id]);
        if (!$target) {
            Http::fail('这个用户不存在', 404);
        }
        $self = (int) $admin['id'] === $id;
        $changes = [];
        $sets = [];
        $params = [];

        if (array_key_exists('display_name', $input)) {
            $name = trim(preg_replace('/\s+/u', ' ', strip_tags(Http::str($input['display_name']))) ?? '');
            if ($name === '' || mb_strlen($name) > 16) {
                Http::fail('昵称需要 1–16 个字', 422);
            }
            if ($name !== $target['display_name']) {
                $sets[] = 'display_name = ?';
                $params[] = $name;
                $changes[] = '昵称 → ' . $name;
            }
        }
        if (array_key_exists('bio', $input)) {
            $bio = mb_substr(trim(strip_tags(Http::str($input['bio']))), 0, 80);
            if ($bio !== (string) $target['bio']) {
                $sets[] = 'bio = ?';
                $params[] = $bio;
                $changes[] = '更新了简介';
            }
        }
        if (array_key_exists('role', $input)) {
            $role = $input['role'] === 'admin' ? 'admin' : 'user';
            if ($self && $role !== 'admin') {
                Http::fail('不能把自己降级成普通用户，避免后台没人管理', 422);
            }
            if ($role !== ($target['role'] ?? 'user')) {
                $sets[] = 'role = ?';
                $params[] = $role;
                $changes[] = '角色 → ' . ($role === 'admin' ? '管理员' : '普通用户');
            }
        }
        if (array_key_exists('status', $input)) {
            $status = $input['status'] === 'disabled' ? 'disabled' : 'active';
            if ($self && $status !== 'active') {
                Http::fail('不能停用当前登录的管理员账号', 422);
            }
            $wasBanned = ($target['status'] ?? 'active') === 'banned';
            if ($status !== ($target['status'] ?? 'active')) {
                $sets[] = 'status = ?';
                $params[] = $status;
                if ($status === 'active') {
                    $sets[] = 'banned_until = 0';
                    $sets[] = "ban_reason = ''";
                    $changes[] = $wasBanned ? '解除封禁并恢复正常' : '账号已恢复启用';
                } else {
                    $sets[] = 'banned_until = 0';
                    $sets[] = "ban_reason = ''";
                    $changes[] = '账号已停用';
                }
            }
        }
        if (array_key_exists('quota_mb', $input)) {
            $quotaMb = (float) $input['quota_mb'];
            if ($quotaMb < 1 || $quotaMb > 102400) {
                Http::fail('配额需要在 1–102400 MB 之间', 422);
            }
            $quotaBytes = (int) round($quotaMb * 1048576);
            if ($quotaBytes !== (int) $target['quota_bytes']) {
                $sets[] = 'quota_bytes = ?';
                $params[] = $quotaBytes;
                $changes[] = '存储配额 → ' . rtrim(rtrim(number_format($quotaMb, 1, '.', ''), '0'), '.') . ' MB';
            }
        }
        $resetPassword = Http::str($input['new_password'] ?? '');
        if ($resetPassword !== '') {
            if (mb_strlen($resetPassword) < 6 || mb_strlen($resetPassword) > 72) {
                Http::fail('新密码需要 6–72 位', 422);
            }
            $sets[] = 'password_hash = ?';
            $params[] = password_hash($resetPassword, PASSWORD_DEFAULT);
            $changes[] = '重置了登录密码';
        }
        if (!$sets) {
            return self::userRow($target);
        }
        $params[] = $id;
        Db::run('UPDATE users SET ' . implode(', ', $sets) . ' WHERE id = ?', $params);

        // 停用或重置密码后，让该用户已有的登录会话全部失效（重置自己密码时不踢当前会话）
        if ((array_key_exists('status', $input) && ($input['status'] === 'disabled')) || $resetPassword !== '') {
            if (!$self) {
                Db::run('DELETE FROM sessions WHERE user_id = ?', [$id]);
            } elseif ($resetPassword !== '') {
                $token = (string) ($_COOKIE['pindou_session'] ?? '');
                Db::run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', [$id, $token]);
            }
        }
        Audit::log('admin.user.update', 'user', $id, '修改用户 @' . $target['username'] . '：' . implode('；', $changes));
        return self::userRow(Db::one('SELECT * FROM users WHERE id = ?', [$id]) ?? $target);
    }

    /**
     * 封禁账号：days = 0 表示永久封禁，其余为 1/3/7/30/90 天。
     * 封禁后立即清除该账号的全部登录会话，并记录原因。
     */
    private static function banUser(int $id, array $input, array $admin): array
    {
        $target = Db::one('SELECT * FROM users WHERE id = ?', [$id]);
        if (!$target) {
            Http::fail('这个用户不存在', 404);
        }
        if ((int) $admin['id'] === $id) {
            Http::fail('不能封禁当前登录的管理员账号', 422);
        }
        if (($target['status'] ?? 'active') === 'banned') {
            Http::fail('这个账号已经处于封禁状态，可在「封禁列表」里调整或解封', 409, ['code' => 'already_banned']);
        }
        $days = (int) ($input['days'] ?? 7);
        if (!in_array($days, [0, 1, 3, 7, 30, 90], true)) {
            Http::fail('封禁时长只能是 1 / 3 / 7 / 30 / 90 天或永久', 422);
        }
        $reason = trim(preg_replace('/\s+/u', ' ', strip_tags(Http::str($input['reason'] ?? ''))) ?? '');
        if ($reason === '') {
            $reason = '违反社区规范';
        }
        $reason = mb_substr($reason, 0, 80);
        $now = App::now();
        $until = $days > 0 ? $now + $days * 86400 : 0; // 0 表示永久封禁
        Db::run("UPDATE users SET status = 'banned', banned_until = ?, ban_reason = ? WHERE id = ?", [$until, $reason, $id]);
        Db::run('DELETE FROM sessions WHERE user_id = ?', [$id]);
        Audit::log('admin.user.ban', 'user', $id, '封禁用户 @' . $target['username'] . '（' . ($days > 0 ? $days . ' 天' : '永久') . '）：' . $reason);
        return self::userRow(Db::one('SELECT * FROM users WHERE id = ?', [$id]) ?? $target);
    }

    private static function unbanUser(int $id, array $admin): array
    {
        $target = Db::one('SELECT * FROM users WHERE id = ?', [$id]);
        if (!$target) {
            Http::fail('这个用户不存在', 404);
        }
        if (($target['status'] ?? 'active') !== 'banned') {
            Http::fail('这个账号当前没有被封禁', 422);
        }
        Db::run("UPDATE users SET status = 'active', banned_until = 0, ban_reason = '' WHERE id = ?", [$id]);
        Audit::log('admin.user.unban', 'user', $id, '解除用户 @' . $target['username'] . ' 的封禁');
        return self::userRow(Db::one('SELECT * FROM users WHERE id = ?', [$id]) ?? $target);
    }

    private static function deleteUser(int $id, array $admin): array
    {
        if ((int) $admin['id'] === $id) {
            Http::fail('不能删除当前登录的管理员账号', 422);
        }
        $target = Db::one('SELECT * FROM users WHERE id = ?', [$id]);
        if (!$target) {
            Http::fail('这个用户不存在', 404);
        }
        if (($target['role'] ?? 'user') === 'admin') {
            $admins = (int) Db::one("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'")['c'];
            if ($admins <= 1) {
                Http::fail('至少要保留一位管理员', 422);
            }
        }
        // 删除该用户的全部图纸（连同封面、操作记录、点赞与消息）
        foreach (Db::all('SELECT id FROM patterns WHERE user_id = ?', [$id]) as $p) {
            PatternService::delete((int) $p['id'], $id);
        }
        // 清理上传记录与用户目录（需在删除用户行之前解析目录名：用户名_id_注册时间）
        $userDirs = App::userDirCandidates($target);
        Db::run('DELETE FROM uploads WHERE user_id = ?', [$id]);
        Db::run('DELETE FROM pattern_likes WHERE user_id = ?', [$id]);
        Db::run('DELETE FROM collab_messages WHERE user_id = ?', [$id]);
        Db::run('DELETE FROM sessions WHERE user_id = ?', [$id]);
        Db::run('DELETE FROM users WHERE id = ?', [$id]);
        App::forgetUserDir($id);
        foreach ($userDirs as $userDir) {
            self::removeDir($userDir);
        }
        Audit::log('admin.user.delete', 'user', $id, '删除用户 @' . $target['username'] . '（' . $target['display_name'] . '）及其全部作品');
        return ['deleted' => $id];
    }

    /* ------------------------------------------------------------------ */
    /* 图纸管理                                                            */
    /* ------------------------------------------------------------------ */

    private static function patterns(array $opts): array
    {
        $where = [];
        $params = [];
        $q = $opts['q'];
        if ($q !== '') {
            if (ctype_digit($q)) {
                $where[] = '(p.id = ? OR p.title LIKE ? OR u.display_name LIKE ? OR u.username LIKE ?)';
                array_push($params, (int) $q, '%' . $q . '%', '%' . $q . '%', '%' . $q . '%');
            } else {
                $where[] = '(p.title LIKE ? OR u.display_name LIKE ? OR u.username LIKE ?)';
                array_push($params, '%' . $q . '%', '%' . $q . '%', '%' . $q . '%');
            }
        }
        if (in_array($opts['visibility'], ['public', 'private'], true)) {
            $where[] = 'p.visibility = ?';
            $params[] = $opts['visibility'];
        }
        // 按作弊补全标记筛选：'1' 只看作弊补全，'0' 只看纯手工
        if (in_array($opts['cheat'] ?? '', ['1', '0'], true)) {
            $where[] = 'p.auto_filled = ?';
            $params[] = (int) $opts['cheat'];
        }
        $cond = $where ? ' WHERE ' . implode(' AND ', $where) : '';
        $total = (int) Db::one('SELECT COUNT(*) AS c FROM patterns p LEFT JOIN users u ON u.id = p.user_id' . $cond, $params)['c'];
        $per = max(5, min(50, (int) $opts['per_page']));
        $pages = max(1, (int) ceil($total / $per));
        $page = min(max(1, (int) $opts['page']), $pages);
        $rows = Db::all(
            'SELECT p.*, u.username AS owner_username, u.display_name AS owner_name, u.status AS owner_status
             FROM patterns p LEFT JOIN users u ON u.id = p.user_id' . $cond . '
             ORDER BY p.updated_at DESC, p.id DESC LIMIT ' . $per . ' OFFSET ' . (($page - 1) * $per),
            $params
        );
        $items = [];
        foreach ($rows as $p) {
            $items[] = [
                'id' => (int) $p['id'],
                'title' => $p['title'],
                'description' => $p['description'],
                'cover' => '/media.php/cover/' . $p['cover_name'] . '.png?v=' . (int) $p['revision'] . '-' . (int) $p['updated_at'],
                'width' => (int) $p['width'],
                'height' => (int) $p['height'],
                'beads' => (int) $p['beads'],
                'colors_count' => (int) $p['colors_count'],
                'likes' => (int) $p['likes'],
                'views' => (int) $p['views'],
                'forks' => (int) $p['forks'],
                'visibility' => $p['visibility'],
                'collab_enabled' => (int) $p['collab_enabled'] === 1,
                // 作弊补全：用过「一键完成」或管理员手动标记后为 true
                'auto_filled' => (int) ($p['auto_filled'] ?? 0) === 1,
                'auto_fill_at' => (int) ($p['auto_fill_at'] ?? 0),
                'revision' => (int) $p['revision'],
                'created_at' => (int) $p['created_at'],
                'updated_at' => (int) $p['updated_at'],
                'published_at' => $p['published_at'] !== null ? (int) $p['published_at'] : null,
                'owner' => [
                    'id' => (int) $p['user_id'],
                    'username' => $p['owner_username'] ?? '',
                    'display_name' => $p['owner_name'] ?? '已删除用户',
                    'status' => $p['owner_status'] ?? 'active',
                ],
            ];
        }
        return ['items' => $items, 'total' => $total, 'page' => $page, 'pages' => $pages, 'per_page' => $per];
    }

    private static function setPatternVisibility(int $id, string $visibility, array $admin): array
    {
        if (!in_array($visibility, ['public', 'private'], true)) {
            Http::fail('可见性参数不正确', 422);
        }
        $p = Db::one('SELECT * FROM patterns WHERE id = ?', [$id]);
        if (!$p) {
            Http::fail('图纸不存在', 404);
        }
        $now = App::now();
        if ($visibility === 'public') {
            Db::run("UPDATE patterns SET visibility = 'public', published_at = ?, updated_at = ? WHERE id = ?", [$p['published_at'] ? (int) $p['published_at'] : $now, $now, $id]);
        } else {
            Db::run("UPDATE patterns SET visibility = 'private', published_at = NULL, updated_at = ? WHERE id = ?", [$now, $id]);
        }
        Audit::log('admin.pattern.visibility', 'pattern', $id, '《' . $p['title'] . '》' . ($visibility === 'public' ? '被设为公开' : '被设为私密'));
        $fresh = Db::one('SELECT * FROM patterns WHERE id = ?', [$id]);
        return PatternService::summary($fresh, true, PatternService::ownerOf($fresh));
    }

    /**
     * 管理员手动添加 / 撤销「作弊补全」状态。
     * 添加后 patterns.auto_filled = 1（画室显示作弊提示、纯手工成就锁定），撤销后恢复为 0；
     * 只改标记，不动 cells 与填色进度。
     */
    private static function setPatternCheat(int $id, array $input, array $admin): array
    {
        $raw = $input['cheat'] ?? null;
        if (is_bool($raw)) {
            $cheat = $raw;
        } elseif (in_array($raw, [0, 1, '0', '1', 'true', 'false'], true)) {
            $cheat = in_array($raw, [1, '1', 'true'], true);
        } else {
            Http::fail('作弊状态参数不正确', 422);
        }
        $p = Db::one('SELECT * FROM patterns WHERE id = ?', [$id]);
        if (!$p) {
            Http::fail('图纸不存在', 404);
        }
        if ($cheat) {
            $at = (int) ($p['auto_fill_at'] ?? 0) ?: App::now();
            Db::run('UPDATE patterns SET auto_filled = 1, auto_fill_at = ? WHERE id = ?', [$at, $id]);
        } else {
            Db::run('UPDATE patterns SET auto_filled = 0, auto_fill_at = 0 WHERE id = ?', [$id]);
        }
        Audit::log(
            'admin.pattern.cheat',
            'pattern',
            $id,
            '《' . $p['title'] . '》' . ($cheat ? '被标记为作弊补全（成就锁定）' : '被撤销作弊补全标记（恢复纯手工成就）')
        );
        $fresh = Db::one('SELECT * FROM patterns WHERE id = ?', [$id]);
        return PatternService::summary($fresh, true, PatternService::ownerOf($fresh));
    }

    private static function deletePattern(int $id, array $admin): array
    {
        $p = Db::one('SELECT * FROM patterns WHERE id = ?', [$id]);
        if (!$p) {
            Http::fail('图纸不存在', 404);
        }
        PatternService::delete($id, (int) $p['user_id']);
        Audit::log('admin.pattern.delete', 'pattern', $id, '删除图纸《' . $p['title'] . '》（主人 @' . $p['user_id'] . '）');
        return ['deleted' => $id];
    }

    /* ------------------------------------------------------------------ */
    /* 存储与维护                                                          */
    /* ------------------------------------------------------------------ */

    private static function storage(): array
    {
        $storageDir = (string) App::config('storage');
        $areas = [
            ['key' => 'users', 'label' => '用户文件（封面 / 原图 / 头像）', 'bytes' => self::dirSize($storageDir . DIRECTORY_SEPARATOR . 'users')],
            ['key' => 'database', 'label' => 'SQLite 数据库', 'bytes' => self::dbSize()],
            ['key' => 'logs', 'label' => '运行日志', 'bytes' => self::dirSize($storageDir . DIRECTORY_SEPARATOR . 'logs')],
            ['key' => 'tmp', 'label' => '临时文件', 'bytes' => self::dirSize($storageDir . DIRECTORY_SEPARATOR . 'tmp')],
            ['key' => 'sessions', 'label' => '会话文件', 'bytes' => self::dirSize($storageDir . DIRECTORY_SEPARATOR . 'sessions')],
        ];
        $totalBytes = self::dirSize($storageDir);

        $rows = [];
        $logicalUsed = 0;
        $capacity = 0;
        foreach (Db::all('SELECT id, username, display_name, avatar_color, avatar_emoji, avatar_image, quota_bytes FROM users') as $u) {
            $s = PatternService::storageInfo((int) $u['id']);
            $logicalUsed += $s['used'];
            $capacity += (int) $u['quota_bytes'];
            $rows[] = [
                'id' => (int) $u['id'],
                'username' => $u['username'],
                'display_name' => $u['display_name'],
                'avatar_url' => Auth::avatarUrl($u),
                'avatar_color' => $u['avatar_color'],
                'avatar_emoji' => $u['avatar_emoji'],
            ] + $s;
        }
        usort($rows, static fn(array $a, array $b): int => $b['used'] <=> $a['used']);

        return [
            'areas' => $areas,
            'total_bytes' => $totalBytes,
            'logical' => ['used' => $logicalUsed, 'capacity' => $capacity],
            'users' => $rows,
            'counts' => [
                'patterns' => (int) Db::one('SELECT COUNT(*) AS c FROM patterns')['c'],
                'ops' => (int) Db::one('SELECT COUNT(*) AS c FROM pattern_ops')['c'],
                'messages' => (int) Db::one('SELECT COUNT(*) AS c FROM collab_messages')['c'],
                'uploads' => (int) Db::one('SELECT COUNT(*) AS c FROM uploads')['c'],
                'sessions' => (int) Db::one('SELECT COUNT(*) AS c FROM sessions')['c'],
                'logs' => (int) Db::one('SELECT COUNT(*) AS c FROM audit_logs')['c'],
            ],
        ];
    }

    private static function maintenance(string $action, array $admin): array
    {
        if ($action === 'sessions') {
            $freed = self::dirSize(App::config('storage') . DIRECTORY_SEPARATOR . 'sessions');
            $removed = Db::run('DELETE FROM sessions WHERE expires_at <= ?', [App::now()]);
            Audit::log('admin.maintenance', 'system', 'sessions', '清理过期会话 ' . $removed . ' 条');
            return ['message' => '已清理 ' . $removed . ' 条过期登录会话', 'removed' => $removed];
        }
        if ($action === 'tmp') {
            $dir = (string) App::config('tmp_dir');
            $cutoff = App::now() - 2 * 3600;
            $count = 0;
            $bytes = 0;
            foreach (glob($dir . DIRECTORY_SEPARATOR . '*') ?: [] as $file) {
                if (!is_file($file)) {
                    continue;
                }
                $mtime = @filemtime($file);
                if ($mtime !== false && $mtime < $cutoff) {
                    $size = (int) @filesize($file);
                    if (@unlink($file)) {
                        $count++;
                        $bytes += $size;
                    }
                }
            }
            Audit::log('admin.maintenance', 'system', 'tmp', '清理临时文件 ' . $count . ' 个，释放 ' . $bytes . ' 字节');
            return ['message' => '已清理 ' . $count . ' 个临时文件，释放约 ' . round($bytes / 1024, 1) . ' KB', 'removed' => $count, 'bytes' => $bytes];
        }
        Http::fail('不支持这个维护操作', 422);
    }

    private static function dirSize(string $dir): int
    {
        if (!is_dir($dir)) {
            return 0;
        }
        $bytes = 0;
        try {
            $it = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($dir, \FilesystemIterator::SKIP_DOTS));
            foreach ($it as $file) {
                if ($file->isFile()) {
                    $bytes += (int) $file->getSize();
                }
            }
        } catch (\Throwable $e) {
            // 忽略单个目录读取失败
        }
        return $bytes;
    }

    private static function dbSize(): int
    {
        $db = (string) App::config('db');
        $bytes = 0;
        foreach ([$db, $db . '-wal', $db . '-shm'] as $file) {
            if (is_file($file)) {
                $bytes += (int) filesize($file);
            }
        }
        return $bytes;
    }

    private static function removeDir(string $dir): void
    {
        if (!is_dir($dir)) {
            return;
        }
        try {
            $it = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($dir, \FilesystemIterator::SKIP_DOTS), \RecursiveIteratorIterator::CHILD_FIRST);
            foreach ($it as $file) {
                $path = $file->getRealPath();
                if ($path === false) {
                    continue;
                }
                $file->isDir() ? @rmdir($path) : @unlink($path);
            }
            @rmdir($dir);
        } catch (\Throwable $e) {
            // 忽略清理失败
        }
    }

    private static function settingsSummary(array $saved): string
    {
        return '注册' . ($saved['registration_open'] === '1' ? '开放' : '关闭')
            . '，默认配额 ' . $saved['quota_mb'] . ' MB，上传上限 ' . $saved['max_upload_mb'] . ' MB，尺寸范围 '
            . $saved['min_dimension'] . '–' . $saved['max_dimension'] . ' 格';
    }
}
