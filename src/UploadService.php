<?php
declare(strict_types=1);

namespace Pindou;

final class UploadService
{
    private const TYPES = [
        'image/jpeg' => 'jpg',
        'image/png' => 'png',
        'image/webp' => 'webp',
        'image/gif' => 'gif',
    ];

    public static function store(array $file, int $userId): array
    {
        $error = (int) ($file['error'] ?? UPLOAD_ERR_NO_FILE);
        if ($error !== UPLOAD_ERR_OK) {
            $messages = [
                UPLOAD_ERR_INI_SIZE => '图片超过了服务器允许的上传大小',
                UPLOAD_ERR_FORM_SIZE => '图片太大了',
                UPLOAD_ERR_PARTIAL => '图片没有传完整，请重试',
                UPLOAD_ERR_NO_FILE => '没有选择图片',
                UPLOAD_ERR_NO_TMP_DIR => '服务器临时目录不可用',
                UPLOAD_ERR_CANT_WRITE => '服务器写入文件失败',
            ];
            Http::fail($messages[$error] ?? '图片上传失败，请重试');
        }
        $tmp = (string) ($file['tmp_name'] ?? '');
        $size = (int) ($file['size'] ?? 0);
        $limit = (int) App::config('max_upload_bytes');
        if ($size <= 0 || !is_file($tmp)) {
            Http::fail('图片内容为空或读取失败');
        }
        if ($size > $limit) {
            Http::fail('图片不能超过 ' . round($limit / 1048576, 1) . ' MB，压一压再传吧');
        }
        $info = @getimagesize($tmp);
        if ($info === false) {
            Http::fail('这个文件不是有效的图片，请上传 JPG / PNG / WebP / GIF');
        }
        $mime = (string) ($info['mime'] ?? '');
        if (!isset(self::TYPES[$mime])) {
            Http::fail('暂不支持这种图片格式，换成 JPG / PNG / WebP / GIF 试试');
        }
        PatternService::assertQuota($userId, $size + 1024);
        $ext = self::TYPES[$mime];
        $dir = App::userDir($userId, 'uploads');
        $storedName = date('Ymd') . '_' . App::randomToken(8) . '.' . $ext;
        $path = $dir . DIRECTORY_SEPARATOR . $storedName;
        $moved = is_uploaded_file($tmp) ? move_uploaded_file($tmp, $path) : rename($tmp, $path);
        if (!$moved) {
            Http::fail('保存图片失败，检查一下 storage 目录的写入权限', 500);
        }
        $original = trim(basename((string) ($file['name'] ?? 'photo')));
        $original = mb_substr($original, 0, 120);
        $now = App::now();
        Db::run(
            'INSERT INTO uploads (user_id, filename, mime, size, path, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            [$userId, $original, $mime, $size, $path, $now]
        );
        return [
            'id' => Db::lastId(),
            'filename' => $original,
            'mime' => $mime,
            'size' => $size,
            'width' => (int) ($info[0] ?? 0),
            'height' => (int) ($info[1] ?? 0),
            'created_at' => $now,
        ];
    }
}
