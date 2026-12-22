<?php
declare(strict_types=1);

namespace Pindou;

/**
 * 媒体（封面 / 头像）对外白名单分发：
 * - /media.php/cover/{token}.png
 * - /media.php/avatar/{id}/{token}.png
 * 同时兼容内置服务器与旧版的 /media/cover、/media/avatar 路径。
 * 所有媒体文件都保存在 storage 内部，只按令牌白名单读取，绝不暴露目录。
 */
final class Media
{
    public static function serve(): void
    {
        $uri = (string) parse_url((string) ($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH);
        $path = preg_replace('#^/media\.php(?=/|$)#', '/media', $uri) ?? $uri;
        self::servePath($path);
    }

    public static function servePath(string $path): never
    {
        if (preg_match('#^/media/cover/([a-f0-9]{16,64})\.png$#', $path, $m)) {
            CoverService::serve($m[1]);
        }
        if (preg_match('#^/media/avatar/(\d+)/([a-f0-9]{16})\.png$#', $path, $m)) {
            AvatarService::serve((int) $m[1], $m[2]);
        }
        http_response_code(404);
        header('Content-Type: text/plain; charset=utf-8');
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
        echo '404 Not Found';
        exit;
    }
}
