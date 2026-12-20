<?php
declare(strict_types=1);

namespace Pindou;

/**
 * HTTP 侧向 WebSocket 进程推送已落库的实时事件。
 * 实时服务不可用时静默返回 false，前端会自动降级为轮询。
 */
final class Realtime
{
    public static function publish(string $room, array $event): bool
    {
        $host = (string) App::config('ws_host', '127.0.0.1');
        $port = (int) App::config('ws_port', 8081);
        $sock = @stream_socket_client("tcp://{$host}:{$port}", $errno, $errstr, 0.25);
        if (!$sock) {
            return false;
        }
        stream_set_timeout($sock, 0, 400000);
        $body = json_encode(['room' => $room, 'event' => $event], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $secret = hash_hmac('sha256', 'publish', App::secret());
        $request = "POST /publish HTTP/1.1\r\n"
            . "Host: {$host}:{$port}\r\n"
            . "Content-Type: application/json\r\n"
            . "X-Pindou-Secret: {$secret}\r\n"
            . 'Content-Length: ' . strlen($body) . "\r\n"
            . "Connection: close\r\n\r\n"
            . $body;
        @fwrite($sock, $request);
        @stream_get_contents($sock);
        fclose($sock);
        return true;
    }
}
