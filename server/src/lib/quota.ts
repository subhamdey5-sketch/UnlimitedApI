import { HttpError } from '../middleware/error.middleware.js';

function utcDateKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function secondsUntilNextUtcMidnight(now: Date): number {
  const nextMidnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0,
    0,
    0,
    0,
  );
  return Math.max(1, Math.ceil((nextMidnight - now.getTime()) / 1000));
}

/**
 * Tracks global daily Gemini API calls across all users and enforces a hard daily cap.
 */
export class DailyGeminiQuota {
  private readonly dailyCap: number;
  private dateKey: string;
  private usedCalls = 0;

  constructor(dailyCap: number, now: Date = new Date()) {
    this.dailyCap = dailyCap;
    this.dateKey = utcDateKey(now);
  }

  private rollDayIfNeeded(now: Date): void {
    const today = utcDateKey(now);
    if (today !== this.dateKey) {
      this.dateKey = today;
      this.usedCalls = 0;
    }
  }

  assertAvailable(now: Date = new Date()): void {
    this.rollDayIfNeeded(now);
    if (this.usedCalls >= this.dailyCap) {
      throw new HttpError(
        429,
        'Global daily Gemini API quota reached. Please try again tomorrow.',
        'DAILY_GEMINI_QUOTA_EXCEEDED',
        { retryAfterSeconds: secondsUntilNextUtcMidnight(now) },
      );
    }
  }

  recordCalls(count: number = 1, now: Date = new Date()): void {
    this.rollDayIfNeeded(now);
    this.usedCalls += count;
  }

  getUsage(now: Date = new Date()): { used: number; cap: number; remaining: number } {
    this.rollDayIfNeeded(now);
    return {
      used: this.usedCalls,
      cap: this.dailyCap,
      remaining: Math.max(0, this.dailyCap - this.usedCalls),
    };
  }
}
