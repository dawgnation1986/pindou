<?php
declare(strict_types=1);

namespace Pindou;

/**
 * 站点设置：保存在 settings 表，可由管理员后台修改。
 * 读写都走这里，并在每个 API 请求开始时把与运行相关的设置同步到 App::config()。
 */
final class Settings
{
    private const KEYS = [
        'site_name',
        'site_tagline',
        'announcement',
        'registration_open',
        'quota_mb',
        'max_upload_mb',
        'max_dimension',
        'min_dimension',
    ];

    private static ?array $cache = null;

    public static function defaults(): array
    {
        return [
            'site_name' => (string) App::config('site_name', '豆纸铺'),
            'site_tagline' => (string) App::config('site_tagline', '把喜欢的瞬间，拼成一颗一颗的小确幸'),
            'announcement' => '',
            'registration_open' => '1',
            'quota_mb' => (string) max(1, (int) round(((int) App::config('quota_bytes')) / 1048576)),
            'max_upload_mb' => (string) max(1, (int) round(((int) App::config('max_upload_bytes')) / 1048576)),
            'max_dimension' => (string) (int) App::config('max_dimension'),
            'min_dimension' => (string) (int) App::config('min_dimension'),
        ];
    }

    public static function all(): array
    {
        if (self::$cache !== null) {
            return self::$cache;
        }
        $out = self::defaults();
        try {
            foreach (Db::all('SELECT key, value FROM settings') as $row) {
                if (in_array($row['key'], self::KEYS, true)) {
                    $out[$row['key']] = (string) $row['value'];
                }
            }
        } catch (\Throwable $e) {
            // 数据表尚未就绪时退回默认值
        }
        return self::$cache = $out;
    }

    public static function get(string $key, ?string $default = null): string
    {
        $all = self::all();
        return $all[$key] ?? (string) $default;
    }

    public static function clearCache(): void
    {
        self::$cache = null;
    }

    /**
     * 校验并保存；只接受已知键。返回保存后的全部设置。
     */
    public static function save(array $input): array
    {
        $current = self::all();
        $next = $current;

        if (array_key_exists('site_name', $input)) {
            $name = trim(preg_replace('/\s+/u', ' ', strip_tags(Http::str($input['site_name']))) ?? '');
            if ($name === '' || mb_strlen($name) > 20) {
                Http::fail('站点名称需要 1–20 个字', 422);
            }
            $next['site_name'] = $name;
        }
        if (array_key_exists('site_tagline', $input)) {
            $tagline = trim(strip_tags(Http::str($input['site_tagline'])));
            if (mb_strlen($tagline) > 60) {
                Http::fail('站点标语最多 60 个字', 422);
            }
            $next['site_tagline'] = $tagline;
        }
        if (array_key_exists('announcement', $input)) {
            $notice = trim(strip_tags(Http::str($input['announcement'])));
            if (mb_strlen($notice) > 200) {
                Http::fail('站点公告最多 200 个字', 422);
            }
            $next['announcement'] = $notice;
        }
        if (array_key_exists('registration_open', $input)) {
            $next['registration_open'] = !empty($input['registration_open']) && $input['registration_open'] !== '0' ? '1' : '0';
        }
        if (array_key_exists('quota_mb', $input)) {
            $quota = Http::int($input['quota_mb']);
            if ($quota < 10 || $quota > 10240) {
                Http::fail('默认存储配额需要在 10–10240 MB 之间', 422);
            }
            $next['quota_mb'] = (string) $quota;
        }
        if (array_key_exists('max_upload_mb', $input)) {
            $mb = (float) $input['max_upload_mb'];
            if ($mb < 1 || $mb > 64) {
                Http::fail('单张图片上传上限需要在 1–64 MB 之间', 422);
            }
            $next['max_upload_mb'] = (string) round($mb, 1);
        }
        if (array_key_exists('max_dimension', $input)) {
            $max = Http::int($input['max_dimension']);
            if ($max < 16 || $max > 256) {
                Http::fail('图纸最大边长需要在 16–256 格之间', 422);
            }
            $next['max_dimension'] = (string) $max;
        }
        if (array_key_exists('min_dimension', $input)) {
            $min = Http::int($input['min_dimension']);
            if ($min < 4 || $min > 64) {
                Http::fail('图纸最小边长需要在 4–64 格之间', 422);
            }
            $next['min_dimension'] = (string) $min;
        }
        if ((int) $next['min_dimension'] >= (int) $next['max_dimension']) {
            Http::fail('最小边长需要小于最大边长', 422);
        }

        $now = App::now();
        $stmt = Db::pdo()->prepare(
            'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
        );
        foreach ($next as $key => $value) {
            $stmt->execute([$key, (string) $value, $now]);
        }
        self::$cache = null;
        return self::all();
    }

    /**
     * 将设置中的运行参数写回 App::config()，供各服务在本次请求内直接读取。
     */
    public static function applyToConfig(): void
    {
        $s = self::all();
        App::setConfig('site_name', $s['site_name']);
        App::setConfig('site_tagline', $s['site_tagline']);
        App::setConfig('announcement', $s['announcement']);
        App::setConfig('registration_open', $s['registration_open'] === '1');
        App::setConfig('quota_bytes', (int) round(((float) $s['quota_mb']) * 1048576));
        App::setConfig('max_upload_bytes', (int) round(((float) $s['max_upload_mb']) * 1048576));
        App::setConfig('max_dimension', (int) $s['max_dimension']);
        App::setConfig('min_dimension', (int) $s['min_dimension']);
    }
}
