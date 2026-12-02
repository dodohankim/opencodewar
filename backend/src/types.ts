/**
 * Cloudflare 네이티브 Rate Limiting 바인딩(wrangler.jsonc 의 unsafe.bindings 에서 정의).
 * key 당 simple.limit/period 로 카운트하며, 집계는 Cloudflare 위치(colo) 단위다.
 * @cloudflare/workers-types 버전에 따라 미포함일 수 있어 최소 형태로 직접 선언한다.
 */
export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  DB: D1Database;
  KV: KVNamespace;
  /** 정적 에셋(../web). 루트(/)는 run_worker_first 로 Worker가 먼저 받아 OG 재작성 후 이 바인딩으로 서빙. */
  ASSETS: Fetcher;
  /** POST /track 남용 방지 rate-limiter. 클라이언트 IP 기준(분당 상한은 wrangler.jsonc). */
  TRACK_RATE_LIMITER: RateLimit;
  /** /mcp 남용 방지(§28). 선택 — 바인딩이 없으면(테스트 등) 한도 없이 동작한다. */
  MCP_RATE_LIMITER?: RateLimit;
  /** 리더보드 스냅샷 신선도(ms). 미설정 시 30분. 로컬 테스트는 .dev.vars로 낮춤. */
  SNAPSHOT_TTL_MS?: string;
  /** 온디맨드 OG 렌더 서비스(VPS) 오리진. 예: https://og.example.com. 미설정 시 공통 og.png 만 씀. */
  RENDER_ORIGIN?: string;
  /** 렌더 서비스 인증 키(X-OCW-Render-Key). wrangler secret 으로 주입. */
  RENDER_KEY?: string;
  /** Google OAuth 클라이언트 ID(공개값, wrangler.jsonc vars). 미설정 시 /auth/* 는 안내만 반환. */
  GOOGLE_CLIENT_ID?: string;
  /** Google OAuth 클라이언트 secret. wrangler secret 으로 주입. */
  GOOGLE_CLIENT_SECRET?: string;
  /** 막사(§27) — 방 1개 = SpaceRoom Durable Object 1개 ('plaza' 또는 주인 public_id). */
  SPACE: DurableObjectNamespace;
  /** 막사 WS 티켓 서명 키. wrangler secret 으로 주입. 없으면 isolate 마다 랜덤(로컬 dev 전용). */
  SPACE_SECRET?: string;
}

// 'all' = 전체 기간(all-time). daily·weekly·weekend·monthly 는 유지하되(CLI /me 등), 웹 리더보드는 현재 all 만 노출.
export type BoardType = 'daily' | 'weekly' | 'weekend' | 'monthly' | 'all';
export type Metric = 'prompts' | 'chars';

/** D1 리더보드 쿼리 원시 행 */
export interface LeaderboardRow {
  user_id: string;
  nickname: string | null;
  public_id: string | null;
  country: string | null;
  /** users.projects 원본 JSON 문자열. 대표 프로젝트 1개만 뽑아 랭킹에 실는다. */
  projects: string | null;
  /** users.created_at(가입 시각, UTC ms). 신규 가입자(NEW) 판정에 쓴다. */
  created_at: number;
  prompts: number;
  chars: number;
}

/** 리더보드 행에 붙는 대표 프로젝트(홍보용). 톱3 카드가 한 줄 설명까지 보여준다(§7.4). */
export interface RankProject {
  name: string;
  url?: string;
  /** 한 줄 설명. 톱3 카드에서만 쓰고, 4위부터는 이름만 그린다. */
  desc?: string;
}

/** 공개 랭킹 항목 (user_id는 비밀키라 제외) */
export interface RankEntry {
  rank: number;
  nickname: string | null;
  /** 유저가 직접 등록한 닉네임인지 여부. false면 userId 파생 자동 닉네임(표시 전용). */
  registered: boolean;
  /** 공개 프로필 slug. 라우팅용 — 등록 유저는 닉네임으로, 익명 유저는 이 값으로 상세 진입. */
  public_id: string | null;
  country: string | null;
  /** 대표 프로젝트(없으면 null). 리더보드에서 코더 이름 옆에 이름+링크로 노출. */
  project: RankProject | null;
  prompts: number;
  chars: number;
  /**
   * 직전 창 대비 순위 변동(양수 = 상승 칸수, 0 = 유지). 직전 창에 없던 유저는 null(신규).
   * 'all'(전 기간)은 "어제까지 누적" 대비, 'daily' 는 어제 하루 대비. 나머지 보드는 undefined.
   */
  delta?: number | null;
  /** 최근 NEW_USER_WINDOW_MS(7일) 안에 가입한 유저. 순위 변동의 null(직전 창 부재)과는 별개 개념. */
  is_new: boolean;
}

/** 퍼레이드 후미에 서는 신규 가입자(최근 7일). 순위·점수와 무관하게 가입 순으로 싣는다. */
export interface Newcomer {
  nickname: string | null;
  registered: boolean;
  public_id: string | null;
  country: string | null;
  /** 가입 시각(UTC ms) */
  joined_at: number;
}

export type Period = { day: string } | { from: string; to: string; days: string[] } | { all: true };

export interface BoardSnapshot {
  period: Period;
  prompts: RankEntry[];
  chars: RankEntry[];
}

/** KV에 저장되는 리더보드 스냅샷 (전 보드/지표 통합) */
export interface Snapshot {
  builtAt: number;
  boards: Record<BoardType, BoardSnapshot>;
  /** 최근 7일 가입자(가입 순, 오래된 쪽부터). v6 이전 스냅샷엔 없다. */
  newcomers?: Newcomer[];
  /** 에이전트별 사용자 수(전 기간, 그 에이전트로 프롬프트를 1번 이상 보낸 유저). 예전 스냅샷엔 없다. */
  agentUsers?: Record<string, number>;
  /** 전 기간 누적 합계(메인 히어로 카운터). 예전 스냅샷엔 없다. */
  totals?: { prompts: number; chars: number };
}
