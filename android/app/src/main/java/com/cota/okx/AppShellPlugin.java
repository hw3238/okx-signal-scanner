package com.cota.okx;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.widget.Toast;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;

/**
 * 앱 셸 전용 네이티브 기능.
 * - saveImage: WebView에서 막히는 blob 다운로드를 갤러리 저장으로 대체
 * - shareImage: 저장된 PNG를 안드로이드 공유 시트로 전달
 * - openExternal: APK 다운로드 같은 외부 링크를 시스템 브라우저로 열기
 * - openBitgetFutures: 비트겟 선물 화면을 비트겟 안드로이드 앱으로 바로 열기(앱 링크 → 딥링크 → 앱 실행 → 브라우저 폴백)
 * - appInfo: 설치된 APK의 버전 확인
 * - notifySignal: 시그널을 안드로이드 상단 알림바에 표시(소리·진동, 탭하면 앱 열림)
 * - notificationPermission / requestNotificationPermission: Android 13+ 알림권한
 * - canInstallPackages / openInstallPermissionSettings / downloadAndInstallApk: 앱 안에서 APK 다운로드 → 설치 화면
 */
@CapacitorPlugin(
    name = "AppShell",
    permissions = {
        @Permission(
            alias = "notifications",
            strings = { Manifest.permission.POST_NOTIFICATIONS }
        )
    }
)
public class AppShellPlugin extends Plugin {

    /** OKX 안드로이드 앱 패키지 */
    private static final String OKX_PACKAGE = "com.okex.gcr";
    private static final String CHANNEL_ID = "cota_okx_signals";
    private static final String CHANNEL_NAME = "시그널 알림";
    private static final String CHANNEL_DESC = "COTA의 새 시그널 알림";

    /** 알림 채널 생성 — Android 8+ 는 채널 중요도가 소리·진동·헤드업을 결정한다. */
    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager manager = (NotificationManager) getContext()
            .getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) {
            return;
        }
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            CHANNEL_NAME,
            NotificationManager.IMPORTANCE_HIGH
        );
        channel.setDescription(CHANNEL_DESC);
        channel.enableVibration(true);
        channel.setVibrationPattern(new long[] { 0, 260, 160, 260 });
        channel.enableLights(true);
        channel.setLightColor(Color.parseColor("#3182F6"));
        channel.setShowBadge(true);
        AudioAttributes audio = new AudioAttributes.Builder()
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .build();
        channel.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION), audio);
        manager.createNotificationChannel(channel);
    }

    /** android.permission.POST_NOTIFICATIONS 허용 여부 (Android 13 미만은 알림 차단 설정 여부) */
    private boolean hasNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            int state = ContextCompat.checkSelfPermission(
                getContext(),
                Manifest.permission.POST_NOTIFICATIONS
            );
            if (state != PackageManager.PERMISSION_GRANTED) {
                return false;
            }
        }
        return NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
    }

    private JSObject permissionResult(boolean granted) {
        JSObject ret = new JSObject();
        ret.put("supported", true);
        ret.put("granted", granted);
        return ret;
    }

    @PluginMethod
    public void notificationPermission(PluginCall call) {
        call.resolve(permissionResult(hasNotificationPermission()));
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || hasNotificationPermission()) {
            call.resolve(permissionResult(hasNotificationPermission()));
            return;
        }
        requestPermissionForAlias("notifications", call, "notificationPermissionCallback");
    }

    @PermissionCallback
    private void notificationPermissionCallback(PluginCall call) {
        call.resolve(permissionResult(hasNotificationPermission()));
    }

    @PluginMethod
    public void notifySignal(PluginCall call) {
        String title = call.getString("title", "COTA 시그널");
        String body = call.getString("body", "");
        Integer idValue = call.getInt("id");
        int id = idValue != null ? idValue : (int) (System.currentTimeMillis() % 100000) + 1;
        try {
            ensureChannel();
            post(title, body, id);
            JSObject ret = new JSObject();
            ret.put("shown", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("알림 표시 실패: " + e.getMessage());
        }
    }

    /** 알림바 표시 — 탭하면 앱이 열리도록 PendingIntent 를 연결한다.
     *  v1.5.8: 시그널 알림은 전용 채널(`cota_signal`)로 보내 사용자가 종류별로 소리를 바꿀 수 있게 했다. */
    private void post(String title, String body, int id) {
        AlertNotifications.post(getContext(), AlertNotifications.CH_SIGNAL, title, body, id);
    }

    /* ------------------------------------------------------------------ *
     * 🔔 백그라운드 알림 감시 (v1.5.8)
     * ------------------------------------------------------------------ */

    /**
     * 웹이 넘긴 맞춤 알림·설정·경제지표 일정을 저장하고 서비스를 동기화한다.
     *  · master/개별 토글이 모두 꺼져 있으면 서비스를 멈춘다(배터리).
     *  · 하나라도 켜져 있으면 포그라운드 서비스를 시작하고 START_STICKY 로 유지한다.
     */
    @PluginMethod
    public void alertsSync(PluginCall call) {
        String alerts = call.getString("alerts", null);
        String settings = call.getString("settings", null);
        String macro = call.getString("macro", null);
        try {
            if (settings != null && !settings.isEmpty()) {
                AlertStore.saveSettings(getContext(), new org.json.JSONObject(settings));
            }
            if (alerts != null) {
                AlertStore.saveAlerts(getContext(), new org.json.JSONArray(alerts));
            }
            if (macro != null) {
                AlertStore.saveMacroEvents(getContext(), new org.json.JSONArray(macro));
            }
        } catch (Exception e) {
            call.reject("알림 설정을 저장하지 못했습니다: " + errorText(e));
            return;
        }
        if (AlertStore.enabled(getContext())) startAlertService();
        else stopAlertService();
        JSObject ret = toJsObject(AlertStore.status(getContext()));
        ret.put("supported", true);
        call.resolve(ret);
    }

    /** 로그아웃·미로그인 — 설정은 그대로 두고 감시 서비스만 멈춘다. */
    @PluginMethod
    public void alertsStop(PluginCall call) {
        stopAlertService();
        JSObject ret = toJsObject(AlertStore.status(getContext()));
        ret.put("supported", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void alertStatus(PluginCall call) {
        JSObject ret = toJsObject(AlertStore.status(getContext()));
        ret.put("supported", true);
        call.resolve(ret);
    }

    /** 테스트 알림 — 채널 4종 중 사용자가 고른 것으로 폰 상단에 띄운다. */
    @PluginMethod
    public void alertTest(PluginCall call) {
        String kind = call.getString("kind", "custom");
        String channel = AlertNotifications.CH_PRICE;
        String title = "🎯 [테스트] BTC $95,000 도달";
        String body = "지정가 알림이 폰 상단에 뜨면 정상입니다 · COTA";
        if ("signal".equals(kind)) {
            channel = AlertNotifications.CH_SIGNAL;
            title = "[테스트] BTC 1H 롱 시그널";
            body = "진입 $61,200 · 목표 $62,400 · 손절 $60,600 — 백그라운드 알림이 정상입니다 · COTA";
        } else if ("macro".equals(kind)) {
            channel = AlertNotifications.CH_MACRO;
            title = "📊 [테스트] 12/04(금) 22:30 NFP 발표";
            body = "예상 ▲ +90K · 상회→숏 유리 / 하회→롱 유리 · COTA";
        } else if ("news".equals(kind)) {
            channel = AlertNotifications.CH_NEWS;
            title = "📰 [테스트] 🟢 호재 · ETF 순유입";
            body = "비트코인 현물 ETF에 3일 만에 순유입 · COTA";
        }
        try {
            AlertNotifications.post(getContext(), channel, title, body, (int) (System.currentTimeMillis() % 100000) + 3);
            JSObject ret = new JSObject();
            ret.put("shown", true);
            ret.put("channel", channel);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("테스트 알림을 보내지 못했습니다: " + errorText(e));
        }
    }

    private void startAlertService() {
        try {
            Intent intent = new Intent(getContext(), AlertMonitorService.class);
            intent.setAction(AlertMonitorService.ACTION_START);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ContextCompat.startForegroundService(getContext(), intent);
            } else {
                getContext().startService(intent);
            }
            AlertStore.setRunning(getContext(), true);
        } catch (Exception e) {
            AutoTradeStore.addLog(getContext(), "error", "알림 감시를 시작하지 못했습니다 — " + errorText(e));
        }
    }

    private void stopAlertService() {
        try {
            Intent intent = new Intent(getContext(), AlertMonitorService.class);
            intent.setAction(AlertMonitorService.ACTION_STOP);
            if (AlertStore.running(getContext())) getContext().startService(intent);
            else getContext().stopService(intent);
        } catch (Exception ignored) {
            /* 이미 종료됨 */
        }
        AlertStore.setRunning(getContext(), false);
    }

    @PluginMethod
    public void saveImage(PluginCall call) {
        byte[] bytes = decode(call);
        if (bytes == null) {
            return;
        }
        String fileName = call.getString("fileName", "crt-signal.png");
        try {
            String uri = writeToGallery(bytes, fileName);
            JSObject ret = new JSObject();
            ret.put("uri", uri);
            toast("PNG를 갤러리에 저장했습니다");
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("저장 실패: " + e.getMessage());
        }
    }

    @PluginMethod
    public void shareImage(PluginCall call) {
        byte[] bytes = decode(call);
        if (bytes == null) {
            return;
        }
        String fileName = call.getString("fileName", "crt-signal.png");
        try {
            File dir = new File(getContext().getCacheDir(), "shared");
            if (!dir.exists() && !dir.mkdirs()) {
                throw new Exception("cache dir 생성 실패");
            }
            File file = new File(dir, fileName);
            try (FileOutputStream fos = new FileOutputStream(file)) {
                fos.write(bytes);
            }
            Uri uri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                file
            );
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("image/png");
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(send, "시그널 카드 공유");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(chooser);
            call.resolve();
        } catch (Exception e) {
            call.reject("공유 실패: " + e.getMessage());
        }
    }

    @PluginMethod
    public void openExternal(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url required");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("링크 열기 실패: " + e.getMessage());
        }
    }

    /**
     * OKX 무기한 선물 화면을 **OKX 안드로이드 앱**으로 연다.
     *  1) 웹 선물 URL(https://www.okx.com/trade-swap/{base}-usdt-swap) + setPackage(OKX) → 앱 링크
     *  2) OKX 커스텀 스킴(okx://…) + setPackage
     *  3) OKX 앱 자체 실행(getLaunchIntentForPackage)
     *  4) OKX 앱이 없는 기기에서만 기본 브라우저 폴백
     * Android 11+ 패키지 가시성 때문에 AndroidManifest 의 <queries> 에 OKX 패키지가 필요하다.
     */
    @PluginMethod
    public void openOkxSwap(PluginCall call) {
        Context context = getContext();
        android.content.pm.PackageManager pm = context.getPackageManager();
        String symbol = call.getString("symbol", "");
        String sym = symbol == null ? "" : symbol.replace(" ", "").toUpperCase(Locale.ROOT);
        String url = call.getString("url", "");
        String base = sym.endsWith("USDT") ? sym.substring(0, sym.length() - 4) : sym;
        if (url == null || url.isEmpty()) {
            url = base.isEmpty()
                ? "https://www.okx.com/trade-swap/btc-usdt-swap"
                : "https://www.okx.com/trade-swap/" + base.toLowerCase(Locale.ROOT) + "-usdt-swap";
        }
        boolean installed = isPackageInstalled(pm);

        // 1) 앱 링크 — OKX 웹 URI 를 앱이 직접 받는다(assetlinks 등록 패키지).
        if (installed && startInPackage(pm, Intent.ACTION_VIEW, Uri.parse(url))) {
            resolveRoute(call, "app-link", true);
            return;
        }
        // 2) OKX 커스텀 스킴 — 앱이 선언한 딥링크 후보를 순서대로 시도.
        if (installed && !base.isEmpty()) {
            String instrument = base.toLowerCase(Locale.ROOT) + "-usdt-swap";
            String[] schemes = new String[] {
                "okx://trade-swap/" + instrument,
                "okx://www.okx.com/trade-swap/" + instrument,
                "okx://tradepage?instId=" + instrument,
            };
            for (String scheme : schemes) {
                if (startInPackage(pm, Intent.ACTION_VIEW, Uri.parse(scheme))) {
                    resolveRoute(call, "deeplink", true);
                    return;
                }
            }
        }
        // 3) OKX 앱은 깔려 있는데 위 인텐트를 못 받는 경우 — 앱 자체를 연다.
        if (installed) {
            Intent launch = pm.getLaunchIntentForPackage(OKX_PACKAGE);
            if (launch != null) {
                try {
                    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    context.startActivity(launch);
                    resolveRoute(call, "app-launch", true);
                    return;
                } catch (Exception ignored) {
                    /* 다음 폴백으로 */
                }
            }
        }
        // 4) 최종 폴백 — OKX 앱이 없거나 열 수 없을 때만 기본 브라우저.
        try {
            Intent browser = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            browser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(browser);
            resolveRoute(call, "browser", installed);
        } catch (Exception e) {
            call.reject("OKX 링크 열기 실패: " + e.getMessage());
        }
    }

    private boolean isPackageInstalled(android.content.pm.PackageManager pm) {
        try {
            pm.getPackageInfo(OKX_PACKAGE, 0);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** 패키지를 고정한 인텐트가 실제로 처리 가능할 때만 실행한다. */
    private boolean startInPackage(android.content.pm.PackageManager pm, String action, Uri uri) {
        try {
            Intent intent = new Intent(action, uri);
            intent.setPackage(OKX_PACKAGE);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (intent.resolveActivity(pm) == null) {
                return false;
            }
            getContext().startActivity(intent);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private void resolveRoute(PluginCall call, String via, boolean installed) {
        JSObject ret = new JSObject();
        ret.put("via", via);
        ret.put("installed", installed);
        call.resolve(ret);
    }

    @PluginMethod
    public void appInfo(PluginCall call) {
        try {
            android.content.pm.PackageInfo info = getContext()
                .getPackageManager()
                .getPackageInfo(getContext().getPackageName(), 0);
            long code = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? info.getLongVersionCode()
                : info.versionCode;
            JSObject ret = new JSObject();
            ret.put("versionName", info.versionName);
            ret.put("versionCode", code);
            ret.put("packageName", getContext().getPackageName());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    /* ------------------------------------------------------------------ *
     * 앱 안에서 바로 업데이트 — APK 다운로드(진행률) → 안드로이드 설치 화면
     * ------------------------------------------------------------------ */

    /** Android 8.0+ 에서 "출처를 알 수 없는 앱 설치" 허용 여부 */
    private boolean isInstallAllowed() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return getContext().getPackageManager().canRequestPackageInstalls();
        }
        return true;
    }

    @PluginMethod
    public void canInstallPackages(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("allowed", isInstallAllowed());
        ret.put("sdk", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    /** 설정 → 앱 → 출처를 알 수 없는 앱 설치 허용 화면으로 이동 */
    private void startInstallPermissionSettings() {
        Intent intent;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
        } else {
            intent = new Intent(Settings.ACTION_SECURITY_SETTINGS);
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        try {
            startInstallPermissionSettings();
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("설정 화면을 열지 못했습니다: " + e.getMessage());
        }
    }

    /**
     * APK를 앱 캐시에 내려받아 설치 화면을 연다.
     *  - 진행률은 'apkProgress' 이벤트(0~100)로 웹에 전달한다.
     *  - Android 8.0+ 에서 설치 권한이 없으면 needsPermission=true 로 응답하고 설정 화면을 띄운다.
     */
    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url required");
            return;
        }
        final String fileName = call.getString("fileName", "cota-update.apk");
        if (!isInstallAllowed()) {
            try {
                startInstallPermissionSettings();
            } catch (Exception ignored) {
                /* 설정 화면을 못 열어도 결과는 돌려준다 */
            }
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("needsPermission", true);
            call.resolve(ret);
            return;
        }

        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                File dir = new File(getContext().getCacheDir(), "apk-update");
                if (!dir.exists() && !dir.mkdirs()) {
                    throw new Exception("다운로드 폴더를 만들 수 없습니다");
                }
                File target = new File(dir, fileName);

                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(60000);
                conn.setRequestProperty("User-Agent", "COTA-Android");
                conn.setRequestProperty("Accept", "application/vnd.android.package-archive,*/*");
                int code = conn.getResponseCode();
                // http → https 리다이렉트는 자동으로 따라가지 않으므로 몇 단계 직접 따라간다.
                int hops = 0;
                while (code >= 300 && code < 400 && hops < 4) {
                    String location = conn.getHeaderField("Location");
                    if (location == null) break;
                    URL base = conn.getURL();
                    conn.disconnect();
                    conn = (HttpURLConnection) new URL(base, location).openConnection();
                    conn.setInstanceFollowRedirects(true);
                    conn.setConnectTimeout(20000);
                    conn.setReadTimeout(60000);
                    conn.setRequestProperty("User-Agent", "COTA-Android");
                    code = conn.getResponseCode();
                    hops += 1;
                }
                if (code != HttpURLConnection.HTTP_OK) {
                    throw new Exception("HTTP " + code);
                }
                long total = conn.getContentLengthLong();
                long downloaded = 0;
                int lastPct = -1;
                try (InputStream in = conn.getInputStream();
                     FileOutputStream out = new FileOutputStream(target)) {
                    byte[] buffer = new byte[64 * 1024];
                    int read;
                    while ((read = in.read(buffer)) > 0) {
                        out.write(buffer, 0, read);
                        downloaded += read;
                        int pct = total > 0 ? (int) Math.min(100, downloaded * 100 / total) : -1;
                        if (pct >= 0 && pct != lastPct) {
                            lastPct = pct;
                            notifyApkProgress(pct, downloaded, total);
                        }
                    }
                    out.flush();
                }
                if (target.length() <= 0) {
                    throw new Exception("내려받은 파일이 비어 있습니다");
                }
                notifyApkProgress(100, target.length(), target.length());

                // 설치 화면 열기 — FileProvider URI + 패키지 설치 인텐트
                Uri uri = FileProvider.getUriForFile(
                    getContext(),
                    getContext().getPackageName() + ".fileprovider",
                    target
                );
                Intent install = new Intent(Intent.ACTION_VIEW);
                install.setDataAndType(uri, "application/vnd.android.package-archive");
                install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(install);

                JSObject ret = new JSObject();
                ret.put("started", true);
                ret.put("needsPermission", false);
                ret.put("bytes", target.length());
                ret.put("path", target.getAbsolutePath());
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("APK 다운로드 실패: " + e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    /** 진행률 이벤트(0~100%) */
    private void notifyApkProgress(int pct, long bytes, long total) {
        JSObject data = new JSObject();
        data.put("progress", pct);
        data.put("bytes", bytes);
        data.put("total", total);
        notifyListeners("apkProgress", data);
    }

    private void toast(final String message) {
        if (getActivity() == null) return;
        getActivity().runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(getContext(), message, Toast.LENGTH_SHORT).show();
            }
        });
    }

    private byte[] decode(PluginCall call) {
        String base64 = call.getString("base64");
        if (base64 == null || base64.isEmpty()) {
            call.reject("base64 required");
            return null;
        }
        int comma = base64.indexOf(',');
        if (comma > -1) {
            base64 = base64.substring(comma + 1);
        }
        try {
            return Base64.decode(base64, Base64.DEFAULT);
        } catch (Exception e) {
            call.reject("이미지 데이터 오류: " + e.getMessage());
            return null;
        }
    }

    private String writeToGallery(byte[] bytes, String fileName) throws Exception {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, fileName);
            values.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
            values.put(
                MediaStore.Images.Media.RELATIVE_PATH,
                Environment.DIRECTORY_PICTURES + "/COTA"
            );
            values.put(MediaStore.Images.Media.IS_PENDING, 1);
            ContentResolver resolver = getContext().getContentResolver();
            Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                throw new Exception("MediaStore 저장소를 열 수 없습니다");
            }
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) {
                    throw new Exception("출력 스트림을 열 수 없습니다");
                }
                out.write(bytes);
            }
            values.clear();
            values.put(MediaStore.Images.Media.IS_PENDING, 0);
            resolver.update(uri, values, null, null);
            return uri.toString();
        }

        File dir = new File(
            getContext().getExternalFilesDir(Environment.DIRECTORY_PICTURES),
            "COTA"
        );
        if (!dir.exists() && !dir.mkdirs()) {
            throw new Exception("저장 폴더를 만들 수 없습니다");
        }
        File file = new File(dir, fileName);
        try (FileOutputStream fos = new FileOutputStream(file)) {
            fos.write(bytes);
        }
        return file.getAbsolutePath();
    }

    /* ------------------------------------------------------------------ *
     * 🤖 비트겟 자동매매 (v1.5.0+) — Private API 는 여기(네이티브)에서만 서명한다.
     *    웹에는 마스킹된 키 상태 · 잔고 · 포지션 · 주문 결과만 돌려준다.
     * ------------------------------------------------------------------ */

    private String errorText(Exception e) {
        if (e instanceof OkxApi.ApiException) return ((OkxApi.ApiException) e).friendly();
        String msg = e.getMessage();
        return msg == null || msg.isEmpty() ? "알 수 없는 오류" : msg;
    }

    /** 실패해도 화면이 상태를 그릴 수 있도록 ok:false 로 resolve 한다. */
    private void resolveAccount(PluginCall call, OkxApi.Keys keys) {
        try {
            org.json.JSONObject acc = OkxApi.accounts(keys);
            String posMode;
            try {
                posMode = OkxApi.holdMode(keys, "BTCUSDT");
            } catch (Exception e) {
                posMode = "one_way_mode";
            }
            String accountMode = acc.optString("accountMode", OkxApi.knownMode(keys));
            AutoTradeStore.setAccountMode(getContext(), accountMode);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("demo", keys.demo);
            ret.put("equity", acc.optDouble("equity", 0));
            ret.put("available", acc.optDouble("available", 0));
            ret.put("unrealizedPL", acc.optDouble("unrealizedPL", 0));
            ret.put("posMode", posMode);
            /** "uta" = 통합계정(v3) · "classic" = 클래식(v2) · "unknown" */
            ret.put("accountMode", accountMode);
            // 오늘의 손실 기준선 — 웹이 옛 기준선을 들고 다시 잠기는 일이 없도록 같이 내린다(v1.5.4).
            ret.put("dayStartEquity", AutoTradeStore.dayStartEquity(getContext()));
            ret.put("dayKey", AutoTradeStore.dayKey(getContext()));
            double equity = acc.optDouble("equity", 0);
            if (equity > 0) {
                AutoTradeStore.setSnapshot(
                    getContext(),
                    System.currentTimeMillis(),
                    equity,
                    acc.optDouble("available", 0),
                    acc.optDouble("unrealizedPL", 0),
                    AutoTradeStore.lastPositions(getContext())
                );
                // 날짜가 바뀌었거나 기준선이 없으면 지금 잔고로 다시 잡는다 — 1일 손실 한도의 기준.
                String today = AutoTradeStore.todayKst();
                if (!today.equals(AutoTradeStore.dayKey(getContext())) || AutoTradeStore.dayStartEquity(getContext()) <= 0) {
                    AutoTradeStore.setDay(getContext(), today, equity);
                    AutoTradeStore.setDailyLocked(getContext(), false);
                    AutoTradeStore.clearTraded(getContext());
                }
            }
            call.resolve(ret);
        } catch (Exception e) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", errorText(e));
            if (e instanceof OkxApi.ApiException) ret.put("code", ((OkxApi.ApiException) e).code);
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void okxSaveKeys(PluginCall call) {
        String apiKey = call.getString("apiKey", "");
        String secret = call.getString("secret", "");
        String passphrase = call.getString("passphrase", "");
        boolean demo = call.getBoolean("demo", true);
        if (apiKey == null || apiKey.trim().isEmpty()
            || secret == null || secret.trim().isEmpty()
            || passphrase == null || passphrase.trim().isEmpty()) {
            call.reject("API Key · Secret · Passphrase를 모두 입력해 주세요.");
            return;
        }
        // 저장 전 상태와 비교 — 계좌(키)나 모의/실거래가 바뀌는지 판단한다.
        OkxApi.Keys before = AutoTradeStore.keys(getContext());
        boolean changed = before != null
            && (!before.apiKey.equals(apiKey.trim()) || before.demo != demo);
        AutoTradeStore.saveKeys(getContext(), apiKey, secret, passphrase, demo);
        // 새 키는 계정 모드(클래식/통합)를 다시 판별한다.
        OkxApi.forgetAccountMode();
        AutoTradeStore.setAccountMode(getContext(), "unknown");
        // 다른 계좌(모의↔실거래 포함) 키로 바뀌면 이전 계좌의 감시 목록·진입 키가 남아 있으면 안 된다.
        if (changed) {
            stopAutoTradeService();
            AutoTradeStore.savePlans(getContext(), new org.json.JSONArray());
            AutoTradeStore.clearTraded(getContext());
            // 계좌가 바뀌면 옛 계좌의 1일 기준선도 버린다 — 새 잔고가 −90% 손실로 보이면 첫 진입과 동시에 잠긴다.
            AutoTradeStore.clearDayBaseline(getContext());
            AutoTradeStore.addLog(getContext(), "info", "키가 바뀌어 이전 계좌의 감시 목록·중복 진입 기록·손실 기준선을 비웠습니다.");
        }
        AutoTradeStore.addLog(getContext(), "info", "API 키 저장 — " + (demo ? "모의투자" : "실거래") + " (기기 안에만 저장)");
        call.resolve(toJsObject(AutoTradeStore.keyState(getContext())));
    }

    @PluginMethod
    public void okxHasKeys(PluginCall call) {
        call.resolve(toJsObject(AutoTradeStore.keyState(getContext())));
    }

    @PluginMethod
    public void okxClearKeys(PluginCall call) {
        stopAutoTradeService();
        AutoTradeStore.clearKeys(getContext());
        OkxApi.forgetAccountMode();
        AutoTradeStore.savePlans(getContext(), new org.json.JSONArray());
        AutoTradeStore.clearTraded(getContext());
        AutoTradeStore.clearDayBaseline(getContext());
        AutoTradeStore.addLog(getContext(), "info", "API 키 삭제 — 자동매매를 껐습니다.");
        call.resolve(toJsObject(AutoTradeStore.keyState(getContext())));
    }

    @PluginMethod
    public void okxTestConnection(PluginCall call) {
        final OkxApi.Keys keys = AutoTradeStore.keys(getContext());
        if (keys == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "API 키가 저장되어 있지 않습니다.");
            call.resolve(ret);
            return;
        }
        new Thread(() -> resolveAccount(call, keys)).start();
    }

    @PluginMethod
    public void okxGetPositions(PluginCall call) {
        final OkxApi.Keys keys = AutoTradeStore.keys(getContext());
        if (keys == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("positions", new org.json.JSONArray());
            ret.put("error", "API 키가 저장되어 있지 않습니다.");
            call.resolve(ret);
            return;
        }
        new Thread(() -> {
            try {
                org.json.JSONArray positions = OkxApi.positions(keys);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("positions", positions);
                AutoTradeStore.setSnapshot(
                    getContext(),
                    System.currentTimeMillis(),
                    AutoTradeStore.lastEquity(getContext()),
                    AutoTradeStore.lastAvailable(getContext()),
                    AutoTradeStore.lastUnrealized(getContext()),
                    positions.length()
                );
                call.resolve(ret);
            } catch (Exception e) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("positions", new org.json.JSONArray());
                ret.put("error", errorText(e));
                call.resolve(ret);
            }
        }).start();
    }

    /**
     * ⚡ rubik 통계 프록시 — 브라우저 CORS 로 막히는 OKX 롱숏·테이커·OI 통계를 네이티브 HTTP 로 읽는다.
     *  · **공개 통계 경로만** 허용한다(`/api/v5/rubik/`). 주문·계정·키 경로는 이 메서드로 갈 수 없다.
     *  · 키 서명이 필요 없는 공개 GET 이라 사용자 비밀과 무관하다.
     */
    @PluginMethod
    public void okxRubik(PluginCall call) {
        final String path = call.getString("path", "");
        if (path == null || !path.startsWith("/api/v5/rubik/")) {
            call.reject("허용되지 않는 경로입니다.");
            return;
        }
        new Thread(() -> {
            try {
                org.json.JSONArray data = OkxApi.publicGet(path);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("data", data);
                call.resolve(ret);
            } catch (Exception e) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("error", errorText(e));
                call.resolve(ret);
            }
        }).start();
    }

    /**
     * 📊 청산된 포지션 이력 — 매매 DNA·기록 탭의 실계좌 복기.
     *  · 최근 100건(OKX 상한) 중 `days` 일 이내 청산만 돌려준다.
     *  · 키·시크릿은 여전히 네이티브 저장소에만 있고, 웹에는 체결 요약만 내려간다.
     */
    @PluginMethod
    public void okxPositionHistory(PluginCall call) {
        final OkxApi.Keys keys = AutoTradeStore.keys(getContext());
        final int days = call.getInt("days", 90);
        if (keys == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "API 키가 저장되어 있지 않습니다.");
            call.resolve(ret);
            return;
        }
        new Thread(() -> {
            try {
                org.json.JSONArray rows = OkxApi.positionHistory(keys, days);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("rows", rows);
                call.resolve(ret);
            } catch (Exception e) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("error", errorText(e));
                if (e instanceof OkxApi.ApiException) ret.put("code", ((OkxApi.ApiException) e).code);
                call.resolve(ret);
            }
        }).start();
    }

    /**
     * 주문 — 레버리지 설정 후 시장가(+TP/SL) 주문.
     * body 는 웹이 만든 파라미터(PlaceOrderParams)를 그대로 쓰고, 포지션 모드(hedge)만 여기서 보정한다.
     */
    @PluginMethod
    public void okxPlaceOrder(PluginCall call) {
        final OkxApi.Keys keys = AutoTradeStore.keys(getContext());
        final String symbol = call.getString("symbol", "");
        if (keys == null) {
            call.reject("API 키가 연결되지 않았습니다.");
            return;
        }
        if (symbol == null || symbol.isEmpty()) {
            call.reject("symbol required");
            return;
        }
        // 매매 스타일·고정 상한 없음(v1.5.7) — 요청 배율은 계약 최대 배율(모르면 100x)까지만 쓴다.
        final int wantedLeverage = Math.max(1, call.getInt("leverage", 1));
        final String declaredMode = call.getString("holdMode", "");
        final String requestedSide = call.getString("side", "buy");
        final String orderType = call.getString("orderType", "market");
        final String price = call.getString("price", "");
        final String size = call.getString("size", "");
        final String clientOid = call.getString("clientOid", "");
        final String tradeSideParam = call.getString("tradeSide", "");
        final String tp = call.getString("presetStopSurplusPrice", "");
        final String sl = call.getString("presetStopLossPrice", "");
        final String reduceOnly = call.getString("reduceOnly", "");
        final String marginMode = call.getString("marginMode", "");

        new Thread(() -> {
            try {
                if (size == null || size.isEmpty()) throw new Exception("주문 수량이 비어 있습니다.");
                int leverage = wantedLeverage;
                OkxApi.ContractLimits capLimits = OkxApi.contractLimits(symbol);
                int cap = capLimits != null && capLimits.maxLever > 0 ? Math.min(capLimits.maxLever, 1000) : 100;
                leverage = Math.max(1, Math.min(cap, wantedLeverage));
                String posMode = declaredMode == null ? "" : declaredMode;
                if (posMode.isEmpty()) {
                    try {
                        posMode = OkxApi.holdMode(keys, symbol);
                    } catch (Exception e) {
                        posMode = "one_way_mode";
                    }
                }
                boolean hedge = posMode != null && posMode.toLowerCase(Locale.ROOT).contains("hedge");

                org.json.JSONObject body = new org.json.JSONObject();
                body.put("symbol", symbol);
                body.put("productType", OkxApi.PRODUCT);
                body.put("marginMode", marginMode == null || marginMode.isEmpty()
                    ? MarginMode.DEFAULT : MarginMode.of(marginMode));
                body.put("marginCoin", call.getString("marginCoin", OkxApi.MARGIN_COIN));
                body.put("size", size);
                body.put("side", requestedSide);
                // 자동 보정(포지션 모드 전환·증거금 캡)이 쓸 힌트 — 화면이 아는 값을 그대로 넘긴다(v1.5.5).
                body.put("posMode", hedge ? "hedge_mode" : "one_way_mode");
                body.put("leverageHint", leverage);
                body.put("orderType", orderType);
                if ("limit".equals(orderType) && price != null && !price.isEmpty()) {
                    body.put("price", price);
                    body.put("force", "gtc");
                }
                if (clientOid != null && !clientOid.isEmpty()) body.put("clientOid", clientOid);
                if (hedge) {
                    // v2 는 tradeSide(open/close), v3(통합계정)는 posSide(long/short) — OkxApi 가 골라 쓴다.
                    body.put("tradeSide", tradeSideParam == null || tradeSideParam.isEmpty() ? "open" : tradeSideParam);
                    // ★ posSide 는 **대상 포지션의 방향**이다. 주문 side 로 추론하면 롱 청산(sell)이 숏 진입으로 뒤집힌다.
                    String posSide = call.getString("posSide", "");
                    if (posSide == null || posSide.isEmpty()) {
                        boolean closing = "close".equalsIgnoreCase(tradeSideParam);
                        if (closing) posSide = "buy".equals(requestedSide) ? "short" : "long";
                        else posSide = "buy".equals(requestedSide) ? "long" : "short";
                    }
                    body.put("posSide", posSide);
                }
                if (reduceOnly != null && !reduceOnly.isEmpty()) body.put("reduceOnly", reduceOnly);
                if (tp != null && !tp.isEmpty()) body.put("presetStopSurplusPrice", tp);
                if (sl != null && !sl.isEmpty()) body.put("presetStopLossPrice", sl);

                String holdSide = null;
                if (hedge) holdSide = "buy".equals(requestedSide) ? "long" : "short";
                OkxApi.setLeverage(keys, symbol, String.valueOf(leverage), holdSide);

                org.json.JSONObject res = OkxApi.placeOrder(keys, body);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("orderId", res.optString("orderId", ""));
                ret.put("clientOid", res.optString("clientOid", clientOid));
                ret.put("tradeSide", hedge ? body.optString("tradeSide") : "");
                org.json.JSONArray recovery = res.optJSONArray("recovery");
                if (recovery != null && recovery.length() > 0) {
                    JSArray list = new JSArray();
                    for (int i = 0; i < recovery.length(); i++) list.put(recovery.optString(i, ""));
                    ret.put("recovery", list);
                }
                call.resolve(ret);
            } catch (Exception e) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                // 한글 사유(원문 코드 포함) — 화면 로그에 그대로 남는다.
                ret.put("error", errorText(e));
                if (e instanceof OkxApi.ApiException) {
                    OkxApi.ApiException api = (OkxApi.ApiException) e;
                    ret.put("code", api.code);
                    // 원문(거래소 영문 메시지)은 표기에만 쓴다.
                    ret.put("raw", api.getMessage());
                    if (!api.recovery.isEmpty()) {
                        JSArray list = new JSArray();
                        for (String item : api.recovery) list.put(item);
                        ret.put("recovery", list);
                    }
                }
                call.resolve(ret);
            }
        }).start();
    }

    /**
     * 보유 포지션 시장가 청산 — 화면의 `시장가 청산` 버튼.
     * 방향·축소(reduceOnly) 규칙은 `OkxApi.closePosition` 이 계좌 모드(헤지/단방향)에 맞춰 만든다.
     */
    @PluginMethod
    public void okxClosePosition(PluginCall call) {
        final OkxApi.Keys keys = AutoTradeStore.keys(getContext());
        final String symbol = call.getString("symbol", "");
        final String holdSide = call.getString("holdSide", "long");
        final String size = call.getString("size", "");
        final String holdMode = call.getString("holdMode", "");
        final String clientOid = call.getString("clientOid", "");
        if (keys == null) {
            call.reject("API 키가 연결되지 않았습니다.");
            return;
        }
        if (symbol == null || symbol.isEmpty()) {
            call.reject("symbol required");
            return;
        }
        new Thread(() -> {
            try {
                String posMode = holdMode == null ? "" : holdMode;
                if (posMode.isEmpty()) {
                    try {
                        posMode = OkxApi.holdMode(keys, symbol);
                    } catch (Exception e) {
                        posMode = "one_way_mode";
                    }
                }
                org.json.JSONObject res = OkxApi.closePosition(
                        keys,
                        symbol,
                        holdSide,
                        size,
                        posMode,
                        null,
                        clientOid == null || clientOid.isEmpty() ? null : clientOid);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("orderId", res.optString("orderId", ""));
                ret.put("clientOid", res.optString("clientOid", ""));
                ret.put("posMode", posMode);
                AutoTradeStore.addLog(getContext(), "fill", String.format(Locale.US,
                        "%s %s %s 청산 주문 — 주문 %s",
                        AutoTradeStore.isDemo(getContext()) ? "[모의]" : "[실거래]",
                        symbol,
                        holdSide,
                        res.optString("orderId", res.optString("clientOid", ""))));
                call.resolve(ret);
            } catch (Exception e) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("error", errorText(e));
                if (e instanceof OkxApi.ApiException) ret.put("code", ((OkxApi.ApiException) e).code);
                call.resolve(ret);
            }
        }).start();
    }

    /**
     * 📊 50% 반익절 (v1.1.0) — 지금 포지션 수량을 읽어 `percent`(%) 만큼 시장가 축소한다.
     *  · OkxApi.positions 의 `total` 은 이미 코인 수량(ctVal 환산) — closePosition 이 계약 단위로 다시 맞춘다.
     *  · 헤지/단방향·reduceOnly 규칙은 closePosition 이 계좌 모드에 맞춰 고른다.
     */
    @PluginMethod
    public void okxPartialTp(PluginCall call) {
        final OkxApi.Keys keys = AutoTradeStore.keys(getContext());
        final String symbol = call.getString("symbol", "");
        final String holdSide = call.getString("holdSide", "long");
        final String holdMode = call.getString("holdMode", "");
        final double percent = Math.max(1, Math.min(99, call.getDouble("percent", 50.0)));
        if (keys == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "API 키가 연결되지 않았습니다.");
            call.resolve(ret);
            return;
        }
        if (symbol == null || symbol.isEmpty()) {
            call.reject("symbol required");
            return;
        }
        new Thread(() -> {
            try {
                String posMode = holdMode == null ? "" : holdMode;
                if (posMode.isEmpty()) {
                    try {
                        posMode = OkxApi.holdMode(keys, symbol);
                    } catch (Exception e) {
                        posMode = "one_way_mode";
                    }
                }
                org.json.JSONArray positions = OkxApi.positions(keys);
                double total = 0;
                for (int i = 0; i < positions.length(); i++) {
                    org.json.JSONObject p = positions.optJSONObject(i);
                    if (p == null) continue;
                    if (!symbol.equalsIgnoreCase(p.optString("symbol", ""))) continue;
                    if (!holdSide.equalsIgnoreCase(p.optString("holdSide", ""))) continue;
                    total += p.optDouble("total", 0);
                }
                if (!(total > 0)) throw new OkxApi.ApiException("position", "청산할 포지션이 없습니다.");
                double closeSize = total * percent / 100.0;
                org.json.JSONObject res = OkxApi.closePosition(
                        keys,
                        symbol,
                        holdSide,
                        OkxApi.plain(closeSize),
                        posMode,
                        null,
                        null);
                double remaining = Math.max(0, total - closeSize);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("orderId", res.optString("orderId", ""));
                ret.put("clientOid", res.optString("clientOid", ""));
                ret.put("closed", closeSize);
                ret.put("remaining", remaining);
                ret.put("percent", percent);
                ret.put("posMode", posMode);
                AutoTradeStore.addLog(getContext(), "partial", String.format(Locale.US,
                        "%s %s %s %.0f%% 반익절 — 주문 %s",
                        AutoTradeStore.isDemo(getContext()) ? "[모의]" : "[실거래]",
                        symbol,
                        holdSide,
                        percent,
                        res.optString("orderId", res.optString("clientOid", ""))));
                call.resolve(ret);
            } catch (Exception e) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("error", errorText(e));
                if (e instanceof OkxApi.ApiException) ret.put("code", ((OkxApi.ApiException) e).code);
                call.resolve(ret);
            }
        }).start();
    }

    /**
     * 📊 반익절 뒤 본절 SL 이동 (v1.1.0)
     *  · 기존 SL 알고 주문의 트리거를 진입가로 수정하고, 수정이 안 되면 새 SL 을 먼저 걸고 옛 주문을 취소한다.
     *    (OkxApi.moveStopToBreakeven — 자동매매 서비스가 쓰는 것과 같은 규칙)
     */
    @PluginMethod
    public void okxMoveStopToBreakeven(PluginCall call) {
        final OkxApi.Keys keys = AutoTradeStore.keys(getContext());
        final String symbol = call.getString("symbol", "");
        final String holdSide = call.getString("holdSide", "long");
        final String holdMode = call.getString("holdMode", "");
        final double entry = call.getDouble("entry", 0.0);
        if (keys == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "API 키가 연결되지 않았습니다.");
            call.resolve(ret);
            return;
        }
        if (symbol == null || symbol.isEmpty() || !(entry > 0)) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "종목·진입가가 필요합니다.");
            call.resolve(ret);
            return;
        }
        new Thread(() -> {
            try {
                String posMode = holdMode == null ? "" : holdMode;
                if (posMode.isEmpty()) {
                    try {
                        posMode = OkxApi.holdMode(keys, symbol);
                    } catch (Exception e) {
                        posMode = "one_way_mode";
                    }
                }
                OkxApi.BreakevenResult be = OkxApi.moveStopToBreakeven(keys, symbol, holdSide, entry, posMode);
                JSObject ret = new JSObject();
                ret.put("ok", be.ok);
                ret.put("via", be.via);
                ret.put("trigger", be.trigger);
                ret.put("orderId", be.orderId);
                if (!be.ok) ret.put("error", be.message.isEmpty() ? "손절을 옮기지 못했습니다." : be.message);
                if (be.ok) {
                    AutoTradeStore.addLog(getContext(), "partial", String.format(Locale.US,
                            "%s %s %s 본절 SL 이동 (%s) — %s",
                            AutoTradeStore.isDemo(getContext()) ? "[모의]" : "[실거래]",
                            symbol,
                            holdSide,
                            be.via,
                            be.trigger));
                }
                call.resolve(ret);
            } catch (Exception e) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("error", errorText(e));
                if (e instanceof OkxApi.ApiException) ret.put("code", ((OkxApi.ApiException) e).code);
                call.resolve(ret);
            }
        }).start();
    }

    @PluginMethod
    public void autoTradeStart(PluginCall call) {
        String config = call.getString("config", "");
        String plans = call.getString("plans", "");
        String exitSignals = call.getString("exitSignals", "");
        try {
            if (config != null && !config.isEmpty()) AutoTradeStore.saveConfig(getContext(), new org.json.JSONObject(config));
            if (plans != null && !plans.isEmpty()) AutoTradeStore.savePlans(getContext(), new org.json.JSONArray(plans));
            if (exitSignals != null && !exitSignals.isEmpty()) {
                AutoTradeStore.saveExitSignals(getContext(), new org.json.JSONArray(exitSignals));
            }
        } catch (Exception e) {
            call.reject("설정을 읽을 수 없습니다: " + e.getMessage());
            return;
        }
        Intent intent = new Intent(getContext(), AutoTradeService.class);
        intent.setAction(AutoTradeService.ACTION_START);
        intent.putExtra(AutoTradeService.EXTRA_CONFIG, config);
        intent.putExtra(AutoTradeService.EXTRA_PLANS, plans);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ContextCompat.startForegroundService(getContext(), intent);
            } else {
                getContext().startService(intent);
            }
            AutoTradeStore.setRunning(getContext(), true);
            AutoTradeStore.addLog(getContext(), "info", "자동매매 감시 시작 (" + (AutoTradeStore.isDemo(getContext()) ? "모의투자" : "실거래") + ")");
        } catch (Exception e) {
            call.reject("감시 서비스를 시작하지 못했습니다: " + e.getMessage());
            return;
        }
        call.resolve(toJsObject(AutoTradeStore.status(getContext())));
    }

    @PluginMethod
    public void autoTradeStop(PluginCall call) {
        stopAutoTradeService();
        org.json.JSONObject config = AutoTradeStore.config(getContext());
        try {
            config.put("enabled", false);
            AutoTradeStore.saveConfig(getContext(), config);
        } catch (Exception ignored) {
            /* 설정을 못 쓰더라도 서비스는 멈춘다 */
        }
        call.resolve(toJsObject(AutoTradeStore.status(getContext())));
    }

    @PluginMethod
    public void autoTradeSync(PluginCall call) {
        String config = call.getString("config", "");
        String plans = call.getString("plans", "");
        String exitSignals = call.getString("exitSignals", "");
        try {
            if (config != null && !config.isEmpty()) AutoTradeStore.saveConfig(getContext(), new org.json.JSONObject(config));
            if (plans != null && !plans.isEmpty()) AutoTradeStore.savePlans(getContext(), new org.json.JSONArray(plans));
            // 조기 손절 판단용 진행 중 시그널 — 비어 있어도 넘어오면 그대로 반영한다.
            if (exitSignals != null) {
                AutoTradeStore.saveExitSignals(getContext(), new org.json.JSONArray(exitSignals));
            }
        } catch (Exception e) {
            call.reject("감시 목록을 저장하지 못했습니다: " + e.getMessage());
            return;
        }
        if (AutoTradeStore.running(getContext())) {
            Intent intent = new Intent(getContext(), AutoTradeService.class);
            intent.setAction(AutoTradeService.ACTION_SYNC);
            try {
                getContext().startService(intent);
            } catch (Exception ignored) {
                /* 서비스가 이미 종료됐으면 다음 시작에서 반영된다 */
            }
        }
        call.resolve(toJsObject(AutoTradeStore.status(getContext())));
    }

    @PluginMethod
    public void autoTradeStatus(PluginCall call) {
        call.resolve(toJsObject(AutoTradeStore.status(getContext())));
    }

    /**
     * 1일 손실 한도 초기화 (v1.5.4).
     *
     *  · 사용자가 '손실한도 초기화'를 누르면 **지금 계좌 잔고를 새로 조회**해 오늘의 기준선으로 다시 잡고 잠금을 푼다.
     *  · 웹에서 넘긴 값이 아니라 거래소에서 읽은 값을 쓴다 — 화면이 오래된 잔고를 기준으로 삼지 않게.
     *  · 조회가 실패하면 마지막으로 저장된 잔고로 초기화하고 stale=true 로 알린다(잔고가 0이면 거부).
     *  · 중복 진입 키는 지우지 않는다(같은 시그널로 두 번 들어가 수량이 겹치는 쪽이 더 위험하다).
     */
    @PluginMethod
    public void autoTradeResetDailyLimit(PluginCall call) {
        final OkxApi.Keys keys = AutoTradeStore.keys(getContext());
        if (keys == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("running", false);
            ret.put("error", "API 키가 저장되어 있지 않습니다. 먼저 비트겟 키를 연결해 주세요.");
            call.resolve(ret);
            return;
        }
        new Thread(() -> {
            double equity = 0;
            double available = 0;
            double unrealizedPL = 0;
            String error = null;
            try {
                org.json.JSONObject acc = OkxApi.accounts(keys);
                equity = acc.optDouble("equity", 0);
                available = acc.optDouble("available", 0);
                unrealizedPL = acc.optDouble("unrealizedPL", 0);
                AutoTradeStore.setAccountMode(getContext(), acc.optString("accountMode", OkxApi.knownMode(keys)));
            } catch (Exception e) {
                error = errorText(e);
            }
            boolean stale = false;
            if (!(equity > 0)) {
                // 잔고 조회 실패 — 마지막으로 알던 잔고가 있으면 그것으로 초기화하고 stale 로 알린다.
                equity = AutoTradeStore.lastEquity(getContext());
                available = AutoTradeStore.lastAvailable(getContext());
                unrealizedPL = AutoTradeStore.lastUnrealized(getContext());
                stale = equity > 0;
            }
            if (!(equity > 0)) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("running", AutoTradeStore.running(getContext()));
                ret.put("error", "계좌 잔고를 불러오지 못해 손실 한도를 초기화하지 못했습니다."
                        + (error == null ? " 연결 상태를 확인해 주세요." : " (" + error + ")"));
                call.resolve(ret);
                return;
            }
            AutoTradeStore.resetDaily(getContext(), equity);
            AutoTradeStore.setSnapshot(
                getContext(),
                System.currentTimeMillis(),
                equity,
                available,
                unrealizedPL,
                AutoTradeStore.lastPositions(getContext())
            );
            AutoTradeStore.addLog(getContext(), "info", String.format(Locale.US,
                    "1일 손실 한도 초기화 — 기준 equity $%,.2f (일일 손익 0%%부터 다시 계산)", equity));
            JSObject ret = toJsObject(AutoTradeStore.status(getContext()));
            ret.put("ok", true);
            ret.put("equity", equity);
            ret.put("available", available);
            ret.put("unrealizedPL", unrealizedPL);
            ret.put("dayStartEquity", equity);
            ret.put("dayKey", AutoTradeStore.todayKst());
            ret.put("stale", stale);
            call.resolve(ret);
        }).start();
    }

    /** org.json.JSONObject → Capacitor JSObject (call.resolve 는 JSObject 만 받는다) */
    private JSObject toJsObject(org.json.JSONObject obj) {
        JSObject out = new JSObject();
        if (obj == null) return out;
        java.util.Iterator<String> keys = obj.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            try {
                out.put(key, obj.get(key));
            } catch (Exception ignored) {
                /* 값 하나를 못 옮겨도 나머지는 돌려준다 */
            }
        }
        return out;
    }

    private void stopAutoTradeService() {
        try {
            Intent intent = new Intent(getContext(), AutoTradeService.class);
            intent.setAction(AutoTradeService.ACTION_STOP);
            if (AutoTradeStore.running(getContext())) {
                // 포그라운드 서비스에 중지 명령(Android 12 의 백그라운드 시작 제한도 피한다)
                getContext().startService(intent);
            } else {
                getContext().stopService(intent);
            }
        } catch (Exception ignored) {
            /* 서비스가 없으면 그만 */
        }
        AutoTradeStore.setRunning(getContext(), false);
    }
}
