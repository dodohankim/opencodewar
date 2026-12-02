# Open Code War — 설계 문서 (v0.1)

> 코딩 에이전트 사용자들이 "누가 제일 많이 입력했나"를 겨루는 리더보드 게임.
> 에이전트 훅으로 입력을 수집 → Cloudflare에 집계 → 웹에서 일간·주간·주말 랭킹과 지도로 표시.

- 상태: **설계 단계 (구현 전)**
- 코드네임: OCW
- 1차 타겟: **대한민국(KR)** / 최종: 전 세계 국가별 지구본 랭킹

---

## 1. 목표와 비목표

### 목표
- 코딩 에이전트(Claude Code·Codex·OpenCode·pi)에 훅/어댑터를 설치한 사람의 **입력 활동량**을 익명으로 수집한다.
- 유저별 **리더보드**를 웹으로 공개한다. (일간 / 주간 / 주말)
- 처음엔 한반도, 나중엔 지구본에서 **국가별 랭킹**을 시각화한다.
- **Anthropic/Claude 톤**의 디자인으로 만든다.

### 비목표 (v1 범위 밖)
- 프롬프트 **내용** 수집·저장 (프라이버시상 절대 안 함)
- 상금·현금성 보상 (조작 검증 부담이 커짐 — 나중에 별도 논의)
- 실시간 대전/멀티플레이 (v1은 배치 집계 기반 랭킹)

---

## 2. 핵심 컨셉 & 용어

| 용어 | 정의 |
|------|------|
| **입력(prompt)** | 사용자가 Claude Code 엔터를 눌러 제출한 1건 |
| **프롬프트 수** | 제출 건수의 합 (리더보드 기본 점수) |
| **글자 수(chars)** | 제출한 프롬프트의 유니코드 문자 수 합 (보조 점수) |
| **익명 ID(userId)** | 설치 시 발급되는 되돌릴 수 없는 랜덤 식별자 |
| **닉네임(nickname)** | 유저가 선택적으로 등록하는 표시 이름 |
| **일간/주간/주말** | KST(UTC+9) 기준 집계 구간. 주말 = 금·토·일 |

---

## 3. 시스템 아키텍처

```
┌────────────────────────────┐      POST /track       ┌──────────────────────────┐
│  Claude Code 플러그인       │  ── userId,chars ──▶   │  Cloudflare Worker        │
│  UserPromptSubmit 훅        │                        │  - cf.country 자동판별    │
│  /ocw 닉네임 슬래시커맨드   │  ── POST /register ──▶ │  - events 기록            │
│  ~/.open-code-war/config    │                        │  - daily_stats 업서트     │
└────────────────────────────┘                        └───────────┬──────────────┘
                                                                   │  D1 (SQLite)
                                       GET /leaderboard            ▼
┌────────────────────────────┐   GET /countries        ┌──────────────────────────┐
│  리더보드 웹 (정적)         │  ◀──── JSON ────────    │  집계 쿼리                │
│  일간·주간·주말 탭          │                         │  일간/주간/주말/국가별    │
│  한반도 지도 → 지구본       │                         └──────────────────────────┘
└────────────────────────────┘
```

- **수집**: 플러그인의 `UserPromptSubmit` 훅이 제출 시마다 Worker로 이벤트 전송(내용 제외).
- **저장/집계**: Worker가 요청 국가(`cf.country`)를 붙여 D1에 기록하고, KST 일자별 집계를 업서트.
- **표시**: 정적 웹이 Worker의 읽기 API를 호출해 랭킹/지도 렌더.

---

## 4. 데이터 수집 (플러그인 & 훅)

### 4.1 훅 종류
- **`UserPromptSubmit`**: 프롬프트 제출마다 실행. 입력 카운트의 핵심.
- (선택) `SessionStart`: 최초 실행 시 설정 파일 없으면 익명 ID 생성.

### 4.2 훅이 받는 입력 (stdin JSON, Claude Code 제공)
```jsonc
{
  "hook_event_name": "UserPromptSubmit",
  "session_id": "…",
  "transcript_path": "…",
  "cwd": "…",
  "prompt": "사용자가 입력한 실제 텍스트"   // ← 서버로 절대 전송하지 않음
}
```

### 4.3 훅이 서버로 보내는 것 (POST /track)
```jsonc
{
  "userId": "ocw_9f3a…",   // 익명 ID
  "chars": 42,              // prompt의 유니코드 문자 수 (내용 아님)
  "clientTs": 1750000000000 // 클라이언트 시각(참고용, 신뢰 X)
}
```
- **원칙**: `prompt` 원문은 보내지 않는다. 글자 수만 계산해서 보낸다.
- **Fail-open**: 네트워크 실패/타임아웃이 나도 Claude Code 사용을 절대 방해하지 않는다. 짧은 타임아웃(예: 1.5s) + 백그라운드 fire-and-forget.
- **구현 언어**: 유니코드(한글) 문자 수 정확 계산 + 크로스플랫폼 위해 **작은 Node 스크립트** 권장. (bash+curl은 글자 수 계산이 부정확)
- **자동화 제외 (2026-11-22)**: 헤드리스 `claude -p` 자동 작업(요약·번역·분류 배치)의 제출은 사람의 타이핑이 아니므로 `OCW_SKIP=1` 이 있으면 집계하지 않는다. 훅은 모델 호출 **전에** 돌기 때문에, 한도 초과(429)로 실패한 자동 호출도 1건·글자수로 쌓여 "사용 중"처럼 보이던 문제를 막는다.

### 4.4 익명 ID & 닉네임 (로그인 없음)
- **결정: 전통적 로그인(비번/OAuth) 없음.** 설치 시 발급되는 `userId`가 **신원인 동시에 비밀키(=API 키)** 역할을 한다. 서버는 "이 `userId`로 요청하는 사람이 그 계정 주인"이라고 신뢰한다 (GitHub PAT 모델).
- 신원 스펙트럼 중 **1단계(익명 ID + 닉네임)** 채택. → 0: 익명 ID만 / **1: 익명 ID+닉네임(MVP)** / 2: 진짜 로그인(sybil 어뷰징 대응 필요해질 때).
- **설치/등록 플로우** (플러그인은 설치 중 대화형 입력창을 띄우기 어려움 주의):
  1. `SessionStart` 훅에서 `~/.open-code-war/config.json`에 랜덤 `userId` **자동 생성**(조용히).
  2. 닉네임은 유저가 한 번 등록: (A) 슬래시 커맨드 `/ocw nickname <이름>` → `POST /register`, 또는 (B) 웹에서 `userId` 붙여넣고 클레임.
  3. 미등록 시 리더보드에 "익명 코더"로 표시.
- 닉네임 **유일성** + **비속어 필터** 필요.
- ⚠️ 로그인이 없으므로 **여러 ID 생성(sybil) 어뷰징은 원천 차단 불가** — MVP는 감수, 경쟁 과열 시 2단계(OAuth) 도입.

```jsonc
// ~/.open-code-war/config.json
{ "userId": "ocw_9f3a…", "nickname": "dohan", "createdAt": 1750000000000 }
```

---

## 5. 데이터 모델 (D1 / SQLite)

```sql
-- 원시 이벤트 (append-only, 감사/재집계용)
CREATE TABLE events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT    NOT NULL,
  chars      INTEGER NOT NULL DEFAULT 0,
  country    TEXT,                       -- cf.country, 예: 'KR'
  created_at INTEGER NOT NULL            -- 서버 수신 시각(UTC epoch ms)
);
-- 유저 상세(/user·/user/hours)의 유저별 events 조회용. 0002 에서 제거했다가 0011 에서 복구.
CREATE INDEX idx_events_user_time ON events(user_id, created_at);
-- (idx_events_time — 전역 시간축 인덱스는 조회처가 없어 0002 에서 제거, 미복구)

-- 유저 프로필
CREATE TABLE users (
  user_id     TEXT PRIMARY KEY,
  nickname    TEXT UNIQUE,               -- NULL 허용(익명)
  country     TEXT,
  created_at  INTEGER NOT NULL,
  last_seen_at INTEGER
);

-- KST 일자별 집계 (리더보드 조회 최적화)
CREATE TABLE daily_stats (
  user_id  TEXT    NOT NULL,
  day      TEXT    NOT NULL,             -- 'YYYY-MM-DD' (KST 기준)
  prompts  INTEGER NOT NULL DEFAULT 0,
  chars    INTEGER NOT NULL DEFAULT 0,
  country  TEXT,
  PRIMARY KEY (user_id, day)
);
CREATE INDEX idx_daily_day ON daily_stats(day);
```

- `/track` 처리 시: `events` insert + `daily_stats` upsert(`prompts+1`, `chars+=N`)를 한 트랜잭션에서.
- 리더보드는 `daily_stats`만 스캔 → 빠름. `events`는 재집계·어뷰징 분석용으로 보관.

---

## 6. API 설계 (Worker 엔드포인트)

| 메서드 | 경로 | 용도 | 비고 |
|--------|------|------|------|
| POST | `/track` | 입력 이벤트 수집 | rate-limit, cf.country 부착 |
| POST | `/register` | 닉네임 등록/변경 | 유일성·비속어 검사 |
| GET | `/leaderboard?type=daily\|weekly\|weekend&metric=prompts\|chars&limit=100` | 랭킹 조회 | 캐시 가능 |
| GET | `/me?userId=…` | 내 순위·통계 | |
| GET | `/countries?type=…` | 국가별 합계 (지구본용) | |

### 6.1 리더보드 응답 예시
```jsonc
{
  "type": "daily", "metric": "prompts", "day": "2026-07-09",
  "updatedAt": 1750000000000,
  "ranking": [
    { "rank": 1, "nickname": "dohan", "prompts": 128, "chars": 5120, "country": "KR" },
    { "rank": 2, "nickname": null,    "prompts": 97,  "chars": 4010, "country": "KR" }
  ]
}
```

---

## 7. 집계 & 리더보드 로직

### 7.1 UTC 기준 날짜 (공용 시계)
- 리더보드의 "하루"는 전 세계가 동일해야 공정하므로 **UTC** 로 끊는다. 서버 수신 epoch ms `ts`:
  `dayUTC = new Date(ts).toISOString().slice(0,10)` (코드: `time.ts`의 `utcToday`)
- 개인 상세 페이지만 프로필 주인 로컬 TZ 로 재집계한다(`tz.ts`). 스트릭(§17)도 UTC 를 쓴다.

### 7.2 구간 정의
- **일간**: `day = 오늘(UTC)`
- **주간**: 이번 주 월~일 (UTC). `WHERE day BETWEEN 월요일 AND 일요일 GROUP BY user_id`
- **주말(금·토·일)**: 이번 주의 금·토·일 3일. 평일에는 "다가오는 주말"이 0부터 쌓이는 형태로 노출.

```sql
-- 일간 (프롬프트 기준)
SELECT user_id, prompts, chars FROM daily_stats
WHERE day = :todayKST ORDER BY prompts DESC LIMIT :limit;

-- 주간
SELECT user_id, SUM(prompts) p, SUM(chars) c FROM daily_stats
WHERE day BETWEEN :monday AND :sunday
GROUP BY user_id ORDER BY p DESC LIMIT :limit;

-- 주말(금토일)
SELECT user_id, SUM(prompts) p, SUM(chars) c FROM daily_stats
WHERE day IN (:fri, :sat, :sun)
GROUP BY user_id ORDER BY p DESC LIMIT :limit;
```

- 조회 시 `users`와 조인해 닉네임/국가 매핑.
- 응답은 짧게 캐시(예: 30~60초)해 D1 부하 완화.

### 7.3 랭킹 항목의 대표 프로젝트 (`project`)

리더보드 행마다 **대표 프로젝트 1개**를 같이 실어 보낸다 — 순위표가 명함첩으로도 읽히게
(§12 확장 비전, "터미널 개발자 SNS"). `RankEntry.project = { name, url? } | null`.

- 고르는 규칙(`pickMainProject()`, `snapshot.ts`): `projects` 배열에서 **`main: true` 인 항목**,
  없으면 **첫 항목**. 유저 상세의 shipping 목록 맨 위에 오는 것과 **같은 프로젝트**다.
- `desc` 도 싣는다(2026-08-26) — 톱3 카드의 한 줄 설명에 쓴다(§7.5). 100행 스냅샷이라 크기 영향은 무시할 수준.
- `url` 이 http(s) 절대 URL 이 아니면 **이름만** 남긴다. `name` 이 없으면 항목 자체를 `null`.
- 쿼리는 `u.projects` 를 SELECT + GROUP BY 에 추가(글로벌·구역 랭킹 둘 다). 조인 키가 user_id 라
  그룹 안에서 항상 동일한 값이다.
- 스냅샷 스키마가 바뀌므로 `SNAPSHOT_KEY` 를 **v3** 으로 올렸다(배포 즉시 재빌드 유도).
- 웹 렌더는 §7.5 로 옮겼다(톱3 카드 / 컴팩트 줄). `url` 이 있으면 이름 자체가 링크 —
  **아웃바운드라 `?ref=opencodewar`** (§18).

---

### 7.4 순위 변동 (`delta`) — 전일 대비

랭킹 항목에 `delta`(양수 = 그만큼 올라섬, 0 = 유지, `null` = 직전 창에 없던 신규)를 싣는다.

- 직전 창(`prevDayFilter`): **all → 어제까지 누적**, **daily → 어제 하루**. 웹이 실제로 보여주는
  두 보드만 계산하고 weekly·weekend·monthly 는 건너뛴다(쓸 화면이 없다).
- 구현: 같은 정렬 규칙으로 `user_id → 순위` 맵을 한 번 더 뽑아(`computePrevRankMap`) 지금 순위와 뺀다.
  스냅샷 리빌드당 쿼리 4개 추가(2보드 × 2지표) — 5분에 한 번이라 무시할 수준.
- **구역(국가·도시) 보드에는 안 붙인다** — 실시간 D1 계산이라 조합마다 쿼리가 배로 는다.
  웹은 `'delta' in row` 로 판단해 없는 보드에선 아무것도 그리지 않는다.
- 스냅샷 스키마가 바뀌므로 `SNAPSHOT_KEY` 를 **v5** 로 올렸다.

### 7.4.1 신규 가입자 NEW 뱃지 + 퍼레이드 후미 (2026-11-01)

가입(`users.created_at`) 후 **7일**(`NEW_USER_WINDOW_MS`) 동안 NEW 뱃지를 단다.

- 판정은 서버 한 곳(`isNewUser`, snapshot.ts)에서만 한다. 랭킹 항목은 `is_new`, 프로필 응답은
  `isNew` 로 싣고 웹은 그대로 그린다(7일 상수를 웹에 복제하지 않는다).
- 뱃지 위치: 리더보드 행(닉네임·YOU 다음), 프로필 헤더(닉네임 옆). 구역 보드에도 붙는다.
- **`delta: null` 과 분리**: 예전엔 delta null 을 `NEW` 로 그렸는데 이는 "직전 창 top-N 에 없던 사람"이라
  가입 시점과 무관했다. 이제 delta null 은 신규 가입자면 생략(NEW 뱃지가 대신함), 기존 유저면 수치 없는 `▲`.
- **퍼레이드 후미**: 스냅샷에 `newcomers`(최근 7일 가입자, 가입 순, 최대 `NEWCOMER_LIMIT`=20)를 따로 싣고
  글로벌 `/leaderboard` 응답에 붙인다. 점수·top-N 과 무관하게 users 에서 직접 뽑으므로 순위권 밖 신규도 빠지지 않는다.
  대열은 TOTAL → DAILY → 호위 → **NEW(호박색 군복·깃발, 순위 없이 이름만)** 순이고, 가장 최근 가입자가 맨 끝이다.
  톱3 이면서 신규인 사람은 앞 그룹과 NEW 그룹에 모두 선다(의도된 중복).
- 스냅샷 스키마 변경으로 `SNAPSHOT_KEY` **v6**.

### 7.5 보드 렌더 — 톱3 카드 + 한 줄 (2026-08-26)

표(`#`/`coder`/`shipping`/`prompts`/`chars`/`activity`/`cc` 7칸)를 버렸다. **정보가 없어서가 아니라
전부 같은 크기라서** 1위 줄과 10위 줄이 스캔했을 때 구분이 안 됐다. 시안: `mockups/leaderboard-hook.html`
(A/B/C 3안 비교), `mockups/leaderboard-live.html`(적용 화면).

- **톱3는 카드**(`.lb-pod`): 파비콘 32px · 닉네임 16px · 계급 배지 · 국기 · 변동 → 그 아래
  **main shipping 이름(13.5px 볼드) + MAIN 배지 + 도메인**, 그 아래 한 줄 설명.
  1위 자리가 곧 제일 좋은 광고 지면이 된다(§12 명함첩 방향).
- **4위부터는 한 줄**(`.lb-cmp`): 순위 · 닉네임 · 계급 · 국기 · 변동 · shipping(아이콘+이름) · 숫자.
- **막대는 칸에서 꺼내 행 배경 게이지로**. `activity` 칸이 사라져 가로가 넓어지고 대비는 세졌다.
  스케일은 **√** — 1위 5,145 대 4위 70 같은 판에서 선형이면 하위권이 1% 실선이 되어 안 보인다.
- **숫자 계층**: 주지표(현재 metric)만 크게, 보조는 11px 회색.
- **계급 배지**(§16)는 전 기간 누적 기준이라 `all` 보드에서만 그린다(daily 에 붙이면 그날 값으로
  계급을 매기는 것처럼 읽힌다).
- **내 위치 바**(`.mebar`, sticky): 검색하지 않아도 "나는 몇 등, 앞사람까지 몇 개" 가 항상 보인다.
  닉네임(`ocw_me`, localStorage)이 보드에 있을 때만.
- 클래스 이름은 `.lb-*` / `.lbship` 로 접두어를 붙였다 — 유저 상세의 `.ship`(shipping 카드)과
  이름이 겹치면 그쪽 박스 스타일을 그대로 뒤집어쓴다(실제로 한 번 밟았다).

---

## 8. 프론트엔드 / 웹

### 8.1 화면
1. **리더보드 메인**: 탭 `일간 / 주간 / 주말` × 지표 토글 `프롬프트수 / 글자수`.
   - 순위, 닉네임(없으면 "익명 코더"), 대표 프로젝트(`shipping`, §7.3), 프롬프트 수, 글자 수, 국가 뱃지.
   - 상위 1~3위 강조, 내 순위 하이라이트.
2. **지도 시각화 (후속 페이즈로 연기)**:
   - 한반도/지구본 지도는 Phase 1 시안에서 **제외**. 아래 8.3에 개념만 기록.
   - vN **지구본**: `globe.gl`로 국가별 랭킹 점/히트.
3. **내 프로필**: `userId`로 내 순위·추이 확인, 닉네임 등록.

### 8.2 디자인 — "Claude 디자인"
- 크림/종이색 배경, 코럴 포인트 컬러, 정갈한 산세리프의 **Anthropic 톤 재현** (상표 자산 원본은 사용 불가).
- `artifact-design` / `frontend-design` 스킬 활용, **Artifact로 즉시 미리보기**하며 시안 반복.
- 라이트/다크 모드 모두 지원.

### 8.3 지역(시/도) 표시 — MVP는 국가까지만
- **결정: 지도 시각화 전체(한반도·지구본)를 후속 페이즈로 연기.** Phase 1 시안에서도 제거. 아래는 나중을 위한 기록.
- **결정: MVP는 국가 단위(`cf.country`)까지만.** 국내 시/도 색칠은 후속 단계로 미룸.
- 참고: Cloudflare Worker의 `request.cf` 객체는 국가 외에 `region`(시/도)·`city`·`latitude/longitude`도 **무료·자동 제공**한다. 로그인/별도 API 불필요.
- 하지만 **정확도가 낮다**: IP 추정이라 **모바일(통신사 게이트웨이 IP)·VPN·회사망**에서 실제 위치와 어긋남. 지역명은 **영문 로마자**("Gyeonggi-do")로 옴 → 한글 매핑 필요.
- **후속(국내 지도) 권장안**: `cf.region`을 **기본값 자동 채움 + 유저가 시/도 직접 보정 선택**. 순수 자동값만으로 지도 색칠하면 오탐 컴플레인 확실.

---

## 9. 프라이버시 · 보안 · 어뷰징

### 프라이버시 (신뢰가 곧 설치율)
- **프롬프트 내용 미수집.** 글자 수(정수)만 전송.
- 익명 ID, 닉네임은 선택. ID는 신원으로 역추적 불가.
- README에 "무엇을 수집/미수집하는지" 명시. **옵트인** 성격 강조.

### 보안 / 어뷰징
- `/track`에 **rate-limit** (예: userId·IP당 분당 N건 상한). → `hi` 도배 완화.
- 카운트 인정 **최소 글자 수** 임계값(선택).
- **한계 인지**: 훅은 클라이언트에서 돌아 값 위조가 원천 차단은 아님. 재미용엔 충분, 상금 랭킹으로 가면 검증 장치 추가 필요.
- 닉네임 비속어 필터 + 유일성.

---

## 10. 마일스톤 / 로드맵

| 단계 | 내용 | 산출물 |
|------|------|--------|
| **M0** | 설계 확정 (이 문서) | DESIGN.md 합의 |
| **M1** | 백엔드 스켈레톤 | Worker + D1 스키마 + `/track` `/leaderboard` (테스트 데이터) |
| **M2** | 수집 플러그인 | `UserPromptSubmit` 훅, 익명 ID, `/register` 닉네임 |
| **M3** | 리더보드 웹 | Claude 디자인, 일·주·주말 탭 (실데이터 연동) |
| **M4** | 한반도 시각화 | 국내 무대/지도 |
| **M5** | 지구본 + 국가 랭킹 | 글로벌 확장 |
| **M6** | 어뷰징 방어·배포 | rate-limit 강화, 배포/설치 문서 |

---

## 11. 결정 사항

### ✅ 확정
- **지역 범위(MVP)**: 국가 단위(`cf.country`)까지만. 시/도는 후속. (§8.3)
- **지도 시각화 연기**: 한반도/지구본은 후속 페이즈로. Phase 1 시안에서 제거(개념만 기록). (§8.3)
- **신원/로그인**: 전통 로그인 없음. 익명 `userId` = 신원 겸 비밀키, 닉네임 선택 등록. (§4.4)
- **디자인 톤**: 차분한 유틸리티 지향 — 채도 낮춘 clay 단일 강조, e스포츠식 과장(골드·레이더·펄스) 배제. (§8.2)
- **이름**: "Open Code War"(OCW) 유지 권장. (§12 근거)

### ⬜ 다음 논의
1. **도메인**: OCW 리더보드 웹 주소.
2. **닉네임 등록 방식**: 슬래시 커맨드(A) vs 웹 클레임(B) vs 둘 다.
3. **어뷰징 정책 강도**: rate-limit 수치, 최소 글자 수 임계값 도입 여부.
4. **훅 스크립트 배포 형태**: Node 스크립트 번들 vs 최소 셸. (크로스플랫폼)
5. **글자 수 세는 기준**: 유니코드 코드포인트 vs 자소 클러스터(이모지·조합).

---

## 12. 확장 비전 (Phase 2+)

리더보드(Phase 1)는 **훅이자 성장 엔진**이다. 그 위에 커뮤니티·채용 레이어를 얹는다.

- **코더 프로필 / 자기소개**: 닉네임 위에 자기소개·기술 스택·링크(GitHub 등). 리더보드 순위가 곧 "활동 증명 배지".
- **구직 (코더 → 일자리)**: 코더가 "구직 중" 상태와 희망 조건을 프로필에 노출.
- **구인 (회사 → 코더)**: 회사/팀이 공고를 올리고, 리더보드 상위·활동 코더에게 접근.
- **핵심 논리**: OCW의 입력 랭킹 = **채용 시장에서 신뢰 가능한 활동/실력 신호**. 게임으로 모으고, 프로필·채용으로 남긴다.
- ⚠️ 채용 레이어로 가면 **실명/검증(로그인·OAuth)·개인정보·어뷰징 방지**가 훨씬 중요 → 그 시점에 신원 2단계로 승격. (§4.4)

### 이름 추천 — "Open Code War" 유지
- 장점: 게임 훅에 강렬·기억성, 이미 폴더/컨셉과 일치, 개발자 정서(경쟁·밈)와 맞음.
- 우려: 채용 레이어의 "프로페셔널" 톤과 'War'가 충돌 가능.
- 결론: **브랜드는 OCW 유지**, 채용 레이어는 하위 서비스로 수용(예: "OCW Careers"). "War"는 리더보드 서브브랜드로 남김.

---

## 13. 아키텍처 · 비용 노트 (캐싱 / 쓰기 절감)

### 무료 플랜 한도 (기록, 사용자 제공)
| | 읽기 | 쓰기 | 저장 |
|---|---|---|---|
| **D1 Free** | 500만 행 / **일** | 10만 행 / **일** | 최대 5 GB |
| **KV Free** | 10만 요청 / **일** | 1천 요청 / **일** (쓰기·삭제·list) | 최대 1 GB |

- **핵심 제약: KV 쓰기 1천/일**. → 캐시는 **자주 못 쓴다**. 배치 갱신(예: 30분)엔 적합, 요청/분당 갱신엔 부적합.
- D1은 **행 단위 과금** — 캐시 없는 리더보드는 스캔한 행만큼 읽기 소모.

### 결정: 리더보드는 실시간이 아니라 **배치 집계 스냅샷**
- **운영 30분 / 로컬 테스트 1분** 간격으로 사전 집계. (로컬은 quota 없음 → 1분 OK. 운영에서 1분이면 KV 쓰기 1천/일 초과하므로 30분.)
- 방식: **Cron Trigger**가 (board × metric) top-N을 계산해 스냅샷 저장(KV 또는 D1 `leaderboard_snapshots` 테이블). `/leaderboard`는 스냅샷만 읽음.
  - KV 쓰기: 6키(3보드×2지표) × 48회/일 = **288/일 < 1천** ✓
  - `/leaderboard` 읽기: KV get (10만/일 여유) → D1 안 건드림.
  - UX: "N분마다 갱신 · 집계 시각 HH:MM" 표기.
- 대안/보완: **Cache API 엣지 캐시**(TTL=간격) — cron·KV 없이 응답 캐시. PoP별·miss 시 D1 1회. 더 단순.

### 쓰기 절감 (프롬프트당 ~6행 → ~2–3행)
1. **`last_seen_at` 매 track 쓰기 제거** — 가장 쉬운 큰 절감(하루 1회 이하로).
2. **인덱스 최소화** — 인덱스도 "쓴 행"에 포함. 읽기에 꼭 필요한 것만. (0002 에서 events 인덱스 전부 제거 → 0008부터 유저 상세가 events 를 유저별 조회하게 되어 0011 에서 `idx_events_user_time` 만 복구. 없으면 상세 1회 열람 = events 전체 rows_read 과금.)
3. **`events` 원시 적재 재고** — 리더보드는 `daily_stats`만 있으면 됨. 감사 불필요하면 events 생략/샘플링/보존기간(프루닝).
4. `daily_stats` upsert는 유지(집계 핵심).

### 읽기 지연 (D1 왕복 최소화)
- D1 은 쿼리마다 네트워크 왕복(실측 ~150–200ms). 순차 `await` N번 = N×왕복이 그대로 TTFB 에 얹힌다.
- **유저 상세 `/user`**: 프로필·이메일·이벤트·일별 집계 4쿼리를 `DB.batch()` 하나(단일 왕복)로. 부속 쿼리는 `user_id` 를 `(SELECT user_id FROM users WHERE …)` 서브쿼리로 재조회. `/user/hours` 도 동일(TZ 를 모르는 채 넉넉한 UTC 창으로 뽑고 응답 후 정확한 로컬 하루로 필터).
- **`/u/<nick>` HTML**: 에셋 fetch 와 OG 메타용 D1 조회를 병렬(`Promise` 동시 시작).

### 남은 것
- Cron + 스냅샷(또는 Cache API) 구현, 웹에 "집계 시각" 표기, 간격 env화(운영 30m/테스트 1m).

---

## 14. 로그인 / 계정 연동 (Google OAuth) — 설계

> §4.4 "로그인 없음"을 대체하는 **선택적** 계정 연동. 비로그인(익명)은 현행 그대로 유지된다.

### 14.1 목표 / 비목표

**목표**
- **계정 복구** — 로컬 config(userId) 유실 시 Google 로그인으로 되찾기. 현재 가장 아픈 문제.
- **멀티 기기 합산** — 회사/집 기기를 한 계정으로.
- **소유권** — 닉네임·프로필이 계정에 귀속. (웹 "email: Available after sign-in" 자리)

**비목표**
- 사용량 위조 방지 (§14.6 — 로그인은 신원 증명이지 정직성 검증이 아님)
- 로그인 강제 — 익명 참가는 계속 1급 시민. 진입장벽 없음이 이 서비스의 생명.
- ~~웹 세션 / 웹 프로필 편집 — 2단계~~ → **§14.9 로 구현 완료(2026-07-26)**

### 14.2 원칙: 진입점은 플러그인, 브라우저는 OAuth 동의에만

- **wrangler 스타일 로컬 콜백 서버(localhost 리슨)는 만들지 않는다.** 슬래시 커맨드는 단명 프로세스라 브라우저 완료를 기다릴 수 없다.
- 대신 `gh auth login` 스타일 **링크 코드** 방식 — CLI는 URL만 출력하고, OAuth 콜백은 Worker가 받는다.
- **로컬에 Google 토큰을 저장하지 않는다.** 자격증명은 지금처럼 userId 하나. Google 연동은 "이 userId의 주인" 증명·복구 수단일 뿐이다.
  → 별도 auth 관리 CLI 불필요. 기존 ocw-cli에 `signup` 서브커맨드 + config 필드 추가로 충분.

### 14.3 플로우

```
/ocw signup
  → POST /auth/start {userId}
      서버: 링크 코드 발급 (KV, TTL 10분, 1회용, userId 바인딩)
      CLI:  config.pendingLinkCode 저장 + URL 출력
브라우저: GET /auth/link/<code>
  → 302 Google OAuth (state = code + nonce)
  → GET /auth/callback: 코드 교환 → id_token(google_sub, email)
      - 연동 확인 페이지: "닉네임 <X> 계정에 이 Google 계정을 연동합니다" [확인]  ← link-jacking 방지
      - accounts upsert + KV에 결과 기록 → 완료 페이지 ("터미널로 돌아가세요")
다음 /ocw 명령(또는 track 훅) 실행 시:
  → pendingLinkCode 있으면 GET /auth/status?code
      done → (필요시) userId 교체 + 병합 결과 안내, 코드 삭제
      만료 → 안내 후 코드 삭제
```

폴링 없음 — 슬래시 커맨드 특성(단명, 4초 타임아웃)에 맞춘 "다음 실행 시 해소(pendingLinkCode)" 패턴.

### 14.4 "옮겨 타기" 두 케이스

| 케이스 | 서버 | CLI |
|---|---|---|
| **첫 가입** (google_sub 신규) | accounts에 (google_sub → 현재 userId) 저장 | 변화 없음 — 데이터 이동 없이 소유권만 계정에 귀속 |
| **기존 계정 재로그인** (다른 기기/재설치) | canonical userId 반환. 로컬 익명 사용량 있으면 일회성 병합: events·daily_stats를 canonical로 UPDATE/합산, 옛 users 행 삭제, 프로필 충돌은 canonical 우선 | config.userId를 canonical로 교체 → 이후 훅도 자동으로 새 userId로 집계 |

병합은 자동 + 결과 안내("두 기록을 합쳤습니다: +N 프롬프트"). 슬래시 커맨드는 대화형 확인이 불가하다.

### 14.5 스키마 / 엔드포인트 / 설정

```sql
-- 0009_accounts.sql
CREATE TABLE accounts (
  account_id TEXT PRIMARY KEY,        -- 'acc_' + random
  google_sub TEXT UNIQUE NOT NULL,
  email      TEXT,
  user_id    TEXT NOT NULL,           -- canonical (users.user_id)
  created_at INTEGER NOT NULL
);
```

| 엔드포인트 | 역할 |
|---|---|
| `POST /auth/start` {userId} | 링크 코드 발급 → {code, url, expiresAt} |
| `GET /auth/link/:code` | 302 → Google OAuth |
| `GET /auth/callback` | 코드 교환·검증 → 연동 확인/완료 페이지 |
| `GET /auth/status?code` | CLI가 다음 실행 때 결과 조회 → {status, canonicalUserId?, email?, merged?} |

- `GOOGLE_CLIENT_ID`(vars) / `GOOGLE_CLIENT_SECRET`(wrangler secret), redirect URI `https://opencodewar.dev/auth/callback`
- id_token 검증: token 엔드포인트에서 TLS로 직접 수신하므로 서명(JWKS) 검증은 생략하고 `aud`·`iss` 확인만 (MVP 기준 안전).

### 14.6 보안 / 악용 분석 (솔직한 한계)

- **사용량 위조는 로그인과 무관하게 여전히 가능.** 훅이 클라이언트에서 돌므로 자기 userId로 `/track`을 curl 호출하면 그만이다. 현재 방어: IP당 60건/분 rate limit + 이벤트당 chars ≤ 20,000 클램프 → **상한 내 조작(이론상 하루 86,400 프롬프트)은 막지 못한다.** 자가 보고 리더보드의 본질적 한계(WakaTime 등 동일). 재미용 스코프에서는 수용, 상금·보상이 걸리면 서명 클라이언트/이상치 탐지 필요.
- **다중 계정** — 익명 참가 허용이므로 계정 무한 생성 가능(현행과 동일).
- **link-jacking** — 공격자가 자기 링크 URL을 피해자에게 클릭시키면 피해자의 Google이 공격자 userId에 연동될 수 있다 → 콜백에서 자동 연동하지 않고 **확인 페이지**(연동 대상 닉네임 표시 + 명시적 버튼)를 거쳐 완화.
- **코드 브루트포스** — 코드 엔트로피 ≥ 64bit, 1회용, TTL 10분, 시도 rate limit.
- **병합 악용** — 타인 데이터 병합은 그 userId(비밀키) 없이는 불가.

### 14.7 구현 순서

1. `0009_accounts.sql` 마이그레이션
2. Worker auth 라우트 4개 + 병합 로직 (+ 테스트)
3. Google Cloud OAuth 클라이언트 생성 + secret 등록
4. CLI `signup`(별칭 `login`) + pendingLinkCode 해소 + status에 연동 상태 표시
5. 연동 확인/완료/에러 웹 페이지

### 14.8 결정 사항 (2026-07-23 확정)

- ✅ **Google 로그인 도입 확정** — 위 설계대로 구현·배포. OAuth 클라이언트는 GCP `opencodewar` 프로젝트,
  동의 화면 "Open Code War"(외부·프로덕션 게시됨, scope: openid email).
- ✅ 명령 이름: `signup` (별칭 `login`).
- ✅ 프로필 이메일 공개는 **옵트인** — `/ocw email public|private`(기본 private, accounts.email_public).
  비공개면 본인 status 에만 표시되고 공개 API(/user)·웹 상세에는 나가지 않는다.
- ✅ `/ocw delete all` 은 accounts(Google 연동)도 함께 삭제.
- ⬜ 연동 해제 `/ocw unlink` — 보류.

**어뷰징 조사 결론(2026-07-23)**: 개인(Pro/Max) 유저의 실사용을 제3자가 검증할 Anthropic API·OAuth·서명은
존재하지 않음(Analytics API 는 Team/Enterprise org admin 전용). statusline 광고 플랫폼들(ADtention·
Claude Code Ads·Kickbacks — 실제 돈이 걸림)도 암호학적 검증 없이 서버측 카운팅 + 휴리스틱 + 지급 보류로
운영. 즉 완전 차단은 현재 불가 → 로그인(밴 지속성) + §14.6 억제책이 실질 상한. Anthropic 이 개인 usage
OAuth 를 열면 그때 "verified" 트랙 추가.

### 14.9 웹 로그인 / 마이페이지 / 프로필 편집 (2026-07-26)

§14.1 에서 "2단계"로 미뤄뒀던 것. **터미널을 안 켜고도 가입·로그인·프로필 수정이 되게** 하는 게 목적이다
(플러그인만이 유일한 진입점이면 명함첩(§ 제품방향)으로서의 문턱이 너무 높다).

#### 자격증명이 두 갈래가 된다

| | CLI | 웹 |
|---|---|---|
| 주체 확인 | 요청 body 의 비밀 `userId` | HttpOnly 쿠키 세션(`ocw_sess`) |
| 엔드포인트 | `/track` `/register` `/profile` `/account` | `/api/nickname` `/api/profile` `/api/account` |

**웹에는 `userId` 를 절대 내려보내지 않는다.** `userId` 는 `/track` 권한까지 가진 bearer 비밀키라, 한 번
브라우저 JS 에 노출되면 XSS 하나로 계정이 통째로 털린다. 그래서 `/api/session` 응답에도 없고, 웹이
"이게 내 페이지인가"를 판단할 땐 공개 slug(`publicId`)를 비교한다.

`/api/*` 는 CLI 엔드포인트와 검증·저장 로직을 공유한다(`setNickname` / `updateProfile` / `setEmailPublic`
를 추출해 양쪽이 호출). 주체를 어디서 얻느냐만 다르다.

#### 세션

- KV `sess:<hex32>` → `{userId, googleSub, email, createdAt}`, TTL 30일.
- 쿠키 `ocw_sess`: `HttpOnly; Secure; SameSite=Lax; Path=/`.
- CSRF 방어 2겹: SameSite=Lax(크로스사이트 POST 에 쿠키 미포함) + `/api/*` 상태변경 요청의 `Origin` 검사.
- `json()` 이 붙이는 `Access-Control-Allow-Origin: *` 는 credentials 와 함께 못 쓰이므로(브라우저가 거부)
  외부 사이트가 남의 세션으로 `/api/session` 을 읽을 수 없다. `Allow-Credentials` 는 **붙이지 않는다.**

#### 플로우

```
GET /auth/login?next=/u/foo
  → KV authweb:<code> = {nonce, next}, TTL 10분, 1회용
  → 302 Google (state = 'web.<code>.<nonce>')
GET /auth/callback            ← CLI 연동과 같은 redirect_uri 를 공유한다
  state 가 'web.' 로 시작 → 웹 로그인, 아니면 CLI 연동(§14.3)
  accounts 에 google_sub 있음 → 그 user_id 로 세션
                     없음 → 웹 단독 가입: users+accounts 신규 생성
  → Set-Cookie + 302 (기존 유저는 next, 신규는 /u/<public_id>?setup=1)
```

- **redirect_uri 를 하나로 유지**한 건 GCP 콘솔에 등록된 URI 가 `/auth/callback` 하나뿐이기 때문이다.
  플로우 구분은 `state` 접두사로 한다 → **콘솔 설정 변경 없이 배포 가능.**
- **link-jacking 확인 페이지(§14.6)가 여기엔 없다.** 저건 "이미 있는 남의 익명 userId 에 내 Google 을
  붙이는" 상황을 막는 장치인데, 웹 로그인은 붙일 대상 자체가 없다(브라우저에서 시작해 브라우저에서 끝난다).
- `next` 는 내부 경로만 허용(`/` 로 시작 + `//`·`/\` 금지) — open redirect 차단.

#### 웹 단독 가입 (CLI 미설치자)

`newWebUserId()` 가 플러그인과 **같은 36자 형식**(`ocw_` + hex32)으로 발급한다. 이 값이 나중에 CLI
`/ocw signup` 의 canonical userId 가 되어 `config.userId` 에 들어가므로, `isValidUserId`(≤64자)를
통과하지 못하면 그 기기의 `/track` 이 전부 400 이 된다 — `test/session.test.ts` 가 이걸 지킨다.

기록은 0에서 시작하고, 나중에 그 사람이 CLI 를 깔고 `/ocw signup` 하면 기존 병합 로직(§14.4)이 기기
사용량을 이 계정으로 합쳐준다.

#### 웹 UI

- 타이틀바: 미로그인 `로그인` / 로그인 시 `◆ <닉네임>` → 메뉴(내 프로필 · 로그아웃).
- 마이페이지는 **별도 화면이 아니라 자기 프로필의 인라인 편집**이다 — 내 `/u/<nick>` 에서만 `✎ 편집`
  버튼이 뜨고, 누르면 프로필/shipping 박스가 폼으로 바뀐다. 보이는 화면 = 남이 보는 화면이라 미리보기가 필요 없다.
- 편집 항목: 닉네임 · 직함 · 소속 · 도시 · 자기소개 · 링크 5종 · shipping 5개(메인 1개) · 이메일 공개 여부.
- 갓 가입한 사람은 `?setup=1` 로 돌아와 폼이 자동으로 펴지고 닉네임부터 묻는다. 저장 후 주소는
  `/u/<닉네임>` 으로 갈아끼우고 `?setup=` 은 떨군다.
- 닉네임만 별도 요청(`/api/nickname`)인 이유는 유일성 충돌(409)을 따로 처리해야 하기 때문.

#### 안 한 것

- 웹에서의 계정 삭제(`/delete` 웹판) — CLI `/ocw delete all` 만 있다.
- 연동 해제, 세션 목록/원격 로그아웃.

### 14.10 리더보드 모수를 users 로 바꾼 이유 (2026-07-26)

웹 가입자는 events 가 0건이라 `daily_stats` 에 행이 없다. 그런데 리더보드·순위 쿼리가 전부
`daily_stats` 를 드라이빙 테이블로 쓰고 있어서, **가입만 한 사람은 보드에서 통째로 사라졌다.**
가입 직후 자기 이름이 어디에도 없는 건 §14.9(진입장벽 낮추기)를 정면으로 깨뜨린다.

모수를 `users` 로 뒤집었다 — `FROM users u LEFT JOIN daily_stats s ON s.user_id = u.user_id AND <기간>`.

- **기간 조건은 WHERE 가 아니라 JOIN 의 ON 에 둔다.** WHERE 로 내리면 LEFT JOIN 이 INNER 로 무너져
  (그 기간에 행이 없는 유저가 탈락) daily 보드에서 다시 0인 사람이 사라진다. 이게 이 변경의 유일한 함정.
- 동점(특히 0점) 정렬은 `created_at ASC` — 먼저 온 사람이 위. user_id 순이면 사실상 무작위다.
- `LIMIT 100` 은 그대로라 규모가 커져도 스냅샷 크기는 안 변한다. 활동자가 100명을 넘으면 0점은
  자연히 밀려난다 — "보드가 한산할 때만 신입이 보인다"는 원하는 동작 그대로.

**같이 바꾼 것 — 모수가 어긋나면 안 되는 곳들.** 보드에는 14위로 서 있는데 자기 프로필엔 순위가
없으면 버그로 읽힌다.

| 위치 | 무엇 |
|---|---|
| `snapshot.ts` `computeRanking` / `computeZoneRanking` | 글로벌·구역 보드 |
| `handlers.ts` `handleUser` | 프로필의 전체·국가 순위 |
| `handlers.ts` `handleMe` | CLI `/ocw status` 순위·구역 |
| `og.ts` `handleProfilePage` | 공유 미리보기 설명의 "#N on the board" |
| `handlers.ts` `handleZones` | 구역 드롭다운 — `EXISTS(daily_stats)` 조건 제거(없으면 드롭다운에 없는 국가에 사람만 서 있게 된다) |

`briefing.ts` 는 스냅샷을 그대로 읽으므로 자동으로 따라온다. `SNAPSHOT_KEY` 는 v3 → **v4** 로 올려
배포 즉시 재빌드되게 했다(안 올리면 최대 5분간 옛 스냅샷이 나간다).

웹 가입 시 `users.country`·`users.timezone` 을 `request.cf` 에서 채운다 — `/track` 은 이벤트마다
채우지만 이 사람에겐 이벤트가 없다. 안 넣으면 보드에 국기 없이 서고 상세 페이지가 UTC 로 떨어진다.
국가는 `visitorCountry()` 를 거친다(`XX`·`T1` 같은 판별 실패값이 국기로 뜨면 안 된다).

`/track` 의 users 업서트도 `DO NOTHING` → **비어 있을 때만 채우는 조건부 DO UPDATE** 로 바꿨다.
안 그러면 country 가 NULL 인 채로 가입한 사람은 이후 아무리 쳐도 NULL 이라 국가·도시 구역 보드에서
영영 안 보인다. `WHERE users.country IS NULL OR users.timezone IS NULL` 덕에 값이 이미 있는
절대다수 요청에서는 쓰기가 발생하지 않아 쓰기 절감(§13)은 유지된다.

### 14.11 국가(cc)를 유저가 직접 고를 수 있게 (2026-07-26)

IP 판정은 VPN·이주·오탐으로 틀릴 수 있고, 웹 가입자는 아예 비어 있을 수도 있다. 프로필 편집에
국가 셀렉트를 넣고 `country` 를 `/profile`·`/api/profile` 이 받는 필드로 승격했다(빈 값 = 해제).

- 목록은 ISO 3166-1 alpha-2 코드 배열 하나만 두고, **표시 이름은 `Intl.DisplayNames`** 로 현재
  언어에 맞춰 뽑는다(국가명 사전을 들고 다니지 않는다). 국기는 코드에서 유도(`flagOf`).
  언어를 바꾸면 라벨만 다시 그리고 고른 값은 유지한다.
- **네이티브 `<select>` 가 아니라 검색되는 콤보박스다.** 249개를 첫 글자 점프로 찾는 건 고문이고,
  `<datalist>` 는 브라우저 기본 팝업이라 터미널 톤이 깨진다. 그래서 input + 필터 리스트를 직접 만들었다.
  - 검색어는 **현지어 이름·영어 이름·코드** 셋 다에 걸린다 — 한국어로 보면서 `korea`/`KR` 로 찾는
    사람이 반드시 있다.
  - 팝업 선택은 `click` 이 아니라 **`mousedown`** 으로 받는다. blur 가 먼저 돌면 팝업이 사라져 클릭이 죽는다.
  - blur 시 입력창 텍스트를 **확정된 코드의 라벨로 되돌린다** — 자유 입력을 남기지 않는다(정본은 `ccCode`).
- **목록에 코드 배열을 249개 전부 넣는다(속령 포함).** 주권국만 넣으면 Cloudflare 가 주는 `PR`·`RE`·
  `GP`·`GU` 같은 코드가 라벨을 못 찾아 입력창이 빈칸으로 보이고, **그 유저가 편집만 열었다 저장해도
  국가가 지워진다.** 그래도 목록이 뒤처질 수 있으니 `ccLabel` 은 미상 코드를 `국기 + 코드` 로 폴백한다.
- 리더보드의 국가 표시를 `COALESCE(MAX(s.country), u.country)` → **`COALESCE(u.country, MAX(s.country))`**
  로 뒤집었다. `users.country` 가 이제 유저가 고치는 정본이고 프로필 페이지도 그 값을 보여준다 —
  안 뒤집으면 "고쳤는데 보드에선 안 바뀐다"가 된다. daily_stats 는 users 가 빌 때의 폴백.
- 스냅샷은 5분 주기로 재빌드되므로 국가 변경은 최대 5분 뒤 보드에 반영된다(닉네임처럼 즉시
  무효화하지는 않는다 — 저빈도 변경이라 재빌드 비용을 아끼는 쪽).

닉네임(웹 라벨은 리더보드 열과 맞춰 **coder**)은 편집 폼에서 필수다 — `*` 표시 + `required`,
2~15자를 통과하지 못하면 저장이 막힌다. 가입 직후 `?setup=1` 폼도 같은 규칙을 쓴다.

### 14.12 이름 미정 상태를 어떻게 다루나 (2026-07-26)

가입 직후 `?setup=1` 폼을 저장하지 않고 나가면 닉네임 없는 계정이 남고, 보드엔 자동 이름
(`BigBee94`)으로 뜬다. **막지 않기로 했다** — 이탈을 강제로 차단하는 건 §14.1 "진입장벽 없음"과
어긋나고, 어차피 주소창으로 나가면 그만이라 강제력도 반쪽이다. 대신 계속 상기시킨다.

- 로그인 + 닉네임 미등록이면 화면 최상단(`.echo` 바로 아래)에 호박색 배너가 상시 뜬다.
  **리더보드·프로필 양쪽 공통 위치**라 어디로 도망가도 따라온다. 타이틀바 계정 버튼도 같이 물든다.
- 배너의 「이름 정하기」는 내 프로필로 이동한 뒤 편집 폼을 setup 모드로 편다. 다른 화면에 있었으면
  프로필 로딩이 끝난 뒤에 열려야 하므로 `pendingSetup` 플래그로 `renderUser` 시점까지 미룬다.
- 편집 중에는 배너를 감춘다(폼 자체가 안내라 중복).
- 저장되어 `registered=true` 가 되는 순간 배너와 호박색 표시가 함께 사라진다.

닉네임을 안 정했다고 리더보드에서 빼지는 **않는다** — §14.10 에서 "가입만 한 사람도 보이게" 한 것과
정면으로 충돌한다.

---

## 15. 언어 (i18n) — 기본 언어 자동 판정

웹은 영어/한국어 두 벌을 한 파일 안에 갖고 있다(`web/index.html` 의 `T` 사전, `privacy.html` 은
`#en`/`#ko` 블록). 바뀐 건 **어떤 언어로 시작할지**를 정하는 규칙이다.

### 15.1 판정 순서

| 순위 | 신호 | 결과 |
|------|------|------|
| 1 | `?lang=ko\|kr\|ko-KR\|en` | 그대로 적용 + "직접 선택"으로 저장 |
| 2 | 직접 고른 값 (`ocw_lang_manual='1'`) | 저장된 언어 |
| 3 | **접속 국가** (Cloudflare `cf.country`) | `KR` → 한국어, 그 외 → 영어 |
| 4 | 국가를 모를 때만 브라우저 언어 | `ko-*` → 한국어, 그 외 영어 |

3순위가 있으므로 **국가를 아는 한 브라우저 언어는 보지 않는다** — 미국 접속이면 브라우저가 한국어여도
영어. "한국이면 한국어, 그 외는 영어"를 그대로 지킨다. 4순위는 로컬 개발·Tor 등 국가 미상일 때만.

### 15.2 국가는 어떻게 웹까지 오나

`cf.country` 는 Worker 만 볼 수 있으므로, Worker 가 HTML 을 서빙할 때
`<meta name="ocw-country" content="">` 에 값을 심는다(`og.ts` 의 `visitorCountry` / `withVisitorCountry`).
`<head>` 의 판정 스크립트가 첫 페인트 전에 이 값을 읽어 언어를 정한다 → 추가 왕복도, 영어가 번쩍했다가
한국어로 바뀌는 깜빡임도 없다.

- 대상 경로: `/`, `/u/<nick>`, `/privacy` — 셋 다 `assets.run_worker_first` 또는 Worker 폴백으로 도달.
- 그 외 정적 파일(favicon·og.png)은 Worker 를 타지 않는다(캐시 그대로).
- 국가가 섞인 HTML 은 방문자마다 다르므로 `Cache-Control: private, max-age=0, must-revalidate` —
  공유 캐시(CDN)에 담겨 다른 나라 사람에게 나가는 사고를 막는다.

### 15.3 저장 규칙

- **자동 판정 결과는 저장하지 않는다.** 저장해 버리면 국가 판정이 영영 안 먹는다.
- 직접 토글하거나 `?lang=` 로 들어왔을 때만 `ocw_lang` + `ocw_lang_manual='1'` 저장.
- 구버전은 자동 판정값까지 `ocw_lang` 에 저장했으므로 `ocw_lang_manual` 이 있을 때만 신뢰한다
  (기존 방문자도 국가 기반 자동 판정을 새로 받게 된다).
- 토글하면 주소의 `?lang=` 도 현재 언어로 맞춘다 → 링크를 복사하면 언어까지 그대로 공유된다.

### 15.4 남은 것

- ⬜ `?lang=ko` 변형의 SEO(hreflang + 자기참조 canonical) — 지금은 canonical 이 항상 `/` 라
  검색엔진에는 영어판만 색인된다. 한국어 유입을 노릴 때 검토.

## 16. 계급 (Rank) — 픽셀 병정 진행 시스템

전쟁 컨셉의 리텐션 장치. **전 기간 누적 prompts** 기준으로 한국군식 12계급을 부여한다.
지표가 리더보드 기본 지표와 같아 설명이 필요 없고, `/track` 레이트리밋(분당 60건)이
어뷰즈 상한을 겸한다. 누적 기준이므로 강등은 없다.

### 16.1 계급표 (단일 원본 — 웹 `index.html`·OG `og-user.html` 의 RANKS 상수는 이 표를 따른다)

| 계급 (KO/EN) | 계급장 | 필요 누적 prompts |
|---|---|---|
| 이병 Private | 작대기 1 | 0 |
| 일병 PFC | 작대기 2 | 200 |
| 상병 Corporal | 작대기 3 | 1,000 |
| 병장 Sergeant | 작대기 4 | 3,000 |
| 하사 Staff Sgt | 갈매기 1 | 7,000 |
| 중사 Sgt 1st Class | 갈매기 2 | 15,000 |
| 상사 Master Sgt | 갈매기 3 | 30,000 |
| 소위 2nd Lt | 다이아 1 | 60,000 |
| 대위 Captain | 다이아 2 | 120,000 |
| 소령 Major | 다이아 3 | 250,000 |
| 대령 Colonel | 다이아 4 | 500,000 |
| 장군 General | 별 | 1,000,000 |

- 곡선 설계: 초반은 며칠 만에 승급(가입 직후 재미), 이후 구간마다 ~2배 — 헤비유저(일 100건)
  기준 병장까지 한 달, 장군은 전설의 영역.
- 데이터: `/user` 응답의 `allTime.prompts` (daily_stats 전체 SUM). 계급 계산은 클라이언트.
- 노출: 프로필(계급 칩 + 다음 계급 게이지), OG 카드(계급 칩). 리더보드 행에는 넣지 않는다
  (1위 깃발 퍼레이드와 역할 중복). 계급명은 KO/EN i18n.
- 픽셀 계급장: 병=작대기·부사관=갈매기·장교=다이아·장군=별, 색은 `--ok`(초록) 단색.

---

## 17. 스트릭 (연속 기록) — UTC 기준

리텐션 장치. **UTC 하루** 단위로 "친 날(qualifying day)"을 세어 연속 일수를 매긴다.
리더보드(§7)·계급(§16)과 같은 공용 UTC 시계를 써서 "하루" 정의가 전 기능에서 하나로 통일된다.
개인 상세의 로컬 TZ 재집계(`tz.ts`)와는 무관 — **스트릭은 로컬 보정하지 않는다**.

### 17.1 "친 날" 조건 (2026-07-24 확정)

한 UTC 날짜가 스트릭에 포함되려면 그 날 **두 조건을 모두(AND)** 만족해야 한다:

| 조건 | 값 | 집계 |
|---|---|---|
| 프롬프트 수 | **10개 이상** (`≥ 10`) | `SUM(prompts)` |
| 총 글자수 | **500자 초과** (`> 500`, 500은 미달) | `SUM(chars)` |

- AND 결합이 핵심: 프롬프트 10개만으로는 "응/ok/continue" 10번 farming 이 되지만,
  총 500자 초과 게이트가 그런 *전부-사소한-프롬프트* 세션을 걸러낸다.
- 집계 출처는 `daily_stats`. 단 이 테이블은 `(user_id, day, agent)` 단위라
  하루 판정은 **agent 합산**이 필요하다: `GROUP BY user_id, day` 후 SUM 비교.
- 긴 텍스트 붙여넣기로 글자수는 뚫릴 수 있으나, 재미 기능 범위에서 허용한다.

### 17.2 연속(current streak) 정의

- `Q` = 위 조건을 만족하는 UTC 날짜 집합.
- **현재 스트릭** = 오늘(UTC)로 끝나는 `Q`의 연속 길이. 단 오늘이 아직 조건 미달이면
  "진행 중"으로 보아 어제까지의 연속을 유지한다 → 마지막 친 날이 **오늘 또는 어제**면 살아있고,
  **이틀 전 이하**면 스트릭은 `0`으로 끊긴다.
- **최장 스트릭(longest)** = 역대 `Q`의 최대 연속 길이. (선택 노출)

### 17.3 계산 & 노출

- 계산(서버, `/user` 핸들러): 유저의 `(day, SUM(prompts), SUM(chars))` 목록을 뽑아 조건 통과
  날짜만 남긴 뒤, day-number(UTC) 연속성으로 런길이를 잰다. 결과를 `/user` 응답에 포함.
- 노출: 프로필 상세(🔥 N일), OG 카드. 리더보드 행에는 넣지 않는다(계급·1위 깃발과 역할 중복).
- 캐시: `/user` 응답 캐시에 함께 실린다. 스냅샷 주기 수준 정확도면 충분.

---

## 18. 유입 추적 (?ref / utm_*)

`ref` 값은 **"어느 사이트가 보냈나"** 를 가리키는 출처 이름이다 (`ref=trustmrr`, `ref=newsletter`).
동작 이름(`share` 같은)을 넣지 않는다 — 대시보드에서 읽히지 않는다.

### 18.1 어디에 붙이나

| 대상 | 파라미터 | 붙이는 주체 |
|------|----------|-------------|
| **우리 사이트 → 남의 사이트** (프로필 링크·프로젝트 visit·GitHub) | `?ref=opencodewar` | 코드 (`outboundUrl()`) |
| 손으로 뿌리는 우리 링크 — 뉴스레터·카톡·커뮤니티 게시 | `?ref=<출처>` | 사람이 그때그때 |
| 돈이 오가는 게재 — 광고·스폰서 카드·제휴 | `utm_source`+`utm_medium`+`utm_campaign` | 사람이 그때그때 |

```
https://opencodewar.dev/?ref=newsletter        ← 뉴스레터
https://opencodewar.dev/?ref=kakao             ← 카톡 공유
https://opencodewar.dev/?utm_source=trustmrr&utm_medium=referral&utm_campaign=sponsor_card
```

### 18.2 아웃바운드 — 왜 붙이나 (우리 집계와 무관)

`?ref=opencodewar` 는 **상대 애널리틱스에 찍히는 값**이다. 우리 k-datafast 에는 아무것도 안 남는다.
목적은 프로젝트/블로그 주인이 자기 대시보드에서 "opencodewar 가 방문자를 보냈다"를 보는 것 —
OCW 가 명함첩·SNS 로서 갖는 값이라 트래픽을 흘려보내는 쪽이 이득이다.
(ProductHunt·긱뉴스 등이 쓰는 관행과 같다.)

붙는 위치: 프로필 링크 칩(website·blog·GitHub·X·LinkedIn), 사이드프로젝트 `visit` 버튼,
**리더보드 `shipping` 열의 대표 프로젝트 링크**(§7.3), 푸터·개인정보처리방침의 GitHub 레포 링크(정적 하드코딩).

`outboundUrl()` (`web/index.html`) 규칙 — 남의 URL 을 만지므로 방어적으로:
- `new URL()` + `searchParams.set` — 기존 쿼리는 `&` 로 이어지고 `#fragment` 는 뒤에 남는다(해시 라우터 안 깨짐).
- 상대 URL 에 이미 `ref`/`utm_source` 가 있으면 **덮어쓰지 않는다**.
- 파싱 실패 시 원본 반환. 표식보다 링크가 살아있는 게 우선.
- 화면 라벨(`linkLabel()`)은 원본 URL 로 만들고 `href` 에만 붙인다.
- GitHub·X·LinkedIn 은 이 값을 무시하고 돌려주지도 않는다. 규칙을 단순하게 두려고 예외 없이 붙인다(해 없음).

### 18.3 우리 도메인 링크에는 코드로 박지 않는다

README 배지·npm README·`package.json` / `plugin.json` / `marketplace.json` 의 homepage,
CLI 가 출력하는 `/u/<nick>` 링크 — 전부 **표식 없이 맨 URL**로 둔다.
채널을 쪼개고 싶으면 그때그때 손으로 붙이는 게 낫다(고정 표식은 한 번 박으면 되돌리기 번거롭다).

**공유 버튼(`profileUrl()`)에도 붙이지 않는다.** k-datafast 채널 판정이
`광고 클릭ID → utm_source → ref/source/via → referrer → Direct` 순이라
(`k-datafast/server/src/common/utils/channel.util.ts`) **`ref` 가 referrer 를 덮어쓴다** —
카톡·X·슬랙이 referrer 로 남기는 진짜 출처를 잃는다.
나중에 플랫폼별 공유 버튼을 만들면 그때 `ref=kakao`·`ref=x` 를 붙인다(그건 출처 이름이다).

### 18.4 절대 붙이면 안 되는 곳

- **`<link rel="canonical">`·`og:url`·`sitemap.xml`** — 정규 주소는 파라미터 없이. 검색엔진이 중복 URL 로 본다.
- **API 엔드포인트**(`/leaderboard`, `/user` …) — 사람이 보는 페이지가 아니다.

### 18.5 SPA 라우팅과의 관계

라우팅은 `location.pathname` 만 본다(`urlFor()`/`nickFromPath()`). 들어온 `ref` 는 쿼리라
경로 판정에 영향이 없고, 내부 이동 시 `urlFor()` 가 기존 쿼리를 보존해 주소창에 남는다.
`k.js` 는 로드 시점에 `ref` 를 한 번만 읽으므로 중복 집계되지 않는다.

---

## 19. 세션 브리핑 — 터미널을 읽기 표면으로

### 19.1 문제

지금 터미널은 **write-only** 다. 훅은 숫자를 쏘기만 하고 유저는 아무것도 돌려받지 않는다.
계급(§16)·스트릭(§17)·순위 같은 리텐션 장치를 **전부 웹에 가둬놨기 때문에**, 웹 재방문이
끊기면 제품이 사라진다. 하루 8시간 터미널에 앉아 있는 사람에게 "웹 보러 오세요"는 구조적으로 진다.

지렛대는 이미 있다 — 훅 JSON 의 **`systemMessage` 필드는 터미널 UI 에 직접 표시된다.**
(`hookSpecificOutput.additionalContext` 는 모델 컨텍스트로만 간다. 둘은 다르다.)
추가 설치도, statusline 자리 경쟁도 필요 없다.

### 19.2 원칙 (§4.3 fail-open 을 깨지 않는다)

1. **프롬프트 제출 경로에는 아무것도 얹지 않는다.** 표시는 `SessionStart` 에서만 하고,
   `UserPromptSubmit` 에는 집계(async, 출력 없음)만 남긴다.
2. **미리 받아두고 나중에 띄운다.** 네트워크는 `SessionStart` 와 **표시 직후**에 detached 로
   끝내고, 표시 훅은 그 결과 파일을 읽기만 한다. §14.3 `pendingLinkCode` 와 같은
   "다음 실행 시 해소" 패턴.
3. **침묵이 기본.** 보여줄 변화가 없으면 아무것도 띄우지 않는다. 매 세션 배너는 3일이면 소음이 된다.
4. **하루 최대 1회, 같은 얘기는 두 번 하지 않는다.** 세션 단위로 세면 안 된다 — 프로젝트별로
   세션을 수십 개 띄우는 사용자에게 "세션당 1회"는 하루 수십 번이다(§19.12).

### 19.3 흐름

```
SessionStart 훅 ①  (동기, 네트워크 없음)          ← 표시
  → briefing.json 읽기
      · 없음 / 오래됨(> 6h)                       → 즉시 exit 0, 출력 없음
      · 후보를 우선순위대로 훑어 가드 통과하는 첫 줄
          - 오늘 이미 띄웠다(lastShownDay)        → 침묵
          - 지난번과 같은 종류다(lastKey)         → 다음 후보로
      · 통과 → {"systemMessage": "<한 줄>"} 출력
                + lastShownDay/lastKey 기록
                + detached 자식으로 다음 표시분 prefetch

SessionStart 훅 ②  (async, 출력 없음)             ← 갱신
  → detached 자식: GET /briefing?userId=…
  → briefing.json 저장 { data, fetchedAt, lastShownDay·lastKey 보존, prevRank }

UserPromptSubmit 훅 (async, 출력 없음)
  → track.mjs 집계만
```

표시 기록(`lastShownDay`/`lastKey`)은 **prefetch 가 새 데이터를 받아와도 지우지 않는다.**
지우면 표시 → prefetch → 기록 소멸 → 또 표시 로 무한 반복된다.

`matcher` 는 `startup|resume` — `compact` 에도 걸면 작업 중간에 끼어든다.

훅을 **두 개로 분리**하는 게 핵심이다. 기존 track 훅은 `async: true` 인데, **async 훅은 실행은 되지만
`systemMessage` 가 화면에 뜨지 않는다**(§19.8 실측). 그래서 전송(async, 출력 없음)과 표시(동기,
로컬 I/O only)를 섞지 않는다. 표시 훅의 비용은 node 기동 ~50ms + 파일 read 1회이고, 보여줄 게 없으면
파일 stat 수준에서 끝난다 — 기존 track 훅의 fire-and-forget 은 그대로 둔다.

### 19.4 엔드포인트

| 메서드 | 경로 | 호출 빈도 |
|---|---|---|
| GET | `/briefing?userId=…` | **세션당 1회** (프롬프트당이 아님 — 실호출량 1/50 수준) |

세션당 1회이므로 프롬프트당 예산과 달리 D1 을 쓸 여유가 있다. 응답:

```jsonc
{
  "rank":   { "global": 41, "country": 7, "delta": 2, "country_code": "KR" },
  "ahead":  { "nickname": "codemonkey", "gap": 12 },   // 바로 위 경쟁자 (top-100 내일 때만)
  "rank_title": { "key": "corporal", "remaining": 47 }, // 다음 계급까지 누적 prompts
  "streak": { "current": 12, "todayPrompts": 3, "todayChars": 210 },
  "isAnonymous": true,                                  // 닉네임 미등록
  "generatedAt": 1750000000000
}
```

문구 조립(i18n 포함)은 **클라이언트**가 한다. 서버는 숫자만 준다 — §16 RANKS 상수가 이미 웹·OG 두 곳에
복제돼 있어 서버 문자열까지 늘리면 원본이 셋이 된다.

### 19.5 표시 규칙 — 우선순위 1개만, 한 줄

⚠️ **문구 앞에 `UserPromptSubmit says: ` 가 자동으로 붙는다**(§19.8 실측). 우리가 없앨 수 없으므로
그 접두사 **뒤에서 자연스럽게 읽히는 문장**으로 쓴다 — 인사말·주어로 시작하지 말고 상태나 지시로 바로 들어간다.
실제 화면: `UserPromptSubmit says: 🎖 상병까지 47 프롬프트`

위에서부터 **처음 걸리는 것 하나만** 띄운다. 여러 줄로 늘리지 않는다.

| 순위 | 조건 | 예시 |
|---|---|---|
| 1 | 닉네임 미등록 | `익명으로 집계 중 — /ocw nickname <이름> 으로 리더보드에 이름을 올리세요` |
| 2 | 스트릭 ≥ 3 인데 오늘 조건 미달 | `🔥 12일 연속 · 오늘 3/10 — 7개 더 치면 유지` |
| 3 | 다음 계급까지 ≤ 10% | `🎖 상병까지 47 프롬프트` |
| 4 | 순위 변동 있음 | `KR 7위 (↑2)` |
| 5 | top-100 이고 바로 위와 격차 ≤ 20 | `KR 7위 · 6위 codemonkey 와 12 차이` |
| — | 그 외 | **침묵** |

- 1번(닉네임 유도)이 최우선인 이유: 익명 유저는 리더보드에 이름이 없어 공유·재방문 동기가 0 이다.
  브리핑의 첫 실용 효과는 랭킹 자랑이 아니라 **익명 → 등록 전환**이다.
- 2번(스트릭 위험)이 리텐션에 가장 강하다 — 손실 회피. 이미 쌓은 것을 잃는다는 신호.
- 5번(바로 위와의 격차)이 전체 리더보드보다 강력하다. 스냅샷 top-100 에 이미 있으므로 **D1 추가 비용 0**.

`/ocw brief off|on` 으로 끌 수 있어야 한다(config `brief: true`). 끄면 SessionStart prefetch 도 하지 않는다.

### 19.6 비용

`/briefing` 한 번당:
- KV get 1회 — 기존 `lb:snapshot:v2` 재사용. 순위·이웃·delta 를 여기서 뽑으므로 **랭킹 관련 D1 0회**.
- D1 왕복 1회 — `SELECT day, SUM(prompts), SUM(chars) FROM daily_stats WHERE user_id=? GROUP BY day`.
  이 한 쿼리로 allTime(계급)·오늘(스트릭 조건)·스트릭 전부 계산된다. PK 가 `(user_id, day, agent)` 라
  user_id prefix 스캔이고, 읽는 행은 그 유저 것뿐이다.

유저 100명 × 하루 5세션 = 500 호출/일 → D1 읽기 수만 행, KV 읽기 500회. 한도(D1 500만 행/일,
KV 10만 read/일) 대비 무시할 수준. `delta`(순위 변동) 는 이전 브리핑의 순위를 **클라이언트 파일에
남겨** 비교한다 — 서버에 히스토리 테이블을 만들지 않는다.

### 19.7 에이전트별 표시 수단 — 문구는 하나, 표시는 각자

4개 에이전트의 표시 경로가 전부 다르다. 조사 결과(2026-07-25):

| 에이전트 | 표시 수단 | 비고 |
|---|---|---|
| **Claude Code** | 훅 JSON `systemMessage` | 동기 훅만. 접두사 `UserPromptSubmit says: ` 강제 |
| **Codex** | 훅 JSON `systemMessage` | **스키마 동일**(`continue`/`stopReason`/`suppressOutput`/`systemMessage`) → 같은 코드 재사용 |
| **pi** | `ctx.ui.notify(msg, "info")` | 추가로 `setStatus()`(푸터)·`setWidget(…, {placement:"aboveEditor"})`(상시 위젯)까지 가능 — 4개 중 가장 풍부 |
| **OpenCode** | `/tui/show-toast` (서버 엔드포인트) | 플러그인 `client` 로 호출. 정확한 SDK 시그니처는 구현 시 확정 |

**제약**: pi·opencode 어댑터는 **자립형이어야 한다**. jiti(pi)·bun(opencode) 로더가 심볼릭 링크된
파일의 상대 import 를 각기 다르게 해석해서 공용 모듈을 import 하면 로드가 깨진다(어댑터 파일 주석 참조).
그래서 문구 조립을 공용 JS 모듈로 빼는 방법은 쓸 수 없다.

**해법 — `plugin/scripts/brief.mjs` 하나가 문구를 만들고, 표시만 각자 한다.**
집계(`track.mjs`)와 표시(`brief.mjs`)는 파일부터 분리한다 — 전자는 fire-and-forget async,
후자는 동기 표시라 성격이 정반대다.

```
brief.mjs --prefetch             SessionStart 용. detached 자식에 넘기고 즉시 종료(세션 시작 지연 0)
brief.mjs --hook                 Claude Code·Codex 용. stdin 의 session_id 를 읽어
                                 {"systemMessage": "<한 줄>"} 출력 (없으면 무출력)
brief.mjs --line [--session ID]   pi·opencode 어댑터 용. 문구 한 줄만 stdout
   ├─ pi       : 어댑터가 ctx.ui.notify(line, "info")
   └─ OpenCode : 어댑터가 client.tui.showToast({ body: { message: line, variant: "info" } })
```

우선순위 규칙(§19.5)·i18n·캐시 판정이 **`lib/briefing.mjs` 한 곳에만** 살고, 자립형 제약도
깨지지 않는다. 각 어댑터가 갖는 것은 "brief.mjs 를 spawn 해 한 줄을 받아 띄우는" 몇 줄뿐이다.

pi·opencode 에는 SessionStart 훅이 없으므로 **확장/플러그인 로드 시점에 prefetch** 한다.

### 19.7.1 표시 언어 — 국가 우선 (§15 와 같은 순서)

`config.lang` → **서버가 준 국가(`rank.countryCode`)** → 셸 로케일 순으로 정한다.
셸 로케일을 먼저 보면 안 된다 — **macOS 기본이 `en_US.UTF-8`** 이라 한국 유저도 영어로 나온다
(실측으로 확인). 서버가 IP 로 판정한 `users.country` 가 훨씬 정확하다.

### 19.8 실측 결과 (2026-07-25)

| 항목 | 결과 |
|---|---|
| 동기 훅 `systemMessage` 표시 | ✅ **표시됨**. 단 `UserPromptSubmit says: ` 접두사가 붙는다 |
| `async: true` 훅 | 실행은 되지만 **표시 안 됨** → §19.3 훅 분리 설계가 필요한 이유 |
| 훅 실행 자체 | sync·async 모두 실행 확인(파일 사이드이펙트로 검증) |
| 이모지(🎖) | ✅ 정상 렌더 |
| stdin `session_id` | ✅ 존재 → 세션당 1회 판정 가능 |
| 헤드리스(`claude -p`) | UserPromptSubmit 훅 이벤트가 stream-json 에 실리지 않는다. `systemMessage` 는 TUI 렌더라 **헤드리스로는 검증 불가** — 반드시 인터랙티브로 확인할 것 |

남은 리스크:
- ⬜ `systemMessage` **여러 줄 처리** 미확인 → 한 줄 + 이모지 1개로 보수적으로 간다.
- ⬜ OpenCode `client` 의 toast 호출 시그니처 미확정(엔드포인트 존재만 확인).
- ⬜ Codex 는 [`suppressOutput` 이 no-op](https://github.com/openai/codex/issues/15497) 이라 훅 출력이
  더 잘 노출된다 → 노이즈 체감이 Claude Code 와 다를 수 있으니 별도 확인.
- 세션이 매우 짧거나(1프롬프트) SessionStart 직후 바로 치면 prefetch 가 안 끝나 그 세션은 침묵한다.
  다음 세션에 뜨므로 정상 동작으로 본다(신선도 6h 컷).
- 브리핑은 **집계 스냅샷 기준**(최대 30분 지연, §13)이라 "방금 친 것"이 반영 안 될 수 있다.
  문구를 실시간처럼 쓰지 않는다.

### 19.9 구현 상태 — 1차 완료 (2026-07-25)

| # | 항목 | 산출물 |
|---|---|---|
| 1 | 훅 출력 실측 | §19.8 |
| 2 | `GET /briefing` | `backend/src/briefing.ts`(순수 함수) + `handleBriefing` + `test/briefing.test.ts` |
| 3 | 캐시 + prefetch | `plugin/scripts/lib/briefing.mjs`, `brief.mjs --prefetch`, `SessionStart` 훅 |
| 4 | 문구 조립 + 표시 훅 | `composeBriefing()` + `brief.mjs --hook` (동기) |
| 5 | Codex | `codex-hooks.json` — Claude Code 와 동일 코드 |
| 6 | pi·opencode | 두 어댑터에 `briefLine()`/`prefetchBrief()` + notify/showToast |
| 7 | CLI | `/ocw brief on\|off`, `/ocw status` 에 상태 줄 |

로컬 E2E 확인: `/track` → `/briefing` → `--prefetch` → `--hook` 표시 → 같은 세션 침묵 →
`--line` 경로까지 전부 통과. 언어는 `countryCode=KR` 로 한국어 선택됨.

**호스트별 실측 (2026-07-25)**

| 호스트 | 확장/훅 로드 | prefetch | 표시 경로 도달 | 화면 표시 |
|---|---|---|---|---|
| Claude Code | ✅ | ✅ | ✅ | ✅ 눈으로 확인(§19.8) |
| pi | ✅ `pi -p` | ✅ | ✅ `shownFor`=세션파일 경로 | ⬜ TUI 필요 |
| OpenCode | ✅ `opencode run` | ✅ | ✅ `shownFor`=`ses_…` | ⬜ TUI 필요 |
| Codex | ⬜ | ⬜ | ⬜ | ⬜ |

- pi·OpenCode 는 헤드리스로 **확장 로드 → prefetch → briefLine 호출**까지 전 경로가 실제로 도는 것을
  확인했다(캐시의 `shownFor`/`shownAt` 기록이 증거). 토스트·notify 가 실제로 그려지는지는 TUI 가
  필요해 미확인이나, 호출은 에러 없이 통과했다.
- **Codex 만 미실측** — `codex exec` 가 프롬프트 처리 단계까지 가지 못했다(승인/인증 추정, 5분 타임아웃).
  훅 스키마가 Claude Code 와 동일하고 같은 `brief.mjs --hook` 을 쓰므로 리스크는 낮지만 확인은 필요.
- ⚠️ **Claude Code·Codex 플러그인은 GitHub 레포에서 설치된다**(`~/.claude/plugins/marketplaces/opencodewar`,
  codex `[plugins."open-code-war@opencodewar"]`). 즉 **푸시하기 전에는 두 호스트에서 새 기능이 돌지 않는다.**
  pi·opencode 는 로컬 심볼릭 링크라 즉시 반영된다.

**배포 완료 (2026-07-25)** — Version `4f73ec7a`. 스키마 변경이 없어 마이그레이션은 불필요했다.
프로덕션 `/briefing` 실데이터 확인, `--prefetch` → 캐시 → 표시 판정까지 전 경로 정상.

### 19.10 발견된 공백 — 1위는 브리핑이 거의 안 뜬다

프로덕션 검증에서 드러났다. 1위 유저는 **5순위(격차)가 영영 안 걸린다** — `ahead` 가 null 이고,
순위 변동도 1위를 유지하는 한 없다. 남는 건 계급 임박·스트릭 위험뿐이라 대부분의 세션이 침묵이다.
상위권일수록 볼 게 없어지는 구조인데, 정작 이들이 가장 활발한 유저다.

**해법(미구현)**: 서버가 1위일 때 `ahead` 대신 **`behind`(추격자)** 를 내려주고, 문구를 방어 관점으로 쓴다.
`🏆 KR 1위 · 2위 <닉> 이 12 뒤` — 5순위의 대칭이고, 쫓기는 쪽 심리가 쫓는 쪽만큼 강하다.
`positionIn()` 에서 `idx+1` 이후를 같은 방식으로 찾으면 되므로 D1 추가 비용은 없다.

### 19.11 버그 — 같은 숫자가 세션을 오갈 때마다 반복해서 떴다 (2026-07-30 수정)

**증상.** `🎖 병장까지 182 프롬프트` 가 37분 동안 5개 세션에서 6번 떴다. 그 사이 실제 값은
계속 줄고 있었는데(서버는 정상) 화면 숫자만 얼어 있었다. 유저 입장에서는 "뭘 쳐도 개수가 안 준다".

**원인 두 개가 곱해졌다.**

1. **표시 기록이 스칼라 하나였다** — 캐시 `briefing.json` 은 홈에 하나뿐인데 세션은 프로젝트별로
   여럿이 동시에 뜬다. `shownFor` 가 값 하나라, 세션 B 가 표시하는 순간 A 의 마커가 지워지고 →
   A 가 다음 프롬프트에 또 표시 → B 의 마커가 지워지고… 핑퐁이 무한히 돈다.
   "세션당 1회"(§19.2-4)가 "세션 전환할 때마다 매번"이 됐다.
2. **데이터는 `SessionStart` 에서만 갱신됐다** — 새 세션이 뜨기 전까지 캐시는 그대로다. 그래서
   반복 표시된 그 줄이 **전부 같은 숫자**였다. 1번만 있었으면 숫자라도 달랐을 텐데 겹쳐서
   "고장 난 카운터"로 보였다.

**수정.**

- `shownFor`(스칼라) → `shownBySession`(`{ sessionId: 표시시각 }` 맵). TTL 24h, 최대 200개로 정리.
  구버전 캐시는 `loadBriefing()` 이 읽으면서 흡수한다.
- **표시 직후 detached prefetch** — 다음에 뜰 줄이 최신이 되게. 표시 경로 자체는 여전히 로컬
  파일만 읽으므로 §19.2-1 은 깨지지 않는다.
- prefetch 는 `shownBySession` 을 **지우지 않는다**. 지우면 표시 → 갱신 → 마커 소멸 → 재표시로
  같은 세션에서 무한 반복된다(예전 `shownFor: null` 리셋이 그 위험을 안고 있었다).
- 캐시 쓰기는 임시 파일 + `rename` — 동시 세션이 반쯤 쓰인 JSON 을 읽는 것을 막는다.

`backend/test/briefing-client.test.ts` 에 가드 회귀 테스트를 뒀다(핑퐁 시나리오 포함).

> ⚠️ 이 절의 `shownBySession` 은 **§19.12 에서 폐기됐다.** 세션 단위 자체가 틀린 단위였다.

### 19.12 표시 단위를 세션 → 하루로 (2026-07-30)

§19.11 로 핑퐁은 끊었지만 여전히 시끄러웠다. 실측: 85분에 **서로 다른 세션 9개**. 프로젝트마다
세션을 띄우는 사용자에게 "세션당 1회"는 하루 수십 번이라, **세는 단위 자체가 틀렸다.**

문구도 문제였다. 계급 임박·격차 같은 줄은 *변화*가 아니라 *상태*라서, 조건이 유지되는 몇 주
내내 숫자 하나만 바뀐 같은 문장이 나온다. §19.2-3("보여줄 변화가 없으면 침묵")과 어긋났다.

**바꾼 것**

| | 전 | 후 |
|---|---|---|
| 세는 단위 | 세션 (`shownBySession` 맵) | 로컬 달력 하루 (`lastShownDay`) |
| 중복 판정 | 없음 | 문구 **종류**(`lastKey`)가 같으면 침묵 |
| 표시 시점 | `UserPromptSubmit` (타이핑에 끼어듦) | `SessionStart` (`startup\|resume`) |
| 프롬프트당 비용 | node 기동 1회(동기) | 0 — 집계 훅(async)만 남음 |

`key` 는 숫자가 아니라 종류로 잡는다 — `rank:2` 는 상병인 동안 내내 같은 key 라 한 번만 뜨고,
`streak:11` 은 연속일수가 매일 바뀌니 매일 뜬다(그게 맞다), `gap:<닉네임>` 은 같은 사람을
쫓는 동안 한 번만. `composeBriefing()` 은 후보 목록을 내는 `briefingCandidates()` 로 바뀌었고,
1순위가 "이미 본 얘기"라 막히면 침묵하는 대신 다음 순위로 넘어간다.

**SessionStart 표시 실측** — §19.8 에서 미실측으로 남아 있던 항목이다. 격리된 `CLAUDE_CONFIG_DIR`
로 프로브 훅을 심어 확인했다: SessionStart 동기 훅의 stdout `systemMessage` 는 UserPromptSubmit
과 **동일한 `hook_system_message` attachment** 를 만든다. `matcher: "startup|resume"` 도 정상 발화.

pi·opencode 어댑터도 입력마다 `briefLine()` 을 부르던 것을 **프로세스당 1회**로 바꿨다
(빈도 판정은 어차피 `brief.mjs` 가 하지만, 입력마다 node 를 띄울 이유가 없다).

**남은 것**
- ⬜ §19.10 (1위 공백) 구현.
- ⬜ Codex 실측, TUI 에서 pi·opencode 표시 확인.
- ⚠️ Claude Code·Codex 는 플러그인 설치본(git clone)이 갱신돼야 새 기능이 돈다 — 푸시만으로는 부족하고
  각 호스트에서 플러그인 업데이트가 필요하다.
- ⬜ 배포 후 `/briefing` 실호출량·D1 읽기 모니터링(§19.6 추정치 대비).
- ⬜ 문구 A/B — 5순위(격차)가 가장 자주 걸릴 텐데 실제로 행동을 끌어내는지.

### 19.13 표시 수단 갱신 — Claude Code 는 mod 기록 줄, pi 는 푸터 상시 표시 (2026-12-02)

**Claude Code: 접두사 붙은 경고 대신 mod 의 기록 줄.** `systemMessage` 는 `SessionStart says:` 접두사가 붙은 경고로
보인다(§19.8). 이미 막사 mod(`plugin/hooks/space.mjs`, §27)가 들어 있으므로 mod 가 `$.ui.log` 로 띄운다 →
`⏺ open-code-war: 🎖 중사까지 70 프롬프트` 처럼 흐린 한 줄. Claude 는 이 줄을 읽지 않는다.

- **두 번 뜨지 않는 이유 — 핸들러가 기존 훅보다 먼저 돈다.** mod 의 `classic.*` 핸들러는 `next(e)` 를 불러야 설정·플러그인
  훅이 이어서 돈다(문서는 `PreToolUse` 순서를 명시하고 `Stop` 예시로 보여 준다. `SessionStart` 는 2.1.334 `startup` 에서
  실측했고 `resume` 은 아직 확인하지 않았다). 핸들러가 `brief.mjs --line` 을 `$.process.run` 으로 돌려 "오늘 보여 줬다"
  (`lastShownDay`)를 기록한 뒤 `next(e)` 를 부르므로, 뒤이은 `brief.mjs --hook` 은 하루 1회 가드(§19.12)에 걸려 침묵한다.
- **터미널 CLI 에서만 맡는다.** `$.ui.log` 가 Desktop 에서 보이는지 문서로 확인하지 못했다. 줄을 소모했는데 안 보이면 그날
  브리핑이 사라지므로, 확인한 곳에서만 맡는다. 그런데 **`classic.SessionStart` 는 `session.start` 보다 먼저 온다**(실측) →
  `e.surface`·`isInteractive` 를 아직 모른다. 그래서 Claude Code 가 자기 프로세스에 넣는 `CLAUDE_CODE_ENTRYPOINT` 로 가른다:
  터미널 `cli`(실측), Desktop `claude-desktop`(실행 중 프로세스에서 확인). `cli` 가 아니면 줄을 건드리지 않고 `next(e)`.
  `-p` 가 `cli` 를 쓰더라도 그때는 `systemMessage` 도 화면에 보이지 않으므로 이전과 같다.
- **폴백은 기존 훅이 그대로 맡는다.** mod 를 무시하는 2.1.287 미만, Desktop·VS Code, 그리고 built-in guard 가 로드되는 환경
  (관리 설정이 있는 기기·Team/Enterprise 로그인 — 사용자가 설치한 mod 의 `classic.*` 훅이 돌지 않는다)에서는 `systemMessage`
  로 뜬다. guard 환경에서는 `/plugin` 의 플러그인 상세·Errors 탭에 "classic.SessionStart 훅이 여기서는 돌지 않는다"는 안내가
  보인다(2.1.299+). 핸들러 안의 오류(node 없음·타임아웃·거부)는 전부 `next(e)` 로 넘기고, `.catch` 도 `next(e)` 다.
- matcher 는 `hooks.json` 과 같은 `startup|resume`. 테스트: `space.test.ts` 의 "브리핑:" 7건. 2.1.287·2.1.300·2.1.334 에서
  `plugin validate`·`plugin test` 통과.
- 실측(2.1.334, tmux 대화형 세션, briefing.json 백업·복원): `⏺ open-code-war: 🎖 중사까지 75 프롬프트` 1회만 표시,
  `SessionStart:startup says:` 없음.

**pi: 브리핑을 `session_start` 에서.** pi 에 `session_start` 이벤트가 생겨서(§19.7 표의 "SessionStart 없음"은 낡았다)
첫 입력이 아니라 세션이 열릴 때 브리핑을 띄운다. `ctx.hasUI === false`(`-p`·JSON 모드)면 띄우지 않고, 이 이벤트가 없는
구버전 pi 는 기존처럼 첫 입력 때 띄운다(프로세스당 1회 시도는 그대로).

- 실측(pi 0.80.2, `pi -ne -e ./adapters/pi/ocw-track.ts`): 시작 직후 알림 확인.
- ⚠️ pi 사용자에게는 npm 재발행(버전 올림)이 있어야 나간다.
- **푸터 상시 표시줄(`ctx.ui.setStatus`, `OCW · KR 2위 · 하사 · 🔥32일`)은 만들어 확인까지 했지만 넣지 않기로 했다**
  (2026-12-02 운영자 결정). 모든 pi 사용자 화면에 늘 붙는 줄이라 "보여 줄 변화가 있을 때만 한 줄"(§19.2-3)과 성격이 다르다.

**Codex: `/ocw` 를 skill 로.** Codex 는 같은 `plugin/` 폴더를 설치하지만 `commands/` 를 읽지 않아서, Codex 사용자는
Codex 안에서 프로필을 설정할 방법이 없었다. `plugin/codex-skills/ocw/SKILL.md` 를 `.codex-plugin/plugin.json` 의
`"skills"` 로 가리킨다. Claude Code 는 기본으로 `skills/` 를 스캔하므로 같은 폴더에 두면 기존 `/ocw` 명령과 이름이
겹친다 → 폴더를 분리했다. skill 은 셸로 `../../scripts/ocw-cli.mjs` 를 부르고, 상태를 바꾸는 명령은 사용자가 그 변경을
요청했을 때만, `delete all` 은 명시적 확인 후에만 실행하라고 적었다.

- 확인함: Codex 0.144.6 이 skill 을 `open-code-war:ocw` 로 모델 입력에 싣고 SKILL.md 경로를 함께 준다
  (`codex debug prompt-input`), 설치 위치 기준 상대 경로로 CLI 가 실행된다.
- 실측(Codex 0.144.6 `codex exec`, 격리 `CODEX_HOME`, 2026-12-02): `$ocw status` 와 자연어 "내 OCW 순위 알려줘" 둘 다
  모델이 SKILL.md 를 읽고 `node <설치 경로>/scripts/ocw-cli.mjs "status"` 를 실행해 결과를 그대로 전달했다.
  출력 속 `/ocw` 를 `$ocw` 로 바꿔 전하기도, 그대로 두기도 한다(지시를 일관되게 따르지는 않는다).
- 실측: Codex 는 부모 프로세스의 환경변수를 훅에 넘긴다 → `OCW_SKIP=1 codex exec …` 는 집계되지 않는다
  (집계 훅을 환경변수 기록 명령으로 바꿔 확인).
- ⬜ 미확인: 상태를 바꾸는 명령(`nickname` 등)이 `~/.open-code-war/` 에 쓸 때 대화형 Codex 가 샌드박스 권한 승인을 묻는지.
  실제 프로필이 바뀌므로 자동 테스트하지 않았다.

**`network.hosts` — 보류(넣었다가 되돌렸다).** `plugin.json` 에 `opencodewar.dev`·`127.0.0.1` 을 선언하면
`claude plugin validate` 와 설치 화면에 통신 대상이 보인다(v2.1.328+, 허용·차단 효과는 없다). 그러나 구버전으로 검증해 보니
**2.1.70·2.1.100·2.1.120 은 `Unrecognized key: "network"` 로 매니페스트를 거부**했고, 2.1.150·2.1.175·2.1.200·2.1.280 은
경고만 내고 무시했다(`npx @anthropic-ai/claude-code@<버전> plugin validate`, 2026-12-02). 거부되는 버전에서는 플러그인 전체가
로드되지 않아 집계까지 멈출 수 있는데, 얻는 것은 표시뿐이다. 사용자 버전 분포를 모르므로 넣지 않는다.
`engines`·`$schema` 등 다른 새 최상위 키도 같은 이유로 넣기 전에 구버전 검증을 먼저 한다.

**디렉토리 등재 필드 — 보류(사용자 결정).** Anthropic 플러그인 디렉토리는 `icon`·`documentationUrl`·`supportUrl`·
`privacyPolicyUrl`·`termsOfServiceUrl` 을 `plugin.json` 키에서만 읽는다(아이콘 파일만 두는 방식으로는 부족하다).
같은 날 검증해 보니 `icon`·`privacyPolicyUrl` 도 **2.1.70·2.1.120 에서 `Unrecognized keys` 로 거부**됐고 2.1.200 은 경고만 냈다.
등재하려면 구버전 사용자의 플러그인이 통째로 안 뜨는 위험을 감수해야 하므로, 키를 넣을 시점(또는 등재 여부)은 운영자가 정한다.
설치 한 줄(`/plugin install open-code-war --marketplace dodohankim/opencodewar`)은 README 에 이미 있다.

---

## 20. 프로젝트별 프롬프트 추적 — "그날 그날 어디에 시간을 썼나" (2026-07-31)

### 20.1 목표

유저 상세 페이지에서 프롬프트가 **어느 프로젝트에서 나왔는지**를 일별/시간별로 보여준다.
프로필의 shipping(등록 프로젝트, 최대 5개)이 홍보 카드에서 "실제로 시간을 쏟고 있는 것"의
증거로 승격된다 — 터미널 SNS·명함첩 방향과 시너지.

### 20.2 원칙 — 명시적 링크(opt-in)만 전송한다

`cwd` 디렉토리명을 그대로 보내면 회사·비공개 레포 이름이 서버로 유출된다.
§9(프라이버시 = 설치율) 원칙에 따라 **유저가 직접 링크한 폴더의, 유저가 직접 정한 라벨만** 전송한다.

- `/ocw project link <이름>` — **현재 폴더**를 그 이름에 연결. 매핑은 로컬
  `~/.open-code-war/config.json` 의 `projectDirs: { "<절대경로>": "<라벨>" }` 에만 저장(경로는 서버로 안 감).
- `/ocw project unlink` — 현재 폴더 연결 해제. `link` 인자 없이 실행하면 현재 폴더의 연결 상태 표시.
- 링크 안 된 폴더의 프롬프트는 `project` 없이 전송(= 서버에 NULL) — 기존과 동일, 유출 0.
- 라벨은 shipping 이름과 달라도 허용(≤40자). 단 공개 표기는 §20.4 규칙을 따른다.

### 20.3 수집·저장

- 훅 stdin(JSON)의 `cwd` 를 `projectDirs` 에 **최장 접두사 매칭**(경로 경계 기준)
  → 매칭되면 payload 에 `project: <라벨>` 추가. 하위 폴더에서 쳐도 상위 링크에 귀속.
- `events` 에 `project TEXT` 컬럼 추가(0012). NULL = 미지정.
- **`daily_stats` 는 건드리지 않는다** — 상세 페이지는 이미 원시 `events` 재집계(§상세 TZ 모델)이므로
  일별 분해가 공짜로 나온다. 쓰기 행 증가 0(§13 write-diet 유지). 리더보드도 무관.
- 서버 검증: 문자열, trim 후 1~40자, 제어문자 불가 — 아니면 NULL 취급.

### 20.4 공개 규칙 — shipping 에 있는 이름만, 나머지는 "기타"

- 공개 응답(`/user`·`/user/hours`)의 일별/시간별 `projects` 분해에서
  **shipping(users.projects)에 있는 이름과 일치(대소문자 무시)하는 라벨만 실명**으로 낸다.
  캐노니컬 표기는 shipping 쪽 이름을 따른다.
- 그 외(비매칭 라벨 + 미지정 NULL)는 전부 키 `""` 하나로 합산 — 웹이 "기타"로 표기.
- **본인 예외 없음**(2026-08-26 변경): 로그인해 자기 상세를 봐도 비매칭 라벨은 "기타"다.
  자동 집계(§20.7)를 켜면 디렉토리 이름이 차트 범례에 그대로 깔리는데, 화면 공유·스크린샷에
  회사 레포 이름이 새는 경로였다. shipping 에 등록한 이름 = 보여줄 작정인 이름, 그 외는 전부 "기타".
  (세션 판별(`isOwner`)은 잠수함 익명화와 응답의 shipping 목록에만 남는다.)
- shipping 에서 프로젝트를 지우면 그 라벨은 즉시 "기타"로 강등된다(과거 이벤트 포함) — 별도 마이그레이션 불필요.

### 20.5 웹 표기

- 상세 차트는 **최근 30일 일별 하나**로 고정(2026-08-26). 시간별 "day" 뷰와 30d/day 토글은 제거했다 —
  하루짜리 시간 분포는 남에게 볼 이유가 적고, 필터가 늘수록 첫 화면이 무거워진다.
  백엔드 `/user/hours` 는 공개 API 로 남는다(에이전트용, §24).
- 스택 기준 토글: **에이전트 ↔ 프로젝트**. 프로젝트 데이터가 하나도 없으면 토글·범례를 숨긴다.
- 프로젝트 색: shipping 순서대로 고정 팔레트 5색 + 기타(회색). 범례·툴팁에 라벨 표기.

### 20.6 남은 것 / 비범위

- ⬜ codex·opencode·pi 어댑터의 stdin 에는 `cwd` 가 없을 수 있음 — 없으면 미지정(NULL)으로 동작.
  어댑터별 cwd 전달은 추후.
- ⬜ OG 카드에 프로젝트 분포 반영은 비범위.
- ⬜ 리더보드 행에 프로젝트별 수치는 비범위(대표 프로젝트 칩은 기존 §7.3 유지).

### 20.7 확장: 디렉토리 자동 집계 · 잠수함 모드 · 단독 차트 (2026-07-31)

시안: `mockups/project-stealth.html` (본인/공개 뷰 토글로 아래 규칙 전부 시연).

**디렉토리 자동 집계 — `/ocw project auto on|off` (옵트인, 기본 off)**

- 링크 안 된 폴더의 프롬프트도 **폴더 이름만** 라벨로 전송한다(`config.projectAuto`).
  §20.2 원칙 유지: 전체 경로는 어떤 경우에도 서버로 가지 않는다.
- 그룹핑 키는 **git 저장소 루트**의 폴더 이름(`autoProjectLabel`) — 하위 폴더에서 쳐도
  한 프로젝트로 묶인다. git 밖이면 cwd 폴더 이름, 40자 초과는 자름.
- 명시 링크(`projectDirs`)가 항상 우선. 서버·공개 규칙은 그대로다 —
  자동 라벨은 비 shipping 라벨이므로 본인이 보든 남이 보든 전부 "기타"로 합산된다(§20.4).

**잠수함 모드 — `/ocw project submarine <번호|이름>` (토글, `projects[].sub`)**

- shipping 에 등록하되 **공개 지면에는 이름을 숨긴다**. 공개 응답(`publicProjects`)에서
  `{name: "secret #n", secret: true}` 로 익명화 — desc·url·main 제거, **개수와 활동량만** 노출.
- `n` 은 목록 순서상 잠수함 중 몇 번째(1-base). 여러 척이면 secret #1·#2… 로 구분된다.
- 상세 집계 키도 동일 규칙(`shipDisplayMap`): 잠수함 라벨 이벤트는 공개엔 "secret #n",
  본인에겐 실명. 차트 색은 프로젝트 목록 순서 그대로라 본인/공개 뷰의 색이 일치한다.
- 리더보드 대표 칩(§7.3, `pickMainProject`)은 잠수함을 후보에서 제외 — main 이어도 안 낸다.
- 웹 표기: 공개 = 점선 카드 "🤿 secret #n" + 고정 티저 문구, 링크·설명 없음.
  본인 = 실명 + 🤿 잠수함 배지 + "공개 페이지에는 secret #n" 힌트. 편집 폼에도 🤿 체크박스
  (저장 시 sub 보존 — 없으면 웹 저장이 CLI 설정을 지운다).

**shipping 한도 5 → 10** (`MAX_PROJECTS`, 서버·CLI·웹 3곳 동일). 차트 고정 팔레트도
5색 → 10색(`PJ_COLORS`, 앞 5색은 기존 유지 — 배포된 화면과 색 호환).

**shipping 카드 클릭 → 단독 차트** (웹 전용, `uPjSel`)

- 카드를 클릭하면 30일·하루 차트가 **그 프로젝트만, 자체 최대값 기준으로** 다시 그려진다
  (스택에 묻힌 작은 프로젝트의 활동 패턴이 보이게). 스탯 타일 4칸도 그 프로젝트 값으로 전환.
- 차트 위 표시줄(이름 + "이 프로젝트만 표시 중" + ✕ 해제), 범례는 선택 외 항목 흐림.
- 다시 클릭·✕·에이전트 스택 전환·다른 유저 이동 시 해제. 퍼센트(점유율) 표기는 넣지 않는다(의도).
- 공개 뷰의 secret 카드도 클릭 가능 — 비밀 프로젝트에 쏟는 활동 패턴까지는 보인다(티저).

배포 노트: DB 마이그레이션 없음(`users.projects` JSON 안에 `sub` 만 추가).
npm 패키지(open-code-war)는 track.mjs·config.mjs 변경 포함 — 수동 재발행 + 버전 bump 필요.

---

## 21. 리포지셔닝 — 간판을 "전쟁"에서 "기록"으로 (2026-08-06)

### 21.1 문제

첫 화면 간판이 "누가 제일 많이 입력했나를 겨루는 리더보드 게임"이었는데, 경쟁은 설치 동기로 가장 약한 축이다.
리더보드는 중위권 경쟁자들만의 게임이고(§19.10에서 확인: 1위는 브리핑조차 거의 안 뜬다), 신규 유저는 1위와의
거리가 아득해 감정적으로 붙을 데가 없다. 반면 실제 가치(§19 브리핑, §20 프로젝트 추적, §16 계급, §17 스트릭)는
간판에 안 걸려 있었다.

### 21.2 결정 — 메시지 위계 3겹

1. **거울** (설치할 이유) — "에이전트가 코드를 쓰는 시대, 내 노력은 어디에 남나". 커밋 잔디가 못 담는 매일을
   기록. 혼자여도 첫날부터 유용. → 랜딩 히어로 · README 첫 줄 · og:description 등 첫인상 전부.
2. **명함** (계속 쓸 이유 + 퍼지는 이유) — 계급·스트릭·프로필·공유 카드. "에이전트 시대의 잔디밭" 포지셔닝. → 프로필 · OG 카드 · 브리핑.
3. **전쟁** (소수가 열광할 이유) — 리더보드·국가전·퍼레이드. 간판에서 내리되 제품 안에서는 그대로. 이름이
   Open Code War인 이유는 여기 남는다. → 보드 탭 이하, 히어로 아래.

리브랜딩이 아니다: 이름·전쟁 세계관·픽셀 병정·퍼레이드·리더보드 전부 유지. "기록"이 문이고 "전쟁"이 방이다.

### 21.3 1차 반영 (이 커밋)

- **웹 히어로** — 전쟁터 6인 교전 애니메이션 → **잔디밭 + 타건 병정**: 잔디 히트맵(30×4, --grass-0..4 토큰)이
  땅이 되고, 그 위에 기존 typer 스프라이트 병정 + chartflag 피크 깃발. 병정이 "지금도 기록 중"을 연기한다.
- **카피** — slogan/tagline(en·ko), head 메타(title·description·og·twitter·JSON-LD) 전부 기록 프레임으로.
- **설치 한 줄 상주** — 히어로에 마켓플레이스 명령 + 복사 버튼(.hero-install). 랜딩의 일은 구경이 아니라 설치.
- **README(ko·en)** — 첫 줄 교체 + "🪞 설치하면 보이는 것" 섹션 신설(브리핑·계급·스트릭·프로젝트·명함·보드).

### 21.4 남은 것

- 잔디를 실데이터로: 비로그인은 표시용 결정적 패턴(연출, 구 전쟁터와 같은 지위) — 로그인 유저에겐 본인 90일
  히트맵 + 병정 군복색=주력 에이전트 + 깃발=최고 기록일. 90일 일별 API 필요.
- 히어로 상태줄에 내 스트릭·내 계급 칩(로그인 시).
- og.png 메인 이미지도 기록 프레임으로 리뉴얼(교체 시 ?v=3 — 3곳 동시, §OG Cache Busting).

---

## 22. 교전 (Battle) — 최대 10명 개인전 (2026-08-06 설계)

### 22.1 왜 — §21 사다리의 4번(무리 단위 도입)

- 글로벌 보드는 모르는 사람과의 경쟁이라 감정이 안 실린다. 경쟁이 뜨거워지는 단위는 "아는 사람들"이다.
- **초대 링크가 곧 성장 루프** — 미설치자가 링크를 열면 "설치하고 참전" 랜딩. 설치의 단위를 개인 → 무리로 바꾼다.
- §19.10 공백(1위는 브리핑에 알릴 게 없다)을 메운다 — 교전 중엔 1위에게도 "2위가 12 차이로 추격 중"이라는 뉴스가 항상 있다.
- 결과 카드가 §21 사다리 3번(자랑거리)의 첫 구현이 된다 — 주간 Wrapped 는 이 렌더러의 변형으로 나중에.

### 22.2 규칙 (2026-08-06 확정)

- **개인전만, 최대 10명.** 팀전은 v1 비범위. 10명 = 브리핑 한 줄에 담기고 전원이 서로를 아는 밀도.
- **기간: 방장이 생성 시 지정, 최소 24시간 ~ 최대 7일.** 생성 즉시 시작, `ends_at = created_at + duration`.
  - 하한 24h: 시간대 공정성 — 전원이 자기 작업 시간대를 한 바퀴 돈다.
  - 상한 7d: 경쟁 긴장의 수명 + 리매치 리듬.
- **집계 창은 전원 동일** — 점수는 항상 `starts_at ~ ends_at` 사이 events. 참가 시점은 보드 등재 여부만 결정한다.
  늦게 조인해도 창 시작 이후 프롬프트가 소급 집계 → 늦참 불이익 없음, 구현도 단순.
- 지표: `prompts` 기본, 방장이 `chars` 선택 가능 (제안).
- 상금 없음 (§1 비목표 유지). 어뷰징: 아는 사이 전제 + 기존 /track rate-limit.

### 22.3 플로우 (제안)

- 진입점은 플러그인(§14.2 원칙): `/ocw battle new <이름> <기간>` (예: `3d`, `48h`) → 초대 코드 + 링크 반환.
- 참가: `/ocw battle join <코드>` 또는 웹 링크 `/battle/<코드>`.
- 진행 중: 웹 `/battle/<코드>` 페이지에서 순위 (기존 5분 스냅샷 리듬), 세션 브리핑이 중계석.
- 종료: cron 이 `status='ended'` 처리 + 결과 스냅샷 KV → **결과 카드** (전원 순위 + 픽셀 병정 시상대).
- 미설치자가 초대 링크를 열면: 교전 정보 + 코드 프리필된 설치 안내 (성장 루프의 핵심 화면).

### 22.4 데이터 (제안)

- `battles`: id, code(초대 코드, unique), name, owner_user_id, metric, created_at, ends_at, status
- `battle_members`: battle_id, user_id, joined_at (복합 PK)
- 집계는 기존 `events` 재사용 (멤버 ≤10 × 창 ≤7일 — 규모 작아 실시간 계산 부담 없음).

### 22.5 브리핑 통합 (제안)

§19.5 "우선순위 1개만" 원칙 유지, 교전 항목을 우선순위에 삽입:
스트릭 위기 > **교전 뉴스(순위 변동·종료 임박·격차)** > 계급 임박 > 글로벌 경쟁자.
동시 참가 교전이 여럿이면 종료가 가장 임박한 것 하나만.

### 22.6 비범위 / 남은 결정

- 비범위(v1): 팀전, 리매치 버튼, 실시간 푸시, 상금.
- 남은 결정: 결과 카드(픽셀 병정 시상대) 레이아웃, 종료 후 결과 고정 스냅샷 여부, 순위 조회 KV 캐시(유저 늘면).

### 22.7 구현 (2026-08-06, 1차 완료)

- **확정된 세부** — 이름은 "교전"(en: battle), 초대 코드는 6자(혼동 문자 0/o/1/l/i 제외 소문자+숫자,
  `/^[23456789abcdefghjkmnpqrstuvwxyz]{6}$/`), 동시 참가 상한 없음(브리핑은 종료 임박 교전 1개만).
- **백엔드** — `0013_battles.sql`(battles·battle_members, status 컬럼 없음 — ends_at 파생),
  `src/battle.ts`: POST /battle/new·join·leave, GET /battle?code=[&userId=]·/battle/mine.
  순위는 events 실시간 집계(멤버 ≤10 × 창 ≤7일, idx_events_user_time). 늦참 소급 집계(§22.2).
  ensureUser 가 public_id 까지 발급 — 교전을 먼저 만든(track 0회) 유저도 프로필 라우팅이 된다.
  응답에서 user_id 는 publicStanding() 으로 항상 제거, me 매칭은 내부 user_id 로.
- **브리핑** — /briefing 응답에 `battle` 필드(BattleBrief). 클라이언트 우선순위(§19.5 확장):
  닉네임 > 스트릭 위기 > **교전** > 계급 임박 > 순위 변동 > 경쟁자 격차.
  1위는 "방어 중·2위와 N 차이", 추격자는 "위와 N 차이", 혼자면 "대기 중 — 초대" (성장 루프).
  종료 ≤24h 는 별도 key(battle-end) — 순위 불변이어도 마지막 스퍼트 알림은 한 번 뜬다.
- **CLI** — `/ocw battle new <이름> <기간>`(3d·48h·72 형식) | join | status [코드] | leave.
  기간 검증은 클라·서버 이중(24h~168h). npm 어댑터(OpenCode·pi)는 track/brief 만 쓰므로
  battle 명령은 Claude Code·Codex 전용, 브리핑 교전 줄은 4개 에이전트 공통(lib/briefing.mjs).
- **웹** — `/b/<code>` (Worker 가 SPA 셸 서빙, index.ts 라우트) → battleView: 순위판(1분 갱신)
  + 참전 안내 박스(join 명령 + 미설치자용 설치 명령, 소급 집계 안내). 종료 시 안내 숨김.
- **결과 화면 1차 (2026-08-07)** — ① `/b/<code>` OG 메타 재작성(handleBattlePage):
  진행 중엔 "N/10 fighters · D-x · join with code", 종료 후엔 "Victory: <우승자>" — 카톡·슬랙
  미리보기가 초대/자랑 루프의 첫 화면. 이미지는 공통 og.png 유지. ② 종료된 교전의 battleView 에
  **픽셀 병정 시상대**(2-1-3 배치, 1위 기수 flag + 2·3위 march2, RANK_ARMY 군복색).
  공유용 **이미지** 카드는 여전히 비범위 — 렌더 서비스 템플릿 추가가 필요(§22.6).
- **npm 0.2.0** — OpenCode·pi 브리핑에 교전 줄 반영분. 발행은 npm 로그인 필요(수동).
- **npm 0.2.1 (2026-10-26)** — OpenCode 2 플러그인 API 대응. V2 는 V1 플러그인 함수를 실행하지 않아
  `failed to load plugin … must export a default definition with an id and … setup` 으로 조용히
  집계가 멈춰 있었다(2026-10-15 경부터). 어댑터가 `default { id, setup }`(V2, `session.hook("prompt")`)와
  `OpenCodeWar`(V1, `chat.message`)를 함께 내보내 양쪽을 지원한다. 세션 작업 디렉토리를 함께 보내
  프로젝트 귀속(§20)이 opencode 에서도 동작한다. V2 서버 플러그인에는 TUI 토스트 API 가 없어
  opencode 브리핑 표시는 제외(prefetch 는 유지).

---

## 23. 토큰·비용 통계 — "오늘 얼마치, 어느 프로젝트에 얼마치" (ccusage 연동, 2026-08-13 설계)

### 23.1 왜 / 목표

프롬프트 수·글자 수(§4.3)는 "얼마나 자주 치나"는 보여주지만 "얼마나 태웠나"는 못 보여준다.
로컬 에이전트 로그에서 **토큰 사용량과 API 환산 비용**을 집계해 두 지표를 추가한다:

- **오늘 얼마치** — 프로필·리더보드에 일별 환산 비용(예: "오늘 $23 태움").
- **프로젝트별 얼마치** — shipping 프로젝트 카드에 누적 환산 비용 배지(예: "💸 $1,234").
  §20(프로젝트 귀속)·§21(기록 지면)·명함첩 방향의 연장 — "이 프로젝트에 AI를 이만큼 부었다"는
  프롬프트 수보다 강한 증거다.

기존 축과는 **완전 분리**: 스트릭(§17)·계급(§16)·교전(§22)은 그대로 prompts/chars 기반.
토큰·비용은 표시·자랑용 축으로 시작하고, 리더보드 정렬 축 승격은 별도 결정(§23.8).

### 23.2 데이터 소스 — 직접 파싱하지 않고 ccusage 를 호출한다

훅으로는 토큰을 못 잡는다(UserPromptSubmit stdin 에 usage 없음). 로컬 JSONL
(`~/.claude/projects/**/*.jsonl` 등)을 읽어야 하는데, 직접 파싱 대신
**[ccusage](https://github.com/ryoppippi/ccusage)** (MIT, Rust 재작성, 2026-08 기준 v20)를
자식 프로세스로 호출해 `--json` 결과만 쓴다.

| 직접 파싱하면 떠안는 것 | ccusage 가 이미 해결한 것 |
|---|---|
| 중복 제거 — message.id+requestId 해시, 사이드체인이 부모 메시지를 새 requestId 로 재기록하는 함정 | 어댑터에 구현 + 테스트 완비 |
| 단가표 유지보수 — 모델별 input/output/캐시 5m·1h(×2)/200K 초과 티어 | LiteLLM 단가 임베드(`--offline`) + 자동 갱신 |
| 로그 스키마 추적 — Claude Code 버전마다 필드 변동 | 활발한 유지보수(스타 다수, 어댑터 18개) |
| 에이전트별 로그 포맷 — codex/opencode/pi 제각각 | 4개 전부 어댑터 존재 (`ccusage codex daily` 등) |

- 호출 형태: `npx -y ccusage@<고정버전> daily --json --offline --timezone UTC [--since YYYYMMDD]`
  + 에이전트 서브커맨드(codex·opencode·pi). **버전은 상수로 고정**(스키마 드리프트 방어),
  파싱은 방어적으로(모르는 필드 무시, 필수 필드 없으면 그 행 스킵).
- 첫 실행 시 npx 가 플랫폼 바이너리(수 MB)를 받는다 → 옵트인·detached 라 사용자 체감 0(§23.4).

### 23.3 원칙 — §4.3·§20 의 연장

1. **옵트인** — 기본 off. `/ocw tokens on` 으로만 켠다. 플러그인 기본 설치는 계속 zero-dep.
2. **숫자만 전송** — 토큰 수·환산 비용(정수)만. 프롬프트 내용은 물론, 모델명 상세 분해도
   v1 은 안 보낸다(에이전트 4종 구분이면 충분).
3. **경로 유출 0** — ⚠️ ccusage 의 project 필드는 **경로 슬러그**(`-Users-dohan-Desktop-…`)다.
   그대로 보내면 §20.2 위반. 프로젝트별 수치는 로컬에서 `projectDirs` 경로 → 슬러그를 계산해
   매칭한 뒤 **유저가 정한 라벨만** 실어 보낸다(§23.6). 비링크 프로젝트는 전체 합계에만 녹는다.
4. **Fail-open** — ccusage 미설치/실행 실패/타임아웃이어도 아무것도 막지 않는다. 조용히 스킵.
5. **신뢰 모델 불변** — 자기신고 숫자라는 점은 prompts/chars 와 동일(§4.4). 새로 나빠지는 것 없음.

### 23.4 수집 플로우 (제안)

```
SessionEnd 훅 ──(detached 자식, 즉시 종료)──▶ sync-tokens.mjs
  1. cfg.tokens !== true 면 종료
  2. ~/.open-code-war/last-token-sync 확인 — 6h 이내면 종료(스로틀)
  3. npx -y ccusage@<pin> daily --json --offline --timezone UTC --since <D-3>
     (+ codex/opencode/pi 서브커맨드 순차 — 어제·오늘분이 갱신 대상, D-3 은 지각 로그 보정)
  4. 결과를 일자·에이전트(·링크된 프로젝트)로 접어 POST /track/tokens (upsert, §23.5)
  5. last-token-sync 갱신
```

- SessionEnd 를 쓰는 이유: 프롬프트 경로(§4.3 track.mjs)에 절대 지연을 얹지 않기 위해.
  세션이 안 끝나는 장시간 사용자는 스로틀 파일 기준으로 SessionStart 에서도 보조 트리거. ⬜ 확정 필요.
- `/ocw tokens on|off|status` — on 시 1회 소급 동기화(과거 90일 제안, ⬜ 기간 확정)를 안내 후 실행.
  소급이 이 기능의 킬러 — **켜는 순간 과거 사용액이 다 잡힌다**(훅 방식은 불가능했던 것).

### 23.5 데이터 모델 — 이벤트가 아니라 스냅샷 upsert

ccusage 출력은 "이 기계의 일별 누적 합"이다. 증분 이벤트(§5 events)와 달리 **재전송이 항상
같은 값을 덮어쓰는 멱등 upsert** 로 설계한다. 멀티 디바이스 이중 집계를 막기 위해
기기별 랜덤 UUID `deviceId` 를 config.json 에 발급(경로·호스트명 등 식별 정보 아님).

```sql
-- 0014 (제안)
CREATE TABLE daily_token_stats (
  user_id    TEXT NOT NULL,
  device_id  TEXT NOT NULL,             -- 기기별 랜덤 UUID (멀티 디바이스 = 행 분리 후 SUM)
  day        TEXT NOT NULL,             -- 'YYYY-MM-DD' (UTC 고정, §23.7 타임존 참고)
  agent      TEXT NOT NULL,             -- 'claude-code' | 'codex' | 'opencode' | 'pi'
  project    TEXT NOT NULL DEFAULT '',  -- '' = 에이전트 전체 합. 라벨 행은 그중 부분집합(겹침 허용)
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  cache_create   INTEGER NOT NULL DEFAULT 0,
  cache_read     INTEGER NOT NULL DEFAULT 0,
  cost_micro     INTEGER NOT NULL DEFAULT 0,  -- USD ×1e6 정수 (부동소수 저장 회피)
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, device_id, day, agent, project)
);
```

- 집계 규칙: 전체 합은 `project=''` 행만 SUM(라벨 행과 절대 섞지 않는다 — 이중 집계 방지).
  프로젝트 배지는 라벨 행만 SUM.
- 쓰기 비용(§13): 유저·기기당 하루 ≤ 4 에이전트 × (1 + 링크 프로젝트 수) 행의 upsert 를
  6h 스로틀로 — 프롬프트당 쓰기인 `/track` 보다 훨씬 싸다. 소급 90일도 1회성 ≤ 수백 행.
- `POST /track/tokens` (제안): `{ userId, deviceId, days: [{ day, agent, project?, tokens…, costMicro }] }`
  — 서버 검증은 §20.3 준용(라벨 1~40자 등) + day 는 최근 N일로 제한(과거 조작 창 축소, ⬜ N 확정).

### 23.6 프로젝트별 비용 — §20 projectDirs 를 슬러그로 잇는다

- claude-code 로그는 프로젝트 디렉토리 슬러그(경로의 `/` → `-`) 폴더로 나뉜다. 동기화 스크립트가
  로컬 `projectDirs` 의 각 절대경로를 같은 규칙으로 슬러그화 → ccusage 프로젝트별 결과와 매칭
  → 매칭된 것만 `project: <라벨>` 행으로 전송. **매핑 계산은 전부 로컬**, 서버는 라벨만 안다.
- 공개 규칙은 §20.4 그대로: shipping 이름과 일치하는 라벨만 실명, 잠수함(§20.7)은 "secret #n",
  나머지는 공개 안 함(비용은 "기타" 합산도 하지 않는다 — 금액은 더 민감하므로 실명 매칭만).
- ⬜ 커버리지: 프로젝트별은 **claude-code 로그부터**. codex/opencode/pi 는 로그의 cwd/프로젝트
  구분 방식을 어댑터별로 확인 후 단계 지원(§20.6 과 같은 상황). 일별 전체 합은 4종 모두 v1.

### 23.7 표기 — "API 환산" 워딩과 UTC 한계

- 구독(Max/Pro) 유저에게 이 금액은 실지출이 아니다. 반드시 **"API 환산 $X"** 로 표기 —
  "구독으로 이만큼 뽑았다"는 자랑 프레임으로 살린다(§21 기록 지면 톤과 일치).
- 노출처(제안): 프로필 스탯 타일(오늘/30일 환산 $), shipping 카드 💸 배지(누적),
  브리핑(§19) 한 줄("어제 $N 태움") — 우선순위 최하위. OG 카드는 비범위.
- **타임존은 UTC 고정.** §타임존 모델(리더보드 UTC / 상세 로컬 TZ 재집계)과 달리 토큰 통계는
  일별 스냅샷이라 로컬 TZ 재집계가 **불가능**하다. 상세 페이지에서도 UTC 일자 그대로 표기하고
  각주로 명시. (원시 이벤트가 아니므로 tz.ts 경로에 태우면 안 된다.)
- ⬜ 금액 공개 범위: 전체 공개가 기본이냐, `/ocw tokens public on|off` 로 프로필 노출을
  따로 접을 수 있게 하느냐 — 미확정. 금액은 chars 보다 민감하다는 점만 합의.

### 23.8 비범위 / 남은 결정

- ⬜ 리더보드 정렬 축("오늘 태운 $ Top") 승격 여부 — 재미는 있으나 §21 리포지셔닝(전쟁→기록)과
  충돌할 수 있음. v1 은 표시 전용.
- ⬜ 모델별 분해(Opus/Sonnet 비율) 전송 — v1 제외(전송 스키마 단순 유지).
- ⬜ SessionEnd 없는 어댑터(OpenCode·pi npm 패키지)의 동기화 트리거.
- ⬜ ccusage 고정 버전 갱신 주기(수동 bump 원칙 제안 — npm 패키지 재발행과 같은 리듬).
- 비범위: 실시간 비용 표시(blocks --live 류), 5h 빌링 블록 개념, 조직/팀 합산.

---

## 24. 에이전트·크롤러 표면 — 404 · 마크다운 협상 · llms.txt (2026-08-23 구현)

AI 에이전트가 사이트를 "읽고 복구"할 수 있게 하는 얇은 층. 전부 정적 문자열(`backend/src/agents.ts`)이라 D1·KV 를 건드리지 않는다. 계기: Is Agentic 점검 73/100(404 부분·마크다운 협상 실패·개발자 문서 미발견·Organization 스키마 없음·About/Contact 없음).

### 24.1 결정
- **404 는 진짜 404.** 없는 경로는 `text/markdown` 본문(사이트맵 링크 + `/u/`·`/b/` 안내). `Accept: application/json` 을 명시한 클라이언트(플러그인·API 소비자)만 기존 `{error:'not_found'}` JSON 유지 — 플러그인 계약 불변.
- **마크다운 협상(acceptmarkdown.com)**: `/`·`/about`·`/contact`·`/privacy` 에 `Accept: text/markdown` 이 `text/html` 보다 q 가 같거나 높으면 마크다운. 와일드카드(`*/*`)만으론 전환 안 함(브라우저 기본 Accept 보호). HTML·MD 양쪽 모두 `Vary: Accept, Accept-Encoding` — CDN 변종 오염 방지.
- **문서 경로**: `/llms.txt`(llmstxt.org: H1 → 인용 요약 → "When to use" → Docs 링크) · `/llms-full.txt` · `/docs/api`(마크다운) · `/openapi.json`(3.1, 공개 읽기 엔드포인트만). robots.txt 에 Allow, sitemap.xml 에 등재.
- **신뢰 페이지**: `web/about.html`·`web/contact.html` — privacy.html 템플릿(2단 레일·EN/KO·국가 주입). `wrangler.jsonc assets.run_worker_first` 에 추가(Worker 가 먼저 받아야 협상·국가 주입이 된다). 연락처는 Cloudflare Email Routing 에 실제로 있는 `contact@`·`privacy@` 만 쓴다 — 없는 주소 게시 금지.
- **Organization JSON-LD**: index·about·contact 세 곳 동일(`@id: https://opencodewar.dev/#org`, contactPoint 2개, address 는 Seoul/KR 까지만). 바꿀 땐 세 곳 같이.
- **홈 no-JS 본문**: 보드 뷰의 legend `span` → `h2.legend`(CSS 로 font/margin 리셋, 시각 동일) + 하단 "what is this" 박스(소개 2문단 + about/contact/privacy/API/llms 링크). 크롤러가 원문 HTML 에서 H1→H2 구조와 500자↑ 본문을 본다.

### 24.2 검증
`curl -s -o /dev/null -w "%{http_code}" https://opencodewar.dev/no-such` → 404 · `curl -H "Accept: text/markdown" -I https://opencodewar.dev/` → `content-type: text/markdown`, `vary: Accept`. 테스트: `backend/test/agents.test.ts`(협상·404·llms 형식·OpenAPI 경로 일치·라우터 통합).

### 24.3 남은 것(제품 결정 필요)
- 우편주소(도로명) — 운영자가 공개할지 결정. 현재 PostalAddress 는 도시·국가까지.
- 전화번호 — 없음(정책상). ContactPoint 는 이메일만.

---

## 25. 참전 기록 (Live activity) — 유일하게 움직이는 지면 (2026-08-26)

리더보드를 실시간으로 흔들지 **않는다**. 보드는 5분 스냅샷이고, 화면 숫자를 낙관적으로 올려두면
새로고침할 때 숫자가 뒤로 가는 일이 생긴다. **보드 = 5분마다 정합이 맞는 판**,
**참전 기록 = 60초마다 갱신되는 지면**으로 역할을 갈랐다. 시안: `mockups/leaderboard-live.html`.

### 25.1 API — `GET /activity`

- `events` 는 **유저 × 에이전트 × 1분** 버킷이다. 프롬프트 1건 = `events` 1행이라 그대로 흘리면
  같은 사람이 같은 초에 여러 줄로 뜬다. 1분 묶음이면 한 줄이 "그 1분에 N개 쳤다"가 되어
  60초 폴링과 결이 맞는다. 항목: `{ at, nickname, registered, public_id, agent, country, prompts, chars }`.
  `chars` 는 그 버킷의 `SUM(events.chars)` — 웹은 `+3 · 1,204자` 로 건수 옆에 흐리게 붙인다.
  `+1` 만 있으면 "1글자" 로 읽힐 수 있고, 규칙 01(문자수도 센다)이 움직이는 지면에서는 보이지 않았다(2026-08-27).
- **엣지 캐시 60초**(`caches.default`) — 방문자가 몇 명이든 D1 은 분당 1회. 조회 범위는 최근 24시간
  (인덱스 스캔 상한), 최대 50건.
- 내용은 원래 수집하지 않으므로(§9) 실을 것도 없다. `user_id` 는 비밀키라 담지 않는다
  (라우팅은 닉네임/`public_id`).

### 25.2 웹

- `setInterval(1s)` 카운트다운 + 60초마다 폴링. `document.hidden` 이면 건너뛴다 —
  안 보는 탭을 위해 D1 을 깨울 이유가 없다.
- **묶음으로 도착한다**: 한 번의 응답에 0건·1건·여러 건. 그래서 갱신 경계에
  `— 16:42 갱신 · 3건 —` 구분선을 남기고, 줄은 120ms 간격으로 쌓아 읽히게 한다.
- **0건인 갱신이 정상이다**. 참가자가 적으면 조용한 1분은 흔하다 — 그땐 "새 기록 없음" 과
  마지막 기록이 몇 분 전인지만 바뀌고 live 점이 회색으로 죽는다.
- 첫 로드에서 이벤트가 하나도 없으면 **박스 자체를 숨긴다**(빈 티커는 조용한 게 아니라 죽은 걸로 읽힌다).
- **스냅샷 주기를 60초로 당기지 않는다** — KV 쓰기가 하루 1,440회가 되어 무료 한도(1,000/일)를 넘는다.
  지금 5분(288회/일)이 그 한도에 맞춘 값이다(§13). 가벼운 `/activity` 가 유일하게 싼 길이다.

---

## 26. shipping 파비콘 — `GET /icon/<host>.png` (2026-08-26)

보드의 main shipping 옆에 그 서비스의 파비콘을 띄운다. 아이콘 하나로 줄이 "제품 목록"처럼 읽힌다.

- **제3자 파비콘 API 를 쓰지 않는다.** `google.com/s2/favicons?domain=…` 는 한 줄이면 되지만
  방문자 브라우저가 제3자를 직접 때린다 — 누가 이 보드를 보고 있는지가 그쪽에 남는다.
  "내용은 수집하지 않는다"를 1번 규칙으로 파는 서비스가 할 일이 아니다.
- **우리가 한 번 받아 KV 에 굽는다**(`icon:v1:<host>`, TTL 30일). 실패는 하루만 기억(TTL 1일) —
  상대가 고치면 다음 날 다시 시도한다.
- **`/favicon.ico` 한 방으로는 안 된다**(실측): 등록된 두 프로젝트 모두 404 였다 —
  opencodewar.dev 는 `/favicon.svg`, gaemilab.com 은 `/icon.png`. 그래서 HTML 의
  `<link rel="icon">` 을 HTMLRewriter 로 읽고(엣지 스트리밍이라 싸다), 없으면 `/favicon.ico` 폴백.
- **남용 방지**: 요청 호스트가 실제로 누군가의 `users.projects` 에 등록된 도메인일 때만 받아온다
  (KV 미스일 때만 검사). 아니면 404 — 임의 이미지 프록시로 쓰이지 않게.
- 한도: 원본 ≤100KB · 타임아웃 3초 · 이미지 content-type 만 · 후보 4개까지.
- **폴백은 모노그램**: 404 면 웹이 첫 글자 타일(이름 해시 색)로 바꿔 그린다. `<img onerror>` 를
  렌더 후 JS 로 걸어(인라인 핸들러 없이) 줄이 무너지지 않게 한다.
- URL 은 `.png` 로 고정하지만 **응답 content-type 은 원본 그대로**(svg·ico 등). 확장자는 캐시 키
  모양일 뿐 포맷 약속이 아니다 — `<img>` 는 content-type 을 따른다.

---

## 27. 막사 (Space) — 남의 막사에 놀러가기 (2026-11-04 설계)

> 상태: **구현 중 — §27.15~ 참고** (feat/space 브랜치, 미배포). 이름 "막사"(en: barracks)는 §16 병정 세계관에 맞춘 가칭.

### 27.1 왜

- 지금 OCW 의 모든 지면은 **숫자**다(보드·교전·브리핑). 사람이 보이지 않는다.
- 막사는 **"그 숫자를 만든 사람이 지금 뭘 하고 있나"를 보여주는 첫 공간**이다.
  주인이 Claude 를 돌리는 중이면 막사 안 주인 병정이 타이핑하고 있다(§27.4).
- 랜덤 채팅방이 아니라 **유저 1인 = 막사 1개**. 주인이 있으니 운영(강퇴·차단·잠금)을 주인이 한다
  → 공개 채팅방의 운영 부담이 사라진다.
- 성장 루프: 보드에서 1위를 본다 → 그 사람 막사에 놀러간다 → 미설치자는 웹 관전(§27.10) → 설치.
- 대기 시간을 채운다: Claude 가 일하는 동안 할 게 생긴다.

### 27.2 규칙 (2026-11-04 확정)

- **유저당 막사 1개**, 식별자는 `public_id`(migration 0007). 비밀키 `user_id` 는 어디에도 노출하지 않는다.
- **동시 입장 최대 10명 — 주인 포함.** 주인 자리는 항상 예약(방문자는 최대 9명).
  10 = §22 교전과 같은 밀도. 꽉 차면 입장 거부("막사 만원").
- **주인이 없어도 입장 가능.** 주인 부재 시엔 방명록을 남길 수 있다(§27.8).
- **이동은 좌우만.** 동기화 상태가 `x`·방향·상태뿐이라 지연이 티 나지 않는다.
- **채팅**: 막사 안 현재 인원끼리. 말풍선 + 하단 로그.

### 27.3 표면

| 표면 | 이동·채팅 | 그림 |
|---|---|---|
| Claude Code 터미널 (mod) | ✓ | `Raster` 픽셀 격자 |
| Claude Desktop Code 탭 (mod) | ✓ | `Svg` (Raster 는 터미널 전용) |
| 웹 `/s/<public_id>` | 관전만 (v1) | 기존 `spriteSVG()` |
| Codex · OpenCode · pi | — (웹 관전으로 안내) | — |

- mod UI 는 VS Code 채팅 패널·`claude -p`·클라우드 세션에서 **그려지지 않는다**(훅만 돈다).
  `$.session.surfaces()` 로 그릴 수 없는 곳이면 웹 링크 한 줄로 폴백.
- mod 는 Claude Code **v2.1.287+** 필요.

### 27.4 화면 & 조작

**스프라이트는 새로 그리지 않는다.** `web/index.html` 의 `SPRITES`(16×16 문자 격자)를 그대로 쓴다.
같은 원본을 터미널은 `Raster` cells 로, 데스크톱은 `Svg` 로 변환 → 단일 원본 유지(§16.1 원칙).

| 상태 | 스프라이트 | 언제 |
|---|---|---|
| 걷기 | `march1` ↔ `march2` | 이동 중 |
| 작업 중 | `typer1` ↔ `typer2` | 그 유저의 Claude 가 도구 호출·턴 진행 중 |
| 대기 | `aim` | 접속했지만 한가함 |
| 부재(주인만) | 표시 안 함 + "외출 중" 팻말 | 주인이 Claude Code 를 안 켜둠 |

- 군복색 = **주 에이전트**(웹 `.army-*` 와 같은 매핑: claude=잉크, codex 파랑, opencode 주황, pi 보라, 신규 앰버). 이름표: `닉네임 · 계급`.
- **월드 > 화면**: 막사 폭(예: 160px)이 패널 폭보다 넓다. 카메라가 내 병정을 따라간다
  (메이플식 횡스크롤). 10명이 한 화면에 안 겹쳐도 된다.
- 패널 폭은 `e.props.bodyColumns` 기준. 좁은 터미널(<110칸)에선 패널 대신 `AbovePrompt` 밴드에
  텍스트 모드(`dohan⌨  kim·  lee💬`)로 축약.
- **두 모드**(메이플과 같음):
  - 이동 모드: `a`/`d` hotkey 로 이동 (**mod 는 Tab·방향키를 묶을 수 없다** — 문서 확인, 2026-11-04). `Esc` 로 막사 닫기.
  - 채팅 모드: `Enter` → `Input` 포커스 → 전송 후 이동 모드 복귀.
  - 패널이 포커스를 가진 동안엔 Claude 프롬프트에 입력할 수 없다 → 상단에 "Esc: 작업으로 복귀" 상시 표기.
- 말풍선: 머리 위 1줄(최대 ~16자, 넘치면 말줄임) 5초 유지 + 하단 로그(최근 20줄)에 전문.

### 27.5 실시간 전송 — 무엇이 제약인가

**제약 1 — mod 에는 WebSocket API 가 없다.** mods API 의 네트워크는 `$.http.fetch` 뿐이다.
**제약 2 — 무료 플랜 요청 한도.** Workers 무료 10만 요청/일은 `/track`·보드와 **공유**된다.

| 방식 | 비용 감각 | 판단 |
|---|---|---|
| A. `$.http.fetch` 1초 폴링 | 막사 체류 1인·1시간 = 3,600 요청. 하루 30 인·시간이면 한도 소진 | ✗ 무료 플랜에서 불가 |
| B. 사이드카 WebSocket — mod 가 `$.process.spawn` 으로 작은 node 스크립트를 띄우고, 그 프로세스가 WS 연결·stdout 으로 이벤트 전달 | 연결 1회 = 1 요청, 수신 WS 메시지는 20:1 과금, 송신은 무료 | **채택(제안)** |
| C. 적응형 폴링(포커스 1s / 비포커스 5s / 닫으면 중단) | A 의 1/3 수준 | B 실패 시 폴백 |

- B 의 근거: 플러그인은 이미 `node` 로 `track.mjs` 를 돈다(설치자 = node 보유자).
- **확인된 제약 (2026-11-04)**: `$.process.spawn({ argv })` 은 stdout/stderr 를 `{ stream, text }` 청크로 흘려주는 async generator 지만,
  **stdin 은 시작 시 한 번(`input`)만** 넣을 수 있다. → 사이드카는 **수신 전용**(서버 → 클라). 송신(move·say)은
  `$.http.fetch` POST 로 보내거나, mod 가 쓰는 아웃박스 파일을 사이드카가 감시해 WS 로 올리는 방식 중 택일(P1 결정).
- **주의**: 전역 `WebSocket` 은 Node 22+. 현재 engines 는 `>=20` → 사이드카만 22+ 요구하거나
  Node 20 에선 C 로 폴백.
- 이동 메시지는 **변화가 있을 때만**, 최대 5회/초로 스로틀. 수신측은 보간.
- 서버 쪽 비용(Durable Object, §27.6)은 Hibernation 덕에 대기 중 duration 과금 없음.
  DO 안에서 `setInterval` 금지(hibernation 깨짐) — 정리 작업은 alarm 으로.
- 트래픽이 커지면 Workers Paid($5/월) 전환이 가장 단순한 탈출구. 결정은 실측 후.

### 27.6 서버 구조 — 막사 1개 = Durable Object 1개

- `SpaceRoom` DO(SQLite 백엔드), 이름 = 주인 `public_id`. **WebSocket Hibernation API** 사용.
- **D1 쓰기 0.** 접속 상태·채팅·방명록·차단 목록은 전부 DO 내부(SQLite + `ws.serializeAttachment`).
  §13 의 D1 쓰기 예산을 건드리지 않는다. 닉네임·계급 조회만 입장 시 D1 읽기 1회.

```
Worker (opencodewar.dev)
 ├─ POST /space/ticket      { userId } → { ticket } (HMAC, 60초, public_id·닉네임 서명)
 ├─ GET  /space/<pid>       막사 메타(인원·주인 상태·공개 여부) — 웹·브리핑용, 엣지 캐시 10초
 ├─ GET  /space/<pid>/ws?t=  → SpaceRoom DO 로 업그레이드 전달
 └─ GET  /s/<pid>           웹 관전 페이지(SPA 셸, OG 재작성 — §22.7 패턴)

SpaceRoom (DO, SQLite)
  memory : 접속자 { pid, nick, rank, x, dir, state }   ← attachment 로 hibernation 생존
  table  : chat(id, pid, text, at)        링버퍼 최근 100건 · 24h
  table  : guestbook(id, pid, text, at)    주인이 지울 때까지
  table  : bans(pid), meta(visibility)
```

- **`user_id` 를 URL 에 싣지 않는다**(로그에 남음). 티켓 교환으로만.
- 서버가 권위: `x` 클램프, 정원 검사, 채팅 레이트리밋(1건/초, 200자), 닉네임 필터 재사용.

**프로토콜 (JSON, 제안)**

| 방향 | type | 내용 |
|---|---|---|
| C→S | `move` | `{ x, dir }` |
| C→S | `say` | `{ text }` |
| C→S | `status` | `{ state: 'working' \| 'idle' }` — 주인·방문자 공통 |
| C→S | `guest` | `{ text }` — 방명록 |
| C→S | `kick` / `ban` | `{ pid }` — 주인만 |
| S→C | `snapshot` | 입장 시 전체 상태 + 최근 채팅 20 |
| S→C | `delta` | 누가 들어옴/나감/이동/상태 변경 |
| S→C | `said` | `{ pid, text, at }` |
| S→C | `full` · `kicked` · `banned` | 거부·퇴장 사유 |

### 27.7 "작업 중" 상태 — 무엇을 보내고 무엇을 안 보내나

- 주인·방문자의 mod 가 `turn.start` / `tool.call` / `turn.complete` 를 보고 **상태 열거값 하나**만 보낸다:
  `working` | `idle`. 변화가 있을 때만, 디바운스 3초.
- **보내지 않는 것**: 도구 이름, 파일 경로, 명령, 프롬프트, 모델 출력. §9 "내용 미수집"의 연장.
- 주인은 막사에 들어와 있지 않아도 Claude Code 만 켜져 있으면 자기 DO 에 상태를 보낸다
  → 방문자는 "주인이 지금 열일 중"을 본다. (주인 설정으로 끌 수 있게: `/space presence off`)

### 27.8 주인 부재 시

- 입장·이동·채팅 모두 가능. 주인 자리는 "외출 중" 팻말.
- **방명록**: 한 줄(최대 100자), 방문자당 막사별 1일 3건.
- 주인 복귀 시 **세션 브리핑**(§19)에 한 줄: `막사에 3명 다녀감 · 방명록 2`.
  우선순위: 스트릭 위기 > 교전 > **막사 방문** > 계급 임박 > … (§22.5 확장, 제안)

### 27.9 프라이버시 · 안전

- **새 데이터 종류가 생긴다**: 채팅·방명록 = 유저가 *남에게 보이려고* 쓴 글. 프롬프트 내용 미수집 원칙(§1·§9)은
  그대로지만, README "무엇을 수집하나"에 **막사 채팅·방명록**을 명시해야 한다. 보존: 채팅 24h/100건, 방명록은 주인 삭제 시까지.
- **입장에는 닉네임 필수.** 익명 유저는 웹 관전만(`/ocw nick` 안내). 말한 사람이 누군지 보여야 운영이 된다.
- 주인 권한: 강퇴(해당 세션), 차단(영구), 막사 잠금(`open` | `closed`). v1 은 친구 목록 없음.
- 신고: v1 은 차단 + 닉네임 필터만. 신고 큐는 문제 생기면.
- **mod 신뢰**: mod 는 샌드박스 없이 유저 권한으로 돈다. README 에 `claude plugin validate` 출력
  (훅·호출 목록)을 그대로 싣고, 네트워크는 `opencodewar.dev` 로만 나간다는 걸 보여준다.

### 27.10 웹 관전 `/s/<public_id>`

- 같은 DO 에 **관전자 소켓**(티켓 없음, 송신 불가, 정원 비포함, 최대 50)으로 붙는다.
- 미설치자 랜딩 = §22 교전 초대 링크와 같은 역할: "설치하고 놀러가기" + 설치 명령.
- 보드 행·프로필에 "막사 구경" 링크. OG: "dohan 의 막사 · 지금 3명 · 작업 중".

### 27.11 플러그인 통합

- 기존 `plugin/hooks/hooks.json` 에 `"modules": ["./space.mjs"]` 추가. 문서상 같은 파일에 settings hooks(`hooks`)와
  공존 가능 → **새 플러그인 없이 기존 설치자에게 업데이트로 배포**.
- `userId` 는 mod 가 `$.fs.read('~/.open-code-war/config.json')` 으로 기존 설정을 읽는다(§4.4 와 동일 원천).
- 명령(`$.command.register`): `/space`(내 막사) · `/visit <닉네임>` · `/space open|close` · `/space kick|ban <닉네임>` · `/space presence on|off`.
- Codex(`codex-hooks.json`)·npm 어댑터는 영향 없음.

### 27.12 프로토타입에서 먼저 확인할 것 (P0 의 목적)

1. ~~패널 포커스 상태에서 방향키를 받을 수 있나~~ → **불가(문서)**. `a`/`d` hotkey 로 확정. 꾹 눌렀을 때 반복 입력 체감만 확인.
2. `Raster` 셀 비율 — 16×16 스프라이트가 터미널에서 몇 칸 × 몇 줄로 보이나, 10명 월드 폭 결정.
3. `$.process.spawn` 의 stdout 스트리밍으로 사이드카 이벤트를 실시간 수신할 수 있나 (§27.5 B 의 성패).
4. `ui.invalidate` 스로틀(보이는 패널 30회/초) 안에서 걷기 애니메이션 프레임레이트(목표 8fps).
5. Claude Code < 2.1.287 이 `modules` 키가 든 hooks.json 을 받았을 때 기존 settings hooks 가 계속 도는가.
6. 데스크톱 Code 탭에서 `Svg` 렌더 + 키 입력 동작.

### 27.13 마일스톤 (제안)

| 단계 | 내용 | 서버 |
|---|---|---|
| P0 | 로컬 프로토타입: 패널 + Raster 병정 + 좌우 이동 + 가짜 NPC. §27.12 검증 | 없음 |
| P1 | SpaceRoom DO + 티켓 + 사이드카 WS. 입장·이동·채팅·정원·강퇴/차단 | DO |
| P2 | 작업 상태 표시(§27.7) · 주인 부재 · 방명록 · 브리핑 줄 | DO |
| P3 | 웹 관전 `/s/<pid>` · OG · 보드/프로필 링크 | Worker |

### 27.14 비범위 / 남은 결정

- 비범위(v1): 꾸미기·가구, 귓속말, 친구 목록, 상하 이동·점프, 이모트, 신고 큐, 막사 간 이동(포탈).
- 남은 결정: 이름(막사/기지/벙커), 월드 폭, 방명록 보존 기간, Workers Paid 전환 시점, 사이드카 Node 버전 정책.
- §1 비목표 "실시간 대전/멀티플레이(v1)"와의 관계: 막사는 **경쟁이 아닌 소셜 공간**이라 대전 금지와 충돌하지 않는다.
  다만 실시간 인프라(DO)가 처음 들어오므로 §3 아키텍처도 갱신 필요.

### 27.15 P0 구현 (2026-11-04)

- 위치: `mods/space/` — 기존 `plugin/` 과 분리된 독립 플러그인(`ocw-space`). 기존 설치자 영향 없음. 실행: `claude --plugin-dir ./mods/space` → `/space`.
- 서버 통신 없음. 가짜 방문자 3명(NPC)이 걷고·작업하고·가끔 말하고, 내 채팅에 가끔 대답한다.
- 그림: `web/index.html` `SPRITES` 를 그대로 복사 → 터미널은 **반블록(▀▄) Raster**(16px → 16칸 × 8줄, 바닥 포함 9줄),
  데스크톱은 `Svg`(source·alt). 투명 = 터미널 기본 배경, claude 잉크 = 터미널 기본 글자색 → 다크/라이트 양쪽에서 보인다.
- 월드 폭 112칸, 카메라가 나를 따라간다. 이름표·말풍선은 Raster 밖 `Text` 줄(한글 2칸 폭 계산).
- 작업 상태: `turn.start` / `turn.complete` 만 본다. `w` 키는 테스트용 강제 토글.
- `/space-probe`: `node probe/tick.mjs`(1초 × 5줄)를 spawn 해서 청크 도착 간격으로 스트리밍 여부 판정 → §27.12-3.
- 닉네임: `~/.open-code-war/config.json` 의 `nickname` 만 읽는다(`userId` 미사용).
- 검증: `claude plugin validate` 통과, `claude plugin test` 3건 통과(터미널 Raster·데스크톱 Svg 렌더, 이동·채팅 입력) — Claude Code 2.1.318.

### 27.16 P1 구현 — 실제 서버 · 광장 · 웹 (2026-11-04)

**가짜 방문자 제거.** 화면에 보이는 사람은 전부 실제 접속자다(터미널 mod + 웹).

**흐름(게더타운식)**: `/space`(터미널) · `/plaza`(웹)로 열면 **광장**에 선다. 광장에는 *주인이 Claude Code 를 켜 두었거나
누가 들어가 있는* 막사 문이 줄지어 있고(문 위 등불 = 주인 접속, 이름표 `닉 인원⌨`), 문 앞에서 `e` → 그 막사.
막사 왼쪽 끝 문에서 `e` → 광장(방금 나온 문 앞). `/space home`·`/s/<public_id>` 는 막사로 바로.

**서버** (`backend/src/space.ts`, 순수 로직 `space-logic.ts`)
- `SpaceRoom` DO 하나가 광장·막사 둘 다 맡는다(이름 = `plaza` | 주인 `public_id`). WebSocket Hibernation,
  keepalive `ping`→`pong` 은 런타임 자동응답(DO 안 깨움). 막사 → 광장 DO 로 인원·주인 상태를 보고(`/report`),
  광장은 그 목록으로 문을 배치해 `doors` 로 뿌린다(작업 중 > 인원 > 접속 순, 최대 24개).
- 정원: 막사 10(주인 자리 예약 → 방문자 9), 광장 30, 관전자 50. 같은 유저가 다시 들어오면 이전 연결을 닫는다(`replaced`).
- 신원: 터미널 = `POST /space/ticket {userId}` → 60초 HMAC 티켓(`SPACE_SECRET`, 안에는 pid·nick·agent 만) → `?t=`.
  웹 = 기존 세션 쿠키(같은 오리진 WS 업그레이드에 실린다). 둘 다 없으면 관전자(말·이동 불가).
- **닉네임 규칙 변경**: 자동 닉네임(SlyFox42 등)도 입장 가능 — 닉네임 필수(§27.9)는 진입 장벽이라 뺐다. 이름은 항상 표시된다.
- 주인 상태: `POST /space/status {userId, sid, state}` — 세션별 하트비트(시작·턴 시작/끝·2분마다·종료 시 offline).
  하나라도 working(3분 신선도)이면 작업 중, 하트비트 5분 끊기면 오프라인.
- 채팅: 방마다 최근 50건을 DO 스토리지에(24h 정리는 남은 일). 400ms 레이트리밋, 200자, 제어·방향 문자 제거.
- D1 은 신원 조회 읽기만(쓰기는 ticket/status 의 `ensureUser` 뿐). KV 미사용.
- `wrangler.jsonc`: DO 바인딩 `SPACE` + migration `v1-space`(new_sqlite_classes). 운영 배포 전 `wrangler secret put SPACE_SECRET`.

**터미널 mod** (`mods/space`): 사이드카 `link/link.mjs` 가 WS 를 잡고 stdout 으로 수신, 송신은 mod → `127.0.0.1:<임의 포트>`
(임의 토큰) → WS. §27.5 의 stdin 1회 제약을 이걸로 풀었다(B안 확정). Node 22+ 필요(전역 WebSocket).

**웹** (`web/space.html`, 라우트 `/plaza`·`/s/<pid>`): 같은 8×10 스프라이트를 캔버스에. `a/d`·`←/→` 걷기(꾹 누르기),
`e`·`↑` 들어가기, `Enter` 채팅(보내도 포커스 유지)·`Esc` 걷기. 비로그인은 관전 + 로그인 버튼(`/auth/login?next=`).

**로컬 실행**: `backend/` 에서 `npm run dev:local`(--local-upstream 으로 https 리다이렉트 회피) →
웹 `http://127.0.0.1:8787/plaza`, 터미널 `OCW_API_URL=http://127.0.0.1:8787 claude --plugin-dir ./mods/space`.

**남은 일**: 채팅 24h 정리(alarm), 방명록(§27.8), 브리핑 줄, 보드·프로필의 "막사 구경" 링크, OG 미리보기, 계급 이름표,
기존 `plugin/` 에 mod 합치기(§27.11), 운영 배포.

### 27.17 P1 실제 세션 검증 + 이후 구현 (2026-11-04)

**실제 세션 검증** (`claude --plugin-dir ./mods/space` + 로컬 dev + 웹, Claude Code 2.1.318): 터미널↔웹 상호 표시, 광장 문 → `e` → 막사,
왼쪽 문 → 광장(방금 나온 문 앞), 연속 채팅, 턴 진행 중 ⌨, 패널 Esc 퇴장, Esc·`kill -9` 후 사이드카 소멸 전부 확인. 찾아서 고친 버그:

- **입장 위치 불일치**: 서버 시작 위치(임의)와 mod 의 `me.x` 가 달라, 터미널 유저가 움직이기 전까지 남들 화면엔 다른 자리에 보였다 → 입장 직후 `move` 전송.
- **정원 계산**: 주인 + 방문자 8 = 9명인데 9번째 방문자가 거부됐다(주인까지 세어 9와 비교) → `hasRoomFor`: 주인을 뺀 방문자 수로 판정.
- **재접속 유령**: 이전 연결이 닫기 응답을 안 하면 인원에 남았다 → 대체할 때 바로 `leave` + attachment 비움.
- **사이드카 유령**: 포트를 알기 전에 패널을 닫거나 방을 옮기면 닫을 길이 없었다 → 늦게 온 `_link` 를 받자마자 `/close`.
- 관찰: 서버가 먼저 닫으면(`close(4001)`) Node WebSocket 의 `close` 이벤트가 wrangler dev 에선 오지 않았다(readyState 2 에 머묾). 클라이언트는 `close` 에 기대지 말고 `error` 메시지를 받으면 스스로 닫는다.

**채팅 24시간 정리**: DO `alarm()`. 비어 있던 방에 첫 말이 들어올 때 걸고, 울리면 만료분을 지운 뒤 "남은 것 중 가장 오래된 말의 만료 시각"으로 다시 건다.
남은 말이 없으면 안 건다 → 조용한 방은 깨어나지 않는다. alarm 이 늦어도 안전하도록 `hello` 에 실을 때도 거른다.

**진입 링크** (`web/index.html`): 보드 행(톱3 = `⛺ 막사 구경`, 4위부터 = `⛺` 아이콘) · 프로필 머리 버튼 → `/s/<public_id>`, 보드 상단 `⛺ 광장` → `/plaza`. `public_id` 없는 구 데이터엔 안 단다.

**방명록 · 브리핑 (§27.8)**
- 조건: 막사의 방문자이고 **주인이 이 방에 없을 때**(Claude Code 는 켜 두었어도 방에 없으면 채팅을 못 읽으므로 쓸 수 있다). 100자, 방문자당 막사별 UTC 하루 3건, 막사당 최근 100줄. 전부 DO 스토리지(`guest`, `guestquota`).
- 입장 시 `hello.guest` 로 최근 20줄이 보인다 = 공개 글. 주인은 `/space guestbook clear` 로 비우고, 차단하면 그 사람 글도 함께 내려간다.
- 입력: 터미널 `g`, 웹 `g`·방명록 버튼. 채팅 입력창을 같이 쓰고, 한 줄 남기면 걷기로 돌아간다.
- 브리핑: `GET /briefing` 이 주인 DO `/brief` 를 1회 읽어 `space: { visitors, guestbook } | null` 을 싣는다(세션당 1회). 문구 `⛺ 막사에 3명 다녀감 · 방명록 2`, 우선순위 스트릭 > 교전 > **막사** > 계급 임박.
  key 가 `space:<방문>:<방명록>` 이라 숫자가 늘면 새 소식(하루 1회 가드는 그대로).
- "복귀"의 정의: 주인이 **자기 막사에 들어간 때** 집계를 0 으로(`visitlog.seenAt`). 브리핑을 읽는 것으로 지우지 않는다 — 표시는 하루 1회 가드로 건너뛸 수 있어서, 읽기로 지우면 소식이 사라진다. 안 들어와도 7일 지난 방문은 세지 않는다.

**주인 권한 (§27.9)**: `POST /space/admin { userId, action, target }` — `userId` 로 방이 정해지므로 자기 막사에만 듣는다. 방에 없어도, 패널을 안 열어도 된다.

| 명령 | 동작 |
|---|---|
| `/space kick <닉>` | 내보내기 + **10분** 재입장 금지(안 막으면 새로고침 한 번짜리가 된다) |
| `/space ban <닉>` · `unban <닉>` · `bans` | 영구 차단 · 해제 · 목록. 지금 있는 사람 또는 최근 7일 안에 다녀간 사람을 닉네임으로 지정 |
| `/space close` · `open` | 잠금 · 해제. 잠기면 방문자·관전자 모두 새 입장 거부, 이미 있는 사람은 남는다. 광장 문에 🔒 |
| `/space guestbook clear` | 방명록 비우기 |
| `/space sign <문구>` · `sign clear` | 현판 걸기(30자) · 내리기(§27.20) |
| `/space presence off` · `on` | 작업 상태 보내기 끄기 · 켜기(§27.7). 끄면 외출 중으로 보이고 문도 사라진다 |

- 같은 닉네임이 둘이면(자동 닉 충돌 등) 잘못된 사람을 내보내지 않게 거절(`ambiguous`). 주인 자신은 대상이 안 된다.
- 거부·퇴장 코드: `replaced` 4000 · `full` 4001 · `kicked` 4002 · `banned` 4003 · `closed` 4004. 막사에서 받으면 클라이언트는 광장(그 문 앞)으로 돌아가 이유를 보여 준다. `replaced` 와 광장 만원은 그 자리에서 멈춘다.
- 웹에는 주인 명령 UI 가 없다(터미널 mod 전용). 웹 주인도 필요해지면 `/space/admin` 에 세션 쿠키 + Origin 검사를 붙이면 된다.

**계급 이름표 (§27.4)**: `Identity.rank` = 계급 인덱스(전 기간 누적 prompts, `rankIndexOf` 재사용). 티켓·`hello`·`Member` 에 실리고, 이름은 클라이언트가 안다(`닉·이병`). 임계값은 복제하지 않았다.

**무료 플랜 비용 절감 (주인 하트비트)** — mod 가 켜져 있는 모든 세션이 보내므로 여기가 가장 큰 고정 비용이다.
- 하트비트의 D1 조회를 `users` 1행 읽기로 줄였다. `daily_stats` 를 훑는 신원 조회(군복색·계급)는 세션 시작(`full: true`)과 입장 때만. 신규 유저가 아니면 `INSERT` 도 시도하지 않는다.
- 막사 → 광장 보고는 상태가 바뀌었거나 4분 지났을 때만(`REPORT_REFRESH_MS`). 그래서 문 신선도를 5분 → 9분(`DOOR_STALE_MS`)으로 늘렸다. Claude Code 가 강제 종료되면 문 불이 최대 9분 켜져 있을 수 있다.
- 턴 상태는 3초 디바운스(§27.7): 3초 안에 끝나는 턴은 요청을 만들지 않는다. `claude -p` 같은 비대화 실행은 보내지 않는다. 첫 보고는 타이머로 빼서 세션 시작을 늦추지 않는다.

**플러그인 통합 (§27.11)**: 독립 플러그인 `mods/space/` 를 없애고 `plugin/` 으로 합쳤다 → `plugin/hooks/space.mjs` · `plugin/link/link.mjs` · `plugin/SPACE.md`, `hooks.json` 에 `"modules": ["./space.mjs"]`. 이 절 앞쪽의 `mods/space` 경로는 당시 기록이다.
로컬 실행은 이제 `OCW_API_URL=http://127.0.0.1:8787 claude --plugin-dir ./plugin`, 테스트는 `claude plugin test ./plugin`.

- **구버전 확인 (§27.12-5)**: 2.1.286 · 2.1.200 · 2.1.100 실제 바이너리로, `modules` + `hooks` 가 같이 든 hooks.json 의 `SessionStart`·`UserPromptSubmit` 훅이 그대로 도는 것을 확인했다(격리된 `CLAUDE_CONFIG_DIR`, 표식 파일). 2.1.318 은 모듈까지 로드.
- **마켓플레이스 설치 경로**: 폴더 마켓플레이스 → `plugin install` 로 설치한 사본에서도 모듈이 로드되고 `link/` 가 함께 복사됨을 확인. 단, 이 검증은 비로그인 상태라 롤아웃 플래그(`tengu_plugin_hooks_modules`) 응답 없이 돌았다. 로그인 상태의 값은 배포 후 실제 설치본에서 `/space` 로 확인할 것.
- Codex 는 `codex-hooks.json` 만 읽어 영향 없음. npm 패키지(`files`)에도 안 들어간다.
- **`/ocw disable` 을 존중**: 수집을 끈 사람은 작업 상태도 보내지 않는다. **계정 삭제**(`/delete`)는 자기 막사 DO 를 통째로 지우고 문을 내린다. 남의 막사에 남긴 방명록은 그 막사 주인의 것이라 남는다(채팅은 24시간 내 소멸).

**플러그인에 합치면서 달라지는 것 — 배포 전 판단 필요**
- 업데이트만 받아도 **기존 설치자 전원이 동의 절차 없이** 작업 상태를 보내고 광장에 문이 생긴다(§27.7 설계대로, `/space presence off` 로 끔). README 에 명시했다.
- 요청 예산: 대화형 세션 1개당 Worker 요청 **시간당 약 30 + 턴 수 × 2**, DO 요청은 거기에 광장 보고(시간당 약 15 + 상태 변화)를 더한다. 8시간 켜 두고 턴 100번이면 Worker 약 440, DO 약 800/일. 무료 한도(Worker 10만·DO 10만/일)를 기준으로 **이렇게 쓰는 유저 약 100명**이면 하트비트만으로 DO 한도에 닿는다. `/track` 과 같은 Worker 예산을 쓴다. 유저가 늘면 하트비트 간격을 늘리거나 Workers Paid 로 간다(§27.14).

**공유 미리보기 (§27.10)**: `handleSpacePage` 가 `/s/<pid>` 의 메타를 HTMLRewriter 로 바꾼다(`handleBattlePage` 패턴) — `dohan의 막사 · 지금 3명 · 작업 중`, 이미지는 그 유저의 `/og/<pid>.png`. 잠긴 막사는 `· 잠김` 만, 안의 사정을 말하지 않는다. D1 은 `users` 1행 읽기 + DO `/info` 1회. 없는(삭제된) 막사는 `/plaza` 로 302 — 안 그러면 웹이 없는 방에 WS 재접속을 반복한다. `/plaza` 는 `space.html` 의 정적 메타 그대로(`og.png?v=` 복제 위치가 2곳 늘었다).

**문서 (§27.9)**: README 양쪽 "무엇을 수집하나"에 채팅·방명록·방문 기록·작업 상태와 보존 기간을 명시. `web/privacy.html`(개인정보처리방침) 과 `agents.ts` 의 마크다운 요약은 §27.18 에서 갱신했다.

**배포 전 체크**: `wrangler secret put SPACE_SECRET` → 마이그레이션 `v1-space` 포함 배포 → 운영 `/plaza` 접속 → 푸시 후 실제 설치본에서 `claude plugin update` + 재시작 + `/space`(§27.11 롤아웃 플래그 확인).

**남은 일**: 웹 주인 명령 UI, `/visit <닉>`, 좁은 터미널·VS Code 폴백(§27.3), 채팅 닉네임 필터(§27.6).

### 27.18 방침 변경과 공개 순서 (2026-11-04)

**방침**: 막사는 수집 항목을 늘리므로 `web/privacy.html` 을 11-04 시행으로 갱신했다. 방침 14항의 "시행 7일 전 공지"를 이번에는 지키지 않았고, 운영자 결정으로 기능 공개일에 바로 시행한다. 그 사실을 방침 첫머리 공지에 적었다.

**공개**: 마켓플레이스는 `main` 을 따르므로 `main` 머지가 곧 플러그인 공개다. 11-04 에 Worker 배포와 `main` 머지를 함께 했다. 처음에는 11-11 이후로 머지를 미뤘다가 운영자 지시로 앞당겼다. 자동 업데이트가 기본 꺼짐이라 기존 유저의 세션 상태는 직접 업데이트한 뒤부터 공개된다.

**방문 기록 7일은 실제 삭제다**: 예전에는 다음 방문이 올 때만 걸러서 조용한 막사에 기록이 계속 남았다. `alarm()` 이 채팅과 함께 방문 기록, 지난 방명록 제한 표도 지운다. alarm 은 채팅·방문 중 먼저 만료되는 시각에 하나만 건다. 방문 뒤 채팅이 오면 alarm 을 24시간 뒤로 앞당긴다.

**완전 삭제가 닿지 않는 곳**: 남의 방에 남긴 채팅·방문·방명록·강퇴/차단 기록. 들른 방 목록을 저장하지 않기 때문이다(그 목록이 오히려 새 수집이 된다). 방침 04항에 그대로 적었다.

**`public_id` 없는 유저**: `/register` 는 `public_id` 없이 행을 만들고 `/track` 은 기존 행의 값을 채우지 않는다. 그래서 이런 유저는 `/space/ticket` 이 404 였다(운영 16명 중 2명, 11-04 기준). 티켓 발급 때 채운다.

**운영 배포 결과 (11-04)**: `SPACE_SECRET` 등록, `v1-space` 포함 Worker 배포(버전 `00447776`, 직전 `c03465fe`). `OCW_API_URL` 없이 `claude --plugin-dir ./plugin` → `/space` 로 운영 광장 입장, Esc 뒤 사이드카 소멸을 확인했다. 관전자 WebSocket 응답에 비밀 `userId` 가 없음도 확인했다. 

**실제 설치본 확인 (11-04)**: `main` 푸시 후 로그인 상태에서 `claude plugin update` + 재시작(`--plugin-dir` 없음). `/space` 로 운영 광장 입장, 내 막사 입장, Esc 뒤 사이드카 소멸, 프롬프트 1건의 `/track` 집계(86→87, 글자 수 +18)를 확인했다. §27.17 에 미뤄 둔 로그인 상태의 롤아웃 플래그 문제는 없었다.

### 27.19 영어 지원 (2026-11-05)

**웹 화면**: `web/space.html` 은 메인과 같은 순서로 언어를 정한다(`?lang=` → 직접 고른 값 → 접속 국가 → 브라우저 언어). 채팅 · 방명록 · 닉네임은 번역하지 않는다.

**터미널 `/space`**: 터미널에는 `?lang=` 도 접속 국가도 없어서 `/space lang` 으로 고른 값(`$.store`) → 로케일 환경변수 → 시간대 `Asia/Seoul` → 영어 순서로 정한다. macOS 기본값이 `LANG=en_US.UTF-8` 이므로 로케일만 보면 한국 사용자도 영어가 된다. 시간대를 함께 봐서 웹의 "국가 KR → 한국어" 와 같은 결과를 서버 호출 없이 얻는다. 판정은 세션 시작 때 한 번 한다. `/space` 명령 설명은 그때 등록되므로 `/space lang` 뒤 다음 세션부터 바뀐다.

**공유 미리보기**: 크롤러에는 저장된 언어가 없으므로 `?lang=` → 접속 국가 KR → 영어 순서다(`spacePageLang`). 이제 `/plaza` 도 `/s/<pid>` 와 같이 `handleSpacePage` 가 메타를 바꾼다. `space.html` 의 정적 메타는 영어다. 응답은 이미 `private, no-cache` 라 국가별 응답이 엣지 캐시에 섞이지 않는다. 미리보기 언어는 공유한 사람이 아니라 긁어 가는 크롤러의 위치로 정해진다. 해외 IP 로 긁는 서비스에서는 한국 사용자가 공유해도 영어로 보인다. 한국어를 고정하려면 링크에 `?lang=ko` 를 붙인다. 유저 카드 이미지(`web/og-user.html`)는 원래 영어라 렌더 서비스는 재배포하지 않는다.

### 27.20 입력 탭과 현판 (2026-11-05)

**웹 입력 탭**: 방명록 버튼은 `보내기` 옆에 있어서 전송 버튼처럼 보였다. 실제로는 입력 모드 토글이다. 입력창 위 `채팅 | 방명록` 탭으로 바꾸고 전송 버튼은 하나만 둔다. 방명록을 쓸 수 없는 상황(광장, 내 막사, 주인이 방에 있을 때)에는 탭을 숨긴다. 터미널은 `t`·`g` 와 입력창 라벨이 이미 모드를 구분하므로 그대로 둔다.

**현판**: 주인이 막사에 걸어 두는 30자 문구다. `/space sign <문구>` 로 걸고 `/space sign clear` 로 내린다. 다른 주인 명령처럼 `POST /space/admin` 을 쓰고 웹 주인 UI 는 없다.
- 저장: DO 스토리지 `sign` 키 하나. 쓰기는 주인이 명령할 때만 일어나므로 D1 쓰기는 늘지 않는다. 계정 삭제의 `deleteAll` 에 함께 지워진다.
- 전달: 입장할 때 `hello.room.sign`, 바뀌면 `{ t: 'sign', sign }` 을 방 전체에 보낸다. 이전 클라이언트는 둘 다 무시한다. 새 클라이언트가 이전 서버에 명령하면 `invalid_action` 이므로 **Worker 를 먼저 배포한다.**
- 글자 정리는 채팅과 같은 `cleanChat` 이다(제어문자·방향 제어 문자 제거). 30자를 넘으면 자르고, 잘린 결과를 응답으로 보여 준다.
- 표시: 웹은 캔버스 위쪽에 나무 팻말로 그린다. 카메라와 무관하게 고정하고, 좁은 화면에서는 글자를 줄여 전부 보여 준다. 터미널은 픽셀 장면 위에 글자를 얹을 수 없어서 장면 위에 전용 줄을 하나 쓴다. 광장 문에는 싣지 않는다.

**방침 (11-05)**: 현판은 수집 항목을 늘리므로 `web/privacy.html` 을 11-05 시행으로 갱신했다. 방침의 "시행 7일 전 공지"는 이번에도 지키지 않았고, 운영자 결정으로 기능 공개일에 바로 시행한다. 그 사실을 방침 첫머리 공지에 적었다. 순서는 Worker 배포 다음 `main` 푸시다.

## 28. 원격 MCP 엔드포인트 — `POST /mcp` (2026-12-02 구현)

**목적**: 플러그인을 설치하지 않은 에이전트도 "오늘 OCW 리더보드 보여줘", "vim_귀신 프로필 알려줘", "교전 abc234 어떻게 돼가?" 같은 질문에 답할 수 있게 한다. Claude Code·Codex·Cursor·claude.ai 커넥터처럼 MCP 를 말하는 클라이언트는 URL 하나만 추가하면 된다. 집계(쓰기)는 여전히 플러그인과 npm 어댑터만 한다. pi 는 MCP 를 지원하지 않는다.

**범위 — 공개 읽기 전용 도구 3개** (`backend/src/mcp.ts`)
- `get_leaderboard(period, metric, country?, limit≤50)`: 글로벌은 KV 스냅샷, `country` 를 주면 실시간 국가 보드.
- `get_profile(nickname | public_id)`: 공개 프로필, 전 기간 합계·순위·스트릭, 최근 7일. 30일 시계열 전체는 모델이 읽기에 길어서 잘랐다.
- `get_battle(code)`: 교전 순위.
- 결과는 `structuredContent`(JSON)와 같은 내용의 text 블록으로 준다. 닉네임·소개·프로젝트명은 사용자가 쓴 글이라 문장에 섞지 않고 필드로만 싣는다. 서버 `instructions` 에도 "데이터로 다루라"고 적었다.

**userId 금지**: userId 는 계정 비밀키(§4.4)다. 도구 인자와 결과는 모델 컨텍스트와 대화 기록에 남으므로 어떤 도구도 userId 를 받거나 돌려주지 않는다. 그래서 `/me`·`/briefing`·`/battle/mine` 과 `/battle?userId=` 는 노출하지 않는다. "내 교전" 같은 본인 조회는 v1 에 없다. 공개 필드 필터링은 기존 핸들러(`handleLeaderboard`·`handleUser`·`handleBattleGet`)를 그대로 재사용해서 웹과 같게 맞췄다. `handleUser` 에는 쿠키 없는 빈 `Request` 를 넘겨 본인 전용 정보(잠수함 실명)가 나가지 않는다. 테스트가 결과에 `user_id` 가 없는지 확인한다.

**프로토콜 — 의존성 없는 dual-era 직접 구현**
- modern(`2026-07-28`): 요청마다 `_meta` 에 버전이 실리는 무상태 방식이다. `server/discover`(필수), `resultType`, 목록의 `ttlMs`·`cacheScope:"public"` 을 준다. 헤더 검증: `MCP-Protocol-Version` 이 `_meta` 와 다르거나, `Mcp-Method` 가 본문과 다르거나, `tools/call` 의 `Mcp-Name`(Base64 표기 해제 후)이 도구 이름과 다르면 400 `-32020`. 모르는 버전은 400 `-32022` + `supported`. 없는 메서드는 404 `-32601`.
- legacy(`2025-11-25`·`2025-06-18`·`2025-03-26`): `initialize` 로 시작한다. 요청 버전을 지원하면 그대로, 아니면 `2025-11-25` 로 답한다. 헤더가 없으면 `2025-03-26` 으로 간주한다. 세션 ID 는 발급하지 않는다(MAY): 도구가 전부 무상태라 필요 없다.
- 시대 판별은 요청마다 한다: `_meta` 에 버전이 있으면 modern, 없으면 legacy. legacy 클라이언트에 modern 헤더 검증을 적용하면 지금 쓰이는 클라이언트가 전부 깨진다.
- 전송: 응답은 항상 `application/json` 한 덩어리다. SSE·GET 알림 스트림·세션 종료가 없으므로 GET/DELETE 는 405, 알림은 202, 배치는 거부한다.
- 도구 인자 오류와 조회 실패는 JSON-RPC 오류가 아니라 `isError: true` 결과로 준다(모델이 고쳐서 다시 부를 수 있게). 없는 도구만 `-32602`.
- `Origin` 검증: 스펙의 MUST 는 로컬 서버를 노린 DNS rebinding 방어용이다. 이 서버는 인증 없는 공개 데이터라 막을 대상이 없어서 모든 Origin 을 받는다(기존 공개 API 와 같은 CORS `*`). preflight 는 MCP 헤더를 허용한다.

**비용**: 프로필·국가 보드 도구는 캐시 없이 D1 을 친다. `MCP_RATE_LIMITER`(IP당 60초 60회, namespace 1002)를 따로 두었고, 기본 `limit` 은 10이다.

**실제 클라이언트 검증 (2026-12-02, `wrangler dev` 로컬)**
- Claude Code 2.1.334 (`claude -p --mcp-config`, `OCW_SKIP=1`): **modern** 으로 접속했다. `server/discover` → `tools/list` → `tools/call` 순서였고 헤더 검증을 통과했다.
- Codex 0.144.6 (`codex exec -c mcp_servers.<이름>.url=…`): **legacy `2025-06-18`** 로 접속했다. `initialize` → `tools/list` → `tools/call`.
- 두 클라이언트 모두 도구 목록을 받고 호출 결과를 그대로 답했다. 실패 경로(`no battle with that code`)도 확인했다.

**플러그인에는 넣지 않는다**: 플러그인 `.mcp.json` 에 등록하면 설치한 모든 사람의 세션에 도구 설명이 상시로 실려 컨텍스트를 쓴다. 원하는 사람만 추가하도록 llms.txt·`/docs/api`·README 에 한 줄로 안내한다.
- Claude Code: `claude mcp add --transport http opencodewar https://opencodewar.dev/mcp`
- Codex: `codex mcp add opencodewar --url https://opencodewar.dev/mcp`

**하지 않은 것**: MCP Apps(`io.modelcontextprotocol/ui`)로 리더보드를 그리는 일, 인증이 필요한 본인 조회, resources·prompts. 쓰임이 확인되면 다시 본다. `/mcp` 는 POST 전용이라 `sitemap.xml` 에는 싣지 않는다.
