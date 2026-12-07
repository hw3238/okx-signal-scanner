# COTA OKX — OKX USDT 무기한 시그널 터미널

COTA(비트겟판)의 전략·리스크·자동매매 로직을 **그대로** 유지하면서 마켓 데이터를
**OKX v5 USDT 무기한(SWAP)** 으로 바꾼 전용 앱입니다. 웹(GitHub Pages)과 안드로이드 APK가 같은
코드를 쓰고, 전략 엔진·손절폭·자동매매 규칙은 비트겟판과 100% 동일합니다.

| 항목 | 주소 |
| --- | --- |
| 웹 | <https://hw3238.github.io/okx-signal-scanner/> |
| APK | <https://github.com/hw3238/okx-signal-scanner/releases/latest/download/okx-cota-scanner.apk> |
| 패키지 | `com.cota.okx` · 앱 이름 `COTA OKX` |
| 버전 | 1.0.0 (versionCode 1) |

## 핵심 기능

- **7대 매매기법**: `sweep-ob` · `trap-bar-fade` · `break-retest-20` · `momentum-climax` ·
  `crt-fvg-cisd` · `ema-pullback-rsi` · `supertrend-donchian` (코인 전용, 주식·지수 상품 제외)
- **손절폭** 1H 3.5% · 4H 4.5% (ATR 상한 1.8/2.2), 추천 레버리지 손실 상한 80%
- 240분 TTL · 진입 구간 · 자동매매 기본 게이트(승률 45% · 1.2R) · 감시 시그널 고정 노출
- 수익 구간 모멘텀 반전 익절(+0.35R) · 트레일링(+1.2R) · 기법별 조기 손절
  (빠른형 4기법 −0.25R 전량 / 여유형 3기법 −0.45R 50% 분할, 15분+5분봉 AND)
- 반익절 뒤 **본절 SL 이동**(거래소 알고 주문 amend)
- 🪙 알트코인 시그널 탭(주요 20종 제외 · $1M+ · 상위 50)
- 기존 17개 메뉴 도구 + **OKX 전용 3개**

### OKX 전용 추가 기능

1. **⚖️ 롱숏 심리 레이더** — 계좌(개미) vs 포지션(자금) 비율, 테이커 공격 방향, OI 변화를 합친 심리 점수.
   엇갈림(개미 롱·고래 숏) 구간 표시.
2. **💸 펀딩비 차익 레이더** — 8시간 환산·연환산(APR) 랭킹, 다음 정산 카운트다운, ±0.05%(8h) 극단 경보.
3. **🧱 오더북 벽** — `books5` 실시간 + REST 깊이, 매수/매도 잔량 불균형과 대량 벽 탐지.
4. **시그널 카드 롱숏 편향 배지** — 카드마다 계좌 롱 비중/엇갈림 표시.

## OKX v5 이식 메모 (기술)

- **심볼**: 내부(전략·일지·알림·주문)는 비트겟과 같은 `BTCUSDT`, OKX 통신은 `BTC-USDT-SWAP`.
  변환은 `src/api/okx.ts` 의 `toInstId`/`toSymbol` 에서만 한다.
- **캔들**: 최신 봉이 0번 → 시간 오름차순으로 뒤집고, 300봉 상한은 `after` 로 이어 받는다.
  `bar` 는 대소문자 구분(`5m`·`15m`·`1H`·`4H`).
- **수량**: OKX 주문 단위는 계약 수(`sz`). COTA 의 코인 수량을 `계약수 = 코인수량 ÷ ctVal` 로 바꾸고
  `lotSz` 로 내림, `minSz` 검증(`OkxApi.contractsText`).
- **TP/SL**: 주문에 `attachAlgoOrds`(시장가 청산, last 가격 트리거)를 붙인다.
- **본절 SL**: `orders-algo-pending` 에서 SL 알고 주문을 찾아 `amend-algos` 로 트리거만 바꾸고,
  실패하면 새 조건부 SL 을 먼저 건 뒤 옛 주문을 취소한다.
- **토큰화 주식·지수**: OKX 에는 `AAPL`·`SKHYNIX`·`US500` 같은 상품이 함께 상장돼 있다 —
  `isOkxEquity` 로 계약·티커·펀딩·OI 전 단계에서 제외한다.
- **CORS**: OKX `rubik` 통계(롱숏·테이커·OI)는 응답에 `Access-Control-Allow-Origin` 이 없어
  브라우저에서 직접 읽을 수 없다. 웹에서는 펀딩·가격·최근 체결로 계산한 **추정치(추정 라벨)** 를 쓰고,
  APK 에서는 네이티브 프록시(`AppShell.okxRubik`, 허용 경로 `/api/v5/rubik/`)로 원본을 읽는다.

## 네이티브 (안드로이드)

| 파일 | 역할 |
| --- | --- |
| `OkxApi.java` | OKX v5 서명(ISO-8601 UTC) · 잔고 · 포지션 · 레버리지 · 주문/청산 · TP/SL · 본절 SL · 캔들 · 과거 포지션 |
| `OkxErrors.java` | OKX sCode → 한글 사유(원문 코드 병기) |
| `AutoTradeService.java` | 24시간 포그라운드 감시(진입·조기 손절·반익절·본절·1일 손실 한도) |
| `AlertMonitorService.java` | 앱이 꺼져 있어도 지정가·RSI·펀딩·경제지표 알림 (OKX 공개 API 직접 호출) |
| `AppShellPlugin.java` | 웹 브리지(키 저장·주문·포지션·과거 이력·rubik 프록시) |

키·시크릿은 SharedPreferences 에만 저장되고 웹뷰로 원문이 내려오지 않는다.
모의투자는 `x-simulated-trading: 1`(OKX 시스템 계정 키 필요).

## 개발

```bash
npm install
npm run dev          # http://127.0.0.1:5173
npm run build        # tsc -b && vite build
npm run check:okx    # OKX 어댑터·인텔리전스 (실 API 포함)
npm run check:autotrade
npm run check:exchange
npm run check:native # 순수 자바 규칙(javac)
node scripts/qa-okx.mjs   # Playwright 화면 캡처 (/workspace/browser/okx)
```

APK:

```bash
npx cap sync android
cd android && ./gradlew assembleDebug
# 산출물: android/app/build/outputs/apk/debug/app-debug.apk
```

## 배포

`main` 브랜치의 `dist` 를 `gh-pages` 로 올리고, 같은 커밋에 태그 Release 로 APK 를 첨부한다.
`public/version.json` 이 앱 업데이트 확인의 기준이다(버전·APK URL·웹 URL).

## 면책

투자 권유가 아닙니다. 모든 수치는 OKX·업비트·빗썸·alternative.me 공개 API 와 화면 안 계산으로
만들어지며, 판단과 책임은 사용자에게 있습니다.
