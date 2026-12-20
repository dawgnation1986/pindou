<?php
declare(strict_types=1);

/**
 * 豆纸铺 · 实时协作服务（纯 PHP，无第三方依赖）
 *
 * 监听 127.0.0.1:8081：
 *   GET  /ws        WebSocket：在线成员、光标、在线状态
 *   POST /publish   内部事件推送：把 REST 已落库的 op / chat 事件广播给房间成员
 *
 * 聊天与图纸改动都以 HTTP + SQLite 为唯一权威来源，本进程只负责低延迟广播。
 * 即使它没有启动，前端也会自动降级为轮询。
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("CLI only\n");
}

require dirname(__DIR__) . '/bootstrap.php';

use Pindou\App;

$host = (string) App::config('ws_host', '127.0.0.1');
$port = (int) App::config('ws_port', 8081);
$context = stream_context_create(['socket' => ['so_reuseaddr' => true]]);
$server = @stream_socket_server("tcp://{$host}:{$port}", $errno, $errstr, STREAM_SERVER_BIND | STREAM_SERVER_LISTEN, $context);
if (!$server) {
    fwrite(STDERR, "[collab] 无法监听 tcp://{$host}:{$port}：{$errstr} ({$errno})\n");
    exit(1);
}
stream_set_blocking($server, false);

echo '[collab] 实时协作服务已启动：ws://' . $host . ':' . $port . "/ws\n";
echo '[collab] 提示：保持此窗口开启；关闭后画室会自动切换为轮询同步。' . "\n";

/** @var array<int,array<string,mixed>> $clients */
$clients = [];
/** @var array<string,array<int,bool>> $rooms */
$rooms = [];
/** @var array<int,int> $sockMap */
$sockMap = [];
$nextConnId = 1;
$lastPing = time();

function logLine(string $msg): void
{
    echo '[' . date('H:i:s') . '] ' . $msg . "\n";
}

function wsFrame(string $payload, int $opcode = 0x1): string
{
    $len = strlen($payload);
    $head = chr(0x80 | ($opcode & 0x0F));
    if ($len <= 125) {
        $head .= chr($len);
    } elseif ($len <= 65535) {
        $head .= chr(126) . pack('n', $len);
    } else {
        $head .= chr(127) . pack('J', $len);
    }
    return $head . $payload;
}

function writeAll($sock, string $data): bool
{
    $total = strlen($data);
    $written = 0;
    $tries = 0;
    while ($written < $total) {
        $n = @fwrite($sock, substr($data, $written));
        if ($n === false || $n === 0) {
            if (++$tries > 80) {
                return false;
            }
            usleep(8000);
            continue;
        }
        $written += $n;
        $tries = 0;
    }
    return true;
}

function wsSend($sock, array|string $payload, int $opcode = 0x1): bool
{
    $data = is_string($payload) ? $payload : json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    return writeAll($sock, wsFrame($data, $opcode));
}

function verifyTicket(string $ticket): ?array
{
    $parts = explode('.', $ticket);
    if (count($parts) !== 2) {
        return null;
    }
    [$encoded, $signature] = $parts;
    $expected = hash_hmac('sha256', $encoded, App::secret());
    if (!hash_equals($expected, $signature)) {
        return null;
    }
    $pad = strlen($encoded) % 4;
    if ($pad > 0) {
        $encoded .= str_repeat('=', 4 - $pad);
    }
    $payload = json_decode((string) base64_decode(strtr($encoded, '-_', '+/')), true);
    if (!is_array($payload) || (int) ($payload['exp'] ?? 0) < time()) {
        return null;
    }
    if (empty($payload['pid']) || empty($payload['client_id'])) {
        return null;
    }
    return $payload;
}

function presenceList(array $clients, array $rooms, string $room): array
{
    $list = [];
    $patternId = 0;
    if (preg_match('/^pattern:(\d+)$/', $room, $mm)) {
        $patternId = (int) $mm[1];
    }
    $controls = [];
    if ($patternId > 0) {
        try {
            foreach (\Pindou\Db::all('SELECT actor_key, muted, banned_until FROM room_controls WHERE pattern_id = ?', [$patternId]) as $row) {
                $controls[$row['actor_key']] = $row;
            }
        } catch (\Throwable $e) {
            $controls = [];
        }
    }
    foreach (array_keys($rooms[$room] ?? []) as $connId) {
        if (!isset($clients[$connId]) || empty($clients[$connId]['joined'])) {
            continue;
        }
        $c = $clients[$connId];
        $info = $c['info'] ?? [];
        $actorKey = (string) ($info['actor_key'] ?? '');
        $ctrl = $controls[$actorKey] ?? null;
        $list[] = [
            'cid' => $connId,
            'clientId' => $c['client_id'],
            'name' => $info['name'] ?? '拼豆搭子',
            'color' => $info['color'] ?? '#8FA36B',
            'role' => $info['role'] ?? 'guest',
            'avatar_url' => (string) ($info['avatar'] ?? ''),
            'actor_key' => $actorKey,
            'muted' => $ctrl ? ((int) $ctrl['muted'] === 1) : false,
            'cursor' => $c['cursor'] ?? null,
        ];
    }
    return $list;
}

function broadcast(array $clients, array $rooms, string $room, array $event, ?int $except = null): int
{
    if (empty($rooms[$room])) {
        return 0;
    }
    $payload = json_encode($event, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    $delivered = 0;
    foreach (array_keys($rooms[$room]) as $connId) {
        if ($connId === $except || !isset($clients[$connId]) || empty($clients[$connId]['joined'])) {
            continue;
        }
        if (wsSend($clients[$connId]['sock'], $payload)) {
            $delivered++;
        }
    }
    return $delivered;
}

function broadcastPresence(array $clients, array $rooms, string $room): void
{
    broadcast($clients, $rooms, $room, [
        'type' => 'presence',
        'room' => $room,
        'users' => presenceList($clients, $rooms, $room),
    ]);
}

function closeClient(array &$clients, array &$rooms, array &$sockMap, int $connId, string $reason = ''): void
{
    if (!isset($clients[$connId])) {
        return;
    }
    $client = $clients[$connId];
    $room = $client['room'] ?? null;
    if ($room !== null) {
        unset($rooms[$room][$connId]);
        if (empty($rooms[$room])) {
            unset($rooms[$room]);
        }
    }
    $sock = $client['sock'];
    @fclose($sock);
    unset($sockMap[(int) $sock], $clients[$connId]);
    if ($room !== null) {
        logLine('离开 ' . $room . ' · ' . ($client['info']['name'] ?? '?') . ($reason !== '' ? " ({$reason})" : ''));
        if (!empty($rooms[$room])) {
            broadcastPresence($clients, $rooms, $room);
        }
    }
}

function httpRespond($sock, int $status, array $body): void
{
    $text = $status === 200 ? 'OK' : ($status === 403 ? 'Forbidden' : ($status === 404 ? 'Not Found' : 'Bad Request'));
    $json = json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    $response = "HTTP/1.1 {$status} {$text}\r\n"
        . "Content-Type: application/json; charset=utf-8\r\n"
        . 'Content-Length: ' . strlen($json) . "\r\n"
        . "Connection: close\r\n\r\n"
        . $json;
    writeAll($sock, $response);
}

function handleText(array &$clients, array &$rooms, array &$sockMap, int $connId, string $payload): void
{
    if (!isset($clients[$connId])) {
        return;
    }
    $msg = json_decode($payload, true);
    if (!is_array($msg)) {
        return;
    }
    $type = (string) ($msg['type'] ?? '');
    $client = &$clients[$connId];

    if ($type === 'join') {
        if (!empty($client['joined'])) {
            return;
        }
        $info = verifyTicket((string) ($msg['ticket'] ?? ''));
        if (!$info) {
            wsSend($client['sock'], ['type' => 'error', 'error' => 'ticket_invalid', 'message' => '通行证已失效，请刷新页面重试']);
            return;
        }
        $room = 'pattern:' . (int) $info['pid'];
        $client['joined'] = true;
        $client['room'] = $room;
        $client['info'] = $info;
        $client['client_id'] = (string) $info['client_id'];
        $client['cursor'] = null;
        $rooms[$room][$connId] = true;
        wsSend($client['sock'], [
            'type' => 'joined',
            'cid' => $connId,
            'room' => $room,
            'clientId' => $client['client_id'],
            'users' => presenceList($clients, $rooms, $room),
        ]);
        logLine('加入 ' . $room . ' · ' . ($info['name'] ?? '?') . ' (' . ($info['role'] ?? 'guest') . ')');
        broadcastPresence($clients, $rooms, $room);
        return;
    }

    if (empty($client['joined'])) {
        return;
    }
    $room = (string) $client['room'];

    if ($type === 'cursor') {
        $x = (float) ($msg['x'] ?? -1);
        $y = (float) ($msg['y'] ?? -1);
        $client['cursor'] = ['x' => $x, 'y' => $y];
        $event = [
            'type' => 'cursor',
            'cid' => $connId,
            'clientId' => $client['client_id'],
            'x' => $x,
            'y' => $y,
            'name' => $client['info']['name'] ?? '拼豆搭子',
            'color' => $client['info']['color'] ?? '#8FA36B',
            'role' => $client['info']['role'] ?? 'guest',
        ];
        $encoded = json_encode($event, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        foreach (array_keys($rooms[$room] ?? []) as $other) {
            if ($other === $connId || !isset($clients[$other]) || empty($clients[$other]['joined'])) {
                continue;
            }
            wsSend($clients[$other]['sock'], $encoded);
        }
        return;
    }

    if ($type === 'ping') {
        wsSend($client['sock'], ['type' => 'pong', 't' => $msg['t'] ?? time()]);
        return;
    }

    if ($type === 'leave') {
        closeClient($clients, $rooms, $sockMap, $connId, 'leave');
        return;
    }
}

function processWsFrames(array &$clients, array &$rooms, array &$sockMap, int $connId): void
{
    if (!isset($clients[$connId])) {
        return;
    }
    $buf = (string) $clients[$connId]['buffer'];
    while (isset($clients[$connId])) {
        $bufLen = strlen($buf);
        if ($bufLen < 2) {
            break;
        }
        $b1 = ord($buf[0]);
        $b2 = ord($buf[1]);
        $fin = ($b1 & 0x80) !== 0;
        $opcode = $b1 & 0x0F;
        $masked = ($b2 & 0x80) !== 0;
        $len = $b2 & 0x7F;
        $offset = 2;
        if ($len === 126) {
            if ($bufLen < 4) {
                break;
            }
            $len = unpack('n', substr($buf, 2, 2))[1];
            $offset = 4;
        } elseif ($len === 127) {
            if ($bufLen < 10) {
                break;
            }
            $len = unpack('J', substr($buf, 2, 8))[1];
            $offset = 10;
        }
        if ($len > 2097152) {
            closeClient($clients, $rooms, $sockMap, $connId, 'frame too large');
            return;
        }
        $mask = '';
        if ($masked) {
            if ($bufLen < $offset + 4) {
                break;
            }
            $mask = substr($buf, $offset, 4);
            $offset += 4;
        }
        if ($bufLen < $offset + $len) {
            break;
        }
        $payload = substr($buf, $offset, $len);
        if ($masked && $len > 0) {
            $payload ^= substr(str_repeat($mask, (int) ceil($len / 4) + 1), 0, $len);
        }
        $buf = substr($buf, $offset + $len);

        if ($opcode === 0x8) {
            closeClient($clients, $rooms, $sockMap, $connId, 'client close');
            return;
        }
        if ($opcode === 0x9) {
            wsSend($clients[$connId]['sock'], $payload, 0xA);
            continue;
        }
        if ($opcode === 0xA) {
            continue;
        }
        if ($opcode === 0x1) {
            // 分片消息：按续帧拼接（多数浏览器单帧发完，这里做简单兼容）
            if (!$fin) {
                $clients[$connId]['frag'] = $payload;
                continue;
            }
            if (!empty($clients[$connId]['frag'])) {
                $payload = $clients[$connId]['frag'] . $payload;
                $clients[$connId]['frag'] = '';
            }
            if (isset($clients[$connId])) {
                handleText($clients, $rooms, $sockMap, $connId, $payload);
            }
        }
    }
    if (isset($clients[$connId])) {
        $clients[$connId]['buffer'] = $buf;
    }
}

/**
 * 处理连接上的 HTTP 阶段：升级 WebSocket 或接收内部 /publish。
 */
function processHttp(array &$clients, array &$rooms, array &$sockMap, int $connId): void
{
    if (!isset($clients[$connId])) {
        return;
    }
    $buf = (string) $clients[$connId]['buffer'];
    $headerEnd = strpos($buf, "\r\n\r\n");
    if ($headerEnd === false) {
        return;
    }
    $head = substr($buf, 0, $headerEnd);
    $rest = substr($buf, $headerEnd + 4);
    $lines = explode("\r\n", $head);
    $requestLine = (string) array_shift($lines);
    $parts = explode(' ', $requestLine);
    $method = strtoupper($parts[0] ?? 'GET');
    $path = (string) ($parts[1] ?? '/');
    $headers = [];
    foreach ($lines as $line) {
        $pos = strpos($line, ':');
        if ($pos === false) {
            continue;
        }
        $headers[strtolower(trim(substr($line, 0, $pos)))] = trim(substr($line, $pos + 1));
    }

    // 内部广播接口
    if ($method === 'POST' && str_starts_with($path, '/publish')) {
        $length = (int) ($headers['content-length'] ?? 0);
        if (strlen($rest) < $length) {
            return; // 等待完整请求体
        }
        $body = substr($rest, 0, $length);
        $expected = hash_hmac('sha256', 'publish', App::secret());
        if (!hash_equals($expected, (string) ($headers['x-pindou-secret'] ?? ''))) {
            httpRespond($clients[$connId]['sock'], 403, ['ok' => false, 'error' => 'forbidden']);
        } else {
            $data = json_decode($body, true);
            $room = is_array($data) ? (string) ($data['room'] ?? '') : '';
            $event = is_array($data) && is_array($data['event'] ?? null) ? $data['event'] : null;
            if ($room === '' || $event === null) {
                httpRespond($clients[$connId]['sock'], 400, ['ok' => false, 'error' => 'bad request']);
            } else {
                $delivered = broadcast($clients, $rooms, $room, $event);
                httpRespond($clients[$connId]['sock'], 200, ['ok' => true, 'delivered' => $delivered]);
            }
        }
        closeClient($clients, $rooms, $sockMap, $connId, 'publish done');
        return;
    }

    // WebSocket 升级
    $upgrade = strtolower((string) ($headers['upgrade'] ?? ''));
    if ($method === 'GET' && $upgrade === 'websocket' && isset($headers['sec-websocket-key'])) {
        $accept = base64_encode(sha1($headers['sec-websocket-key'] . '258EAFA5-E914-47DA-95CA-C5AB0DC85B11', true));
        $response = "HTTP/1.1 101 Switching Protocols\r\n"
            . "Upgrade: websocket\r\n"
            . "Connection: Upgrade\r\n"
            . "Sec-WebSocket-Accept: {$accept}\r\n\r\n";
        writeAll($clients[$connId]['sock'], $response);
        $clients[$connId]['phase'] = 'ws';
        $clients[$connId]['buffer'] = $rest;
        $clients[$connId]['last_seen'] = time();
        processWsFrames($clients, $rooms, $sockMap, $connId);
        return;
    }

    httpRespond($clients[$connId]['sock'], 404, ['ok' => false, 'error' => 'not found']);
    closeClient($clients, $rooms, $sockMap, $connId, 'bad http');
}

while (true) {
    $read = [$server];
    foreach ($clients as $client) {
        $read[] = $client['sock'];
    }
    $write = null;
    $except = null;
    $changed = @stream_select($read, $write, $except, 1);
    if ($changed === false) {
        usleep(20000);
        continue;
    }

    if (in_array($server, $read, true)) {
        while (($conn = @stream_socket_accept($server, 0)) !== false) {
            stream_set_blocking($conn, false);
            $connId = $nextConnId++;
            $clients[$connId] = [
                'sock' => $conn,
                'phase' => 'http',
                'buffer' => '',
                'joined' => false,
                'room' => null,
                'info' => null,
                'client_id' => null,
                'cursor' => null,
                'last_seen' => time(),
            ];
            $sockMap[(int) $conn] = $connId;
        }
    }

    foreach ($read as $sock) {
        if ($sock === $server) {
            continue;
        }
        $connId = $sockMap[(int) $sock] ?? null;
        if ($connId === null || !isset($clients[$connId])) {
            continue;
        }
        $data = @fread($sock, 65536);
        if ($data === '' || $data === false) {
            if (feof($sock)) {
                closeClient($clients, $rooms, $sockMap, $connId, 'eof');
            }
            continue;
        }
        $clients[$connId]['buffer'] .= $data;
        $clients[$connId]['last_seen'] = time();
        if (strlen($clients[$connId]['buffer']) > 4194304) {
            closeClient($clients, $rooms, $sockMap, $connId, 'buffer overflow');
            continue;
        }
        if ($clients[$connId]['phase'] === 'http') {
            processHttp($clients, $rooms, $sockMap, $connId);
        } else {
            processWsFrames($clients, $rooms, $sockMap, $connId);
        }
    }

    // 轻量心跳：25 秒给 WebSocket 客户端发一个 ping 帧，清理长时间失联的连接
    if (time() - $lastPing >= 25) {
        $lastPing = time();
        $now = time();
        foreach ($clients as $connId => $client) {
            if ($client['phase'] !== 'ws') {
                continue;
            }
            if ($now - (int) ($client['last_seen'] ?? $now) > 180) {
                closeClient($clients, $rooms, $sockMap, $connId, 'idle timeout');
                continue;
            }
            if (!wsSend($client['sock'], 'ping', 0x9)) {
                closeClient($clients, $rooms, $sockMap, $connId, 'ping failed');
            }
        }
    }
}
