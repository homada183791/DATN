import { useEffect, useState, useSyncExternalStore } from 'react';
import { useContestsQuery } from '../api/contests';

/**
 * Trạng thái "đang ở chế độ Lockdown" dùng chung giữa màn hình làm bài thi và Layout.
 * Khi bật, Layout ẩn sidebar và thanh navbar để thí sinh chỉ thấy màn hình làm bài.
 */
let active = false;
const listeners = new Set<() => void>();

export function setLockdownActive(value: boolean) {
  if (active === value) return;
  active = value;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLockdownActive() {
  return useSyncExternalStore(subscribe, () => active, () => false);
}

export function useRegisteredContestLock() {
  const { data = [], isLoading } = useContestsQuery();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const boundaries = data
      .flatMap((contest) => [Date.parse(contest.startTime), Date.parse(contest.endTime)])
      .filter((timestamp) => Number.isFinite(timestamp) && timestamp > now);

    if (boundaries.length === 0) return;
    const delay = Math.min(Math.min(...boundaries) - now + 100, 2147483000);
    const timer = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [data, now]);

  const locked = data.some((contest) => {
    if (!contest.isRegistered) return false;
    const start = Date.parse(contest.startTime);
    const end = Date.parse(contest.endTime);
    return Number.isFinite(start) && Number.isFinite(end) && now >= start && now <= end;
  });

  const activeSupervisedContest = data.find((contest) => {
    if (!contest.isRegistered || contest.lockdownEnabled) return false;
    const start = Date.parse(contest.startTime);
    const end = Date.parse(contest.endTime);
    return Number.isFinite(start) && Number.isFinite(end) && now >= start && now <= end;
  });

  return { locked, isLoading, activeSupervisedContest };
}