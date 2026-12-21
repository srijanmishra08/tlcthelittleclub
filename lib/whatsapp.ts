import { fmtDay, fmtTime, type BookingInput } from './rules.ts';
import { TERMS_VERSION } from './terms.ts';

export function enquiryWhatsAppUrl(id: number, input: BookingInput): string {
  const message = [
    `Hi TLC! I'd like to enquire about childcare (Enquiry #${id}).`,
    `City: ${input.city}`,
    `Occasion: ${input.eventType}`,
    `Location: ${input.location}`,
    `Service: ${input.serviceType === 'day' ? 'Day service' : 'Hourly'}`,
    `From date: ${fmtDay(input.day)}`,
    ...(input.serviceType === 'day' ? [`To date: ${fmtDay(input.endDay)}`] : []),
    `Preferred time: ${fmtTime(input.start)} – ${fmtTime(input.start + input.duration)} (IST)`,
    `Duration: ${input.duration} minutes${input.serviceType === 'day' ? ' per day' : ''}`,
    `Child name(s): ${input.childNames}`,
    `Child age(s): ${input.childAges.join(', ')}`,
    `Parent/guardian: ${input.parentName}`,
    `Mobile: +91${input.phone}`,
    `Email: ${input.email || 'Not provided'}`,
    `Address: ${input.address || 'Not provided'}`,
    `Emergency contact: ${input.emergencyName} (+91${input.emergencyPhone})`,
    `Health & care notes: ${input.notes || 'None provided'}`,
    `Consent: Terms accepted (version ${TERMS_VERSION})`,
  ].join('\n');
  return `https://wa.me/919630173001?text=${encodeURIComponent(message)}`;
}
