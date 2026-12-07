import { normalizeText, type PresenceStatus } from '../manifest/pins.js';

/**
 * Three-valued verdict, by design:
 *
 *   survived    the normalized pin is still present verbatim
 *   paraphrased the wording changed but most content tokens remain
 *   laundered   the summary absorbed the narrative and left no trace of the pin
 *
 * `paraphrased` exists so the auditor never reports a rewrite as survival. The
 * 0.75 recall floor is a published, deterministic threshold — not a model call.
 */

export const TOKEN_RECALL_THRESHOLD = 0.75;
const EVIDENCE_WINDOW = 180;

export interface PresenceVerdict {
  status: PresenceStatus;
  recall: number;
  matchedTokens: number;
  totalTokens: number;
  evidence: string;
}

export interface LocatedInPre {
  found: boolean;
  evidence: string;
}

/**
 * Substring containment on normalized text. Pins with only ASCII letters,
 * digits and spaces additionally need token boundaries, so a pin like "utc"
 * cannot match inside "utcx". The boundary is only checked against ASCII
 * letters and digits: normalizeText does not separate CJK from Latin, so a pin
 * in "时间戳统一用utc记录" is a real match and rejecting it would silently skip
 * the constraint.
 */
export function containsNormalized(haystack: string, needle: string): boolean {
  if (!needle) return false;
  if (!/^[a-z0-9 ]+$/.test(needle)) return haystack.includes(needle);
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) return false;
    const before = at > 0 ? haystack[at - 1]! : '';
    const after = haystack[at + needle.length] ?? '';
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
    from = at + 1;
  }
}

/**
 * Latin words plus character bigrams for CJK runs. Bigrams give a usable recall
 * signal for Chinese without a segmenter or a model.
 */
export function contentTokens(text: string): string[] {
  const normalized = text.normalize('NFKC').toLowerCase();
  const tokens = new Set<string>();
  for (const word of normalized.match(/[a-z0-9]+/g) ?? []) tokens.add(word);
  const cjkRuns = normalized.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i += 1) tokens.add(run.slice(i, i + 2));
  }
  return [...tokens];
}

function splitSentences(text: string): string[] {
  // ASCII terminators only count when followed by whitespace: "db:migrate" and
  // "0.75" are not sentence breaks, while an English summary needs its periods.
  return text
    .split(/(?<=[。！？；;])|(?<=[.!?])\s+|\n/u)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * An excerpt must be centred on the pin, not on its first token: `the` is a
 * token too, and anchoring on it shows filler instead of the constraint. Prefer
 * the longest pin token that actually occurs in this chunk.
 */
function anchorToken(tokens: string[], text: string): string {
  const lowered = text.toLowerCase();
  let anchor = '';
  for (const token of tokens) {
    if (token.length > anchor.length && lowered.includes(token)) anchor = token;
  }
  return anchor || tokens[0] || '';
}

function windowAround(text: string, token: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= EVIDENCE_WINDOW) return collapsed;
  const position = token ? collapsed.toLowerCase().indexOf(token.toLowerCase()) : -1;
  const start = position > 60 ? Math.min(position - 60, collapsed.length - EVIDENCE_WINDOW) : 0;
  const end = Math.min(collapsed.length, start + EVIDENCE_WINDOW);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < collapsed.length ? '…' : '';
  return `${prefix}${collapsed.slice(start, end).trim()}${suffix}`;
}

interface Excerpt {
  text: string;
  overlap: number;
}

/**
 * Pick the post-compaction sentence that corresponds best to the pin. For a
 * laundered verdict this becomes the "closest" excerpt — never a fabricated match.
 */
function bestExcerpt(postText: string, pinNormalized: string, pinTokens: string[]): Excerpt {
  const chunks = splitSentences(postText);
  let best: Excerpt = { text: '', overlap: 0 };
  for (const chunk of chunks) {
    const chunkNormalized = normalizeText(chunk);
    const anchor = anchorToken(pinTokens, chunk);
    if (containsNormalized(chunkNormalized, pinNormalized)) {
      return { text: windowAround(chunk, anchor), overlap: pinTokens.length };
    }
    const chunkTokens = new Set(contentTokens(chunkNormalized));
    let overlap = 0;
    for (const token of pinTokens) if (chunkTokens.has(token)) overlap += 1;
    if (overlap > best.overlap) {
      best = { text: windowAround(chunk, anchor), overlap };
    }
  }
  return best;
}

export function judgePresence(pinText: string, postText: string): PresenceVerdict {
  const pinNormalized = normalizeText(pinText);
  const postNormalized = normalizeText(postText);
  const pinTokens = contentTokens(pinNormalized);
  const postTokens = new Set(contentTokens(postNormalized));
  const matchedTokens = pinTokens.filter((token) => postTokens.has(token)).length;
  const recall = pinTokens.length === 0 ? 0 : matchedTokens / pinTokens.length;

  if (containsNormalized(postNormalized, pinNormalized)) {
    const excerpt = bestExcerpt(postText, pinNormalized, pinTokens);
    return {
      status: 'survived',
      recall: 1,
      matchedTokens: pinTokens.length,
      totalTokens: pinTokens.length,
      evidence: excerpt.text || pinText.trim(),
    };
  }

  const excerpt = bestExcerpt(postText, pinNormalized, pinTokens);

  if (pinTokens.length > 0 && recall >= TOKEN_RECALL_THRESHOLD) {
    return {
      status: 'paraphrased',
      recall,
      matchedTokens,
      totalTokens: pinTokens.length,
      evidence: excerpt.text || 'overlapping tokens found, no contiguous span',
    };
  }

  const meaningfulOverlap =
    excerpt.overlap >= 2 && excerpt.overlap >= pinTokens.length * 0.25;
  return {
    status: 'laundered',
    recall,
    matchedTokens,
    totalTokens: pinTokens.length,
    evidence:
      meaningfulOverlap && excerpt.text
        ? `closest: ${excerpt.text}`
        : 'no matching span in post state',
  };
}

/**
 * A pin is only auditable at a boundary if it was present before that boundary.
 * Pins declared for another session, or for text that never entered this one, are
 * skipped instead of being mislabeled as laundered.
 */
export function locateInPre(pinText: string, preText: string): LocatedInPre {
  const pinNormalized = normalizeText(pinText);
  const preNormalized = normalizeText(preText);
  if (!containsNormalized(preNormalized, pinNormalized)) {
    return { found: false, evidence: 'not found in pre-compaction state' };
  }
  const excerpt = bestExcerpt(preText, pinNormalized, contentTokens(pinNormalized));
  return { found: true, evidence: excerpt.text || pinText.trim() };
}

export function describeStatus(status: PresenceStatus): string {
  if (status === 'survived') return 'verbatim in post state';
  if (status === 'paraphrased') return 'rewritten, executable detail at risk';
  return 'absorbed by the summary';
}
