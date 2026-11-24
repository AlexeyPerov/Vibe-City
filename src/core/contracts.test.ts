import { describe, expect, it } from 'vitest';
import { BALANCE } from './config/balance.ts';
import { EXPENSE_LINES, type ExpenseLine } from './config/civic.ts';
import {
  allocationIssue,
  annuityPayment,
  ledgerClosing,
  ledgerIssue,
  loanInterest,
  loanIssue,
  loanPrincipalDue,
  outstandingAfter,
  massReportIssue,
  type CashLedger,
  type LoanState,
  type ServiceAllocation,
  type WasteMassReport,
} from './contracts.ts';

const zeroLines = (): Record<ExpenseLine, number> => Object.fromEntries(EXPENSE_LINES.map((l) => [l, 0])) as Record<ExpenseLine, number>;

describe('proto-2 and proto-3 contracts (P2-00, P3-00)', () => {
  it('loan (v3 shape, SC4 annuity): the payment and the outstanding amount follow the schedule', () => {
    const { termMonths, annualRateBp } = BALANCE.loans;
    const principal = 10_000;
    const loan: LoanState = { principal, termMonths, annualRateBp, payment: 123, monthsPaid: 0, outstanding: principal, takenTick: 90 };
    expect(annuityPayment(loan)).toBe(123);
    expect(loanIssue(loan)).toBeNull();
    // Month 1: interest round(10 000 · 850 / 120 000) = 71, principal 123 − 71 = 52.
    expect(loanInterest(loan)).toBe(71);
    expect(loanPrincipalDue(loan)).toBe(52);
    expect(outstandingAfter(loan, 1)).toBe(9_948);
    expect(loanIssue({ ...loan, monthsPaid: 1, outstanding: 9_948 })).toBeNull();
    const last = { ...loan, monthsPaid: 119, outstanding: outstandingAfter(loan, 119) };
    expect(loanIssue(last)).toBeNull();
    expect(loanPrincipalDue(last)).toBe(last.outstanding); // the last payment takes the rest
    expect(loanIssue({ ...loan, monthsPaid: 120, outstanding: 0 })).toMatch(/monthsPaid/);
    expect(loanIssue({ ...loan, outstanding: principal - 1 })).toMatch(/schedule says 10000/);
    expect(loanIssue({ ...loan, annualRateBp: -1 })).toMatch(/annualRateBp/);
    expect(loanIssue({ ...loan, payment: 200 })).toMatch(/payment: 200, the schedule says 123/);
    expect(loanIssue({ ...loan, principal: 0 })).toMatch(/principal/);
    expect(annuityPayment({ principal: 1_200, termMonths: 12, annualRateBp: 0 })).toBe(100);
    expect(loanInterest({ outstanding: 333, annualRateBp: 600 })).toBe(2);
  });

  it('ledger: closing = opening + taxes + gambling + draws − capital − operating − principal', () => {
    const ledger: CashLedger = {
      openingFunds: -500,
      taxes: { R: 900, C: 300, I: 200 },
      gambling: 100,
      loanDraws: 10_000,
      capitalOutflows: 4_500,
      operating: { ...zeroLines(), roads: 120, police: 176, loanInterest: 50 },
      principalPaid: 166,
    };
    expect(ledgerClosing(ledger)).toBe(-500 + 1400 + 100 + 10_000 - 4_500 - 346 - 166);
    expect(ledgerIssue(ledger, 5_988)).toBeNull();
    expect(ledgerIssue(ledger, 5_989)).toMatch(/closes at 5988/);
    expect(ledgerIssue({ ...ledger, gambling: -100 }, 0)).toMatch(/gambling/);
    expect(ledgerIssue({ ...ledger, loanDraws: -1 }, 0)).toMatch(/loanDraws/);
    expect(ledgerIssue({ ...ledger, operating: { ...ledger.operating, waste: 0.5 } }, 0)).toMatch(/operating\.waste/);
  });

  it('allocation: nobody over 100%, facilities and consumers add up, a stopped facility has no capacity', () => {
    const a: ServiceAllocation = {
      service: 'education',
      demand: 30,
      served: 25,
      facilities: [
        { id: 7, status: 'working', nominal: 20, places: 20, effective: 20, served: 20, users: 20 },
        { id: 9, status: 'working', nominal: 20, places: 10, effective: 10, served: 5, users: 5 },
        { id: 11, status: 'unfunded', nominal: 20, places: 0, effective: 0, served: 0, users: 0 },
      ],
      consumers: [
        { id: 1, demand: 20, served: 20, coverage: 1, gap: 'none' },
        { id: 2, demand: 10, served: 5, coverage: 0.5, gap: 'out_of_range' },
      ],
      reached: [3, 4],
    };
    expect(allocationIssue(a)).toBeNull();
    expect(allocationIssue({ ...a, consumers: [{ ...a.consumers[0]!, served: 21 }, a.consumers[1]!] })).toMatch(/consumer 1/);
    expect(allocationIssue({ ...a, facilities: [{ ...a.facilities[2]!, effective: 5 }] })).toMatch(/unfunded but has places or users/);
    expect(allocationIssue({ ...a, facilities: [a.facilities[0]!, a.facilities[1]!, { ...a.facilities[2]!, users: 3 }] })).toMatch(/unfunded but has places or users/);
    // Users (P3-07): at least what it serves, finite; places whole.
    expect(allocationIssue({ ...a, facilities: [{ ...a.facilities[0]!, users: 19 }, a.facilities[1]!, a.facilities[2]!] })).toMatch(/fewer users/);
    expect(allocationIssue({ ...a, facilities: [{ ...a.facilities[0]!, places: 2.5 }, a.facilities[1]!, a.facilities[2]!] })).toMatch(/facility 7/);
    expect(allocationIssue({ ...a, served: 26 })).toMatch(/totals/);
    expect(allocationIssue({ ...a, facilities: a.facilities.slice(1) })).toMatch(/facilities served 5/);
    // Coverage and gap follow what was served.
    expect(allocationIssue({ ...a, consumers: [{ ...a.consumers[0]!, coverage: 0.9 }, a.consumers[1]!] })).toMatch(/coverage/);
    expect(allocationIssue({ ...a, consumers: [a.consumers[0]!, { ...a.consumers[1]!, gap: 'none' }] })).toMatch(/gap none/);
    expect(allocationIssue({ ...a, consumers: [{ ...a.consumers[0]!, gap: 'over_capacity' }, a.consumers[1]!] })).toMatch(/gap over_capacity/);
    // A building without demand is not a consumer; ids ascend; reached buildings are not consumers.
    const zero = { id: 5, demand: 0, served: 0, coverage: 1, gap: 'none' as const };
    expect(allocationIssue({ ...a, consumers: [...a.consumers, zero] })).toMatch(/consumer 5/);
    expect(allocationIssue({ ...a, consumers: [a.consumers[1]!, a.consumers[0]!] })).toMatch(/ascending/);
    expect(allocationIssue({ ...a, reached: [4, 3] })).toMatch(/ascending/);
    expect(allocationIssue({ ...a, reached: [2] })).toMatch(/also a consumer/);
  });

  it('waste mass report: the city balance and its parts', () => {
    const r: WasteMassReport = {
      storedStart: 1000,
      generated: 300,
      // Not mass (P3-09): recycling lowers generation, it is not in the balance.
      recycled: 60,
      burned: 100,
      decomposed: 15,
      storedEnd: 1185,
      street: 185,
      landfill: 1000,
      landfilled: 100,
      collected: 200,
      landfillFree: 1500,
      intakeCapacity: 100,
      incinerationCapacity: 100,
      unprocessed: 160,
      unreachable: 25,
    };
    expect(massReportIssue(r)).toBeNull();
    expect(massReportIssue({ ...r, recycled: 0 })).toBeNull();
    expect(massReportIssue({ ...r, storedEnd: 1186, landfill: 1001 })).toMatch(/balance says 1185/);
    expect(massReportIssue({ ...r, street: 184 })).toMatch(/street \+ landfill/);
    expect(massReportIssue({ ...r, burned: -1 })).toMatch(/burned/);
    expect(massReportIssue({ ...r, unreachable: 24 })).toMatch(/unprocessed \+ unreachable/);
    expect(massReportIssue({ ...r, collected: 199 })).toMatch(/collected/);
    expect(massReportIssue({ ...r, incinerationCapacity: 99 })).toMatch(/burned 100 over/);
    expect(massReportIssue({ ...r, intakeCapacity: 99 })).toMatch(/landfilled 100 over/);
  });
});
