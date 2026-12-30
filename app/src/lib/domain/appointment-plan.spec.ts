import { describe, expect, it } from 'vitest';
import {
	asWindow,
	clock,
	dragWindow,
	interval,
	occupiedByDay,
	previewDay,
	readClock
} from './appointment-plan';
import { calendarEvent, slotLabel } from './appointments';

const morning = { from: '09:00', to: '12:00' };
const afternoon = { from: '15:00', to: '18:00' };

describe('appointment plan', () => {
	it('reads German wall times, including compact keyboard input and the end of day', () => {
		expect(['9', '915', '09.15', '0915', '9:15', '9,15'].map((t) => readClock(t))).toEqual([
			540, 555, 555, 555, 555, 555
		]);
		expect(readClock('24:00')).toBeUndefined();
		expect(readClock('24:01', true)).toBeUndefined();
		expect(readClock('2400', true)).toBe(1440);
		expect(clock(1440)).toBe('24:00');
		expect(asWindow(interval(morning))).toEqual(morning);
		expect(slotLabel({ startsAt: '2027-01-08T00:00', minutes: 1440 })).toContain('00:00–24:00');
		expect(
			calendarEvent({
				prodId: 'test',
				uid: 'a',
				summary: 'Wartung',
				startsAt: '2027-01-08T00:00',
				minutes: 1440
			})
		).toContain('DTEND:20270109T000000');
	});

	it('sorts disjoint intervals, keeps breaks and counts partial overlaps only once', () => {
		const busy = occupiedByDay([
			{ startsAt: '2027-01-08T09:10', minutes: 15 },
			{ startsAt: '2027-01-08T09:25', minutes: 5 },
			{ startsAt: '2027-01-09T15:00', minutes: 20 }
		]);
		const result = previewDay([afternoon, morning], 35, busy.get('2027-01-08'));
		expect(result.skipped).toBe(1);
		expect(result.rest).toBe(10);
		expect(result.slots.map((s) => clock(s.start))).toEqual([
			'09:35',
			'10:10',
			'10:45',
			'11:20',
			'15:00',
			'15:35',
			'16:10',
			'16:45',
			'17:20'
		]);
		expect(previewDay([morning], 15, busy.get('2027-01-08')).skipped).toBe(2);
		expect(previewDay([], 15).error).toBeDefined();
		expect(previewDay([morning, afternoon], 0).slots).toEqual([]);
	});

	it('moves and resizes on a five minute grid without jumping past neighbours', () => {
		const ranges = [morning, afternoon];
		const move = (i: number, dx: number) => dragWindow(ranges, i, 'move', 0, dx, 15);
		expect(move(0, -999)).toEqual({ from: '00:00', to: '03:00' });
		expect(move(1, 999)).toEqual({ from: '21:00', to: '24:00' });
		expect(move(0, 59)).toEqual({ from: '10:00', to: '13:00' });
		expect(move(0, 999)).toEqual({ from: '12:00', to: '15:00' });
		expect(dragWindow(ranges, 0, 'start', 0, 999, 15)).toEqual({ from: '11:45', to: '12:00' });
		expect(dragWindow(ranges, 1, 'end', 0, -999, 15)).toEqual({ from: '15:00', to: '15:15' });
		expect(dragWindow(ranges, 1, 'start', 0, -999, 15)).toEqual({ from: '12:00', to: '18:00' });
		expect(dragWindow(ranges, 0, 'end', 0, 999, 15)).toEqual({ from: '09:00', to: '15:00' });
		expect(ranges).toEqual([morning, afternoon]);
	});

	it('draws a new range in either direction, bounded by the containing gap', () => {
		const draw = (anchor: number, dx: number, min = 15) =>
			dragWindow([morning, afternoon], 2, 'draw', anchor, dx, min);
		expect(draw(600, 60)).toBeUndefined();
		expect(draw(780, 1)).toBeUndefined();
		expect(draw(780, 60, 185)).toBeUndefined();
		expect(draw(780, 240)).toEqual({ from: '13:00', to: '15:00' });
		expect(draw(780, -240)).toEqual({ from: '12:00', to: '13:00' });
		expect(draw(1439, 25)).toEqual({ from: '23:45', to: '24:00' });
		expect(draw(1, -25)).toEqual({ from: '00:00', to: '00:15' });
	});
});
