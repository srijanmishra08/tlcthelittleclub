'use client';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';

/**
 * Shows the `?ok=` message an action redirected with, then takes it out of the address. Watches the
 * address rather than reading it once: after an action on the same page this stays mounted.
 */
export default function Flash() {
  const params = useSearchParams();
  const ok = params.get('ok');
  const failed = params.has('error');
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (failed) setMessage('');
    if (!ok) return;
    setMessage(ok);
    const url = new URL(window.location.href);
    url.searchParams.delete('ok');
    window.history.replaceState(null, '', url);
  }, [ok, failed]);
  return message ? <p className="flash" role="status">{message}</p> : null;
}
