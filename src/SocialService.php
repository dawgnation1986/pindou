<?php
declare(strict_types=1);

namespace Pindou;

/**
 * 社交：搜索用户、好友申请、私聊、图纸/豆仓分享、消息通知。
 * 所有方法都在登录态下调用（由 Api 层 Auth::requireUser() 保证）。
 */
final class SocialService
{
    /* ---------------------------------------------------------------------
     * 用户卡片 / 关系
     * ------------------------------------------------------------------ */

    public static function card(array $u): array
    {
        return [
            'id' => (int) $u['id'],
            'username' => (string) $u['username'],
            'display_name' => (string) $u['display_name'],
            'bio' => (string) ($u['bio'] ?? ''),
            'avatar_color' => (string) ($u['avatar_color'] ?? '#D98E5F'),
            'avatar_emoji' => (string) ($u['avatar_emoji'] ?? '🙂'),
            'avatar_url' => Auth::avatarUrl($u),
            'created_at' => (int) ($u['created_at'] ?? 0),
        ];
    }

    private static function findActive(int $id): ?array
    {
        $u = Db::one("SELECT * FROM users WHERE id = ? AND status = 'active'", [$id]);
        return $u ?: null;
    }

    /** self / friends / outgoing（我发出的待通过）/ incoming（对方发来待我通过）/ none */
    public static function relation(int $me, int $other): string
    {
        if ($me === $other) {
            return 'self';
        }
        $rows = Db::all(
            'SELECT requester_id, addressee_id, status FROM friendships WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)',
            [$me, $other, $other, $me]
        );
        foreach ($rows as $r) {
            if ($r['status'] === 'accepted') {
                return 'friends';
            }
            if ($r['status'] === 'pending') {
                return (int) $r['requester_id'] === $me ? 'outgoing' : 'incoming';
            }
        }
        return 'none';
    }

    public static function search(int $me, string $q): array
    {
        $q = trim($q);
        if ($q === '') {
            return ['items' => []];
        }
        $like = '%' . str_replace(['%', '_'], ['\\%', '\\_'], $q) . '%';
        if (ctype_digit($q)) {
            $uid = (int) $q;
            $rows = Db::all(
                "SELECT * FROM users WHERE status = 'active' AND id <> ? AND (id = ? OR username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\') ORDER BY (id = ?) DESC, id ASC LIMIT 12",
                [$me, $uid, $like, $like, $uid]
            );
        } else {
            $lower = strtolower($q);
            $rows = Db::all(
                "SELECT * FROM users WHERE status = 'active' AND id <> ? AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\') ORDER BY (username = ?) DESC, id ASC LIMIT 12",
                [$me, $like, $like, $lower]
            );
        }
        $items = [];
        foreach ($rows as $u) {
            $items[] = self::card($u) + ['relation' => self::relation($me, (int) $u['id'])];
        }
        return ['items' => $items, 'query' => $q];
    }

    public static function profile(int $me, int $targetId): array
    {
        $u = self::findActive($targetId);
        if (!$u) {
            Http::fail('没有找到这位拼豆搭子，可能账号已停用或不存在', 404);
        }
        $patterns = PatternService::listPublic(['user_id' => $targetId, 'sort' => 'new', 'limit' => 24], $me)['items'];
        $stats = Db::one("SELECT COUNT(*) AS total, COALESCE(SUM(likes), 0) AS likes, COALESCE(SUM(forks), 0) AS forks FROM patterns WHERE user_id = ? AND visibility = 'public'", [$targetId]);
        $friends = (int) Db::one("SELECT COUNT(*) AS c FROM friendships WHERE status = 'accepted' AND (requester_id = ? OR addressee_id = ?)", [$targetId, $targetId])['c'];
        return [
            'user' => self::card($u),
            'relation' => self::relation($me, $targetId),
            'patterns' => $patterns,
            'stats' => [
                'public_patterns' => (int) ($stats['total'] ?? 0),
                'likes' => (int) ($stats['likes'] ?? 0),
                'forks' => (int) ($stats['forks'] ?? 0),
                'friends' => $friends,
            ],
        ];
    }

    /* ---------------------------------------------------------------------
     * 好友
     * ------------------------------------------------------------------ */

    public static function friends(int $me): array
    {
        $rows = Db::all(
            "SELECT f.id AS f_id, f.requester_id, f.addressee_id, f.message, f.created_at AS f_created, f.updated_at AS f_updated, u.*
             FROM friendships f
             JOIN users u ON u.id = CASE WHEN f.requester_id = ? THEN f.addressee_id ELSE f.requester_id END
             WHERE f.status = 'accepted' AND (f.requester_id = ? OR f.addressee_id = ?) AND u.status = 'active'
             ORDER BY f.updated_at DESC, f.id DESC",
            [$me, $me, $me]
        );
        $friends = [];
        foreach ($rows as $r) {
            $friends[] = [
                'user' => self::card($r),
                'since' => (int) $r['f_updated'],
            ];
        }
        $incoming = Db::all(
            "SELECT f.id AS f_id, f.message, f.created_at AS f_created, u.*
             FROM friendships f JOIN users u ON u.id = f.requester_id
             WHERE f.addressee_id = ? AND f.status = 'pending' AND u.status = 'active'
             ORDER BY f.id DESC",
            [$me]
        );
        $outgoing = Db::all(
            "SELECT f.id AS f_id, f.message, f.created_at AS f_created, u.*
             FROM friendships f JOIN users u ON u.id = f.addressee_id
             WHERE f.requester_id = ? AND f.status = 'pending' AND u.status = 'active'
             ORDER BY f.id DESC",
            [$me]
        );
        $map = static fn(array $r): array => [
            'user' => self::card($r),
            'message' => (string) ($r['message'] ?? ''),
            'created_at' => (int) ($r['f_created'] ?? 0),
        ];
        return [
            'friends' => $friends,
            'incoming' => array_map($map, $incoming),
            'outgoing' => array_map($map, $outgoing),
        ];
    }

    public static function requestFriend(int $me, array $input): array
    {
        $targetId = Http::int($input['user_id'] ?? 0);
        if ($targetId <= 0 || $targetId === $me) {
            Http::fail('不能添加自己为好友哦');
        }
        $target = self::findActive($targetId);
        if (!$target) {
            Http::fail('没有找到这位拼豆搭子', 404);
        }
        $message = trim(preg_replace('/\s+/u', ' ', strip_tags(Http::str($input['message'] ?? ''))) ?? '');
        $message = mb_substr($message, 0, 60);
        $rel = self::relation($me, $targetId);
        if ($rel === 'friends') {
            Http::fail('你们已经是好友啦，直接去聊天吧', 409, ['code' => 'already_friends']);
        }
        if ($rel === 'outgoing') {
            Http::fail('好友申请已经发出去啦，等对方通过就好', 409, ['code' => 'already_pending']);
        }
        if ($rel === 'incoming') {
            // 对方之前已经申请过我：直接通过，省一步操作
            self::acceptFriend($me, $targetId);
            return ['status' => 'accepted'];
        }
        $now = App::now();
        Db::run(
            "INSERT INTO friendships (requester_id, addressee_id, status, message, created_at, updated_at) VALUES (?, ?, 'pending', ?, ?, ?)",
            [$me, $targetId, $message, $now, $now]
        );
        self::notify($targetId, 'friend_request', $me, ['message' => $message]);
        return ['status' => 'pending'];
    }

    public static function acceptFriend(int $me, int $requesterId): array
    {
        $req = Db::one("SELECT * FROM friendships WHERE requester_id = ? AND addressee_id = ? AND status = 'pending'", [$requesterId, $me]);
        if (!$req) {
            if (self::relation($me, $requesterId) === 'friends') {
                return ['status' => 'friends'];
            }
            Http::fail('这条好友申请不存在或已经处理过了', 404);
        }
        $now = App::now();
        Db::run("UPDATE friendships SET status = 'accepted', updated_at = ? WHERE id = ?", [$now, (int) $req['id']]);
        // 类似微信的“加入”提示：作为一条居中的系统气泡出现在两人的聊天里
        self::insertDm($me, $requesterId, '你们已经成功添加为好友，现在可以开始聊天了', 'system', [], $now, $now);
        Db::run("UPDATE notifications SET read_at = ? WHERE user_id = ? AND type = 'friend_request' AND actor_id = ? AND read_at IS NULL", [$now, $me, $requesterId]);
        self::notify($requesterId, 'friend_accept', $me, []);
        return ['status' => 'friends'];
    }

    public static function rejectFriend(int $me, int $requesterId): array
    {
        $deleted = Db::run("DELETE FROM friendships WHERE requester_id = ? AND addressee_id = ? AND status = 'pending'", [$requesterId, $me]);
        if (!$deleted) {
            Http::fail('这条好友申请不存在或已经处理过了', 404);
        }
        Db::run("DELETE FROM notifications WHERE user_id = ? AND type = 'friend_request' AND actor_id = ? AND read_at IS NULL", [$me, $requesterId]);
        return ['status' => 'rejected'];
    }

    public static function removeFriend(int $me, int $otherId): array
    {
        $deleted = Db::run(
            "DELETE FROM friendships WHERE status = 'accepted' AND ((requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?))",
            [$me, $otherId, $otherId, $me]
        );
        if (!$deleted) {
            Http::fail('你们还不是好友', 404);
        }
        return ['status' => 'removed'];
    }

    /* ---------------------------------------------------------------------
     * 私聊
     * ------------------------------------------------------------------ */

    private static function assertFriend(int $me, int $peerId): array
    {
        $peer = self::findActive($peerId);
        if (!$peer) {
            Http::fail('没有找到这位拼豆搭子', 404);
        }
        if (self::relation($me, $peerId) !== 'friends') {
            Http::fail('你们还不是好友，先发送好友申请，等对方通过后再聊天吧', 403, ['code' => 'not_friends']);
        }
        return $peer;
    }

    private static function insertDm(int $from, int $to, string $body, string $kind, array $meta, ?int $readAt = null, ?int $now = null): int
    {
        $now = $now ?? App::now();
        Db::run(
            'INSERT INTO direct_messages (from_id, to_id, body, kind, meta_json, read_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [$from, $to, $body, $kind, $meta ? json_encode($meta, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : '', $readAt, $now]
        );
        return Db::lastId();
    }

    private static function formatDm(array $m, int $me): array
    {
        $meta = [];
        if ((string) ($m['meta_json'] ?? '') !== '') {
            $decoded = json_decode((string) $m['meta_json'], true);
            if (is_array($decoded)) {
                $meta = $decoded;
            }
        }
        return [
            'id' => (int) $m['id'],
            'from_id' => (int) $m['from_id'],
            'to_id' => (int) $m['to_id'],
            'mine' => (int) $m['from_id'] === $me && $m['kind'] !== 'system',
            'body' => (string) $m['body'],
            'kind' => (string) $m['kind'],
            'meta' => $meta,
            'read' => $m['read_at'] !== null,
            'created_at' => (int) $m['created_at'],
        ];
    }

    public static function conversations(int $me): array
    {
        $lastRows = Db::all(
            'SELECT d.* FROM direct_messages d
             INNER JOIN (
                 SELECT CASE WHEN from_id = ? THEN to_id ELSE from_id END AS peer_id, MAX(id) AS last_id
                 FROM direct_messages WHERE from_id = ? OR to_id = ?
                 GROUP BY peer_id
             ) t ON d.id = t.last_id',
            [$me, $me, $me]
        );
        $convs = [];
        foreach ($lastRows as $row) {
            $peerId = (int) $row['from_id'] === $me ? (int) $row['to_id'] : (int) $row['from_id'];
            $peer = self::findActive($peerId);
            if (!$peer) {
                continue;
            }
            $unread = (int) Db::one('SELECT COUNT(*) AS c FROM direct_messages WHERE to_id = ? AND from_id = ? AND read_at IS NULL AND kind <> ?', [$me, $peerId, 'system'])['c'];
            $convs[$peerId] = [
                'user' => self::card($peer),
                'relation' => self::relation($me, $peerId),
                'last' => self::formatDm($row, $me),
                'unread' => $unread,
                'sort_at' => (int) $row['created_at'],
            ];
        }
        // 好友里还没有聊过天的也列出来，方便直接打招呼
        $rows = Db::all(
            "SELECT u.* FROM friendships f JOIN users u ON u.id = CASE WHEN f.requester_id = ? THEN f.addressee_id ELSE f.requester_id END
             WHERE f.status = 'accepted' AND (f.requester_id = ? OR f.addressee_id = ?) AND u.status = 'active'",
            [$me, $me, $me]
        );
        foreach ($rows as $u) {
            $uid = (int) $u['id'];
            if (isset($convs[$uid])) {
                continue;
            }
            $convs[$uid] = [
                'user' => self::card($u),
                'relation' => 'friends',
                'last' => null,
                'unread' => 0,
                'sort_at' => 0,
            ];
        }
        $list = array_values($convs);
        usort($list, static fn($a, $b) => ($b['sort_at'] <=> $a['sort_at']) ?: ($a['user']['id'] <=> $b['user']['id']));
        return ['items' => $list];
    }

    public static function messages(int $me, int $peerId, int $after = 0): array
    {
        $peer = self::assertFriend($me, $peerId);
        if ($after > 0) {
            $rows = Db::all(
                'SELECT * FROM direct_messages WHERE ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)) AND id > ? ORDER BY id ASC LIMIT 100',
                [$me, $peerId, $peerId, $me, $after]
            );
        } else {
            $rows = Db::all(
                'SELECT * FROM direct_messages WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?) ORDER BY id DESC LIMIT 120',
                [$me, $peerId, $peerId, $me]
            );
            $rows = array_reverse($rows);
        }
        // 只要正在看这段对话（无论首次加载还是轮询增量），就把对方发来的消息标为已读
        Db::run('UPDATE direct_messages SET read_at = ? WHERE to_id = ? AND from_id = ? AND read_at IS NULL', [App::now(), $me, $peerId]);
        Db::run("UPDATE notifications SET read_at = ? WHERE user_id = ? AND type = 'dm' AND actor_id = ? AND read_at IS NULL", [App::now(), $me, $peerId]);
        return [
            'peer' => self::card($peer),
            'relation' => 'friends',
            'messages' => array_map(static fn($m) => self::formatDm($m, $me), $rows),
        ];
    }

    public static function send(int $me, int $peerId, array $input): array
    {
        self::assertFriend($me, $peerId);
        $body = trim(strip_tags(Http::str($input['body'] ?? '')));
        $body = preg_replace('/\r\n?/', "\n", $body) ?? '';
        $body = mb_substr(trim($body), 0, 800);
        if ($body === '') {
            Http::fail('消息不能是空的');
        }
        $now = App::now();
        $id = self::insertDm($me, $peerId, $body, 'text', [], null, $now);
        self::notifyDm($peerId, $me, mb_substr($body, 0, 60), 'text');
        $row = Db::one('SELECT * FROM direct_messages WHERE id = ?', [$id]);
        return ['message' => self::formatDm($row, $me)];
    }

    /**
     * 一键分享图纸或豆仓给好友。
     */
    public static function share(int $me, int $peerId, array $input): array
    {
        self::assertFriend($me, $peerId);
        $now = App::now();
        $kindParam = Http::str($input['kind'] ?? 'pattern');
        $meCard = self::card((array) Auth::find($me));
        if ($kindParam === 'warehouse') {
            $items = PatternService::listPublic(['user_id' => $me, 'sort' => 'new', 'limit' => 4], $me)['items'];
            $total = (int) Db::one("SELECT COUNT(*) AS c FROM patterns WHERE user_id = ? AND visibility = 'public'", [$me])['c'];
            $snapshot = array_map(static fn($p) => [
                'id' => (int) $p['id'],
                'title' => (string) $p['title'],
                'cover' => (string) $p['cover'],
                'width' => (int) $p['width'],
                'height' => (int) $p['height'],
                'beads' => (int) $p['beads'],
            ], $items);
            $meta = ['warehouse' => ['user' => $meCard, 'public_count' => $total, 'patterns' => $snapshot]];
            $id = self::insertDm($me, $peerId, '分享了豆仓：' . $meCard['display_name'], 'share_warehouse', $meta, null, $now);
            self::notifyDm($peerId, $me, '分享了豆仓「' . $meCard['display_name'] . '」', 'share_warehouse');
        } else {
            $patternId = Http::int($input['pattern_id'] ?? 0);
            $p = Db::one('SELECT * FROM patterns WHERE id = ? AND user_id = ?', [$patternId, $me]);
            if (!$p) {
                Http::fail('只能分享自己的图纸，或者换一张试试', 404);
            }
            $card = [
                'id' => (int) $p['id'],
                'title' => (string) $p['title'],
                'cover' => '/media.php/cover/' . $p['cover_name'] . '.png?v=' . (int) $p['revision'] . '-' . (int) $p['updated_at'],
                'width' => (int) $p['width'],
                'height' => (int) $p['height'],
                'beads' => (int) $p['beads'],
                'colors_count' => (int) $p['colors_count'],
                'visibility' => (string) $p['visibility'],
                'room_token' => ((int) $p['collab_enabled'] === 1) ? (string) $p['collab_token'] : '',
                'cell_style' => PatternService::normalizeStyle($p['cell_style'] ?? 'bead'),
                'owner_name' => $meCard['display_name'],
            ];
            $id = self::insertDm($me, $peerId, '分享了图纸《' . $p['title'] . '》', 'share_pattern', ['pattern' => $card], null, $now);
            self::notifyDm($peerId, $me, '分享了图纸《' . mb_substr((string) $p['title'], 0, 24) . '》', 'share_pattern');
        }
        $row = Db::one('SELECT * FROM direct_messages WHERE id = ?', [$id]);
        return ['message' => self::formatDm($row, $me)];
    }

    /* ---------------------------------------------------------------------
     * 通知
     * ------------------------------------------------------------------ */

    private static function notify(int $userId, string $type, ?int $actorId, array $payload): int
    {
        Db::run(
            'INSERT INTO notifications (user_id, type, actor_id, payload_json, created_at) VALUES (?, ?, ?, ?, ?)',
            [$userId, $type, $actorId, $payload ? json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : '', App::now()]
        );
        return Db::lastId();
    }

    /** 同一好友的未读私聊通知只保留最新一条，避免刷屏 */
    private static function notifyDm(int $userId, int $fromId, string $preview, string $kind): void
    {
        Db::run("DELETE FROM notifications WHERE user_id = ? AND type = 'dm' AND actor_id = ? AND read_at IS NULL", [$userId, $fromId]);
        self::notify($userId, 'dm', $fromId, ['preview' => $preview, 'kind' => $kind]);
    }

    public static function notifications(int $me): array
    {
        $rows = Db::all(
            "SELECT n.id AS n_id, n.type, n.payload_json, n.read_at AS n_read, n.created_at AS n_created,
                    u.id AS a_id, u.username AS a_username, u.display_name AS a_display, u.bio AS a_bio,
                    u.avatar_color AS a_color, u.avatar_emoji AS a_emoji, u.avatar_image AS a_image, u.created_at AS a_created
             FROM notifications n LEFT JOIN users u ON u.id = n.actor_id
             WHERE n.user_id = ? ORDER BY n.id DESC LIMIT 60",
            [$me]
        );
        $items = [];
        $unread = 0;
        foreach ($rows as $r) {
            $unreadFlag = $r['n_read'] === null;
            if ($unreadFlag) {
                $unread++;
            }
            $payload = [];
            if ((string) $r['payload_json'] !== '') {
                $decoded = json_decode((string) $r['payload_json'], true);
                if (is_array($decoded)) {
                    $payload = $decoded;
                }
            }
            $actor = null;
            if ($r['a_id'] !== null) {
                $actor = [
                    'id' => (int) $r['a_id'],
                    'username' => (string) $r['a_username'],
                    'display_name' => (string) $r['a_display'],
                    'bio' => (string) ($r['a_bio'] ?? ''),
                    'avatar_color' => (string) $r['a_color'],
                    'avatar_emoji' => (string) $r['a_emoji'],
                    'avatar_url' => Auth::avatarUrl(['id' => (int) $r['a_id'], 'avatar_image' => $r['a_image']]),
                    'created_at' => (int) $r['a_created'],
                ];
            }
            $actionable = true;
            if ((string) $r['type'] === 'friend_request' && $r['a_id'] !== null) {
                // 申请已被接受或忽略后，旧通知里的“接受/忽略”按钮不再出现
                $actionable = (bool) Db::one(
                    "SELECT 1 FROM friendships WHERE requester_id = ? AND addressee_id = ? AND status = 'pending'",
                    [(int) $r['a_id'], $me]
                );
            }
            $items[] = [
                'id' => (int) $r['n_id'],
                'type' => (string) $r['type'],
                'actor' => $actor,
                'payload' => $payload,
                'read' => !$unreadFlag,
                'actionable' => $actionable,
                'created_at' => (int) $r['n_created'],
            ];
        }
        return ['items' => $items, 'unread' => $unread];
    }

    public static function readNotifications(int $me, mixed $ids): array
    {
        $now = App::now();
        if ($ids === 'all' || $ids === null || $ids === []) {
            Db::run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', [$now, $me]);
            return ['unread' => 0];
        }
        if (!is_array($ids)) {
            $ids = [$ids];
        }
        foreach ($ids as $id) {
            $nid = (int) $id;
            if ($nid > 0) {
                Db::run('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL', [$now, $nid, $me]);
            }
        }
        $unread = (int) Db::one('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL', [$me])['c'];
        return ['unread' => $unread];
    }

    public static function summary(int $me): array
    {
        $requests = (int) Db::one("SELECT COUNT(*) AS c FROM friendships WHERE addressee_id = ? AND status = 'pending'", [$me])['c'];
        $dms = (int) Db::one("SELECT COUNT(*) AS c FROM direct_messages WHERE to_id = ? AND read_at IS NULL AND kind <> 'system'", [$me])['c'];
        $notices = (int) Db::one('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL', [$me])['c'];
        $friends = (int) Db::one("SELECT COUNT(*) AS c FROM friendships WHERE status = 'accepted' AND (requester_id = ? OR addressee_id = ?)", [$me, $me])['c'];
        return [
            'friend_requests' => $requests,
            'unread_messages' => $dms,
            'unread_notifications' => $notices,
            'friends' => $friends,
            'total' => $requests + $dms,
        ];
    }
}
