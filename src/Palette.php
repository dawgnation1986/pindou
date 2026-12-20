<?php
declare(strict_types=1);

namespace Pindou;

final class Palette
{
    private static ?array $colors = null;

    private static function load(): array
    {
        if (self::$colors !== null) {
            return self::$colors;
        }
        $file = App::config('root') . '/public/assets/palette.json';
        $raw = json_decode((string) file_get_contents($file), true);
        if (!is_array($raw)) {
            throw new \RuntimeException('色卡文件缺失或损坏');
        }
        self::$colors = $raw;
        return self::$colors;
    }

    public static function all(): array
    {
        return self::load();
    }

    public static function count(): int
    {
        return count(self::load());
    }

    public static function get(int $index): ?array
    {
        return self::load()[$index] ?? null;
    }

    public static function validIndex(int $index): bool
    {
        return $index >= 0 && $index < self::count();
    }

    public static function rgb(int $index): array
    {
        $hex = ltrim((string) (self::load()[$index]['hex'] ?? '#000000'), '#');
        return [hexdec(substr($hex, 0, 2)), hexdec(substr($hex, 2, 2)), hexdec(substr($hex, 4, 2))];
    }

    public static function nearestHex(string $hex): int
    {
        $hex = ltrim($hex, '#');
        $r = hexdec(substr($hex, 0, 2));
        $g = hexdec(substr($hex, 2, 2));
        $b = hexdec(substr($hex, 4, 2));
        $best = 0;
        $bestDist = PHP_INT_MAX;
        foreach (self::load() as $i => $color) {
            $c = ltrim($color['hex'], '#');
            $dr = $r - hexdec(substr($c, 0, 2));
            $dg = $g - hexdec(substr($c, 2, 2));
            $db = $b - hexdec(substr($c, 4, 2));
            // 人眼对绿色更敏感，用加权距离挑最接近的豆子色
            $dist = 2 * $dr * $dr + 4 * $dg * $dg + 3 * $db * $db;
            if ($dist < $bestDist) {
                $bestDist = $dist;
                $best = $i;
            }
        }
        return $best;
    }

    public static function byCode(string $code): ?int
    {
        foreach (self::load() as $i => $color) {
            if (strcasecmp($color['code'], $code) === 0) {
                return $i;
            }
        }
        return null;
    }
}
