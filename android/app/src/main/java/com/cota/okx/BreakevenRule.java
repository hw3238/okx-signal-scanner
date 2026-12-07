package com.cota.okx;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.Locale;

/**
 * 🛡 반익절 뒤 본절 스탑로스 (v1.6.4) — 순수 계산만 담는다.
 *
 * 50% 반익절이 체결되면 남은 절반의 위험을 없애기 위해 **거래소에 걸린 손절(SL)을 본절가(진입가)로**
 * 옮긴다. 이 클래스는 그 판단에 필요한 계산만 갖고 있고(Android 의존 없음),
 * 실제 주문 조회·수정은 {@link BitgetApi}, 호출은 {@code AutoTradeService#checkPartialTp} 가 한다.
 *
 *  · 손절 계획 주문 판별: `pos_loss`(포지션 손절) · `loss_plan`(수량 손절)
 *  · 포지션 일치: 헤지 모드는 posSide(long/short) 일치, 단방향은 posSide 가 비었거나 `net`
 *  · 본절가 호가 정렬: 롱은 **아래로 내림**(손실이 생기지 않는 쪽), 숏은 **위로 올림**
 *  · 이미 본절보다 유리한 손절이면 그대로 둔다(수익 보호를 되돌리지 않는다)
 *
 * 검증: `scripts/native/BreakevenRuleTest.java` (`npm run check:native`)
 */
public final class BreakevenRule {

    private BreakevenRule() {}

    /** 손절성 계획 주문 타입인가 — 포지션 손절(pos_loss) 또는 수량 손절(loss_plan) */
    public static boolean isStopLossPlan(String planType) {
        if (planType == null) return false;
        String t = planType.trim().toLowerCase(Locale.ROOT);
        return "pos_loss".equals(t) || "loss_plan".equals(t);
    }

    /** 손익절 계획 주문 조회에서 TP/SL 로 볼 타입인가 */
    public static boolean isTpSlPlan(String planType) {
        if (planType == null) return false;
        String t = planType.trim().toLowerCase(Locale.ROOT);
        return "pos_loss".equals(t)
                || "loss_plan".equals(t)
                || "pos_profit".equals(t)
                || "profit_plan".equals(t)
                || "moving_plan".equals(t);
    }

    /**
     * 이 계획 주문이 해당 포지션의 것인가.
     * 헤지 모드: posSide 가 long/short 로 정확히 일치해야 한다.
     * 단방향: 포지션이 하나뿐이라 posSide 가 비었거나 `net` 이면 그 포지션의 주문이다.
     */
    public static boolean matchesPosition(String planPosSide, String holdSide, boolean hedge) {
        String ps = planPosSide == null ? "" : planPosSide.trim().toLowerCase(Locale.ROOT);
        // 단방향은 포지션이 하나(net)다 — posSide 표기(net·빈 값·long/short)와 무관하게 그 포지션의 주문이다.
        if (!hedge) return true;
        String hs = holdSide == null ? "" : holdSide.trim().toLowerCase(Locale.ROOT);
        return !hs.isEmpty() && ps.equals(hs);
    }

    /**
     * 본절가 — 거래소 호가 배수(priceEndStep × 10^-pricePlace)로 맞춘 문자열.
     *  · 롱 : 손절은 진입가 **아래**여야 하므로 내림(FLOOR).
     *  · 숏 : 손절은 진입가 **위**여야 하므로 올림(CEILING).
     *   triggerPrice(true, 0.25, 4, 1)   → "0.25"
     *   triggerPrice(true, 0.25004, 4, 1) → "0.25"
     *   triggerPrice(false, 0.25004, 4, 1)→ "0.2501"
     */
    public static String triggerPrice(boolean longSide, double entry, int pricePlace, int priceEndStep) {
        if (!(entry > 0) || Double.isNaN(entry) || Double.isInfinite(entry)) return "";
        int pp = Math.max(0, Math.min(8, pricePlace));
        int step = priceEndStep > 0 ? priceEndStep : 1;
        BigDecimal scale = BigDecimal.TEN.pow(pp);
        BigDecimal stepDec = BigDecimal.valueOf(step);
        BigDecimal ticks = BigDecimal.valueOf(entry)
                .multiply(scale)
                .divide(stepDec, 0, longSide ? RoundingMode.FLOOR : RoundingMode.CEILING);
        if (ticks.signum() <= 0) ticks = BigDecimal.ONE; // 0 호가 방지 — 최소 한 틱
        BigDecimal scaled = ticks.multiply(stepDec);
        return new BigDecimal(scaled.toBigIntegerExact(), pp).stripTrailingZeros().toPlainString();
    }

    /**
     * 본절로 옮길 필요가 있는가.
     *  · 롱 : 현재 손절이 진입가보다 아래면(손실 구간) 본절로 올린다.
     *  · 숏 : 현재 손절이 진입가보다 위면 내린다.
     *  · 현재 손절을 모르면(0) 설정해야 하므로 true.
     */
    public static boolean worthMoving(boolean longSide, double currentStop, double entry) {
        if (!(entry > 0)) return false;
        if (!(currentStop > 0)) return true;
        return longSide ? currentStop < entry - 1e-12 : currentStop > entry + 1e-12;
    }

    /** 로그 문구 — `🛡 본절 스탑로스 설정 @ 0.25` */
    public static String logText(String trigger) {
        String t = trigger == null ? "" : trigger.trim();
        return "🛡 본절 스탑로스 설정 @ " + (t.isEmpty() ? "진입가" : t);
    }
}
