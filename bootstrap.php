<?php
declare(strict_types=1);

define('PINDOU_ROOT', __DIR__);

$GLOBALS['pindou_config'] = require __DIR__ . '/config.php';

date_default_timezone_set('Asia/Shanghai');
mb_internal_encoding('UTF-8');

// 运行期临时文件全部收拢到项目目录
$tmp = $GLOBALS['pindou_config']['tmp_dir'];
if (!is_dir($tmp)) {
    @mkdir($tmp, 0775, true);
}
@ini_set('sys_temp_dir', $tmp);
@ini_set('upload_tmp_dir', $tmp);
@ini_set('session.save_path', $GLOBALS['pindou_config']['storage'] . DIRECTORY_SEPARATOR . 'sessions');

spl_autoload_register(static function (string $class): void {
    $prefix = 'Pindou\\';
    if (!str_starts_with($class, $prefix)) {
        return;
    }
    $relative = substr($class, strlen($prefix));
    $file = PINDOU_ROOT . '/src/' . str_replace('\\', '/', $relative) . '.php';
    if (is_file($file)) {
        require $file;
    }
});

require_once PINDOU_ROOT . '/src/App.php';
Pindou\App::boot($GLOBALS['pindou_config']);
