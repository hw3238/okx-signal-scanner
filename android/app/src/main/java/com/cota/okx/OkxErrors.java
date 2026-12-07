package com.cota.okx;

import java.util.Locale;

/**
 * OKX v5 오류 코드 → 한국어 안내.
 *
 * 화면·로그에는 **한글이 먼저**, 원문 코드는 뒤에 괄호로 붙인다(`OkxApi.ApiException.friendly`).
 * 웹의 `src/lib/bitgetErrors.ts`(OKX 코드로 갱신)와 같은 표를 쓴다.
 */
public final class OkxErrors {

    private OkxErrors() {}

    public static String format(String code, String raw) {
        String c = code == null ? "" : code.trim();
        String message = raw == null ? "" : raw.trim();
        String lower = message.toLowerCase(Locale.ROOT);

        String ko;
        switch (c) {
            case "no-keys":
                ko = "API 키가 연결되지 않았습니다. 자동매매 화면에서 OKX API 키를 다시 연결해 주세요.";
                break;
            case "50111":
                ko = "API Key가 올바르지 않습니다. OKX에서 키를 다시 확인해 주세요.";
                break;
            case "50113":
                ko = "서명이 맞지 않습니다. Secret Key를 다시 입력해 주세요.";
                break;
            case "50114":
                ko = "Passphrase가 맞지 않습니다. OKX API 생성 시 정한 값을 입력해 주세요.";
                break;
            case "50105":
            case "50112":
                ko = "API 키 권한이 부족합니다. OKX에서 '거래' 권한을 켜 주세요.";
                break;
            case "50103":
                ko = "IP 화이트리스트에 이 기기가 없습니다. OKX API 설정에서 IP 제한을 해제하거나 등록해 주세요.";
                break;
            case "51001":
                ko = "OKX에 없는 종목입니다(상장폐지·티커 변경). 감시 목록에서 제외합니다.";
                break;
            case "51008":
                ko = "가용 증거금이 부족합니다. 수량을 줄이거나 이체 후 다시 시도해 주세요.";
                break;
            case "51010":
                ko = "레버리지가 이미 같은 값입니다.";
                break;
            case "51020":
            case "51121":
                ko = "주문 수량이 OKX 최소 단위보다 작습니다.";
                break;
            case "51131":
                ko = "증거금이 부족해 주문을 받을 수 없습니다.";
                break;
            case "51169":
            case "51171":
                ko = "청산할 포지션이 없습니다(이미 닫힘).";
                break;
            case "51603":
                ko = "같은 주문 번호로 이미 접수된 주문입니다(중복 전송 방지).";
                break;
            case "51000":
                ko = "주문 파라미터가 OKX 규칙과 맞지 않습니다.";
                break;
            case "50011":
            case "50013":
            case "429":
                ko = "OKX 요청 한도를 넘었습니다. 잠시 뒤 자동으로 다시 시도합니다.";
                break;
            case "59000":
                ko = "OKX 계정 설정 때문에 주문할 수 없습니다(포지션 모드·증거금 모드 확인).";
                break;
            case "guard:size":
                ko = "주문 수량이 최소 단위보다 작아 주문하지 않았습니다.";
                break;
            case "guard:tp":
                ko = "목표가·손절가가 현재가와 같은 방향이라 주문하지 않았습니다.";
                break;
            case "contract":
            case "empty":
            case "order":
                ko = message.isEmpty() ? "주문을 처리하지 못했습니다." : message;
                break;
            default:
                ko = "";
        }

        if (ko.isEmpty()) {
            // 코드가 없을 때는 원문 메시지에서 흔한 원인을 짚는다.
            if (lower.contains("insufficient")) ko = "잔고가 부족합니다.";
            else if (lower.contains("too many")) ko = "요청이 너무 잦습니다. 잠시 뒤 다시 시도합니다.";
            else if (lower.contains("does not exist") || lower.contains("instrument")) ko = "OKX에 없는 종목입니다.";
            else if (lower.contains("timestamp")) ko = "기기 시각이 OKX 기준과 다릅니다. 자동 시간 설정을 켜 주세요.";
            else ko = message.isEmpty() ? "OKX 주문을 처리하지 못했습니다." : message;
        }
        return message.isEmpty() || ko.contains(message) ? ko : ko + " (" + c + " · " + message + ")";
    }

    /** 종목 자체를 쓸 수 없음 — 감시 목록에서 빼야 한다 */
    public static boolean isSymbolGone(String code, String raw) {
        String c = code == null ? "" : code.trim();
        if ("51001".equals(c)) return true;
        String lower = raw == null ? "" : raw.toLowerCase(Locale.ROOT);
        return lower.contains("does not exist") || lower.contains("delisted") || lower.contains("instrument id");
    }

    /** 호가 단위 오류(라운딩으로 스스로 고칠 수 있음) */
    public static boolean isPriceTick(String code, String raw) {
        String lower = raw == null ? "" : raw.toLowerCase(Locale.ROOT);
        return "51000".equals(code) && lower.contains("px");
    }

    /** 수량 단위 오류 */
    public static boolean isSize(String code, String raw) {
        String lower = raw == null ? "" : raw.toLowerCase(Locale.ROOT);
        return "51020".equals(code) || "51121".equals(code) || lower.contains("sz");
    }
}
