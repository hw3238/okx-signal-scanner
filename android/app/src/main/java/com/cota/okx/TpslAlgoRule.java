package com.cota.okx;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * 🛡 OKX 대기 알고 주문(TP/SL) 정규화 규칙 — v1.1.3.
 *
 *  Android·org.json 의존성이 없는 **순수 계산**만 담는다({@link BreakevenRule} 과 같은 방식).
 *  실제 조회·수정은 {@link OkxApi}, 검증은 `scripts/native/TpslAlgoRuleTest.java`(`npm run check:native`).
 *
 *  · 조회: 진입 주문이 `attachAlgoOrds` 로 TP/SL 을 달면 OKX 는 `ordType=oco` 알고 주문을 만든다.
 *    `conditional` 만 조회하면 그 SL/TP 가 아예 보이지 않아 관제탑 표시도, 반익절 뒤 본절 SL 수정 경로도 비었다.
 *    → {@link #PENDING_ORD_TYPES} 두 가지를 모두 조회하고 algoId 로 중복만 제거한다.
 *  · 정규화: 원문 `slTriggerPx`/`tpTriggerPx` 를 COTA 표기 `pos_loss`/`pos_profit` 행으로 나눈다.
 *  · 수정(amend-algos): 최상위 `code="0"` 이어도 개별 주문은 `data[0].sCode` 로 실패할 수 있다.
 *  · 트리거 기준은 진입 주문과 같은 `last`(최근 체결가) — 다르면 옛 SL 이 체결가와 어긋난다.
 *  · 폴백 `tdMode` — v1.1.4 부터 기본은 교차(cross), `mgnMode=isolated` 인 포지션만 격리({@link MarginMode}).
 */
public final class TpslAlgoRule {

    /** 진입 주문이 남기는 조건부 알고 주문 */
    public static final String ORD_TYPE_CONDITIONAL = "conditional";
    /** attachAlgoOrds(TP+SL 동시)로 만들어지는 OCO 알고 주문 */
    public static final String ORD_TYPE_OCO = "oco";
    /** 대기 알고 주문 조회에서 **둘 다** 봐야 한다 — 하나라도 빠지면 SL/TP 가 통째로 안 보인다. */
    public static final String[] PENDING_ORD_TYPES = {ORD_TYPE_CONDITIONAL, ORD_TYPE_OCO};

    /** 트리거 가격 기준 — placeOrder 의 attachAlgoOrds 와 같은 값 */
    public static final String TRIGGER_PX_TYPE = "last";

    public static final String PLAN_STOP_LOSS = "pos_loss";
    public static final String PLAN_TAKE_PROFIT = "pos_profit";

    private TpslAlgoRule() {}

    /**
     * `/api/v5/trade/orders-algo-pending` 경로.
     *   pendingPath("BTC-USDT-SWAP", "oco") → "/api/v5/trade/orders-algo-pending?ordType=oco&instId=BTC-USDT-SWAP"
     *   pendingPath("", "conditional")     → "/api/v5/trade/orders-algo-pending?ordType=conditional"
     */
    public static String pendingPath(String instId, String ordType) {
        String type = ordType == null || ordType.trim().isEmpty()
                ? ORD_TYPE_CONDITIONAL
                : ordType.trim().toLowerCase(Locale.ROOT);
        StringBuilder path = new StringBuilder("/api/v5/trade/orders-algo-pending?ordType=").append(type);
        String id = instId == null ? "" : instId.trim().toUpperCase(Locale.ROOT);
        if (!id.isEmpty()) path.append("&instId=").append(id);
        return path.toString();
    }

    /**
     * 원문 트리거 → 정규화 행 종류. 손절이 먼저, 익절이 다음(화면·로그 순서를 고정한다).
     *   planTypes("0.25", "0.5") → [pos_loss, pos_profit]
     *   planTypes("0.25", "")    → [pos_loss]
     *   planTypes("", "")        → []
     */
    public static List<String> planTypes(String slPx, String tpPx) {
        List<String> out = new ArrayList<>(2);
        if (price(slPx) > 0) out.add(PLAN_STOP_LOSS);
        if (price(tpPx) > 0) out.add(PLAN_TAKE_PROFIT);
        return out;
    }

    /** 정규화 행의 트리거 값 — 손절이면 SL, 익절이면 TP */
    public static String triggerOf(String planType, String slPx, String tpPx) {
        String type = planType == null ? "" : planType.trim().toLowerCase(Locale.ROOT);
        return PLAN_STOP_LOSS.equals(type) ? trim(slPx) : trim(tpPx);
    }

    /**
     * `amend-algos` 개별 주문 결과 — `data[0].sCode` 가 "0" 이어야 성공이다.
     * 값이 없으면(빈 배열·빈 문자열) 성공으로 볼 수 없으므로 false → 새 SL 등록 폴백으로 넘긴다.
     */
    public static boolean amendAccepted(String sCode) {
        return "0".equals(trim(sCode));
    }

    /**
     * 포지션의 mgnMode → tdMode. 모르면 **교차**(v1.1.4 COTA 기본).
     *  · 이미 열린 격리 포지션만 isolated 를 유지한다(`mgnMode=isolated`).
     *  · 빈 값·`net` 등 모르는 표기는 기본값 cross 로 본다.
     */
    public static String tdMode(String mgnMode) {
        return MarginMode.of(mgnMode);
    }

    /**
     * 같은 algoId 가 두 조회(conditional·oco)에서 겹칠 때 한 번만 쓰도록 seen 에 넣는다.
     *  · 처음 보는 algoId → true(사용)  · 이미 본 algoId → false(건너뜀)
     *  · algoId 가 비었으면 중복 판단을 할 수 없으므로 true(그대로 사용)
     */
    public static boolean markSeen(String algoId, Set<String> seen) {
        String key = trim(algoId);
        if (key.isEmpty()) return true;
        return seen.add(key);
    }

    private static String trim(String value) {
        return value == null ? "" : value.trim();
    }

    private static double price(String raw) {
        String text = trim(raw);
        if (text.isEmpty()) return 0;
        try {
            double v = Double.parseDouble(text);
            return Double.isNaN(v) || Double.isInfinite(v) ? 0 : v;
        } catch (Exception e) {
            return 0;
        }
    }
}
