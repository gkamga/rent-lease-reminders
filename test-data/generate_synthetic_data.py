#!/usr/bin/env python3
"""Deterministic, send-safe fixture generator for Rent & Lease Reminder Manager.

Python standard library only. All identities/addresses are fictional and every
contact destination is reserved for testing. Do not use for live messaging.
"""
from __future__ import annotations
import argparse
import csv
import json
import random
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path
from calendar import monthrange

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument(
    "--output-dir", type=Path, default=Path(__file__).resolve().parent,
    help="Write csv/ and JSON metadata here; defaults to this script's directory.",
)
ROOT = parser.parse_args().output_dir.resolve()
CSV_DIR = ROOT / "csv"
CSV_DIR.mkdir(parents=True, exist_ok=True)
SEED = 20261120
rng = random.Random(SEED)
UPDATED = "2026-12-06T08:30:00-05:00"  # Simulated FUTURE-state test snapshot
ADMIN = "landlord@rent-fixture.test"
TODAY = "2026-11-20"
MONTHS = ["2026-09", "2026-10", "2026-11", "2026-12"]
DATA: dict[str, list[dict]] = defaultdict(list)

HEADERS = {
    "Landlords": ["landlord_id","display_name","business_name","contact_name","email","phone_e164","login_email","city","state","zip","time_zone","account_status","is_synthetic"],
    "Properties": ["property_id","property_label","address_1","city","state","zip","time_zone","owner_id","location_is_fictional"],
    "Tenants": ["tenant_id","name","first_name","last_name","property","property_id","unit","email","phone_e164","city","state","zip","active","email_allowed","sms_consent","sms_opt_out","preferred_channel","occupancy","updated_at"],
    "Leases": ["lease_id","tenant_id","start_date","end_date","rent_cents","tenant_rent_cents","due_day","status","renewal_status","superseded_by_lease_id","late_fee_policy_id","late_fee_cents","updated_at"],
    "Charges": ["charge_id","lease_id","tenant_id","rent_period","category","amount_cents","due_date","policy_id","status","created_at","created_by","unique_key","note"],
    "Payments": ["payment_id","tenant_id","received_date","amount_cents","reference","status","reconciled_at","reconciled_by","reverses_payment_id","created_at","note"],
    "Allocations": ["allocation_id","payment_id","charge_id","amount_cents","status","created_at"],
    "FeePolicies": ["policy_id","lease_id_or_scope","type","amount_or_rate","base","effective_from","grace_rule","approved_by","active","notes"],
    "Reconciliation": ["rent_period","status","ledger_revision","marked_ready_by","marked_ready_at","invalidated_at","note"],
    "Holds": ["hold_id","tenant_id","rent_period_or_lease_id","reason","active","created_at","cleared_at"],
    "Templates": ["template_id","notice_type","channel","subject","body","version","approved_by","active"],
    "SendLog": ["event_key","run_id","notice_type","tenant_id","lease_id","rent_period","channel","recipient_masked","amount_snapshot_cents","template_version","status","provider_id","error_code","attempted_at","updated_at"],
    "RunLog": ["run_id","job_name","scheduled_for","started_at","ended_at","status","eligible_count","sent_count","held_count","failed_count","error_summary"],
    "AuditLog": ["audit_id","at","actor","action","entity_type","entity_id","reason","before_redacted","after_redacted"],
    "Settings": ["key","value","updated_at","updated_by"],
    "Unpaid Rent": ["tenant_id","name","property","unit","rent_period","unpaid_rent_cents","unpaid_fee_cents","prior_balance_cents","total_due_cents","review_status","last_calculated_at"],
    "ExpectedBalances": ["tenant_id","lease_id","rent_period","rent_charged_cents","rent_allocated_cents","unpaid_rent_cents","fee_charged_cents","fee_allocated_cents","fee_credits_cents","unpaid_fee_cents","older_balance_cents","total_due_cents","rent_payment_case"],
    "ExpectedNotifications": ["run_date","notice_type","tenant_id","lease_id","channel","should_send","reason_code","rent_period_or_lease_end","amount_snapshot_cents","event_key"],
    "ExpectedRuns": ["run_date","notice_type","eligible_tenants","email_sendable","sms_sendable","total_sendable","expected_suppressed_channel_rows","requires_ready"],
    "OutstandingRent": ["outstanding_id","tenant_id","lease_id","rent_period","amount_cents","as_of_date","entered_by","updated_at"],
}


def add(tab: str, **kv):
    assert set(kv) <= set(HEADERS[tab]), (tab, set(kv)-set(HEADERS[tab]))
    DATA[tab].append({c: kv.get(c, "") for c in HEADERS[tab]})
    return DATA[tab][-1]


def dmonth(s: str, delta: int) -> str:
    y, m = map(int, s.split("-"))
    total = y*12 + m-1 + delta
    return f"{total//12:04d}-{total%12+1:02d}"


def month_shift(day: str, months: int) -> str:
    """Add calendar months, clamping 29th/30th/31st at month end."""
    x = date.fromisoformat(day)
    month = dmonth(f"{x.year:04d}-{x.month:02d}", months)
    yy, mm = map(int, month.split("-"))
    return date(yy, mm, min(x.day, monthrange(yy, mm)[1])).isoformat()


def period_eligible(lease, period: str) -> bool:
    start = date.fromisoformat(lease["start_date"])
    end = date.fromisoformat(lease["end_date"])
    y, m = map(int, period.split("-"))
    first = date(y, m, 1)
    last = date(y, m, monthrange(y, m)[1])
    return start <= last and end >= first and lease["status"] in ("ACTIVE", "FUTURE", "TERMINATED", "EXPIRED")


def audit(at, action, entity_type, entity_id, reason="Simulated fixture setup"):
    add("AuditLog", audit_id=f"AUD-{len(DATA['AuditLog'])+1:05d}", at=at, actor=ADMIN,
        action=action, entity_type=entity_type, entity_id=entity_id, reason=reason,
        before_redacted="[synthetic]", after_redacted="[synthetic]")


# LANDLORD & PROPERTIES
add("Landlords", landlord_id="OWN-001", display_name="Piedmont Demo Rentals", business_name="Piedmont Demo Rentals LLC (FICTIONAL)",
    contact_name="Morgan Sample", email=ADMIN, phone_e164="+14785550199", login_email=ADMIN,
    city="Warner Robins", state="GA", zip="31088", time_zone="America/New_York",
    account_status="ACTIVE_TEST_ONLY", is_synthetic=True)

places = [
    ("Warner Robins", "31088", 8, "WR"),
    ("Atlanta", "30315", 2, "ATL"),
    ("Lithonia", "30058", 2, "LIT"),
]
prop_by_city: dict[str, list[str]] = defaultdict(list)
for city, zip0, count, prefix in places:
    for n in range(1, count+1):
        prop_id = f"PROP-{prefix}-{n:02d}"
        zipcode = {"Warner Robins": ("31088", "31093"), "Atlanta": ("30315", "30310"), "Lithonia": ("30058", "30038")}[city][(n-1)%2]
        add("Properties", property_id=prop_id, property_label=f"DEMO {prefix} Property {n:02d}",
            address_1=f"FICTIONAL PROPERTY {prefix}-{n:02d} — NO REAL STREET ADDRESS",
            city=city, state="GA", zip=zipcode, time_zone="America/New_York",
            owner_id="OWN-001", location_is_fictional=True)
        prop_by_city[city].append(prop_id)

first_names = ["Jordan","Taylor","Avery","Casey","Riley","Drew","Parker","Sydney","Morgan","Cameron",
 "Skyler","Jamie","Devin","Emerson","Blake","Kendall","Harper","Dakota","Quinn","Reese",
 "Alex","Robin","Bailey","Rowan","Kennedy","Charlie","Logan","Milan","Sam","River",
 "Shawn","Ellis","Arden","Finley","Eden","Sage","Marley","Hayden","Remy","Phoenix",
 "Lane","Amari","Tatum","Micah","Noel","Kit","Ashton","Frankie","Ren","Corey"]
last_names = ["Example","Sample","Tester","Placeholder","Demo","Fiction","Casework","Mock","Illustration","Specimen",
 "Scenario","Trial","Sandbox","Synthetic","Practice","Model","Prototype","Fixture","Simulated","Notreal",
 "Check","Testwell","Baseline","Validate","Dummy","Assurance","Harness","Simpson-Test","Proof","Trialrun",
 "Workcase","Seed","Sampleton","Bench","Checklist","Dryrun","Mockwell","Testson","Fixtureton","Staging",
 "Pretend","Makebelieve","NoContact","ZeroSend","Simtest","Dataset","Control","Record","Devtest","Faux"]

# 36 / 8 / 6 exactly; last three tenant records are intentionally inactive.
cities = ["Warner Robins"]*36 + ["Atlanta"]*8 + ["Lithonia"]*6
rents = [995,1075,1125,1200,1245,1295,1350,1395,1425,1500,1550,1600,1650,1750,1850,1950,2100,2250]
lease_ends = {
 1:"2027-01-20",2:"2027-01-20",3:"2027-01-20",4:"2027-01-20",5:"2027-01-31",
 6:"2027-01-31",7:"2027-01-20",8:"2027-02-28",9:"2027-08-31",10:"2027-06-30",
 11:"2027-01-30",12:"2027-02-28",13:"2026-12-31",14:"2027-03-31",15:"2027-04-30",16:"2027-07-31",
 48:"2026-10-31",49:"2026-11-15",50:"2026-09-30",
}
leases_by_tenant = {}
tenants_by_id = {}
property_by_id = {p["property_id"]:p for p in DATA["Properties"]}
for i, city in enumerate(cities, 1):
    tid = f"T-{i:03d}"
    prop_id = prop_by_city[city][(i-1) % len(prop_by_city[city])]
    prop = property_by_id[prop_id]
    area = {"Warner Robins":"478", "Atlanta":"404", "Lithonia":"770"}[city]
    phone = f"+1{area}555{100+i:04d}"
    # Four channel suppression cases and one missing channel.
    email = f"tenant{i:03d}@rent-fixture.test" if i not in (15, 31) else ""
    sms_consent = i not in (9, 16, 38, 47)
    sms_opt_out = i in (16, 47)
    if i == 44: phone = ""
    email_allowed = i not in (19, 43)
    active = i <= 47
    fname, lname = first_names[i-1], last_names[i-1]
    t = add("Tenants", tenant_id=tid, name=f"{fname} {lname}", first_name=fname, last_name=lname,
        property=prop["property_label"], property_id=prop_id, unit=f"Unit-{i:03d}",
        email=email, phone_e164=phone, city=city, state="GA", zip=prop["zip"],
        active=active, email_allowed=email_allowed, sms_consent=sms_consent, sms_opt_out=sms_opt_out,
        preferred_channel="BOTH" if email_allowed and sms_consent else "EMAIL" if email_allowed else "SMS",
        occupancy="OCCUPIED",
        updated_at="2026-11-19T18:00:00-05:00")
    tenants_by_id[tid] = t
    rent_cents = 150000 if i==1 else rents[(i*7 + (i//4)) % len(rents)]*100
    end = lease_ends.get(i, f"2027-{(i%9)+3:02d}-{min(28, 20+(i%9)):02d}")
    start = "2026-01-01" if i <= 47 else {48:"2025-11-01", 49:"2025-12-01",50:"2025-10-01"}[i]
    renewal = "PENDING"
    if i == 2: renewal="INTERESTED"
    if i in (3,6): renewal="RENEWED"
    if i == 4: renewal="DECLINED"
    if i > 47: renewal="NOT_APPLICABLE"
    policy_id = "FP-FIX50" if i==1 or i%3 == 0 else "FP-FIX75" if i%3 == 1 else "FP-PCT5"
    # INC-10 owner decision: every existing synthetic lease is a conventional,
    # unsubsidized lease, so Tenant Rent equals Total Rent. The Late Fee Amount
    # initializes to 0 ("no new fee applies"); the legacy policy link and the
    # posted historical fee charges are retained as historical evidence only.
    lease = add("Leases", lease_id=f"L-{i:03d}", tenant_id=tid, start_date=start, end_date=end,
        rent_cents=rent_cents, tenant_rent_cents=rent_cents, due_day=1,
        status="ACTIVE" if active else "EXPIRED",
        renewal_status=renewal, superseded_by_lease_id="L-051" if i==6 else "",
        late_fee_policy_id=policy_id, late_fee_cents=0,
        updated_at="2026-11-19T18:00:00-05:00")
    leases_by_tenant[tid] = lease

# One signed successor lease to exercise renewal suppression. No current-period double rent.
successor_rent = leases_by_tenant["T-006"]["rent_cents"]+5000
add("Leases", lease_id="L-051", tenant_id="T-006", start_date="2027-02-01", end_date="2028-01-31",
    rent_cents=successor_rent, tenant_rent_cents=successor_rent, due_day=1, status="FUTURE",
    renewal_status="SIGNED", superseded_by_lease_id="", late_fee_policy_id="FP-FIX50",
    late_fee_cents=0, updated_at="2026-11-19T18:00:00-05:00")

for pid, fee_type, rate, base, rule, note in [
    ("FP-FIX50","FIXED","5000","UNPAID_RENT","Assess on 6th, if unpaid after grace","TEST ONLY — $50 placeholder, not legal advice"),
    ("FP-FIX75","FIXED","7500","UNPAID_RENT","Assess on 6th, if unpaid after grace","TEST ONLY — $75 placeholder, not legal advice"),
    ("FP-PCT5","PERCENT","0.05","UNPAID_RENT","Assess on 6th, if unpaid after grace","TEST ONLY — illustrative percentage; not necessarily lawful"),
]:
    add("FeePolicies", policy_id=pid, lease_id_or_scope="ALL_LEASES_TEST", type=fee_type,
        amount_or_rate=rate, base=base, effective_from="2026-01-01", grace_rule=rule,
        approved_by="OWN-001 / TEST FIXTURE ONLY", active=True, notes=note)

# CHARGES / PAYMENTS / ALLOCATIONS
payment_n = 0
allocation_n = 0
charge_n = 0
by_charge: dict[str,dict] = {}
allocation_total: dict[str,int] = defaultdict(int)
payment_totals: dict[str,int] = defaultdict(int)
payment_case: dict[str,str] = {}

def charge(lease, period, category, amount, when, policy="", note=""):
    global charge_n
    charge_n+=1
    key = (f"{lease['lease_id']}|{period}|RENT" if category=="RENT"
           else f"{lease['lease_id']}|{period}|{policy}|LATE_FEE" if category=="LATE_FEE"
           else f"{lease['lease_id']}|{period}|{category}|{charge_n}")
    c = add("Charges", charge_id=f"C-{charge_n:05d}", lease_id=lease["lease_id"], tenant_id=lease["tenant_id"],
        rent_period=period, category=category, amount_cents=amount, due_date=f"{period}-01",
        policy_id=policy, status="POSTED", created_at=when, created_by=ADMIN, unique_key=key, note=note)
    by_charge[c["charge_id"]] = c
    return c

def payment(tid, cents, receive_date, allocations, note="", status="RECONCILED"):
    global payment_n, allocation_n
    assert cents>0
    payment_n+=1
    pid=f"PMT-{payment_n:05d}"
    received = f"{receive_date}T12:00:00-05:00"
    reconciled = f"{receive_date}T17:00:00-05:00" if status=="RECONCILED" else ""
    pay = add("Payments", payment_id=pid, tenant_id=tid, received_date=receive_date,
        amount_cents=cents, reference=f"TEST-REF-{payment_n:05d}", status=status,
        reconciled_at=reconciled, reconciled_by=ADMIN if reconciled else "", reverses_payment_id="",
        created_at=received, note=note or "SIMULATED; not a bank transaction")
    for c, amt in allocations:
        assert c["tenant_id"]==tid and amt>0 and amt<=c["amount_cents"]
        allocation_n+=1
        add("Allocations", allocation_id=f"AL-{allocation_n:05d}",payment_id=pid,charge_id=c["charge_id"],
            amount_cents=amt,status="ACTIVE",created_at=reconciled or received)
        allocation_total[c["charge_id"]]+=amt
        payment_totals[pid]+=amt
    assert payment_totals[pid]<=cents
    audit(reconciled or received, "PAYMENT_RECONCILED" if reconciled else "PAYMENT_ENTERED", "PAYMENT",pid, note or "Synthetic payment")
    return pay

# Create rent invoices for lease-eligible periods, with 2026-12 posted in advance.
rent_charge_by_tid_period = {}
for i in range(1,51):
    tid=f"T-{i:03d}"
    lease=leases_by_tenant[tid]
    for period in ["2026-09", "2026-10", "2026-11", "2026-12"]:
        if period_eligible(lease, period):
            when={"2026-09":"2026-08-20T10:00:00-04:00", "2026-10":"2026-09-20T10:00:00-04:00",
                  "2026-11":"2026-10-20T10:00:00-04:00", "2026-12":"2026-11-01T10:00:00-05:00"}[period]
            c=charge(lease,period,"RENT",lease["rent_cents"],when,note="Synthetic monthly rent")
            rent_charge_by_tid_period[(tid,period)] = c

# Small historical opening balances (separate from specific rent month).
for i, amount in [(5,14000),(22,23500),(41,5000)]:
    tid=f"T-{i:03d}"
    charge(leases_by_tenant[tid],"2026-09","OPENING_BALANCE",amount,"2026-10-01T09:00:00-04:00",note="Approved synthetic imported prior balance")

for i in range(1,51):
    tid=f"T-{i:03d}"
    lease=leases_by_tenant[tid]
    for period in ["2026-09", "2026-10", "2026-11", "2026-12"]:
        rentcharge=rent_charge_by_tid_period.get((tid, period))
        if not rentcharge: continue
        amt=lease["rent_cents"]
        if period=="2026-09":
            pct=100 if i%9 not in (0,4) else 75 if i%9==4 else 50
            payment(tid,amt*pct//100,"2026-09-08",[(rentcharge,amt*pct//100)],note="Historical test payment")
        elif period=="2026-10":
            pct=100 if i==1 or i%8 not in (1,2) else 50 if i%8==1 else 0
            if pct: payment(tid,amt*pct//100,"2026-10-08",[(rentcharge,amt*pct//100)],note="Historical test payment")
        elif period=="2026-11":
            pct=100 if i%10<7 else 70 if i%10 in (7,8) else 0
            if pct: payment(tid,amt*pct//100,"2026-11-10",[(rentcharge,amt*pct//100)],note="Historical test payment")
        else:
            n=i%10
            if i==1:
                payment(tid,110000,"2026-12-02",[(rentcharge,110000)],note="PRD example: $1500 rent / $1100 paid / $400 remaining")
                payment_case[tid]="PRD_1500_RENT_1100_PAID_50_FEE"
            elif i==18:
                # Test fee-only balance: 100% rent settled but authorized historical late fee posted.
                payment(tid,amt,"2026-12-05",[(rentcharge,amt)],note="Full rent paid late; fee may remain")
                payment_case[tid]="FULL_RENT_LATE_FEE_ONLY"
            elif n==0:
                payment(tid,amt,"2026-12-02",[(rentcharge,amt)],note="Full payment")
                payment_case[tid]="FULL_PAID"
            elif n==1:
                part=amt*60//100
                payment(tid,part,"2026-12-02",[(rentcharge,part)],note="Partial payment; 40% due")
                payment_case[tid]="PARTIAL_SINGLE"
            elif n==2:
                payment_case[tid]="UNPAID"
            elif n==3:
                a1=amt*35//100; a2=amt*25//100
                payment(tid,a1,"2026-12-02",[(rentcharge,a1)],note="Partial payment 1 of 2")
                payment(tid,a2,"2026-12-05",[(rentcharge,a2)],note="Partial payment 2 of 2")
                payment_case[tid]="PARTIAL_TWO_PAYMENTS"
            elif n==4:
                a1=amt//2
                payment(tid,a1,"2026-12-02",[(rentcharge,a1)],note="First installment")
                payment(tid,amt-a1,"2026-12-05",[(rentcharge,amt-a1)],note="Second installment")
                payment_case[tid]="TWO_INSTALLMENTS_FULL"
            elif n==5:
                part=amt*75//100
                payment(tid,part,"2026-12-04",[(rentcharge,part)],note="75 percent paid")
                payment_case[tid]="PARTIAL_75_PERCENT"
            elif n==6:
                payment(tid,amt,"2026-11-15",[(rentcharge,amt)],note="December rent prepaid in November")
                payment_case[tid]="PREPAID_IN_NOVEMBER"
            elif n==7:
                part=amt-10000
                payment(tid,part,"2026-12-03",[(rentcharge,part)],note="Underpayment of $100")
                payment_case[tid]="SHORT_BY_100"
            elif n==8:
                part=amt*40//100
                payment(tid,part,"2026-12-05",[(rentcharge,part)],note="Partial paid at end of grace period")
                payment_case[tid]="PARTIAL_END_OF_GRACE"
            elif n==9:
                payment_case[tid]="UNPAID"

# Legitimate test fee charge only for a subset of rent-unpaid tenants; default policy
# requires owner approval, which this fixture simulates explicitly at 07:00 Dec 6.
for i in range(1,48):
    tid=f"T-{i:03d}"; lease=leases_by_tenant[tid]
    rc=rent_charge_by_tid_period[(tid,"2026-12")]
    rem=rc["amount_cents"]-allocation_total[rc["charge_id"]]
    # i=18 intentionally has fee-only; selected i values get fees, others have none.
    if not (i in (1,18) or (rem>0 and i%3==0)):
        continue
    policy=lease["late_fee_policy_id"]
    fee=5000 if policy=="FP-FIX50" else 7500 if policy=="FP-FIX75" else (rem*5+50)//100
    if i in (1,18): fee=5000
    c=charge(lease,"2026-12","LATE_FEE",fee,"2026-12-06T07:00:00-05:00",policy,
             note="Approved SIMULATED fee; do not use to infer Georgia legal fee limits")
    audit("2026-12-06T07:00:00-05:00","FEE_APPROVED", "CHARGE",c["charge_id"],"Synthetic owner approval")
    if i==9:
        # Explicit reversal/waiver as separate negative credit charge.
        w=charge(lease,"2026-12","ADJUSTMENT",-fee,"2026-12-06T07:10:00-05:00",policy,
                 note="Fee waiver credit; audit preserved")
        audit("2026-12-06T07:10:00-05:00","FEE_WAIVED","CHARGE",w["charge_id"],"Synthetic waiver")

# Two previously resolved holds and one historical November hold (not December).
add("Holds",hold_id="HLD-001",tenant_id="T-012",rent_period_or_lease_id="2026-11",reason="Payment dispute, November only",active=True,
    created_at="2026-11-12T10:00:00-05:00",cleared_at="")
add("Holds",hold_id="HLD-002",tenant_id="T-026",rent_period_or_lease_id="2026-10",reason="Resolved bank reference mismatch",active=False,
    created_at="2026-10-04T10:00:00-04:00",cleared_at="2026-10-07T10:00:00-04:00")

# Reconciliation gates are as-of Dec 6 08:30, AFTER all synthetic Dec activity.
for period in MONTHS:
    changes=sum(1 for c in DATA["Charges"] if c["rent_period"]==period)
    changes+=sum(1 for a in DATA["Allocations"] if by_charge[a["charge_id"]]["rent_period"]==period)
    marked_at="2026-12-06T08:00:00-05:00" if period=="2026-12" else f"{period}-20T18:00:00-05:00"
    add("Reconciliation",rent_period=period,status="READY",ledger_revision=changes,
        marked_ready_by=ADMIN,marked_ready_at=marked_at,invalidated_at="",
        note="TEST SNAPSHOT: owner-approved reconciliation; simulated future state for December" if period=="2026-12" else "Historical fixture")

for key,value in {
    "schema_version":"1.0", "fixture_version":"1.0", "fixture_seed":str(SEED),
    "fixture_snapshot_at":UPDATED, "timezone":"America/New_York",
    "admin_email":ADMIN, "landlord_id":"OWN-001", "LIVE_SEND_ENABLED":"false",
    "SMS_ENABLED":"false", "DRY_RUN_DEFAULT":"true",
    "EMAIL_ENABLED":"false", "TENANT_SIGN_IN_ENABLED":"false",
    "FEE_AUTO_POST_ENABLED":"false", "OVERDUE_FEE_ONLY_ENABLED":"false",
    "REQUIRE_RECONCILIATION_READY":"true", "SMS_OPT_OUT_HANDLING_ENABLED":"true",
    "DEFAULT_CURRENCY":"USD", "RUN_WINDOW_LOCAL":"09:00", "TEST_FIXTURES_ONLY":"true",
    "TWILIO_CREDENTIALS":"NOT_INCLUDED_IN_SEED", "BACKUP_ENABLED":"false",
}.items():
    add("Settings", key=key,value=value,updated_at="2026-11-20T09:00:00-05:00",updated_by=ADMIN)

for notice,channel,subject,body in [
    ("UPCOMING_RENT","EMAIL","Upcoming rent reminder: {{rent_period}}","Hello {{tenant_name}}, your {{rent_period}} rent of {{monthly_rent}} is due {{due_date}}. Questions? Contact Piedmont Demo Rentals. This is a TEST TEMPLATE."),
    ("UPCOMING_RENT","SMS","","TEST: Hello {{tenant_name}}, {{rent_period}} rent of {{monthly_rent}} is due {{due_date}}. Questions? Contact your landlord. Reply STOP to opt out."),
    ("OVERDUE_RENT","EMAIL","Outstanding balance: {{rent_period}}","Hello {{tenant_name}}, our confirmed records as of {{as_of_date}} show unpaid {{rent_period}} rent {{unpaid_rent}} and approved fee {{unpaid_fee}}. Total current period due: {{period_balance}}. Contact us if you have questions. TEST TEMPLATE; not a legal notice."),
    ("OVERDUE_RENT","SMS","","TEST: {{tenant_name}}, our records show {{period_balance}} due for {{rent_period}} (rent {{unpaid_rent}}, fee {{unpaid_fee}}). Contact landlord if inaccurate. Reply STOP to opt out."),
    ("LEASE_RENEWAL","EMAIL","Lease term ending {{lease_end_date}}","Hello {{tenant_name}}, your lease ends {{lease_end_date}}. Please contact us to discuss your renewal intentions. No renewal terms are offered or confirmed by this reminder. TEST TEMPLATE."),
    ("LEASE_RENEWAL","SMS","","TEST: {{tenant_name}}, your lease ends {{lease_end_date}}. Please contact landlord about renewal options. This is not a renewal offer. Reply STOP to opt out."),
]:
    add("Templates",template_id=f"TMPL-{len(DATA['Templates'])+1:02d}",notice_type=notice,channel=channel,
        subject=subject,body=body,version="1.0-fixture",approved_by="OWN-001 FOR TESTING ONLY",active=True)

# Prior sends, one in-flight unknown, and already-accepted same-day renewal SMS.
prior_sends=[
    ("UPCOMING_RENT","T-001","2026-11","EMAIL","ACCEPTED","2026-10-26T09:12:00-04:00"),
    ("UPCOMING_RENT","T-001","2026-11","SMS","DELIVERED","2026-10-26T09:13:00-04:00"),
    ("OVERDUE_RENT","T-002","2026-11","EMAIL","ACCEPTED","2026-11-06T09:14:00-05:00"),
    ("OVERDUE_RENT","T-003","2026-11","SMS","FAILED","2026-11-06T09:15:00-05:00"),
    ("OVERDUE_RENT","T-004","2026-11","SMS","UNKNOWN_REVIEW","2026-11-06T09:15:30-05:00"),
    ("LEASE_RENEWAL","T-007","2027-01-20","SMS","ACCEPTED","2026-11-20T09:05:00-05:00"),
]
for index,(nt,tid,ref,channel,status,at) in enumerate(prior_sends,1):
    lease=leases_by_tenant[tid]
    event=(f"LEASE_RENEWAL|{lease['lease_id']}|{ref}|{channel}" if nt=="LEASE_RENEWAL"
           else f"{nt}|{tid}|{ref}|{channel}")
    t=tenants_by_id[tid]
    rec=(f"***{t['phone_e164'][-4:]}" if channel=="SMS" else t["email"][:2]+"***@rent-fixture.test")
    add("SendLog",event_key=event,run_id=f"RUN-HIST-{index:02d}",notice_type=nt,tenant_id=tid,
        lease_id=lease["lease_id"],rent_period=ref,channel=channel,recipient_masked=rec,
        amount_snapshot_cents="",template_version="1.0-fixture",status=status,
        provider_id=f"TEST-PROVIDER-{index:04d}" if status in ("ACCEPTED","DELIVERED") else "",
        error_code="TEST_MOCK_PROVIDER_ERROR" if status=="FAILED" else "TEST_MOCK_TIMEOUT" if status=="UNKNOWN_REVIEW" else "",
        attempted_at=at,updated_at=at)

add("RunLog",run_id="RUN-20261026-TEST",job_name="UPCOMING_RENT",scheduled_for="2026-10-26",
    started_at="2026-10-26T09:00:00-04:00",ended_at="2026-10-26T09:03:00-04:00",status="COMPLETED_TEST",
    eligible_count=47,sent_count=2,held_count=0,failed_count=0,error_summary="Synthetic sample log, not real sends")
add("RunLog",run_id="RUN-20261106-TEST",job_name="OVERDUE_RENT",scheduled_for="2026-11-06",
    started_at="2026-11-06T09:00:00-05:00",ended_at="2026-11-06T09:04:00-05:00",status="PARTIAL_TEST",
    eligible_count=3,sent_count=1,held_count=1,failed_count=1,error_summary="Synthetic provider failure/unknown examples")
add("RunLog",run_id="RUN-20261120-TEST",job_name="LEASE_RENEWAL",scheduled_for="2026-11-20",
    started_at="2026-11-20T09:00:00-05:00",ended_at="2026-11-20T09:06:00-05:00",status="PARTIAL_TEST",
    eligible_count=3,sent_count=1,held_count=0,failed_count=0,error_summary="Synthetic preexisting accepted renewal SMS")

# BALANCE CALCULATION: signed posted credits apply to fees within one month and
# allocations never exceed gross payment. Older balance is distinctly separate.

def amount_unpaid(tid, period):
    matching=[c for c in DATA["Charges"] if c["tenant_id"]==tid and c["rent_period"]==period and c["status"]=="POSTED"]
    r=sum(c["amount_cents"]-allocation_total[c["charge_id"]] for c in matching if c["category"]=="RENT")
    fee_charge=sum(c["amount_cents"] for c in matching if c["category"]=="LATE_FEE")
    fee_alloc=sum(allocation_total[c["charge_id"]] for c in matching if c["category"]=="LATE_FEE")
    fee_credit=sum(c["amount_cents"] for c in matching if c["category"]=="ADJUSTMENT")
    fee=max(0, fee_charge-fee_alloc+fee_credit)
    open_balance=sum(c["amount_cents"]-allocation_total[c["charge_id"]] for c in matching if c["category"]=="OPENING_BALANCE")
    return r,fee,open_balance,fee_charge,fee_alloc,fee_credit

for i in range(1,51):
    tid=f"T-{i:03d}"; lease=leases_by_tenant[tid]
    for period in MONTHS:
        if (tid,period) not in rent_charge_by_tid_period: continue
        r,fee,opening,fee_ch,fee_alloc,fee_credit=amount_unpaid(tid,period)
        older=sum(sum(amount_unpaid(tid,p)[:3]) for p in MONTHS if p<period)
        assert r>=0 and fee>=0 and older>=0
        charge0=rent_charge_by_tid_period[(tid,period)]
        add("ExpectedBalances",tenant_id=tid,lease_id=lease["lease_id"],rent_period=period,
            rent_charged_cents=charge0["amount_cents"],rent_allocated_cents=allocation_total[charge0["charge_id"]],
            unpaid_rent_cents=r,fee_charged_cents=fee_ch,fee_allocated_cents=fee_alloc,
            fee_credits_cents=fee_credit,unpaid_fee_cents=fee,older_balance_cents=older,
            total_due_cents=r+fee+opening+older,rent_payment_case=payment_case.get(tid, "HISTORICAL") if period=="2026-12" else "HISTORICAL")
        if period=="2026-12":
            t=tenants_by_id[tid]
            add("Unpaid Rent", tenant_id=tid,name=t["name"],property=t["property"],unit=t["unit"],rent_period=period,
                unpaid_rent_cents=r,unpaid_fee_cents=fee,prior_balance_cents=older+opening,total_due_cents=r+fee+opening+older,
                review_status="READY",last_calculated_at=UPDATED)

# ACCOUNTANT-CONFIRMED OUTSTANDING RENT (Simplified MVP 1.2 / INC-10).
# One latest snapshot per tenant for the overdue target month, sourced from the
# reconciled unpaid rent so the synthetic baseline stays traceable. The late fee
# is the recorded ledger fee/waiver if present, otherwise the lease's configured
# per-lease Late Fee Amount; it is computed at send time and never posted.
def overdue_fee_for(lease):
    # INC-10 rule. A fee already recorded for this lease + period (posted net of
    # posted adjustments, or a waiver) is authoritative and is preserved even
    # when the configured amount is zero. Otherwise the single per-lease
    # configured Late Fee Amount applies; zero means no new fee and there is no
    # legacy-policy fallback.
    net, found = late_fee_ledger_net(lease["lease_id"])
    if found:
        return net
    return int(lease.get("late_fee_cents") or 0)

def late_fee_ledger_net(lease_id):
    posted = 0
    credit = 0
    found = False
    for c in DATA["Charges"]:
        if c["lease_id"] != lease_id or c["rent_period"] != "2026-12":
            continue
        status = c["status"].upper()
        if c["category"] == "LATE_FEE":
            if status == "WAIVED":
                found = True
            elif status == "POSTED":
                found = True
                posted += int(c["amount_cents"] or 0)
        elif c["category"] == "ADJUSTMENT" and status == "POSTED":
            credit += int(c["amount_cents"] or 0)
    return max(0, posted + credit), found

outstanding_by_tid = {}
for row in DATA["ExpectedBalances"]:
    if row["rent_period"] != "2026-12":
        continue
    tid = row["tenant_id"]
    add("OutstandingRent", outstanding_id=f"OST-{len(DATA['OutstandingRent'])+1:05d}",
        tenant_id=tid, lease_id=row["lease_id"], rent_period="2026-12",
        amount_cents=row["unpaid_rent_cents"], as_of_date="2026-12-06",
        entered_by=ADMIN, updated_at=UPDATED)
    outstanding_by_tid[tid] = int(row["unpaid_rent_cents"])

# Generated expected notification decisions: all 50 tenants x 3 workflows x 2 channels.
# Every row has an explicit status, including suppressed/ineligible decisions.
sent_keys={r["event_key"] for r in DATA["SendLog"] if r["status"] in ("ACCEPTED","DELIVERED","SUBMITTING","UNKNOWN_REVIEW","RESERVED")}
balances_dec={r["tenant_id"]:r for r in DATA["ExpectedBalances"] if r["rent_period"]=="2026-12"}
schedules=[("2026-11-20","LEASE_RENEWAL"),("2026-11-25","UPCOMING_RENT"),("2026-12-06","OVERDUE_RENT")]

for run_date,nt in schedules:
    due_people=set()
    accepted_ch={"EMAIL":0,"SMS":0}
    suppressed=0
    for i in range(1,51):
        tid=f"T-{i:03d}"; t=tenants_by_id[tid]; lease=leases_by_tenant[tid]
        ref = lease["end_date"] if nt=="LEASE_RENEWAL" else "2026-12"
        balance=balances_dec.get(tid)
        eligible_base=True; base_reason="ELIGIBLE"
        if not t["active"] or lease["status"]!="ACTIVE":
            eligible_base=False; base_reason="INACTIVE"
        elif nt=="LEASE_RENEWAL":
            if month_shift(lease["end_date"],-2)!=run_date:
                eligible_base=False; base_reason="NOT_RENEWAL_DATE"
            elif lease["renewal_status"] in ("RENEWED","DECLINED","TERMINATED","SIGNED") or lease["superseded_by_lease_id"]:
                eligible_base=False; base_reason="RENEWAL_CLOSED"
        elif nt=="OVERDUE_RENT":
            snap = outstanding_by_tid.get(tid)
            if snap is None:
                eligible_base=False; base_reason="NO_OUTSTANDING_BALANCE"
            elif snap <= 0:
                eligible_base=False; base_reason="OUTSTANDING_PAID"
            elif any(h["active"] and h["tenant_id"]==tid and h["rent_period_or_lease_id"]=="2026-12" for h in DATA["Holds"]):
                eligible_base=False; base_reason="TENANT_HOLD"
        # upcoming rent: all active eligible leases with Dec 2026 invoice, even prepay
        elif nt=="UPCOMING_RENT":
            if not balance:
                eligible_base=False; base_reason="NO_NEXT_RENT_CHARGE"
        for channel in ("EMAIL","SMS"):
            send=eligible_base; reason=base_reason
            if send and channel=="EMAIL" and (not t["email"] or not t["email_allowed"]):
                send=False; reason="EMAIL_UNAVAILABLE_OR_DISABLED"
            if send and channel=="SMS" and (not t["phone_e164"] or not t["sms_consent"] or t["sms_opt_out"]):
                send=False; reason="SMS_NO_CONSENT_OPTOUT_OR_NUMBER"
            key=(f"LEASE_RENEWAL|{lease['lease_id']}|{ref}|{channel}" if nt=="LEASE_RENEWAL" else f"{nt}|{tid}|{ref}|{channel}")
            if send and key in sent_keys:
                send=False; reason="ALREADY_SUBMITTED"
            if nt=="OVERDUE_RENT":
                _snap = outstanding_by_tid.get(tid, 0)
                amount_snapshot = (_snap + overdue_fee_for(lease)) if _snap > 0 else 0
            elif nt=="UPCOMING_RENT":
                # INC-10: the upcoming amount is the Tenant Rent (equal to Total
                # Rent for these conventional synthetic leases).
                amount_snapshot = int(lease["tenant_rent_cents"] or 0)
            else:
                amount_snapshot = 0
            add("ExpectedNotifications",run_date=run_date,notice_type=nt,tenant_id=tid,lease_id=lease["lease_id"],
                channel=channel,should_send=send,reason_code=reason,rent_period_or_lease_end=ref,
                amount_snapshot_cents=amount_snapshot,event_key=key)
            if send: due_people.add(tid);accepted_ch[channel]+=1
            else: suppressed+=1
    add("ExpectedRuns",run_date=run_date,notice_type=nt,eligible_tenants=len(due_people),
        email_sendable=accepted_ch["EMAIL"],sms_sendable=accepted_ch["SMS"],
        total_sendable=sum(accepted_ch.values()),expected_suppressed_channel_rows=suppressed,
        requires_ready=False)

# Ensure every row matches schema and write in canonical import order.
ORDER=["Landlords","Properties","Tenants","Leases","Charges","Payments","Allocations","FeePolicies",
       "Reconciliation","Holds","Templates","SendLog","RunLog","AuditLog","Settings","Unpaid Rent",
       "OutstandingRent","ExpectedBalances","ExpectedNotifications","ExpectedRuns"]
for tab in ORDER:
    path=CSV_DIR/f"{tab.replace(' ','_')}.csv"
    with path.open("w", newline="", encoding="utf-8-sig") as f:
        writer=csv.DictWriter(f,fieldnames=HEADERS[tab])
        writer.writeheader()
        for row in DATA[tab]:
            writer.writerow(row)

scenarios = [
 {"test_id":"AT-01","name":"Calendar month-end dates and leap year","base_run_date":"2026-11-25","mutation":"Test due-date algorithm for Feb 2027, Feb 2028, Apr 2027 and Dec 2026.","assertion":"last_day - 5 days; 2027-02-23, 2028-02-24, 2027-04-25, 2026-12-26"},
 {"test_id":"AT-02","name":"Partial rent and fee arithmetic","base_run_date":"2026-12-06","mutation":"Use T-001: confirmed outstanding rent 40000 (from 150000 charge less 110000 paid); approved fee 5000.","assertion":"unpaid_rent_cents=40000; unpaid_fee_cents=5000; notice amount 45000"},
 {"test_id":"AT-03","name":"Two partial payments","base_run_date":"2026-12-06","mutation":"Inspect existing T-003 35% + 25% payment transactions.","assertion":"remaining rent = 40% of charge, allowing integer-cent rounding; two payment IDs preserved"},
 {"test_id":"AT-04","name":"Missing balance snapshot fail-closed","base_run_date":"2026-12-06","mutation":"Clone baseline; delete the T-001 outstanding-rent snapshot for 2026-12.","assertion":"Overdue decision is HOLD with NO_OUTSTANDING_BALANCE; no amount is guessed"},
 {"test_id":"AT-05","name":"Paid in full suppressed","base_run_date":"2026-12-06","mutation":"Use T-010 ($0 confirmed outstanding rent).","assertion":"Neither channel sends an overdue reminder"},
 {"test_id":"AT-06","name":"Stale balance snapshot","base_run_date":"2026-12-06","mutation":"Clone baseline; set T-001 snapshot as_of_date before 2026-12-01.","assertion":"Overdue decision is HOLD with OUTSTANDING_BALANCE_STALE; no send"},
 {"test_id":"AT-07","name":"Fee waiver and no duplicate posting","base_run_date":"2026-12-06","mutation":"Use existing T-009 posted fee charge plus reversing adjustment; attempt posting same policy key again.","assertion":"Fee balance zero for T-009; the overdue notice adds no waived fee; second duplicate policy fee rejected"},
 {"test_id":"AT-08","name":"Prior balance separated from current month","base_run_date":"2026-12-06","mutation":"Use T-026 December prepaid but October historical shortfall remains.","assertion":"No overdue claim for December rent; older debt shown separately in UI"},
 {"test_id":"AT-09","name":"Renewal clamp and suppression","base_run_date":"2026-11-20","mutation":"Use T-001 end Jan 20; T-005 end Jan 31; T-006 renewed; T-009 Aug 31; T-010 Jun 30.","assertion":"Correct renewal dates Nov 20, Nov 30, Jun 30, Apr 30; renewed lease excluded"},
 {"test_id":"AT-10","name":"Double trigger and unknown outcome","base_run_date":"2026-11-20","mutation":"Try duplicate already-accepted T-007 renewal SMS and old T-004 unknown result.","assertion":"No duplicate SMS; UNKNOWN_REVIEW does not auto-retry"},
 {"test_id":"AT-11","name":"Channel suppression and consent","base_run_date":"2026-11-25","mutation":"Use T-015 missing email, T-016 SMS opt-out, T-019 disabled email, T-044 missing phone.","assertion":"Ineligible channel never called; eligible other channel handled independently"},
 {"test_id":"AT-12","name":"Mock delivery exception","base_run_date":"2026-11-25","mutation":"Inject provider error and timeout into mock adapter without network calls.","assertion":"FAILED/UNKNOWN_REVIEW status logged, owner alert, no blind retry"},
 {"test_id":"AT-13","name":"Audit and import totals","base_run_date":"2026-12-06","mutation":"Import all CSVs into isolated workbook and recompute all expected balances.","assertion":"Exact cent-for-cent reconciliation, unique IDs and event keys"},
 {"test_id":"AT-14","name":"Unauthorized application caller","base_run_date":"2026-11-25","mutation":"Mock caller as outside login email.","assertion":"Every protected Apps Script endpoint denies access"},
 {"test_id":"AT-15","name":"Dry-run mode cannot send","base_run_date":"2026-11-25","mutation":"Use seeded Settings LIVE_SEND_ENABLED=false, EMAIL_ENABLED=false, SMS_ENABLED=false.","assertion":"No external provider requests or real emails; preview/logging allowed"},
 {"test_id":"EX-01","name":"Balance correction replaces the previous entry","base_run_date":"2026-12-06","mutation":"Record a corrected outstanding-rent snapshot for T-001 with a later as-of date.","assertion":"The latest snapshot replaces the previous one for tenant+period; the next preview uses the corrected amount"},
 {"test_id":"EX-02","name":"Fee-only account suppresses overdue rent","base_run_date":"2026-12-06","mutation":"Use T-018: confirmed outstanding rent is $0 though a legacy fee charge remains.","assertion":"No OVERDUE_RENT notice; the confirmed balance drives the decision"},
 {"test_id":"EX-03","name":"Tenant period hold","base_run_date":"2026-12-06","mutation":"Add active December hold for T-011.","assertion":"T-011 suppressed by the hold; other eligible tenants unaffected"},
 {"test_id":"EX-04","name":"Three tenants inactive","base_run_date":"2026-11-25","mutation":"Use T-048,T-049,T-050.","assertion":"Excluded from all three production workflows"},
 {"test_id":"EX-05","name":"Prepaid future rent receives upcoming reminder","base_run_date":"2026-11-25","mutation":"Use T-016 December rent prepaid Nov 15, but upcoming reminder default sends to active tenants.","assertion":"Upcoming reminder may send; no overdue Dec rent notice"},
]
(ROOT/"TestScenarios.json").write_text(json.dumps({"data_set":"Rent & Lease Reminder Manager synthetic fixture", "fixture_seed":SEED,"default_as_of_date":"2026-12-06","scenarios":scenarios},indent=2),encoding="utf-8")

manifest={"fixture_name":"rent-lease-synthetic-data","schema_version":"1.0","generator_seed":SEED,
  "created_for":"one landlord, approximately fifty Georgia tenants", "as_of":"2026-12-06T08:30:00-05:00 (SIMULATED future test snapshot)",
  "safe_for_live_sending":False,"cities":dict(Counter(t["city"] for t in DATA["Tenants"])),
  "tenant_statuses":dict(Counter("ACTIVE" if t["active"] else "INACTIVE" for t in DATA["Tenants"])),
  "file_rows":{tab:len(DATA[tab]) for tab in ORDER},
  "workflow_run_examples":DATA["ExpectedRuns"],
  "data_files":["csv/"+tab.replace(" ","_")+".csv" for tab in ORDER],
  "contains_real_personal_information":False,"all_contact_destinations": "reserved .test email domains and US 555-01xx numbers"}
(ROOT/"manifest.json").write_text(json.dumps(manifest,indent=2),encoding="utf-8")

if __name__=="__main__":
    print(json.dumps(manifest,indent=2))
