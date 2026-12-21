import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getByToken } from '../../../lib/bookings.ts';
import { db } from '../../../lib/server.ts';
import { when } from '../../ui/parts.tsx';

export const metadata: Metadata = {
  title: 'Your enquiry – The Little Club', robots: { index: false, follow: false }, referrer: 'no-referrer',
};

export default async function Status({ params }: { params: Promise<{ token: string }> }) {
  const b = await getByToken(await db(), (await params).token);
  if (!b) notFound();
  const message = `Hi TLC! I'd like to discuss my childcare request #${b.id} (${when(b)}).`;
  return (
    <>
      <nav className="bar"><strong>The Little Club</strong></nav>
      <main className="narrow">
        <h1>Enquiry #{b.id}</h1>
        <p>Your details have been received. Get in touch with TLC on WhatsApp to discuss your request.</p>
        <div className="card">
          <dl>
            <dt>When</dt><dd>{when(b)}</dd>
            <dt>Occasion</dt><dd>{b.event_type}</dd>
            <dt>Where</dt><dd>{b.location}, {b.city}</dd>
          </dl>
        </div>
        <a className="btn" href={`https://wa.me/919630173001?text=${encodeURIComponent(message)}`}>Contact TLC on WhatsApp</a>
      </main>
    </>
  );
}
