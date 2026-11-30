import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getByToken } from '../../../lib/bookings.ts';
import { db } from '../../../lib/server.ts';
import { TERMS } from '../../../lib/terms.ts';
import { Tag, when } from '../../ui/parts.tsx';

// The address of this page is its only protection, so keep it out of search engines and referrers.
export const metadata: Metadata = {
  title: 'Your booking – The Little Club', robots: { index: false, follow: false }, referrer: 'no-referrer',
};

const NEXT: Record<string, string> = {
  requested: 'We have your request and are finding a caregiver.',
  staff_accepted: 'A caregiver is available. Our manager is reviewing your request.',
  manager_accepted: 'Approved. Please pay the advance to confirm your booking.',
  confirmed: 'Your booking is confirmed. See you then.',
  completed: 'Thank you for choosing TLC.',
  declined: 'We are sorry, we could not take this booking.',
  cancelled: 'This booking was cancelled.',
};

export default async function Status({ params }: { params: Promise<{ token: string }> }) {
  const b = await getByToken(await db(), (await params).token);
  if (!b) notFound();
  const wa = `https://wa.me/919630173001?text=${encodeURIComponent(`Hi TLC! Advance paid for booking #${b.id} (${when(b)}). Screenshot attached.`)}`;
  return (
    <>
      <nav className="bar"><strong>The Little Club</strong></nav>
      <main className="narrow">
        <h1>Booking #{b.id}</h1>
        <p><Tag status={b.status} /></p>
        <p>{NEXT[b.status]}</p>
        <div className="card">
          <dl>
            <dt>When</dt><dd>{when(b)}</dd>
            <dt>Occasion</dt><dd>{b.event_type}</dd>
            <dt>Where</dt><dd>{b.location}, {b.city}</dd>
            <dt>Children</dt><dd>age {b.child_ages.join(', ')}</dd>
            <dt>Fee</dt><dd>₹{b.total} (advance ₹{b.advance})</dd>
          </dl>
        </div>
        {b.status === 'manager_accepted' && (
          <div className="card">
            <h3>Pay ₹{b.advance} by UPI</h3>
            {process.env.HAS_UPI_QR
              ? <p><img className="qr" src="/upi-qr.png" alt="UPI QR code for paying The Little Club" /></p>
              : <p className="muted">We will send you the payment QR on WhatsApp.</p>}
            <p>After paying, send us the screenshot. We confirm once we see the money.</p>
            <a className="btn" href={wa} target="_blank" rel="noopener noreferrer">Send screenshot on WhatsApp</a>
          </div>
        )}
        <details className="card">
          <summary>Terms you accepted</summary>
          <ol className="terms">{TERMS.map((t) => <li key={t}>{t}</li>)}</ol>
        </details>
        <p className="muted">Keep this page’s link to check your booking.</p>
      </main>
    </>
  );
}
