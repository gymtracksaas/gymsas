import { describe, expect, it } from 'vitest';
import { scheduleDay } from './staff-schedule.service.js';
describe('schedule date', () => {
  it.each(['2027-01-04', '2027-03-28', '2028-02-29'])(
    'accepts wall date %s',
    (day) => expect(scheduleDay(day)).toBe(day),
  );
  it.each(['2027-02-29', '2027-13-01', '2027-01-04T00:00:00Z', null])(
    'rejects impossible date %s',
    (day) => expect(() => scheduleDay(day)).toThrow(),
  );
});
