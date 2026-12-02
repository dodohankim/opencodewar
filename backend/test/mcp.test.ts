// 원격 MCP(/mcp, DESIGN.md §28) — dual-era 프로토콜 처리와 도구 결과.
// 실제 worker.fetch 라우터를 스텁 env 로 태운다. 실제 클라이언트(Claude Code·Codex) 접속 확인은 DESIGN.md §28 에 기록.

import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { TOOLS, decodeHeaderValue } from '../src/mcp';
import type { Env } from '../src/types';

const URL_MCP = 'https://opencodewar.dev/mcp';
const MODERN = '2026-07-28';
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

/** 교전 조회에 필요한 만큼만 흉내 내는 D1. 결과에 user_id(비밀키)가 섞여 들어오게 해서 벗겨지는지 본다. */
function stubEnv(): Env {
  const battle = { id: 1, code: 'abc234', name: '주말 교전', owner_user_id: 'ocw_secretowner', metric: 'prompts', created_at: 1000, ends_at: 9_999_999_999_999 };
  const rows = [
    { user_id: 'ocw_secretowner', nickname: 'kim', public_id: 'u-kimkimkimk', prompts: 12, chars: 3400 },
    { user_id: 'ocw_secretother', nickname: null, public_id: 'u-anonanonan', prompts: 3, chars: 200 },
  ];
  const DB = {
    prepare(sql: string) {
      return {
        bind() {
          return {
            first: async () => (/FROM battles WHERE code/.test(sql) ? battle : null),
            all: async () => ({ results: /battle_members/.test(sql) ? rows : [] }),
          };
        },
      };
    },
  };
  return { DB } as unknown as Env;
}

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(URL_MCP, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

/** modern 요청: _meta 와 헤더를 스펙대로 맞춘다. over 로 헤더를 일부러 틀리게 할 수 있다. */
function modern(method: string, params: Record<string, unknown> = {}, over: Record<string, string> = {}): Request {
  const headers: Record<string, string> = { 'MCP-Protocol-Version': MODERN, 'Mcp-Method': method };
  if (method === 'tools/call') headers['Mcp-Name'] = String(params.name);
  return post(
    {
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': MODERN,
          'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    },
    { ...headers, ...over },
  );
}

async function call(req: Request) {
  const res = await worker.fetch(req, stubEnv(), ctx);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

describe('MCP legacy (initialize 기반, 2025-11-25 이하)', () => {
  it('initialize: 지원하는 버전은 그대로, 모르는 버전은 최신 legacy 로 답한다', async () => {
    const a = await call(post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } } }));
    expect(a.status).toBe(200);
    expect(a.body.result.protocolVersion).toBe('2025-06-18');
    expect(a.body.result.capabilities.tools).toBeDefined();
    expect(a.body.result.serverInfo.name).toBe('open-code-war');
    expect(a.headers.get('Mcp-Session-Id')).toBeNull(); // 세션을 발급하지 않는다

    const b = await call(post({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } }));
    expect(b.body.result.protocolVersion).toBe('2025-11-25');
  });

  it('notifications/initialized → 202 본문 없음', async () => {
    const r = await worker.fetch(post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { 'MCP-Protocol-Version': '2025-11-25' }), stubEnv(), ctx);
    expect(r.status).toBe(202);
    expect(await r.text()).toBe('');
  });

  it('tools/list: 도구 3개, resultType 없음', async () => {
    const r = await call(post({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, { 'MCP-Protocol-Version': '2025-11-25' }));
    expect(r.body.result.tools.map((t: { name: string }) => t.name)).toEqual(['get_leaderboard', 'get_profile', 'get_battle']);
    expect(r.body.result.resultType).toBeUndefined();
  });

  it('헤더 없는 요청은 2025-03-26 로 간주한다, ping 도 받는다', async () => {
    const r = await call(post({ jsonrpc: '2.0', id: 4, method: 'ping' }));
    expect(r.status).toBe(200);
    expect(r.body.result).toEqual({});
  });

  it('모르는 MCP-Protocol-Version 헤더 → 400', async () => {
    const r = await call(post({ jsonrpc: '2.0', id: 5, method: 'tools/list' }, { 'MCP-Protocol-Version': '1999-01-01' }));
    expect(r.status).toBe(400);
  });
});

describe('MCP modern (2026-07-28, 무상태)', () => {
  it('server/discover: 지원 버전·서버 정보·캐시 힌트', async () => {
    const r = await call(modern('server/discover'));
    expect(r.status).toBe(200);
    expect(r.body.result.resultType).toBe('complete');
    expect(r.body.result.supportedVersions).toContain(MODERN);
    expect(r.body.result._meta['io.modelcontextprotocol/serverInfo'].name).toBe('open-code-war');
    expect(r.body.result.cacheScope).toBe('public');
  });

  it('tools/list: resultType·ttlMs, 모든 도구가 읽기 전용 표시', async () => {
    const r = await call(modern('tools/list'));
    expect(r.body.result.resultType).toBe('complete');
    expect(r.body.result.ttlMs).toBeGreaterThan(0);
    for (const t of r.body.result.tools) expect(t.annotations.readOnlyHint).toBe(true);
  });

  it('헤더 검증: 버전·메서드·이름이 본문과 다르거나 없으면 400 HeaderMismatch(-32020)', async () => {
    const v = await call(modern('tools/list', {}, { 'MCP-Protocol-Version': '2025-11-25' }));
    expect(v.status).toBe(400);
    expect(v.body.error.code).toBe(-32020);
    const m = await call(modern('tools/list', {}, { 'Mcp-Method': 'tools/call' }));
    expect(m.body.error.code).toBe(-32020);
    const n = await call(modern('tools/call', { name: 'get_battle', arguments: { code: 'abc234' } }, { 'Mcp-Name': 'get_profile' }));
    expect(n.status).toBe(400);
    expect(n.body.error.code).toBe(-32020);
  });

  it('Mcp-Name 의 Base64 표기를 풀어서 비교한다', async () => {
    expect(decodeHeaderValue('=?base64?Z2V0X2JhdHRsZQ==?=')).toBe('get_battle');
    expect(decodeHeaderValue('plain')).toBe('plain');
    const r = await call(modern('tools/call', { name: 'get_battle', arguments: { code: 'abc234' } }, { 'Mcp-Name': '=?base64?Z2V0X2JhdHRsZQ==?=' }));
    expect(r.status).toBe(200);
  });

  it('모르는 modern 버전 → 400 UnsupportedProtocolVersion(-32022) + supported 목록', async () => {
    const req = modern('tools/list', {}, { 'MCP-Protocol-Version': '2099-01-01' });
    const body = JSON.parse(await req.clone().text());
    body.params._meta['io.modelcontextprotocol/protocolVersion'] = '2099-01-01';
    const r = await call(post(body, { 'MCP-Protocol-Version': '2099-01-01', 'Mcp-Method': 'tools/list' }));
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe(-32022);
    expect(r.body.error.data.supported).toContain(MODERN);
  });

  it('없는 메서드 → 404 + -32601 (legacy 서버의 404 와 본문으로 구별)', async () => {
    const r = await call(modern('prompts/list'));
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe(-32601);
  });
});

describe('MCP 도구', () => {
  it('get_battle: 순위를 돌려주고 user_id(비밀키)는 어디에도 없다', async () => {
    const r = await call(modern('tools/call', { name: 'get_battle', arguments: { code: 'ABC234' } }));
    expect(r.body.result.isError).toBe(false);
    const data = r.body.result.structuredContent;
    expect(data.name).toBe('주말 교전');
    expect(data.standings[0]).toMatchObject({ rank: 1, nickname: 'kim', owner: true, prompts: 12 });
    expect(data.standings[0].profileUrl).toBe('https://opencodewar.dev/u/kim');
    expect(data.battleUrl).toBe('https://opencodewar.dev/b/abc234');
    const raw = JSON.stringify(r.body);
    expect(raw).not.toContain('ocw_secret');
    expect(raw).not.toContain('user_id');
  });

  it('인자 오류·조회 실패는 JSON-RPC 오류가 아니라 isError 결과', async () => {
    const bad = await call(modern('tools/call', { name: 'get_battle', arguments: { code: 'x' } }));
    expect(bad.status).toBe(200);
    expect(bad.body.result.isError).toBe(true);
    const both = await call(modern('tools/call', { name: 'get_profile', arguments: { nickname: 'a', public_id: 'u-aaaaaaaaaa' } }));
    expect(both.body.result.isError).toBe(true);
    const lim = await call(modern('tools/call', { name: 'get_leaderboard', arguments: { limit: 500 } }));
    expect(lim.body.result.isError).toBe(true);
    const cc = await call(modern('tools/call', { name: 'get_leaderboard', arguments: { country: 'Korea' } }));
    expect(cc.body.result.isError).toBe(true);
  });

  it('없는 도구 → JSON-RPC -32602', async () => {
    const r = await call(modern('tools/call', { name: 'delete_everything', arguments: {} }));
    expect(r.body.error.code).toBe(-32602);
  });

  it('어떤 도구도 userId 를 인자로 받지 않는다', () => {
    for (const t of TOOLS) expect(JSON.stringify(t.inputSchema).toLowerCase()).not.toContain('userid');
  });
});

describe('MCP 전송', () => {
  it('GET·DELETE → 405 (알림 스트림·세션 없음)', async () => {
    for (const method of ['GET', 'DELETE']) {
      const r = await worker.fetch(new Request(URL_MCP, { method }), stubEnv(), ctx);
      expect(r.status).toBe(405);
    }
  });

  it('OPTIONS preflight 가 MCP 헤더를 허용한다', async () => {
    const r = await worker.fetch(new Request(URL_MCP, { method: 'OPTIONS' }), stubEnv(), ctx);
    expect(r.status).toBe(204);
    expect(r.headers.get('Access-Control-Allow-Headers')).toContain('Mcp-Method');
  });

  it('JSON 이 아니면 -32700, 배치는 거부', async () => {
    expect((await call(post('{not json'))).body.error.code).toBe(-32700);
    expect((await call(post([{ jsonrpc: '2.0', id: 1, method: 'ping' }]))).body.error.code).toBe(-32600);
  });
});
