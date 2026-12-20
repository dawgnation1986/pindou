<?php
declare(strict_types=1);

namespace Pindou;

/**
 * 极简像素网格绘制器：用来生成种子图纸和拼豆图案。
 */
final class PixelGrid
{
    public int $w;
    public int $h;
    /** @var int[] */
    public array $cells;
    /** @var array<string,int> */
    private array $cache = [];

    public function __construct(int $w, int $h, ?string $bgHex = null)
    {
        $this->w = $w;
        $this->h = $h;
        $this->cells = array_fill(0, $w * $h, -1);
        if ($bgHex !== null) {
            $this->fill($this->c($bgHex));
        }
    }

    public function c(string $hex): int
    {
        $key = strtoupper($hex);
        if (!isset($this->cache[$key])) {
            $this->cache[$key] = Palette::nearestHex($key);
        }
        return $this->cache[$key];
    }

    private function resolve(int|string $color): int
    {
        return is_int($color) ? $color : $this->c($color);
    }

    public function get(int $x, int $y): int
    {
        if ($x < 0 || $y < 0 || $x >= $this->w || $y >= $this->h) {
            return -1;
        }
        return $this->cells[$y * $this->w + $x];
    }

    public function set(int $x, int $y, int|string $color): void
    {
        $x = (int) round($x);
        $y = (int) round($y);
        if ($x < 0 || $y < 0 || $x >= $this->w || $y >= $this->h) {
            return;
        }
        $this->cells[$y * $this->w + $x] = $this->resolve($color);
    }

    public function fill(int|string $color): void
    {
        $idx = $this->resolve($color);
        $this->cells = array_fill(0, $this->w * $this->h, $idx);
    }

    public function rect(float $x1, float $y1, float $x2, float $y2, int|string $color): void
    {
        $idx = $this->resolve($color);
        $xa = (int) round(min($x1, $x2));
        $xb = (int) round(max($x1, $x2));
        $ya = (int) round(min($y1, $y2));
        $yb = (int) round(max($y1, $y2));
        for ($y = max(0, $ya); $y <= min($this->h - 1, $yb); $y++) {
            for ($x = max(0, $xa); $x <= min($this->w - 1, $xb); $x++) {
                $this->cells[$y * $this->w + $x] = $idx;
            }
        }
    }

    public function roundRect(float $x1, float $y1, float $x2, float $y2, float $r, int|string $color): void
    {
        $idx = $this->resolve($color);
        for ($y = (int) floor($y1); $y <= (int) ceil($y2); $y++) {
            for ($x = (int) floor($x1); $x <= (int) ceil($x2); $x++) {
                if ($x < 0 || $y < 0 || $x >= $this->w || $y >= $this->h) {
                    continue;
                }
                $px = $x;
                $py = $y;
                $cx = null;
                $cy = null;
                if ($px < $x1 + $r) {
                    $cx = $x1 + $r;
                } elseif ($px > $x2 - $r) {
                    $cx = $x2 - $r;
                }
                if ($py < $y1 + $r) {
                    $cy = $y1 + $r;
                } elseif ($py > $y2 - $r) {
                    $cy = $y2 - $r;
                }
                if ($cx !== null && $cy !== null) {
                    $dx = $px - $cx;
                    $dy = $py - $cy;
                    if ($dx * $dx + $dy * $dy > $r * $r + 0.4) {
                        continue;
                    }
                }
                $this->cells[$y * $this->w + $x] = $idx;
            }
        }
    }

    public function ellipse(float $cx, float $cy, float $rx, float $ry, int|string $color): void
    {
        $idx = $this->resolve($color);
        $x0 = (int) floor($cx - $rx);
        $x1 = (int) ceil($cx + $rx);
        $y0 = (int) floor($cy - $ry);
        $y1 = (int) ceil($cy + $ry);
        for ($y = max(0, $y0); $y <= min($this->h - 1, $y1); $y++) {
            for ($x = max(0, $x0); $x <= min($this->w - 1, $x1); $x++) {
                $dx = ($x - $cx) / max($rx, 0.001);
                $dy = ($y - $cy) / max($ry, 0.001);
                if ($dx * $dx + $dy * $dy <= 1.02) {
                    $this->cells[$y * $this->w + $x] = $idx;
                }
            }
        }
    }

    public function circle(float $cx, float $cy, float $r, int|string $color): void
    {
        $this->ellipse($cx, $cy, $r, $r, $color);
    }

    /**
     * 上半圆顶（蘑菇伞盖、蛋糕顶等）。
     */
    public function dome(float $cx, float $baseY, float $rx, float $ry, int|string $color): void
    {
        $idx = $this->resolve($color);
        $x0 = (int) floor($cx - $rx);
        $x1 = (int) ceil($cx + $rx);
        $y0 = (int) floor($baseY - $ry);
        $base = (int) round($baseY);
        for ($y = max(0, $y0); $y <= min($this->h - 1, $base); $y++) {
            for ($x = max(0, $x0); $x <= min($this->w - 1, $x1); $x++) {
                $dx = ($x - $cx) / max($rx, 0.001);
                $dy = ($y - $baseY) / max($ry, 0.001);
                if ($dx * $dx + $dy * $dy <= 1.02) {
                    $this->cells[$y * $this->w + $x] = $idx;
                }
            }
        }
    }

    /**
     * 多边形填充（顶点是格心坐标）。
     */
    public function poly(array $points, int|string $color): void
    {
        $idx = $this->resolve($color);
        $xs = array_column($points, 0);
        $ys = array_column($points, 1);
        $n = count($points);
        for ($y = max(0, (int) floor(min($ys))); $y <= min($this->h - 1, (int) ceil(max($ys))); $y++) {
            for ($x = max(0, (int) floor(min($xs))); $x <= min($this->w - 1, (int) ceil(max($xs))); $x++) {
                $inside = false;
                for ($i = 0, $j = $n - 1; $i < $n; $j = $i++) {
                    $xi = $points[$i][0];
                    $yi = $points[$i][1];
                    $xj = $points[$j][0];
                    $yj = $points[$j][1];
                    $intersect = (($yi > $y) !== ($yj > $y))
                        && ($x < ($xj - $xi) * ($y - $yi) / (($yj - $yi) ?: 1e-9) + $xi);
                    if ($intersect) {
                        $inside = !$inside;
                    }
                }
                if ($inside) {
                    $this->cells[$y * $this->w + $x] = $idx;
                }
            }
        }
    }

    public function line(float $x1, float $y1, float $x2, float $y2, int|string $color, float $thick = 1.0): void
    {
        $idx = $this->resolve($color);
        $dist = max(1.0, hypot($x2 - $x1, $y2 - $y1));
        $steps = (int) ceil($dist * 2.5);
        $radius = $thick / 2;
        for ($s = 0; $s <= $steps; $s++) {
            $t = $s / $steps;
            $cx = $x1 + ($x2 - $x1) * $t;
            $cy = $y1 + ($y2 - $y1) * $t;
            if ($radius <= 0.55) {
                $this->set((int) round($cx), (int) round($cy), $idx);
                continue;
            }
            $r2 = $radius * $radius;
            for ($dy = -$radius; $dy <= $radius; $dy += 0.5) {
                for ($dx = -$radius; $dx <= $radius; $dx += 0.5) {
                    if ($dx * $dx + $dy * $dy <= $r2 + 0.25) {
                        $this->set((int) round($cx + $dx), (int) round($cy + $dy), $idx);
                    }
                }
            }
        }
    }

    /**
     * 尖叶形（从叶柄到叶尖）。
     */
    public function leaf(float $x1, float $y1, float $x2, float $y2, float $halfWidth, int|string $color): void
    {
        $dx = $x2 - $x1;
        $dy = $y2 - $y1;
        $len = max(0.001, hypot($dx, $dy));
        $px = -$dy / $len;
        $py = $dx / $len;
        $mx = ($x1 + $x2) / 2;
        $my = ($y1 + $y2) / 2;
        $this->poly([
            [$x1, $y1],
            [$mx + $px * $halfWidth, $my + $py * $halfWidth],
            [$x2, $y2],
            [$mx - $px * $halfWidth, $my - $py * $halfWidth],
        ], $color);
    }

    public function heart(float $cx, float $cy, float $size, int|string $color): void
    {
        $idx = $this->resolve($color);
        for ($y = (int) floor($cy - $size); $y <= (int) ceil($cy + $size); $y++) {
            for ($x = (int) floor($cx - $size); $x <= (int) ceil($cx + $size); $x++) {
                $nx = ($x - $cx) / $size * 1.15;
                $ny = -($y - $cy) / $size * 1.15 + 0.25;
                $v = $nx * $nx + $ny * $ny - 1;
                if ($v * $v * $v - $nx * $nx * $ny * $ny * $ny <= 0) {
                    $this->set($x, $y, $idx);
                }
            }
        }
    }

    public function sparkle(float $cx, float $cy, int $r, int|string $color): void
    {
        $idx = $this->resolve($color);
        for ($y = (int) ($cy - $r); $y <= (int) ($cy + $r); $y++) {
            for ($x = (int) ($cx - $r); $x <= (int) ($cx + $r); $x++) {
                $d = abs($x - $cx) + abs($y - $cy);
                if ($d <= $r && ($d < $r - 1 || abs($x - $cx) === 0 || abs($y - $cy) === 0)) {
                    $this->set($x, $y, $idx);
                }
            }
        }
    }

    public function result(): array
    {
        return $this->cells;
    }
}
