'use client';

import { useState, useEffect } from 'react';
import { useLanguage } from '@/lib/context/LanguageContext';
import { formatCairoClockDate, formatCairoClockTime } from '@/lib/utils/dateUtils';

interface CairoTimeState {
  timeStr: string;
  dateStr: string;
  isSynced: boolean;
  rawDate: Date;
  isReady: boolean;
}

const PLACEHOLDER_TIME = '--:--';
const PLACEHOLDER_DATE = '—';

function readClockNow(offsetMs: number | null): Date {
  if (offsetMs !== null) {
    return new Date(performance.now() + offsetMs);
  }
  return new Date();
}

function msUntilNextMinute(date: Date): number {
  const remainder = date.getTime() % 60_000;
  return remainder === 0 ? 60_000 : 60_000 - remainder;
}

export function useCairoTime(): CairoTimeState {
  const { isRtl } = useLanguage();
  // Offset in milliseconds between client performance clock and server Cairo epoch
  const [offsetMs, setOffsetMs] = useState<number | null>(null);
  // Keep SSR and the first client render identical. Live clock values start after mount.
  const [now, setNow] = useState<Date | null>(null);
  const [isSynced, setIsSynced] = useState<boolean>(false);
  const isReady = now !== null;

  useEffect(() => {
    let isMounted = true;
    setNow(new Date());

    const syncWithServer = async () => {
      try {
        const clientReqTime = performance.now();
        const res = await fetch('/api/time', { cache: 'no-store' });
        if (!res.ok) throw new Error('Time API failed');
        const data = await res.json();
        const clientResTime = performance.now();
        const roundTripMs = clientResTime - clientReqTime;

        // Estimate server time adjusted for round-trip latency
        const estimatedServerEpoch = data.serverEpoch + roundTripMs / 2;
        const currentPerf = performance.now();
        const computedOffset = estimatedServerEpoch - currentPerf;

        if (isMounted) {
          setOffsetMs(computedOffset);
          setIsSynced(true);
          setNow(new Date(currentPerf + computedOffset));
        }
      } catch (e) {
        console.warn('Network time sync fallback to local timezone:', e);
        if (isMounted) {
          setIsSynced(false);
        }
      }
    };

    syncWithServer();

    // Re-sync with server every 10 minutes to prevent clock drift
    const syncInterval = setInterval(syncWithServer, 10 * 60 * 1000);

    return () => {
      isMounted = false;
      clearInterval(syncInterval);
    };
  }, []);

  useEffect(() => {
    if (!isReady) return;

    let intervalId: ReturnType<typeof setInterval> | undefined;

    const tick = () => setNow(readClockNow(offsetMs));

    const timeoutId = setTimeout(() => {
      tick();
      intervalId = setInterval(tick, 60_000);
    }, msUntilNextMinute(readClockNow(offsetMs)));

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
      if (intervalId) clearInterval(intervalId);
    };
  }, [isReady, offsetMs]);

  return {
    timeStr: now ? formatCairoClockTime(now, isRtl) : PLACEHOLDER_TIME,
    dateStr: now ? formatCairoClockDate(now, isRtl) : PLACEHOLDER_DATE,
    isSynced,
    rawDate: now ?? new Date(0),
    isReady,
  };
}
