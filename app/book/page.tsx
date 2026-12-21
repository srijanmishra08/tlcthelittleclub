import type { Metadata } from 'next';
import { istNow } from '../../lib/rules.ts';
import BookingForm from './BookingForm.tsx';

export const metadata: Metadata = { title: 'Childcare enquiry – The Little Club' };

export default function Book() {
  const today = istNow().day;
  return (
    <>
      <nav className="bar"><strong><a href="/" style={{ textDecoration: 'none' }}>The Little Club</a></strong></nav>
      <main className="narrow">
        <header className="form-head">
          <img src="/assets/tlc-logo.png" alt="TLC, The Little Club" width="220" />
          <h1>Parent Consent Form</h1>
          <p className="muted"><em>A few details to help us care for your little one</em></p>
          <p className="muted">Submit your enquiry and continue on WhatsApp to discuss your childcare needs.</p>
        </header>
        <BookingForm minDay={today} />
        <p className="muted thanks">THE LITTLE CLUB • Happy Kids. Happier Parents.</p>
      </main>
    </>
  );
}
