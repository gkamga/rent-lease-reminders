import assert from 'node:assert/strict';
import test from 'node:test';
import { runtime, plain } from './helpers/apps-script.mjs';

/**
 * INC-06 calendar and time-zone matrix. Every expected value is a date-only
 * string; no test relies on the machine's local time zone.
 */

function context() {
  return runtime().context;
}

const upcomingCases = [
  ['2026-11', '2026-11-25'],
  ['2026-12', '2026-12-26'],
  ['2027-01', '2027-01-26'],
  ['2027-02', '2027-02-23'],
  ['2028-02', '2028-02-24'],
  ['2027-04', '2027-04-25'],
];

for (const [period, expected] of upcomingCases) {
  test(`upcoming rent date for ${period} is ${expected}`, () => {
    assert.equal(context().upcomingRentDateForMonth_(period), expected);
  });
}

const renewalCases = [
  // Approved acceptance examples (FR-06).
  ['2027-03-01', '2026-12-01'],
  ['2027-03-15', '2026-12-15'],
  ['2027-03-31', '2026-12-31'],
  ['2027-04-30', '2027-01-30'],
  ['2027-05-31', '2027-02-28'],
  ['2028-05-31', '2028-02-29'],
  ['2027-08-31', '2027-05-31'],
  ['2027-01-31', '2026-10-31'],
  // Ordinary dates and year boundaries.
  ['2027-01-20', '2026-10-20'],
  ['2027-01-15', '2026-10-15'],
  ['2027-02-15', '2026-11-15'],
  ['2027-06-30', '2027-03-30'],
  ['2027-12-31', '2027-09-30'],
  // Target-month day clamping (30-day months, February, leap February).
  ['2027-07-31', '2027-04-30'],
  ['2028-04-30', '2028-01-30'],
  ['2028-02-29', '2027-11-29'],
  ['2027-05-30', '2027-02-28'],
  // Daylight-saving transition dates resolve as date-only calendar math.
  ['2027-03-14', '2026-12-14'],
  ['2027-11-07', '2027-08-07'],
];

for (const [endDate, expected] of renewalCases) {
  test(`renewal reminder for ${endDate} is ${expected}`, () => {
    assert.equal(context().renewalReminderDate_(endDate), expected);
  });
}

test('the overdue workflow date is the sixth', () => {
  const ctx = context();
  assert.equal(ctx.dayOfMonth_('2026-12-06'), 6);
  assert.deepEqual(plain(ctx.determineDueNoticeTypes_('2026-12-06', [])), ['OVERDUE_RENT']);
});

test('next scheduled dates reuse the accepted reminder rules', () => {
  const ctx = context();
  const leases = [{ lease_id: 'L-001', status: 'ACTIVE', end_date: '2027-05-06' }];
  assert.equal(
    ctx.nextScheduledDateForNoticeType_('UPCOMING_RENT', '2026-11-22', leases, 400),
    '2026-11-25'
  );
  assert.equal(
    ctx.nextScheduledDateForNoticeType_('OVERDUE_RENT', '2026-11-22', leases, 400),
    '2026-12-06'
  );
  assert.equal(
    ctx.nextScheduledDateForNoticeType_('LEASE_RENEWAL', '2026-11-22', leases, 400),
    '2027-02-06'
  );
  assert.deepEqual(
    plain(ctx.nextScheduledDatesForNoticeTypes_('2026-11-22', leases, 400)),
    {
      UPCOMING_RENT: '2026-11-25',
      OVERDUE_RENT: '2026-12-06',
      LEASE_RENEWAL: '2027-02-06',
    }
  );
  assert.deepEqual(
    plain(ctx.nextScheduledNotice_('2026-11-22', leases, 400)),
    { date: '2026-11-25', notice_types: ['UPCOMING_RENT'] }
  );
});

test('a notice type with no date in the horizon returns null', () => {
  const ctx = context();
  assert.equal(ctx.nextScheduledDateForNoticeType_('LEASE_RENEWAL', '2026-11-22', [], 400), null);
  assert.deepEqual(
    plain(ctx.nextScheduledNotice_('2026-11-22', [], 0)),
    { date: null, notice_types: [] }
  );
});

test('two workflows due on one date are returned independently', () => {
  const ctx = context();
  const leases = [{ lease_id: 'L-001', status: 'ACTIVE', end_date: '2027-06-06' }];
  assert.deepEqual(
    plain(ctx.determineDueNoticeTypes_('2027-03-06', leases)).sort(),
    ['LEASE_RENEWAL', 'OVERDUE_RENT']
  );
});

test('calendar-month subtraction is not a fixed-day interval', () => {
  const ctx = context();
  // Three calendar months before 31 May 2027 is 28 February, not 2 March.
  assert.equal(ctx.renewalReminderDate_('2027-05-31'), '2027-02-28');
  assert.equal(ctx.addDaysToDateOnly_('2027-05-31', -90), '2027-03-02');
  assert.notEqual(ctx.renewalReminderDate_('2027-05-31'),
    ctx.addDaysToDateOnly_('2027-05-31', -90));
});

test('subtracting three months from an end date is not always the inverse of adding three to today', () => {
  const ctx = context();
  const today = '2026-12-01';
  // Adding three months to today lands on 2027-03-01 ...
  assert.equal(ctx.addMonthsToDateOnly_(today, 3), '2027-03-01');
  // ... but a lease ending 2027-03-31 has its reminder on 2026-12-31, not today,
  // even though it is inside a naive "three months ahead" window boundary.
  assert.equal(ctx.renewalReminderDate_('2027-03-31'), '2026-12-31');
  assert.notEqual(ctx.renewalReminderDate_('2027-03-31'), today);
  // Month-end clamping is asymmetric too: 30 Nov + 3 months clamps to 28 Feb,
  // but 28 Feb - 3 months is 28 Nov, not 30 Nov.
  assert.equal(ctx.addMonthsToDateOnly_('2026-11-30', 3), '2027-02-28');
  assert.equal(ctx.renewalReminderDate_('2027-02-28'), '2026-11-28');
});

test('the upcoming target crosses a year boundary', () => {
  const ctx = context();
  assert.equal(ctx.upcomingRentTargetPeriod_('2026-12-26'), '2027-01');
  assert.equal(ctx.overdueTargetPeriod_('2026-12-06'), '2026-12');
});

test('DST instants resolve to the correct property-local calendar date', () => {
  const ctx = context();
  // 2026-11-01: clocks fall back at 02:00 America/New_York.
  assert.equal(ctx.propertyLocalDateForInstant_('2026-11-01T05:30:00Z', 'America/New_York'), '2026-11-01');
  assert.equal(ctx.propertyLocalDateForInstant_('2026-11-01T06:30:00Z', 'America/New_York'), '2026-11-01');
  assert.equal(ctx.propertyLocalDateForInstant_('2026-11-02T04:30:00Z', 'America/New_York'), '2026-11-01');
  assert.equal(ctx.propertyLocalDateForInstant_('2026-11-02T05:30:00Z', 'America/New_York'), '2026-11-02');
  // 2027-03-14: clocks spring forward at 02:00 America/New_York.
  assert.equal(ctx.propertyLocalDateForInstant_('2027-03-14T06:30:00Z', 'America/New_York'), '2027-03-14');
  assert.equal(ctx.propertyLocalDateForInstant_('2027-03-14T07:30:00Z', 'America/New_York'), '2027-03-14');
});

test('an invalid date or invalid lease end is reported, not guessed', () => {
  const ctx = context();
  assert.equal(ctx.upcomingRentDateForMonth_('2026-13'), null);
  assert.equal(ctx.renewalReminderDate_('2027-02-30'), null);
  assert.equal(ctx.addMonthsToDateOnly_('not-a-date', -2), null);
  assert.deepEqual(plain(ctx.determineDueNoticeTypes_('2026-02-30', [])), []);
});

test('time zone resolution prefers APP_TIME_ZONE, then Settings, then script', () => {
  const ctx = context();
  assert.equal(ctx.resolveNotificationTimeZone_({
    appTimeZone: 'America/New_York', settingsTimeZone: 'UTC', scriptTimeZone: 'UTC',
  }), 'America/New_York');
  assert.equal(ctx.resolveNotificationTimeZone_({
    appTimeZone: 'Not/AZone', settingsTimeZone: 'America/Chicago', scriptTimeZone: 'UTC',
  }), 'America/Chicago');
  assert.equal(ctx.resolveNotificationTimeZone_({
    appTimeZone: '', settingsTimeZone: 'Not/AZone', scriptTimeZone: 'UTC',
  }), 'UTC');
});

test('no valid time zone returns an empty value instead of falling back to UTC', () => {
  const ctx = context();
  assert.equal(ctx.resolveNotificationTimeZone_({
    appTimeZone: '', settingsTimeZone: 'Not/AZone', scriptTimeZone: '',
  }), '');
  assert.equal(ctx.propertyLocalDateForInstant_('2026-11-01T05:30:00Z', ''), null);
});

test('timestamps are compared only when the reference is parseable', () => {
  const ctx = context();
  assert.equal(ctx.hasTimestampAfter_(
    ['2026-12-06T07:10:00-05:00'], '2026-12-06T08:00:00-05:00'), false);
  assert.equal(ctx.hasTimestampAfter_(
    ['2026-12-06T08:10:00-05:00'], '2026-12-06T08:00:00-05:00'), true);
  assert.equal(ctx.hasTimestampAfter_(
    ['2026-12-06T07:10:00-05:00'], ''), null);
  assert.equal(ctx.timestampToEpochMs_('not-a-time'), null);
});
