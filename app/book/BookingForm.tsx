'use client';
import { startTransition, useActionState, useState } from 'react';
import { AGE_MAX, AGE_MIN, CITIES, DURATIONS, EVENT_TYPES, MAX_BOOKING_DAYS, SLOT_STEP, addDays,
  fmtTime, type ServiceType } from '../../lib/rules.ts';
import { TERMS } from '../../lib/terms.ts';
import { submitBooking, type FormState } from './actions.ts';

export default function BookingForm({ minDay }: { minDay: string }) {
  const [state, send, sending] = useActionState<FormState, FormData>(submitBooking, { errors: {}, message: '' });
  const [serviceType, setServiceType] = useState<ServiceType>('hourly');
  const [day, setDay] = useState('');
  const [toDay, setToDay] = useState('');
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const [duration, setDuration] = useState(DURATIONS[0]);
  const [start, setStart] = useState('');
  const byDay = serviceType === 'day';
  const times = Array.from({ length: 1 + (1440 - duration) / SLOT_STEP }, (_, i) => i * SLOT_STEP);

  const err = (key: string) => state.errors[key] && <p className="err">{state.errors[key]}</p>;
  const field = (name: string, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <input id={name} name={name} aria-invalid={Boolean(state.errors[name])} {...props} />
      {err(name)}
    </div>
  );

  const timeSelect = (name: string, label: string, value: string, set: (v: string) => void, first: number) => (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <select id={name} name={name} value={value} onChange={(e) => set(e.target.value)}>
        <option value="" disabled>Choose…</option>
        {Array.from({ length: 1440 / SLOT_STEP }, (_, i) => first + i * SLOT_STEP).map((m) => (
          <option key={m} value={m}>{m === 1440 ? 'Midnight (end of day)' : fmtTime(m)}</option>
        ))}
      </select>
      {err(name)}
    </div>
  );

  return (
    // Submitted by hand so React does not clear the fields when the server rejects something.
    <form className="card" onSubmit={(e) => {
      e.preventDefault();
      const data = new FormData(e.currentTarget);
      startTransition(() => send(data));
    }}>
      <h2 className="bar-title">01 Child &amp; service details</h2>
      <fieldset className="field" style={{ border: 0, padding: 0, margin: '0 0 14px' }}>
        <legend style={{ fontWeight: 600, fontSize: '.85rem' }}>City</legend>
        <div className="slots">
          {CITIES.map((c) => (
            <label key={c}><input type="radio" name="city" value={c} />{c}</label>
          ))}
        </div>
        {err('city')}
      </fieldset>
      <div className="two">
        <div className="field">
          <label htmlFor="eventType">Occasion</label>
          <select id="eventType" name="eventType" defaultValue="">
            <option value="" disabled>Choose…</option>
            {EVENT_TYPES.map((e) => <option key={e}>{e}</option>)}
          </select>
          {err('eventType')}
        </div>
        {field('location', 'Where do you need us?', { placeholder: 'Venue name and area, or your home address', maxLength: 300 })}
      </div>
      <div className="two">
        {field('childNames', 'Child’s name', { maxLength: 200 })}
        {field('childAges', `Age (${AGE_MIN}–${AGE_MAX}; separate with commas)`, { placeholder: 'e.g. 3, 6' })}
      </div>
      <fieldset className="field" style={{ border: 0, padding: 0, margin: '0 0 14px' }}>
        <legend style={{ fontWeight: 600, fontSize: '.85rem' }}>Service type</legend>
        <div className="slots">
          {([['hourly', 'Hourly'], ['day', 'Day service']] as const).map(([value, label]) => (
            <label key={value}>
              <input type="radio" name="serviceType" value={value} checked={serviceType === value} onChange={() => setServiceType(value)} />{label}
            </label>
          ))}
        </div>
        {err('serviceType')}
      </fieldset>
      {byDay ? (
        <>
          <div className="two">
            {field('day', 'From date', { type: 'date', min: minDay, value: day, onChange: (e) => setDay(e.target.value) })}
            {field('toDay', `To date (up to ${MAX_BOOKING_DAYS} days)`, {
              type: 'date', min: day || minDay, max: day ? addDays(day, MAX_BOOKING_DAYS - 1) : undefined, value: toDay,
              onChange: (e) => setToDay(e.target.value),
            })}
          </div>
          <div className="two">
            {timeSelect('start', 'Daily start time', from, setFrom, 0)}
            {timeSelect('dayEnd', 'Daily end time', until, setUntil, SLOT_STEP)}
          </div>
        </>
      ) : (
        <>
          <div className="two">
            {field('day', 'Service date', { type: 'date', min: minDay, value: day, onChange: (e) => setDay(e.target.value) })}
            <div className="field">
              <label htmlFor="duration">Requested duration</label>
              <select id="duration" name="duration" value={duration} onChange={(e) => { setDuration(Number(e.target.value)); setStart(''); }}>
                {DURATIONS.map((d) => <option key={d} value={d}>{d / 60} {d === 60 ? 'hour' : 'hours'}</option>)}
              </select>
              {err('duration')}
            </div>
          </div>
          <fieldset className="field" style={{ border: 0, padding: 0, margin: '0 0 14px' }}>
            <legend style={{ fontWeight: 600, fontSize: '.85rem' }}>Service start time</legend>
            <select name="start" aria-label="Service start time" value={start} onChange={(e) => setStart(e.target.value)}>
              <option value="" disabled>Choose your preferred time…</option>
              {times.map((time) => <option key={time} value={time}>{fmtTime(time)}</option>)}
            </select>
            {err('start')}
          </fieldset>
        </>
      )}

      <h2 className="bar-title">02 Parent / guardian information</h2>
      <div className="two">
        {field('parentName', 'Parent / guardian name', { autoComplete: 'name' })}
        {field('phone', 'Mobile (WhatsApp)', { type: 'tel', autoComplete: 'tel' })}
        {field('address', 'Address (optional)', { maxLength: 300, autoComplete: 'street-address' })}
        {field('email', 'Email (optional)', { type: 'email', autoComplete: 'email' })}
        {field('emergencyName', 'Emergency contact name')}
        {field('emergencyPhone', 'Emergency number', { type: 'tel' })}
      </div>

      <h2 className="bar-title">03 Health &amp; care notes</h2>
      <div className="field">
        <label htmlFor="notes">Any health condition, allergy, medication, special need, or other information TLC should know:</label>
        <textarea id="notes" name="notes" rows={3} maxLength={1000} />
        {err('notes')}
      </div>

      <h2 className="bar-title">04 Terms &amp; conditions</h2>
      <div className="field">
        <p className="muted">Please read the following terms carefully before availing TLC services.</p>
        <ol className="terms">{TERMS.map((t) => <li key={t}>{t}</li>)}</ol>
        <label className="check">
          <input type="checkbox" name="consent" />
          I accept these terms. I am the child’s parent or guardian and I consent to TLC using these details to arrange and provide care.
        </label>
        {err('consent')}
      </div>
      <input className="hp" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" />
      <p className="muted">Your enquiry is saved when you submit. WhatsApp will open with all the form details, including your health and care notes. Review the message and tap Send to contact TLC.</p>
      {state.message && <p className="alert" role="alert">{state.message}</p>}
      <button disabled={sending}>{sending ? 'Sending…' : 'Submit enquiry & open WhatsApp'}</button>
      <p className="thanks">Thank you for trusting TLC with your little one! ♥</p>
    </form>
  );
}
