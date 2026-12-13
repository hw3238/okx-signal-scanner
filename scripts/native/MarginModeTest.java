package com.cota.okx;

/**
 * 증거금 모드 규칙 단위 검증 — v1.1.4.
 *
 *  Android 의존성이 없는 순수 계산 클래스({@link MarginMode})만 `javac` 로 컴파일해 실행한다.
 *   실행: npm run check:native
 *
 *  검증 항목
 *   1) 기본 진입 모드 = 교차(cross)
 *   2) 명시한 isolated 만 격리, 빈 값·모르는 표기(net)는 교차
 *   3) set-leverage 방향(posSide) — 교차에서는 붙이지 않고, posSide 거절 응답만 재시도 대상
 *   4) 청산·부분익절·본절 SL 도 같은 판정(TpslAlgoRule.tdMode)을 쓴다
 */
public final class MarginModeTest {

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
        /* 1) 기본값 */
        check("COTA 기본 증거금 모드 = cross", "cross".equals(MarginMode.DEFAULT), MarginMode.DEFAULT);
        check("요청값이 없으면 교차", "cross".equals(MarginMode.of("")) && "cross".equals(MarginMode.of(null)), "");
        check("자동매매·원클릭 기본 body 도 교차", "cross".equals(MarginMode.of("cross")), "");

        /* 2) 명시값 판정 */
        check("isolated 는 그대로 격리", "isolated".equals(MarginMode.of("isolated")), "");
        check("ISOLATED 대소문자·공백 무시", "isolated".equals(MarginMode.of(" Isolated ")), "");
        check("CROSS 대소문자·공백 무시", "cross".equals(MarginMode.of(" CROSS ")), "");
        check("net 같은 모르는 표기는 교차", "cross".equals(MarginMode.of("net")), "");
        check("빈 값 판별", MarginMode.isBlank("") && MarginMode.isBlank("  ") && MarginMode.isBlank(null), "");
        check("값이 있으면 빈 값 아님", !MarginMode.isBlank("cross") && !MarginMode.isBlank(" isolated "), "");

        /* 3) set-leverage posSide */
        check("교차 모드에서는 posSide 를 보내지 않는다", !MarginMode.needsPosSide(MarginMode.DEFAULT, "long"), "");
        check("교차 + 방향 없음도 posSide 없음", !MarginMode.needsPosSide("cross", null), "");
        check("격리 + 방향이면 posSide 를 보낸다", MarginMode.needsPosSide("isolated", "long")
                && MarginMode.needsPosSide("isolated", "short"), "");
        check("격리라도 방향이 비면 posSide 없음", !MarginMode.needsPosSide("isolated", ""), "");
        check("posSide 거절 응답만 재시도", MarginMode.posSideRequired("51000", "Parameter posSide error"), "");
        check("대소문자 섞인 posSide 문구도 인식", MarginMode.posSideRequired("51000", "parameter POSside error"), "");
        check("다른 파라미터 오류는 재시도하지 않는다", !MarginMode.posSideRequired("51000", "Parameter lever error"), "");
        check("배율 미변경(51010)은 재시도하지 않는다", !MarginMode.posSideRequired("51010", "Leverage not modified"), "");

        /* 4) 청산·부분익절·본절 SL 도 같은 판정 */
        check("본절 SL tdMode: 모르면 교차", "cross".equals(TpslAlgoRule.tdMode("")), "");
        check("본절 SL tdMode: 교차 포지션", "cross".equals(TpslAlgoRule.tdMode("cross")), "");
        check("본절 SL tdMode: 남은 격리 포지션은 격리", "isolated".equals(TpslAlgoRule.tdMode("isolated")), "");

        System.out.println();
        System.out.println("네이티브 증거금 모드 단위 검증: " + pass + "/" + (pass + fail) + " 통과");
        if (fail > 0) System.exit(1);
    }
}
