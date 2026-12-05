export interface ClampTimeInput {
  requestedDeltaSec: number;
  nowMs: number;
  lastHeartbeatMs: number;
  startedAtMs: number;
  totalRecordedTimeSec: number;
  graceBufferSec?: number;
}

/**
 * Clamps client-reported time deltas against server wall-clock bounds
 * so clients cannot spoof inflated per-question durations.
 */
export function clampTimeDelta(input: ClampTimeInput): number {
  const {
    requestedDeltaSec,
    nowMs,
    lastHeartbeatMs,
    startedAtMs,
    totalRecordedTimeSec,
    graceBufferSec = 3,
  } = input;

  if (requestedDeltaSec <= 0) {
    return 0;
  }

  const elapsedSinceHeartbeatSec = Math.max(
    0,
    Math.ceil((nowMs - lastHeartbeatMs) / 1000) + graceBufferSec,
  );

  const totalElapsedAttemptSec = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  const remainingUnallocatedSec = Math.max(0, totalElapsedAttemptSec - totalRecordedTimeSec);

  return Math.max(
    0,
    Math.min(requestedDeltaSec, elapsedSinceHeartbeatSec, remainingUnallocatedSec),
  );
}
