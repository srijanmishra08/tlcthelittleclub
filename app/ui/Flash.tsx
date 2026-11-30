'use client';
import { useEffect, useState } from 'react';

/** Shows the `?ok=` message an action redirected with, then takes it out of the address. */
export default function Flash() {
  const [message, setMessage] = useState('');
  useEffect(() => {
    const url = new URL(window.location.href);
    const ok = url.searchParams.get('ok');
    if (!ok) return;
    setMessage(ok);
    url.searchParams.delete('ok');
    window.history.replaceState(null, '', url);
  }, []);
  return message ? <p className="flash" role="status">{message}</p> : null;
}
