<?php
declare(strict_types=1);

namespace Pindou;

/**
 * 后台操作与账号事件日志。写入失败不影响主流程。
 */
final class Audit
{
    public static function log(string $action, string $targetType = '', int|string $targetId = '', string $detail = '', ?int $actorId = null, string $actorName = ''): void
    {
        try {
            if ($actorId === null) {
                $me = Auth::current();
                if ($me) {
                    $actorId = (int) $me['id'];
                    $actorName = $actorName !== '' ? $actorName : (string) $me['display_name'];
                }
            }
            $detail = mb_substr(strip_tags($detail), 0, 300);
            Db::run(
                'INSERT INTO audit_logs (user_id, actor_name, action, target_type, target_id, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                [$actorId, mb_substr($actorName, 0, 40), mb_substr($action, 0, 40), mb_substr($targetType, 0, 20), (string) $targetId, $detail, App::clientIp(), App::now()]
            );
        } catch (\Throwable $e) {
            // 日志失败不影响业务
        }
    }

    public static function page(int $page = 1, int $perPage = 30): array
    {
        $perPage = max(5, min(100, $perPage));
        $page = max(1, $page);
        $total = (int) Db::one('SELECT COUNT(*) AS c FROM audit_logs')['c'];
        $pages = max(1, (int) ceil($total / $perPage));
        $page = min($page, $pages);
        $rows = Db::all('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ' . $perPage . ' OFFSET ' . (($page - 1) * $perPage));
        $items = array_map(static fn(array $r): array => [
            'id' => (int) $r['id'],
            'user_id' => $r['user_id'] !== null ? (int) $r['user_id'] : null,
            'actor_name' => $r['actor_name'],
            'action' => $r['action'],
            'target_type' => $r['target_type'],
            'target_id' => $r['target_id'],
            'detail' => $r['detail'],
            'ip' => $r['ip'],
            'created_at' => (int) $r['created_at'],
        ], $rows);
        return ['items' => $items, 'total' => $total, 'page' => $page, 'pages' => $pages];
    }
}
