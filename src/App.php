<?php
declare(strict_types=1);

namespace Pindou;

final class App
{
    private static array $config = [];
    private static ?string $secret = null;
    /** @var array<int, string> 用户 ID → 目录名（请求内缓存） */
    private static array $userDirNames = [];

    public static function boot(array $config): void
    {
        self::$config = $config;
        foreach (['storage', 'tmp_dir', 'log_dir', 'users_dir'] as $key) {
            $dir = $config[$key] ?? null;
            if ($dir && !is_dir($dir)) {
                @mkdir($dir, 0775, true);
            }
        }
    }

    public static function config(?string $key = null, mixed $default = null): mixed
    {
        if ($key === null) {
            return self::$config;
        }
        return self::$config[$key] ?? $default;
    }

    public static function setConfig(string $key, mixed $value): void
    {
        self::$config[$key] = $value;
    }

    /**
     * 应用密钥：首次运行自动生成并只保存在 storage/secret.key。
     */
    public static function secret(): string
    {
        if (self::$secret !== null) {
            return self::$secret;
        }
        $file = self::config('storage') . DIRECTORY_SEPARATOR . 'secret.key';
        if (is_file($file)) {
            $value = trim((string) file_get_contents($file));
            if (strlen($value) >= 32) {
                return self::$secret = $value;
            }
        }
        $value = bin2hex(random_bytes(32));
        file_put_contents($file, $value, LOCK_EX);
        @chmod($file, 0600);
        return self::$secret = $value;
    }

    public static function now(): int
    {
        return time();
    }

    /**
     * 安装完成标记：storage/installed.lock。
     * 老版本数据库（已有账号但还没有该文件）会在第一次连接数据库时自动补写。
     */
    public static function installedLock(): string
    {
        return self::config('storage') . DIRECTORY_SEPARATOR . 'installed.lock';
    }

    public static function isInstalled(): bool
    {
        if (is_file(self::installedLock())) {
            return true;
        }
        // 通过一次数据库连接触发迁移：老站点会自动补上标记；全新站点仍然返回未安装
        try {
            Db::pdo();
        } catch (\Throwable $e) {
            return false;
        }
        return is_file(self::installedLock());
    }

    /**
     * 用户存储目录名：`{用户名}_{用户ID}_{注册时间}`，例如 `rain_11_20261219-161630`。
     * 既方便管理员一眼看出目录归属，也避免纯数字目录被直接猜到。
     */
    public static function userDirName(array $user): string
    {
        $username = strtolower((string) preg_replace('/[^a-z0-9_]/i', '', (string) ($user['username'] ?? '')));
        if ($username === '') {
            $username = 'user';
        }
        $id = (int) ($user['id'] ?? 0);
        $ts = (int) ($user['created_at'] ?? 0);
        if ($ts <= 0) {
            $ts = self::now();
        }
        return $username . '_' . $id . '_' . date('Ymd-His', $ts);
    }

    /** 用户目录的全部可能路径：[新命名目录, 旧版纯数字目录]（用于清理 / 统计兼容） */
    public static function userDirCandidates(array $user): array
    {
        $base = (string) self::config('users_dir');
        return [
            $base . DIRECTORY_SEPARATOR . self::userDirName($user),
            $base . DIRECTORY_SEPARATOR . (int) ($user['id'] ?? 0),
        ];
    }

    /** 按用户 ID 取目录名；用户不存在时退回旧版数字目录，避免抛异常 */
    private static function userDirNameFor(int $userId): string
    {
        if ($userId <= 0) {
            return (string) $userId;
        }
        if (isset(self::$userDirNames[$userId])) {
            return self::$userDirNames[$userId];
        }
        $name = (string) $userId;
        try {
            $row = Db::one('SELECT id, username, created_at FROM users WHERE id = ?', [$userId]);
            if ($row) {
                $name = self::userDirName($row);
            }
        } catch (\Throwable $e) {
            // 数据库尚未就绪（安装前）时退回旧路径
        }
        return self::$userDirNames[$userId] = $name;
    }

    /** 用户目录的路径（不创建目录、不产生副作用） */
    public static function userDirPath(int $userId, string $sub = ''): string
    {
        $dir = self::config('users_dir') . DIRECTORY_SEPARATOR . self::userDirNameFor($userId);
        if ($sub !== '') {
            $dir .= DIRECTORY_SEPARATOR . trim($sub, '/\\');
        }
        return $dir;
    }

    /**
     * 取得（必要时创建）用户目录；老版本遗留的 `storage/users/{id}` 会在首次访问时
     * 自动改名为 `{用户名}_{id}_{注册时间}`。
     */
    public static function userDir(int $userId, string $sub = ''): string
    {
        $base = (string) self::config('users_dir');
        $name = self::userDirNameFor($userId);
        $dir = $base . DIRECTORY_SEPARATOR . $name;
        $legacy = $base . DIRECTORY_SEPARATOR . $userId;
        if ($name !== (string) $userId && !is_dir($dir) && is_dir($legacy)) {
            if (@rename($legacy, $dir)) {
                clearstatcache(true, $legacy);
            }
        }
        if ($sub !== '') {
            $dir .= DIRECTORY_SEPARATOR . trim($sub, '/\\');
        }
        if (!is_dir($dir)) {
            @mkdir($dir, 0775, true);
        }
        return $dir;
    }

    /** 用户被删除后清掉请求内缓存 */
    public static function forgetUserDir(int $userId): void
    {
        unset(self::$userDirNames[$userId]);
    }

    /**
     * 一次性迁移：把老版本的纯数字用户目录（`storage/users/4`）改成
     * `{用户名}_{id}_{注册时间}`；成功后写入 `storage/.userdirs_v2` 标记，
     * 之后每个请求只做一次 is_file 检查。迁移失败会在下次请求重试。
     */
    public static function migrateUserDirs(\PDO $pdo): void
    {
        $storage = (string) self::config('storage');
        if ($storage === '') {
            return;
        }
        $flag = $storage . DIRECTORY_SEPARATOR . '.userdirs_v2';
        if (is_file($flag)) {
            return;
        }
        $base = (string) self::config('users_dir');
        $allOk = true;
        try {
            $rows = $pdo->query('SELECT id, username, created_at FROM users')->fetchAll(\PDO::FETCH_ASSOC);
        } catch (\Throwable $e) {
            return;
        }
        foreach ($rows as $row) {
            $legacy = $base . DIRECTORY_SEPARATOR . (int) $row['id'];
            $target = $base . DIRECTORY_SEPARATOR . self::userDirName($row);
            if (is_dir($legacy) && !is_dir($target)) {
                if (!@rename($legacy, $target)) {
                    $allOk = false;
                }
            } elseif (is_dir($legacy) && is_dir($target)) {
                // 两个目录都存在（例如迁移中断后重试）：把旧目录内容并入新目录再删旧目录
                if (!self::mergeDirInto($legacy, $target)) {
                    $allOk = false;
                }
            }
            if (isset(self::$userDirNames[(int) $row['id']])) {
                unset(self::$userDirNames[(int) $row['id']]);
            }
        }
        if ($allOk && is_dir($base)) {
            @file_put_contents($flag, date('c'), LOCK_EX);
        }
        clearstatcache();
    }

    private static function mergeDirInto(string $from, string $to): bool
    {
        $ok = true;
        try {
            $it = new \RecursiveIteratorIterator(
                new \RecursiveDirectoryIterator($from, \FilesystemIterator::SKIP_DOTS),
                \RecursiveIteratorIterator::SELF_FIRST
            );
            foreach ($it as $item) {
                $rel = substr($item->getPathname(), strlen($from) + 1);
                $dest = $to . DIRECTORY_SEPARATOR . $rel;
                if ($item->isDir()) {
                    if (!is_dir($dest) && !@mkdir($dest, 0775, true)) {
                        $ok = false;
                    }
                    continue;
                }
                if (is_file($dest)) {
                    continue;
                }
                $parent = dirname($dest);
                if (!is_dir($parent)) {
                    @mkdir($parent, 0775, true);
                }
                if (!@rename($item->getPathname(), $dest) && !@copy($item->getPathname(), $dest)) {
                    $ok = false;
                }
            }
            // 清理已经搬空的旧目录（只删空目录/空文件，不误删未搬走的文件）
            if ($ok) {
                $it2 = new \RecursiveIteratorIterator(
                    new \RecursiveDirectoryIterator($from, \FilesystemIterator::SKIP_DOTS),
                    \RecursiveIteratorIterator::CHILD_FIRST
                );
                foreach ($it2 as $item) {
                    $item->isDir() ? @rmdir($item->getPathname()) : @unlink($item->getPathname());
                }
                @rmdir($from);
            }
        } catch (\Throwable $e) {
            $ok = false;
        }
        return $ok;
    }

    public static function randomToken(int $bytes = 16): string
    {
        return bin2hex(random_bytes($bytes));
    }

    public static function clientIp(): string
    {
        return (string) ($_SERVER['REMOTE_ADDR'] ?? '127.0.0.1');
    }

    /**
     * 根据当前请求推导对外的 WebSocket 地址；也可由 ws_public_url 覆盖。
     */
    public static function wsUrl(): string
    {
        $configured = trim((string) self::config('ws_public_url', ''));
        if ($configured !== '') {
            return $configured;
        }
        $https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
            || (strtolower((string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https');
        $hostHeader = (string) ($_SERVER['HTTP_HOST'] ?? (self::config('host') . ':' . self::config('port')));
        $host = preg_replace('/:\d+$/', '', $hostHeader) ?: '127.0.0.1';
        // 通过 HTTPS 反向代理 / 隧道（如 Cloudflare Tunnel）访问时，走同源 wss://host/ws：
        // 由隧道把 /ws 升级请求转发给实时协作服务；若代理只转普通 HTTP，前端会自动降级为轮询。
        if ($https && self::config('ws_same_origin', true)) {
            return 'wss://' . $host . '/ws';
        }
        $scheme = $https ? 'wss' : 'ws';
        return $scheme . '://' . $host . ':' . (int) self::config('ws_port') . '/ws';
    }
}
