import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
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

/** 把用户输入的地址整理成可加载的站点根地址；不合法返回空串 */
function normalizeBaseUrl(raw) {
  let text = String(raw || '').trim();
  if (!text) return '';
  if (!/^https?:\/\//i.test(text)) text = `http://${text}`;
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

function SetupScreen({ initialUrl, canCancel, error, onSubmit, onCancel }) {
  const [draft, setDraft] = useState(initialUrl || '');
  const [formError, setFormError] = useState('');

  const submit = () => {
    const normalized = normalizeBaseUrl(draft);
    if (!normalized) {
      setFormError('地址格式不对，例如 http://192.168.1.5:8188');
      return;
    }
    setFormError('');
    onSubmit(normalized);
  };

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={styles.setupWrap}>
        <View style={styles.brandRow}>
          <View style={styles.brandDot} />
          <Text style={styles.brandTitle}>豆纸铺</Text>
        </View>
        <Text style={styles.setupLead}>把喜欢的瞬间拼成一颗一颗的小确幸</Text>
        <Text style={styles.setupDesc}>
          豆纸铺是自托管的拼豆网站。先在电脑上启动服务（bin/start-web.bat），
          手机和电脑连同一个 Wi-Fi，再填电脑的局域网地址，例如 http://192.168.1.5:8188；
          如果已经部署到线上，就填 https:// 开头的域名。
        </Text>

        <Text style={styles.fieldLabel}>豆纸铺地址</Text>
        <TextInput
          value={draft}
          onChangeText={(text) => {
            setDraft(text);
            if (formError) setFormError('');
          }}
          placeholder="http://192.168.1.5:8188"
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
        ) : (
          <Text style={styles.hintText}>地址会记在手机上，下次打开直接进入画布。</Text>
        )}

        <Pressable
          onPress={submit}
          style={({ pressed }) => [styles.primaryBtn, pressed && styles.primaryBtnPressed]}
        >
          <Text style={styles.primaryBtnText}>打开豆纸铺</Text>
        </Pressable>
        {canCancel ? (
          <Pressable onPress={onCancel} style={styles.ghostBtn}>
            <Text style={styles.ghostBtnText}>返回画布</Text>
          </Pressable>
        ) : null}
        <Text style={styles.setupFoot}>豆纸铺 · 色号图纸与豆子效果，拼豆为主，图纸为辅</Text>
      </View>
    </KeyboardAvoidingView>
  );
}

function MainApp() {
  const [hydrated, setHydrated] = useState(false);
  const [baseUrl, setBaseUrl] = useState('');
  const [showSetup, setShowSetup] = useState(false);
  const [webKey, setWebKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const webRef = useRef(null);
  const canGoBackRef = useRef(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const saved = normalizeBaseUrl(await AsyncStorage.getItem(STORAGE_KEY));
        if (alive && saved) setBaseUrl(saved);
      } catch (err) {
        // 忽略读取失败，交给用户手动填地址
      } finally {
        if (alive) setHydrated(true);
        SplashScreen.hideAsync().catch(() => {});
      }
    })();
    return () => {
      alive = false;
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
            style={({ pressed }) => [styles.toolBtn, pressed && styles.toolBtnPressed]}
          >
            <Text style={styles.toolBtnText}>地址</Text>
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
          }}
          onLoadEnd={() => setLoading(false)}
          onError={(event) => {
            setLoading(false);
            const desc = event && event.nativeEvent ? event.nativeEvent.description : '';
            setLoadError(desc || '打不开这个地址');
          }}
          onHttpError={(event) => {
            const code = event && event.nativeEvent ? event.nativeEvent.statusCode : 0;
            if (code >= 500) {
              setLoading(false);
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
                {'\n'}请确认电脑上的豆纸铺服务已启动，手机和电脑在同一个 Wi-Fi，地址和端口没填错。
              </Text>
              <Pressable
                onPress={reload}
                style={({ pressed }) => [styles.primaryBtn, pressed && styles.primaryBtnPressed]}
              >
                <Text style={styles.primaryBtnText}>重试</Text>
              </Pressable>
              <Pressable onPress={() => setShowSetup(true)} style={styles.ghostBtn}>
                <Text style={styles.ghostBtnText}>换个地址</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </View>
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" backgroundColor={COLOR.paper} />
      <SafeAreaView style={styles.safe} edges={['top', 'left', 'right', 'bottom']}>
        <MainApp />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLOR.paper },
  flex: { flex: 1 },
  boot: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: COLOR.paper },

  setupWrap: { flex: 1, justifyContent: 'center', paddingHorizontal: 26, paddingBottom: 18 },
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
  errorText: { fontSize: 12.5, color: COLOR.danger, marginTop: 8, lineHeight: 18 },
  primaryBtn: {
    marginTop: 22, backgroundColor: COLOR.ink, borderRadius: 14, paddingVertical: 14,
    alignItems: 'center', borderWidth: 2, borderColor: COLOR.ink,
  },
  primaryBtnPressed: { backgroundColor: COLOR.accentDark, borderColor: COLOR.accentDark },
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
