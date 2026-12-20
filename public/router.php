<?php
declare(strict_types=1);

/**
 * PHP 内置服务器的前端控制器：
 * - /api/*        → REST 接口
 * - /media/cover/* → 图纸封面
 * - 存在的静态文件 → 直接交给内置服务器
 * - 其余路径       → SPA 入口 index.html
 */

$uri = (string) ($_SERVER['REQUEST_URI'] ?? '/');
$path = (string) (parse_url($uri, PHP_URL_PATH) ?: '/');

// 私有目录（用户存储 storage、源码 src、脚本 bin、文档 docs、隐藏目录/文件）禁止通过 HTTP/HTTPS 直接访问。
// 正常部署时站点根就是 public/，这些目录本就不在 Web 根内；这里再加一道闸门，
// 即使有人把 DocumentRoot 误指向项目根目录，也读不到 storage/users 里的任何文件。
if (
    preg_match('#^/(storage|src|bin|docs|node_modules|vendor)(/|$)#i', $path)
    || preg_match('#(^|/)\.#', $path)
    || preg_match('#^/(config|bootstrap|start|stop)\.(php|bat)$#i', $path)
    || preg_match('#^/(composer\.(json|lock)|README\.md)$#i', $path)
) {
    http_response_code(404);
    header('Content-Type: text/plain; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    echo '404 Not Found';
    exit;
}

if (str_starts_with($path, '/api/')) {
    require __DIR__ . '/api.php';
    exit;
}

if (preg_match('#^/media/cover/([a-f0-9]{16,64})\.png$#', $path, $m)) {
    require dirname(__DIR__) . '/bootstrap.php';
    Pindou\CoverService::serve($m[1]);
    exit;
}

if (preg_match('#^/media/avatar/(\d+)/([a-f0-9]{16})\.png$#', $path, $m)) {
    require dirname(__DIR__) . '/bootstrap.php';
    Pindou\AvatarService::serve((int) $m[1], $m[2]);
    exit;
}

$publicRoot = realpath(__DIR__);
$candidate = realpath(__DIR__ . $path);
if ($candidate !== false && $publicRoot !== false && str_starts_with($candidate, $publicRoot . DIRECTORY_SEPARATOR) && is_file($candidate)) {
    return false;
}

// 不存在的静态资源不要回落成 HTML，避免 MIME 报错
if (preg_match('#\.(js|mjs|css|json|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|map)$#i', $path)) {
    http_response_code(404);
    header('Content-Type: text/plain; charset=utf-8');
    echo '404 Not Found';
    exit;
}

header('Content-Type: text/html; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: strict-origin-when-cross-origin');
readfile(__DIR__ . '/index.html');
