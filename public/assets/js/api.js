export class ApiError extends Error {
  constructor(message, status = 0, code = null, data = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

/**
 * 统一的 fetch 封装：自动带 Cookie、解析 JSON、把后端错误抛成 ApiError。
 */
export async function api(path, options = {}) {
  const { method = 'GET', body, headers = {}, signal } = options;
  const opts = { method, credentials: 'same-origin', headers: { ...headers, 'X-Pindou-Api': '1' }, signal };
  if (body instanceof FormData) {
    opts.body = body;
  } else if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch('/api.php' + path, opts);
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    throw new ApiError('网络好像开小差了，检查一下服务是否还开着', 0, 'network_error');
  }
  let data = null;
  try {
    data = await res.json();
  } catch (err) {
    data = null;
  }
  if (!res.ok || !data || data.ok === false) {
    const message = (data && (data.error || data.message)) || `请求没有成功（${res.status}）`;
    throw new ApiError(message, res.status, data && data.code, data);
  }
  return data;
}

export function uploadImage(file) {
  const form = new FormData();
  form.append('image', file, file.name || 'photo.jpg');
  return api('/uploads', { method: 'POST', body: form });
}

export function uploadAvatarFile(file) {
  const form = new FormData();
  form.append('image', file, file.name || 'avatar.png');
  return api('/me/avatar', { method: 'POST', body: form });
}
