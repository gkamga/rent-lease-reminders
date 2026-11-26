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
  ['2027-01-20', '2026-11-20'],
  ['2027-06-30', '2027-04-30'],
  ['2027-08-31', '2027-06-30'],
  ['2027-03-31', '2027-01-31'],
  ['2027-01-31', '2026-11-30'],
  ['2028-04-30', '2028-02-29'],
  ['2027-04-30', '2027-02-28'],
  ['2028-02-29', '2027-12-29'],
  ['2027-12-31', '2027-10-31'],
  ['2027-01-15', '2026-11-15'],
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
    '2027-03-06'
  );
  assert.deepEqual(
    plain(ctx.nextScheduledDatesForNoticeTypes_('2026-11-22', leases, 400)),
    {
      UPCOMING_RENT: '2026-11-25',
      OVERDUE_RENT: '2026-12-06',
      LEASE_RENEWAL: '2027-03-06',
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
  const leases = [{ lease_id: 'L-001', status: 'ACTIVE', end_date: '2027-05-06' }];
  assert.deepEqual(
    plain(ctx.determineDueNoticeTypes_('2027-03-06', leases)).sort(),
    ['LEASE_RENEWAL', 'OVERDUE_RENT']
  );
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
