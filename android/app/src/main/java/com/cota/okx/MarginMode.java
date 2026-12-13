package com.cota.okx;

import java.util.Locale;

/**
 * 증거금 모드 규칙 — v1.1.4 부터 COTA 의 **기본은 교차(cross)** 다.
 *
 *  · 진입(자동매매·원클릭 주문)·부분익절·청산·본절 SL 이 모두 같은 `tdMode`/`mgnMode` 를 쓰지 않으면
 *    OKX 는 주문을 거절한다(51000 · 59000). 그래서 기본값을 한 곳에 모아 두고 모든 호출부가 이 값을 쓴다.
 *  · 명시적으로 `isolated` 를 요청한 경우(예전 포지션·화면 값)만 격리를 유지한다.
 *  · 이미 열린 포지션은 거래소가 알려 준 `mgnMode` 를 그대로 써야 한다 — 그래서 {@link #of(String)} 은
 *    "isolated 가 아니면 전부 cross" 로 판정한다(빈 값·net 같은 표기도 cross).
 *
 *  Android·org.json 의존성이 없는 순수 계산만 담는다({@link TpslAlgoRule} 과 같은 방식).
 *  검증: `scripts/native/MarginModeTest.java` (`npm run check:native`)
 */
public final class MarginMode {

    /** COTA 기본 증거금 모드 — 교차 */
    public static final String DEFAULT = "cross";
    /** 격리 모드 표기 */
    public static final String ISOLATED = "isolated";

    private MarginMode() {}

    /**
     * 요청/포지션의 증거금 모드 표기 → OKX `tdMode`·`mgnMode` 값.
     *   of("cross")    → "cross"
     *   of(" CROSS ")  → "cross"
     *   of("isolated") → "isolated"
     *   of("") / null  → "cross"  (COTA 기본)
     *   of("net")      → "cross"  (모르는 표기는 기본값)
     */
    public static String of(String raw) {
        return ISOLATED.equals(trim(raw).toLowerCase(Locale.ROOT)) ? ISOLATED : DEFAULT;
    }

    /** 값이 비었는가 — 호출부가 "요청값 없음"을 구분할 때 쓴다 */
    public static boolean isBlank(String raw) {
        return trim(raw).isEmpty();
    }

    /**
     * 교차 모드에서는 `posSide` 를 보내지 않는다 — OKX 는 cross 에서 방향별 레버리지를 받지 않고
     * 넘기면 51000(Parameter posSide error)으로 거절하는 계정이 있다.
     * 격리(isolated)에서만 방향을 붙인다.
     */
    public static boolean needsPosSide(String mgnMode, String holdSide) {
        return ISOLATED.equals(of(mgnMode)) && !isBlank(holdSide);
    }

    /**
     * set-leverage 실패가 "posSide 누락" 때문인가 — 헤지(롱숏) 계좌에서 OKX 가 cross 에도 방향을
     * 요구하는 응답이 있어, 그때만 방향을 붙여 한 번 더 시도한다.
     */
    public static boolean posSideRequired(String code, String message) {
        // 51000 은 파라미터 오류 일반 — 문구에 posSide 가 있을 때만 방향 누락으로 본다.
        return trim(message).toLowerCase(Locale.ROOT).contains("posside");
    }

    private static String trim(String value) {
        return value == null ? "" : value.trim();
    }
}
