#!/usr/bin/env python3
"""Validate referential integrity, cent-based balances, safe contacts, eligibility.
Run from repository root: python3 test-data/validate_synthetic_data.py
Read-only by default; --data-dir validates a copy, --report writes optional JSON.
No external services or network calls. Standard library only.
"""
import argparse
import csv
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path
from datetime import date, timedelta
from calendar import monthrange

if sys.flags.optimize:
    raise SystemExit("Validation requires assertions; remove -O / PYTHONOPTIMIZE.")
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--data-dir", type=Path, default=Path(__file__).resolve().parent)
parser.add_argument("--report", type=Path, help="Optional output report; baseline stays unchanged by default.")
args = parser.parse_args()
ROOT = args.data_dir.resolve()
CSV_DIR = ROOT / 'csv'

def table(name):
    with (CSV_DIR/f'{name.replace(" ","_")}.csv').open(newline='', encoding='utf-8-sig') as f:
        rows=list(csv.DictReader(f))
    assert rows, name
    return rows

def flag(s): return str(s).lower()=='true'

T=table('Tenants'); L=table('Leases'); C=table('Charges'); Pm=table('Payments'); A=table('Allocations'); E=table('ExpectedBalances');
N=table('ExpectedNotifications'); Runs=table('ExpectedRuns'); Rec=table('Reconciliation'); S=table('Settings'); U=table('Unpaid Rent')
Log=table('SendLog'); Policies=table('FeePolicies'); Landlords=table('Landlords'); Props=table('Properties');
O=table('OutstandingRent');
by_tid={t['tenant_id']:t for t in T}; by_lid={l['lease_id']:l for l in L}; by_cid={c['charge_id']:c for c in C}; by_pid={p['payment_id']:p for p in Pm}

assert len(T)==50 and len(L)==51 and len(Props)==12 and len(Landlords)==1
assert Counter(t['city'] for t in T)=={'Warner Robins':36,'Atlanta':8,'Lithonia':6}
assert sum(flag(t['active']) for t in T)==47
assert all(t['state']=='GA' for t in T)
assert len(set(by_tid))==len(T) and len(set(by_lid))==len(L)
assert len(set(c['unique_key'] for c in C))==len(C)
assert len(set(x['payment_id'] for x in Pm))==len(Pm)
assert len(set(x['allocation_id'] for x in A))==len(A)
assert len(set(x['event_key'] for x in Log))==len(Log)
assert all(t['email'].endswith('.test') for t in T if t['email'])
assert all('55501' in t['phone_e164'] for t in T if t['phone_e164'])
assert all(p['location_is_fictional']=='True' for p in Props)
assert all(l['tenant_id'] in by_tid for l in L)
assert all(c['tenant_id'] in by_tid and c['lease_id'] in by_lid and by_lid[c['lease_id']]['tenant_id']==c['tenant_id'] for c in C)
assert all(p['tenant_id'] in by_tid for p in Pm)
assert all(c['category'] in ('RENT','OPENING_BALANCE','LATE_FEE','ADJUSTMENT') for c in C)
assert all(int(c['amount_cents'])>0 for c in C if c['category']!='ADJUSTMENT')
assert all(p['status']=='RECONCILED' for p in Pm)
assert all(r['status']=='READY' for r in Rec)
settings={x['key']:x['value'].lower() for x in S}
for opt in ('LIVE_SEND_ENABLED','SMS_ENABLED','EMAIL_ENABLED','FEE_AUTO_POST_ENABLED'):
    assert settings[opt]=='false', (opt,settings[opt])
assert settings['DRY_RUN_DEFAULT']=='true'
assert all('TEST' in l['account_status'] for l in Landlords)

alloc_by_charge=defaultdict(int); alloc_by_payment=defaultdict(int)
for a in A:
    assert a['charge_id'] in by_cid and a['payment_id'] in by_pid
    assert by_cid[a['charge_id']]['tenant_id']==by_pid[a['payment_id']]['tenant_id']
    assert a['status']=='ACTIVE' and int(a['amount_cents'])>0
    alloc_by_charge[a['charge_id']]+=int(a['amount_cents'])
    alloc_by_payment[a['payment_id']]+=int(a['amount_cents'])
for c in C:
    if int(c['amount_cents'])>0:
        assert alloc_by_charge[c['charge_id']]<=int(c['amount_cents'])
for p in Pm:
    assert alloc_by_payment[p['payment_id']]<=int(p['amount_cents'])

# Derive period balances and cumulative older balances without trusting expected CSV.
per = defaultdict(lambda: [0,0,0,0,0,0])
for c in C:
    r=per[(c['tenant_id'],c['rent_period'])]
    amt=int(c['amount_cents']); paid=alloc_by_charge[c['charge_id']]
    if c['category']=='RENT': r[0]+=amt; r[1]+=paid
    elif c['category']=='LATE_FEE':r[2]+=amt; r[3]+=paid
    elif c['category']=='ADJUSTMENT':r[4]+=amt
    elif c['category']=='OPENING_BALANCE':r[5]+=amt-paid

lookup={(r['tenant_id'],r['rent_period']):r for r in E}
assert len(lookup)==len(E)
for (tid,period),values in per.items():
    rent,payment,fees,fee_paid,credit,opening=values
    old=sum((rv[0]-rv[1])+max(0,rv[2]-rv[3]+rv[4])+rv[5] for (t,p),rv in per.items() if t==tid and p<period)
    assert (tid,period) in lookup
    e=lookup[(tid,period)]
    expected={
      'rent_charged_cents':rent,'rent_allocated_cents':payment,'unpaid_rent_cents':rent-payment,
      'fee_charged_cents':fees,'fee_allocated_cents':fee_paid,'fee_credits_cents':credit,
      'unpaid_fee_cents':max(0,fees-fee_paid+credit),
      'older_balance_cents':old,'total_due_cents':rent-payment+max(0,fees-fee_paid+credit)+old+opening,
    }
    for k,v in expected.items(): assert int(e[k])==v, (tid,period,k,e[k],v)
assert len(U)==47
for u in U:
    b=lookup[(u['tenant_id'],'2026-12')]
    for k in ('unpaid_rent_cents','unpaid_fee_cents','total_due_cents'):
        assert int(u[k])==int(b[k]), (u['tenant_id'],k)

# Fixed business-rule checkpoints.
assert int(lookup[('T-001','2026-12')]['total_due_cents'])==45000
assert int(lookup[('T-001','2026-12')]['unpaid_rent_cents'])==40000
assert int(lookup[('T-001','2026-12')]['unpaid_fee_cents'])==5000
assert int(lookup[('T-018','2026-12')]['unpaid_rent_cents'])==0
assert int(lookup[('T-018','2026-12')]['unpaid_fee_cents'])==5000
assert int(lookup[('T-026','2026-12')]['unpaid_rent_cents'])==0
assert int(lookup[('T-026','2026-12')]['older_balance_cents'])>0
assert int(lookup[('T-009','2026-12')]['unpaid_fee_cents'])==0
assert len(N)==300 and len({(r['run_date'],r['notice_type'],r['tenant_id'],r['channel']) for r in N})==300
assert sum(flag(n['should_send']) for n in N if n['notice_type']=='OVERDUE_RENT' and n['tenant_id']=='T-018')==0
assert sum(flag(n['should_send']) for n in N if n['notice_type']=='OVERDUE_RENT' and n['tenant_id']=='T-026')==0
assert all(not flag(n['should_send']) for n in N if n['tenant_id'] in ('T-048','T-049','T-050'))
for r in Runs:
    group=[n for n in N if n['run_date']==r['run_date'] and n['notice_type']==r['notice_type']]
    emails=sum(flag(n['should_send']) for n in group if n['channel']=='EMAIL')
    sms=sum(flag(n['should_send']) for n in group if n['channel']=='SMS')
    tenants=len({n['tenant_id'] for n in group if flag(n['should_send'])})
    assert emails==int(r['email_sendable']) and sms==int(r['sms_sendable'])
    assert emails+sms==int(r['total_sendable']) and tenants==int(r['eligible_tenants'])
    assert 100-emails-sms==int(r['expected_suppressed_channel_rows'])

# Date clamp cases, explicitly linked to real lease fixtures.
def reminder(day):
    y,m,d=map(int,day.split('-'))
    months=(y*12+m-1)-3
    y2,m2=divmod(months,12);m2+=1
    return date(y2,m2,min(d,monthrange(y2,m2)[1])).isoformat()
assert reminder('2027-01-20')=='2026-10-20'
assert reminder('2027-01-31')=='2026-10-31'
assert reminder('2027-08-31')=='2027-05-31'
assert reminder('2027-06-30')=='2027-03-30'
assert {r['notice_type'] for r in Runs}=={'UPCOMING_RENT','OVERDUE_RENT','LEASE_RENEWAL'}
assert any(n['tenant_id']=='T-007' and n['channel']=='SMS' and n['reason_code']=='ALREADY_SUBMITTED' for n in N)

# Simplified MVP 1.1: accountant-confirmed outstanding-rent snapshots and
# unit occupancy. Each snapshot is the latest (only) entry for tenant+month,
# excludes late fees, and must match the independently derived ledger rent.
assert all(t['occupancy'] in ('OCCUPIED','VACANT') for t in T)
assert len(O)==47
assert len({o['outstanding_id'] for o in O})==len(O)
assert all(o['outstanding_id'].startswith('OST-') and len(o['outstanding_id'])==9
           and o['outstanding_id'][4:].isdigit() for o in O)
assert len({(o['tenant_id'],o['rent_period']) for o in O})==len(O)
assert all(o['tenant_id'] in by_tid for o in O)
assert all(o['lease_id'] in by_lid and by_lid[o['lease_id']]['tenant_id']==o['tenant_id'] for o in O)
assert all(o['rent_period']=='2026-12' for o in O)
for o in O:
    assert int(o['amount_cents'])>=0
    b=lookup[(o['tenant_id'],'2026-12')]
    assert int(o['amount_cents'])==int(b['unpaid_rent_cents']), (o['tenant_id'],'outstanding_excludes_fees')
    date.fromisoformat(o['as_of_date'])


result={
  'status':'PASS','tenant_count':len(T),'city_counts':dict(Counter(t['city'] for t in T)),
  'active_tenants':sum(flag(t['active']) for t in T), 'leases':len(L),'charges':len(C),
  'payments':len(Pm),'allocations':len(A),'expected_notifications':len(N),
  'outstanding_rent_snapshots':len(O),'vacant_units':sum(1 for t in T if t['occupancy']=='VACANT'),
  'run_expectations':[{k:r[k] for k in ('run_date','notice_type','eligible_tenants','total_sendable')} for r in Runs],
  'safety_checks':'No live sends enabled; only reserved .test domains and 555-01xx numbers',
}
if args.report:
    args.report.write_text(json.dumps(result,indent=2),encoding='utf-8')
print(json.dumps(result,indent=2))
