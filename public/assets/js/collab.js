import { api } from './api.js';

/**
 * 画室实时协作客户端
 * - WebSocket 在线时：接收 presence / cursor / op / chat / meta 广播
 * - WebSocket 不可用时：自动切换成 1.4 秒轮询，把同样的事件交给页面回调
 * 所有图纸改动与聊天都以 HTTP + SQLite 落库结果为准，避免多人同时编辑时状态分叉。
 */
export class Collab {
  constructor(options) {
    this.patternId = options.patternId;
    this.token = options.token || '';
    this.roomTicket = options.roomTicket || '';
    this.identity = { ...options.identity };
    this.handlers = options.handlers || {};
    this.ticket = '';
    this.wsUrl = '';
    this.ws = null;
    this.joined = false;
    this.closed = false;
    this.myCid = null;
    this.pollTimer = null;
    this.reconnectTimer = null;
    this.heartTimer = null;
    this.pollingBusy = false;
    this.reconnectDelay = 2000;
    this.status = 'idle';
  }

  setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    this.handlers.onStatus?.(status);
  }

  async prepare() {
    const body = {
      client_id: this.identity.clientId,
      guest_name: this.identity.name,
      guest_id: this.identity.guestId,
      actor_color: this.identity.color,
      actor_avatar: this.identity.avatar || '',
    };
    if (this.token) body.token = this.token;
    if (this.roomTicket) body.room_ticket = this.roomTicket;
    const res = await api(`/patterns/${this.patternId}/realtime-ticket`, { method: 'POST', body });
    this.ticket = res.ticket;
    this.wsUrl = res.ws_url;
    this.identity.clientId = res.client_id;
    this.identity.name = res.name;
    this.identity.color = res.color;
    this.identity.role = res.role;
    if (res.avatar !== undefined) this.identity.avatar = res.avatar || '';
    if (res.actor_key) this.identity.actorKey = res.actor_key;
    if (res.guest_id) this.identity.guestId = res.guest_id;
    this.handlers.onIdentity?.({ ...this.identity });
    return res;
  }

  connect() {
    if (this.closed || !this.ticket) return;
    this.setStatus('connecting');
    let ws;
    try {
      ws = new WebSocket(this.wsUrl);
    } catch (err) {
      this.enterPolling();
      this.scheduleReconnect(4000);
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.closed || ws !== this.ws) return;
      try {
        ws.send(JSON.stringify({ type: 'join', ticket: this.ticket }));
      } catch (err) {
        /* 忽略 */
      }
    };
    ws.onmessage = (event) => {
      if (ws !== this.ws) return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (err) {
        return;
      }
      this.handleMessage(msg);
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch (err) {
        /* 忽略 */
      }
    };
    ws.onclose = () => {
      if (ws !== this.ws) return;
      this.ws = null;
      this.joined = false;
      this.myCid = null;
      this.stopHeartbeat();
      if (this.closed) return;
      this.enterPolling();
      this.scheduleReconnect();
    };
  }

  handleMessage(msg) {
    if (!msg || !msg.type) return;
    switch (msg.type) {
      case 'joined':
        this.joined = true;
        this.myCid = msg.cid ?? null;
        if (msg.clientId) this.identity.clientId = msg.clientId;
        this.reconnectDelay = 2000;
        this.stopPolling();
        this.startHeartbeat();
        this.setStatus('live');
        this.handlers.onPresence?.(msg.users || []);
        this.handlers.onJoined?.();
        // 断线重连期间可能错过填色进度广播：连上后补拉一次（仅进度有变化时服务端才回传位图）
        this.syncProgressOnce();
        break;
      case 'presence':
        this.handlers.onPresence?.(msg.users || []);
        break;
      case 'cursor':
        this.handlers.onCursor?.(msg);
        break;
      case 'op':
        this.handlers.onOp?.(msg);
        break;
      case 'progress':
        // 云拼豆填色进度（带整幅位图，幂等覆盖本地）
        this.handlers.onProgress?.(msg);
        break;
      case 'chat':
        if (msg.message) this.handlers.onMessage?.(msg.message);
        break;
      case 'meta':
        this.handlers.onMeta?.(msg);
        break;
      case 'reset':
        // 整幅刷新（如一键完成 / 重置）：先替换画面，再把附带的作弊补全标记等元信息交给页面
        this.handlers.onReset?.(msg.cells || [], msg.revision, msg);
        this.handlers.onMeta?.(msg);
        break;
      case 'error':
        if (msg.error === 'ticket_invalid') {
          this.joined = false;
          this.setStatus('polling');
          this.enterPolling();
          this.refreshTicketAndReconnect();
        }
        break;
      default:
        break;
    }
  }

  async refreshTicketAndReconnect() {
    try {
      await this.prepare();
      this.scheduleReconnect(500);
    } catch (err) {
      this.enterPolling();
      this.scheduleReconnect(5000);
    }
  }

  startHeartbeat() {
    this.stopHeartbeat();
    this.heartTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN && this.joined) {
        try {
          this.ws.send(JSON.stringify({ type: 'ping', t: Date.now() }));
        } catch (err) {
          /* 忽略 */
        }
      }
    }, 20000);
  }

  stopHeartbeat() {
    if (this.heartTimer) clearInterval(this.heartTimer);
    this.heartTimer = null;
  }

  scheduleReconnect(delay = null) {
    if (this.closed || this.reconnectTimer) return;
    const wait = delay ?? this.reconnectDelay;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnectDelay = Math.min(8000, this.reconnectDelay + 1000);
      if (!this.closed) this.connect();
    }, wait);
  }

  enterPolling() {
    this.setStatus('polling');
    this.startPolling();
  }

  startPolling() {
    if (this.closed || this.pollTimer) return;
    this.pollOnce();
    this.pollTimer = setInterval(() => this.pollOnce(), 1400);
  }

  stopPolling() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  async pollOnce() {
    if (this.closed || this.pollingBusy) return;
    this.pollingBusy = true;
    const tokenQuery = this.token ? `&token=${encodeURIComponent(this.token)}` : '';
    const roomQuery = this.roomTicket ? `&room_ticket=${encodeURIComponent(this.roomTicket)}` : '';
    try {
      const rev = typeof this.handlers.getRevision === 'function' ? this.handlers.getRevision() : 0;
      const progressRev = typeof this.handlers.getProgressRev === 'function' ? this.handlers.getProgressRev() : 0;
      const opsRes = await api(`/patterns/${this.patternId}/ops?after=${encodeURIComponent(rev)}&after_progress=${encodeURIComponent(progressRev)}${tokenQuery}${roomQuery}`);
      if (this.closed) return;
      if (opsRes.auto_filled !== undefined) {
        this.handlers.onMeta?.({
          type: 'meta',
          patternId: this.patternId,
          auto_filled: !!opsRes.auto_filled,
          auto_fill_at: Number(opsRes.auto_fill_at) || 0,
        });
      }
      if (opsRes.reset) {
        this.handlers.onReset?.(opsRes.cells || [], opsRes.revision, opsRes);
      } else {
        for (const op of opsRes.ops || []) {
          this.handlers.onOp?.({ type: 'op', patternId: this.patternId, ...op });
        }
        if (opsRes.progress !== undefined) {
          this.handlers.onProgress?.({
            type: 'progress',
            patternId: this.patternId,
            progress: opsRes.progress,
            progress_rev: opsRes.progress_rev,
            bead_colors: opsRes.bead_colors,
            placed: opsRes.progress_placed,
            silent: true,
          });
        }
      }
      const lastMsgId = typeof this.handlers.getLastMessageId === 'function' ? this.handlers.getLastMessageId() : 0;
      // after=0 时服务端会返回最近的聊天记录，页面按消息 id 去重
      if (lastMsgId >= 0) {
        const msgRes = await api(`/patterns/${this.patternId}/messages?after=${encodeURIComponent(lastMsgId)}${tokenQuery}${roomQuery}`);
        if (!this.closed && msgRes.messages?.length) this.handlers.onMessages?.(msgRes.messages);
        if (!this.closed && msgRes.notice) {
          this.handlers.onMeta?.({ type: 'meta', patternId: this.patternId, room_notice: msgRes.notice });
        }
      }
    } catch (err) {
      if (err.status === 403 || err.status === 404) {
        this.setStatus('forbidden');
      }
    } finally {
      this.pollingBusy = false;
    }
  }

  /** 只补拉填色进度（WS 重连后调用）；进度没变时服务端不会回传位图 */
  async syncProgressOnce() {
    if (this.closed) return;
    const tokenQuery = this.token ? `&token=${encodeURIComponent(this.token)}` : '';
    const roomQuery = this.roomTicket ? `&room_ticket=${encodeURIComponent(this.roomTicket)}` : '';
    try {
      const rev = typeof this.handlers.getRevision === 'function' ? this.handlers.getRevision() : 0;
      const progressRev = typeof this.handlers.getProgressRev === 'function' ? this.handlers.getProgressRev() : 0;
      const res = await api(`/patterns/${this.patternId}/ops?after=${encodeURIComponent(rev)}&after_progress=${encodeURIComponent(progressRev)}${tokenQuery}${roomQuery}`);
      if (!this.closed && res && res.progress !== undefined) {
        this.handlers.onProgress?.({
          type: 'progress',
          patternId: this.patternId,
          progress: res.progress,
          progress_rev: res.progress_rev,
          bead_colors: res.bead_colors,
          placed: res.progress_placed,
          silent: true,
        });
      }
    } catch (err) {
      /* 忽略：下一次广播或轮询会补齐 */
    }
  }

  sendCursor(x, y) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.joined) {
      try {
        this.ws.send(JSON.stringify({ type: 'cursor', x, y }));
      } catch (err) {
        /* 忽略 */
      }
    }
  }

  close() {
    this.closed = true;
    this.joined = false;
    this.stopHeartbeat();
    this.stopPolling();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close(1000, 'leave');
      } catch (err) {
        /* 忽略 */
      }
    }
  }
}
