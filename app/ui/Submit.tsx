'use client';
import { useFormStatus } from 'react-dom';

/**
 * A form's submit button that shows it is working and cannot be pressed twice. With `confirm`,
 * asks first, for actions that are hard to undo.
 */
export default function Submit({ children, className, confirm }:
  { children: React.ReactNode; className?: string; confirm?: string }) {
  const { pending } = useFormStatus();
  return (
    <button className={className} disabled={pending} aria-busy={pending}
      onClick={(e) => { if (confirm && !window.confirm(confirm)) e.preventDefault(); }}>
      {pending ? 'Working…' : children}
    </button>
  );
}
