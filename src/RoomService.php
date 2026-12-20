<?php
declare(strict_types=1);

namespace Pindou;

/**
 * 画室成员管理（仅主人可用）：禁言 / 请出（可设时长）/ 封禁列表与解除。
 * - 已登录用户按 u:{id} 记录，匿名访客按 g:{sha256(gid) 前 16 位} 记录
 * - 被请出后 banned_until 之前无法重新拿到画室票据；banned_until = -1 表示永久
 * - 禁言期间不能发聊天消息，但仍可查看与涂改
 */
final class RoomService
{
    public const BAN_SECONDS = 1800;
    /** 允许的请出时长（分钟），0 表示永久 */
    public const KICK_MINUTES = [10, 30, 60, 360, 1440, 10080, 0];

    public static function actorKey(?array $user, string $guestId = ''): string
    {
        if ($user && !empty($user['id'])) {
            return 'u:' . (int) $user['id'];
        }
        $gid = preg_replace('/[^A-Za-z0-9_\-]/', '', $guestId) ?: 'guest';
        return 'g:' . substr(hash('sha256', $gid), 0, 16);
    }

    public static function controls(int $patternId, string $actorKey): array
    {
        $row = Db::one('SELECT muted, banned_until FROM room_controls WHERE pattern_id = ? AND actor_key = ?', [$patternId, $actorKey]);
        return [
            'muted' => (int) ($row['muted'] ?? 0) === 1,
            'banned_until' => (int) ($row['banned_until'] ?? 0),
        ];
    }

    /** banned_until: 0 = 未封禁；-1 = 永久；>0 = 到期时间戳 */
    public static function isBanned(int $patternId, string $actorKey): bool
    {
        $until = self::controls($patternId, $actorKey)['banned_until'];
        return $until < 0 || ($until > 0 && $until > App::now());
    }

    public static function isMuted(int $patternId, string $actorKey): bool
    {
        return self::controls($patternId, $actorKey)['muted'];
    }

    public static function setMuted(int $patternId, int $ownerId, string $actorKey, bool $muted): array
    {
        self::assertOwner($patternId, $ownerId);
        $actorKey = self::cleanKey($actorKey);
        if ($actorKey === 'u:' . $ownerId) {
            Http::fail('主人不能禁言自己哦');
        }
        $now = App::now();
        Db::run(
            'INSERT INTO room_controls (pattern_id, actor_key, muted, banned_until, updated_at) VALUES (?, ?, ?, 0, ?)
             ON CONFLICT(pattern_id, actor_key) DO UPDATE SET muted = excluded.muted, updated_at = excluded.updated_at',
            [$patternId, $actorKey, $muted ? 1 : 0, $now]
        );
        Realtime::publish('pattern:' . $patternId, [
            'type' => 'meta',
            'patternId' => $patternId,
            'room_mute' => ['actor_key' => $actorKey, 'muted' => $muted],
        ]);
        return ['actor_key' => $actorKey, 'muted' => $muted];
    }

    public static function kick(
        int $patternId,
        int $ownerId,
        string $actorKey,
        string $clientId,
        int $minutes = 30,
        string $reason = '',
        string $actorName = ''
    ): array {
        $pattern = self::assertOwner($patternId, $ownerId);
        $actorKey = self::cleanKey($actorKey);
        if ($actorKey === 'u:' . $ownerId) {
            Http::fail('主人不能把自己请出画室');
        }
        if (!in_array($minutes, self::KICK_MINUTES, true)) {
            $minutes = 30;
        }
        $name = self::resolveName($actorKey, $actorName);
        $reason = mb_substr(trim(preg_replace('/\s+/u', ' ', strip_tags($reason)) ?? ''), 0, 80);
        $now = App::now();
        $until = $minutes <= 0 ? -1 : $now + $minutes * 60;
        Db::run(
            'INSERT INTO room_controls (pattern_id, actor_key, muted, banned_until, actor_name, reason, updated_at) VALUES (?, ?, 0, ?, ?, ?, ?)
             ON CONFLICT(pattern_id, actor_key) DO UPDATE SET banned_until = excluded.banned_until, actor_name = excluded.actor_name, reason = excluded.reason, updated_at = excluded.updated_at',
            [$patternId, $actorKey, $until, $name, $reason, $now]
        );
        // 被请出后立刻不算在线成员（豆仓「正在多人协作」徽标同步回落）
        Db::run('DELETE FROM room_presence WHERE pattern_id = ? AND actor_key = ?', [$patternId, $actorKey]);
        $label = self::minutesLabel($minutes);
        PatternService::pushSystemMessage(
            $patternId,
            '主人已将 ' . $name . ' 请出画室（' . $label . '）' . ($reason !== '' ? '：' . $reason : '')
        );
        Realtime::publish('pattern:' . $patternId, [
            'type' => 'meta',
            'patternId' => $patternId,
            'room_kick' => [
                'actor_key' => $actorKey,
                'client_id' => $clientId,
                'actor_name' => $name,
                'banned_until' => $until,
                'permanent' => $minutes <= 0,
                'reason' => $reason,
            ],
            'actor_name' => (string) ($pattern['_owner_name'] ?? '主人'),
        ]);
        Audit::log('room.kick', 'pattern', $patternId, '请出成员 ' . $name . '（' . $label . '）' . ($reason !== '' ? '：' . $reason : ''), $ownerId);
        $owner = Auth::find($ownerId);
        return [
            'actor_key' => $actorKey,
            'banned_until' => $until,
            'permanent' => $minutes <= 0,
            'minutes' => $minutes,
            'banned_name' => $name,
            'reason' => $reason,
            'by' => $owner['display_name'] ?? '主人',
        ];
    }

    /** 当前生效中的封禁列表（仅主人） */
    public static function bans(int $patternId, int $ownerId): array
    {
        self::assertOwner($patternId, $ownerId);
        $now = App::now();
        $rows = Db::all(
            'SELECT actor_key, actor_name, reason, banned_until, updated_at FROM room_controls
             WHERE pattern_id = ? AND banned_until <> 0 AND (banned_until < 0 OR banned_until > ?)
             ORDER BY updated_at DESC, actor_key ASC',
            [$patternId, $now]
        );
        $items = [];
        foreach ($rows as $r) {
            $until = (int) $r['banned_until'];
            $permanent = $until < 0;
            $remaining = $permanent ? 0 : max(0, $until - $now);
            $key = (string) $r['actor_key'];
            $items[] = [
                'actor_key' => $key,
                'actor_name' => self::resolveName($key, (string) ($r['actor_name'] ?? '')),
                'is_guest' => str_starts_with($key, 'g:'),
                'reason' => (string) ($r['reason'] ?? ''),
                'permanent' => $permanent,
                'banned_until' => $permanent ? 0 : $until,
                'remaining' => $remaining,
                'remaining_label' => $permanent ? '永久封禁' : '剩余 ' . self::remainLabel($remaining),
                'updated_at' => (int) ($r['updated_at'] ?? 0),
            ];
        }
        return ['items' => $items, 'total' => count($items), 'server_time' => $now];
    }

    /** 解除封禁：被请出的伙伴无需再等时长，可立即重新进入（正在页面上的会实时恢复） */
    public static function unban(int $patternId, int $ownerId, string $actorKey): array
    {
        self::assertOwner($patternId, $ownerId);
        $actorKey = self::cleanKey($actorKey);
        if ($actorKey === 'u:' . $ownerId) {
            Http::fail('不需要对自己解封');
        }
        $row = Db::one('SELECT actor_name, banned_until FROM room_controls WHERE pattern_id = ? AND actor_key = ?', [$patternId, $actorKey]);
        if (!$row || (int) $row['banned_until'] === 0) {
            Http::fail('这位成员当前没有被封禁', 422);
        }
        $now = App::now();
        if ((int) $row['banned_until'] > 0 && (int) $row['banned_until'] <= $now) {
            Http::fail('这条封禁已经到期了，无需解除', 422);
        }
        $name = self::resolveName($actorKey, (string) ($row['actor_name'] ?? ''));
        Db::run('UPDATE room_controls SET banned_until = 0, updated_at = ? WHERE pattern_id = ? AND actor_key = ?', [$now, $patternId, $actorKey]);
        Realtime::publish('pattern:' . $patternId, [
            'type' => 'meta',
            'patternId' => $patternId,
            'room_unban' => ['actor_key' => $actorKey, 'actor_name' => $name],
        ]);
        Audit::log('room.unban', 'pattern', $patternId, '解除对 ' . $name . ' 的封禁', $ownerId);
        return ['actor_key' => $actorKey, 'actor_name' => $name];
    }

    public static function minutesLabel(int $minutes): string
    {
        return match (true) {
            $minutes <= 0 => '永久',
            $minutes < 60 => $minutes . ' 分钟',
            $minutes < 1440 => round($minutes / 60, 1) . ' 小时',
            default => round($minutes / 1440, 1) . ' 天',
        };
    }

    private static function remainLabel(int $seconds): string
    {
        if ($seconds >= 86400) {
            return (int) ceil($seconds / 86400) . ' 天';
        }
        if ($seconds >= 3600) {
            return (int) floor($seconds / 3600) . ' 小时 ' . (int) ceil(($seconds % 3600) / 60) . ' 分钟';
        }
        if ($seconds >= 60) {
            return (int) ceil($seconds / 60) . ' 分钟';
        }
        return max(1, $seconds) . ' 秒';
    }

    private static function resolveName(string $actorKey, string $fallback = ''): string
    {
        $name = trim(preg_replace('/\s+/u', ' ', strip_tags($fallback)) ?? '');
        if (str_starts_with($actorKey, 'u:')) {
            $uid = (int) substr($actorKey, 2);
            $u = Db::one('SELECT display_name FROM users WHERE id = ?', [$uid]);
            if ($u && (string) $u['display_name'] !== '') {
                return mb_substr((string) $u['display_name'], 0, 16);
            }
        }
        if ($name === '') {
            $name = '拼豆搭子';
        }
        return mb_substr($name, 0, 16);
    }

    private static function cleanKey(string $key): string
    {
        $key = trim($key);
        if (!preg_match('/^(u:\d+|g:[a-f0-9]{16})$/', $key)) {
            Http::fail('成员标识不正确');
        }
        return $key;
    }

    private static function assertOwner(int $patternId, int $ownerId): array
    {
        $p = Db::one('SELECT p.*, u.display_name AS _owner_name FROM patterns p LEFT JOIN users u ON u.id = p.user_id WHERE p.id = ?', [$patternId]);
        if (!$p) {
            Http::fail('这幅图纸不见了', 404);
        }
        if ((int) $p['user_id'] !== $ownerId) {
            Http::fail('只有画室主人可以管理成员', 403, ['code' => 'not_owner']);
        }
        return $p;
    }
}
