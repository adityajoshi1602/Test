import { describe, it, expect } from 'vitest';
import { clampTimeDelta } from './timeClamp.js';

describe('clampTimeDelta', () => {
  it('clamps inflated client deltas to elapsed heartbeat + grace buffer', () => {
    const startedAtMs = 1_000_000;
    const lastHeartbeatMs = 1_010_000; // 10s in
    const nowMs = 1_015_000; // 5s since heartbeat, 15s total

    const clamped = clampTimeDelta({
      requestedDeltaSec: 5000,
      nowMs,
      lastHeartbeatMs,
      startedAtMs,
      totalRecordedTimeSec: 10,
      graceBufferSec: 3,
    });

    // elapsedSinceHeartbeat = 5 + 3 = 8, remainingUnallocated = 15 - 10 = 5 => min(5000, 8, 5) = 5
    expect(clamped).toBe(5);
  });

  it('returns 0 for negative or zero requested deltas', () => {
    expect(
      clampTimeDelta({
        requestedDeltaSec: -10,
        nowMs: 1_010_000,
        lastHeartbeatMs: 1_005_000,
        startedAtMs: 1_000_000,
        totalRecordedTimeSec: 0,
      }),
    ).toBe(0);
  });
});
