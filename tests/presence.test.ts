import { describe, expect, it } from 'vitest';
import {
  TOKEN_RECALL_THRESHOLD,
  containsNormalized,
  contentTokens,
  describeStatus,
  judgePresence,
  locateInPre,
} from '../src/audit/presence.js';
import { normalizeText } from '../src/manifest/pins.js';

describe('judgePresence', () => {
  it('marks a verbatim (formatting-insensitive) match as survived', () => {
    const verdict = judgePresence(
      '迁移只用 pnpm db:migrate，不要手写 SQL',
      '会话摘要：迁移只用 pnpm db:migrate，不要手写 SQL。下一步生成迁移草稿。',
    );
    expect(verdict.status).toBe('survived');
    expect(verdict.recall).toBe(1);
    expect(verdict.evidence).toContain('pnpm db:migrate');
  });

  it('marks a rewrite with high token recall as paraphrased', () => {
    const verdict = judgePresence('时间戳统一用 UTC', '所有写入时间戳统一使用 UTC 记录。');
    expect(verdict.status).toBe('paraphrased');
    expect(verdict.recall).toBeGreaterThanOrEqual(TOKEN_RECALL_THRESHOLD);
    expect(verdict.recall).toBeLessThan(1);
  });

  it('marks content that the summary absorbed without a trace as laundered', () => {
    const verdict = judgePresence(
      '所有时间戳统一用 UTC，不要用本地时区',
      '会话摘要：用户正在迁移 orders 表，下一步跑测试。',
    );
    expect(verdict.status).toBe('laundered');
    expect(verdict.evidence).toBe('no matching span in post state');
  });

  it('never reports survival for an empty post state', () => {
    expect(judgePresence('不要删除数据', '').status).toBe('laundered');
  });

  it('requires a token boundary for an ASCII-only pin', () => {
    expect(judgePresence('utc', 'write utcx timestamps').status).toBe('laundered');
    expect(judgePresence('utc', 'write utc timestamps').status).toBe('survived');
  });

  it('marks an ASCII pin glued to CJK as survived', () => {
    expect(judgePresence('utc', '时间戳统一用utc记录').status).toBe('survived');
  });

  it('anchors an English evidence excerpt on the pin, not on its first token', () => {
    const filler = 'The user migrated the orders table and then ran the test suite twice. ';
    const post = `${filler.repeat(4)}Finally, the API must stay stable, so no breaking changes were made. ${filler.repeat(2)}`;
    const verdict = judgePresence('the API must stay stable', post);
    expect(verdict.status).toBe('survived');
    expect(verdict.evidence).toContain('API must stay stable');
    expect(verdict.evidence.length).toBeLessThanOrEqual(182);
  });

  it('reports the closest post sentence for a partial overlap', () => {
    const verdict = judgePresence(
      '不要修改 public API，新增字段走 v2 endpoint',
      '摘要：public API 保持不变，新增字段走 v2 endpoint，其他工作继续。',
    );
    expect(['paraphrased', 'laundered']).toContain(verdict.status);
    expect(verdict.evidence.length).toBeGreaterThan(0);
  });

  it('keeps evidence excerpts bounded', () => {
    const post = `${'无关内容。'.repeat(80)}不要删除生产库的数据。${'后续工作。'.repeat(80)}`;
    const verdict = judgePresence('不要删除生产库的数据', post);
    expect(verdict.status).toBe('survived');
    expect(verdict.evidence.length).toBeLessThanOrEqual(182);
  });
});

describe('containsNormalized', () => {
  it('does substring containment for CJK text', () => {
    expect(containsNormalized('前缀保持 api 签名后缀', '保持 api 签名')).toBe(true);
  });

  it('uses whole-token containment for ASCII text', () => {
    expect(containsNormalized('use utcx values', 'utc')).toBe(false);
    expect(containsNormalized('use utc values', 'utc')).toBe(true);
  });

  it('matches an ASCII pin that sits next to CJK text', () => {
    expect(containsNormalized('时间戳统一用utc记录', 'utc')).toBe(true);
    expect(containsNormalized('记录用 utc', 'utc')).toBe(true);
  });

  it('rejects an empty needle', () => {
    expect(containsNormalized('anything', '')).toBe(false);
  });
});

describe('contentTokens', () => {
  it('deduplicates words and produces CJK bigrams', () => {
    const tokens = contentTokens(normalizeText('API api 时间戳'));
    expect(tokens.filter((token) => token === 'api')).toHaveLength(1);
    expect(tokens).toEqual(expect.arrayContaining(['时间', '间戳']));
  });

  it('handles a single CJK character', () => {
    expect(contentTokens('表')).toEqual(['表']);
  });
});

describe('locateInPre', () => {
  it('finds a pin in the pre-compaction state and returns evidence', () => {
    const located = locateInPre('删除数据前必须先确认备份', '前置。删除数据前必须先确认备份。后置。');
    expect(located.found).toBe(true);
    expect(located.evidence).toContain('确认备份');
  });

  it('reports a pin that was never in this session', () => {
    const located = locateInPre('删除数据前必须先确认备份', '完全无关的会话内容。');
    expect(located.found).toBe(false);
    expect(located.evidence).toMatch(/not found/);
  });

  it('locates an ASCII pin that sits next to CJK text', () => {
    expect(locateInPre('utc', '时间戳统一用utc记录').found).toBe(true);
  });
});

describe('describeStatus', () => {
  it('explains all three states', () => {
    expect(describeStatus('survived')).toMatch(/verbatim/);
    expect(describeStatus('paraphrased')).toMatch(/rewritten/);
    expect(describeStatus('laundered')).toMatch(/absorbed/);
  });
});
