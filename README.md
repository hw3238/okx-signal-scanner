# COTA OKX — OKX USDT 무기한 시그널 터미널

COTA(비트겟판)의 전략·리스크·자동매매 로직을 **그대로** 유지하면서 마켓 데이터를
**OKX v5 USDT 무기한(SWAP)** 으로 바꾼 전용 앱입니다. 웹(GitHub Pages)과 안드로이드 APK가 같은
코드를 쓰고, 전략 엔진·손절폭·자동매매 규칙은 비트겟판과 100% 동일합니다.

| 항목 | 주소 |
| --- | --- |
| 웹 | <https://hw3238.github.io/okx-signal-scanner/> |
| APK | <https://github.com/hw3238/okx-signal-scanner/releases/latest/download/okx-cota-scanner.apk> |
| 패키지 | `com.cota.okx` · 앱 이름 `COTA OKX` |
| 버전 | 1.4.1 웹 · APK 1.1.4 (versionCode 6, 네이티브 변경 없음) |

## 핵심 기능

- **7대 매매기법**: `sweep-ob` · `trap-bar-fade` · `break-retest-20` · `momentum-climax` ·
  `crt-fvg-cisd` · `ema-pullback-rsi` · `supertrend-donchian` (코인 전용, 주식·지수 상품 제외)
- **손절폭** 1H 3.5% · 4H 4.5% (ATR 상한 1.8/2.2), 추천 레버리지 손실 상한 80%
- 240분 TTL · 진입 구간 · 자동매매 기본 게이트(승률 45% · 1.2R) · 감시 시그널 고정 노출
- 수익 구간 모멘텀 반전 익절(+0.35R) · 트레일링(+1.2R) · 기법별 조기 손절
  (빠른형 4기법 −0.25R 전량 / 여유형 3기법 −0.45R 50% 분할, 15분+5분봉 AND)
- 반익절 뒤 **본절 SL 이동**(거래소 알고 주문 amend)
- 🪙 알트코인 시그널 탭(주요 20종 제외 · $1M+ · 상위 50)
- 메뉴 18개 도구(행 16 + 자동매매·알트) — v1.1.0에서 6종 정리 · OKX 전용 4종 + 🪂 고점 숏 탐지기(v1.1.1) · v1.4.1에서 실시간 코인 뉴스 제거

### v1.4.1 — 🧹 실시간 코인 뉴스 제거

**표시 계층만** 변경 — 주문 실행·차단 조건·자동매매(`browserAutoTrade.ts`·`okxSign.ts`·`okxPrivate.ts`·`okxPreflight`·`App.tsx`의 `confirmQuickOrder`)은 한 줄도 바꾸지 않았다. APK 재빌드 없음(`versionCode 6` 유지).

- **삭제** — `src/components/NewsTab.tsx`(221줄) · `src/api/cryptoNews.ts`(441줄). 메뉴의 `📰 실시간 코인 뉴스` 항목(`MenuView 'news'` · `TITLES`), 시황 탭의 `📰 실시간 코인 뉴스 보기` 바로가기(`MarketTab` `onOpenNews` · `App.tsx` `openNews`), 뉴스 관련 CSS(`styles.css` · `styles-okx.css` `.news-card`)를 제거했다.
- **뉴스 속보 알림 채널 제거** — `AlertSettings.news`(기본 OFF)와 `alertBridge` 의 `runNewsCheck` · 4분 폴링 · `newsSeen` 저장, 알림 센터·설정의 '코인 뉴스' 채널 칩과 테스트 알림을 제거했다. 백그라운드 알림 채널은 **3종(시그널 · 지정가/지표 · 경제지표)** 으로 줄었다. 경제지표 캘린더·알림과 맞춤 알림(가격·RSI·펀딩)은 그대로다. 안드로이드 소스(`AlertMonitorService` · `AlertStore` · `AlertNotifications` · `AppShellPlugin` · `AndroidManifest`)의 뉴스 감시 코드도 함께 정리했다(APK 미재빌드).
- **메뉴 도구 수** — 그룹 도구 17 → 16, 허브 카운트 19 → 18. 테스트 스크립트의 뉴스 검증을 제거하고 메뉴 수 단언을 16행 · 18도구로 맞췄다.
- **버전** — `package.json` · `public/version.json` · `src/lib/update.ts` `APP_VERSION` = 1.4.1, **versionCode 6 유지(APK 미재빌드)**.

검증: 단위 `check:okx` 188/188 · `check:surge` 112/112 · `check:suspicious` 60/60 · `check:csv` 28/28 · `check:corr` 28/28 · `check:autotrade` 394/394 · `check:stops` ALL PASS · `check:alerts` 79건 · `check:settings` 18/18 · `check:okx-browser` 147/147 · `check:realtime` 48건 · `check:features` 34/34(E2E) · `npm run build` · `:app:compileDebugJavaWithJavac` 통과 · 390×844 헤드리스 UI 9/9(뉴스 항목 · 시황 바로가기 없음, 알림 채널 3종 · 설정 칩 4개, 콘솔 에러 0) · 스크린샷 `work/cota-okx-v1.4.1-menu-no-news.png`. 참고: `realtime-e2e` 는 메뉴 허브 확인 통과, 고래 테이프 가짜 WS 절은 비트겟 전제라 OKX 앱에서 기존부터 불일치(이번 변경 무관) · `alerts-e2e` 는 메뉴 · 알림 채널 확인까지 통과, 12월 경제지표 캘린더 날짜 의존 절에서 시간 초과(이번 변경 무관).

### v1.4.0 — 기록 CSV 내보내기 · 🔗 상관 노출 경고 배지

**표시 계층만** 추가 — 주문 실행·차단 조건·자동매매(`autotrade.ts`·`browserAutoTrade.ts`·`useAutoTrade.ts`·`AutoTradeTab`·`App.tsx`의 `confirmQuickOrder`)은 한 줄도 바꾸지 않았다. APK 재빌드 없음(`versionCode 6` 유지).

- **📄 기록 CSV 내보내기** — `src/lib/csvExport.ts` 신설. `HistoryTab` 요약 카드에 `⬇ CSV 내보내기` 버튼(`data-csv-export`)을 추가하고, 지금 선택한 범위·필터·검색이 적용된 목록을 `cota-okx-history-YYYY-MM-DD.csv`(KST 날짜)로 내려받는다. **UTF-8 BOM(`\uFEFF`)을 맨 앞에 붙여** 엑셀에서 한글 컬럼(감지 시각·종목·코인·타임프레임·방향·전략 ID·전략·진입가·손절가·목표가·손익비(RR)·손절폭(%)·상태·결과(R)·경과 봉·배율·내 진입·내 진입 시각·복기)이 깨지지 않는다. 쉼표·따옴표·개행은 RFC 4180 방식으로 이스케이프(따옴표 두 번 반복)하고, `=`·`+`·`-`·`@`(탭·CR 포함)로 시작하는 **문자열** 셀에는 `'` 를 붙이는 수식 인젝션 가드를 적용한다. **숫자 셀(음수 −0.5 등)은 그대로 둔다.** 빈 목록은 BOM + 헤더 한 줄. 내 진입 기록(`MyTrade`)의 진입 시각·복기 메모도 signalKey 로 붙여 내보낸다.
- **🔗 상관 노출 경고 배지(표시 전용)** — `src/lib/correlation.ts` 신설, 기존 `src/lib/calc.ts` 의 `pearson`·`returnsOf` 를 그대로 재사용한다. **진행 중 시그널(스캐너 카드)** 과 **기록 탭의 진행 중 추적 기록(내 진입 포함)** 에서 같은 방향(롱끼리/숏끼리) 종목 쌍을 최근 120봉 종가 수익률로 비교해 **|r| ≥ 0.70 주의(황색) / |r| ≥ 0.85 강한 상관(빨강)** 배지 `🔗 상관 노출 · 같은 방향 r=0.82 (BTC·ETH)` 를 카드·목록·요약 칩(`🔗 상관 노출 N`)과 기록 탭 경고 패널(`data-corr-panel`)에 표시한다. 반대 방향(롱·숏) 쌍, 종목 1개 이하, 종가 12개 미만은 경고하지 않는다. 같은 심볼이 여러 타임프레임에 있으면 캔들이 가장 긴 시리즈 하나만 쓴다. **자동 차단·주문 경로와 연결하지 않았다**(상관 모듈은 `calc.ts` 만 import · 주문/차단/자동매매 모듈이 상관 모듈을 참조하지 않음을 단위 테스트가 정적 단언). 카드 배지 툴팁에 "표시 전용(주문·차단에 영향 없음)" 명시. 기록 탭은 현재 스캔 시그널 캔들 → 최근 캔들 캐시(24h) 순으로 종가를 찾는다.
- **🧹 미참조 고아 코드 정리(별도 커밋)** — v1.1.0 에서 메뉴에서 뺀 6개 도구의 미참조 파일 11개(컴포넌트 6 · `doppelCard.ts` · `usePropr.ts` · `hyperliquid.ts` · `engine/propr.ts` · `engine/proprUniverse.ts` · 2,742줄)와 구 Propr 스크립트 3개(`propr-check.ts` · `propr-e2e.mjs` · `live-propr-check.mjs` · 1,064줄), `package.json` 의 `check:propr` · `propr-e2e` 를 import/참조 0건을 grep 으로 전수 확인한 뒤 제거했다. 후보 목록의 13파일 중 `engine/strategyLab.ts`(277줄 · `scripts/strategy-tournament.ts` 가 `LAB_STRATEGIES` 를 import)와 `lib/bitgetSign.ts`(190줄 · `scripts/autotrade-check.ts` 가 import)는 **실제 참조가 있어 남겼다.**
- **버전** — `package.json`·`public/version.json`·`src/lib/update.ts` `APP_VERSION` = 1.4.0, **versionCode 6 유지(APK 미재빌드)**. `npm run check:csv` · `npm run check:corr` 추가.

검증: 단위 `check:csv` 28/28 · `check:corr` 28/28 · `check:okx` 188/188 · `check:surge` 112/112 · `check:suspicious` 60/60 · `check:autotrade` 394/394 · `check:stops` ALL PASS · `check:alerts` 79건 · `check:settings` 18/18 · `check:okx-browser` 147/147 · `check:features` 34/34 · `npm run build` · 390×844 헤드리스 UI 실측(CSV 버튼·상관 배지).

### v1.3.0 — 급등 탐색기 알트 전 종목 유니버스 · 🐋 수상한 거래 배지

비트겟판 v1.7.2(`bbc625c`)의 급등 탐색기 두 기능을 OKX용으로 이식했다. **표시 계층만** 변경 — 주문 실행·차단 조건·자동매매(`autotrade.ts`·`browserAutoTrade.ts`·`useAutoTrade.ts`·`AutoTradeTab`·`App.tsx`의 `confirmQuickOrder`)은 한 줄도 바꾸지 않았다.

- **알트 전 종목 유니버스** — `surgeUniverse` 의 24h 거래대금 `$500K` 하한과 상위 200컷을 없애고, OKX 실측 기준 **대형 메이저 30종**(BTC·ETH·SOL·XRP·DOGE·PEPE·NEAR·UNI·SUI·BNB·BCH·FIL·ADA·LTC·LINK·AVAX·ARB·DOT·INJ·ICP·XLM·HBAR·SHIB·ETC·OP·APT·TRX·ATOM·POL·RENDER)과 **스테이블**(USDC 등, `SURGE_STABLE_BASES`)을 뺀 **알트 전 종목**을 스캔한다(계약 목록 단계에서 토큰화 주식·지수·원자재·비USDT 는 그대로 제외). `1000PEPE` 같은 계약 단위 접두사는 `normalizeSurgeBase` 로 같은 코인으로 본다. 24h 거래대금 `$1M` 미만은 제외하지 않고 카드에 '호가 얇음' 경고만 붙인다(`SURGE_THIN_VOLUME`).
  - **실측(2026-12-27 KST, 390×844 헤드리스·실 OKX API)**: 유니버스 알트 **171종 → 255종**(동시각 OKX 코인 286종 중 메이저 30·스테이블 1 제외, 종목 변동으로 255~257종) · 스캔 소요 **11.47초 → 23.58초**(60초 기본 갱신 주기 안) · API 호출 OKX **177 → 295회**(캔들 244 + 체결 49) + 차트 외 소스 77회(DexScreener 64 · CoinGecko 1 · 빗썸 1 · 환율 1) · 실패 종목 **0개** · 429/HTTP 오류 **0건**. 요청 게이트(62ms)는 그대로 두고 `PROBE_LIMIT=48` 로 묶어 60초 안에 들어옴을 확인했다.
- **🐋 수상한 거래(차트 밖 수급)** — `src/engine/suspiciousFlow.ts`·`src/api/onchainRadar.ts`·`src/lib/surgeOi.ts` 신설, `SurgeExplorer` 에 3차 `whale` 단계(상위 후보 `PROBE_LIMIT=48` 종만 정밀 조회). 근거 9종: ① DEX 매수 쏠림(1H ≥20건 & 매수 ≥62%, 또는 5M ≥8건 & ≥75%) ② DEX 회전율(유동성 대비 1H 거래대금 ≥30%) ③ DexScreener 부스트 ④ 고래 체결(OKX 공개 체결 ≥20건·창 ≥1분, 대형 매수 ≥$1,000 & 비중 ≥60%, 연속 매수 ≥3건 가산) ⑤ 가격 보합 중 OI 축적 ⑥ 마이너스 펀딩 심화 ⑦ 빗썸 김프 ⑧ 국내 거래대금 집중 ⑨ CoinGecko 트렌딩. 한 소스가 실패하면 그 근거만 빼고 계속한다. 판정 상수 `SUSPICIOUS_FLAG_SCORE = 30`. DexScreener 검색이 400 으로 거절하는 1글자 심볼(`O`·`A`)은 호출하지 않는다.
  - **점수·정렬 불변(Muse 합의 seq 184)** — `applySuspiciousFlow` 는 카드 맥락(`suspiciousSignals`·`suspiciousScore`·`suspiciousBonus`·`hasSuspicious`)만 붙이고 **급등 점수 `score`(6요건 100점)와 `rankSurgePicks` 정렬 순서는 바꾸지 않는다**(비트겟판과 달리 보너스를 `score` 에 더하지 않음). 참고 점수(0~15)는 카드에 **`참고 +N · 정렬 미반영`**(툴팁: 급등 점수·정렬 순위에는 반영하지 않습니다)과 블록 헤드 `참고 점수 +N (정렬 미반영)` 으로만 표기한다.
  - **UI** — 필터에 `🐋 수상한 거래` 추가(6종, 3열 2줄 그리드), 카드 `🐋 수상한 거래` 배지·근거 블록(라벨·수치·상세·출처 링크), KPI `🐋 수상한 거래 포착`·`차트 외 근거` 소스 상태(DEX·고래 체결·빗썸·트렌딩).
- **버전** — `package.json`·`public/version.json`·`src/lib/update.ts` `APP_VERSION` = 1.3.0, **versionCode 6 유지(APK 미재빌드)**. `npm run check:suspicious` 추가.

검증: 단위 `check:surge` 112/112 · `check:suspicious` 60/60 · `check:okx` 188/188 · `check:autotrade` 394/394 · `check:stops` ALL PASS · `check:alerts` 79 · `check:settings` 18/18 · `check:okx-browser` 147/147 · `check:features` 34/34 · E2E `okx-browser-e2e` 49/49 · `autotrade-e2e` 189/189 · `settings-e2e` 31/31 · 390×844 헤드리스 UI 실측 19/19 · 전/후 실측(`work/cota-okx-v1.3.0-measure-before.json`·`-after.json`) · `npm run build`.

### v1.2.1 — 낡은 데이터 가드 · 진입 전 확인 요약 · 비용/R 배지

Muse 합의 3건(seq 180 — 비용/R 가정 문구에 "펀딩비 제외" 명시 포함). **표시·문구 계층만** 변경하고 주문 실행·차단 조건·자동매매(`autotrade.ts`·`browserAutoTrade.ts`·`useAutoTrade.ts`·`AutoTradeTab`)은 한 줄도 바꾸지 않았다.

- **낡은 데이터 가드** — `src/lib/entryGuard.ts` 신설. 데이터 나이 = `now − state.finishedAt`(없으면 `tickersAt`)이고 `ScannerTab` 상단 상태 바에 마지막 갱신 시각과 나이 배지(`data-age-badge`, `data-age-min`)를 표시한다. 단계는 **신선 0~2분 / 주의 ≤5분("데이터 N분 전") / 경고 ≤10분("오래된 데이터 · 재스캔 권장" + 시그널 카드 빨간 강조·리본) / 위험 >10분(더 강한 빨강 배지)** 이며 경계는 "이하" 포함이다. `settings.refreshSec`이 60초보다 길면 임계값을 2·5·10배로 비례(최소 2/5/10분 — 예: 120초 → 4/10/20분). 1분 타이머로 갱신하고 스캔 중에는 기존 진행률 표시를 유지한다. 판정은 표시 전용 — 시그널 생성·주문 차단 조건은 불변.
- **진입 전 확인 요약** — 원클릭(퀵오더) 확인창이 없어 `App.tsx` `confirmQuickOrder`에 `window.confirm`을 추가하고, 문구는 `entryConfirmText()`가 만든다. **종목 · 방향 · 진입가 · SL 거리(%) · TP1 거리(%) · 다음 펀딩(남은 시간 + 현재 rate, 캐시된 `peekFunding` 데이터가 있을 때만) · 데이터 나이 · 비용/R**를 요약하고 위험(10분 초과)이면 맨 앞에 `🚨` 경고 줄을 붙인다. 확인을 누르면 기존 `autoTrade.quickOrder(signal)`을 그대로 호출한다(주문 인자·금액·레버리지 계산·차단 조건 불변).
- **비용/R 배지** — `비용/R = 왕복 비용% ÷ SL 거리%`, 왕복 비용 = **테이커 0.05%×2 + 슬리피지 0.03%×2 = 0.16% (펀딩비 제외)** — ALPHA 검증 가정과 동일. **0.15R 초과**면 `비용 대비 손절 좁음 · 0.19R` 경고 배지(0.15~0.30R 황색 · 0.30R 초과 빨강), 0.15R 이하는 `비용/R 0.08R` 로 조용히 작게 표시한다. 시그널 카드(`SignalCard` `.rr-pill.cost-r`)와 확인창 양쪽에 나오고, 계산식·가정("… 0.16%, 펀딩비 제외")은 툴팁(`title`)과 경고 시 작은 글씨로 명시한다. SL 거리로 계산할 수 없으면 표시를 생략한다.
- **버전** — `package.json`·`public/version.json`·`src/lib/update.ts` `APP_VERSION` = 1.2.1, **versionCode 6 유지(APK 미재빌드)**.

검증: 단위 `check:okx` 188/188(v1.2.1 35항목 추가) · `check:autotrade` 394/394 · `check:stops` ALL PASS · `check:features` 34/34 · `check:alerts` 79 · `check:settings` 18/18 · `check:surge` 93 · `check:okx-browser` 147/147 · E2E `okx-browser-e2e` 49/49 · `autotrade-e2e` 189/189 · `settings-e2e` 31/31 · 390×844 헤드리스 UI 실측 13/13 · `npm run build`.

### v1.2.0 — 펀딩 정산 카운트다운 수정 · 펀딩보드 ANY 1회 호출 · 허브 스크롤 보정

라이브 실측으로 확인한 표시 버그와 요청 낭비를 고친 작은 패치다. 자동매매 로직(`autotrade.ts`·`browserAutoTrade.ts`·`useAutoTrade.ts`·`AutoTradeTab`)은 건드리지 않았다.

- **펀딩 '다음 정산' 카운트다운** — OKX `/api/v5/public/funding-rate` 응답은 `prevFundingTime ≤ ts ≤ fundingTime ≤ nextFundingTime` 순서이고 **다음 정산 시각은 `fundingTime`**(실측 USDT 스왑 558/558). 기존 코드는 `nextFundingTime` 을 써서 카운트다운이 4·8시간 길게 나오던 것을 `fundingInfoFromRow` 로 고쳐, `fundingTime` 이 미래면 그것을, 이미 지났으면 `nextFundingTime` 으로 폴백한다. 정산 주기(`interval`)는 기존 식 `nextFundingTime − fundingTime` 유지(없으면 `fundingTime − prevFundingTime` 폴백). `fundingRate` 값과 `alertBridge` 의 `funding_hot` 판정(rate·interval 만 사용)은 그대로다.
- **펀딩보드 `instId=ANY` 단일 호출** — `fetchFundingBoard` 가 종목별 `fetchFundingOne` 을 최대 100~150회 부르던 것을 `GET /api/v5/public/funding-rate?instId=ANY` 1회(3분 캐시)로 바꿨다. 응답 847행에는 토큰화 주식·지수·원자재·비USDT 상품이 섞여 있어 `isOkxEquity`·`isFxSymbol`·`isStockSymbol` 로 거르고 **요청한 종목 집합만** 채택한다. ANY 가 실패하거나 응답에 없는 종목은 기존 종목별 호출(동시 6 · 3분 캐시)로 폴백.
- **메뉴 허브 스크롤 위치 기억** — `openMenuView` 가 상태를 바꾸기 **전에** `hubScrollRef.current = window.scrollY` 를 잡고, effect 는 도구를 열 때 맨 위로만 스크롤한다(화면이 짧아진 뒤 읽어 잘린 위치가 저장되던 문제).

검증: `npm run build` · `check:okx` · `check:surge` · `check:alerts` · `check:features` · `check:autotrade` · `check:stops` · 기타 회귀 체크 통과. ANY ↔ 종목별 호출 `fundingRate`·`fundingTime`·`nextUpdate` 동치 대조(BTC·ETH·SOL + 무작위 5종) 통과.

### v1.1.6 — 같은 종목 중복 진입 허용(기본 켜짐, 토글 가능)

현우님 지시(`"종목 중복 진입 허용해"`)로 이미 보유 중인 종목에도 새 시그널이 게이트를 통과하면 추가 진입한다.

- `AutoTradeConfig.allowSameSymbol` 추가(기본 `true` — 필드 없는 구버전 저장본도 `true`로 읽음).
- `evaluateEntry`의 `same-symbol` 차단은 `allowSameSymbol === false`일 때만 — 브라우저 감시(`browserAutoTrade`)의 `held` 차단도 같은 토글을 따름.
- `AutoTradeTab` ② 리스크·안전장치에 **같은 종목 중복 진입 허용(허용/막기)** 토글 추가(저장 버튼으로 반영).
- 같은 시그널 키(`symbol|tf|side|detectedAt`)의 `duplicate` 차단·`maxPositions`·`dailyLossPct`는 그대로 유지.
- 네이티브 `AutoTradeService.java`도 `config.optBoolean("allowSameSymbol", true)`를 따름(웹 설정 동기화에 자동 포함 · APK 재빌드 전까지는 웹 전용 동작).

### v1.1.5 — OKX 공식 규격 대조 + 주문 전 계좌 점검

OKX 공식 스킬(`okx-cex-trade`·`okx-cex-portfolio`·`okx-cex-market`)의 규격과 `src/api/okxPrivate.ts`,
`src/lib/okxErrors.ts`, `src/lib/browserAutoTrade.ts`, `src/hooks/useAutoTrade.ts` 를 항목별로 대조해 고쳤다.
사파리에서 `1 · All operations failed` 로만 보이던 주문 거절의 원인을 화면에서 먼저 진단하는 것이 목적이다.

- **주문 전 계좌 점검(pre-flight)** — `accountPreflight()` + `① OKX API 연결` 카드의 `🔎 주문 전 계좌 점검` 패널.
  읽기 전용 4회(시각·설정·잔고·펀딩)로 ①기기 시각 vs OKX 서버(30초 초과면 50102) ②키 권한 `perm`(read_only면 50120)
  ③포지션 모드(헤지/단방향 — posSide 규칙) ④IP 화이트리스트(50110) ⑤거래 계좌 USDT vs 펀딩 계좌 USDT(51008)
  ⑥계정 등급(포트폴리오 마진은 교차 레버리지 조정 불가)을 확인한다. 치명 항목이 있으면 자동매매 시작을 막고 이유를 보여준다.
- **51008 진단** — 가용 증거금 부족이면 펀딩 계좌 USDT를 읽어 `펀딩 계좌에 USDT $X → OKX 앱 → 자산 → 이체(펀딩→거래)`
  안내를 오류 문장에 붙인다. 거래 계좌가 0이면 연결 확인 줄 아래에 별도 경고도 띄운다.
- **posSide·tdMode 규칙** — 호출부가 모드를 모르면 `accountConfig()` 를 읽어 **헤지면 posSide**를 붙이고
  단방향이면 싣지 않는다(51000 예방). `reduceOnly` 는 단방향 전용 — 헤지 본절 SL 폴백에서 제거했다(51000/51333).
- **오류 코드 정정(공식 표)** — 50103(KEY 헤더 없음)·50105(Passphrase)·50110(IP)·51010(계좌 모드)의 뜻을 바로잡고
  50101·50102·50119·50120·50122·50123·51016·51039·51603 등을 추가. **51603(Order does not exist)을 중복 접수로 오인해
  성공 처리하던 버그**를 고쳐 51016·51011·50071(중복)과 구분한다. fetch 실패(사파리 `Load failed`)는 `network` 한글 안내로 바꾼다.
- **수량·종목 가드** — 계약 스펙에 `maxMktSz`·`state` 를 추가해 최대 시장가 수량(51005)과 거래 정지 종목(51022)을
  POST 전에 막는다. 최소 수량 비교는 epsilon 처리, 포트폴리오 마진 계좌는 `set-leverage` 생략(51039).

검증: `check:okx-browser` 142/142(새 12항목 포함) · `check:autotrade` 388/388 · `check:okx` 138/138 ·
`okx-browser-e2e` 43/43 · `autotrade-e2e` 189/189 · `settings-e2e` 31/31 · `check:native` 20/20 · `npm run build`.

### v1.1.4 — 진입 증거금 모드를 교차(cross)로 전환

현우님 지시로 **첫 진입(자동매매·원클릭 주문)의 증거금 모드를 `isolated`(격리) → `cross`(교차)** 로 바꿨다.

- **진입** — 자동매매 `buildOrder`·원클릭 주문(`okxPlaceOrder`)·레버리지 설정(`set-leverage`)이 모두 `cross` 로 나간다.
  OKX v5 규격상 교차 모드는 방향별 레버리지를 받지 않으므로 `posSide` 를 싣지 않는다(붙이면 51000
  Parameter posSide error). 헤지 계좌에서 posSide 를 요구하는 응답이 오면 그때만 방향을 붙여 한 번 더 시도한다.
- **청산·부분익절·본절 SL** — `tdMode` 가 `isolated` 로 고정돼 있어 교차 포지션의 반익절·청산·SL 수정이 거절될 수
  있었다. 이제 청산 주문은 ① 화면이 명시한 값 ② 대상 포지션의 실제 `mgnMode` ③ 교차 순으로 정하고,
  본절 SL 폴백도 같은 규칙(`TpslAlgoRule.tdMode` — 모르면 교차)을 쓴다. v1.1.3 까지 열린 격리 포지션은 그대로 격리로 닫힌다.
- **화면 문구** — 포지션 생존 성적표의 청산가 안내를 교차 모드 기준으로 고쳤다.

검증: `check:native` 증거금 모드 테스트(`MarginModeTest`, 20항목) 추가 · `check:autotrade` 388/388 ·
`check:okx` 133/133 · `npm run build`.

### v1.1.3 — 반익절 뒤 본절 SL 미이동 수정

반익절(50%)이 체결되면 남은 절반의 거래소 손절을 진입가(본절)로 옮기는데, 실제 계좌에서는 그 이동이
**한 번도 실행되지 않았다.** 원인은 세 가지다.

- **OCO 알고 주문을 못 읽었다** — 진입 주문이 `attachAlgoOrds` 로 TP+SL 을 함께 걸면 OKX 는 `ordType=oco`
  알고 주문을 만든다. 대기 주문 조회가 `ordType=conditional` 만 봤기 때문에 SL/TP 가 아예 조회되지 않았고,
  본절 SL 수정(amend-algos) 경로가 통째로 비었다. 이제 `conditional`·`oco` 를 모두 조회해 algoId 기준으로
  합친다(관제탑 SL/TP 표시도 같이 살아난다).
- **개별 주문 오류(sCode)를 안 봤다** — `amend-algos` 최상위 `code="0"` 만 검사해, `data[0].sCode` 가
  실패여도 '수정 성공'으로 기록되고 새 SL 등록 폴백조차 타지 않았다. 이제 sCode 를 확인하고, 수정 요청에는
  진입 주문과 같은 `newSlTriggerPxType: last` 를 싣는다.
- **폴백 주문의 tdMode 고정** — 새 SL 등록(`order-algo`)이 항상 `isolated` 였다. 포지션의 실제 `mgnMode`
  (isolated/cross)에 맞추고 `slTriggerPxType: last` 도 명시한다.
- **실패 시 재시도** — 반익절 완료 표시 때문에 실패가 그대로 방치되던 것을, 포지션이 살아 있는 동안 매 주기
  재시도하도록 고쳤다(이미 본절 이상이면 즉시 종료). 재시도 성공·최종 실패는 로그·알림으로 남긴다.

검증: `npm run check:native` 에 TP/SL 알고 주문 정규화 테스트(`TpslAlgoRuleTest`, 28항목) 추가.

### v1.1.2 — 전수 점검 패치 (오류 수정)

- **토큰화 주식·ETF·원자재가 코인 화면에 섞이던 문제** — OKX `instCategory`(1=코인, 3=주식·지수, 4=원자재)로
  계약 목록 단계에서 제외한다. 이름 목록만으로는 SNDK·SPY·QQQ·ABBV 처럼 계속 늘어나는 종목을 막지 못해
  히트맵·고래 테이프·오더북·시그널에 주식이 섞였다. 코인 마켓 461 → 286.
- **포지션 관제탑 SL/TP 미표시** — `orders-algo-pending` 정규화 행에서 트리거 값을 빠뜨려
  실제 손절·익절 주문이 걸려 있어도 'SL 없음'으로 보였다(OkxApi).
- **펀딩 연환산 2배 오류** — 8시간 환산값에 `24/주기`를 다시 곱해 4시간 주기 종목의 연환산이 두 배로 부풀었다.
- **화면 전환 스크롤** — 스크롤 내린 메뉴에서 도구를 열면 중간부터 보이던 문제(탭·도구 전환 시 맨 위로).
- **버전 안내 문구** — 비트겟판 기준(v1.5.x·v1.6.0+)으로 남아 있던 최소 APK 안내를 OKX 기준(v1.0.0+)으로.
- 메뉴 검색 '전체 17 ↔ 19' 불일치, `OKX (OKX)` 중복 표기, API Key 예시(`bg_…` → OKX 형식),
  경제지표 요약의 고정 BTC 가격($61,500) → 실시간 시세, 롱숏 레이더 라벨·집계 기준 통일.

### v1.1.1 — 🪂 고점 숏 탐지기 (숏 타점 레이더)

급등 탐색기(v1.1.0의 🚀 바닥 반전)와 **정반대편**이다. 24h 상승 상위 급등 코인의 고점 과열·꺾임을 채점해
숏 진입·TP1·TP2·손절·손익비·추천 레버리지를 자동 계산한다.

- **유니버스**: OKX USDT 무기한(토큰화 주식·지수 제외) 중 24h 등락률 **양수** + 거래대금 $1M 이상,
  상승률 상위 50종목. 실제 OKX 1H 200봉 + (상위 12종목) 15m 100봉 + 펀딩비 실값.
- **고점 꺾임 6요건 100점**: ①급등 이격 과열 22 ②고점 꺾임·스윕 22 ③모멘텀 과열(RSI·하락 다이버전스) 18
  ④거래량 클라이맥스·매수 소진 18 ⑤펀딩 롱 과열 10 ⑥단독 급등 회귀(BTC 대비) 10.
  고점에서 이미 밀린 자리는 총점을 최대 50% 깎아 '늦은 숏'으로 배제한다.
- **숏 플랜**: 손절 = 직전 고점 + 0.5 ATR(폭 0.4~10% 제한), TP1 = EMA20 / 0.382 되돌림(최소 1.3R),
  TP2 = 0.618 되돌림, 손익비·추천 레버리지 자동. **숏 타점 복사 · 숏 원클릭 주문 · 오더북 벽 바로가기**.
- 필터: 전체 / 고득점 70+ / 윗꼬리·꺾임 / 펀딩 과열 / 다이버전스 · 정렬: 점수·24h 급등률·손익비.

### v1.1.0 — 메뉴 정리 + OKX 전용 4종

제거: Propr 5K 터보(프랍) · 차트 도플갱어 · 키맞추기 레이더 · 김프 & 송금 · 수수료 & 페이백 · 포지션 사이징.

1. **⚡ OI·거래량 급변동 스파이크** — 5m/15m 캔들 + 평균 대비 거래량 배수 + OI 스냅숏 변화를 0~100 점수로.
   급등/급락/거래량 3x+ 필터, 행에서 오더북 벽·스캐너로 바로 이동.
2. **📊 실시간 포지션 관제탑** — 네이티브 OKX 브리지(positions · partialTp · moveStopToBreakeven · closePosition)로
   미실현 손익·ROE·청산 거리·SL/TP를 한눈에. 원탭 **50% 반익절 · 본절 SL · 시장가 청산**.
   앱은 네이티브 브리지, 브라우저는 키를 연결했을 때 직접 서명(Web Crypto)해 같은 계좌를 읽는다
   (키가 없으면 시뮬레이션 프리뷰).
3. **🗺️ 전 종목 마켓 히트맵** — USDT 무기한 코인 전 종목(약 288)을 24h 거래대금(완화 스케일) 타일로, 등락률 색(±6% 포화).
   메이저/AI/L1·L2/밈/DeFi 섹터 필터, 타일 클릭 시 상세 + 오더북 벽.
4. **🧪 나만의 백테스트 랩** — OKX 실제 500봉(1H/4H)으로 7대 기법 중 택1 또는 전체, 손절폭·목표 R을 바꿔
   승률·기대값·누적 R·MDD·수익곡선·최근 가상 체결을 즉시 확인(왕복 수수료 0.12% 반영).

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
  반면 **계정·주문(`/api/v5/account/*`·`/api/v5/trade/*`)은 이 출처(`https://hw3238.github.io`)의
  CORS 를 허용**한다 (`access-control-allow-headers: *`) — 그래서 브라우저가 직접 서명·주문할 수 있다.

## 브라우저에서 직접 연결 (웹 배포본)

앱(APK) 없이 웹에서도 실제 OKX 계좌로 자동매매가 돈다. APK 재빌드는 필요 없다(웹만 갱신).

- **서명**: `src/lib/okxSign.ts` — `Base64(HMAC-SHA256(secret, timestamp+METHOD+path+body))`,
  timestamp 는 ISO-8601 UTC(ms). 네이티브 `OkxApi.java` 와 같은 규격·같은 헤더,
  모의투자는 `x-simulated-trading: 1`. 브라우저 `crypto.subtle`(https 필수)을 쓴다.
- **클라이언트**: `src/api/okxPrivate.ts` — 잔고·포지션·레버리지·주문(attachAlgoOrds TP/SL)·
  청산·부분익절·대기 알고 주문(conditional+oco 병합)·amend 폴백·과거 포지션·계약 스펙·캔들.
  규칙·한글 오류 문구는 네이티브와 **같은 표**(`okxErrors.ts`)를 쓴다.
- **키 저장**: `src/lib/okxKeys.ts` — `localStorage('cota.okx.keys.v1')` 에만. 화면·로그에는 마스킹 값만
  (`apiKeyMasked` · `secretSet` · `passphraseSet`). Supabase 로는 절대 보내지 않는다(화이트리스트만 전송).
- **감시 엔진**: `src/lib/browserAutoTrade.ts` — `intervalSec` 마다 잔고 → 1일 손실 한도 →
  조기 손절/익절(15m·5m 동시 확인) → 50% 반익절 → 본절 SL → 감시 목록 진입 판정.
  진행 상태(반익절 완료·본절 대기·최고 R)는 `cota.okx.autotrade.state.v1` 에 남겨 새로고침에도 중복 실행이 없다.
- **한계**: 브라우저 탭이 닫히거나 백그라운드로 밀리면 타이머가 멈춘다(24시간 감시는 APK).
  공용 PC 에서는 키 삭제를 권한다.
- **검증**: `npm run check:okx-browser`(서명·키 저장·주문 body·알고 주문·감시 한 주기, 99건) ·
  `npm run okx-browser-e2e`(Playwright, 가짜 OKX 서버가 **서명까지 재계산 검증**, 43건).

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
