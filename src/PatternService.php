<?php
declare(strict_types=1);

namespace Pindou;

use PDO;

final class PatternService
{
    public const OPS_KEEP = 500;
    public const MESSAGES_KEEP = 200;
    public const STYLES = ['bead', 'flat', 'dot', 'ring', 'square', 'diamond', 'hex', 'cross'];
    /** 极致清晰 PRO 允许的最大边长（普通图纸上限仍由站点设置 max_dimension 控制） */
    public const PRO_MAX_DIMENSION = 256;
    /** 在线心跳过期秒数：前端每 12 秒上报一次，超过该时长未上报视为已离开 */
    public const PRESENCE_TTL = 35;

    public static function normalizeStyle(mixed $style, string $fallback = 'bead'): string
    {
        $s = strtolower(trim((string) $style));
        return in_array($s, self::STYLES, true) ? $s : $fallback;
    }

    /* ---------------------------------------------------------------------
     * 读取与权限
     * ------------------------------------------------------------------ */

    public static function tokenFromRequest(array $input = []): ?string
    {
        $header = (string) ($_SERVER['HTTP_X_COLLAB_TOKEN'] ?? '');
        if ($header !== '') {
            return $header;
        }
        $token = $input['token'] ?? ($_GET['token'] ?? null);
        return is_string($token) && $token !== '' ? $token : null;
    }

    public static function roomTicketFromRequest(array $input = []): ?string
    {
        $header = (string) ($_SERVER['HTTP_X_ROOM_TICKET'] ?? '');
        if ($header !== '') {
            return $header;
        }
        $ticket = $input['room_ticket'] ?? ($_GET['room_ticket'] ?? null);
        return is_string($ticket) && $ticket !== '' ? $ticket : null;
    }

    /**
     * 判定访问身份：主人 / 持邀请令牌的协作者 / 广场只读观众。
     * 画室设置了房间密码时，协作者还需要携带有效的房间票据（room_ticket）。
     */
    public static function access(int $patternId, ?string $token = null, ?string $roomTicket = null): array
    {
        $pattern = Db::one('SELECT p.*, u.status AS owner_status FROM patterns p LEFT JOIN users u ON u.id = p.user_id WHERE p.id = ?', [$patternId]);
        if (!$pattern) {
            Http::fail('这幅图纸不见了，可能已被主人删除', 404, ['code' => 'not_found']);
        }
        $user = Auth::current();
        if ($user && (int) $user['id'] === (int) $pattern['user_id']) {
            return ['pattern' => $pattern, 'role' => 'owner', 'can_edit' => true, 'user' => $user];
        }
        if (($pattern['owner_status'] ?? 'active') !== 'active') {
            Http::fail('这幅图纸暂时无法查看', 403, ['code' => 'forbidden']);
        }
        if (
            $token !== null
            && (int) $pattern['collab_enabled'] === 1
            && hash_equals((string) $pattern['collab_token'], $token)
        ) {
            if ((string) ($pattern['room_password_hash'] ?? '') !== '' && !self::verifyRoomTicket($patternId, $roomTicket, (string) $pattern['room_password_hash'])) {
                Http::fail('这间画室设置了房间密码，先输入正确的密码再进入', 403, ['code' => 'room_locked']);
            }
            return ['pattern' => $pattern, 'role' => 'guest', 'can_edit' => true, 'user' => $user];
        }
        if ($pattern['visibility'] === 'public') {
            return ['pattern' => $pattern, 'role' => 'viewer', 'can_edit' => false, 'user' => $user];
        }
        Http::fail('这幅图纸还是私密的，需要主人的邀请链接才能打开', 403, ['code' => 'forbidden']);
    }

    /* ---------------------------------------------------------------------
     * 房间密码 / 画室冻结
     * ------------------------------------------------------------------ */

    public static function setRoomPassword(int $patternId, int $userId, string $password): array
    {
        $p = self::ownPattern($patternId, $userId);
        $password = trim($password);
        if ($password === '') {
            $hash = '';
        } else {
            if (mb_strlen($password) < 4 || mb_strlen($password) > 32) {
                Http::fail('房间密码需要 4–32 位，留空表示取消密码', 422);
            }
            if (preg_match('/\s/u', $password)) {
                Http::fail('房间密码里不能有空格', 422);
            }
            $hash = password_hash($password, PASSWORD_DEFAULT);
        }
        Db::run('UPDATE patterns SET room_password_hash = ?, updated_at = ? WHERE id = ?', [$hash, App::now(), $patternId]);
        Audit::log($hash === '' ? 'room.password.clear' : 'room.password.set', 'pattern', $patternId, $hash === '' ? '取消了画室房间密码' : '设置了画室房间密码', $userId);
        Realtime::publish('pattern:' . $patternId, [
            'type' => 'meta',
            'patternId' => $patternId,
            'has_password' => $hash !== '',
        ]);
        return Db::one('SELECT * FROM patterns WHERE id = ?', [$patternId]) ?? $p;
    }

    /**
     * 校验房间密码并签发一张有时效的房间票据（放在请求体 / 查询参数的 room_ticket 里）。
     */
    public static function unlockRoom(int $patternId, array $input): array
    {
        $token = self::tokenFromRequest($input);
        $p = Db::one('SELECT * FROM patterns WHERE id = ?', [$patternId]);
        if (!$p) {
            Http::fail('这幅图纸不见了，可能已被主人删除', 404, ['code' => 'not_found']);
        }
        $user = Auth::current();
        if ($user && (int) $user['id'] === (int) $p['user_id']) {
            return ['unlocked' => true, 'room_ticket' => ''];
        }
        if ($token === null || (int) $p['collab_enabled'] !== 1 || !hash_equals((string) $p['collab_token'], $token)) {
            Http::fail('邀请链接已经失效，请让主人重新发一份', 403, ['code' => 'forbidden']);
        }
        $hash = (string) ($p['room_password_hash'] ?? '');
        if ($hash === '') {
            return ['unlocked' => true, 'room_ticket' => ''];
        }
        $password = Http::str($input['password'] ?? '');
        if (!password_verify($password, $hash)) {
            Http::fail('房间密码不太对，再想一想？', 403, ['code' => 'wrong_password']);
        }
        return ['unlocked' => true, 'room_ticket' => self::issueRoomTicket($patternId, $hash)];
    }

    public static function issueRoomTicket(int $patternId, string $passwordHash): string
    {
        $payload = [
            'pid' => $patternId,
            'ph' => substr(hash('sha256', $passwordHash), 0, 24),
            'exp' => App::now() + 12 * 3600,
        ];
        $encoded = self::b64urlEncode(json_encode($payload, JSON_UNESCAPED_UNICODE));
        return $encoded . '.' . hash_hmac('sha256', $encoded, App::secret());
    }

    public static function verifyRoomTicket(int $patternId, ?string $ticket, string $passwordHash): bool
    {
        if ($ticket === null || $ticket === '' || !str_contains($ticket, '.')) {
            return false;
        }
        [$encoded, $sig] = explode('.', $ticket, 2);
        $expected = hash_hmac('sha256', $encoded, App::secret());
        if (!hash_equals($expected, $sig)) {
            return false;
        }
        $payload = json_decode(self::b64urlDecode($encoded), true);
        if (!is_array($payload) || (int) ($payload['exp'] ?? 0) < App::now()) {
            return false;
        }
        if ((int) ($payload['pid'] ?? 0) !== $patternId) {
            return false;
        }
        return hash_equals(substr(hash('sha256', $passwordHash), 0, 24), (string) ($payload['ph'] ?? ''));
    }

    /**
     * 主人暂时离开并冻结画室：冻结期间只有主人能修改，伙伴仍可查看和聊天。
     */
    public static function setFrozen(int $patternId, int $userId, bool $frozen): array
    {
        $p = self::ownPattern($patternId, $userId);
        $was = (int) ($p['collab_frozen'] ?? 0) === 1;
        if ($was === $frozen) {
            return $p;
        }
        Db::run('UPDATE patterns SET collab_frozen = ?, updated_at = ? WHERE id = ?', [$frozen ? 1 : 0, App::now(), $patternId]);
        self::pushSystemMessage($patternId, $frozen
            ? '主人暂时离开了画室，画室已冻结，等主人回来后再继续一起拼。'
            : '主人回来啦，画室已经解冻，可以继续一起拼了。');
        Realtime::publish('pattern:' . $patternId, [
            'type' => 'meta',
            'patternId' => $patternId,
            'collab_frozen' => $frozen,
        ]);
        Audit::log($frozen ? 'room.freeze' : 'room.unfreeze', 'pattern', $patternId, $frozen ? '主人暂时离开并冻结了画室' : '主人回到画室并解除冻结', $userId);
        return Db::one('SELECT * FROM patterns WHERE id = ?', [$patternId]) ?? $p;
    }

    /**
     * 主人离开画室：
     * - mode: exit（真的退出画室界面）/ away（界面不离开，但人走开了·暂离）
     * - policy: allow（伙伴继续编辑）/ freeze（冻结画室）/ close（关闭实时协作）
     * - notify: system（聊天室系统消息）/ popup（强制阅读弹窗）/ none
     */
    public static function leaveRoom(int $patternId, int $ownerId, array $input): array
    {
        $p = self::ownPattern($patternId, $ownerId);
        $mode = Http::str($input['mode'] ?? 'exit') === 'away' ? 'away' : 'exit';
        $rawPolicy = Http::str($input['policy'] ?? 'allow');
        $policy = in_array($rawPolicy, ['allow', 'freeze', 'close'], true) ? $rawPolicy : 'allow';
        $notify = Http::str($input['notify'] ?? 'system');
        if (!in_array($notify, ['system', 'popup', 'none'], true)) {
            $notify = 'system';
        }
        $custom = mb_substr(trim(preg_replace('/\s+/u', ' ', strip_tags(Http::str($input['message'] ?? ''))) ?? ''), 0, 120);
        $now = App::now();
        $frozen = $policy === 'freeze';
        $closed = $policy === 'close';
        $enabled = $closed ? 0 : (int) $p['collab_enabled'];
        $owner = Auth::find($ownerId);
        $ownerName = (string) ($owner['display_name'] ?? '主人');

        $defaults = [
            'allow' => $mode === 'away'
                ? '主人暂时走开了，画室保持开放，大家可以继续一起拼。'
                : '主人暂时离开了画室，画室保持开放，大家可以继续一起拼，主人回来就接着一起做。',
            'freeze' => $mode === 'away'
                ? '主人暂时走开了，画室已冻结，大家可以先查看、聊天，等主人回来再继续涂改。'
                : '主人离开了画室并冻结了画室，大家可以先查看、聊天，等主人回来再继续涂改。',
            'close' => '主人关闭了这间画室，实时协作已停止，邀请链接不再生效。',
        ];
        $body = $custom !== '' ? $custom : $defaults[$policy];

        Db::run(
            'UPDATE patterns SET collab_enabled = ?, collab_frozen = ?, owner_away = ?, owner_away_at = ?, updated_at = ? WHERE id = ?',
            [$enabled, $frozen ? 1 : 0, $closed ? 0 : 1, $closed ? 0 : $now, $now, $patternId]
        );
        if ($closed) {
            // 房间已关闭：只保留主人自己的在线记录，伙伴不再计入「正在多人协作」
            Db::run('DELETE FROM room_presence WHERE pattern_id = ? AND actor_key <> ?', [$patternId, 'u:' . $ownerId]);
        }

        $notice = null;
        if ($notify === 'system') {
            self::pushSystemMessage($patternId, $body);
        } elseif ($notify === 'popup') {
            $title = $mode === 'away' ? '主人暂时走开了' : '主人要离开画室';
            Db::run(
                'INSERT INTO room_notices (pattern_id, kind, title, body, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
                [$patternId, $mode === 'away' ? 'owner_away' : 'owner_leave', $title, $body, $ownerName, $now]
            );
            $notice = self::latestNotice($patternId);
        }

        $meta = [
            'type' => 'meta',
            'patternId' => $patternId,
            'collab_enabled' => $enabled === 1,
            'collab_frozen' => $frozen,
            'owner_away' => !$closed,
            'owner_away_at' => $closed ? 0 : $now,
        ];
        if ($notice) {
            $meta['room_notice'] = $notice;
        }
        Realtime::publish('pattern:' . $patternId, $meta);
        $modeText = $mode === 'away' ? '暂离（不离开界面）' : '离开界面';
        $policyText = ['allow' => '允许继续编辑', 'freeze' => '冻结画室', 'close' => '关闭协作'][$policy];
        Audit::log('room.leave', 'pattern', $patternId, '主人' . $modeText . '，策略：' . $policyText, $ownerId);

        return [
            'mode' => $mode,
            'policy' => $policy,
            'notify' => $notify,
            'left_at' => $now,
            'collab_enabled' => $enabled === 1,
            'collab_frozen' => $frozen,
            'owner_away' => !$closed,
            'notice' => $notice,
            'body' => $body,
        ];
    }

    /** 主人回到画室：清除暂离/冻结状态并通知伙伴 */
    public static function returnToRoom(int $patternId, int $ownerId): array
    {
        $p = self::ownPattern($patternId, $ownerId);
        $wasAway = (int) ($p['owner_away'] ?? 0) === 1;
        $wasFrozen = (int) ($p['collab_frozen'] ?? 0) === 1;
        $now = App::now();
        Db::run('UPDATE patterns SET owner_away = 0, owner_away_at = 0, collab_frozen = 0, updated_at = ? WHERE id = ?', [$now, $patternId]);
        $restored = $wasAway || $wasFrozen;
        if ($restored) {
            self::pushSystemMessage($patternId, '主人回到画室啦，画室已恢复，可以继续一起拼了。');
            Realtime::publish('pattern:' . $patternId, [
                'type' => 'meta',
                'patternId' => $patternId,
                'owner_away' => false,
                'owner_away_at' => 0,
                'collab_frozen' => false,
            ]);
            Audit::log('room.return', 'pattern', $patternId, '主人回到画室并恢复协作', $ownerId);
        }
        return ['owner_away' => false, 'collab_frozen' => false, 'restored' => $restored, 'at' => $now];
    }

    /** 房间最新一条“强制阅读”通知（24 小时内有效；前端按 id 去重，只弹一次） */
    public static function latestNotice(int $patternId): ?array
    {
        $row = Db::one(
            'SELECT * FROM room_notices WHERE pattern_id = ? AND created_at >= ? ORDER BY id DESC LIMIT 1',
            [$patternId, App::now() - 86400]
        );
        if (!$row) {
            return null;
        }
        return [
            'id' => (int) $row['id'],
            'kind' => (string) $row['kind'],
            'title' => (string) $row['title'],
            'body' => (string) $row['body'],
            'actor_name' => (string) ($row['actor_name'] ?? ''),
            'created_at' => (int) $row['created_at'],
        ];
    }

    public static function roomBanReason(int $patternId, string $actorKey): string
    {
        $row = Db::one('SELECT reason FROM room_controls WHERE pattern_id = ? AND actor_key = ?', [$patternId, $actorKey]);
        return $row ? (string) ($row['reason'] ?? '') : '';
    }

    public static function pushSystemMessage(int $patternId, string $body): void
    {
        $now = App::now();
        Db::run(
            'INSERT INTO collab_messages (pattern_id, user_id, sender_name, sender_color, sender_avatar, body, kind, client_id, created_at)
             VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)',
            [$patternId, '豆纸铺', '#8FA36B', '', $body, 'system', '', $now]
        );
        $id = Db::lastId();
        $message = self::formatMessage(Db::one('SELECT * FROM collab_messages WHERE id = ?', [$id]));
        Realtime::publish('pattern:' . $patternId, ['type' => 'chat', 'patternId' => $patternId, 'message' => $message]);
    }

    public static function ownerOf(array $pattern): ?array
    {
        $owner = Auth::find((int) $pattern['user_id']);
        if (!$owner) {
            return null;
        }
        return [
            'id' => (int) $owner['id'],
            'username' => $owner['username'],
            'display_name' => $owner['display_name'],
            'avatar_color' => $owner['avatar_color'],
            'avatar_emoji' => $owner['avatar_emoji'],
            'avatar_url' => Auth::avatarUrl($owner),
        ];
    }

    public static function summary(array $p, bool $ownerView = false, ?array $owner = null, ?bool $liked = null, array $live = []): array
    {
        $out = [
            'id' => (int) $p['id'],
            'title' => $p['title'],
            'description' => $p['description'],
            'tags' => self::tagsToArray((string) $p['tags']),
            'width' => (int) $p['width'],
            'height' => (int) $p['height'],
            'visibility' => $p['visibility'],
            'collab_enabled' => (int) $p['collab_enabled'] === 1,
            'collab_frozen' => (int) ($p['collab_frozen'] ?? 0) === 1,
            'owner_away' => (int) ($p['owner_away'] ?? 0) === 1,
            'owner_away_at' => (int) ($p['owner_away_at'] ?? 0),
            // 在线协作人数：live_others 为除主人外的在线成员数（驱动「正在多人协作」徽标）
            'live_total' => (int) ($live['live_total'] ?? 0),
            'live_others' => (int) ($live['live_others'] ?? 0),
            'has_password' => (string) ($p['room_password_hash'] ?? '') !== '',
            'cell_style' => self::normalizeStyle($p['cell_style'] ?? 'bead'),
            'revision' => (int) $p['revision'],
            'likes' => (int) $p['likes'],
            'views' => (int) $p['views'],
            'forks' => (int) $p['forks'],
            'beads' => (int) $p['beads'],
            'colors_count' => (int) $p['colors_count'],
            // 作弊补全标记：用过一键填满后永久为 true，纯手工成就随之锁定
            'auto_filled' => (int) ($p['auto_filled'] ?? 0) === 1,
            'auto_fill_at' => (int) ($p['auto_fill_at'] ?? 0),
            'cover' => '/media/cover/' . $p['cover_name'] . '.png?v=' . (int) $p['revision'] . '-' . (int) $p['updated_at'],
            'created_at' => (int) $p['created_at'],
            'updated_at' => (int) $p['updated_at'],
            'published_at' => $p['published_at'] !== null ? (int) $p['published_at'] : null,
            'fork_of' => $p['fork_of'] !== null ? (int) $p['fork_of'] : null,
            'owner' => $owner,
            'liked' => (bool) ($liked ?? false),
        ];
        if ($ownerView) {
            $out['collab_token'] = $p['collab_token'];
        }
        return $out;
    }

    public static function detail(array $access): array
    {
        $p = $access['pattern'];
        $role = $access['role'];
        $user = $access['user'];
        $owner = self::ownerOf($p);
        $liked = false;
        if ($user) {
            $liked = (bool) Db::one('SELECT 1 FROM pattern_likes WHERE pattern_id = ? AND user_id = ?', [(int) $p['id'], (int) $user['id']]);
        }
        if ($role === 'viewer') {
            Db::run('UPDATE patterns SET views = views + 1 WHERE id = ?', [(int) $p['id']]);
            $p['views'] = (int) $p['views'] + 1;
        }
        // 主人回到画室时自动解除“暂时离开/冻结”，让伙伴们可以继续编辑
        if ($role === 'owner' && ((int) ($p['collab_frozen'] ?? 0) === 1 || (int) ($p['owner_away'] ?? 0) === 1)) {
            self::returnToRoom((int) $p['id'], (int) $user['id']);
            $p = array_merge($p, ['collab_frozen' => 0, 'owner_away' => 0, 'owner_away_at' => 0]);
        }
        $out = self::summary($p, $role === 'owner', $owner, $liked);
        $out['cells'] = self::decodeCells((string) $p['cells']);
        // 云拼豆填色进度（base64 位图：1=已填色/已拼成豆子，0=未填、显示半透明图纸引导层）
        $out['progress'] = (string) ($p['progress'] ?? '');
        $out['progress_rev'] = (int) ($p['progress_rev'] ?? 0);
        // 错色豆子覆盖：只记「这一格放上去的豆子颜色」，不改图纸设计色 cells（JSON：{格索引: 色号索引}）
        $out['bead_colors'] = (string) ($p['bead_colors'] ?? '');
        $out['can_edit'] = $access['can_edit'];
        $out['is_owner'] = $role === 'owner';
        $out['role'] = $role;
        $out['collab_token'] = $access['can_edit'] ? $p['collab_token'] : null;
        $out['collab_enabled'] = (int) $p['collab_enabled'] === 1;
        $out['has_share'] = $p['collab_token'] !== '';
        $out['notice'] = self::latestNotice((int) $p['id']);
        return $out;
    }

    /* ---------------------------------------------------------------------
     * 新建 / 修改 / 发布 / 删除
     * ------------------------------------------------------------------ */

    public static function create(int $userId, array $input): array
    {
        $title = self::cleanTitle(Http::str($input['title'] ?? ''), '未命名图纸');
        $description = self::cleanDescription(Http::str($input['description'] ?? ''));
        $tags = self::normalizeTags($input['tags'] ?? '');
        $width = Http::int($input['width'] ?? 0);
        $height = Http::int($input['height'] ?? 0);
        $min = (int) App::config('min_dimension');
        $max = (int) App::config('max_dimension');
        // 极致清晰 PRO 会以约 2 倍格数输出（默认最大边长 128 → PRO 最长 256 格），服务端保留同一硬上限
        $cap = max($max, self::PRO_MAX_DIMENSION);
        if ($width < $min || $height < $min || $width > $cap || $height > $cap) {
            Http::fail("图纸尺寸需要在 {$min}–{$cap} 格之间");
        }
        $cells = self::validateCells($input['cells'] ?? null, $width, $height);
        $cellsJson = json_encode($cells, JSON_UNESCAPED_UNICODE);
        $storageEstimate = strlen($cellsJson) + 160000;
        self::assertQuota($userId, $storageEstimate);

        $sourceUploadId = Http::int($input['source_upload_id'] ?? 0);
        if ($sourceUploadId > 0) {
            $up = Db::one('SELECT id FROM uploads WHERE id = ? AND user_id = ?', [$sourceUploadId, $userId]);
            if (!$up) {
                $sourceUploadId = 0;
            }
        } else {
            $sourceUploadId = 0;
        }

        [$beads, $colors] = self::stats($cells);
        $now = App::now();
        $collabToken = App::randomToken(16);
        $coverName = App::randomToken(12);
        $cellStyle = self::normalizeStyle($input['cell_style'] ?? 'bead');
        Db::run(
            'INSERT INTO patterns (user_id, title, description, tags, width, height, cells, visibility, collab_enabled, collab_token, cover_name, revision, beads, colors_count, cell_style, source_upload_id, fork_of, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)',
            [
                $userId, $title, $description, $tags, $width, $height, $cellsJson, 'private',
                $collabToken, $coverName, $beads, $colors, $cellStyle, $sourceUploadId ?: null,
                isset($input['fork_of']) ? Http::int($input['fork_of']) : null,
                $now, $now,
            ]
        );
        $id = Db::lastId();
        $p = Db::one('SELECT * FROM patterns WHERE id = ?', [$id]);
        CoverService::generate($p);
        Db::run(
            'INSERT INTO collab_messages (pattern_id, user_id, sender_name, sender_color, body, kind, client_id, created_at)
             VALUES (?, NULL, ?, ?, ?, ?, ?, ?)',
            [$id, '豆纸铺', '#8FA36B', '欢迎来到协作画室，一起把这幅图拼完吧。', 'system', '', $now]
        );
        return $p;
    }

    public static function updateMeta(int $patternId, int $userId, array $input): array
    {
        $p = self::ownPattern($patternId, $userId);
        $title = array_key_exists('title', $input) ? self::cleanTitle(Http::str($input['title']), $p['title']) : $p['title'];
        $description = array_key_exists('description', $input) ? self::cleanDescription(Http::str($input['description'])) : $p['description'];
        $tags = array_key_exists('tags', $input) ? self::normalizeTags($input['tags']) : $p['tags'];
        $oldStyle = self::normalizeStyle($p['cell_style'] ?? 'bead');
        $style = array_key_exists('cell_style', $input) ? self::normalizeStyle($input['cell_style'], $oldStyle) : $oldStyle;
        Db::run('UPDATE patterns SET title = ?, description = ?, tags = ?, cell_style = ?, updated_at = ? WHERE id = ?', [$title, $description, $tags, $style, App::now(), $patternId]);
        if ($style !== $oldStyle || $title !== $p['title']) {
            $fresh = Db::one('SELECT * FROM patterns WHERE id = ?', [$patternId]);
            if ($fresh) {
                CoverService::generate($fresh);
            }
            Realtime::publish('pattern:' . $patternId, [
                'type' => 'meta',
                'patternId' => $patternId,
                'title' => $title,
                'cell_style' => $style,
            ]);
        }
        return Db::one('SELECT * FROM patterns WHERE id = ?', [$patternId]);
    }

    public static function publish(int $patternId, int $userId, array $input): array
    {
        $p = self::ownPattern($patternId, $userId);
        $title = self::cleanTitle(Http::str($input['title'] ?? $p['title']), $p['title']);
        $description = array_key_exists('description', $input) ? self::cleanDescription(Http::str($input['description'])) : $p['description'];
        $tags = array_key_exists('tags', $input) ? self::normalizeTags($input['tags']) : $p['tags'];
        $now = App::now();
        Db::run(
            'UPDATE patterns SET title = ?, description = ?, tags = ?, visibility = ?, published_at = COALESCE(published_at, ?), updated_at = ? WHERE id = ?',
            [$title, $description, $tags, 'public', $now, $now, $patternId]
        );
        $fresh = Db::one('SELECT * FROM patterns WHERE id = ?', [$patternId]);
        CoverService::generate($fresh);
        Realtime::publish('pattern:' . $patternId, ['type' => 'meta', 'patternId' => $patternId, 'visibility' => 'public', 'title' => $fresh['title']]);
        return $fresh;
    }

    public static function unpublish(int $patternId, int $userId): array
    {
        self::ownPattern($patternId, $userId);
        Db::run('UPDATE patterns SET visibility = ?, updated_at = ? WHERE id = ?', ['private', App::now(), $patternId]);
        Realtime::publish('pattern:' . $patternId, ['type' => 'meta', 'patternId' => $patternId, 'visibility' => 'private']);
        return Db::one('SELECT * FROM patterns WHERE id = ?', [$patternId]);
    }

    public static function setCollab(int $patternId, int $userId, bool $enabled): array
    {
        self::ownPattern($patternId, $userId);
        Db::run('UPDATE patterns SET collab_enabled = ?, updated_at = ? WHERE id = ?', [$enabled ? 1 : 0, App::now(), $patternId]);
        if (!$enabled) {
            Db::run('DELETE FROM room_presence WHERE pattern_id = ? AND actor_key <> ?', [$patternId, 'u:' . $userId]);
        }
        Realtime::publish('pattern:' . $patternId, ['type' => 'meta', 'patternId' => $patternId, 'collab_enabled' => $enabled]);
        return Db::one('SELECT * FROM patterns WHERE id = ?', [$patternId]);
    }

    public static function delete(int $patternId, int $userId): array
    {
        $p = self::ownPattern($patternId, $userId);
        $pdo = Db::pdo();
        $pdo->beginTransaction();
        try {
            Db::run('DELETE FROM pattern_ops WHERE pattern_id = ?', [$patternId]);
            Db::run('DELETE FROM collab_messages WHERE pattern_id = ?', [$patternId]);
            Db::run('DELETE FROM pattern_likes WHERE pattern_id = ?', [$patternId]);
            Db::run('DELETE FROM room_controls WHERE pattern_id = ?', [$patternId]);
            Db::run('DELETE FROM room_presence WHERE pattern_id = ?', [$patternId]);
            Db::run('DELETE FROM room_notices WHERE pattern_id = ?', [$patternId]);
            Db::run('DELETE FROM patterns WHERE id = ?', [$patternId]);
            $pdo->commit();
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
        $cover = CoverService::coverPath($p);
        if (is_file($cover)) {
            @unlink($cover);
        }
        if (!empty($p['source_upload_id'])) {
            $upload = Db::one('SELECT * FROM uploads WHERE id = ? AND user_id = ?', [(int) $p['source_upload_id'], $userId]);
            if ($upload) {
                if (is_file($upload['path'])) {
                    @unlink($upload['path']);
                }
                Db::run('DELETE FROM uploads WHERE id = ?', [(int) $upload['id']]);
            }
        }
        return ['deleted' => true, 'id' => $patternId];
    }

    public static function duplicate(int $patternId, int $userId): array
    {
        $p = self::ownPattern($patternId, $userId);
        $cells = self::decodeCells((string) $p['cells']);
        $new = self::create($userId, [
            'title' => mb_substr($p['title'] . ' · 副本', 0, 60),
            'description' => $p['description'],
            'tags' => $p['tags'],
            'width' => (int) $p['width'],
            'height' => (int) $p['height'],
            'cells' => $cells,
        ]);
        return self::inheritCheatFlag($p, $new);
    }

    /** 副本 / 复刻沿用原图的「作弊补全」标记：复制一个作弊存档仍然是作弊存档 */
    private static function inheritCheatFlag(array $source, array $new): array
    {
        if ((int) ($source['auto_filled'] ?? 0) !== 1) {
            return $new;
        }
        $at = (int) ($source['auto_fill_at'] ?? 0) ?: App::now();
        Db::run('UPDATE patterns SET auto_filled = 1, auto_fill_at = ? WHERE id = ?', [$at, (int) $new['id']]);
        $new['auto_filled'] = 1;
        $new['auto_fill_at'] = $at;
        return $new;
    }

    public static function fork(int $sourceId, int $userId): array
    {
        $p = Db::one('SELECT * FROM patterns WHERE id = ?', [$sourceId]);
        if (!$p || $p['visibility'] !== 'public') {
            Http::fail('这幅图纸暂时没有公开，无法复刻', 404);
        }
        $cells = self::decodeCells((string) $p['cells']);
        $new = self::create($userId, [
            'title' => mb_substr($p['title'] . ' · 复刻', 0, 60),
            'description' => $p['description'],
            'tags' => $p['tags'],
            'width' => (int) $p['width'],
            'height' => (int) $p['height'],
            'cells' => $cells,
            'fork_of' => $sourceId,
        ]);
        Db::run('UPDATE patterns SET forks = forks + 1 WHERE id = ?', [$sourceId]);
        return self::inheritCheatFlag($p, $new);
    }

    public static function toggleLike(int $patternId, int $userId): array
    {
        $p = Db::one('SELECT * FROM patterns WHERE id = ?', [$patternId]);
        if (!$p || $p['visibility'] !== 'public') {
            Http::fail('这幅图纸暂时没有公开', 404);
        }
        $liked = Db::one('SELECT 1 FROM pattern_likes WHERE pattern_id = ? AND user_id = ?', [$patternId, $userId]);
        if ($liked) {
            Db::run('DELETE FROM pattern_likes WHERE pattern_id = ? AND user_id = ?', [$patternId, $userId]);
            $likes = max(0, (int) $p['likes'] - 1);
        } else {
            Db::run('INSERT OR IGNORE INTO pattern_likes (pattern_id, user_id, created_at) VALUES (?, ?, ?)', [$patternId, $userId, App::now()]);
            $likes = (int) $p['likes'] + 1;
        }
        Db::run('UPDATE patterns SET likes = ? WHERE id = ?', [$likes, $patternId]);
        return ['liked' => !$liked, 'likes' => $likes];
    }

    /* ---------------------------------------------------------------------
     * 列表
     * ------------------------------------------------------------------ */

    public static function listOwn(int $userId): array
    {
        $rows = Db::all('SELECT * FROM patterns WHERE user_id = ? ORDER BY updated_at DESC, id DESC', [$userId]);
        $owner = Auth::find($userId);
        $ownerInfo = $owner ? [
            'id' => (int) $owner['id'],
            'username' => $owner['username'],
            'display_name' => $owner['display_name'],
            'avatar_color' => $owner['avatar_color'],
            'avatar_emoji' => $owner['avatar_emoji'],
            'avatar_url' => Auth::avatarUrl($owner),
        ] : null;
        $live = self::livePresenceCounts(array_map(static fn(array $r): int => (int) $r['id'], $rows), $userId);
        $items = array_map(
            static fn(array $p): array => self::summary($p, true, $ownerInfo, null, $live[(int) $p['id']] ?? []),
            $rows
        );
        return ['items' => $items, 'storage' => self::storageInfo($userId)];
    }

    /**
     * 豆仓卡片轮询用的轻量实时状态（协作开关 / 冻结 / 暂离 / 在线人数）。
     */
    public static function liveStatus(int $userId): array
    {
        $rows = Db::all(
            'SELECT id, collab_enabled, collab_frozen, owner_away, owner_away_at FROM patterns WHERE user_id = ? ORDER BY updated_at DESC, id DESC',
            [$userId]
        );
        $live = self::livePresenceCounts(array_map(static fn(array $r): int => (int) $r['id'], $rows), $userId);
        $items = [];
        foreach ($rows as $r) {
            $id = (int) $r['id'];
            $items[] = [
                'id' => $id,
                'collab_enabled' => (int) $r['collab_enabled'] === 1,
                'collab_frozen' => (int) ($r['collab_frozen'] ?? 0) === 1,
                'owner_away' => (int) ($r['owner_away'] ?? 0) === 1,
                'owner_away_at' => (int) ($r['owner_away_at'] ?? 0),
                'live_total' => (int) ($live[$id]['live_total'] ?? 0),
                'live_others' => (int) ($live[$id]['live_others'] ?? 0),
            ];
        }
        return ['items' => $items, 'at' => App::now(), 'presence_ttl' => self::PRESENCE_TTL];
    }

    /**
     * 统计每张图纸当前在线人数（含主人自己 live_total；live_others 排除主人的 actor_key）。
     * @param int[] $patternIds
     * @return array<int,array{live_total:int,live_others:int}>
     */
    private static function livePresenceCounts(array $patternIds, int $ownerId): array
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', $patternIds))));
        if (!$ids) {
            return [];
        }
        $marks = implode(',', array_fill(0, count($ids), '?'));
        $ownerKey = 'u:' . $ownerId;
        $cutoff = App::now() - self::PRESENCE_TTL;
        try {
            $rows = Db::all(
                "SELECT pattern_id,
                        COUNT(DISTINCT actor_key) AS live_total,
                        COUNT(DISTINCT CASE WHEN actor_key <> ? THEN actor_key END) AS live_others
                 FROM room_presence
                 WHERE pattern_id IN ($marks) AND last_seen >= ? AND actor_key <> ''
                 GROUP BY pattern_id",
                array_merge([$ownerKey], $ids, [$cutoff])
            );
        } catch (\Throwable $e) {
            return [];
        }
        $map = [];
        foreach ($rows as $row) {
            $map[(int) $row['pattern_id']] = [
                'live_total' => (int) $row['live_total'],
                'live_others' => (int) $row['live_others'],
            ];
        }
        return $map;
    }

    public static function listPublic(array $options = [], ?int $userId = null): array
    {
        $where = ["p.visibility = 'public'", "u.status = 'active'"];
        $params = [':me' => $userId ?? 0];
        $onlyUser = (int) ($options['user_id'] ?? 0);
        if ($onlyUser > 0) {
            $where[] = 'p.user_id = :owner';
            $params[':owner'] = $onlyUser;
        }
        $tag = trim((string) ($options['tag'] ?? ''));
        if ($tag !== '' && $tag !== '全部') {
            $where[] = "(',' || p.tags || ',') LIKE :tag";
            $params[':tag'] = '%,' . $tag . ',%';
        }
        $q = trim((string) ($options['q'] ?? ''));
        if ($q !== '') {
            $where[] = '(p.title LIKE :q OR p.description LIKE :q OR p.tags LIKE :q OR u.display_name LIKE :q)';
            $params[':q'] = '%' . $q . '%';
        }
        $sort = ($options['sort'] ?? 'hot') === 'new' ? 'new' : 'hot';
        $order = $sort === 'new'
            ? 'p.published_at DESC, p.id DESC'
            : 'p.likes DESC, p.published_at DESC, p.id DESC';
        $limit = max(1, min(48, (int) ($options['limit'] ?? 24)));
        $offset = max(0, (int) ($options['offset'] ?? 0));
        $sql = 'SELECT p.*, u.display_name AS owner_name, u.username AS owner_username, u.avatar_color AS owner_color, u.avatar_emoji AS owner_emoji, u.avatar_image AS owner_avatar,
                       EXISTS(SELECT 1 FROM pattern_likes l WHERE l.pattern_id = p.id AND l.user_id = :me) AS liked
                FROM patterns p JOIN users u ON u.id = p.user_id
                WHERE ' . implode(' AND ', $where) . '
                ORDER BY ' . $order . '
                LIMIT ' . ($limit + 1) . ' OFFSET ' . $offset;
        $rows = Db::all($sql, $params);
        $hasMore = count($rows) > $limit;
        if ($hasMore) {
            array_pop($rows);
        }
        $items = [];
        foreach ($rows as $row) {
            $liked = (bool) $row['liked'];
            $ownerToken = (string) ($row['owner_avatar'] ?? '');
            $owner = [
                'id' => (int) $row['user_id'],
                'username' => $row['owner_username'],
                'display_name' => $row['owner_name'],
                'avatar_color' => $row['owner_color'],
                'avatar_emoji' => $row['owner_emoji'],
                'avatar_url' => preg_match('/^[a-f0-9]{16}$/', $ownerToken) ? '/media/avatar/' . (int) $row['user_id'] . '/' . $ownerToken . '.png' : null,
            ];
            $items[] = self::summary($row, false, $owner, $liked);
        }
        return ['items' => $items, 'has_more' => $hasMore, 'sort' => $sort];
    }

    public static function homeData(?int $userId = null): array
    {
        $featured = self::listPublic(['sort' => 'hot', 'limit' => 6], $userId)['items'];
        $stats = Db::one("SELECT COUNT(*) AS patterns, COALESCE(SUM(likes), 0) AS likes, COALESCE(SUM(forks), 0) AS forks, COALESCE(SUM(beads), 0) AS beads, COUNT(DISTINCT user_id) AS creators FROM patterns WHERE visibility = 'public'");
        return [
            'featured' => $featured,
            'stats' => [
                'patterns' => (int) ($stats['patterns'] ?? 0),
                'likes' => (int) ($stats['likes'] ?? 0),
                'forks' => (int) ($stats['forks'] ?? 0),
                'beads' => (int) ($stats['beads'] ?? 0),
                'creators' => (int) ($stats['creators'] ?? 0),
            ],
        ];
    }

    /* ---------------------------------------------------------------------
     * 增量操作：保存进度 & 实时同步的权威来源
     * ------------------------------------------------------------------ */

    public static function applyOps(int $patternId, array $input): array
    {
        $token = self::tokenFromRequest($input);
        $access = self::access($patternId, $token, self::roomTicketFromRequest($input));
        if (!$access['can_edit']) {
            Http::fail('只有画室成员可以修改图纸，先让主人发你邀请链接吧', 403, ['code' => 'readonly']);
        }
        $isOwner = $access['role'] === 'owner';
        $actorKeyNow = $isOwner
            ? 'u:' . (int) $access['user']['id']
            : RoomService::actorKey($access['user'] ?? null, Http::str($input['guest_id'] ?? ''));
        if (!$isOwner && RoomService::isBanned($patternId, $actorKeyNow)) {
            $ctrl = RoomService::controls($patternId, $actorKeyNow);
            Http::fail('你已被主人请出画室，暂时不能再编辑这张图纸', 403, ['code' => 'kicked', 'banned_until' => $ctrl['banned_until']]);
        }
        if ((int) ($access['pattern']['collab_frozen'] ?? 0) === 1 && !$isOwner) {
            Http::fail('主人暂时离开了画室，画室已冻结，等主人回来再继续编辑吧', 403, ['code' => 'frozen']);
        }
        RateLimiter::hit('ops:' . App::clientIp(), 600, 60, '保存改动太快了');
        $rawOps = $input['ops'] ?? null;
        if (!is_array($rawOps) || count($rawOps) === 0) {
            Http::fail('没有收到要保存的改动');
        }
        if (count($rawOps) > 6000) {
            Http::fail('这一批改动太多了，请分批保存');
        }
        $width = (int) $access['pattern']['width'];
        $height = (int) $access['pattern']['height'];
        $total = $width * $height;
        $final = [];
        foreach ($rawOps as $op) {
            if (!is_array($op) || count($op) < 2) {
                continue;
            }
            $i = (int) $op[0];
            $c = (int) $op[1];
            if ($i < 0 || $i >= $total) {
                Http::fail('图纸坐标越界了');
            }
            if ($c !== -1 && !Palette::validIndex($c)) {
                Http::fail('图纸里出现了不存在的色号');
            }
            $final[$i] = $c;
        }
        if (!$final) {
            Http::fail('没有有效的改动');
        }
        $ops = [];
        foreach ($final as $i => $c) {
            $ops[] = [$i, $c];
        }

        $opId = Http::str($input['op_id'] ?? '');
        if (!preg_match('/^[A-Za-z0-9_\-]{8,80}$/', $opId)) {
            $opId = App::randomToken(12);
        }
        $clientId = substr(preg_replace('/[^A-Za-z0-9_\-]/', '', Http::str($input['client_id'] ?? '')) ?: '', 0, 64);
        $role = $access['role'];
        if ($role === 'owner') {
            $actorName = $access['user']['display_name'];
            $actorColor = $access['user']['avatar_color'];
            $actorId = 'u:' . $access['user']['id'];
        } else {
            $actorName = self::cleanActorName(Http::str($input['actor_name'] ?? '拼豆搭子'));
            $actorColor = self::cleanColor(Http::str($input['actor_color'] ?? ''));
            $actorId = $actorKeyNow;
        }

        $pdo = Db::pdo();
        $pdo->exec('BEGIN IMMEDIATE');
        try {
            $dup = Db::one('SELECT id FROM pattern_ops WHERE pattern_id = ? AND op_id = ?', [$patternId, $opId]);
            $fresh = Db::one('SELECT * FROM patterns WHERE id = ?', [$patternId]);
            if ($dup) {
                $pdo->exec('COMMIT');
                return ['revision' => (int) $fresh['revision'], 'duplicate' => true, 'op_id' => $opId];
            }
            $cells = self::decodeCells((string) $fresh['cells']);
            foreach ($ops as [$i, $c]) {
                $cells[$i] = $c;
            }
            [$beads, $colors] = self::stats($cells);
            $newRevision = (int) $fresh['revision'] + 1;
            $now = App::now();
            $cellsJson = json_encode($cells, JSON_UNESCAPED_UNICODE);
            $opsJson = json_encode($ops, JSON_UNESCAPED_UNICODE);
            Db::run(
                'UPDATE patterns SET cells = ?, revision = ?, beads = ?, colors_count = ?, updated_at = ? WHERE id = ?',
                [$cellsJson, $newRevision, $beads, $colors, $now, $patternId]
            );
            Db::run(
                'INSERT INTO pattern_ops (pattern_id, revision, op_id, actor_id, actor_name, actor_color, client_id, ops_json, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [$patternId, $newRevision, $opId, $actorId, $actorName, $actorColor, $clientId, $opsJson, $now]
            );
            Db::run(
                'DELETE FROM pattern_ops WHERE pattern_id = ? AND id NOT IN (SELECT id FROM pattern_ops WHERE pattern_id = ? ORDER BY revision DESC LIMIT ' . self::OPS_KEEP . ')',
                [$patternId, $patternId]
            );
            $pdo->exec('COMMIT');
        } catch (\Throwable $e) {
            $pdo->exec('ROLLBACK');
            throw $e;
        }

        $updated = Db::one('SELECT * FROM patterns WHERE id = ?', [$patternId]);
        CoverService::generate($updated);
        Realtime::publish('pattern:' . $patternId, [
            'type' => 'op',
            'patternId' => $patternId,
            'revision' => $newRevision,
            'opId' => $opId,
            'clientId' => $clientId,
            'ops' => $ops,
            'actor' => ['name' => $actorName, 'color' => $actorColor, 'role' => $role],
            'beads' => $beads,
            'colors_count' => $colors,
            'updated_at' => $now,
        ]);

        return [
            'revision' => $newRevision,
            'op_id' => $opId,
            'beads' => $beads,
            'colors_count' => $colors,
            'updated_at' => $now,
        ];
    }

    /* ---------------------------------------------------------------------
     * 云拼豆填色进度：每格 1 bit 的位图（1=已填色/已拼成豆子，0=图纸引导层）
     * 与 cells 设计数据分开保存：封面、广场、导出仍以完整设计为准；
     * 写入是幂等的 set/clear 位操作，多人同时填色可安全合并。
     * ------------------------------------------------------------------ */

    /** 把 base64 位图解码成定长字节串（不足补 0） */
    private static function progressBytes(string $b64, int $total): string
    {
        $need = intdiv($total + 7, 8);
        $raw = $b64 === '' ? '' : base64_decode($b64, true);
        if (!is_string($raw)) {
            $raw = '';
        }
        if (strlen($raw) < $need) {
            $raw = str_pad($raw, $need, "\0");
        } elseif (strlen($raw) > $need) {
            $raw = substr($raw, 0, $need);
        }
        return $raw;
    }

    private static function setProgressBit(string &$bytes, int $index, bool $on): void
    {
        $bi = $index >> 3;
        $mask = 1 << ($index & 7);
        $v = ord($bytes[$bi]);
        $v = $on ? ($v | $mask) : ($v & ~$mask);
        $bytes[$bi] = chr($v);
    }

    /** 错色豆子覆盖表：JSON 对象 {格索引: 色号索引}；空串/非法内容都视为空 */
    private static function decodeBeadColors(string $json): array
    {
        $map = [];
        if ($json === '') {
            return $map;
        }
        $decoded = json_decode($json, true);
        if (is_array($decoded)) {
            foreach ($decoded as $k => $v) {
                $i = (int) $k;
                $c = (int) $v;
                if ($i >= 0 && $c >= 0) {
                    $map[$i] = $c;
                }
            }
        }
        return $map;
    }

    private static function encodeBeadColors(array $map): string
    {
        if (!$map) {
            return '';
        }
        ksort($map);
        $out = json_encode((object) $map, JSON_UNESCAPED_UNICODE);
        return is_string($out) ? $out : '';
    }

    private static function countProgressBits(string $bytes, int $total): int
    {
        $need = intdiv($total + 7, 8);
        $count = 0;
        $lastKeep = ($total & 7) === 0 ? 0xff : (1 << ($total & 7)) - 1;
        for ($b = 0; $b < $need; $b++) {
            $v = ord($bytes[$b]);
            if ($b === $need - 1) {
                $v &= $lastKeep;
            }
            while ($v) {
                $v &= $v - 1;
                $count++;
            }
        }
        return $count;
    }

    public static function applyProgress(int $patternId, array $input): array
    {
        $token = self::tokenFromRequest($input);
        $access = self::access($patternId, $token, self::roomTicketFromRequest($input));
        if (!$access['can_edit']) {
            Http::fail('只有画室成员可以修改图纸，先让主人发你邀请链接吧', 403, ['code' => 'readonly']);
        }
        $isOwner = $access['role'] === 'owner';
        $actorKeyNow = $isOwner
            ? 'u:' . (int) $access['user']['id']
            : RoomService::actorKey($access['user'] ?? null, Http::str($input['guest_id'] ?? ''));
        if (!$isOwner && RoomService::isBanned($patternId, $actorKeyNow)) {
            $ctrl = RoomService::controls($patternId, $actorKeyNow);
            Http::fail('你已被主人请出画室，暂时不能再编辑这张图纸', 403, ['code' => 'kicked', 'banned_until' => $ctrl['banned_until']]);
        }
        if ((int) ($access['pattern']['collab_frozen'] ?? 0) === 1 && !$isOwner) {
            Http::fail('主人暂时离开了画室，画室已冻结，等主人回来再继续编辑吧', 403, ['code' => 'frozen']);
        }
        RateLimiter::hit('ops:' . App::clientIp(), 600, 60, '保存改动太快了');

        $rawSet = $input['set'] ?? [];
        $rawClear = $input['clear'] ?? [];
        if (!is_array($rawSet)) {
            $rawSet = [];
        }
        if (!is_array($rawClear)) {
            $rawClear = [];
        }
        if (count($rawSet) + count($rawClear) > 6000) {
            Http::fail('这一批改动太多了，请分批保存');
        }
        $width = (int) $access['pattern']['width'];
        $height = (int) $access['pattern']['height'];
        $total = $width * $height;
        $marks = [];
        foreach ($rawSet as $i) {
            $i = (int) $i;
            if ($i >= 0 && $i < $total) {
                $marks[$i] = 1;
            }
        }
        foreach ($rawClear as $i) {
            $i = (int) $i;
            if ($i >= 0 && $i < $total) {
                $marks[$i] = 0;
            }
        }
        // 错色豆子覆盖：colors 里 {格索引: 色号}（-1 = 去掉覆盖，回到图纸设计色）
        $rawColors = $input['colors'] ?? [];
        if (!is_array($rawColors)) {
            $rawColors = [];
        }
        if (count($rawColors) > 6000) {
            Http::fail('这一批改动太多了，请分批保存');
        }
        $colorIn = [];
        foreach ($rawColors as $k => $v) {
            $i = (int) $k;
            if ($i < 0 || $i >= $total) {
                continue;
            }
            $c = (int) $v;
            if ($c < 0) {
                $colorIn[$i] = -1;
            } elseif (Palette::validIndex($c)) {
                $colorIn[$i] = $c;
            } else {
                Http::fail('填色里出现了不存在的色号');
            }
        }
        if (!$marks && !$colorIn) {
            Http::fail('没有收到要保存的填色进度');
        }
        $clientId = substr(preg_replace('/[^A-Za-z0-9_\-]/', '', Http::str($input['client_id'] ?? '')) ?: '', 0, 64);
        $role = $access['role'];
        if ($isOwner) {
            $actorName = (string) $access['user']['display_name'];
            $actorColor = (string) $access['user']['avatar_color'];
        } else {
            $actorName = self::cleanActorName(Http::str($input['actor_name'] ?? '拼豆搭子'));
            $actorColor = self::cleanColor(Http::str($input['actor_color'] ?? ''));
        }

        $pdo = Db::pdo();
        $pdo->exec('BEGIN IMMEDIATE');
        try {
            $fresh = Db::one('SELECT * FROM patterns WHERE id = ?', [$patternId]);
            if (!$fresh) {
                $pdo->exec('ROLLBACK');
                Http::fail('图纸不存在了', 404);
            }
            $bytes = self::progressBytes((string) ($fresh['progress'] ?? ''), $total);
            foreach ($marks as $i => $v) {
                self::setProgressBit($bytes, $i, $v === 1);
            }
            $overrides = self::decodeBeadColors((string) ($fresh['bead_colors'] ?? ''));
            foreach ($colorIn as $i => $c) {
                if ($c < 0) {
                    unset($overrides[$i]);
                } else {
                    $overrides[$i] = $c;
                }
            }
            // 取下豆子（clear）时一并清掉错色覆盖，图纸原本的设计色重新露出来
            foreach ($marks as $i => $v) {
                if ($v === 0) {
                    unset($overrides[$i]);
                }
            }
            $beadColors = self::encodeBeadColors($overrides);
            $progress = base64_encode($bytes);
            $progressRev = (int) ($fresh['progress_rev'] ?? 0) + 1;
            $now = App::now();
            Db::run(
                'UPDATE patterns SET progress = ?, bead_colors = ?, progress_rev = ?, updated_at = ? WHERE id = ?',
                [$progress, $beadColors, $progressRev, $now, $patternId]
            );
            $pdo->exec('COMMIT');
        } catch (\Throwable $e) {
            $pdo->exec('ROLLBACK');
            throw $e;
        }

        $placed = self::countProgressBits($bytes, $total);
        $setList = [];
        $clearList = [];
        foreach ($marks as $i => $v) {
            if ($v === 1) {
                $setList[] = $i;
            } else {
                $clearList[] = $i;
            }
        }
        Realtime::publish('pattern:' . $patternId, [
            'type' => 'progress',
            'patternId' => $patternId,
            'progress' => $progress,
            'progress_rev' => $progressRev,
            'placed' => $placed,
            'bead_colors' => $beadColors,
            'colors' => $colorIn,
            'set' => $setList,
            'clear' => $clearList,
            'clientId' => $clientId,
            'actor' => ['name' => $actorName, 'color' => $actorColor, 'role' => $role],
            'updated_at' => $now,
        ]);

        return [
            'progress' => $progress,
            'progress_rev' => $progressRev,
            'placed' => $placed,
            'bead_colors' => $beadColors,
            'colors' => $colorIn,
            'set' => $setList,
            'clear' => $clearList,
            'updated_at' => $now,
        ];
    }

    /* ---------------------------------------------------------------------
     * 一键填满（作弊补全）：把所有空格子一次性补上颜色
     * 像 Minecraft 开了作弊的存档：使用后 patterns.auto_filled 永久为 1，
     * 「纯手工成就」随之锁定（不可恢复）。填满结果照常写入 ops 历史与实时广播，
     * 因此之后仍可撤销 / 修改，但标记不会消失。
     * ------------------------------------------------------------------ */

    public static function autoFill(int $patternId, array $input): array
    {
        $access = self::access($patternId, self::tokenFromRequest($input), self::roomTicketFromRequest($input));
        if (!$access['can_edit']) {
            Http::fail('只有画室成员可以修改图纸，先让主人发你邀请链接吧', 403, ['code' => 'readonly']);
        }
        $isOwner = $access['role'] === 'owner';
        $actorKeyNow = $isOwner
            ? 'u:' . (int) $access['user']['id']
            : RoomService::actorKey($access['user'] ?? null, Http::str($input['guest_id'] ?? ''));
        if (!$isOwner && RoomService::isBanned($patternId, $actorKeyNow)) {
            $ctrl = RoomService::controls($patternId, $actorKeyNow);
            Http::fail('你已被主人请出画室，暂时不能再编辑这张图纸', 403, ['code' => 'kicked', 'banned_until' => $ctrl['banned_until']]);
        }
        if ((int) ($access['pattern']['collab_frozen'] ?? 0) === 1 && !$isOwner) {
            Http::fail('主人暂时离开了画室，画室已冻结，等主人回来再继续编辑吧', 403, ['code' => 'frozen']);
        }
        RateLimiter::hit('ops:' . App::clientIp(), 600, 60, '保存改动太快了');

        $mode = Http::str($input['mode'] ?? 'color') === 'nearest' ? 'nearest' : 'color';
        $color = Http::int($input['color'] ?? -1);
        if ($mode === 'color' && !Palette::validIndex($color)) {
            Http::fail('先选一个要用来填满的豆子颜色');
        }
        $clientId = substr(preg_replace('/[^A-Za-z0-9_\-]/', '', Http::str($input['client_id'] ?? '')) ?: '', 0, 64);
        if ($isOwner) {
            $actorName = (string) $access['user']['display_name'];
            $actorColor = (string) $access['user']['avatar_color'];
            $actorId = 'u:' . (int) $access['user']['id'];
        } else {
            $actorName = self::cleanActorName(Http::str($input['actor_name'] ?? '拼豆搭子'));
            $actorColor = self::cleanColor(Http::str($input['actor_color'] ?? ''));
            $actorId = $actorKeyNow;
        }

        $pdo = Db::pdo();
        $pdo->exec('BEGIN IMMEDIATE');
        try {
            $fresh = Db::one('SELECT * FROM patterns WHERE id = ?', [$patternId]);
            if (!$fresh) {
                $pdo->exec('ROLLBACK');
                Http::fail('图纸不存在了', 404);
            }
            $width = (int) $fresh['width'];
            $height = (int) $fresh['height'];
            $total = $width * $height;
            $cells = array_values(self::decodeCells((string) $fresh['cells']));
            if (count($cells) < $total) {
                $cells = array_pad($cells, $total, -1);
            }
            $blanks = [];
            for ($i = 0; $i < $total; $i++) {
                if ((int) ($cells[$i] ?? -1) < 0) {
                    $blanks[] = $i;
                }
            }
            if (!$blanks) {
                $pdo->exec('ROLLBACK');
                Http::fail('图纸已经填满了，没有空格子需要补全', 422, ['code' => 'already_full']);
            }
            $filledCount = 0;
            if ($mode === 'color') {
                foreach ($blanks as $i) {
                    $cells[$i] = $color;
                }
                $filledCount = count($blanks);
            } else {
                // 智能补全：多源 BFS，按离每格最近的豆子颜色向外扩散
                $queue = [];
                for ($i = 0; $i < $total; $i++) {
                    if ((int) $cells[$i] >= 0) {
                        $queue[] = $i;
                    }
                }
                $head = 0;
                while ($head < count($queue)) {
                    $i = $queue[$head++];
                    $c = (int) $cells[$i];
                    if ($c < 0) {
                        continue;
                    }
                    $x = $i % $width;
                    $y = intdiv($i, $width);
                    $neighbors = [];
                    if ($x > 0) {
                        $neighbors[] = $i - 1;
                    }
                    if ($x < $width - 1) {
                        $neighbors[] = $i + 1;
                    }
                    if ($y > 0) {
                        $neighbors[] = $i - $width;
                    }
                    if ($y < $height - 1) {
                        $neighbors[] = $i + $width;
                    }
                    foreach ($neighbors as $n) {
                        if ((int) $cells[$n] < 0) {
                            $cells[$n] = $c;
                            $queue[] = $n;
                            $filledCount++;
                        }
                    }
                }
                if ($filledCount === 0) {
                    $pdo->exec('ROLLBACK');
                    Http::fail('图纸还是全空的，先画几颗豆子，或改用「统一颜色填满」', 422, ['code' => 'empty_canvas']);
                }
            }

            [$beads, $colors] = self::stats($cells);
            $newRevision = (int) $fresh['revision'] + 1;
            $now = App::now();
            $wasAutoFilled = (int) ($fresh['auto_filled'] ?? 0) === 1;
            $opId = App::randomToken(12);
            $cellsJson = json_encode($cells, JSON_UNESCAPED_UNICODE);
            $ops = [];
            foreach ($blanks as $i) {
                if ((int) $cells[$i] >= 0) {
                    $ops[] = [$i, (int) $cells[$i]];
                }
            }
            $opsJson = json_encode($ops, JSON_UNESCAPED_UNICODE);
            // 补全出来的格子直接算作已填色/已拼，画布上不再显示半透明引导层与色号
            $bytes = self::progressBytes((string) ($fresh['progress'] ?? ''), $total);
            foreach ($ops as $op) {
                self::setProgressBit($bytes, (int) $op[0], true);
            }
            $progress = base64_encode($bytes);
            // 补全出来的格子改的是图纸设计色，之前压在上面的错色豆子覆盖一并清掉
            $overrides = self::decodeBeadColors((string) ($fresh['bead_colors'] ?? ''));
            foreach ($ops as $op) {
                unset($overrides[(int) $op[0]]);
            }
            $beadColors = self::encodeBeadColors($overrides);
            $progressRev = (int) ($fresh['progress_rev'] ?? 0) + 1;
            Db::run(
                'UPDATE patterns SET cells = ?, revision = ?, beads = ?, colors_count = ?, auto_filled = 1,
                    auto_fill_at = CASE WHEN auto_filled = 1 THEN auto_fill_at ELSE ? END,
                    progress = ?, bead_colors = ?, progress_rev = ?, updated_at = ? WHERE id = ?',
                [$cellsJson, $newRevision, $beads, $colors, $now, $progress, $beadColors, $progressRev, $now, $patternId]
            );
            Db::run(
                'INSERT INTO pattern_ops (pattern_id, revision, op_id, actor_id, actor_name, actor_color, client_id, ops_json, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [$patternId, $newRevision, $opId, $actorId, $actorName, $actorColor, $clientId, $opsJson, $now]
            );
            Db::run(
                'DELETE FROM pattern_ops WHERE pattern_id = ? AND id NOT IN (SELECT id FROM pattern_ops WHERE pattern_id = ? ORDER BY revision DESC LIMIT ' . self::OPS_KEEP . ')',
                [$patternId, $patternId]
            );
            $pdo->exec('COMMIT');
        } catch (\Throwable $e) {
            $pdo->exec('ROLLBACK');
            throw $e;
        }

        $updated = Db::one('SELECT * FROM patterns WHERE id = ?', [$patternId]);
        CoverService::generate($updated);
        if (!$wasAutoFilled) {
            self::pushSystemMessage(
                $patternId,
                $actorName . ' 用「一键填满」补全了 ' . $filledCount . ' 格，这张图纸被标记为作弊补全（纯手工成就已锁定）'
            );
        }
        Realtime::publish('pattern:' . $patternId, [
            'type' => 'reset',
            'patternId' => $patternId,
            'revision' => $newRevision,
            'cells' => array_values($cells),
            'progress' => $progress,
            'progress_rev' => $progressRev,
            'progress_placed' => self::countProgressBits($bytes, $total),
            'bead_colors' => $beadColors,
            'clientId' => $clientId,
            'auto_filled' => true,
            'auto_fill_at' => (int) $updated['auto_fill_at'],
            'filled' => $filledCount,
            'beads' => $beads,
            'colors_count' => $colors,
            'updated_at' => $now,
            'actor' => ['name' => $actorName, 'color' => $actorColor, 'role' => $isOwner ? 'owner' : 'guest'],
        ]);

        return [
            'filled' => $filledCount,
            'mode' => $mode,
            'color' => $mode === 'color' ? $color : null,
            'revision' => $newRevision,
            'beads' => $beads,
            'colors_count' => $colors,
            'auto_filled' => true,
            'auto_fill_at' => (int) $updated['auto_fill_at'],
            'progress' => $progress,
            'progress_rev' => $progressRev,
            'bead_colors' => $beadColors,
            'updated_at' => $now,
            'cells' => array_values($cells),
        ];
    }

    public static function getOps(int $patternId, int $after, ?string $token = null, ?string $roomTicket = null, int $afterProgress = -1): array
    {
        $access = self::access($patternId, $token, $roomTicket);
        $p = $access['pattern'];
        $current = (int) $p['revision'];
        $progressRev = (int) ($p['progress_rev'] ?? 0);
        $flag = ['auto_filled' => (int) ($p['auto_filled'] ?? 0) === 1, 'auto_fill_at' => (int) ($p['auto_fill_at'] ?? 0)];
        // 填色进度只携带给进度落后的客户端，避免每次轮询都重复传输整幅位图
        $progress = ['progress_rev' => $progressRev];
        if ($after <= 0 || $afterProgress !== $progressRev) {
            $progress['progress'] = (string) ($p['progress'] ?? '');
            $progress['bead_colors'] = (string) ($p['bead_colors'] ?? '');
            $progress['progress_rev'] = $progressRev;
        }
        if ($after <= 0) {
            return ['revision' => $current, 'reset' => true, 'cells' => self::decodeCells((string) $p['cells']), 'ops' => []] + $flag + $progress;
        }
        if ($after >= $current) {
            return ['revision' => $current, 'reset' => false, 'ops' => []] + $flag + $progress;
        }
        $rows = Db::all('SELECT revision, op_id, client_id, ops_json, actor_name, actor_color FROM pattern_ops WHERE pattern_id = ? AND revision > ? ORDER BY revision ASC LIMIT 500', [$patternId, $after]);
        if (!$rows || (int) $rows[0]['revision'] !== $after + 1) {
            return ['revision' => $current, 'reset' => true, 'cells' => self::decodeCells((string) $p['cells']), 'ops' => []] + $flag + $progress;
        }
        $ops = [];
        foreach ($rows as $row) {
            $decoded = json_decode((string) $row['ops_json'], true);
            $ops[] = [
                'revision' => (int) $row['revision'],
                'opId' => $row['op_id'],
                'clientId' => $row['client_id'],
                'ops' => is_array($decoded) ? $decoded : [],
                'actor' => ['name' => $row['actor_name'], 'color' => $row['actor_color']],
            ];
        }
        return ['revision' => $current, 'reset' => false, 'ops' => $ops] + $flag + $progress;
    }

    /* ---------------------------------------------------------------------
     * 聊天
     * ------------------------------------------------------------------ */

    public static function formatMessage(array $m): array
    {
        return [
            'id' => (int) $m['id'],
            'user_id' => $m['user_id'] !== null ? (int) $m['user_id'] : null,
            'sender_name' => $m['sender_name'],
            'sender_color' => $m['sender_color'],
            'sender_avatar' => (string) ($m['sender_avatar'] ?? ''),
            'body' => $m['body'],
            'kind' => $m['kind'],
            'client_id' => $m['client_id'],
            'created_at' => (int) $m['created_at'],
        ];
    }

    public static function messages(int $patternId, int $after, ?string $token = null, ?string $roomTicket = null): array
    {
        self::access($patternId, $token, $roomTicket);
        if ($after > 0) {
            $rows = Db::all('SELECT * FROM collab_messages WHERE pattern_id = ? AND id > ? ORDER BY id ASC LIMIT 100', [$patternId, $after]);
        } else {
            $rows = Db::all('SELECT * FROM collab_messages WHERE pattern_id = ? ORDER BY id DESC LIMIT 80', [$patternId]);
            $rows = array_reverse($rows);
        }
        return [
            'messages' => array_map([self::class, 'formatMessage'], $rows),
            'notice' => self::latestNotice($patternId),
        ];
    }

    public static function addMessage(int $patternId, array $input): array
    {
        $token = self::tokenFromRequest($input);
        $access = self::access($patternId, $token, self::roomTicketFromRequest($input));
        if (!$access['can_edit']) {
            Http::fail('只有画室成员可以发消息', 403, ['code' => 'readonly']);
        }
        $rlKey = $access['user'] ? 'chat:u' . (int) $access['user']['id'] : 'chat:ip' . App::clientIp();
        RateLimiter::hit($rlKey, 45, 60, '发言速度有点快');
        $actorKey = RoomService::actorKey($access['user'] ?? null, Http::str($input['guest_id'] ?? ''));
        if (RoomService::isBanned($patternId, $actorKey)) {
            Http::fail('你已被主人请出画室，暂时不能在这里发言', 403, ['code' => 'banned']);
        }
        if ($access['role'] !== 'owner' && RoomService::isMuted($patternId, $actorKey)) {
            Http::fail('你已被主人禁言，暂时不能在画室里发言', 403, ['code' => 'muted']);
        }
        $body = trim(preg_replace('/\s+/u', ' ', strip_tags(Http::str($input['body'] ?? ''))) ?? '');
        $body = mb_substr($body, 0, 300);
        if ($body === '') {
            Http::fail('消息不能是空的');
        }
        $clientId = substr(preg_replace('/[^A-Za-z0-9_\-]/', '', Http::str($input['client_id'] ?? '')) ?: '', 0, 64);
        if ($access['role'] === 'owner') {
            $name = $access['user']['display_name'];
            $color = $access['user']['avatar_color'];
            $userId = (int) $access['user']['id'];
            $avatar = (string) (Auth::avatarUrl($access['user']) ?? '');
        } else {
            $name = self::cleanActorName(Http::str($input['actor_name'] ?? '拼豆搭子'));
            $color = self::cleanColor(Http::str($input['actor_color'] ?? ''));
            $userId = null;
            $avatar = self::cleanAvatar(Http::str($input['actor_avatar'] ?? ''));
        }
        $now = App::now();
        Db::run(
            'INSERT INTO collab_messages (pattern_id, user_id, sender_name, sender_color, sender_avatar, body, kind, client_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [$patternId, $userId, $name, $color, $avatar, $body, 'user', $clientId, $now]
        );
        $id = Db::lastId();
        Db::run(
            'DELETE FROM collab_messages WHERE pattern_id = ? AND id NOT IN (SELECT id FROM collab_messages WHERE pattern_id = ? ORDER BY id DESC LIMIT ' . self::MESSAGES_KEEP . ')',
            [$patternId, $patternId]
        );
        $message = self::formatMessage(Db::one('SELECT * FROM collab_messages WHERE id = ?', [$id]));
        Realtime::publish('pattern:' . $patternId, ['type' => 'chat', 'patternId' => $patternId, 'message' => $message]);
        return $message;
    }

    private static function cleanAvatar(string $avatar): string
    {
        $avatar = trim($avatar);
        return preg_match('#^/media/avatar/\d+/[a-f0-9]{16}\.png$#', $avatar) ? $avatar : '';
    }

    /* ---------------------------------------------------------------------
     * 画室在线心跳（供豆仓「正在多人协作」状态使用）
     * ------------------------------------------------------------------ */

    private static function presenceClientId(array $input): string
    {
        return substr(preg_replace('/[^A-Za-z0-9_\-]/', '', Http::str($input['client_id'] ?? '')) ?: '', 0, 64);
    }

    /**
     * 进入画室 / 停留期间的上报：记录该设备在线，35 秒未上报自动视为离开。
     * 被请出的成员不再计入在线人数。
     */
    public static function heartbeatPresence(int $patternId, array $input): array
    {
        $token = self::tokenFromRequest($input);
        $access = self::access($patternId, $token, self::roomTicketFromRequest($input));
        if (!$access['can_edit']) {
            Http::fail('只有画室成员才会被计入在线协作', 403, ['code' => 'readonly']);
        }
        $clientId = self::presenceClientId($input);
        if ($clientId === '') {
            Http::fail('缺少设备标识');
        }
        $actorKey = RoomService::actorKey($access['user'] ?? null, Http::str($input['guest_id'] ?? ''));
        if (RoomService::isBanned($patternId, $actorKey)) {
            Http::fail('你已被主人请出画室，暂不计入在线成员', 403, ['code' => 'kicked']);
        }
        $now = App::now();
        $userId = $access['user'] ? (int) $access['user']['id'] : null;
        Db::run(
            'INSERT INTO room_presence (pattern_id, client_id, actor_key, user_id, last_seen) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(pattern_id, client_id) DO UPDATE SET actor_key = excluded.actor_key, user_id = excluded.user_id, last_seen = excluded.last_seen',
            [$patternId, $clientId, $actorKey, $userId, $now]
        );
        if (random_int(1, 30) === 1) {
            Db::run('DELETE FROM room_presence WHERE last_seen < ?', [$now - 600]);
        }
        return ['ok' => true, 'tracked' => true, 'ttl' => self::PRESENCE_TTL, 'at' => $now];
    }

    /**
     * 主动离开画室（页面切换 / 关闭）时立刻清除在线记录。
     */
    public static function leavePresence(int $patternId, array $input): array
    {
        $token = self::tokenFromRequest($input);
        self::access($patternId, $token, self::roomTicketFromRequest($input));
        $clientId = self::presenceClientId($input);
        if ($clientId !== '') {
            Db::run('DELETE FROM room_presence WHERE pattern_id = ? AND client_id = ?', [$patternId, $clientId]);
        }
        return ['ok' => true];
    }

    /* ---------------------------------------------------------------------
     * 实时协作票据
     * ------------------------------------------------------------------ */

    public static function realtimeTicket(int $patternId, array $input): array
    {
        $token = self::tokenFromRequest($input);
        $access = self::access($patternId, $token, self::roomTicketFromRequest($input));
        if (!$access['can_edit']) {
            Http::fail('这幅图纸目前是只读状态，开启协作并拿到邀请链接后才能一起拼', 403, ['code' => 'readonly']);
        }
        $p = $access['pattern'];
        $desired = preg_replace('/[^A-Za-z0-9_\-]/', '', Http::str($input['client_id'] ?? '')) ?: '';
        $clientId = strlen($desired) >= 6 ? substr($desired, 0, 64) : App::randomToken(6);
        if ($access['role'] === 'owner') {
            $role = 'owner';
            $name = $access['user']['display_name'];
            $color = $access['user']['avatar_color'];
            $uid = (int) $access['user']['id'];
            $gid = '';
            $userId = (int) $access['user']['id'];
            $avatar = (string) (Auth::avatarUrl($access['user']) ?? '');
            $actorKey = 'u:' . $userId;
        } else {
            $role = 'guest';
            $name = self::cleanActorName(Http::str($input['guest_name'] ?? '拼豆搭子'));
            $gid = preg_replace('/[^A-Za-z0-9_\-]/', '', Http::str($input['guest_id'] ?? '')) ?: App::randomToken(8);
            $gid = substr($gid, 0, 48);
            $userId = $access['user'] ? (int) $access['user']['id'] : null;
            $actorKey = RoomService::actorKey($access['user'] ?? null, Http::str($input['guest_id'] ?? ''));
            $info = RoomService::controls($patternId, $actorKey);
            if (RoomService::isBanned($patternId, $actorKey)) {
                $until = $info['banned_until'];
                Http::fail(
                    '你已被主人请出这间画室，暂时无法再次进入',
                    403,
                    ['code' => 'kicked', 'banned_until' => $until, 'permanent' => $until < 0, 'reason' => self::roomBanReason($patternId, $actorKey)]
                );
            }
            if ($access['user']) {
                $name = self::cleanActorName((string) $access['user']['display_name']);
                $color = self::cleanColor((string) $access['user']['avatar_color']);
                $avatar = (string) (Auth::avatarUrl($access['user']) ?? '');
            } else {
                $colors = ['#8FA36B', '#D8786B', '#7C9DB1', '#C99A4E', '#B184B0', '#D58FA4', '#6FA39A', '#C97C5D'];
                $color = $colors[abs(crc32($gid . '|' . $patternId)) % count($colors)];
                $avatar = self::cleanAvatar(Http::str($input['actor_avatar'] ?? ''));
            }
            $uid = null;
        }
        $payload = [
            'pid' => $patternId,
            'uid' => $userId,
            'gid' => $gid,
            'name' => $name,
            'color' => $color,
            'avatar' => $avatar,
            'actor_key' => $actorKey,
            'role' => $role,
            'client_id' => $clientId,
            'exp' => App::now() + (int) App::config('ws_ticket_ttl'),
        ];
        $encoded = self::b64urlEncode(json_encode($payload, JSON_UNESCAPED_UNICODE));
        $signature = hash_hmac('sha256', $encoded, App::secret());
        return [
            'ticket' => $encoded . '.' . $signature,
            'ws_url' => App::wsUrl(),
            'client_id' => $clientId,
            'name' => $name,
            'color' => $color,
            'avatar' => $avatar,
            'actor_key' => $actorKey,
            'role' => $role,
            'guest_id' => $gid,
            'pattern_id' => $patternId,
        ];
    }

    public static function verifyTicket(string $ticket): ?array
    {
        $parts = explode('.', $ticket);
        if (count($parts) !== 2) {
            return null;
        }
        [$encoded, $signature] = $parts;
        $expected = hash_hmac('sha256', $encoded, App::secret());
        if (!hash_equals($expected, $signature)) {
            return null;
        }
        $decoded = self::b64urlDecode($encoded);
        $payload = json_decode($decoded, true);
        if (!is_array($payload) || (int) ($payload['exp'] ?? 0) < App::now()) {
            return null;
        }
        return $payload;
    }

    /* ---------------------------------------------------------------------
     * 工具方法
     * ------------------------------------------------------------------ */

    public static function decodeCells(string $json): array
    {
        $cells = json_decode($json, true);
        if (!is_array($cells)) {
            return [];
        }
        return array_map('intval', $cells);
    }

    public static function stats(array $cells): array
    {
        $beads = 0;
        $colors = [];
        foreach ($cells as $c) {
            if ($c >= 0) {
                $beads++;
                $colors[$c] = true;
            }
        }
        return [$beads, count($colors)];
    }

    public static function storageUsed(int $userId): int
    {
        $bytes = 0;
        // 新目录 {用户名}_{id}_{时间} 与可能残留的旧数字目录都统计在内
        $user = Db::one('SELECT id, username, created_at FROM users WHERE id = ?', [$userId]);
        $dirs = $user ? App::userDirCandidates($user) : [App::userDirPath($userId)];
        foreach ($dirs as $dir) {
            if (!is_dir($dir)) {
                continue;
            }
            try {
                $it = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($dir, \FilesystemIterator::SKIP_DOTS));
                foreach ($it as $file) {
                    if ($file->isFile()) {
                        $bytes += $file->getSize();
                    }
                }
            } catch (\Throwable $e) {
                // 忽略读取单个文件失败
            }
        }
        $row = Db::one('SELECT COALESCE(SUM(LENGTH(CAST(cells AS BLOB)) + LENGTH(title) + LENGTH(description)), 0) AS s FROM patterns WHERE user_id = ?', [$userId]);
        $bytes += (int) ($row['s'] ?? 0);
        return $bytes;
    }

    public static function storageInfo(int $userId): array
    {
        $user = Auth::find($userId);
        $quota = (int) ($user['quota_bytes'] ?? App::config('quota_bytes'));
        $used = self::storageUsed($userId);
        return [
            'used' => $used,
            'quota' => $quota,
            'percent' => $quota > 0 ? min(100, round($used / $quota * 100, 1)) : 0,
        ];
    }

    public static function assertQuota(int $userId, int $extraBytes): void
    {
        $user = Auth::find($userId);
        $quota = (int) ($user['quota_bytes'] ?? App::config('quota_bytes'));
        $used = self::storageUsed($userId);
        if ($used + $extraBytes > $quota) {
            Http::fail('你的豆仓空间不够啦，删掉一些旧图纸再来试试', 413, [
                'code' => 'quota_exceeded',
                'used' => $used,
                'quota' => $quota,
            ]);
        }
    }

    private static function ownPattern(int $patternId, int $userId): array
    {
        $p = Db::one('SELECT * FROM patterns WHERE id = ?', [$patternId]);
        if (!$p) {
            Http::fail('这幅图纸不见了', 404);
        }
        if ((int) $p['user_id'] !== $userId) {
            Http::fail('只有图纸的主人可以做这个操作', 403);
        }
        return $p;
    }

    private static function validateCells(mixed $cells, int $width, int $height): array
    {
        if (!is_array($cells)) {
            Http::fail('图纸数据格式不对');
        }
        $cells = array_values($cells);
        if (count($cells) !== $width * $height) {
            Http::fail('图纸格子数量与尺寸对不上');
        }
        $out = [];
        foreach ($cells as $c) {
            if (!is_int($c) && !(is_string($c) && preg_match('/^-?\d+$/', $c))) {
                Http::fail('图纸里出现了无法识别的格子');
            }
            $n = (int) $c;
            if ($n < -1 || $n >= Palette::count()) {
                Http::fail('图纸里出现了不存在的色号');
            }
            $out[] = $n;
        }
        return $out;
    }

    private static function cleanTitle(string $title, string $fallback = '未命名图纸'): string
    {
        $title = trim(preg_replace('/\s+/u', ' ', strip_tags($title)) ?? '');
        if ($title === '') {
            $title = $fallback;
        }
        return mb_substr($title, 0, 60);
    }

    private static function cleanDescription(string $description): string
    {
        $description = trim(strip_tags($description));
        return mb_substr($description, 0, 300);
    }

    public static function normalizeTags(mixed $tags): string
    {
        if (is_string($tags)) {
            $tags = preg_split('/[,，、#\s]+/u', $tags) ?: [];
        }
        if (!is_array($tags)) {
            return '';
        }
        $clean = [];
        foreach ($tags as $tag) {
            $tag = trim(str_replace('#', '', strip_tags((string) $tag)));
            if ($tag === '') {
                continue;
            }
            $tag = mb_substr($tag, 0, 10);
            if (!in_array($tag, $clean, true)) {
                $clean[] = $tag;
            }
            if (count($clean) >= 5) {
                break;
            }
        }
        return implode(',', $clean);
    }

    private static function tagsToArray(string $tags): array
    {
        return array_values(array_filter(array_map('trim', explode(',', $tags)), static fn($t) => $t !== ''));
    }

    private static function cleanActorName(string $name): string
    {
        $name = trim(preg_replace('/\s+/u', ' ', strip_tags($name)) ?? '');
        if ($name === '') {
            $name = '拼豆搭子';
        }
        return mb_substr($name, 0, 16);
    }

    private static function cleanColor(string $color): string
    {
        $color = strtoupper(trim($color));
        return preg_match('/^#[0-9A-F]{6}$/', $color) ? $color : '#8FA36B';
    }

    private static function b64urlEncode(string $data): string
    {
        return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
    }

    private static function b64urlDecode(string $data): string
    {
        $pad = strlen($data) % 4;
        if ($pad > 0) {
            $data .= str_repeat('=', 4 - $pad);
        }
        return (string) base64_decode(strtr($data, '-_', '+/'));
    }
}
