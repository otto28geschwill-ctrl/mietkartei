import type { TimeSlot } from './appointments';

export type TimeWindow = { from: string; to: string };
export type PlanDay = { date: string; ranges: TimeWindow[] };
export type AppointmentPlan = { days: PlanDay[]; minutes: number; capacity: number };
export type Interval = { start: number; end: number };

export const dayMinutes = 24 * 60;
export const step = 5;
// Bound one submission to keep D1.batch well within statement/payload limits (~72 INSERT
// statements); the account-wide quota remains 10,000.
export const maxPlanSlots = 1_000;

export function clock(n: number) {
	return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
}

/** Also accept digits without the separator on numeric keyboards. Only an end may be 24:00. */
export function readClock(value: string, end = false): number | undefined {
	let text = value.trim().replace(/[.,]/g, ':');
	if (/^\d{1,2}$/.test(text)) text += ':00';
	text = text.replace(/^(\d{1,2})(\d{2})$/, '$1:$2');
	if (end && text === '24:00') return dayMinutes;
	if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(text)) return undefined;
	const [h, m] = text.split(':').map(Number);
	return h * 60 + m;
}

export function asWindow({ start, end }: Interval): TimeWindow {
	return { from: clock(start), to: clock(end) };
}

export function interval(range: TimeWindow): Interval {
	return { start: readClock(range.from) ?? NaN, end: readClock(range.to, true) ?? NaN };
}

export function durationError(minutes: number) {
	if (!Number.isInteger(minutes) || minutes < step || minutes > dayMinutes || minutes % step)
		return 'Wähle die Dauer in 5-Minuten-Schritten zwischen 5 und 1.440 Minuten.';
	return undefined;
}

function rangeError(ranges: Interval[], minutes: number) {
	if (!ranges.length) return 'Lege mindestens einen Zeitraum an.';
	let previous = 0;
	for (const { start, end } of ranges) {
		if (!Number.isFinite(start) || !Number.isFinite(end))
			return 'Gib eine gültige Uhrzeit ein, z. B. 15:30.';
		if (end <= start) return 'Das Ende muss nach dem Beginn liegen.';
		if (start < previous) return 'Die Zeiträume überschneiden sich.';
		if (end - start < minutes) return 'In diesen Zeitraum passt kein vollständiger Termin.';
		previous = end;
	}
	return undefined;
}

export function occupiedByDay(slots: TimeSlot[]) {
	const days = new Map<string, Interval[]>();
	for (const { startsAt, minutes } of slots) {
		const date = startsAt.slice(0, 10);
		const start = readClock(startsAt.slice(11, 16))!;
		const ranges = days.get(date) ?? [];
		ranges.push({ start, end: start + minutes });
		days.set(date, ranges);
	}
	return days;
}

/** Preserve the requested cadence across conflicts and restart it after each break. */
export function previewDay(ranges: TimeWindow[], minutes: number, busy: Interval[] = []) {
	const slots: Interval[] = [];
	let skipped = 0,
		rest = 0;
	const sorted = ranges.map(interval).sort((a, b) => a.start - b.start);
	const error = durationError(minutes) || rangeError(sorted, minutes);
	if (!error) {
		for (const { start, end } of sorted) {
			rest += (end - start) % minutes;
			for (let t = start; t + minutes <= end; t += minutes) {
				if (busy.some((b) => t < b.end && t + minutes > b.start)) skipped++;
				else slots.push({ start: t, end: t + minutes });
			}
		}
	}
	return { slots, skipped, rest, error };
}

export type Gesture = 'move' | 'start' | 'end' | 'draw';
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

/** Keep drag edits inside their original gap, even if the pointer crosses another interval. */
export function dragWindow(
	ranges: TimeWindow[],
	index: number,
	mode: Gesture,
	anchor: number,
	delta: number,
	minimum: number
) {
	const intervals = ranges.map(interval);
	const drawing = mode === 'draw';
	const origin = drawing ? { start: anchor, end: anchor } : intervals[index];
	let low = 0,
		high = dayMinutes;
	for (const other of intervals) {
		if (other === origin) continue;
		if (other.end <= origin.start) low = Math.max(low, other.end);
		else if (other.start >= origin.end) high = Math.min(high, other.start);
		else return;
	}
	if (high - low < minimum) return;
	const offset = Math.round(delta / step) * step;
	const { start, end } = origin;
	if (drawing) {
		if (!offset) return;
		const point = clamp(Math.round(anchor / step) * step, low, high);
		if (offset < 0) {
			const right = Math.max(point, low + minimum);
			return asWindow({ start: clamp(point + offset, low, right - minimum), end: right });
		}
		const left = Math.min(point, high - minimum);
		return asWindow({ start: left, end: clamp(point + offset, left + minimum, high) });
	}
	if (mode === 'start') return asWindow({ start: clamp(start + offset, low, end - minimum), end });
	if (mode === 'end') return asWindow({ start, end: clamp(end + offset, start + minimum, high) });
	const shift = clamp(offset, low - start, high - end);
	return asWindow({ start: start + shift, end: end + shift });
}
