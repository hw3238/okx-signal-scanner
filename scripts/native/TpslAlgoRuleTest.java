package com.cota.okx;

import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * 네이티브 TP/SL 알고 주문 정규화 단위 검증 — v1.1.3.
 *
 *  Android 의존성이 없는 순수 계산 클래스({@link TpslAlgoRule})만 `javac` 로 컴파일해 실행한다.
 *   실행: npm run check:native
 *
 *  검증 항목
 *   1) 대기 알고 주문 조회 — conditional 과 oco 를 **둘 다** 본다(하나만 보면 OCO SL/TP 가 안 보인다)
 *   2) OCO 정규화 — slTriggerPx/tpTriggerPx → pos_loss·pos_profit 행
 *   3) amend-algos 개별 결과 — data[0].sCode 검사(빈 값은 실패로 본다 → 폴백)
 *   4) 폴백 tdMode — 포지션 mgnMode(isolated)만 격리, 모르면 교차(cross, v1.1.4 기본)
 *   5) algoId 중복 제거 — 두 조회에 같은 주문이 겹쳐도 한 번만
 *   6) 트리거 기준 — 진입 주문과 같은 `last`
 */
public final class TpslAlgoRuleTest {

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
        /* 1) 대기 알고 주문 조회 경로 */
        check("조회 ordType 에 conditional 과 oco 가 모두 있다",
                TpslAlgoRule.PENDING_ORD_TYPES.length == 2
                        && TpslAlgoRule.ORD_TYPE_CONDITIONAL.equals(TpslAlgoRule.PENDING_ORD_TYPES[0])
                        && TpslAlgoRule.ORD_TYPE_OCO.equals(TpslAlgoRule.PENDING_ORD_TYPES[1]),
                String.join(",", TpslAlgoRule.PENDING_ORD_TYPES));
        check("conditional 경로",
                "/api/v5/trade/orders-algo-pending?ordType=conditional&instId=BTC-USDT-SWAP"
                        .equals(TpslAlgoRule.pendingPath("BTC-USDT-SWAP", TpslAlgoRule.ORD_TYPE_CONDITIONAL)),
                TpslAlgoRule.pendingPath("BTC-USDT-SWAP", TpslAlgoRule.ORD_TYPE_CONDITIONAL));
        check("oco 경로 — attachAlgoOrds 로 건 SL/TP 를 찾는 길",
                "/api/v5/trade/orders-algo-pending?ordType=oco&instId=ETH-USDT-SWAP"
                        .equals(TpslAlgoRule.pendingPath("ETH-USDT-SWAP", "oco")),
                TpslAlgoRule.pendingPath("ETH-USDT-SWAP", "oco"));
        check("종목 없이 전체 조회",
                "/api/v5/trade/orders-algo-pending?ordType=conditional"
                        .equals(TpslAlgoRule.pendingPath("", TpslAlgoRule.ORD_TYPE_CONDITIONAL)),
                TpslAlgoRule.pendingPath("", TpslAlgoRule.ORD_TYPE_CONDITIONAL));
        check("null 종목·null ordType 은 conditional 전체 조회",
                "/api/v5/trade/orders-algo-pending?ordType=conditional"
                        .equals(TpslAlgoRule.pendingPath(null, null)),
                TpslAlgoRule.pendingPath(null, null));
        check("대소문자·공백 정리", "/api/v5/trade/orders-algo-pending?ordType=oco&instId=BTC-USDT-SWAP"
                .equals(TpslAlgoRule.pendingPath(" btc-usdt-swap ", " OCO ")),
                TpslAlgoRule.pendingPath(" btc-usdt-swap ", " OCO "));

        /* 2) OCO 정규화 */
        List<String> both = TpslAlgoRule.planTypes("91234.5", "95000");
        check("OCO: SL·TP 둘 다 → pos_loss, pos_profit",
                both.size() == 2 && "pos_loss".equals(both.get(0)) && "pos_profit".equals(both.get(1)),
                String.join(",", both));
        List<String> onlySl = TpslAlgoRule.planTypes("91234.5", "");
        check("SL 만 있으면 pos_loss 한 행", onlySl.size() == 1 && "pos_loss".equals(onlySl.get(0)),
                String.join(",", onlySl));
        List<String> onlyTp = TpslAlgoRule.planTypes("0", "95000");
        check("TP 만 있으면 pos_profit 한 행(0 은 없는 값)",
                onlyTp.size() == 1 && "pos_profit".equals(onlyTp.get(0)), String.join(",", onlyTp));
        check("트리거가 비면 행 없음", TpslAlgoRule.planTypes("", "  ").isEmpty(), "");
        check("음수 트리거는 무시", TpslAlgoRule.planTypes("-1", "-2").isEmpty(), "");
        check("숫자가 아닌 트리거는 무시", TpslAlgoRule.planTypes("abc", "").isEmpty(), "");
        check("손절 행 트리거", "91234.5".equals(TpslAlgoRule.triggerOf("pos_loss", "91234.5", "95000")),
                TpslAlgoRule.triggerOf("pos_loss", "91234.5", "95000"));
        check("익절 행 트리거", "95000".equals(TpslAlgoRule.triggerOf("pos_profit", "91234.5", "95000")),
                TpslAlgoRule.triggerOf("pos_profit", "91234.5", "95000"));

        /* 3) amend-algos 개별 결과 */
        check("sCode 0 은 수정 성공", TpslAlgoRule.amendAccepted("0"), "");
        check("sCode 51008 은 실패(폴백으로 넘어간다)", !TpslAlgoRule.amendAccepted("51008"), "");
        check("응답이 비면 실패로 본다", !TpslAlgoRule.amendAccepted("") && !TpslAlgoRule.amendAccepted(null), "");
        check("공백 섞인 성공 코드", TpslAlgoRule.amendAccepted(" 0 "), "");

        /* 4) 폴백 tdMode — v1.1.4 기본은 교차(cross) */
        check("cross 포지션 → cross", "cross".equals(TpslAlgoRule.tdMode("cross")), "");
        check("CROSS 대소문자 무시", "cross".equals(TpslAlgoRule.tdMode(" CROSS ")), "");
        check("isolated → isolated", "isolated".equals(TpslAlgoRule.tdMode("isolated")), "");
        check("모르면 cross(교차 기본)", "cross".equals(TpslAlgoRule.tdMode(""))
                && "cross".equals(TpslAlgoRule.tdMode(null)), "");
        check("net 같은 표기도 cross", "cross".equals(TpslAlgoRule.tdMode("net")), "");

        /* 5) algoId 중복 제거 */
        Set<String> seen = new HashSet<>();
        check("처음 본 algoId 사용", TpslAlgoRule.markSeen("A1", seen), "");
        check("두 번째 조회의 같은 algoId 는 건너뜀", !TpslAlgoRule.markSeen("A1", seen), "");
        check("다른 algoId 는 사용", TpslAlgoRule.markSeen("A2", seen), "");
        check("algoId 가 없으면 그대로 사용", TpslAlgoRule.markSeen("", seen) && TpslAlgoRule.markSeen(null, seen), "");

        /* 6) 트리거 기준 */
        check("트리거 기준은 last(진입 주문과 동일)", "last".equals(TpslAlgoRule.TRIGGER_PX_TYPE),
                TpslAlgoRule.TRIGGER_PX_TYPE);

        System.out.println();
        System.out.println("네이티브 TP/SL 알고 주문 정규화 단위 검증: " + pass + "/" + (pass + fail) + " 통과");
        if (fail > 0) System.exit(1);
    }
}
