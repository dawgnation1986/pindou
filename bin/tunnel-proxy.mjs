#!/usr/bin/env node
/**
 * 豆纸铺 · 单端口隧道代理（给 Cloudflare Tunnel 等反向代理用）
 *
 * 本地只监听一个端口，按请求类型分流：
 *   - 普通 HTTP 请求        -> 127.0.0.1:8188（Web 与 /api）
 *   - WebSocket 升级（/ws） -> 127.0.0.1:8081（实时协作服务）
 *
 * 这样 cloudflared 一条隧道只暴露这一个端口，手机打开 trycloudflare 地址时
 * 页面、接口和实时协作（wss://域名/ws）都能走同一个域名，
 * 后端 App::wsUrl() 检测到 HTTPS 反代会返回同源 wss://域名/ws。
 *
 * 运行：node bin/tunnel-proxy.mjs
 * 可用环境变量：TUNNEL_PROXY_PORT(默认 8190) / TUNNEL_WEB_PORT(8188) / TUNNEL_WS_PORT(8081)
 */
import http from 'node:http';
import net from 'node:net';

const LISTEN_HOST = process.env.TUNNEL_PROXY_HOST || '127.0.0.1';
const LISTEN_PORT = Number(process.env.TUNNEL_PROXY_PORT) || 8190;
const WEB_HOST = process.env.TUNNEL_WEB_HOST || '127.0.0.1';
const WEB_PORT = Number(process.env.TUNNEL_WEB_PORT) || 8188;
const WS_HOST = process.env.TUNNEL_WS_HOST || '127.0.0.1';
const WS_PORT = Number(process.env.TUNNEL_WS_PORT) || 8081;
// 默认按 HTTPS 隧道处理（Cloudflare / localhost.run 等）。纯 TCP 明文隧道（如 bore.pub）
// 用 TUNNEL_FORCE_HTTPS=0 启动：不补 X-Forwarded-Proto: https，并把 /api/config 的 ws_url
// 改写为当前 Host 同端口的 ws://Host/ws。
const FORCE_HTTPS = process.env.TUNNEL_FORCE_HTTPS !== '0';

const server = http.createServer((req, res) => {
  const headers = { ...req.headers };
  const remote = req.socket.remoteAddress || '';
  headers['x-forwarded-for'] = headers['x-forwarded-for'] ? `${headers['x-forwarded-for']}, ${remote}` : remote;
  if (remote) headers['x-real-ip'] = remote;
  // 经隧道域名访问时对外一定是 HTTPS：部分隧道（如 localhost.run）不传或传错
  // X-Forwarded-Proto，这里统一补齐，后端才会返回同源 wss://域名/ws 且 Cookie 带 Secure。
  // 直接用 http://127.0.0.1:8190 本机访问时不改，避免影响本地调试。
  const localHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(String(headers.host || ''));
  if (FORCE_HTTPS && !localHost) {
    headers['x-forwarded-proto'] = 'https';
  }
  const plainConfig = !FORCE_HTTPS && (req.method === 'GET') && String(req.url || '').startsWith('/api/config');
  if (plainConfig) headers['accept-encoding'] = 'identity';
  const proxyReq = http.request(
    { host: WEB_HOST, port: WEB_PORT, method: req.method, path: req.url, headers },
    (proxyRes) => {
      if (plainConfig) {
        const chunks = [];
        proxyRes.on('data', (c) => chunks.push(c));
        proxyRes.on('end', () => {
          let body = Buffer.concat(chunks).toString('utf8');
          try {
            const json = JSON.parse(body);
            json.ws_url = `ws://${headers.host}/ws`;
            body = JSON.stringify(json);
          } catch (err) {
            /* 非 JSON 原样返回 */
          }
          const outHeaders = { ...proxyRes.headers };
          delete outHeaders['content-encoding'];
          delete outHeaders['transfer-encoding'];
          outHeaders['content-length'] = Buffer.byteLength(body);
          res.writeHead(proxyRes.statusCode || 200, outHeaders);
          res.end(body);
        });
        return;
      }
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    }
  );
  proxyReq.on('error', (err) => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`豆纸铺 Web 服务暂时连不上（127.0.0.1:${WEB_PORT}）：${err.message}`);
  });
  req.on('aborted', () => proxyReq.destroy());
  req.pipe(proxyReq);
});

server.on('upgrade', (req, clientSocket, head) => {
  const isWs = String(req.url || '').startsWith('/ws');
  const targetHost = isWs ? WS_HOST : WEB_HOST;
  const targetPort = isWs ? WS_PORT : WEB_PORT;
  const upstream = net.connect(targetPort, targetHost, () => {
    let raw = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    }
    raw += '\r\n';
    upstream.write(raw);
    if (head && head.length) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  upstream.on('error', () => {
    try {
      clientSocket.destroy();
    } catch (err) {
      /* 忽略 */
    }
  });
  clientSocket.on('error', () => upstream.destroy());
});

server.on('clientError', (err, socket) => {
  try {
    socket.destroy();
  } catch (e) {
    /* 忽略 */
  }
});

server.listen(LISTEN_PORT, LISTEN_HOST, () => {
  console.log(
    `[tunnel-proxy] 监听 http://${LISTEN_HOST}:${LISTEN_PORT} -> HTTP ${WEB_HOST}:${WEB_PORT} · WS ${WS_HOST}:${WS_PORT}/ws`
  );
  console.log('[tunnel-proxy] 保持此窗口开启；隧道地址指向 http://' + LISTEN_HOST + ':' + LISTEN_PORT);
});
