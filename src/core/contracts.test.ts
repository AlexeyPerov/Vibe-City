import { describe, expect, it } from 'vitest';
import { BALANCE } from './config/balance.ts';
import { EXPENSE_LINES, type ExpenseLine } from './config/civic.ts';
import {
  allocationIssue,
  ledgerClosing,
  ledgerIssue,
  loanInterest,
  loanIssue,
  loanPrincipalPart,
  massReportIssue,
  type CashLedger,
  type LoanState,
  type ServiceAllocation,
  type WasteMassReport,
} from './contracts.ts';

const zeroLines = (): Record<ExpenseLine, number> => Object.fromEntries(EXPENSE_LINES.map((l) => [l, 0])) as Record<ExpenseLine, number>;

describe('proto-2 and proto-3 contracts (P2-00, P3-00)', () => {
  it('loan (v3 shape, proto-2 schedule): equal whole parts, the outstanding amount follows the schedule', () => {
    const { principal, termMonths, annualRateBp } = BALANCE.loan;
    const loan: LoanState = { principal, termMonths, annualRateBp, payment: 166, monthsPaid: 0, outstanding: principal, takenTick: 90 };
    expect(loanPrincipalPart(loan)).toBe(166);
    expect(loanIssue(loan)).toBeNull();
    expect(loanIssue({ ...loan, monthsPaid: 59, outstanding: principal - 59 * 166 })).toBeNull();
    expect(principal - 59 * 166).toBe(206); // the last payment takes the rest
    expect(loanIssue({ ...loan, monthsPaid: 60, outstanding: 0 })).toMatch(/monthsPaid/);
    expect(loanIssue({ ...loan, outstanding: principal - 1 })).toMatch(/schedule says 10000/);
    expect(loanIssue({ ...loan, annualRateBp: -1 })).toMatch(/annualRateBp/);
    expect(loanIssue({ ...loan, payment: 200 })).toMatch(/payment: 200, the schedule says 166/);
    expect(loanIssue({ ...loan, principal: 0 })).toMatch(/principal/);
    // 600 bp a year is the proto-2 0.5 % a month: round(10 000 · 0.005) = 50.
    expect(loanInterest(loan)).toBe(50);
    expect(loanInterest({ outstanding: 333, annualRateBp: 600 })).toBe(2);
  });

  it('ledger: closing = opening + taxes + draws − capital − operating − principal', () => {
    const ledger: CashLedger = {
      openingFunds: -500,
      taxes: { R: 900, C: 300, I: 200 },
      loanDraws: 10_000,
      capitalOutflows: 4_500,
      operating: { ...zeroLines(), roads: 120, police: 176, loanInterest: 50 },
      principalPaid: 166,
    };
    expect(ledgerClosing(ledger)).toBe(-500 + 1400 + 10_000 - 4_500 - 346 - 166);
    expect(ledgerIssue(ledger, 5_888)).toBeNull();
    expect(ledgerIssue(ledger, 5_889)).toMatch(/closes at 5888/);
    expect(ledgerIssue({ ...ledger, loanDraws: -1 }, 0)).toMatch(/loanDraws/);
    expect(ledgerIssue({ ...ledger, operating: { ...ledger.operating, waste: 0.5 } }, 0)).toMatch(/operating\.waste/);
  });

  it('allocation: nobody over 100%, facilities and consumers add up, a stopped facility has no capacity', () => {
    const a: ServiceAllocation = {
      service: 'police',
      demand: 30,
      served: 25,
      facilities: [
        { id: 7, status: 'working', nominal: 20, effective: 20, served: 20 },
        { id: 9, status: 'working', nominal: 20, effective: 10, served: 5 },
        { id: 11, status: 'no_power', nominal: 20, effective: 0, served: 0 },
      ],
      consumers: [
        { id: 1, demand: 20, served: 20, coverage: 1, gap: 'none' },
        { id: 2, demand: 10, served: 5, coverage: 0.5, gap: 'out_of_range' },
      ],
      reached: [3, 4],
    };
    expect(allocationIssue(a)).toBeNull();
    expect(allocationIssue({ ...a, consumers: [{ ...a.consumers[0]!, served: 21 }, a.consumers[1]!] })).toMatch(/consumer 1/);
    expect(allocationIssue({ ...a, facilities: [{ ...a.facilities[2]!, effective: 5 }] })).toMatch(/no_power but has capacity/);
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
      recycled: 60,
      burned: 100,
      decomposed: 15,
      storedEnd: 1125,
      street: 125,
      landfill: 1000,
      landfilled: 100,
      landfillFree: 1500,
      intakeCapacity: 100,
      recyclingCapacity: 250,
      incinerationCapacity: 100,
      unprocessed: 100,
      unreachable: 25,
    };
    expect(massReportIssue(r)).toBeNull();
    expect(massReportIssue({ ...r, storedEnd: 1126, landfill: 1001 })).toMatch(/balance says 1125/);
    expect(massReportIssue({ ...r, street: 124 })).toMatch(/street \+ landfill/);
    expect(massReportIssue({ ...r, burned: -1 })).toMatch(/burned/);
    expect(massReportIssue({ ...r, unreachable: 24 })).toMatch(/unprocessed \+ unreachable/);
    expect(massReportIssue({ ...r, recyclingCapacity: 59 })).toMatch(/recycled 60 over/);
    expect(massReportIssue({ ...r, incinerationCapacity: 99 })).toMatch(/burned 100 over/);
    expect(massReportIssue({ ...r, intakeCapacity: 99 })).toMatch(/landfilled 100 over/);
  });
});
