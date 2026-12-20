<?php
declare(strict_types=1);

namespace Pindou;

use PDO;

/**
 * 首次运行时写入演示用户、公开图纸与示例聊天。
 */
final class Seed
{
    public static function run(PDO $pdo): void
    {
        $now = App::now();

        $users = [
            'demo' => ['display_name' => '豆豆酱', 'avatar_color' => '#D98E5F', 'avatar_emoji' => '🧸', 'bio' => '喜欢把软乎乎的东西拼成豆子。'],
            'xiaoman' => ['display_name' => '小满', 'avatar_color' => '#8FA36B', 'avatar_emoji' => '🌷', 'bio' => '花与甜食爱好者，慢慢拼不着急。'],
            'ali' => ['display_name' => '阿栗', 'avatar_color' => '#7C9DB1', 'avatar_emoji' => '🍄', 'bio' => '像素画练习中，偶尔做点童话。'],
            'lulu' => ['display_name' => '鹿鹿', 'avatar_color' => '#D58FA4', 'avatar_emoji' => '🐱', 'bio' => '猫猫教教主，副业拼豆。'],
        ];
        $hash = password_hash('pindou123', PASSWORD_DEFAULT);
        $stmt = $pdo->prepare('INSERT INTO users (username, display_name, password_hash, avatar_color, avatar_emoji, bio, quota_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
        $ids = [];
        $i = 0;
        foreach ($users as $username => $u) {
            $stmt->execute([$username, $u['display_name'], $hash, $u['avatar_color'], $u['avatar_emoji'], $u['bio'], (int) App::config('quota_bytes'), $now - 86400 * (30 - $i)]);
            $ids[$username] = (int) $pdo->lastInsertId();
            $i++;
        }

        $specs = self::specs();
        $insert = $pdo->prepare(
            'INSERT INTO patterns (user_id, title, description, tags, width, height, cells, visibility, collab_enabled, collab_token, cover_name, revision, likes, views, forks, beads, colors_count, created_at, updated_at, published_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $patternIds = [];
        $msgStmt = $pdo->prepare('INSERT INTO collab_messages (pattern_id, user_id, sender_name, sender_color, body, kind, client_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
        $k = 0;
        foreach ($specs as $key => $spec) {
            $cells = $spec['cells'];
            [$beads, $colors] = PatternService::stats($cells);
            $published = $spec['visibility'] === 'public' ? $now - $spec['hours'] * 3600 : null;
            $updated = $now - ($spec['hours'] - 0.3) * 3600;
            $created = $now - ($spec['hours'] + 4) * 3600;
            $insert->execute([
                $ids[$spec['owner']],
                $spec['title'],
                $spec['description'],
                $spec['tags'],
                $spec['w'],
                $spec['h'],
                json_encode($cells),
                $spec['visibility'],
                App::randomToken(16),
                App::randomToken(12),
                $spec['likes'],
                $spec['views'],
                $spec['forks'],
                $beads,
                $colors,
                $created,
                $updated,
                $published,
            ]);
            $pid = (int) $pdo->lastInsertId();
            $patternIds[$key] = $pid;
            $rowStmt = $pdo->prepare('SELECT * FROM patterns WHERE id = ?');
            $rowStmt->execute([$pid]);
            $pattern = $rowStmt->fetch(PDO::FETCH_ASSOC);
            CoverService::generate($pattern);
            $msgStmt->execute([$pid, null, '豆纸铺', '#8FA36B', '欢迎来到协作画室，一起把这幅图拼完吧。', 'system', '', $now - 7200]);
            $k++;
        }

        // 给第一张图纸放几条示例对话，首页/协作画室打开就有生活气
        if (isset($patternIds['bear'])) {
            $bear = $patternIds['bear'];
            $msgStmt->execute([$bear, $ids['xiaoman'], '小满', '#8FA36B', '这个小熊的腮红太可爱了，我准备照着拼一个！', 'user', 'seed-1', $now - 2600]);
            $msgStmt->execute([$bear, $ids['ali'], '阿栗', '#7C9DB1', '耳朵用 G9 会更亮一点吗？', 'user', 'seed-2', $now - 2000]);
            $msgStmt->execute([$bear, $ids['demo'], '豆豆酱', '#D98E5F', '我试过啦，还是 G16 更奶一点，和背景也更搭～', 'user', 'seed-3', $now - 1500]);
        }
        if (isset($patternIds['milk'])) {
            $milk = $patternIds['milk'];
            $msgStmt->execute([$milk, $ids['lulu'], '鹿鹿', '#D58FA4', '草莓牛奶盒也太戳我了，已加入复刻清单。', 'user', 'seed-4', $now - 1800]);
        }
    }

    /**
     * @return array<string,array{owner:string,title:string,description:string,tags:string,w:int,h:int,visibility:string,likes:int,views:int,forks:int,hours:int,cells:array}>
     */
    private static function specs(): array
    {
        return [
            'bear' => [
                'owner' => 'demo',
                'title' => '奶油小熊的抱抱',
                'description' => '把软乎乎的小熊装进口袋里。奶油色打底，照着色号一颗颗拼，新手一个下午也能完成。',
                'tags' => '可爱,治愈,动物',
                'w' => 48, 'h' => 48, 'visibility' => 'public', 'likes' => 186, 'views' => 1420, 'forks' => 24, 'hours' => 5,
                'cells' => self::bear(),
            ],
            'tulips' => [
                'owner' => 'xiaoman',
                'title' => '郁金香小花束',
                'description' => '三朵不同颜色的小郁金香，用牛皮纸一裹就是不会凋谢的礼物。适合做挂件或冰箱贴。',
                'tags' => '花束,治愈,礼物',
                'w' => 40, 'h' => 48, 'visibility' => 'public', 'likes' => 132, 'views' => 980, 'forks' => 17, 'hours' => 22,
                'cells' => self::tulips(),
            ],
            'lemonade' => [
                'owner' => 'xiaoman',
                'title' => '夏日柠檬汽水',
                'description' => '冰块、气泡、柠檬片和一根红白条纹吸管，把夏天最清爽的一杯拼进杯垫里。',
                'tags' => '夏日,食物,清新',
                'w' => 40, 'h' => 48, 'visibility' => 'public', 'likes' => 98, 'views' => 760, 'forks' => 9, 'hours' => 30,
                'cells' => self::lemonade(),
            ],
            'rainbow' => [
                'owner' => 'ali',
                'title' => '云朵彩虹',
                'description' => '雨停之后的小奖励。六色虹桥落在两朵云上，配色已经调得柔柔的，挂书桌前刚刚好。',
                'tags' => '彩虹,风景,治愈',
                'w' => 48, 'h' => 40, 'visibility' => 'public', 'likes' => 154, 'views' => 1105, 'forks' => 21, 'hours' => 12,
                'cells' => self::rainbow(),
            ],
            'cat' => [
                'owner' => 'lulu',
                'title' => '像素小橘猫',
                'description' => '一只把爪子搭在桌沿等罐头的小橘猫。胡须和额头条纹是灵魂，建议用细头镊子拼。',
                'tags' => '猫咪,可爱,动物',
                'w' => 48, 'h' => 48, 'visibility' => 'public', 'likes' => 214, 'views' => 1680, 'forks' => 31, 'hours' => 2,
                'cells' => self::cat(),
            ],
            'mushroom' => [
                'owner' => 'ali',
                'title' => '蘑菇小屋',
                'description' => '森林深处的小蘑菇屋，红伞盖上有奶油色圆点，窗户里亮着暖黄的灯。',
                'tags' => '童话,风景,清新',
                'w' => 48, 'h' => 48, 'visibility' => 'public', 'likes' => 121, 'views' => 890, 'forks' => 14, 'hours' => 48,
                'cells' => self::mushroom(),
            ],
            'cake' => [
                'owner' => 'demo',
                'title' => '抹茶草莓蛋糕',
                'description' => '三层抹茶戚风夹着奶油，顶上坐着一颗红草莓。是谁的下午茶 DNA 动了？',
                'tags' => '甜点,食物,可爱',
                'w' => 44, 'h' => 44, 'visibility' => 'public', 'likes' => 167, 'views' => 1210, 'forks' => 19, 'hours' => 9,
                'cells' => self::cake(),
            ],
            'persimmon' => [
                'owner' => 'lulu',
                'title' => '好事发生·柿子',
                'description' => '两颗圆滚滚的小柿子，取“事事如意”的好彩头。颜色不多，很适合第一次拼豆。',
                'tags' => '节日,极简,治愈',
                'w' => 40, 'h' => 40, 'visibility' => 'public', 'likes' => 87, 'views' => 640, 'forks' => 11, 'hours' => 66,
                'cells' => self::persimmon(),
            ],
            'milk' => [
                'owner' => 'demo',
                'title' => '草莓牛奶盒',
                'description' => '粉粉的草莓牛奶纸盒，插着一根条纹吸管。拼完摆在餐桌上，看着就甜甜的。',
                'tags' => '可爱,食物,甜点',
                'w' => 40, 'h' => 48, 'visibility' => 'public', 'likes' => 143, 'views' => 1020, 'forks' => 16, 'hours' => 26,
                'cells' => self::milk(),
            ],
            'letter' => [
                'owner' => 'demo',
                'title' => '爱心信封（草稿）',
                'description' => '准备送给朋友的贺卡封面，还在想要不要加一圈小花边。',
                'tags' => '礼物,极简',
                'w' => 32, 'h' => 32, 'visibility' => 'private', 'likes' => 0, 'views' => 3, 'forks' => 0, 'hours' => 1,
                'cells' => self::letter(),
            ],
        ];
    }

    /* ---------------------------------------------------------------------
     * 图纸设计
     * ------------------------------------------------------------------ */

    private static function bear(): array
    {
        $g = new PixelGrid(48, 48, '#F5ECD2');
        $d = '#E3CBA7';
        foreach ([[5, 5], [42, 5], [5, 42], [42, 42], [7, 25], [40, 28], [10, 38], [38, 37]] as [$x, $y]) {
            $g->circle($x, $y, 0.9, $d);
        }
        $g->sparkle(7, 8, 2, '#C99A6A');
        $g->sparkle(42, 11, 2, '#C99A6A');
        $g->sparkle(4, 34, 1, '#C99A6A');
        // 耳朵
        $g->circle(12.5, 13.5, 7.2, '#8A5A3A');
        $g->circle(35.5, 13.5, 7.2, '#8A5A3A');
        $g->circle(12.5, 13.5, 6.0, '#C58E5D');
        $g->circle(35.5, 13.5, 6.0, '#C58E5D');
        $g->circle(13.6, 13.8, 3.2, '#EBC49B');
        $g->circle(34.4, 13.8, 3.2, '#EBC49B');
        // 头
        $g->ellipse(24, 24.5, 16.8, 14.6, '#8A5A3A');
        $g->ellipse(24, 24.5, 15.3, 13.2, '#C99262');
        // 腮红与吻部
        $g->ellipse(14.5, 29.2, 3.4, 1.9, '#EFA391');
        $g->ellipse(33.5, 29.2, 3.4, 1.9, '#EFA391');
        $g->ellipse(24, 29.2, 8.8, 6.9, '#F2D6A8');
        // 眼睛
        $g->ellipse(17.5, 23.6, 2.0, 2.5, '#3F2A1D');
        $g->ellipse(30.5, 23.6, 2.0, 2.5, '#3F2A1D');
        $g->set(17, 22, '#FFF8EA');
        $g->set(30, 22, '#FFF8EA');
        // 鼻子与嘴
        $g->ellipse(24, 27.4, 2.8, 2.2, '#4A2E22');
        $g->set(23, 26, '#8A5A3A');
        $g->line(24, 29.4, 24, 31.2, '#5A3A2A', 1.1);
        $g->line(24, 31.2, 21.2, 32.6, '#5A3A2A', 1.0);
        $g->line(24, 31.2, 26.8, 32.6, '#5A3A2A', 1.0);
        // 小爪子与爱心
        $g->ellipse(18.0, 42.0, 4.4, 3.1, '#8A5A3A');
        $g->ellipse(30.0, 42.0, 4.4, 3.1, '#8A5A3A');
        $g->ellipse(18.0, 42.0, 3.4, 2.3, '#C99262');
        $g->ellipse(30.0, 42.0, 3.4, 2.3, '#C99262');
        $g->line(17.2, 41.6, 17.2, 43.0, '#8A5A3A', 0.7);
        $g->line(19.0, 41.6, 19.0, 43.0, '#8A5A3A', 0.7);
        $g->line(29.0, 41.6, 29.0, 43.0, '#8A5A3A', 0.7);
        $g->line(30.8, 41.6, 30.8, 43.0, '#8A5A3A', 0.7);
        $g->heart(24, 42.6, 4.6, '#8F3F46');
        $g->heart(24, 42.6, 3.8, '#EF7E7A');
        $g->circle(22.4, 41.4, 0.8, '#FFD3C9');
        // 耳边小花
        $fx = 40.5;
        $fy = 8.0;
        foreach ([[0, -1.7], [1.7, 0], [0, 1.7], [-1.7, 0]] as [$dx, $dy]) {
            $g->circle($fx + $dx, $fy + $dy, 1.25, '#FFF9EE');
        }
        $g->circle($fx, $fy, 1.0, '#F2C86B');
        return $g->result();
    }

    private static function tulips(): array
    {
        $g = new PixelGrid(40, 48, '#F5EFE4');
        $d = '#E5D3BA';
        foreach ([[4, 6], [35, 5], [5, 20], [35, 36], [20, 4]] as [$x, $y]) {
            $g->circle($x, $y, 0.9, $d);
        }
        $g->sparkle(33, 9, 2, '#D9B88D');
        $g->sparkle(6, 40, 2, '#D9B88D');
        // 花茎
        $g->line(13, 19, 20, 41, '#5E8C5A', 2.0);
        $g->line(22, 18, 21, 41, '#5E8C5A', 2.0);
        $g->line(29, 22, 22, 41, '#5E8C5A', 2.0);
        // 叶子
        $g->leaf(19.5, 36, 9, 29.5, 3.2, '#7FA36B');
        $g->leaf(21, 38, 32, 31.5, 3.2, '#6E9660');
        $g->leaf(21, 40.5, 11.5, 38.5, 2.6, '#8DAD7A');
        $g->leaf(19.5, 33, 29, 26.5, 2.2, '#8DAD7A');
        // 牛皮纸包装
        $g->poly([[10, 27], [29.5, 27], [21.5, 45.5], [14, 36.5]], '#C49A6C');
        $g->poly([[11.5, 28], [28.2, 28], [21.5, 44], [15, 36.5]], '#DCB98B');
        $g->poly([[11.8, 28], [20.3, 28], [16.5, 36.8]], '#EAD0A9');
        $g->line(20.4, 28.2, 21.4, 43.6, '#B58A60', 1.2);
        // 麻绳与蝴蝶结
        $g->line(15, 31.6, 27, 31.6, '#9C5C3C', 1.5);
        $g->ellipse(17.2, 30.3, 2.2, 1.4, '#B06842');
        $g->ellipse(24.8, 30.3, 2.2, 1.4, '#B06842');
        $g->ellipse(17.2, 30.3, 1.2, 0.7, '#DCB98B');
        $g->ellipse(24.8, 30.3, 1.2, 0.7, '#DCB98B');
        $g->line(21, 31, 21, 37, '#9C5C3C', 1.0);
        // 左边粉色郁金香
        $g->poly([[7.8, 11], [10, 14], [13, 9.8], [16, 14], [18.2, 11], [18.2, 18], [13, 21.4], [7.8, 18]], '#D96F98');
        $g->poly([[9, 12], [10.5, 15], [13, 11], [15.5, 15], [17, 12], [17, 17.5], [13, 20], [9, 17.5]], '#F394B8');
        $g->line(13, 11.5, 13, 19, '#FBD0DF', 1.4);
        $g->line(10.5, 15, 11.5, 18.5, '#E27AA2', 0.8);
        $g->line(15.5, 15, 14.5, 18.5, '#E27AA2', 0.8);
        // 中间珊瑚红郁金香
        $g->poly([[16.8, 8], [19.5, 12], [22, 6.8], [24.5, 12], [27.2, 8], [27.2, 17], [22, 21.2], [16.8, 17]], '#C9515B');
        $g->poly([[18, 9], [20, 13], [22, 8], [24, 13], [26, 9], [26, 16.5], [22, 20], [18, 16.5]], '#EF6E70');
        $g->line(22, 8.5, 22, 19.5, '#F8B0AA', 1.5);
        $g->line(20, 13, 21, 18.5, '#D95B63', 0.8);
        $g->line(24, 13, 23, 18.5, '#D95B63', 0.8);
        // 右边奶黄郁金香
        $g->poly([[25, 14], [27.5, 17.2], [30, 13], [32.2, 17.2], [34, 14], [34, 21], [30, 24.2], [25, 21]], '#CE9E44');
        $g->poly([[26, 15], [28, 18], [30, 14], [32, 18], [33, 15], [33, 20.5], [30, 23.3], [26, 20.5]], '#F4C95D');
        $g->line(30, 14.5, 30, 22.5, '#FBE7A3', 1.3);
        $g->line(28, 18, 28.8, 21, '#D9A845', 0.8);
        $g->line(32, 18, 31.2, 21, '#D9A845', 0.8);
        return $g->result();
    }

    private static function lemonade(): array
    {
        $g = new PixelGrid(40, 48, '#E6F0E3');
        $d = '#D2E3CE';
        foreach ([[5, 6], [34, 7], [6, 19], [35, 39], [8, 35]] as [$x, $y]) {
            $g->circle($x, $y, 0.9, $d);
        }
        $g->sparkle(33, 28, 2, '#B7CFB0');
        $g->sparkle(6, 25, 1, '#B7CFB0');
        // 桌面阴影
        $g->ellipse(20, 44.3, 13, 2.3, '#CDDCC8');
        // 吸管（先画，后面被杯身/柠檬遮住底端）
        $g->line(26.5, 4, 20.5, 31, '#D95F52', 3.0);
        $g->line(26.5, 4, 20.5, 31, '#E56B5D', 2.0);
        for ($y = 7; $y <= 27; $y += 5) {
            $x = 26.5 + (20.5 - 26.5) * ($y - 4) / 27;
            $g->line($x - 1.2, $y + 0.4, $x + 1.2, $y - 0.5, '#FFF6EC', 1.7);
        }
        // 杯身轮廓与内胆
        $g->poly([[8.8, 14], [31.2, 14], [28.2, 41], [11.8, 41]], '#9BB8BC');
        $g->poly([[10.4, 15.4], [29.8, 15.4], [27.2, 39.7], [12.8, 39.7]], '#F1F8F6');
        // 柠檬汽水
        $g->poly([[10.2, 21.4], [29.3, 21.4], [27.1, 39.5], [12.9, 39.5]], '#F5D25A');
        $g->ellipse(19.6, 21.5, 9.6, 2.3, '#FBE38E');
        $g->ellipse(19.6, 38.6, 7.2, 1.2, '#EDC047');
        // 冰块
        $cube = static function (float $cx, float $cy, float $s) use ($g): void {
            $g->poly([[$cx - $s, $cy - $s + 1], [$cx + $s - 1, $cy - $s], [$cx + $s, $cy + $s - 1], [$cx - $s + 1, $cy + $s]], '#BFD8DC');
            $g->poly([[$cx - $s + 1, $cy - $s + 2], [$cx + $s - 2, $cy - $s + 1], [$cx + $s - 1, $cy + $s - 2], [$cx - $s + 2, $cy + $s - 1]], '#E3F2F3');
            $g->line($cx - $s + 2, $cy - $s + 2.4, $cx + $s - 2.4, $cy - $s + 1.6, '#FFFFFF', 0.8);
        };
        $cube(15.0, 25.8, 3.0);
        $cube(24.3, 28.2, 2.8);
        $cube(18.8, 33.4, 2.7);
        $cube(25.2, 35.0, 2.3);
        // 气泡
        foreach ([[14, 30.2, 1.1], [22.8, 23.8, 0.8], [16.2, 37.2, 0.8], [22.2, 39, 0.7], [25.6, 31.5, 0.7]] as [$x, $y, $r]) {
            $g->circle($x, $y, $r, '#FFFDF2');
        }
        // 杯口
        $g->ellipse(20, 14, 11.4, 3.7, '#9BB8BC');
        $g->ellipse(20, 13.9, 10.3, 2.7, '#F3FAF8');
        // 杯边高光
        $g->line(12.3, 20, 13.6, 35, '#FFFFFF', 1.1);
        // 薄荷叶
        $g->line(22.5, 13.2, 25, 8.2, '#4F8B60', 1.2);
        $g->leaf(24.2, 10.4, 28.5, 6.6, 2.0, '#5D9B6D');
        $g->leaf(23.2, 11.4, 18.2, 8.4, 2.0, '#76B184');
        $g->leaf(24.8, 9.4, 25.2, 4.8, 1.6, '#8CC496');
        // 柠檬片
        $slice = static function (float $cx, float $cy, float $r) use ($g): void {
            $g->circle($cx, $cy, $r + 0.8, '#D9A136');
            $g->circle($cx, $cy, $r, '#F2C94C');
            $g->circle($cx, $cy, $r - 1.2, '#FFF7DC');
            $g->circle($cx, $cy, $r - 2.0, '#F9DB63');
            for ($a = 0; $a < 8; $a++) {
                $ang = $a * M_PI / 4 + 0.2;
                $g->line($cx + cos($ang) * 1.0, $cy + sin($ang) * 1.0, $cx + cos($ang) * ($r - 1.7), $cy + sin($ang) * ($r - 1.7), '#FFF7DC', 0.9);
            }
            $g->circle($cx, $cy, 0.9, '#FFF7DC');
        };
        $slice(30.8, 15.2, 6.0);
        $slice(9.2, 14.8, 4.0);
        // 小装饰
        $g->circle(4.5, 41, 1.2, '#F4C95D');
        $g->circle(35.5, 44, 1.0, '#F2A6A0');
        return $g->result();
    }

    private static function rainbow(): array
    {
        $g = new PixelGrid(48, 40, '#CFE3EC');
        $bg = '#CFE3EC';
        $d = '#BDD7E3';
        foreach ([[5, 5], [42, 4], [6, 36], [42, 37], [24, 4], [3, 20], [44, 18]] as [$x, $y]) {
            $g->circle($x, $y, 0.9, $d);
        }
        // 彩虹拱
        $bands = [
            [19.2, '#EF8580'],
            [16.9, '#F5A25B'],
            [14.6, '#F4D56E'],
            [12.3, '#93C28D'],
            [10.0, '#7BB6D6'],
            [7.7, '#A397D6'],
        ];
        foreach ($bands as [$r, $c]) {
            $g->ellipse(24, 28.5, $r, $r, $c);
        }
        $g->ellipse(24, 28.5, 5.4, 5.4, $bg);
        // 只保留上半拱
        $g->rect(0, 29, 47, 39, $bg);
        // 云朵（先画灰蓝阴影，再叠白色）
        $clouds = [
            ['cx' => 10.5, 'main' => [10.5, 29.4, 7.8, 4.1], 'bumps' => [[6.4, 27.1, 3.5], [11.3, 25.8, 4.5], [15.6, 28.1, 3.4]]],
            ['cx' => 37.5, 'main' => [37.5, 29.4, 7.8, 4.1], 'bumps' => [[33.4, 27.1, 3.5], [38.3, 25.8, 4.5], [42.4, 28.1, 3.4]]],
        ];
        foreach ($clouds as $cl) {
            $g->ellipse($cl['main'][0], $cl['main'][1] + 1.3, $cl['main'][2], $cl['main'][3], '#A9C5D4');
            foreach ($cl['bumps'] as [$x, $y, $r]) {
                $g->circle($x, $y + 1.3, $r, '#A9C5D4');
            }
        }
        foreach ($clouds as $cl) {
            $g->ellipse($cl['main'][0], $cl['main'][1], $cl['main'][2], $cl['main'][3], '#FFFDF8');
            foreach ($cl['bumps'] as [$x, $y, $r]) {
                $g->circle($x, $y, $r, '#FFFDF8');
            }
            $g->ellipse($cl['main'][0] - 1.2, $cl['main'][1] - 1.0, 3.8, 1.6, '#FFFFFF');
        }
        // 小星星
        $g->sparkle(7.5, 8.5, 2, '#F4D56E');
        $g->sparkle(40.5, 8, 2, '#F4D56E');
        $g->sparkle(34, 5, 1, '#FFFDF8');
        $g->sparkle(13, 4, 1, '#FFFDF8');
        $g->circle(24, 36.5, 1.3, '#F4D56E');
        $g->circle(17, 34.5, 1.0, '#EF8580');
        $g->circle(31, 35.5, 1.0, '#93C28D');
        $g->circle(10, 34, 0.9, '#A397D6');
        $g->sparkle(39, 34, 1, '#F5A25B');
        return $g->result();
    }

    private static function cat(): array
    {
        $g = new PixelGrid(48, 48, '#F7E9DA');
        $d = '#E9D3BD';
        foreach ([[5, 7], [42, 6], [5, 25], [42, 22], [6, 40], [41, 41], [33, 4]] as [$x, $y]) {
            $g->circle($x, $y, 0.9, $d);
        }
        $g->sparkle(6, 15, 2, '#D9B792');
        $g->sparkle(41, 34, 2, '#D9B792');
        // 耳朵
        $g->poly([[7.5, 24], [9, 7.5], [22, 15]], '#A85D30');
        $g->poly([[40.5, 24], [39, 7.5], [26, 15]], '#A85D30');
        $g->poly([[11, 21], [11.5, 12], [19, 16.5]], '#EEA95C');
        $g->poly([[37, 21], [36.5, 12], [29, 16.5]], '#EEA95C');
        $g->poly([[12.5, 18], [13, 14.5], [16.5, 16.8]], '#F2ADA8');
        $g->poly([[35.5, 18], [35, 14.5], [31.5, 16.8]], '#F2ADA8');
        // 头
        $g->ellipse(24, 26, 16.6, 14.2, '#A85D30');
        $g->ellipse(24, 26, 15.2, 12.8, '#EEA95C');
        // 额头与脸侧条纹
        $g->line(20, 16.2, 20.5, 20, '#CE793A', 2.0);
        $g->line(24, 15.2, 24, 19.2, '#CE793A', 2.2);
        $g->line(28, 16.2, 27.5, 20, '#CE793A', 2.0);
        $g->line(12.5, 21, 15.5, 24, '#CE793A', 1.8);
        $g->line(35.5, 21, 32.5, 24, '#CE793A', 1.8);
        // 腮红
        $g->ellipse(13.2, 31.6, 3.2, 1.8, '#F3A59E');
        $g->ellipse(34.8, 31.6, 3.2, 1.8, '#F3A59E');
        // 吻部
        $g->ellipse(20.8, 32.0, 4.3, 3.4, '#FFF6E8');
        $g->ellipse(27.2, 32.0, 4.3, 3.4, '#FFF6E8');
        // 眼睛
        $g->ellipse(17.3, 26.5, 2.0, 2.9, '#3F2A1D');
        $g->ellipse(30.7, 26.5, 2.0, 2.9, '#3F2A1D');
        $g->set(17, 25, '#FFF9EE');
        $g->set(30, 25, '#FFF9EE');
        $g->set(18, 27, '#8B5E3C');
        $g->set(31, 27, '#8B5E3C');
        // 鼻子与嘴
        $g->ellipse(24, 30.0, 1.9, 1.5, '#E57F84');
        $g->set(23, 29, '#F8B8B4');
        $g->line(24, 31.4, 24, 32.6, '#5B3B2A', 1.0);
        $g->line(24, 32.6, 21.8, 34.0, '#5B3B2A', 0.9);
        $g->line(24, 32.6, 26.2, 34.0, '#5B3B2A', 0.9);
        // 胡须
        $w = '#6E4C36';
        $g->line(15, 31, 6, 29.5, $w, 0.8);
        $g->line(15, 32.5, 6, 32.5, $w, 0.8);
        $g->line(15.5, 34, 7, 36, $w, 0.8);
        $g->line(33, 31, 42, 29.5, $w, 0.8);
        $g->line(33, 32.5, 42, 32.5, $w, 0.8);
        $g->line(32.5, 34, 41, 36, $w, 0.8);
        // 前爪
        $g->ellipse(17.5, 42.5, 5.3, 3.7, '#A85D30');
        $g->ellipse(30.5, 42.5, 5.3, 3.7, '#A85D30');
        $g->ellipse(17.5, 42.5, 4.2, 2.7, '#EEA95C');
        $g->ellipse(30.5, 42.5, 4.2, 2.7, '#EEA95C');
        $g->line(16.5, 41.6, 16.5, 43.4, '#A85D30', 0.7);
        $g->line(18.5, 41.6, 18.5, 43.4, '#A85D30', 0.7);
        $g->line(29.5, 41.6, 29.5, 43.4, '#A85D30', 0.7);
        $g->line(31.5, 41.6, 31.5, 43.4, '#A85D30', 0.7);
        return $g->result();
    }

    private static function mushroom(): array
    {
        $g = new PixelGrid(48, 48, '#E4EEDC');
        $d = '#D2E2C7';
        foreach ([[5, 6], [42, 5], [6, 17], [43, 16], [12, 5], [36, 4], [4, 35]] as [$x, $y]) {
            $g->circle($x, $y, 0.9, $d);
        }
        $g->sparkle(8, 11, 2, '#C4D9B4');
        $g->sparkle(40, 9, 2, '#C4D9B4');
        // 草地
        $g->ellipse(24, 42.5, 21.5, 5.6, '#AFCA93');
        $g->ellipse(24, 41.8, 19, 4.6, '#C4DBAA');
        // 小径
        $g->ellipse(24, 44.2, 4.2, 1.5, '#EADCC2');
        $g->ellipse(24, 46.2, 3.0, 1.1, '#EADCC2');
        // 小屋主体
        $g->roundRect(12.5, 23, 35.5, 43.6, 4.0, '#7B5A3F');
        $g->roundRect(14.0, 24.5, 34.0, 43.0, 3.5, '#F3E2C4');
        $g->roundRect(31.2, 27, 32.9, 41.5, 0.8, '#E4CBA5');
        // 圆窗
        foreach ([[18.2, 33.6], [29.8, 33.6]] as [$cx, $cy]) {
            $g->circle($cx, $cy, 3.2, '#7B5A3F');
            $g->circle($cx, $cy, 2.3, '#F7D778');
            $g->line($cx - 2.0, $cy, $cx + 2.0, $cy, '#7B5A3F', 0.8);
            $g->line($cx, $cy - 2.0, $cx, $cy + 2.0, '#7B5A3F', 0.8);
        }
        // 拱门
        $g->roundRect(19.8, 30.8, 28.2, 43.2, 3.4, '#7B5A3F');
        $g->roundRect(21.0, 32.0, 27.0, 43.2, 2.9, '#B87C4E');
        $g->line(22.2, 33.4, 22.2, 41.8, '#CF9565', 1.0);
        $g->circle(25.8, 37.4, 1.0, '#F2C86B');
        // 蘑菇伞盖
        $g->dome(24, 27, 21.5, 18.0, '#8B3D34');
        $g->dome(24, 26, 19.7, 16.0, '#E96A5B');
        // 伞盖高光与圆点
        $g->dome(24, 25, 16.5, 12.8, '#EE7869');
        foreach ([[13.2, 19.6, 3.2, 2.8], [24, 15.0, 4.3, 3.2], [34.8, 20.0, 3.6, 3.0], [19.3, 23.4, 1.8, 1.4], [31.0, 23.0, 1.8, 1.5], [39.4, 23.6, 1.2, 1.0]] as [$cx, $cy, $rx, $ry]) {
            $g->ellipse($cx, $cy, $rx, $ry, '#FFF3DC');
        }
        $g->ellipse(22.6, 14.2, 1.4, 1.0, '#FFFAF0');
        $g->ellipse(12.0, 18.8, 1.2, 0.9, '#FFFAF0');
        $g->ellipse(33.4, 19.0, 1.2, 0.9, '#FFFAF0');
        // 小蘑菇
        $g->roundRect(7.2, 39.5, 9.6, 43.2, 0.8, '#F3E2C4');
        $g->dome(8.4, 39.6, 4.6, 3.2, '#8B3D34');
        $g->dome(8.4, 39.2, 3.7, 2.5, '#E96A5B');
        $g->circle(7.2, 38.2, 0.8, '#FFF3DC');
        $g->circle(9.8, 38.8, 0.7, '#FFF3DC');
        // 小草与花
        $grass = '#7FA36B';
        foreach ([[4, 44], [13, 44], [35, 44], [43, 42]] as [$x, $y]) {
            $g->line($x, $y + 1, $x - 1, $y - 2, $grass, 0.9);
            $g->line($x + 1.5, $y + 1, $x + 1.2, $y - 2.5, $grass, 0.9);
        }
        $flower = static function (float $x, float $y, string $petal, string $center) use ($g): void {
            foreach ([[0, -1.4], [1.4, 0], [0, 1.4], [-1.4, 0]] as [$dx, $dy]) {
                $g->circle($x + $dx, $y + $dy, 1.0, $petal);
            }
            $g->circle($x, $y, 0.9, $center);
        };
        $flower(40.5, 42.2, '#FFF9EE', '#F2C86B');
        $flower(39.0, 45.2, '#F7C5D0', '#F2C86B');
        $flower(12.2, 46.2, '#FFF9EE', '#F2C86B');
        $flower(5.0, 41.0, '#F7C5D0', '#F2C86B');
        return $g->result();
    }

    private static function cake(): array
    {
        $g = new PixelGrid(44, 44, '#F7EFE2');
        $d = '#E9D8C1';
        foreach ([[5, 6], [38, 6], [5, 16], [39, 17], [7, 29], [38, 27], [21, 4]] as [$x, $y]) {
            $g->circle($x, $y, 0.9, $d);
        }
        $g->sparkle(6, 21, 2, '#D9BD99');
        $g->sparkle(38, 32, 2, '#D9BD99');
        // 盘子
        $g->ellipse(22, 39.6, 19, 4.4, '#E3D4BF');
        $g->ellipse(22, 37.6, 18.2, 5.0, '#B5CCD2');
        $g->ellipse(22, 36.8, 17.0, 4.3, '#F8FBFA');
        $g->ellipse(22, 38.0, 11.0, 2.2, '#EAF2F2');
        // 蛋糕体
        $g->roundRect(8.8, 18.0, 35.2, 36.2, 3.2, '#5C7746');
        $g->roundRect(10.2, 31.6, 33.8, 35.2, 1.2, '#8EAD67');
        $g->roundRect(10.2, 29.6, 33.8, 31.7, 0.5, '#FFF7E6');
        $g->roundRect(10.2, 26.2, 33.8, 29.7, 0.5, '#9DBF77');
        $g->roundRect(10.2, 24.2, 33.8, 26.3, 0.5, '#FFF7E6');
        $g->roundRect(10.2, 18.8, 33.8, 24.3, 2.2, '#B5D38F');
        // 抹茶海绵气孔
        foreach ([[14, 33.2], [20, 34.0], [28, 33.0], [16, 28.2], [27, 28.0], [31, 27.6], [14, 22.0], [30, 21.2], [18, 21.8]] as [$x, $y]) {
            $g->circle($x, $y, 0.6, '#86A560');
        }
        $g->circle(24, 22.8, 0.6, '#A1C07C');
        // 奶油球
        foreach ([[12.8, 19.0], [31.2, 19.0]] as [$cx, $cy]) {
            $g->ellipse($cx, $cy, 3.9, 3.0, '#E3D2BC');
            $g->ellipse($cx, $cy - 0.7, 3.4, 2.5, '#FFF8EC');
            $g->circle($cx - 0.8, $cy - 1.6, 0.9, '#FFFFFF');
        }
        // 顶部草莓
        $g->ellipse(22, 14.6, 5.9, 5.2, '#9E3E45');
        $g->poly([[17, 15.6], [27, 15.6], [22, 21.4]], '#9E3E45');
        $g->ellipse(22, 14.6, 5.0, 4.3, '#EE6B6B');
        $g->poly([[18, 16], [26, 16], [22, 20.4]], '#EE6B6B');
        $g->leaf(22, 10.6, 16.3, 8.4, 1.7, '#5F9558');
        $g->leaf(22, 10.6, 27.7, 8.4, 1.7, '#5F9558');
        $g->leaf(22, 10.6, 22, 6.4, 1.6, '#7BB26F');
        $g->leaf(22, 10.6, 18.4, 6.8, 1.3, '#7BB26F');
        $g->leaf(22, 10.6, 25.6, 6.8, 1.3, '#6BA362');
        foreach ([[20, 13.2], [23.6, 14.6], [20.8, 16.8], [24.2, 17.6], [22.2, 18.8]] as [$x, $y]) {
            $g->set((int) $x, (int) $y, '#FFE1A0');
        }
        $g->circle(19.4, 12.4, 0.8, '#F9B0AA');
        // 薄荷点缀
        $g->leaf(16.8, 23.2, 14.2, 20.2, 1.5, '#6FA05E');
        $g->leaf(27.2, 23.2, 29.8, 20.2, 1.5, '#6FA05E');
        // 小星星
        $g->sparkle(8, 8, 2, '#F2C86B');
        $g->sparkle(35, 10, 1, '#F2C86B');
        return $g->result();
    }

    private static function persimmon(): array
    {
        $g = new PixelGrid(40, 40, '#F5EEE1');
        $d = '#E8D7C0';
        foreach ([[5, 5], [34, 5], [5, 18], [36, 15], [5, 32], [16, 4]] as [$x, $y]) {
            $g->circle($x, $y, 0.9, $d);
        }
        $g->sparkle(6, 8, 2, '#D9BE98');
        $g->sparkle(35, 34, 2, '#D9BE98');
        // 地面阴影
        $g->ellipse(23, 37.5, 15.5, 2.5, '#E7DBC6');
        // 枝条
        $g->line(6, 11.2, 14, 10.2, '#6E4A35', 2.2);
        $g->line(14, 10.2, 24, 8.8, '#6E4A35', 2.0);
        $g->line(24, 8.8, 31.5, 5.2, '#6E4A35', 1.6);
        // 大柿子
        $g->ellipse(20, 23.8, 13.0, 11.2, '#AE622C');
        $g->ellipse(20, 23.8, 11.8, 10.0, '#F19943');
        $g->ellipse(16.4, 20.8, 4.8, 3.3, '#F8C47D');
        $g->ellipse(15.6, 19.8, 2.2, 1.3, '#FCE0B2');
        $g->leaf(20, 14.2, 9.2, 12.2, 2.1, '#68865A');
        $g->leaf(20, 14.2, 30.8, 12.2, 2.1, '#68865A');
        $g->leaf(20, 14.2, 15.0, 9.8, 1.8, '#7C9A66');
        $g->leaf(20, 14.2, 25.6, 9.4, 1.8, '#7C9A66');
        $g->leaf(20, 14.2, 20.0, 10.0, 1.8, '#5A7850');
        $g->ellipse(20, 14.5, 2.3, 1.7, '#6B4A35');
        // 小柿子
        $g->ellipse(32, 31.6, 7.4, 6.4, '#AE622C');
        $g->ellipse(32, 31.6, 6.4, 5.5, '#F4A551');
        $g->ellipse(29.8, 29.7, 2.4, 1.7, '#FAD08B');
        $g->leaf(32, 26.4, 27.4, 25.5, 1.3, '#68865A');
        $g->leaf(32, 26.4, 36.6, 25.5, 1.3, '#68865A');
        $g->leaf(32, 26.4, 32.0, 23.6, 1.2, '#7C9A66');
        $g->leaf(32, 26.4, 29.0, 23.8, 1.0, '#5A7850');
        $g->ellipse(32, 26.6, 1.2, 0.9, '#6B4A35');
        // 小叶子与点缀
        $g->leaf(12, 38.5, 7.5, 35.8, 1.6, '#7C9A66');
        $g->sparkle(36, 20, 1, '#F2C86B');
        $g->circle(8.5, 28, 1.0, '#F2A6A0');
        $g->sparkle(33, 10, 1, '#F2C86B');
        return $g->result();
    }

    private static function milk(): array
    {
        $g = new PixelGrid(40, 48, '#F6E7E1');
        $d = '#EBD2C9';
        foreach ([[5, 6], [35, 6], [5, 18], [35, 22], [5, 36], [35, 42], [19, 4]] as [$x, $y]) {
            $g->circle($x, $y, 0.9, $d);
        }
        $g->sparkle(7, 28, 2, '#DDBFB4');
        $g->sparkle(33, 14, 2, '#DDBFB4');
        // 地面阴影
        $g->ellipse(20, 43.5, 13.5, 2.4, '#E8D1C9');
        // 吸管
        $g->line(25.2, 17, 29.0, 4.2, '#D95F52', 2.8);
        $g->line(25.2, 17, 29.0, 4.2, '#E56B5D', 1.9);
        for ($y = 6; $y <= 12; $y += 3) {
            $x = 25.2 + (29.0 - 25.2) * ($y - 17) / (4.2 - 17);
            $g->line($x - 1.2, $y + 0.4, $x + 1.2, $y - 0.4, '#FFF6EC', 1.5);
        }
        // 纸盒
        $g->poly([[10, 16], [20, 7], [30, 16], [30, 41.2], [10, 41.2]], '#A97460');
        $g->poly([[11.2, 16.4], [20, 8.5], [28.8, 16.4], [28.8, 39.9], [11.2, 39.9]], '#FFF8EE');
        // 屋顶折线
        $g->line(10.5, 16.2, 29.5, 16.2, '#D8B8A5', 1.1);
        $g->poly([[20, 8.6], [23.6, 12.0], [20, 16.6], [16.7, 12.0]], '#F3DDD0');
        $g->line(16.9, 12.0, 23.4, 12.0, '#D8B8A5', 0.9);
        $g->line(20, 8.8, 20, 16.4, '#D8B8A5', 0.9);
        // 粉色标签
        $g->rect(11.6, 24.6, 28.4, 34.6, '#F4A9B8');
        $g->line(11.6, 24.6, 28.4, 24.6, '#FFF8EE', 1.0);
        $g->line(11.6, 34.6, 28.4, 34.6, '#FFF8EE', 1.0);
        $g->line(14.5, 26.2, 14.5, 33.0, '#F9C6D0', 0.9);
        $g->line(25.5, 26.2, 25.5, 33.0, '#F9C6D0', 0.9);
        // 标签上的草莓
        $g->ellipse(20, 29.8, 3.8, 3.4, '#C64C58');
        $g->poly([[16.6, 31], [23.4, 31], [20, 35.7]], '#C64C58');
        $g->ellipse(20, 29.8, 3.0, 2.7, '#F06972');
        $g->poly([[17.3, 31], [22.7, 31], [20, 34.6]], '#F06972');
        $g->leaf(20, 26.8, 16.2, 25.0, 1.2, '#5D9558');
        $g->leaf(20, 26.8, 23.8, 25.0, 1.2, '#5D9558');
        $g->leaf(20, 26.8, 20, 23.8, 1.1, '#78AD6C');
        foreach ([[19, 29], [21, 30], [20, 32]] as [$x, $y]) {
            $g->set($x, $y, '#FFE3A8');
        }
        $g->circle(18.8, 28.8, 0.8, '#FBD0D0');
        // 小爱心与横线
        $g->heart(15.2, 30.4, 1.5, '#FFF0F2');
        $g->heart(24.8, 30.2, 1.5, '#FFF0F2');
        $g->line(14.5, 37.2, 25.5, 37.2, '#E5C8BD', 0.9);
        $g->line(16.5, 38.5, 23.5, 38.5, '#E5C8BD', 0.9);
        // 周围小装饰
        $g->heart(7.5, 12.5, 1.7, '#F2A0A0');
        $g->heart(33.2, 32.5, 1.5, '#E9B65A');
        $g->circle(5.2, 39.2, 1.0, '#F4C95D');
        $g->circle(34.2, 38.6, 1.0, '#F2A6A0');
        return $g->result();
    }

    private static function letter(): array
    {
        $g = new PixelGrid(32, 32, '#F6EEE4');
        $d = '#E9D8C4';
        foreach ([[3, 4], [27, 4], [4, 15], [27, 16], [4, 27], [27, 27]] as [$x, $y]) {
            $g->circle($x, $y, 0.8, $d);
        }
        // 阴影与信封
        $g->roundRect(4.5, 10.4, 27.9, 24.8, 2.2, '#E3D2BE');
        $g->roundRect(4, 9.5, 27.5, 24.0, 2.2, '#8A5F45');
        $g->roundRect(5.2, 10.7, 26.3, 23.0, 1.5, '#FFF9EE');
        // 封口折线
        $g->line(5.8, 11.5, 16, 18.6, '#C9A78C', 1.2);
        $g->line(25.8, 11.5, 16, 18.6, '#C9A78C', 1.2);
        $g->line(5.8, 22.4, 12.5, 17.0, '#D8BDA6', 1.0);
        $g->line(25.8, 22.4, 19.5, 17.0, '#D8BDA6', 1.0);
        // 爱心封蜡
        $g->heart(16, 17.8, 4.8, '#B44C56');
        $g->heart(16, 17.8, 4.0, '#F07F7A');
        $g->circle(14.0, 16.0, 0.8, '#FFD3C9');
        // 小装饰
        $g->heart(7.2, 6.6, 1.7, '#F2A0A0');
        $g->heart(25.2, 6.4, 1.4, '#E9B65A');
        $g->sparkle(21.5, 4.8, 1, '#C99A6A');
        $g->sparkle(10.6, 4.6, 1, '#C99A6A');
        return $g->result();
    }
}
