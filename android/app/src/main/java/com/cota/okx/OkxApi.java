package com.cota.okx;

import android.content.Context;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.ConcurrentHashMap;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * ⚡ OKX v5 선물 API (COTA OKX 네이티브)
 *
 *  · 서명: `Base64(HMAC-SHA256(timestamp + method + requestPath + body, secret))`,
 *    timestamp 는 ISO-8601 UTC(`yyyy-MM-dd'T'HH:mm:ss.SSS'Z'`).
 *    헤더 `OK-ACCESS-KEY / OK-ACCESS-SIGN / OK-ACCESS-TIMESTAMP / OK-ACCESS-PASSPHRASE`,
 *    모의투자는 `x-simulated-trading: 1`(시스템 계정 키 필요).
 *  · 수량 단위: OKX 는 **계약 수(sz)** 다. COTA 는 전략·리스크를 코인 수량으로 계산하므로
 *    이 클래스가 `코인 수량 ⇄ 계약 수(÷ctVal, lotSz 내림)` 변환을 전담한다.
 *  · 종목 표기: 내부(전략·일지·알림)는 `BTCUSDT`, OKX 는 `BTC-USDT-SWAP` — 여기서만 변환한다.
 *  · 공개 메서드 이름은 기존 자동매매 서비스(AutoTradeService)·플러그인(AppShellPlugin)이 쓰던 것과 같게
 *    맞췄다(로직 100% 유지). 구현만 OKX 용으로 새로 쓴 파일이다.
 */
public final class OkxApi {

    public static final String BASE = "https://www.okx.com";
    /** 주문 body 에 남는 힌트 값(OKX 는 instType=SWAP 을 쓴다) */
    public static final String PRODUCT = "SWAP";
    public static final String MARGIN_COIN = "USDT";

    /** 화면 로그·복구 기록에 쓰는 보정 접두어 */
    public static final String GUARD_PREFIX = "guard:";
    public static final String GUARD_SIZE = "guard:size";
    public static final String GUARD_TP = "guard:tp";

    /** 계좌 가용 증거금의 95% 까지만 주문 수량으로 쓴다 */
    public static final double AVAILABLE_MARGIN_RATIO = 0.95;

    private static final long SETTINGS_TTL_MS = 5 * 60_000L;
    private static final long LIMITS_TTL_MS = 30 * 60_000L;
    private static final long LIMITS_FAIL_TTL_MS = 60_000L;
    private static final long QUOTE_TTL_MS = 5_000L;
    private static final long CANDLE_TTL_MS = 60_000L;

    public static final class Keys {
        public final String apiKey;
        public final String secret;
        public final String passphrase;
        public final boolean demo;

        public Keys(String apiKey, String secret, String passphrase, boolean demo) {
            this.apiKey = apiKey == null ? "" : apiKey.trim();
            this.secret = secret == null ? "" : secret.trim();
            this.passphrase = passphrase == null ? "" : passphrase.trim();
            this.demo = demo;
        }

        public boolean complete() {
            return !apiKey.isEmpty() && !secret.isEmpty() && !passphrase.isEmpty();
        }
    }

    private static final class AccountCache {
        long at;
        String posMode;
    }

    private static final ConcurrentHashMap<String, AccountCache> CACHE = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, ContractLimits> LIMITS = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, Long> LIMITS_FAILED_AT = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, double[]> QUOTE = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, Object[]> CANDLE_CACHE = new ConcurrentHashMap<>();

    private static AccountCache cache(Keys keys) {
        String id = keys == null ? "" : (keys.apiKey + "|" + keys.demo);
        return CACHE.computeIfAbsent(id, k -> new AccountCache());
    }

    public static void forgetAccountMode() {
        CACHE.clear();
    }

    public static String knownMode(Keys keys) {
        if (keys == null) return "unknown";
        String mode = cache(keys).posMode;
        return mode == null || mode.isEmpty() ? "unknown" : mode;
    }

    /** OKX 가 돌려준 오류(sCode/code + msg). */
    public static class ApiException extends Exception {
        public final String code;
        /** 주문 실패 전에 COTA가 스스로 했던 보정 — 화면·로그에 `자동 보정:` 으로 남긴다 */
        public final java.util.List<String> recovery = new java.util.ArrayList<>();

        public ApiException(String code, String message) {
            super(message == null || message.isEmpty() ? "OKX 오류 " + code : message);
            this.code = code;
        }

        /** 사용자가 바로 알아들을 수 있는 문장 — **한글이 먼저**, 원문 코드는 뒤에(괄호). */
        public String friendly() {
            return OkxErrors.format(code, getMessage());
        }

        /** 종목 자체를 쓸 수 없음(상장폐지·거래 제한) — 감시 목록에서 빼야 한다 */
        public boolean symbolGone() {
            return OkxErrors.isSymbolGone(code, getMessage());
        }

        /** 자동 복구 기록을 덧붙인다(중복 없이) */
        public ApiException recovered(String action) {
            if (action != null && !action.isEmpty() && !recovery.contains(action)) recovery.add(action);
            return this;
        }
    }

    /* ------------------------------------------------------------------ *
     * 기호 변환
     * ------------------------------------------------------------------ */

    /** COTA 심볼(`BTCUSDT`) → OKX instId(`BTC-USDT-SWAP`) */
    public static String instId(String symbol) {
        if (symbol == null) return "";
        String raw = symbol.trim().toUpperCase(Locale.ROOT);
        if (raw.contains("-")) return raw;
        String base = raw.endsWith("USDT") ? raw.substring(0, raw.length() - 4) : raw;
        return base + "-USDT-SWAP";
    }

    /** OKX instId(`BTC-USDT-SWAP`) → COTA 심볼(`BTCUSDT`) */
    public static String symbolOf(String instId) {
        if (instId == null) return "";
        String raw = instId.trim().toUpperCase(Locale.ROOT);
        if (!raw.contains("-")) return raw;
        return raw.split("-")[0] + "USDT";
    }

    /* ------------------------------------------------------------------ *
     * 서명 · HTTP
     * ------------------------------------------------------------------ */

    public static String timestamp() {
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        return format.format(new Date());
    }

    public static String sign(String secret, String prehash) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        return Base64.encodeToString(mac.doFinal(prehash.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
    }

    public static String prehash(String timestamp, String method, String requestPath, String body) {
        return timestamp + method.toUpperCase(Locale.ROOT) + requestPath + (body == null ? "" : body);
    }

    /** Private 요청 — 429/50011(한도) 는 한 번 백오프 후 재시도. 응답 `data` 배열을 돌려준다. */
    public static JSONArray request(Keys keys, String method, String path, JSONObject body) throws Exception {
        try {
            return requestOnce(keys, method, path, body == null ? "" : body.toString());
        } catch (ApiException e) {
            if (!isRateLimited(e.code) || !"GET".equalsIgnoreCase(method)) throw e;
            Thread.sleep(650L);
            return requestOnce(keys, method, path, body == null ? "" : body.toString());
        }
    }

    /** 배열 body(cancel-algos 등)용 — 서명은 body 원문으로 한다. */
    public static JSONArray requestRaw(Keys keys, String method, String path, String bodyText) throws Exception {
        return requestOnce(keys, method, path, bodyText == null ? "" : bodyText);
    }

    /** 요청 한도: HTTP 429 · OKX 50011 · 50013 */
    static boolean isRateLimited(String code) {
        return "429".equals(code) || "50011".equals(code) || "50013".equals(code);
    }

    private static JSONArray requestOnce(Keys keys, String method, String path, String bodyText) throws Exception {
        if (keys == null || !keys.complete()) throw new ApiException("no-keys", "API 키가 연결되지 않았습니다.");
        String ts = timestamp();
        String signature = sign(keys.secret, prehash(ts, method, path, bodyText));

        HttpURLConnection conn = (HttpURLConnection) new URL(BASE + path).openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(20000);
        conn.setRequestProperty("Content-Type", "application/json");
        conn.setRequestProperty("OK-ACCESS-KEY", keys.apiKey);
        conn.setRequestProperty("OK-ACCESS-SIGN", signature);
        conn.setRequestProperty("OK-ACCESS-TIMESTAMP", ts);
        conn.setRequestProperty("OK-ACCESS-PASSPHRASE", keys.passphrase);
        conn.setRequestProperty("Accept", "application/json");
        conn.setRequestProperty("User-Agent", "COTA-OKX-Android");
        if (keys.demo) conn.setRequestProperty("x-simulated-trading", "1");
        if (bodyText != null && !bodyText.isEmpty()) {
            conn.setDoOutput(true);
            try (OutputStream out = conn.getOutputStream()) {
                out.write(bodyText.getBytes(StandardCharsets.UTF_8));
            }
        }

        int status = conn.getResponseCode();
        String text = read(conn, status);
        JSONObject res;
        try {
            res = new JSONObject(text);
        } catch (Exception e) {
            throw new ApiException("http-" + status, "OKX 응답을 읽을 수 없습니다 (HTTP " + status + ")");
        }
        String code = res.optString("code", "");
        if (!"0".equals(code)) {
            throw new ApiException(code, res.optString("msg", ""));
        }
        JSONArray data = res.optJSONArray("data");
        return data == null ? new JSONArray() : data;
    }

    private static String read(HttpURLConnection conn, int status) throws Exception {
        StringBuilder sb = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(
                        status >= 200 && status < 300 ? conn.getInputStream() : conn.getErrorStream(),
                        StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) sb.append(line);
        } finally {
            conn.disconnect();
        }
        return sb.toString();
    }

    /** Public 요청 — 서명 없이(가격·캔들·계약 스펙). 실패는 두 번까지 백오프. */
    public static JSONArray publicGet(String path) throws Exception {
        for (int attempt = 0; ; attempt++) {
            try {
                return publicGetOnce(path);
            } catch (ApiException e) {
                if (!isRateLimited(e.code) || attempt >= 2) throw e;
                Thread.sleep(400L * (attempt + 1));
            } catch (Exception e) {
                if (attempt >= 1) throw e;
                Thread.sleep(300L);
            }
        }
    }

    private static JSONArray publicGetOnce(String path) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(BASE + path).openConnection();
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(15000);
        conn.setRequestProperty("User-Agent", "COTA-OKX-Android");
        conn.setRequestProperty("Accept", "application/json");
        int status = conn.getResponseCode();
        String text = read(conn, status);
        JSONObject res = new JSONObject(text);
        String code = res.optString("code", "");
        if (!"0".equals(code)) throw new ApiException(code, res.optString("msg", ""));
        JSONArray data = res.optJSONArray("data");
        return data == null ? new JSONArray() : data;
    }

    /* ------------------------------------------------------------------ *
     * 계정
     * ------------------------------------------------------------------ */

    /** 계좌의 포지션 모드 — `long_short_mode`(헤지) / `net_mode`(단방향). 캐시 5분. */
    public static String posMode(Keys keys) throws Exception {
        AccountCache c = cache(keys);
        long now = System.currentTimeMillis();
        if (c.posMode != null && !c.posMode.isEmpty() && now - c.at < SETTINGS_TTL_MS) return c.posMode;
        JSONArray data = request(keys, "GET", "/api/v5/account/config", null);
        JSONObject row = data.optJSONObject(0);
        String raw = row == null ? "" : row.optString("posMode", "");
        c.posMode = "long_short_mode".equals(raw) ? "long_short_mode" : "net_mode";
        c.at = now;
        return c.posMode;
    }

    /** COTA 가 쓰는 표기 — hedge_mode / one_way_mode */
    public static String holdMode(Keys keys, String symbol) throws Exception {
        return "long_short_mode".equals(posMode(keys)) ? "hedge_mode" : "one_way_mode";
    }

    /**
     * 잔고 — {equity, available, unrealizedPL, accountMode}.
     *  · equity: totalEq(USD 환산 총자산) → 없으면 USDT eq → 없으면 adjEq
     *  · available: USDT availEq(주문 가능) → 없으면 availBal
     */
    public static JSONObject accounts(Keys keys) throws Exception {
        JSONArray data = request(keys, "GET", "/api/v5/account/balance", null);
        JSONObject row = data.optJSONObject(0);
        if (row == null) throw new ApiException("empty", "계좌 잔고를 받지 못했습니다.");
        double usdtEq = 0;
        double usdtAvail = 0;
        JSONArray details = row.optJSONArray("details");
        if (details != null) {
            for (int i = 0; i < details.length(); i++) {
                JSONObject d = details.optJSONObject(i);
                if (d == null) continue;
                if (!"USDT".equalsIgnoreCase(d.optString("ccy", ""))) continue;
                usdtEq = num(d.optString("eq", "0"));
                double availEq = num(d.optString("availEq", "0"));
                double availBal = num(d.optString("availBal", "0"));
                usdtAvail = availEq > 0 ? availEq : availBal;
                break;
            }
        }
        double totalEq = num(row.optString("totalEq", "0"));
        double adjEq = num(row.optString("adjEq", "0"));
        double equity = totalEq > 0 ? totalEq : (usdtEq > 0 ? usdtEq : adjEq);
        double upl = num(row.optString("upl", "0"));
        JSONObject out = new JSONObject();
        out.put("equity", equity);
        out.put("available", usdtAvail > 0 ? usdtAvail : Math.max(0, equity));
        out.put("unrealizedPL", upl);
        out.put("accountMode", "okx");
        return out;
    }

    /**
     * 보유 포지션 — COTA 화면·규칙이 읽는 필드로 맞춰 돌려준다.
     *  · total 은 **코인 수량**(pos × ctVal), holdSide 는 long/short,
     *  · TP/SL 은 대기 중인 조건부 알고 주문에서 붙인다(포지션 응답에는 없다).
     */
    public static JSONArray positions(Keys keys) throws Exception {
        JSONArray data = request(keys, "GET", "/api/v5/account/positions?instType=SWAP", null);
        java.util.Map<String, JSONObject> algos = new java.util.HashMap<>();
        try {
            JSONArray pending = pendingTpslOrders(keys, null);
            for (int i = 0; i < pending.length(); i++) {
                JSONObject a = pending.optJSONObject(i);
                if (a == null) continue;
                String key = a.optString("instId", "") + "|" + a.optString("posSide", "").toLowerCase(Locale.ROOT);
                if (!algos.containsKey(key)) algos.put(key, a);
            }
        } catch (Exception ignored) {
            /* 알고 주문 조회 실패 — SL/TP 없이 나머지 필드만 채운다 */
        }

        JSONArray out = new JSONArray();
        for (int i = 0; i < data.length(); i++) {
            JSONObject p = data.optJSONObject(i);
            if (p == null) continue;
            double pos = num(p.optString("pos", "0"));
            if (Math.abs(pos) < 1e-12) continue;
            String instId = p.optString("instId", "");
            if (!instId.endsWith("-USDT-SWAP")) continue;
            String symbol = symbolOf(instId);
            ContractLimits lim = contractLimits(symbol);
            double ctVal = lim != null && lim.ctVal > 0 ? lim.ctVal : 1;
            String posSide = p.optString("posSide", "");
            boolean longSide = "long".equalsIgnoreCase(posSide) || ("net".equalsIgnoreCase(posSide) && pos > 0);
            String holdSide = longSide ? "long" : "short";
            double avg = num(p.optString("avgPx", "0"));
            double mark = num(p.optString("markPx", "0"));
            double upl = num(p.optString("upl", "0"));
            double margin = num(p.optString("margin", p.optString("imr", "0")));
            double lever = num(p.optString("lever", "0"));

            JSONObject algo = algos.get(instId + "|" + (posSide.isEmpty() ? "net" : posSide.toLowerCase(Locale.ROOT)));
            double sl = algo == null ? 0 : num(algo.optString("slTriggerPx", "0"));
            double tp = algo == null ? 0 : num(algo.optString("tpTriggerPx", "0"));

            JSONObject o = new JSONObject();
            o.put("symbol", symbol);
            o.put("holdSide", holdSide);
            o.put("posSide", holdSide);
            o.put("total", Math.abs(pos) * ctVal);
            o.put("size", Math.abs(pos) * ctVal);
            o.put("openPriceAvg", avg);
            o.put("entryPrice", avg);
            o.put("markPrice", mark);
            o.put("unrealizedPnl", upl);
            o.put("unrealizedPL", upl);
            o.put("margin", margin);
            o.put("marginSize", margin);
            o.put("leverage", lever > 0 ? lever : 0);
            o.put("roePct", margin > 0 ? (upl / margin) * 100 : 0);
            o.put("liqPrice", num(p.optString("liqPx", "0")));
            o.put("presetStopLossPrice", sl);
            o.put("presetStopSurplusPrice", tp);
            o.put("instId", instId);
            out.put(o);
        }
        return out;
    }

    /**
     * 레버리지 설정 — 실패해도 주문을 막지 않는다(이미 같은 배율이면 OKX 가 51010 을 준다).
     *  · v1.1.4 부터 **교차(cross)** 모드가 기본이다. OKX v5 규격에서 `mgnMode=cross` 는 방향별 레버리지를
     *    받지 않으므로 `posSide` 를 붙이지 않는다(붙이면 51000 Parameter posSide error 로 거절되는 계정이 있다).
     *  · 다만 헤지(롱숏) 계좌에서 방향을 요구하는 응답(posSide)이 오면, 그때만 방향을 붙여 한 번 더 시도한다.
     */
    public static void setLeverage(Keys keys, String symbol, String leverage, String holdSide) {
        try {
            request(keys, "POST", "/api/v5/account/set-leverage", leverageBody(symbol, leverage, null));
        } catch (Exception e) {
            String code = e instanceof ApiException ? ((ApiException) e).code : "";
            if (!MarginMode.posSideRequired(code, e.getMessage())) return;
            try {
                request(keys, "POST", "/api/v5/account/set-leverage", leverageBody(symbol, leverage, holdSide));
            } catch (Exception ignored) {
                /* 이미 설정된 배율(51010)·방향 미지원 등 — 주문 자체에 영향이 없으므로 조용히 넘어간다 */
            }
        }
    }

    /** set-leverage body — 교차에서는 posSide 없음, 격리·헤지에서만 방향을 붙인다 */
    private static JSONObject leverageBody(String symbol, String leverage, String holdSide) throws Exception {
        JSONObject body = new JSONObject();
        body.put("instId", instId(symbol));
        body.put("lever", leverage);
        body.put("mgnMode", MarginMode.DEFAULT);
        if (MarginMode.needsPosSide(MarginMode.DEFAULT, holdSide)) body.put("posSide", holdSide);
        return body;
    }

    /* ------------------------------------------------------------------ *
     * 주문
     * ------------------------------------------------------------------ */

    /**
     * 주문 — COTA 정규 파라미터(코인 수량·COTA 심볼)를 OKX 주문으로 변환한다.
     *  · size(코인) → 계약 수 = floor(size / ctVal / lotSz) × lotSz, minSz 검증
     *  · TP/SL 은 attachAlgoOrds(시장가 청산, last 가격 트리거)
     *  · 같은 clOrdId(51603)는 이미 접수된 주문 — 성공으로 돌려준다(중복 주문 방지)
     */
    public static JSONObject placeOrder(Keys keys, JSONObject params) throws Exception {
        if (params == null) throw new ApiException("params", "주문 파라미터가 없습니다.");
        String symbol = params.optString("symbol", "");
        if (symbol.isEmpty()) throw new ApiException("symbol", "종목이 없습니다.");
        ContractLimits lim = contractLimits(symbol);
        if (lim == null) throw new ApiException("contract", "계약 단위를 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.");

        double coins = num(params.optString("size", "0"));
        if (!(coins > 0)) throw new ApiException(GUARD_SIZE, "주문 수량이 0입니다.");
        String sz = contractsText(coins, lim);
        if (sz.isEmpty() || num(sz) < lim.minSz) {
            throw new ApiException(GUARD_SIZE,
                    String.format(Locale.US, "주문 수량이 최소 단위보다 작습니다 (최소 %.8f 코인)", lim.minTradeNum));
        }

        String side = params.optString("side", "buy").toLowerCase(Locale.ROOT);
        boolean buy = "buy".equals(side) || "long".equals(side);
        String orderType = params.optString("orderType", "market").toLowerCase(Locale.ROOT);
        String posMode = params.optString("posMode", "");
        boolean hedge = "hedge_mode".equals(posMode);
        String posSide = params.optString("posSide", "");
        if (posSide.isEmpty()) posSide = buy ? "long" : "short";

        JSONObject body = new JSONObject();
        body.put("instId", instId(symbol));
        // v1.1.4 — 진입 기본은 교차(cross). 화면·자동매매가 다른 모드를 명시하면 그 값을 따른다.
        body.put("tdMode", MarginMode.of(params.optString("marginMode", "")));
        body.put("side", buy ? "buy" : "sell");
        body.put("ordType", "limit".equals(orderType) ? "limit" : "market");
        body.put("sz", sz);
        if (hedge) body.put("posSide", posSide);
        String clientOid = clOrdId(params.optString("clientOid", ""));
        if (!clientOid.isEmpty()) body.put("clOrdId", clientOid);
        if ("limit".equals(orderType)) {
            String price = params.optString("price", "");
            double px = num(price);
            if (!(px > 0)) throw new ApiException("price", "지정가 가격이 비어 있습니다.");
            body.put("px", roundToTick(px, lim.pricePlace, lim.priceEndStep));
        }
        String reduceOnly = params.optString("reduceOnly", "");
        String tradeSide = params.optString("tradeSide", "");
        if ("close".equalsIgnoreCase(tradeSide) || "true".equalsIgnoreCase(reduceOnly)) {
            body.put("reduceOnly", true);
        }

        JSONArray attach = new JSONArray();
        JSONObject algo = new JSONObject();
        String tp = params.optString("presetStopSurplusPrice", "");
        String sl = params.optString("presetStopLossPrice", "");
        double last = lastPriceCached(symbol);
        if (num(tp) > 0) {
            if (last > 0 && ((buy && num(tp) <= last) || (!buy && num(tp) >= last))) {
                throw new ApiException(GUARD_TP, "목표가가 현재가와 같은 방향이라 OKX가 거절합니다. 목표가를 다시 계산합니다.");
            }
            algo.put("tpTriggerPx", roundToTick(num(tp), lim.pricePlace, lim.priceEndStep));
            algo.put("tpOrdPx", "-1");
            algo.put("tpTriggerPxType", "last");
        }
        if (num(sl) > 0) {
            if (last > 0 && ((buy && num(sl) >= last) || (!buy && num(sl) <= last))) {
                throw new ApiException(GUARD_TP, "손절가가 현재가와 같은 방향이라 OKX가 거절합니다. 손절가를 다시 계산합니다.");
            }
            algo.put("slTriggerPx", roundToTick(num(sl), lim.pricePlace, lim.priceEndStep));
            algo.put("slOrdPx", "-1");
            algo.put("slTriggerPxType", "last");
        }
        if (algo.length() > 0) {
            // 헤지 계좌에서는 TP/SL 알고 주문도 포지션 방향을 가진다.
            if (hedge) algo.put("posSide", posSide);
            attach.put(algo);
            body.put("attachAlgoOrds", attach);
        }

        try {
            JSONArray data = request(keys, "POST", "/api/v5/trade/order", body);
            JSONObject row = data.optJSONObject(0);
            if (row == null) throw new ApiException("order", "주문 응답이 비어 있습니다.");
            String sCode = row.optString("sCode", "0");
            if (!"0".equals(sCode)) throw new ApiException(sCode, row.optString("sMsg", ""));
            JSONObject out = new JSONObject();
            out.put("orderId", row.optString("ordId", ""));
            out.put("clientOid", row.optString("clOrdId", clientOid));
            return out;
        } catch (ApiException e) {
            if ("51603".equals(e.code)) {
                // 같은 clOrdId 로 이미 접수된 주문 — 중복 전송하지 않고 성공으로 돌려준다.
                JSONObject out = new JSONObject();
                out.put("orderId", e.getMessage() == null ? "" : "");
                out.put("clientOid", clientOid);
                out.put("duplicate", true);
                return out;
            }
            // 가용 증거금 부족(51008) — 화면이 수량을 줄여 다시 시도할 수 있게 사유를 남긴다.
            throw e;
        }
    }

    /**
     * 시장가 청산. size 는 **코인 수량**. 헤지 계좌는 posSide, 단방향은 reduceOnly 로 닫는다.
     *  · v1.1.4 — `tdMode` 는 청산 대상 포지션의 실제 `mgnMode` 를 따른다(교차 기본).
     *    예전에는 isolated 로 고정돼 교차 포지션의 반익절·청산이 51000 으로 거절될 수 있었다.
     */
    public static JSONObject closePosition(
            Keys keys,
            String symbol,
            String holdSide,
            String size,
            String posMode,
            String marginMode,
            String clientOid) throws Exception {
        if (symbol == null || symbol.isEmpty()) throw new ApiException("symbol", "종목이 없습니다.");
        if (!(num(size) > 0)) throw new ApiException(GUARD_SIZE, "청산할 수량이 없습니다.");
        ContractLimits lim = contractLimits(symbol);
        if (lim == null) throw new ApiException("contract", "계약 단위를 확인하지 못했습니다.");
        String sz = contractsText(num(size), lim);
        if (sz.isEmpty() || num(sz) < lim.minSz) throw new ApiException(GUARD_SIZE, "청산 수량이 최소 단위보다 작습니다.");

        boolean hedge = "hedge_mode".equals(posMode);
        boolean longSide = !"short".equalsIgnoreCase(holdSide == null ? "" : holdSide);
        JSONObject body = new JSONObject();
        body.put("instId", instId(symbol));
        body.put("tdMode", closeTdMode(keys, symbol, longSide, marginMode));
        body.put("side", longSide ? "sell" : "buy");
        body.put("ordType", "market");
        body.put("sz", sz);
        if (!hedge) body.put("reduceOnly", true);
        if (hedge) body.put("posSide", longSide ? "long" : "short");
        String oid = clOrdId(clientOid);
        if (!oid.isEmpty()) body.put("clOrdId", oid);

        JSONArray data = request(keys, "POST", "/api/v5/trade/order", body);
        JSONObject row = data.optJSONObject(0);
        if (row == null) throw new ApiException("order", "청산 주문 응답이 비어 있습니다.");
        String sCode = row.optString("sCode", "0");
        if (!"0".equals(sCode)) throw new ApiException(sCode, row.optString("sMsg", ""));
        JSONObject out = new JSONObject();
        out.put("orderId", row.optString("ordId", ""));
        out.put("clientOid", row.optString("clOrdId", oid));
        return out;
    }

    /* ------------------------------------------------------------------ *
     * 본절 SL (반익절 뒤)
     * ------------------------------------------------------------------ */

    public static final class BreakevenResult {
        public final boolean ok;
        /** 'modify' 기존 SL 수정 · 'place' 새 SL 등록 · 'already' 이미 본절 이상 · 'none' 실패 */
        public final String via;
        public final String trigger;
        public final String orderId;
        public final String message;

        BreakevenResult(boolean ok, String via, String trigger, String orderId, String message) {
            this.ok = ok;
            this.via = via;
            this.trigger = trigger == null ? "" : trigger;
            this.orderId = orderId == null ? "" : orderId;
            this.message = message == null ? "" : message;
        }
    }

    /**
     * 대기 중인 조건부 알고 주문(TP/SL) — COTA 표기로 정규화한다.
     *  · orderId = algoId, planType = pos_loss(손절)/pos_profit(익절), triggerPrice = 트리거
     *
     *  ★ v1.1.3 — 진입 주문이 `attachAlgoOrds` 로 TP+SL 을 함께 걸면 OKX 는 `ordType=oco` 알고 주문을
     *    만든다. 예전에는 `ordType=conditional` 만 조회해서 OCO 주문이 **아예 보이지 않았고**, 그 결과
     *    관제탑 SL/TP 표시도 비었으며 `findStopLossPlan()` 이 null 을 돌려줘 반익절 뒤 본절 SL 수정
     *    (amend-algos) 경로가 통째로 타지 못했다. 두 ordType 을 모두 조회해 algoId 기준으로 중복만
     *    제거하고 합친다. 한쪽 조회가 실패해도 다른 쪽 결과는 살리고, **둘 다** 실패하면 예외를 올린다.
     */
    public static JSONArray pendingTpslOrders(Keys keys, String symbol) throws Exception {
        String target = symbol == null || symbol.isEmpty() ? "" : instId(symbol);
        JSONArray out = new JSONArray();
        java.util.Set<String> seen = new java.util.HashSet<>();
        Exception failure = null;
        for (String ordType : TpslAlgoRule.PENDING_ORD_TYPES) {
            JSONArray data;
            try {
                data = request(keys, "GET", TpslAlgoRule.pendingPath(target, ordType), null);
            } catch (Exception e) {
                failure = e;
                continue;
            }
            for (int i = 0; i < data.length(); i++) {
                JSONObject a = data.optJSONObject(i);
                if (a == null) continue;
                if (!TpslAlgoRule.markSeen(a.optString("algoId", ""), seen)) continue;
                String slPx = a.optString("slTriggerPx", "");
                String tpPx = a.optString("tpTriggerPx", "");
                java.util.List<String> types = TpslAlgoRule.planTypes(slPx, tpPx);
                for (String planType : types) {
                    JSONObject row = new JSONObject();
                    row.put("orderId", a.optString("algoId", ""));
                    row.put("algoId", a.optString("algoId", ""));
                    row.put("instId", a.optString("instId", ""));
                    row.put("symbol", symbolOf(a.optString("instId", "")));
                    row.put("posSide", a.optString("posSide", "net"));
                    row.put("size", a.optString("sz", ""));
                    row.put("state", a.optString("state", ""));
                    row.put("ordType", a.optString("ordType", ordType));
                    // ★ 정규화한 행에도 원문 트리거를 남긴다 — positions() 가 이 값으로 SL/TP 를 채운다.
                    row.put("slTriggerPx", slPx);
                    row.put("tpTriggerPx", tpPx);
                    row.put("planType", planType);
                    row.put("triggerPrice", TpslAlgoRule.triggerOf(planType, slPx, tpPx));
                    out.put(row);
                }
            }
        }
        if (out.length() == 0 && failure != null) throw failure;
        return out;
    }

    /** 이 포지션의 손절 알고 주문 */
    private static JSONObject findStopLossPlan(Keys keys, String symbol, String holdSide, boolean hedge) {
        try {
            JSONArray list = pendingTpslOrders(keys, symbol);
            String target = instId(symbol);
            for (int i = 0; i < list.length(); i++) {
                JSONObject p = list.optJSONObject(i);
                if (p == null) continue;
                if (!"pos_loss".equals(p.optString("planType", ""))) continue;
                if (!target.equalsIgnoreCase(p.optString("instId", ""))) continue;
                if (!BreakevenRule.matchesPosition(p.optString("posSide", ""), holdSide, hedge)) continue;
                return p;
            }
        } catch (Exception ignored) {
            /* 조회 실패 — 아래에서 새 SL 등록을 시도한다 */
        }
        return null;
    }

    /**
     * 반익절 뒤 남은 절반의 손절을 본절가로 옮긴다.
     *  1) 기존 SL 알고 주문의 트리거만 수정(amend-algos) — 가장 깔끔한 길.
     *  2) 수정이 안 되면 새 조건부 SL 을 **먼저** 걸고 옛 주문을 취소한다(무방비 구간 방지).
     */
    public static BreakevenResult moveStopToBreakeven(
            Keys keys, String symbol, String holdSide, double entry, String posMode) {
        boolean hedge = "hedge_mode".equals(posMode);
        boolean longSide = !"short".equalsIgnoreCase(holdSide == null ? "" : holdSide);
        int[] tick = contractTick(symbol);
        int place = tick == null ? 8 : tick[0];
        int step = tick == null ? 1 : tick[1];
        String trigger = BreakevenRule.triggerPrice(longSide, entry, place, step);
        if (trigger.isEmpty()) return new BreakevenResult(false, "none", "", "", "본절가를 계산하지 못했습니다.");

        JSONObject existing = findStopLossPlan(keys, symbol, holdSide, hedge);
        Exception amendError = null;
        if (existing != null) {
            double current = num(existing.optString("triggerPrice", "0"));
            String algoId = existing.optString("algoId", existing.optString("orderId", ""));
            if (!BreakevenRule.worthMoving(longSide, current, entry)) {
                return new BreakevenResult(true, "already", existing.optString("triggerPrice", ""), algoId, "");
            }
            if (!algoId.isEmpty()) {
                try {
                    JSONObject body = new JSONObject();
                    body.put("instId", instId(symbol));
                    body.put("algoId", algoId);
                    body.put("newSlTriggerPx", trigger);
                    body.put("newSlOrdPx", "-1");
                    // ★ 진입 때 attachAlgoOrds 로 'last' 기준 트리거를 걸었다 — 수정도 같은 기준이어야 한다.
                    body.put("newSlTriggerPxType", TpslAlgoRule.TRIGGER_PX_TYPE);
                    JSONArray data = request(keys, "POST", "/api/v5/trade/amend-algos", body);
                    JSONObject row = data.optJSONObject(0);
                    String sCode = row == null ? "" : row.optString("sCode", "");
                    /* ★ 최상위 code="0" 이어도 개별 주문은 data[0].sCode 로 실패할 수 있다.
                       이걸 안 보면 수정이 안 됐는데도 '성공'으로 기록되고 폴백(order-algo)조차 타지 않는다. */
                    if (!TpslAlgoRule.amendAccepted(sCode)) {
                        throw new ApiException(sCode.isEmpty() ? "amend-empty" : sCode,
                                row == null ? "알고 주문 수정 응답이 비어 있습니다." : row.optString("sMsg", ""));
                    }
                    return new BreakevenResult(true, "modify", trigger, algoId, "");
                } catch (Exception e) {
                    amendError = e; /* 수정 미지원·거절 — 새 SL 등록 후 옛 주문 취소 */
                }
            }
        }

        ContractLimits lim = contractLimits(symbol);
        // 포지션 수량과 증거금 모드(mgnMode)를 한 번에 읽는다 — 폴백 주문의 tdMode 를 실제 포지션에 맞춘다.
        JSONObject positionRow = findPositionRow(keys, symbol, longSide);
        double contracts = positionRow == null ? 0 : Math.abs(num(positionRow.optString("pos", "0")));
        if (lim == null || !(contracts > 0)) {
            return new BreakevenResult(false, "none", trigger, "", "포지션 수량을 확인하지 못했습니다.");
        }
        try {
            JSONObject body = new JSONObject();
            body.put("instId", instId(symbol));
            // ★ 격리 고정이 아니라 **포지션의 실제 mgnMode** — 교차 포지션에 isolated 로 걸면 OKX 가 거절한다.
            body.put("tdMode", TpslAlgoRule.tdMode(positionRow.optString("mgnMode", "")));
            body.put("side", longSide ? "sell" : "buy");
            body.put("ordType", TpslAlgoRule.ORD_TYPE_CONDITIONAL);
            body.put("sz", plain(contracts));
            body.put("slTriggerPx", trigger);
            body.put("slOrdPx", "-1");
            body.put("slTriggerPxType", TpslAlgoRule.TRIGGER_PX_TYPE);
            body.put("reduceOnly", true);
            if (hedge) body.put("posSide", longSide ? "long" : "short");
            JSONArray data = request(keys, "POST", "/api/v5/trade/order-algo", body);
            JSONObject row = data.optJSONObject(0);
            String sCode = row == null ? "" : row.optString("sCode", "");
            if (!TpslAlgoRule.amendAccepted(sCode)) {
                throw new ApiException(sCode.isEmpty() ? "order-algo-empty" : sCode,
                        row == null ? "알고 주문 응답이 비어 있습니다." : row.optString("sMsg", ""));
            }
            String newId = row.optString("algoId", "");
            if (existing != null) cancelAlgo(keys, symbol, existing.optString("algoId", existing.optString("orderId", "")));
            return new BreakevenResult(true, "place", trigger, newId, "");
        } catch (Exception e) {
            String reason = e instanceof ApiException ? ((ApiException) e).friendly() : String.valueOf(e.getMessage());
            if (amendError instanceof ApiException) {
                reason = "수정 거절(" + ((ApiException) amendError).code + ") → 새 SL 등록도 실패 — " + reason;
            }
            return new BreakevenResult(false, "none", trigger, "", reason);
        }
    }

    /** 옛 알고 주문 취소 — 실패해도 예외를 던지지 않는다 */
    private static void cancelAlgo(Keys keys, String symbol, String algoId) {
        if (algoId == null || algoId.isEmpty()) return;
        try {
            JSONArray list = new JSONArray();
            JSONObject item = new JSONObject();
            item.put("instId", instId(symbol));
            item.put("algoId", algoId);
            list.put(item);
            // cancel-algos 는 body 가 **배열**이다 — 원문 그대로 서명·전송.
            requestRaw(keys, "POST", "/api/v5/trade/cancel-algos", list.toString());
        } catch (Exception ignored) {
            /* 새 SL 이 더 가까워 먼저 걸린다 — 위험은 제한적 */
        }
    }

    /**
     * 청산·부분익절 주문의 `tdMode` — ① 화면이 명시한 값 ② 대상 포지션의 실제 `mgnMode` ③ 교차(기본).
     *  · ②가 필요한 이유: v1.1.3 까지 열린 격리 포지션이 남아 있으면 cross 로 보낼 때 OKX 가 거절한다.
     *  · 포지션 조회가 실패하면 신규 진입과 같은 교차로 보낸다(조회는 추가 GET 한 번 — 청산은 드물다).
     */
    private static String closeTdMode(Keys keys, String symbol, boolean longSide, String requested) {
        if (!MarginMode.isBlank(requested)) return MarginMode.of(requested);
        JSONObject row = findPositionRow(keys, symbol, longSide);
        if (row != null) {
            String actual = row.optString("mgnMode", "");
            if (!MarginMode.isBlank(actual)) return MarginMode.of(actual);
        }
        return MarginMode.DEFAULT;
    }

    /** 이 포지션의 계정 응답 행(계약 수 `pos`·증거금 모드 `mgnMode`) — 없거나 실패하면 null */
    private static JSONObject findPositionRow(Keys keys, String symbol, boolean longSide) {
        try {
            JSONArray data = request(keys, "GET", "/api/v5/account/positions?instType=SWAP&instId=" + instId(symbol), null);
            for (int i = 0; i < data.length(); i++) {
                JSONObject p = data.optJSONObject(i);
                if (p == null) continue;
                double pos = num(p.optString("pos", "0"));
                if (longSide ? pos > 0 : pos < 0) return p;
            }
        } catch (Exception ignored) {
            /* 조회 실패 — 아래에서 '수량 미확인'으로 처리한다 */
        }
        return null;
    }

    /* ------------------------------------------------------------------ *
     * 수량 · 호가 · 캔들
     * ------------------------------------------------------------------ */

    public static String roundToTick(double price, int pricePlace, int priceEndStep) {
        if (!(price > 0)) return "";
        int pp = Math.max(0, Math.min(8, pricePlace));
        int step = priceEndStep > 0 ? priceEndStep : 1;
        java.math.BigDecimal scale = java.math.BigDecimal.TEN.pow(pp);
        java.math.BigDecimal stepDec = java.math.BigDecimal.valueOf(step);
        java.math.BigDecimal ticks = java.math.BigDecimal.valueOf(price)
                .multiply(scale)
                .divide(stepDec, 0, java.math.RoundingMode.HALF_UP);
        if (ticks.signum() <= 0) ticks = java.math.BigDecimal.ONE;
        java.math.BigDecimal scaled = ticks.multiply(stepDec);
        return new java.math.BigDecimal(scaled.toBigIntegerExact(), pp).stripTrailingZeros().toPlainString();
    }

    /** 계약 스펙 — OKX `/public/instruments` 를 30분 캐시. 실패는 60초 기억. */
    public static final class ContractLimits {
        public final int pricePlace;
        public final int priceEndStep;
        public final int volumePlace;
        public final double minTradeNum;
        public final double minTradeUSDT;
        public final double sizeMultiplier;
        public final int maxLever;
        /** 계약 1개에 담긴 기초자산 수량 */
        public final double ctVal;
        public final double lotSz;
        public final double minSz;

        ContractLimits(
                int pricePlace,
                int priceEndStep,
                int volumePlace,
                double minTradeNum,
                double minTradeUSDT,
                double sizeMultiplier,
                int maxLever,
                double ctVal,
                double lotSz,
                double minSz) {
            this.pricePlace = pricePlace;
            this.priceEndStep = priceEndStep;
            this.volumePlace = volumePlace;
            this.minTradeNum = minTradeNum;
            this.minTradeUSDT = minTradeUSDT;
            this.sizeMultiplier = sizeMultiplier > 0 ? sizeMultiplier : 0;
            this.maxLever = Math.max(0, maxLever);
            this.ctVal = ctVal > 0 ? ctVal : 1;
            this.lotSz = lotSz > 0 ? lotSz : 1;
            this.minSz = minSz > 0 ? minSz : lotSz;
        }
    }

    public static ContractLimits contractLimits(String symbol) {
        if (symbol == null || symbol.isEmpty()) return null;
        ContractLimits cached = LIMITS.get(symbol);
        if (cached != null) return cached;
        Long failedAt = LIMITS_FAILED_AT.get(symbol);
        long now = System.currentTimeMillis();
        if (failedAt != null && now - failedAt < LIMITS_FAIL_TTL_MS) return null;
        try {
            JSONArray data = publicGet("/api/v5/public/instruments?instType=SWAP&instId=" + instId(symbol));
            JSONObject row = data.optJSONObject(0);
            if (row == null) {
                LIMITS_FAILED_AT.put(symbol, now);
                return null;
            }
            String tickSz = row.optString("tickSz", "");
            int[] tick = tickOf(tickSz);
            int pp = tick[0];
            int step = tick[1];
            double ctVal = num(row.optString("ctVal", "1"));
            double lotSz = num(row.optString("lotSz", "1"));
            double minSz = num(row.optString("minSz", "1"));
            double coinStep = lotSz * ctVal;
            int vp = decimalsOf(coinStep);
            double minTradeNum = minSz * ctVal;
            double last = lastPriceCached(symbol);
            double maxLever = num(row.optString("lever", "0"));
            ContractLimits out = new ContractLimits(
                    pp,
                    step,
                    vp,
                    minTradeNum,
                    minTradeNum * (last > 0 ? last : 0),
                    1,
                    maxLever > 0 && maxLever < 10000 ? (int) Math.round(maxLever) : 0,
                    ctVal,
                    lotSz,
                    minSz);
            LIMITS.put(symbol, out);
            LIMITS_FAILED_AT.remove(symbol);
            return out;
        } catch (Exception e) {
            LIMITS_FAILED_AT.put(symbol, now);
            return null;
        }
    }

    /** `0.00010` → {5, 10} : 호가 자리수와 10^-자리 기준 배수 */
    public static int[] tickOf(String tickSz) {
        String text = tickSz == null ? "" : tickSz.trim();
        double value = num(text);
        if (!(value > 0)) return new int[]{0, 1};
        int decimals = 0;
        int dot = text.indexOf('.');
        if (dot >= 0) {
            String frac = text.substring(dot + 1).replaceAll("0+$", "");
            decimals = frac.length();
        }
        int pp = Math.max(0, Math.min(8, decimals));
        int step = (int) Math.round(value * Math.pow(10, pp));
        return new int[]{pp, step > 0 ? step : 1};
    }

    /** 수량 스텝(lotSz×ctVal)의 소수 자리 — 표시·내림 기준 */
    public static int decimalsOf(double step) {
        if (!(step > 0)) return 0;
        for (int d = 0; d <= 8; d++) {
            double scaled = step * Math.pow(10, d);
            if (Math.abs(scaled - Math.round(scaled)) < 1e-9) return d;
        }
        return 8;
    }

    public static int[] contractTick(String symbol) {
        ContractLimits lim = contractLimits(symbol);
        if (lim == null) return null;
        return new int[]{lim.pricePlace, lim.priceEndStep};
    }

    /** 코인 수량 → OKX 계약 수 문자열(lotSz 내림). 실패하면 "" */
    public static String contractsText(double coins, ContractLimits lim) {
        if (lim == null || !(coins > 0)) return "";
        double contracts = coins / lim.ctVal;
        double lots = Math.floor(contracts / lim.lotSz + 1e-9);
        double sz = lots * lim.lotSz;
        if (!(sz > 0)) return "";
        return plain(sz);
    }

    public static String floorToStep(double qty, int volumePlace, double sizeMultiplier) {
        return QtyStep.floor(qty, volumePlace, sizeMultiplier);
    }

    /** 소수 문자열 — 과학적 표기 없이, 불필요한 0 제거 */
    public static String plain(double value) {
        java.math.BigDecimal bd = java.math.BigDecimal.valueOf(value).stripTrailingZeros();
        return bd.toPlainString();
    }

    /** 마지막 체결가(5초 캐시) — 주문 직전 TP/SL 방향 검사에 쓴다. 실패하면 0 */
    public static double lastPriceCached(String symbol) {
        if (symbol == null || symbol.isEmpty()) return 0;
        double[] cached = QUOTE.get(symbol);
        long now = System.currentTimeMillis();
        if (cached != null && now - (long) cached[1] < QUOTE_TTL_MS) return cached[0];
        try {
            double price = lastPrice(symbol);
            if (price > 0) QUOTE.put(symbol, new double[]{price, now});
            return price > 0 || cached == null ? price : cached[0];
        } catch (Exception e) {
            return cached == null ? 0 : cached[0];
        }
    }

    public static double lastPrice(String symbol) throws Exception {
        JSONArray data = publicGet("/api/v5/market/ticker?instId=" + instId(symbol));
        JSONObject row = data.optJSONObject(0);
        return row == null ? 0 : num(row.optString("last", "0"));
    }

    /**
     * 마감된 캔들 — OKX 는 최신 봉이 0번이라 **뒤집어** 오름차순으로 준다.
     *  · confirm === "1" 인 봉만(진행 중 봉 제외) — 조기 손절 판정이 흔들리지 않게.
     *  · granularity 는 COTA 표기(`5m`·`15m`·`1H`·`4H`) 그대로 OKX bar 와 같다.
     */
    public static double[][] candlesClosed(String symbol, String granularity, int limit, long barMs) {
        int want = Math.max(10, Math.min(300, limit + 1));
        String key = symbol + "|" + granularity + "|" + want;
        long now = System.currentTimeMillis();
        Object[] cached = CANDLE_CACHE.get(key);
        if (cached != null && now - (long) cached[1] < CANDLE_TTL_MS) return (double[][]) cached[0];
        try {
            JSONArray data = publicGet("/api/v5/market/candles?instId=" + instId(symbol)
                    + "&bar=" + granularity + "&limit=" + want);
            java.util.List<double[]> rows = new java.util.ArrayList<>();
            for (int i = 0; i < data.length(); i++) {
                JSONArray row = data.optJSONArray(i);
                if (row == null || row.length() < 9) continue;
                if (!"1".equals(row.optString(8, "0"))) continue;
                double[] c = new double[]{
                        num(row.optString(0)),
                        num(row.optString(1)),
                        num(row.optString(2)),
                        num(row.optString(3)),
                        num(row.optString(4)),
                        num(row.optString(6, row.optString(5))),
                };
                if (c[0] > 0 && c[4] > 0) rows.add(c);
            }
            rows.sort((a, b) -> Double.compare(a[0], b[0]));
            double[][] out = rows.toArray(new double[0][]);
            CANDLE_CACHE.put(key, new Object[]{out, now});
            return out;
        } catch (Exception e) {
            return cached == null ? new double[0][] : (double[][]) cached[0];
        }
    }

    /* ------------------------------------------------------------------ *
     * 실계좌 과거 포지션 (매매 DNA · 기록)
     * ------------------------------------------------------------------ */

    /**
     * 청산된 포지션 이력 — 최근 `limit`개(최대 100). COTA DNA 가 읽는 필드로 맞춘다.
     *   symbol·holdSide·netProfit(수수료·펀딩 반영)·marginSize·openTime·closeTime·leverage
     */
    public static JSONArray positionHistory(Keys keys, int days) throws Exception {
        int limit = 100;
        JSONArray data = request(keys, "GET", "/api/v5/account/positions-history?instType=SWAP&limit=" + limit, null);
        long since = System.currentTimeMillis() - Math.max(1, days) * 86_400_000L;
        JSONArray out = new JSONArray();
        for (int i = 0; i < data.length(); i++) {
            JSONObject p = data.optJSONObject(i);
            if (p == null) continue;
            String instId = p.optString("instId", "");
            if (!instId.endsWith("-USDT-SWAP")) continue;
            long closedAt = (long) num(p.optString("uTime", "0"));
            if (closedAt > 0 && closedAt < since) continue;
            String posSide = p.optString("posSide", "");
            double pnl = num(p.optString("realizedPnl", p.optString("pnl", "0")));
            double fee = num(p.optString("fee", "0"));
            double funding = num(p.optString("fundingFee", "0"));
            double liq = num(p.optString("liqPenalty", "0"));
            double net = pnl - Math.abs(fee) + funding - Math.abs(liq);
            double margin = num(p.optString("margin", "0"));
            double lever = num(p.optString("lever", p.optString("lever", "0")));
            JSONObject row = new JSONObject();
            row.put("symbol", symbolOf(instId));
            row.put("baseCoin", instId.split("-")[0]);
            row.put("holdSide", "short".equalsIgnoreCase(posSide) ? "short" : "long");
            row.put("netProfit", net);
            row.put("pnl", pnl);
            row.put("marginSize", margin);
            row.put("leverage", lever);
            row.put("openTime", (long) num(p.optString("cTime", "0")));
            row.put("closeTime", closedAt);
            row.put("positionId", p.optString("posId", ""));
            row.put("openAvgPrice", num(p.optString("openAvgPx", "0")));
            row.put("closeAvgPrice", num(p.optString("closeAvgPx", "0")));
            out.put(row);
        }
        return out;
    }

    /* ------------------------------------------------------------------ *
     * 잡다
     * ------------------------------------------------------------------ */

    public static double num(String value) {
        try {
            if (value == null || value.isEmpty()) return 0;
            return Double.parseDouble(value);
        } catch (Exception e) {
            return 0;
        }
    }

    public static String maskKey(String key) {
        if (key == null || key.isEmpty()) return "";
        if (key.length() <= 8) return key.substring(0, 2) + "••••";
        return key.substring(0, 6) + "••••••" + key.substring(key.length() - 4);
    }

    /** OKX clOrdId — 영문·숫자만 32자 (하이픈·기타 문자 제거) */
    public static String clOrdId(String raw) {
        if (raw == null) return "";
        String text = raw.replaceAll("[^A-Za-z0-9]", "");
        if (text.length() > 32) text = text.substring(0, 32);
        return text;
    }

    public static Keys keys(Context context) {
        return AutoTradeStore.keys(context);
    }
}
