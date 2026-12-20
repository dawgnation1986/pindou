<?php
declare(strict_types=1);

namespace Pindou;

/**
 * 用 GD 把图纸画成手帐卡片风格的封面。
 */
final class CoverService
{
    public static function coverPath(array $pattern): string
    {
        $dir = App::userDir((int) $pattern['user_id'], 'covers');
        return $dir . DIRECTORY_SEPARATOR . $pattern['cover_name'] . '.png';
    }

    public static function generate(array $pattern): string
    {
        $cells = json_decode((string) $pattern['cells'], true);
        if (!is_array($cells)) {
            $cells = [];
        }
        $w = (int) $pattern['width'];
        $h = (int) $pattern['height'];
        $cell = max(3, (int) floor(440 / max($w, $h)));
        $cell = min($cell, 18);
        $gw = $w * $cell;
        $gh = $h * $cell;
        $pad = 34;
        $cw = $gw + $pad * 2;
        $ch = $gh + $pad * 2;

        $im = imagecreatetruecolor($cw, $ch);
        imagealphablending($im, true);
        imagesavealpha($im, true);

        $paper = imagecolorallocate($im, 244, 235, 221);
        imagefilledrectangle($im, 0, 0, $cw, $ch, $paper);

        // 背景小波点
        $dot = imagecolorallocatealpha($im, 180, 150, 118, 105);
        for ($y = 10; $y < $ch; $y += 18) {
            $row = (int) (($y - 10) / 18);
            for ($x = 10 + ($row % 2) * 9; $x < $cw; $x += 18) {
                if ($x < 22 || $y < 22 || $x > $cw - 22 || $y > $ch - 22) {
                    imagefilledellipse($im, (int) $x, (int) $y, 2, 2, $dot);
                }
            }
        }

        // 卡片投影与卡纸
        $shadow = imagecolorallocatealpha($im, 63, 42, 29, 100);
        self::roundRect($im, 12, 15, $cw - 16, $ch - 16, 24, $shadow);
        $ink = imagecolorallocate($im, 63, 42, 29);
        self::roundRect($im, 9, 9, $cw - 18, $ch - 18, 24, $ink);
        $card = imagecolorallocate($im, 255, 250, 241);
        self::roundRect($im, 12, 12, $cw - 24, $ch - 24, 21, $card);

        $gx = (int) floor(($cw - $gw) / 2);
        $gy = (int) floor(($ch - $gh) / 2) + 2;

        // 网格底纹（空格子）
        $gridLine = imagecolorallocatealpha($im, 160, 128, 98, 105);
        for ($y = 0; $y <= $h; $y++) {
            imageline($im, $gx, $gy + $y * $cell, $gx + $gw, $gy + $y * $cell, $gridLine);
        }
        for ($x = 0; $x <= $w; $x++) {
            imageline($im, $gx + $x * $cell, $gy, $gx + $x * $cell, $gy + $gh, $gridLine);
        }

        $palette = [];
        $sum = 0;
        $count = 0;
        for ($iy = 0; $iy < $h; $iy++) {
            for ($ix = 0; $ix < $w; $ix++) {
                $idx = (int) ($cells[$iy * $w + $ix] ?? -1);
                if ($idx < 0 || $idx >= Palette::count()) {
                    continue;
                }
                if (!isset($palette[$idx])) {
                    [$r, $g, $b] = Palette::rgb($idx);
                    $palette[$idx] = [
                        'base' => imagecolorallocate($im, $r, $g, $b),
                        'rim' => imagecolorallocate($im, (int) ($r * 0.72 + 28), (int) ($g * 0.7 + 24), (int) ($b * 0.68 + 20)),
                        'light' => imagecolorallocate($im, (int) ($r + (255 - $r) * 0.34), (int) ($g + (255 - $g) * 0.34), (int) ($b + (255 - $b) * 0.34)),
                    ];
                }
                $cx = $gx + $ix * $cell + (int) floor($cell / 2);
                $cy = $gy + $iy * $cell + (int) floor($cell / 2);
                $r = $cell * 0.47;
                $d = (int) floor($r * 2);
                if ($cell >= 6) {
                    imagefilledellipse($im, $cx, $cy, $d, $d, $palette[$idx]['rim']);
                    imagefilledellipse($im, $cx, $cy - 1, max(2, $d - 2), max(2, $d - 2), $palette[$idx]['base']);
                    imagefilledellipse($im, $cx - 1, $cy - 2, max(1, (int) floor($r * 0.7)), max(1, (int) floor($r * 0.55)), $palette[$idx]['light']);
                } else {
                    imagefilledellipse($im, $cx, $cy, max(2, $d), max(2, $d), $palette[$idx]['base']);
                }
                $sum += $idx;
                $count++;
            }
        }
        // 二次叠加豆孔，避免高光盖住中心
        if ($cell >= 6) {
            $hole = imagecolorallocate($im, 255, 248, 236);
            $holeRim = imagecolorallocate($im, 206, 186, 162);
            $holeD = max(2, (int) floor($cell * 0.3));
            for ($iy = 0; $iy < $h; $iy++) {
                for ($ix = 0; $ix < $w; $ix++) {
                    $idx = (int) ($cells[$iy * $w + $ix] ?? -1);
                    if ($idx < 0 || !isset($palette[$idx])) {
                        continue;
                    }
                    $cx = $gx + $ix * $cell + (int) floor($cell / 2);
                    $cy = $gy + $iy * $cell + (int) floor($cell / 2);
                    imagefilledellipse($im, $cx, $cy, $holeD + 1, $holeD + 1, $holeRim);
                    imagefilledellipse($im, $cx, $cy, max(1, $holeD - 1), max(1, $holeD - 1), $hole);
                }
            }
        }

        // 角落小装饰：和纸胶带 + 小星星
        $tape = imagecolorallocatealpha($im, 226, 190, 128, 28);
        $tapeEdge = imagecolorallocatealpha($im, 137, 94, 62, 80);
        imagefilledrectangle($im, 24, 14, 86, 30, $tape);
        imageline($im, 24, 30, 86, 30, $tapeEdge);
        self::sparkle($im, $cw - 34, 30, 8, $ink);
        self::sparkle($im, $cw - 48, 42, 3, $ink);
        self::sparkle($im, 30, $ch - 28, 3, $ink);

        $path = self::coverPath($pattern);
        imagepng($im, $path, 6);
        imagedestroy($im);
        return $path;
    }

    public static function serve(string $name): never
    {
        if (!preg_match('/^[a-f0-9]{16,64}$/', $name)) {
            http_response_code(404);
            exit;
        }
        $pattern = Db::one('SELECT * FROM patterns WHERE cover_name = ?', [$name]);
        if (!$pattern) {
            http_response_code(404);
            header('Content-Type: text/plain; charset=utf-8');
            echo '封面不存在';
            exit;
        }
        $path = self::coverPath($pattern);
        if (!is_file($path)) {
            self::generate($pattern);
        }
        header('Content-Type: image/png');
        header('Cache-Control: public, max-age=60');
        header('Content-Length: ' . filesize($path));
        readfile($path);
        exit;
    }

    private static function roundRect(\GdImage $im, int $x1, int $y1, int $w, int $h, int $r, int $color): void
    {
        $x2 = $x1 + $w;
        $y2 = $y1 + $h;
        imagefilledrectangle($im, $x1 + $r, $y1, $x2 - $r, $y2, $color);
        imagefilledrectangle($im, $x1, $y1 + $r, $x2, $y2 - $r, $color);
        imagefilledellipse($im, $x1 + $r, $y1 + $r, $r * 2, $r * 2, $color);
        imagefilledellipse($im, $x2 - $r, $y1 + $r, $r * 2, $r * 2, $color);
        imagefilledellipse($im, $x1 + $r, $y2 - $r, $r * 2, $r * 2, $color);
        imagefilledellipse($im, $x2 - $r, $y2 - $r, $r * 2, $r * 2, $color);
    }

    private static function sparkle(\GdImage $im, int $cx, int $cy, int $r, int $color): void
    {
        $pts = [];
        for ($i = 0; $i < 8; $i++) {
            $angle = $i * M_PI / 4;
            $radius = $i % 2 === 0 ? $r : max(1, $r * 0.28);
            $pts[] = (int) round($cx + cos($angle) * $radius);
            $pts[] = (int) round($cy + sin($angle) * $radius);
        }
        imagefilledpolygon($im, $pts, $color);
    }
}
