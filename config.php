<?php
/**
 * 豆纸铺 · 全局配置
 * 所有可写目录都在 D:\Pdou 内，不向系统盘写任何运行产物。
 */
$root = __DIR__;
// 可用 PINDOU_STORAGE 指定独立的数据目录（便于多站点部署与隔离测试），默认仍在项目内
$storage = getenv('PINDOU_STORAGE') ?: ($root . DIRECTORY_SEPARATOR . 'storage');

return [
    'root' => $root,
    'storage' => $storage,
    'db' => $storage . DIRECTORY_SEPARATOR . 'pindou.sqlite',
    'users_dir' => $storage . DIRECTORY_SEPARATOR . 'users',
    'tmp_dir' => $storage . DIRECTORY_SEPARATOR . 'tmp',
    'log_dir' => $storage . DIRECTORY_SEPARATOR . 'logs',

    // 站点信息（可在管理员后台修改，并保存在 settings 表中）
    'site_name' => '豆纸铺',
    'site_tagline' => '把喜欢的瞬间，拼成一颗一颗的小确幸',

    // 站点与实时服务
    'host' => getenv('PINDOU_HOST') ?: '127.0.0.1',
    'port' => (int) (getenv('PINDOU_PORT') ?: 8188),
    'ws_host' => getenv('PINDOU_WS_HOST') ?: '127.0.0.1',
    'ws_port' => (int) (getenv('PINDOU_WS_PORT') ?: 8081),
    // 部署到反向代理后可显式指定对外 WebSocket 地址，例如 wss://pindou.example.com/ws
    'ws_public_url' => getenv('PINDOU_WS_URL') ?: '',
    // HTTPS 反向代理 / 隧道（如 Cloudflare Tunnel）下自动改用同源 wss://域名/ws；设为 0 可关闭
    'ws_same_origin' => getenv('PINDOU_WS_SAME_ORIGIN') !== '0',

    // 配额限制
    'quota_bytes' => 100 * 1024 * 1024,
    'max_upload_bytes' => 8 * 1024 * 1024,
    'max_dimension' => 128,
    'min_dimension' => 8,
    'ws_ticket_ttl' => 8 * 3600,
];
