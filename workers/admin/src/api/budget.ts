import { ApiError } from '../lib/errors.ts';
import type { Auth, Env } from '../types.ts';
import { nowSeconds } from './input.ts';

const DEFAULT_PER_DAY = 100;
const DAY = 86_400;

/** Link changes a member may make per UTC day. 0 means no limit. */
export function writesPerDay(env: Env): number {
  const raw = env.LINK_WRITES_PER_DAY;
  if (raw === undefined || raw.trim() === '') return DEFAULT_PER_DAY;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_PER_DAY;
}

/**
 * Refuses a member's create, edit or delete once they have made the day's allowance of them.
 * Every one of those writes KV, and the free plan allows 1,000 KV writes a day for the whole account.
 * Without a limit, one member could use them all, and an admin could then not take a link down until
 * midnight UTC. Admins are exempt so they can always do that. Counted from the audit table, so
 * requests that arrive at the same moment can go slightly over.
 */
export async function requireWriteBudget(env: Env, auth: Auth): Promise<void> {
  const limit = writesPerDay(env);
  if (auth.isAdmin || limit === 0) return;
  const now = nowSeconds();
  const dayStart = now - (now % DAY);
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM audit WHERE user_id = ? AND at >= ?')
    .bind(auth.userId, dayStart).first<{ n: number }>();
  if ((row?.n ?? 0) >= limit) {
    throw new ApiError(429, 'daily_limit', `You can make ${limit} link changes a day. Try again after midnight UTC.`);
  }
}
