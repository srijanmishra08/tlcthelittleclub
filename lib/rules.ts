// Pure booking rules. No database, no framework: safe to import anywhere.
// All times are India time: a day is 'YYYY-MM-DD', a time is minutes after midnight.
import { UserError } from './errors.ts';

export const EVENT_TYPES = [
  'Kitty party', 'Wedding or function', 'Birthday party', 'Dining out', 'Meeting', 'At home', 'Other',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const CITIES = ['Raipur', 'Delhi'] as const;
export type City = (typeof CITIES)[number];
/** Hourly packages, in minutes. */
export const DURATIONS = [60, 120, 180, 240, 300];
export const SERVICE_TYPES = ['hourly', 'day'] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];
export const MAX_BOOKING_DAYS = 20;

// Rupees per child, by minutes. null: rates not announced yet, so the city cannot be booked.
const RATES: Record<City, Record<number, number> | null> = {
  Raipur: { 60: 499, 120: 899, 180: 1399, 240: 1899, 300: 2399 },
  Delhi: null,
};

// Day service, rupees per child per day: one price for a single day, a lower one for two or more.
const DAY_RATES: Record<City, { single: number; each: number } | null> = {
  Raipur: { single: 3000, each: 2700 },
  Delhi: null,
};

export const isCity = (value: string): value is City => (CITIES as readonly string[]).includes(value);
export const hasPricing = (city: City) => RATES[city] !== null;
export const SLOT_STEP = 30;
export const MIN_NOTICE_MIN = 120;
export const MAX_DAYS_AHEAD = 60;
export const MAX_CHILDREN = 6;
export const CHILDREN_PER_STAFF = 2;
export const AGE_MIN = 2;
export const AGE_MAX = 8;
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const STATUS_LABEL: Record<string, string> = {
  requested: 'Waiting for caregiver',
  staff_accepted: 'Waiting for manager',
  manager_accepted: 'Awaiting advance',
  confirmed: 'Confirmed',
  completed: 'Completed',
  declined: 'Declined',
  cancelled: 'Cancelled',
};

export function priceFor(city: City, duration: number, children: number): number {
  const rate = RATES[city]?.[duration];
  if (!rate) throw new Error(`No ${city} package for ${duration} minutes`);
  return rate * children;
}

export function dayPriceFor(city: City, days: number, children: number): number {
  const rate = DAY_RATES[city];
  if (!rate || days < 1 || days > MAX_BOOKING_DAYS) throw new Error(`No ${city} day rate for ${days} days`);
  return (days === 1 ? rate.single : rate.each * days) * children;
}

export const advanceFor = (total: number) => Math.ceil(total / 2);

export const staffNeeded = (children: number) => Math.ceil(children / CHILDREN_PER_STAFF);

export function istNow(at: Date = new Date()): { day: string; min: number } {
  const ist = new Date(at.getTime() + 330 * 60_000);
  return { day: ist.toISOString().slice(0, 10), min: ist.getUTCHours() * 60 + ist.getUTCMinutes() };
}

const utc = (day: string) => new Date(`${day}T00:00:00Z`);

export function isDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const d = utc(day);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

export const weekdayOf = (day: string) => utc(day).getUTCDay();

/** Days from `from` to `to`, counting both. */
export const daysBetween = (from: string, to: string) => Math.round((utc(to).getTime() - utc(from).getTime()) / 86_400_000) + 1;

export function addDays(day: string, n: number): string {
  const d = utc(day);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function fmtTime(min: number): string {
  const h = Math.floor(min / 60) % 24;
  return `${h % 12 || 12}:${String(min % 60).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

export const fmtDay = (day: string) =>
  utc(day).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export function noticeOk(day: string, start: number, now: { day: string; min: number }): boolean {
  if (day < now.day || day > addDays(now.day, MAX_DAYS_AHEAD)) return false;
  const daysAway = (utc(day).getTime() - utc(now.day).getTime()) / 86_400_000;
  return daysAway * 1440 + start - now.min >= MIN_NOTICE_MIN;
}

function phoneDigits(raw: string): string | null {
  const digits = raw.replace(/[\s\-()]/g, '').replace(/^(\+91|91(?=\d{10}$)|0(?=\d{10}$))/, '');
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

export type BookingInput = {
  serviceType: ServiceType; endDay: string; eventType: EventType; city: City; location: string; childNames: string; day: string; start: number; duration: number; childAges: number[];
  parentName: string; phone: string; email: string; emergencyName: string; emergencyPhone: string;
  address: string; notes: string;
};

export type ParseResult =
  | { ok: true; value: BookingInput }
  | { ok: false; errors: Record<string, string> };

export function parseBookingInput(raw: Record<string, unknown>): ParseResult {
  const errors: Record<string, string> = {};
  const text = (key: string, max = 200) => {
    const v = typeof raw[key] === 'string' ? (raw[key] as string).trim() : '';
    if (v.length > max) errors[key] = `Keep this under ${max} characters.`;
    return v;
  };

  const eventType = text('eventType');
  if (!(EVENT_TYPES as readonly string[]).includes(eventType)) errors.eventType = 'Choose the occasion.';

  const city = text('city');
  if (!isCity(city)) errors.city = 'Choose your city.';

  const location = text('location', 300);
  if (!location) errors.location = 'Tell us where you need us.';
  const childNames = text('childNames', 200);
  if (!childNames) errors.childNames = 'Add your child’s name.';

  const day = text('day');
  if (!isDay(day)) errors.day = 'Choose a date.';

  const serviceType = text('serviceType');
  if (!(SERVICE_TYPES as readonly string[]).includes(serviceType)) errors.serviceType = 'Choose hourly or day service.';

  const start = Number(text('start') || NaN);
  if (!Number.isInteger(start) || start < 0 || start >= 1440 || start % SLOT_STEP) errors.start = 'Choose a start time.';

  // Hourly: one date and a package. Day: a date range and the same start and end time every day.
  let endDay = day;
  let duration = Number(text('duration'));
  if (serviceType === 'day') {
    endDay = text('toDay');
    if (!isDay(endDay) || (isDay(day) && (endDay < day || daysBetween(day, endDay) > MAX_BOOKING_DAYS))) {
      errors.toDay = `Choose a last date, at most ${MAX_BOOKING_DAYS} days in one booking.`;
    }
    const dayEnd = Number(text('dayEnd') || NaN);
    if (!Number.isInteger(dayEnd) || dayEnd > 1440 || dayEnd % SLOT_STEP || !(dayEnd > start)) {
      errors.dayEnd = 'Choose an end time after the start time.';
    }
    duration = dayEnd - start;
  } else if (!DURATIONS.includes(duration)) {
    errors.duration = 'Choose how many hours.';
  }

  if (start + duration > 1440) errors.start = 'Choose a start time that fits within the day.';

  const childAges = text('childAges').split(/[,\s]+|and/).filter(Boolean).map(Number);
  if (!childAges.length || childAges.length > MAX_CHILDREN
    || childAges.some((a) => !Number.isInteger(a) || a < AGE_MIN || a > AGE_MAX)) {
    errors.childAges = `List 1 to ${MAX_CHILDREN} ages between ${AGE_MIN} and ${AGE_MAX}, e.g. 3, 6.`;
  }

  const parentName = text('parentName', 80);
  if (!parentName) errors.parentName = 'Add your name.';
  const emergencyName = text('emergencyName', 80);
  if (!emergencyName) errors.emergencyName = 'Add an emergency contact name.';

  const phone = phoneDigits(text('phone'));
  if (!phone) errors.phone = 'Enter a 10-digit mobile number.';
  const emergencyPhone = phoneDigits(text('emergencyPhone'));
  if (!emergencyPhone) errors.emergencyPhone = 'Enter a 10-digit mobile number.';

  const email = text('email').toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Enter a valid email address.';

  const address = text('address', 300);
  const notes = text('notes', 1000);
  if (!text('consent')) errors.consent = 'Please accept the terms and give consent to send your enquiry.';

  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      serviceType: serviceType as ServiceType, endDay, eventType: eventType as EventType, city: city as City, location, childNames, day, start, duration, childAges, parentName, phone: phone!, email,
      emergencyName, emergencyPhone: emergencyPhone!, address, notes,
    },
  };
}

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Reads from0..from6 / to0..to6 ('HH:MM', Sunday = 0). A blank pair means not available. */
export function parseWeekly(get: (key: string) => string) {
  const rows: { weekday: number; start: number; end: number }[] = [];
  for (let weekday = 0; weekday < 7; weekday++) {
    const from = get(`from${weekday}`);
    const to = get(`to${weekday}`);
    if (!from && !to) continue;
    if (!from || !to) throw new UserError(`Fill both times for ${WEEKDAYS[weekday]}, or neither.`);
    rows.push({ weekday, start: minutes(from), end: minutes(to) || 1440 });
  }
  return rows;
}
