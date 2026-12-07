package com.cota.okx;

/**
 * 네이티브 본절 스탑로스 단위 검증 — v1.6.4.
 *
 *  Android 의존성이 없는 순수 계산 클래스({@link BreakevenRule})만 `javac` 로 컴파일해 실행한다.
 *   실행: npm run check:native
 *
 *  검증 항목
 *   1) 손절 계획 주문 판별 — pos_loss·loss_plan 만 손절, pos_profit·profit_plan 은 제외
 *   2) 포지션 일치 — 헤지(long/short) vs 단방향(net·빈 값)
 *   3) 본절가 호가 정렬 — 롱은 내림(손실 방지), 숏은 올림, 스텝 5 코인
 *   4) 이동 필요 판단 — 이미 본절 이상이면 그대로 둔다(수익 보호 유지)
 *   5) 로그 문구 — `🛡 본절 스탑로스 설정 @ ...`
 */
public final class BreakevenRuleTest {

    private static int pass = 0;
    private static int fail = 0;

    private static void check(String name, boolean ok, String detail) {
        if (ok) {
            pass++;
            System.out.println("✅ " + name + (detail.isEmpty() ? "" : " — " + detail));
        } else {
            fail++;
            System.out.println("❌ " + name + (detail.isEmpty() ? "" : " — " + detail));
        }
    }

    public static void main(String[] args) {
        /* 1) 손절 계획 주문 판별 */
        check("pos_loss 는 손절", BreakevenRule.isStopLossPlan("pos_loss"), "");
        check("loss_plan 은 손절", BreakevenRule.isStopLossPlan("loss_plan"), "");
        check("POS_LOSS 대소문자 무시", BreakevenRule.isStopLossPlan("POS_LOSS"), "");
        check("pos_profit 은 손절이 아니다", !BreakevenRule.isStopLossPlan("pos_profit"), "");
        check("profit_plan 은 손절이 아니다", !BreakevenRule.isStopLossPlan("profit_plan"), "");
        check("normal_plan 은 손절이 아니다", !BreakevenRule.isStopLossPlan("normal_plan"), "");
        check("null 은 손절이 아니다", !BreakevenRule.isStopLossPlan(null), "");
        check("TP/SL 묶음 판별", BreakevenRule.isTpSlPlan("moving_plan") && BreakevenRule.isTpSlPlan("pos_profit"), "");
        check("track_plan 은 TP/SL 목록이 아니다", !BreakevenRule.isTpSlPlan("track_plan"), "");

        /* 2) 포지션 일치 */
        check("헤지: 롱 포지션 ↔ posSide long", BreakevenRule.matchesPosition("long", "long", true), "");
        check("헤지: 롱 포지션 ↔ posSide short 불일치", !BreakevenRule.matchesPosition("short", "long", true), "");
        check("헤지: posSide 빈 값은 불일치", !BreakevenRule.matchesPosition("", "long", true), "");
        check("단방향: net 은 같은 포지션", BreakevenRule.matchesPosition("net", "long", false), "");
        check("단방향: 빈 값도 같은 포지션", BreakevenRule.matchesPosition("", "short", false), "");
        check("단방향: long/short 표기는 무시(단일 포지션)", BreakevenRule.matchesPosition("long", "short", false), "");

        /* 3) 본절가 호가 정렬 */
        check("롱 본절: 0.25 그대로", "0.25".equals(BreakevenRule.triggerPrice(true, 0.25, 4, 1)), BreakevenRule.triggerPrice(true, 0.25, 4, 1));
        check("롱 본절: 0.25004 → 0.25 (내림)", "0.25".equals(BreakevenRule.triggerPrice(true, 0.25004, 4, 1)), BreakevenRule.triggerPrice(true, 0.25004, 4, 1));
        check("숏 본절: 0.25004 → 0.2501 (올림)", "0.2501".equals(BreakevenRule.triggerPrice(false, 0.25004, 4, 1)), BreakevenRule.triggerPrice(false, 0.25004, 4, 1));
        check("롱 본절: BTC 91234.56 → 91234.5", "91234.5".equals(BreakevenRule.triggerPrice(true, 91234.56, 1, 1)), BreakevenRule.triggerPrice(true, 91234.56, 1, 1));
        check("숏 본절: BTC 91234.51 → 91234.6", "91234.6".equals(BreakevenRule.triggerPrice(false, 91234.51, 1, 1)), BreakevenRule.triggerPrice(false, 91234.51, 1, 1));
        check("스텝 5 코인: 0.0013 롱 → 0.001 (0.0005 배수 내림)", "0.001".equals(BreakevenRule.triggerPrice(true, 0.0013, 4, 5)), BreakevenRule.triggerPrice(true, 0.0013, 4, 5));
        check("스텝 5 코인: 0.0013 숏 → 0.0015 (0.0005 배수 올림)", "0.0015".equals(BreakevenRule.triggerPrice(false, 0.0013, 4, 5)), BreakevenRule.triggerPrice(false, 0.0013, 4, 5));
        check("가격 0 이면 빈 문자열", BreakevenRule.triggerPrice(true, 0, 4, 1).isEmpty(), "");
        check("음수 가격이면 빈 문자열", BreakevenRule.triggerPrice(true, -1, 4, 1).isEmpty(), "");

        /* 4) 이동 필요 판단 */
        check("롱: 손절이 진입가 아래 → 본절로 올린다", BreakevenRule.worthMoving(true, 95, 100), "");
        check("롱: 손절이 이미 본절 → 그대로", !BreakevenRule.worthMoving(true, 100, 100), "");
        check("롱: 손절이 본절 위(이익 보호) → 그대로", !BreakevenRule.worthMoving(true, 104, 100), "");
        check("숏: 손절이 진입가 위 → 본절로 내린다", BreakevenRule.worthMoving(false, 105, 100), "");
        check("숏: 손절이 이미 본절 → 그대로", !BreakevenRule.worthMoving(false, 100, 100), "");
        check("숏: 손절이 본절 아래(이익 보호) → 그대로", !BreakevenRule.worthMoving(false, 96, 100), "");
        check("손절가를 모르면 설정한다", BreakevenRule.worthMoving(true, 0, 100), "");
        check("진입가가 없으면 옮기지 않는다", !BreakevenRule.worthMoving(true, 95, 0), "");

        /* 5) 로그 문구 */
        check("로그 문구", "🛡 본절 스탑로스 설정 @ 0.25".equals(BreakevenRule.logText("0.25")), BreakevenRule.logText("0.25"));
        check("본절가가 비면 '진입가' 표기", "🛡 본절 스탑로스 설정 @ 진입가".equals(BreakevenRule.logText("  ")), BreakevenRule.logText("  "));

        System.out.println();
        System.out.println("네이티브 본절 스탑로스 단위 검증: " + pass + "/" + (pass + fail) + " 통과");
        if (fail > 0) System.exit(1);
    }
}
