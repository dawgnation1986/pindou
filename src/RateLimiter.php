<?php
declare(strict_types=1);

namespace Pindou;

/**
 * 轻量限流（SQLite 固定窗口计数），用于防止登录爆破、房间密码猜测、
 * 注册 / 好友申请 / 私聊 / 聊天 / 上传等接口被违规高频调用。
 * 命中限制统一返回 HTTP 429 + code=rate_limited + retry_after（秒）。
 */
final class RateLimiter
{
    /**
     * 计一次并校验：超过 $limit 次 / $window 秒时拒绝。
     */
    public static function hit(string $key, int $limit, int $window, string $message = ''): void
    {
        $bucket = self::key($key);
        $now = App::now();
        try {
            $row = Db::one('SELECT count, reset_at FROM rate_limits WHERE bucket = ?', [$bucket]);
            if (!$row || (int) $row['reset_at'] <= $now) {
                $count = 1;
                $reset = $now + $window;
                Db::run(
                    'INSERT INTO rate_limits (bucket, count, reset_at) VALUES (?, ?, ?)
                     ON CONFLICT(bucket) DO UPDATE SET count = excluded.count, reset_at = excluded.reset_at',
                    [$bucket, $count, $reset]
                );
            } else {
                $count = (int) $row['count'] + 1;
                $reset = (int) $row['reset_at'];
                Db::run('UPDATE rate_limits SET count = ? WHERE bucket = ?', [$count, $bucket]);
            }
            if (random_int(1, 250) === 1) {
                Db::run('DELETE FROM rate_limits WHERE reset_at <= ?', [$now]);
            }
        } catch (\Throwable $e) {
            // 限流自身出错时不阻断正常业务
            return;
        }
        if ($count > $limit) {
            self::deny($reset - $now, $message);
        }
    }

    /**
     * 只检查不计数（如登录 / 房间密码：先查是否已被锁，校验失败时再 hit）。
     */
    public static function guard(string $key, int $limit, int $window, string $message = ''): void
    {
        $bucket = self::key($key);
        $now = App::now();
        try {
            $row = Db::one('SELECT count, reset_at FROM rate_limits WHERE bucket = ?', [$bucket]);
        } catch (\Throwable $e) {
            return;
        }
        if ($row && (int) $row['reset_at'] > $now && (int) $row['count'] >= $limit) {
            self::deny((int) $row['reset_at'] - $now, $message, $window);
        }
    }

    public static function clear(string $key): void
    {
        try {
            Db::run('DELETE FROM rate_limits WHERE bucket = ?', [self::key($key)]);
        } catch (\Throwable $e) {
            /* 忽略 */
        }
    }

    public static function waitText(int $seconds): string
    {
        if ($seconds >= 3600) {
            return '约 ' . (int) ceil($seconds / 3600) . ' 小时';
        }
        if ($seconds >= 60) {
            return '约 ' . (int) ceil($seconds / 60) . ' 分钟';
        }
        return max(1, $seconds) . ' 秒';
    }

    private static function deny(int $seconds, string $message, ?int $fallbackWindow = null): never
    {
        $wait = $fallbackWindow ? min(max(1, $fallbackWindow), 900) : max(1, $seconds);
        Http::fail(
            $message !== '' ? $message . '（约 ' . self::waitText($wait) . '后再试）' : '操作太频繁啦，请在' . self::waitText($wait) . '后再试',
            429,
            ['code' => 'rate_limited', 'retry_after' => max(1, $wait)]
        );
    }

    private static function key(string $key): string
    {
        $clean = preg_replace('/[^A-Za-z0-9:_.\-]/', '', $key) ?? '';
        return substr($clean !== '' ? $clean : 'x', 0, 140);
    }
}
