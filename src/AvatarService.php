<?php
declare(strict_types=1);

namespace Pindou;

/**
 * 用户头像图片：上传后用 GD 居中裁成正方形并缩放到 256×256 PNG，
 * 存放在 storage/users/{用户名}_{id}_{注册时间}/avatars/{token}.png，对外通过 /media.php/avatar/{id}/{token}.png 访问（只暴露令牌白名单，不暴露目录）。
 */
final class AvatarService
{
    public const MAX_BYTES = 4 * 1024 * 1024;
    private const SIZE = 256;

    public static function store(array $file, int $userId): array
    {
        $error = (int) ($file['error'] ?? UPLOAD_ERR_NO_FILE);
        if ($error !== UPLOAD_ERR_OK) {
            Http::fail($error === UPLOAD_ERR_INI_SIZE || $error === UPLOAD_ERR_FORM_SIZE ? '头像图片不能超过 4 MB' : '头像上传失败，请重试', 422);
        }
        $tmp = (string) ($file['tmp_name'] ?? '');
        $size = (int) ($file['size'] ?? 0);
        if ($size <= 0 || !is_file($tmp)) {
            Http::fail('没有收到头像文件，请重新选择', 422);
        }
        if ($size > self::MAX_BYTES) {
            Http::fail('头像图片不能超过 4 MB，压一压再传吧', 422);
        }
        $info = @getimagesize($tmp);
        $mime = (string) ($info['mime'] ?? '');
        if (!in_array($mime, ['image/jpeg', 'image/png', 'image/webp', 'image/gif'], true)) {
            Http::fail('头像支持 JPG / PNG / WebP / GIF 图片', 422);
        }
        $raw = @file_get_contents($tmp);
        $src = $raw !== false ? @imagecreatefromstring($raw) : false;
        if (!$src) {
            Http::fail('这张图片读取失败，换一张试试', 422);
        }
        $w = imagesx($src);
        $h = imagesy($src);
        $side = max(1, min($w, $h));
        $sx = (int) (($w - $side) / 2);
        $sy = (int) (($h - $side) / 2);
        $dst = imagecreatetruecolor(self::SIZE, self::SIZE);
        imagealphablending($dst, false);
        imagesavealpha($dst, true);
        imagefill($dst, 0, 0, imagecolorallocatealpha($dst, 0, 0, 0, 127));
        imagecopyresampled($dst, $src, 0, 0, $sx, $sy, self::SIZE, self::SIZE, $side, $side);
        imagedestroy($src);

        $dir = App::userDir($userId, 'avatars');
        $token = App::randomToken(8);
        $path = $dir . DIRECTORY_SEPARATOR . $token . '.png';
        $ok = imagepng($dst, $path, 6);
        imagedestroy($dst);
        if (!$ok || !is_file($path)) {
            Http::fail('保存头像失败，请稍后再试', 500);
        }
        @chmod($path, 0644);

        Db::run('UPDATE users SET avatar_image = ? WHERE id = ?', [$token, $userId]);
        self::deleteFiles($userId, $token);
        return ['avatar_image' => $token, 'avatar_url' => '/media.php/avatar/' . $userId . '/' . $token . '.png'];
    }

    public static function clear(int $userId): void
    {
        Db::run('UPDATE users SET avatar_image = ? WHERE id = ?', ['', $userId]);
        self::deleteFiles($userId);
    }

    public static function serve(int $userId, string $token): never
    {
        if (!preg_match('/^[a-f0-9]{16}$/', $token)) {
            self::notFound();
        }
        $row = Db::one('SELECT avatar_image FROM users WHERE id = ?', [$userId]);
        if (!$row || !hash_equals((string) $row['avatar_image'], $token)) {
            self::notFound();
        }
        $path = App::userDirPath($userId, 'avatars') . DIRECTORY_SEPARATOR . $token . '.png';
        if (!is_file($path)) {
            self::notFound();
        }
        if (!headers_sent()) {
            header('Content-Type: image/png');
            header('Content-Length: ' . (string) filesize($path));
            header('Cache-Control: public, max-age=31536000, immutable');
            header('X-Content-Type-Options: nosniff');
        }
        readfile($path);
        exit;
    }

    private static function deleteFiles(int $userId, string $keepToken = ''): void
    {
        $dir = App::userDirPath($userId, 'avatars');
        if (!is_dir($dir)) {
            return;
        }
        foreach (glob($dir . DIRECTORY_SEPARATOR . '*.png') ?: [] as $file) {
            $name = basename($file);
            // 只清理本服务生成的文件，并保留刚刚写入的新头像
            if (preg_match('/^[a-f0-9]{16}\.png$/', $name) && $name !== $keepToken . '.png') {
                @unlink($file);
            }
        }
    }

    private static function notFound(): never
    {
        http_response_code(404);
        header('Content-Type: text/plain; charset=utf-8');
        echo '404 Not Found';
        exit;
    }
}
