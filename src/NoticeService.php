<?php
declare(strict_types=1);

namespace Pindou;

/**
 * 站点公告：管理员后台「发布管理」维护，前台顶栏展示启用中的公告。
 * 与 settings.announcement（早期单条公告）兼容并存：有启用公告时前台优先展示公告列表。
 */
final class NoticeService
{
    public const TONES = ['info', 'good', 'warn', 'urgent'];

    public static function normalizeTone(mixed $tone): string
    {
        $t = strtolower(trim((string) $tone));
        return in_array($t, self::TONES, true) ? $t : 'info';
    }

    /** 前台可见：启用中的公告，置顶优先、新发布优先，最多 5 条 */
    public static function publicList(): array
    {
        try {
            $rows = Db::all('SELECT id, title, body, tone, pinned, created_at, updated_at FROM announcements WHERE active = 1 ORDER BY pinned DESC, id DESC LIMIT 5');
        } catch (\Throwable $e) {
            return [];
        }
        return array_map(static fn(array $r): array => [
            'id' => (int) $r['id'],
            'title' => (string) $r['title'],
            'body' => (string) $r['body'],
            'tone' => self::normalizeTone($r['tone']),
            'pinned' => (int) $r['pinned'] === 1,
            'created_at' => (int) $r['created_at'],
            'updated_at' => (int) $r['updated_at'],
        ], $rows);
    }

    /** 后台列表：全部公告 + 简单统计 */
    public static function adminList(): array
    {
        $rows = Db::all('SELECT a.*, u.display_name AS author_name FROM announcements a LEFT JOIN users u ON u.id = a.created_by ORDER BY a.pinned DESC, a.id DESC LIMIT 100');
        $items = [];
        $active = 0;
        foreach ($rows as $r) {
            $isActive = (int) $r['active'] === 1;
            if ($isActive) {
                $active++;
            }
            $items[] = [
                'id' => (int) $r['id'],
                'title' => (string) $r['title'],
                'body' => (string) $r['body'],
                'tone' => self::normalizeTone($r['tone']),
                'pinned' => (int) $r['pinned'] === 1,
                'active' => $isActive,
                'author_name' => (string) ($r['author_name'] ?? ''),
                'created_at' => (int) $r['created_at'],
                'updated_at' => (int) $r['updated_at'],
            ];
        }
        return ['items' => $items, 'total' => count($items), 'active' => $active];
    }

    private static function clean(array $input, bool $partial = false): array
    {
        $out = [];
        if (!$partial || array_key_exists('title', $input)) {
            $title = trim(preg_replace('/\s+/u', ' ', strip_tags(Http::str($input['title'] ?? ''))) ?? '');
            if ($title === '' || mb_strlen($title) > 40) {
                Http::fail('公告标题需要 1–40 个字', 422);
            }
            $out['title'] = $title;
        }
        if (!$partial || array_key_exists('body', $input)) {
            $raw = str_replace(["\r\n", "\r"], "\n", Http::str($input['body'] ?? ''));
            $body = trim(strip_tags($raw));
            if ($body === '' || mb_strlen($body) > 300) {
                Http::fail('公告内容需要 1–300 个字', 422);
            }
            $out['body'] = $body;
        }
        if (!$partial || array_key_exists('tone', $input)) {
            $out['tone'] = self::normalizeTone($input['tone'] ?? 'info');
        }
        if (array_key_exists('pinned', $input)) {
            $out['pinned'] = (!empty($input['pinned']) && $input['pinned'] !== '0') ? 1 : 0;
        } elseif (!$partial) {
            $out['pinned'] = 0;
        }
        if (array_key_exists('active', $input)) {
            $out['active'] = (!empty($input['active']) && $input['active'] !== '0') ? 1 : 0;
        } elseif (!$partial) {
            $out['active'] = 1;
        }
        return $out;
    }

    public static function create(array $input, int $adminId): array
    {
        $data = self::clean($input);
        $now = App::now();
        Db::run(
            'INSERT INTO announcements (title, body, tone, pinned, active, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [$data['title'], $data['body'], $data['tone'], $data['pinned'], $data['active'], $adminId, $now, $now]
        );
        $id = Db::lastId();
        Audit::log('admin.notice.create', 'announcement', $id, '发布公告《' . mb_substr($data['title'], 0, 20) . '》' . ($data['active'] ? '' : '（暂未启用）'));
        return self::one($id);
    }

    public static function update(int $id, array $input): array
    {
        $row = Db::one('SELECT * FROM announcements WHERE id = ?', [$id]);
        if (!$row) {
            Http::fail('这条公告不存在，可能已被删除', 404);
        }
        $data = self::clean($input, true);
        if (!$data) {
            return self::one($id);
        }
        $sets = [];
        $params = [];
        foreach ($data as $k => $v) {
            $sets[] = $k . ' = ?';
            $params[] = $v;
        }
        $sets[] = 'updated_at = ?';
        $params[] = App::now();
        $params[] = $id;
        Db::run('UPDATE announcements SET ' . implode(', ', $sets) . ' WHERE id = ?', $params);
        $label = $data['title'] ?? $row['title'];
        if (array_key_exists('active', $data)) {
            $label .= $data['active'] ? '（已启用）' : '（已停用）';
        }
        Audit::log('admin.notice.update', 'announcement', $id, '更新公告《' . mb_substr((string) $label, 0, 30) . '》');
        return self::one($id);
    }

    public static function delete(int $id): array
    {
        $row = Db::one('SELECT id, title FROM announcements WHERE id = ?', [$id]);
        if (!$row) {
            Http::fail('这条公告不存在，可能已被删除', 404);
        }
        Db::run('DELETE FROM announcements WHERE id = ?', [$id]);
        Audit::log('admin.notice.delete', 'announcement', $id, '删除公告《' . mb_substr((string) $row['title'], 0, 20) . '》');
        return ['deleted' => $id];
    }

    public static function one(int $id): array
    {
        $r = Db::one('SELECT a.*, u.display_name AS author_name FROM announcements a LEFT JOIN users u ON u.id = a.created_by WHERE a.id = ?', [$id]);
        if (!$r) {
            return [];
        }
        return [
            'id' => (int) $r['id'],
            'title' => (string) $r['title'],
            'body' => (string) $r['body'],
            'tone' => self::normalizeTone($r['tone']),
            'pinned' => (int) $r['pinned'] === 1,
            'active' => (int) $r['active'] === 1,
            'author_name' => (string) ($r['author_name'] ?? ''),
            'created_at' => (int) $r['created_at'],
            'updated_at' => (int) $r['updated_at'],
        ];
    }
}
