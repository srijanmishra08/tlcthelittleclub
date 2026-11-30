'use client';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

const EVERY_MS = 10_000;

/**
 * Keeps a dashboard current without a reload: asks for the change marker every few seconds while the
 * tab is visible, and re-renders the page only when it moves. Typed-in form fields are left alone.
 */
export default function AutoRefresh() {
  const router = useRouter();
  useEffect(() => {
    let seen: number | null = null;
    let stopped = false;
    const check = async () => {
      if (stopped || document.visibilityState !== 'visible') return;
      try {
        const r = await fetch('/api/changes', { cache: 'no-store' });
        if (r.status === 401) { stopped = true; return; }
        if (!r.ok) return;
        const { v } = await r.json();
        if (seen !== null && v !== seen) router.refresh();
        seen = v;
      } catch { /* offline: try again next time */ }
    };
    check();
    const timer = setInterval(check, EVERY_MS);
    document.addEventListener('visibilitychange', check);
    return () => { stopped = true; clearInterval(timer); document.removeEventListener('visibilitychange', check); };
  }, [router]);
  return null;
}
