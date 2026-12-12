import test from 'node:test';
import assert from 'node:assert/strict';

import { attendanceTimesError } from '../src/shell-dashboard-actions.js';

const times = (value) => ({ checkIn: '', breakStart: '', breakEnd: '', checkOut: '', ...value });

test('attendance editor accepts empty, full and in-progress days', () => {
  assert.equal(attendanceTimesError(times({})), '');
  assert.equal(attendanceTimesError(times({ checkIn: '08:00' })), '');
  assert.equal(attendanceTimesError(times({ checkIn: '08:00', breakStart: '12:00' })), '', 'away right now');
  assert.equal(attendanceTimesError(times({ checkIn: '08:00', breakStart: '12:00', breakEnd: '13:00', checkOut: '17:00' })), '');
  assert.equal(attendanceTimesError(times({ checkIn: '20:00', breakStart: '23:30', breakEnd: '00:30', checkOut: '06:00' })), '', 'night shift');
});

test('attendance editor rejects what save_attendance_day would refuse', () => {
  assert.match(attendanceTimesError(times({ checkIn: '8:00' })), /ГГ:ХХ/);
  assert.match(attendanceTimesError(times({ checkOut: '17:00' })), /прийшов/);
  assert.match(attendanceTimesError(times({ checkIn: '08:00', breakEnd: '13:00' })), /відлучився/);
  assert.match(attendanceTimesError(times({ checkIn: '08:00', breakStart: '12:00', checkOut: '17:00' })), /повернувся/);
  assert.match(attendanceTimesError(times({ checkIn: '08:00', breakStart: '13:00', breakEnd: '12:00', checkOut: '17:00' })), /пізніше/);
  assert.match(attendanceTimesError(times({ checkIn: '08:00', breakStart: '12:00', breakEnd: '18:00', checkOut: '17:00' })), /до «Пішов»/);
});
