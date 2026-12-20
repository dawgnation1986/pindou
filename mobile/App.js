import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  ToastAndroid,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import * as SplashScreen from 'expo-splash-screen';

const STORAGE_KEY = 'pindou.baseUrl';
const HISTORY_KEY = 'pindou.baseUrlHistory';
const MAX_HISTORY = 6;
const COLOR = {
  paper: '#FBF2E3',
  card: '#FFF9EF',
  ink: '#3F2A1D',
  inkSoft: 'rgba(63, 42, 29, 0.66)',
  line: 'rgba(63, 42, 29, 0.16)',
  accent: '#E2793F',
  accentDark: '#C9652F',
  danger: '#B4492F',
};

SplashScreen.preventAutoHideAsync().catch(() => {});
// 开屏保险：万一初始化流程卡住，最多 3.5 秒也强制收起原生启动图，露出应用内界面（地址页 / 错误兜底）
setTimeout(() => {
  SplashScreen.hideAsync().catch(() => {});
}, 3500);

/** 把用户输入的地址整理成可加载的站点根地址；不合法返回空串 */
function normalizeBaseUrl(raw) {
  let text = String(raw || '').trim();
  if (!text) return '';
  if (!/^https?:\/\//i.test(text)) {
    // 没写协议时：本机 / 局域网 IP / 带端口的按 http，其它域名（如 xxx.trycloudflare.com）默认 https
    const lower = text.toLowerCase();
    const looksLocal =
      /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/.test(lower) || /:\d+(\/|$)/.test(lower);
    text = `${looksLocal ? 'http' : 'https'}://${text}`;
  }
  text = text.replace(/\s+/g, '');
  try {
    const parsed = new URL(text);
    if (!parsed.hostname || !/^https?:$/.test(parsed.protocol)) return '';
    const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : '';
    return `${parsed.origin}${path}`;
  } catch (err) {
    return '';
  }
}

/** 测试地址是不是能连上的豆纸铺（请求 /api/health，带超时） */
async function probeServer(base, timeoutMs = 7000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const started = Date.now();
  try {
    const res = await fetch(`${base}/api/health`, {
      headers: { Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, message: `服务器返回 HTTP ${res.status}` };
    const data = await res.json().catch(() => null);
    if (!data || data.ok !== true) return { ok: false, message: '这个地址有响应，但不像是豆纸铺' };
    return { ok: true, ms: Date.now() - started };
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || String(err.message || '').includes('abort'));
    return { ok: false, message: aborted ? '连接超时，请检查地址或网络' : '连不上，请检查地址、服务是否启动或网络' };
  } finally {
    clearTimeout(timer);
  }
}

function readHistory() {
  return AsyncStorage.getItem(HISTORY_KEY)
    .then((raw) => {
      const arr = JSON.parse(raw || '[]');
      if (!Array.isArray(arr)) return [];
      return arr.map((x) => normalizeBaseUrl(x)).filter(Boolean).slice(0, MAX_HISTORY);
    })
    .catch(() => []);
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch (err) {
    return url || '';
  }
}

function sanitizeFileName(name, fallback) {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
  const base = cleaned || fallback || `pindou-${Date.now()}.png`;
  return /\.[a-z0-9]{2,5}$/i.test(base) ? base : `${base}.png`;
}

function notify(text) {
  if (Platform.OS === 'android' && ToastAndroid) {
    ToastAndroid.show(String(text).slice(0, 80), ToastAndroid.SHORT);
  }
}

/**
 * 注入到网页里的下载桥：
 * 豆纸铺的「导出 PNG / 导出 JSON / 闪卡 HTML」都是先造 blob 再点 <a download>，
 * 安卓 WebView 不认 blob 下载，这里把文件读成 base64 交给原生侧写盘并唤起分享。
 */
const DOWNLOAD_BRIDGE = `
(function () {
  if (window.__pindouAppBridge) return true;
  window.__pindouAppBridge = true;
  var originalClick = HTMLAnchorElement.prototype.click;
  function post(payload) {
    try { window.ReactNativeWebView.postMessage(JSON.stringify(payload)); } catch (e) {}
  }
  function filenameFrom(anchor) {
    var name = anchor.getAttribute('download') || '';
    if (name) return name;
    try {
      var path = new URL(anchor.href, location.href).pathname;
      var base = path.split('/').pop();
      if (base) return decodeURIComponent(base);
    } catch (e) {}
    return 'pindou-' + Date.now() + '.png';
  }
  function sendBlob(url, filename) {
    fetch(url).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.blob();
    }).then(function (blob) {
      var reader = new FileReader();
      reader.onloadend = function () {
        var text = String(reader.result || '');
        var comma = text.indexOf(',');
        if (comma < 0) {
          post({ type: 'pindou-download-error', message: '读取导出文件失败' });
          return;
        }
        post({
          type: 'pindou-download',
          filename: filename,
          mime: blob.type || 'application/octet-stream',
          data: text.slice(comma + 1)
        });
      };
      reader.onerror = function () {
        post({ type: 'pindou-download-error', message: '读取导出文件失败' });
      };
      reader.readAsDataURL(blob);
    }).catch(function (err) {
      post({ type: 'pindou-download-error', message: String((err && err.message) || err || '下载失败') });
    });
  }
  HTMLAnchorElement.prototype.click = function () {
    try {
      if (this.hasAttribute('download')) {
        var href = this.href || '';
        if (href.indexOf('blob:') === 0 || href.indexOf('data:') === 0) {
          sendBlob(href, filenameFrom(this));
          return;
        }
      }
    } catch (e) {}
    return originalClick.apply(this, arguments);
  };
  true;
})();
true;
`;

function SetupScreen({ initialUrl, canCancel, error, history, onSubmit, onCancel }) {
  const [draft, setDraft] = useState(initialUrl || '');
  const [formError, setFormError] = useState('');
  const [testing, setTesting] = useState(false);
  const [probe, setProbe] = useState(null);
  const [forceOpen, setForceOpen] = useState('');
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const changeDraft = (text) => {
    setDraft(text);
    setForceOpen('');
    setProbe(null);
    if (formError) setFormError('');
  };

  const submit = async () => {
    if (testing) return;
    const normalized = normalizeBaseUrl(draft);
    if (!normalized) {
      setFormError('地址格式不对，例如 http://192.168.1.5:8188 或 https://xxxx.trycloudflare.com');
      return;
    }
    // 刚测试失败过、用户坚持要打开：不再重复测试
    if (forceOpen && forceOpen === normalized) {
      onSubmit(normalized);
      return;
    }
    setFormError('');
    setProbe(null);
    setTesting(true);
    const result = await probeServer(normalized);
    if (!aliveRef.current) return;
    setTesting(false);
    if (result.ok) {
      setProbe({ kind: 'ok', text: `连接成功 · 用时 ${result.ms} ms，正在打开…` });
      onSubmit(normalized);
    } else {
      setForceOpen(normalized);
      setProbe({ kind: 'bad', text: `${result.message}。确认要继续的话，再点一次「仍然打开」。` });
    }
  };

  const primaryLabel = testing ? '正在测试连接…' : forceOpen ? '仍然打开这个地址' : '测试并打开';

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.setupWrap}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.brandRow}>
          <View style={styles.brandDot} />
          <Text style={styles.brandTitle}>豆纸铺</Text>
        </View>
        <Text style={styles.setupLead}>把喜欢的瞬间拼成一颗一颗的小确幸</Text>
        <Text style={styles.setupDesc}>
          豆纸铺是自托管的拼豆网站。先在电脑上启动服务（start.bat 或 start-pdou.bat），
          手机和电脑连同一个 Wi-Fi，可以填电脑的局域网地址，例如 http://192.168.1.5:8188；
          在外面测试就运行电脑上的 start-tunnel.bat，把生成的 https://xxxx.trycloudflare.com
          地址填到这里。点「测试并打开」会先检查能不能连上。
        </Text>

        <Text style={styles.fieldLabel}>豆纸铺地址（随时可以更换）</Text>
        <TextInput
          value={draft}
          onChangeText={changeDraft}
          placeholder="https://xxxx.trycloudflare.com"
          placeholderTextColor="rgba(63, 42, 29, 0.35)"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          inputMode="url"
          returnKeyType="go"
          onSubmitEditing={submit}
          style={styles.input}
        />
        {error || formError ? (
          <Text style={styles.errorText}>{formError || error}</Text>
        ) : probe ? (
          <Text style={probe.kind === 'ok' ? styles.hintOk : styles.errorText}>{probe.text}</Text>
        ) : (
          <Text style={styles.hintText}>
            地址会记在手机上，下次打开直接进入画布；换了新地址（比如隧道重启后）在右上角「地址」里改就行。
          </Text>
        )}

        {Array.isArray(history) && history.length > 0 ? (
          <View style={styles.historyWrap}>
            <Text style={styles.historyLabel}>用过的地址（点一下填入）</Text>
            <View style={styles.historyChips}>
              {history.map((item) => {
                const active = normalizeBaseUrl(draft) === item;
                return (
                  <Pressable
                    key={item}
                    onPress={() => changeDraft(item)}
                    style={({ pressed }) => [
                      styles.historyChip,
                      active && styles.historyChipActive,
                      pressed && styles.historyChipPressed,
                    ]}
                  >
                    <Text style={[styles.historyChipText, active && styles.historyChipTextActive]} numberOfLines={1}>
                      {hostOf(item)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}

        <Pressable
          onPress={submit}
          disabled={testing}
          style={({ pressed }) => [
            styles.primaryBtn,
            pressed && styles.primaryBtnPressed,
            testing && styles.primaryBtnDisabled,
          ]}
        >
          <Text style={styles.primaryBtnText}>{primaryLabel}</Text>
        </Pressable>
        {canCancel ? (
          <Pressable onPress={onCancel} style={styles.ghostBtn}>
            <Text style={styles.ghostBtnText}>返回画布</Text>
          </Pressable>
        ) : null}
        <Text style={styles.setupFoot}>豆纸铺 · 色号图纸与豆子效果，拼豆为主，图纸为辅</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function MainApp() {
  const [hydrated, setHydrated] = useState(false);
  const [baseUrl, setBaseUrl] = useState('');
  const [history, setHistory] = useState([]);
  const [showSetup, setShowSetup] = useState(false);
  const [webKey, setWebKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const webRef = useRef(null);
  const canGoBackRef = useRef(false);
  const loadTimerRef = useRef(null);

  useEffect(() => {
    let alive = true;
    // 不等存储读取，先把原生启动图收起，立刻显示应用内的加载/地址界面
    SplashScreen.hideAsync().catch(() => {});
    // 保险：存储读取最多等 2.2 秒，超时也进入地址页，不会卡死在开屏
    const failsafe = setTimeout(() => {
      if (alive) setHydrated(true);
    }, 2200);
    (async () => {
      try {
        const timeout = new Promise((resolve) => setTimeout(() => resolve([null, []]), 2100));
        const [savedRaw, hist] = await Promise.race([
          Promise.all([AsyncStorage.getItem(STORAGE_KEY).catch(() => null), readHistory()]),
          timeout,
        ]);
        const saved = normalizeBaseUrl(savedRaw);
        if (alive) {
          if (saved) setBaseUrl(saved);
          const merged = saved ? [saved, ...hist.filter((x) => x !== saved)].slice(0, MAX_HISTORY) : hist;
          setHistory(merged);
        }
      } catch (err) {
        // 忽略读取失败，交给用户手动填地址
      } finally {
        if (alive) setHydrated(true);
        SplashScreen.hideAsync().catch(() => {});
      }
    })();
    return () => {
      alive = false;
      clearTimeout(failsafe);
    };
  }, []);

  const origin = useMemo(() => {
    try {
      return new URL(baseUrl).origin;
    } catch (err) {
      return '';
    }
  }, [baseUrl]);

  // 安卓返回键：网页可后退就后退；在地址设置页就回画布
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (showSetup) {
        if (baseUrl) {
          setShowSetup(false);
          return true;
        }
        return false;
      }
      if (baseUrl && canGoBackRef.current && webRef.current) {
        webRef.current.goBack();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [baseUrl, showSetup]);

  const saveBaseUrl = useCallback(async (nextUrl) => {
    const normalized = normalizeBaseUrl(nextUrl);
    if (!normalized) return false;
    try {
      await AsyncStorage.setItem(STORAGE_KEY, normalized);
    } catch (err) {
      // 存不下也不拦着使用
    }
    setHistory((prev) => {
      const next = [normalized, ...prev.filter((x) => x !== normalized)].slice(0, MAX_HISTORY);
      AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
    setBaseUrl(normalized);
    setShowSetup(false);
    setLoadError('');
    setLoading(true);
    canGoBackRef.current = false;
    setWebKey((k) => k + 1);
    return true;
  }, []);

  const handleMessage = useCallback(async (event) => {
    const raw = event && event.nativeEvent ? event.nativeEvent.data : '';
    let msg = null;
    try {
      msg = JSON.parse(raw);
    } catch (err) {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'pindou-download-error') {
      notify(`导出失败：${msg.message || '未知错误'}`);
      return;
    }
    if (msg.type !== 'pindou-download' || !msg.data) return;
    try {
      const exportDir = new Directory(Paths.cache, 'pindou-exports');
      if (!exportDir.exists) exportDir.create({ intermediates: true, idempotent: true });
      const fileName = sanitizeFileName(msg.filename);
      const file = new File(exportDir, fileName);
      if (file.exists) file.delete();
      await file.write(String(msg.data), { encoding: 'base64' });
      notify(`已导出 ${fileName}`);
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(file.uri, {
          mimeType: msg.mime || 'application/octet-stream',
          dialogTitle: '保存或分享图纸',
          UTI: msg.mime === 'image/png' ? 'public.png' : undefined,
        });
      } else {
        Alert.alert('已导出', `文件已保存在缓存目录：\n${file.uri}`);
      }
    } catch (err) {
      Alert.alert('导出失败', String((err && err.message) || err || '写入文件失败'));
    }
  }, []);

  const handleShouldStart = useCallback(
    (request) => {
      const url = (request && request.url) || '';
      if (!url) return true;
      if (/^(about:|data:|blob:|javascript:)/i.test(url)) return true;
      if (baseUrl && (url === baseUrl || url.startsWith(`${baseUrl}/`) || url.startsWith(`${baseUrl}?`) || url.startsWith(`${baseUrl}#`))) {
        return true;
      }
      if (origin && url.startsWith(`${origin}/`)) return true;
      if (/^(https?:|mailto:|tel:)/i.test(url)) {
        Linking.openURL(url).catch(() => {});
        return false;
      }
      return false;
    },
    [baseUrl, origin]
  );

  const clearLoadTimer = useCallback(() => {
    if (loadTimerRef.current) {
      clearTimeout(loadTimerRef.current);
      loadTimerRef.current = null;
    }
  }, []);

  // WebView 加载超时保险：超过 20 秒仍没加载完就弹出重试 / 更换地址，避免一直白屏或停在启动图
  const armLoadTimer = useCallback(() => {
    clearLoadTimer();
    loadTimerRef.current = setTimeout(() => {
      loadTimerRef.current = null;
      setLoading(false);
      setLoadError('页面打开超时了（大约 20 秒还没加载完）。请检查网络或地址，也可以直接更换地址。');
    }, 20000);
  }, [clearLoadTimer]);

  useEffect(() => () => clearLoadTimer(), [clearLoadTimer]);

  const reload = useCallback(() => {
    setLoadError('');
    setLoading(true);
    if (webRef.current && webRef.current.reload) webRef.current.reload();
    else setWebKey((k) => k + 1);
  }, []);

  if (!hydrated) {
    return (
      <View style={styles.boot}>
        <ActivityIndicator color={COLOR.accent} />
      </View>
    );
  }

  if (!baseUrl || showSetup) {
    return (
      <SetupScreen
        initialUrl={baseUrl}
        canCancel={Boolean(baseUrl)}
        error={loadError}
        history={history}
        onSubmit={saveBaseUrl}
        onCancel={() => setShowSetup(false)}
      />
    );
  }

  return (
    <View style={styles.flex}>
      <View style={styles.topBar}>
        <View style={styles.topBarLeft}>
          <View style={styles.brandDotSmall} />
          <View style={styles.topTitles}>
            <Text style={styles.topTitle} numberOfLines={1}>豆纸铺</Text>
            <Text style={styles.topHost} numberOfLines={1}>{hostOf(baseUrl)}</Text>
          </View>
        </View>
        <View style={styles.topBarRight}>
          {loading ? (
            <ActivityIndicator size="small" color={COLOR.accent} style={styles.topSpinner} />
          ) : null}
          <Pressable
            onPress={reload}
            hitSlop={8}
            style={({ pressed }) => [styles.toolBtn, pressed && styles.toolBtnPressed]}
          >
            <Text style={styles.toolBtnText}>刷新</Text>
          </Pressable>
          <Pressable
            onPress={() => setShowSetup(true)}
            hitSlop={8}
            accessibilityLabel="更换豆纸铺地址"
            style={({ pressed }) => [styles.toolBtn, pressed && styles.toolBtnPressed]}
          >
            <Text style={styles.toolBtnText}>更换地址</Text>
          </Pressable>
        </View>
      </View>

      <View style={styles.flex}>
        <WebView
          key={webKey}
          ref={webRef}
          source={{ uri: baseUrl }}
          style={styles.web}
          originWhitelist={['*']}
          javaScriptEnabled
          domStorageEnabled
          allowFileAccess
          allowsBackForwardNavigationGestures
          allowsInlineMediaPlayback
          setSupportMultipleWindows={false}
          mixedContentMode="always"
          textZoom={100}
          injectedJavaScript={DOWNLOAD_BRIDGE}
          onMessage={handleMessage}
          onLoadStart={() => {
            setLoading(true);
            setLoadError('');
            armLoadTimer();
          }}
          onLoadEnd={() => {
            setLoading(false);
            clearLoadTimer();
            setLoadError((prev) => (prev && prev.startsWith('页面打开超时') ? '' : prev));
          }}
          onError={(event) => {
            setLoading(false);
            clearLoadTimer();
            const desc = event && event.nativeEvent ? event.nativeEvent.description : '';
            setLoadError(desc || '打不开这个地址');
          }}
          onHttpError={(event) => {
            const code = event && event.nativeEvent ? event.nativeEvent.statusCode : 0;
            if (code >= 500) {
              setLoading(false);
              clearLoadTimer();
              setLoadError(`服务器返回 HTTP ${code}`);
            }
          }}
          onNavigationStateChange={(navState) => {
            canGoBackRef.current = Boolean(navState && navState.canGoBack);
          }}
          onShouldStartLoadWithRequest={handleShouldStart}
        />

        {loadError ? (
          <View style={styles.errorOverlay}>
            <View style={styles.errorCard}>
              <Text style={styles.errorTitle}>连不上豆纸铺</Text>
              <Text style={styles.errorUrl} numberOfLines={2}>{baseUrl}</Text>
              <Text style={styles.errorBody}>
                {loadError}
                {'\n'}请确认电脑上的豆纸铺服务已启动、手机能访问这个地址（局域网 IP 或 start-tunnel.bat 生成的 https 隧道地址），也可以点下面的按钮换一个地址。
              </Text>
              <Pressable
                onPress={reload}
                style={({ pressed }) => [styles.primaryBtn, pressed && styles.primaryBtnPressed]}
              >
                <Text style={styles.primaryBtnText}>重试</Text>
              </Pressable>
              <Pressable onPress={() => setShowSetup(true)} style={styles.ghostBtn}>
                <Text style={styles.ghostBtnText}>更换地址</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** 页面级兜底：就算界面某处抛错，也能收起开屏并给出「重新加载 / 清除地址」的出路 */
class AppErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null, resetKey: 0 };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch() {
    SplashScreen.hideAsync().catch(() => {});
  }
  retry = () => {
    this.setState((s) => ({ error: null, resetKey: s.resetKey + 1 }));
  };
  resetAddress = async () => {
    try {
      await AsyncStorage.removeItem(STORAGE_KEY);
    } catch (err) {
      /* 忽略 */
    }
    this.retry();
  };
  render() {
    if (!this.state.error) {
      return <React.Fragment key={this.state.resetKey}>{this.props.children}</React.Fragment>;
    }
    const detail = String((this.state.error && this.state.error.message) || this.state.error || '未知错误');
    return (
      <View style={styles.fatalWrap}>
        <View style={styles.brandRow}>
          <View style={styles.brandDot} />
          <Text style={styles.brandTitle}>豆纸铺</Text>
        </View>
        <Text style={styles.errorTitle}>界面没有正常启动</Text>
        <Text style={styles.errorBody}>
          开屏已经被跳过，你可以直接重试；如果一直这样，先清除保存的服务器地址，重新填一个地址（比如隧道 https 地址）再进入。
        </Text>
        <Text style={styles.fatalDetail} selectable numberOfLines={5}>{detail}</Text>
        <Pressable onPress={this.retry} style={({ pressed }) => [styles.primaryBtn, pressed && styles.primaryBtnPressed]}>
          <Text style={styles.primaryBtnText}>重新加载</Text>
        </Pressable>
        <Pressable onPress={this.resetAddress} style={styles.ghostBtn}>
          <Text style={styles.ghostBtnText}>清除地址并重新填写</Text>
        </Pressable>
      </View>
    );
  }
}

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" backgroundColor={COLOR.paper} />
      <SafeAreaView style={styles.safe} edges={['top', 'left', 'right', 'bottom']}>
        <AppErrorBoundary>
          <MainApp />
        </AppErrorBoundary>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLOR.paper },
  flex: { flex: 1 },
  boot: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: COLOR.paper },
  fatalWrap: { flex: 1, justifyContent: 'center', paddingHorizontal: 26, paddingVertical: 28, backgroundColor: COLOR.paper },
  fatalDetail: {
    marginTop: 12, padding: 10, borderRadius: 10, backgroundColor: '#F7EBDD',
    color: COLOR.inkSoft, fontSize: 12, lineHeight: 18,
  },

  setupWrap: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 26, paddingVertical: 28 },
  brandRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 6 },
  brandDot: {
    width: 26, height: 26, borderRadius: 13, backgroundColor: COLOR.accent,
    borderWidth: 4, borderColor: COLOR.ink, marginRight: 10,
  },
  brandTitle: { fontSize: 38, fontWeight: '800', color: COLOR.ink, letterSpacing: 2 },
  setupLead: { fontSize: 16, fontWeight: '600', color: COLOR.ink, marginBottom: 10 },
  setupDesc: { fontSize: 13.5, lineHeight: 21, color: COLOR.inkSoft, marginBottom: 26 },
  fieldLabel: { fontSize: 13, fontWeight: '700', color: COLOR.ink, marginBottom: 8 },
  input: {
    borderWidth: 2, borderColor: COLOR.ink, borderRadius: 14, backgroundColor: COLOR.card,
    paddingHorizontal: 14, paddingVertical: 12, fontSize: 16, color: COLOR.ink,
  },
  hintText: { fontSize: 12.5, color: COLOR.inkSoft, marginTop: 8, lineHeight: 18 },
  hintOk: { fontSize: 12.5, color: '#3E7A3E', marginTop: 8, lineHeight: 18, fontWeight: '700' },
  errorText: { fontSize: 12.5, color: COLOR.danger, marginTop: 8, lineHeight: 18 },
  historyWrap: { marginTop: 14 },
  historyLabel: { fontSize: 11.5, fontWeight: '700', color: COLOR.inkSoft, marginBottom: 6 },
  historyChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  historyChip: {
    paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999,
    borderWidth: 1.5, borderColor: COLOR.line, backgroundColor: COLOR.card, maxWidth: '100%',
  },
  historyChipActive: { borderColor: COLOR.ink, backgroundColor: '#F6E7D6' },
  historyChipPressed: { opacity: 0.7 },
  historyChipText: { fontSize: 12, fontWeight: '600', color: COLOR.inkSoft },
  historyChipTextActive: { color: COLOR.ink, fontWeight: '800' },
  primaryBtn: {
    marginTop: 22, backgroundColor: COLOR.ink, borderRadius: 14, paddingVertical: 14,
    alignItems: 'center', borderWidth: 2, borderColor: COLOR.ink,
  },
  primaryBtnPressed: { backgroundColor: COLOR.accentDark, borderColor: COLOR.accentDark },
  primaryBtnDisabled: { opacity: 0.6 },
  primaryBtnText: { color: COLOR.card, fontSize: 16, fontWeight: '800', letterSpacing: 1 },
  ghostBtn: { marginTop: 10, paddingVertical: 12, alignItems: 'center' },
  ghostBtnText: { color: COLOR.inkSoft, fontSize: 14.5, fontWeight: '600' },
  setupFoot: { marginTop: 26, textAlign: 'center', fontSize: 12, color: 'rgba(63, 42, 29, 0.45)' },

  topBar: {
    height: 46, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center',
    justifyContent: 'space-between', backgroundColor: COLOR.paper,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLOR.line,
  },
  topBarLeft: { flexDirection: 'row', alignItems: 'center', flexShrink: 1 },
  brandDotSmall: {
    width: 16, height: 16, borderRadius: 8, backgroundColor: COLOR.accent,
    borderWidth: 3, borderColor: COLOR.ink, marginRight: 8,
  },
  topTitles: { flexShrink: 1 },
  topTitle: { fontSize: 14.5, fontWeight: '800', color: COLOR.ink, lineHeight: 17 },
  topHost: { fontSize: 10.5, color: COLOR.inkSoft, lineHeight: 13, maxWidth: 180 },
  topBarRight: { flexDirection: 'row', alignItems: 'center' },
  topSpinner: { marginRight: 6 },
  toolBtn: {
    paddingHorizontal: 10, paddingVertical: 6, marginLeft: 6, borderRadius: 10,
    backgroundColor: COLOR.card, borderWidth: 1.5, borderColor: COLOR.ink,
  },
  toolBtnPressed: { backgroundColor: COLOR.accent, borderColor: COLOR.ink },
  toolBtnText: { fontSize: 12.5, fontWeight: '700', color: COLOR.ink },

  web: { flex: 1, backgroundColor: COLOR.paper },

  errorOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(251, 242, 227, 0.96)',
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28,
  },
  errorCard: {
    width: '100%', maxWidth: 380, backgroundColor: COLOR.card, borderRadius: 20,
    borderWidth: 2, borderColor: COLOR.ink, padding: 22,
  },
  errorTitle: { fontSize: 22, fontWeight: '800', color: COLOR.ink, marginBottom: 6 },
  errorUrl: { fontSize: 13, fontWeight: '600', color: COLOR.accentDark, marginBottom: 10 },
  errorBody: { fontSize: 13.5, lineHeight: 21, color: COLOR.inkSoft },
});
