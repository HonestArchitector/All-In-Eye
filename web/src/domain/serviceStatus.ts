import type { Service } from "./types.ts";

export interface ServiceActivityStatus {
  isActive: boolean;
  label: "Active" | "Idle";
}

const DEFAULT_ACTIVE_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Pure helper determining whether a service is currently Active based on its lastSeen timestamp.
 */
export function getServiceActivityStatus(
  service: Pick<Service, "lastSeen" | "source">,
  nowMs: number = Date.now(),
  activeWindowMs: number = DEFAULT_ACTIVE_WINDOW_MS
): ServiceActivityStatus {
  if (!service.lastSeen) {
    return { isActive: true, label: "Active" };
  }
  const seenMs = Date.parse(service.lastSeen);
  if (Number.isNaN(seenMs)) {
    return { isActive: true, label: "Active" };
  }
  const isActive = nowMs - seenMs <= activeWindowMs;
  return isActive ? { isActive: true, label: "Active" } : { isActive: false, label: "Idle" };
}
