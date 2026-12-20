<?php
declare(strict_types=1);

namespace Pindou;

final class Http
{
    public static function json(mixed $data, int $status = 200): never
    {
        if (!headers_sent()) {
            http_response_code($status);
            header('Content-Type: application/json; charset=utf-8');
            header('Cache-Control: no-store, max-age=0');
            header('X-Content-Type-Options: nosniff');
        }
        echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
        exit;
    }

    public static function fail(string $message, int $status = 400, array $extra = []): never
    {
        self::json(array_merge(['ok' => false, 'error' => $message], $extra), $status);
    }

    public static function body(): array
    {
        $raw = (string) file_get_contents('php://input');
        if ($raw === '') {
            return $_POST ?: [];
        }
        $decoded = json_decode($raw, true);
        if (is_array($decoded)) {
            return $decoded;
        }
        // sendBeacon 可能以 text/plain 发送 JSON，仍按表单尝试解析
        parse_str($raw, $parsed);
        return is_array($parsed) ? $parsed : [];
    }

    public static function int(mixed $value, int $default = 0): int
    {
        if (is_int($value)) {
            return $value;
        }
        if (is_numeric($value)) {
            return (int) $value;
        }
        return $default;
    }

    public static function str(mixed $value, string $default = ''): string
    {
        return is_string($value) || is_numeric($value) ? (string) $value : $default;
    }
}
