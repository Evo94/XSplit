import { describe, expect, it } from 'vitest';
import { categoryDef, isExpenseCategory, suggestCategory } from './categories.js';
import {
  allocateEqual,
  equalPercents,
  equalizeOthersPercent,
  applyProposal,
  creatorOf,
  allocateWeighted,
  computeShares,
  getBalances,
  getLateJoiners,
  includeMembersInExpense,
  parseAmountToCents,
  simplifyDebts,
  suggestPayer,
  validateExpense,
} from './money.js';
import type { Expense, Group, Member } from './types.js';

function member(id: string, name: string, joinedAt: string): Member {
  return { id, name, color: '#000000', joinedAt, active: true };
}

function expense(partial: Partial<Expense>): Expense {
  return {
    id: 'e1',
    description: 'Test',
    amountCents: 3000,
    payerId: 'a',
    date: '2026-01-01',
    category: 'altro',
    createdBy: 'a',
    splitMode: 'equal',
    shares: { a: 1, b: 1, c: 1 },
    createdAt: '2026-01-01T10:00:00.000Z',
    updatedAt: '2026-01-01T10:00:00.000Z',
    ...partial,
  };
}

describe('parseAmountToCents', () => {
  it('parses italian and international formats', () => {
    expect(parseAmountToCents('12,50')).toBe(1250);
    expect(parseAmountToCents('12.50')).toBe(1250);
    expect(parseAmountToCents('1.234,56')).toBe(123456);
    expect(parseAmountToCents('7')).toBe(700);
    expect(parseAmountToCents(' 9,9 ')).toBe(990);
  });
  it('rejects invalid input', () => {
    expect(parseAmountToCents('')).toBeNull();
    expect(parseAmountToCents('abc')).toBeNull();
    expect(parseAmountToCents('-5')).toBeNull();
  });
});

describe('allocations always sum to total', () => {
  it('allocateEqual distributes leftover cents deterministically', () => {
    const result = allocateEqual(1000, ['a', 'b', 'c']);
    expect(result).toEqual([334, 333, 333].reduce((acc, v, i) => ({ ...acc, [['a', 'b', 'c'][i]]: v }), {}));
    expect(Object.values(result).reduce((s, v) => s + v, 0)).toBe(1000);
  });
  it('allocateWeighted respects proportions and sums exactly', () => {
    const result = allocateWeighted(1001, { a: 1, b: 2 });
    expect(Object.values(result).reduce((s, v) => s + v, 0)).toBe(1001);
    expect(result.b).toBeGreaterThan(result.a * 1.9);
  });
});

describe('computeShares', () => {
  const group: Group = {
    id: 'g1',
    name: 'Test',
    currency: 'EUR',
    joinCode: 'ABC123',
    createdAt: '2026-01-01T09:00:00.000Z',
    members: [
      member('a', 'Anna', '2026-01-01T09:00:00.000Z'),
      member('b', 'Marco', '2026-01-01T09:00:00.000Z'),
      member('c', 'Sara', '2026-01-01T09:00:00.000Z'),
    ],
    expenses: [],
  };

  it('equal split', () => {
    expect(computeShares(expense({}), group)).toEqual({ a: 1000, b: 1000, c: 1000 });
  });

  it('percent split uses largest remainder', () => {
    const shares = computeShares(
      expense({ splitMode: 'percent', amountCents: 1000, shares: { a: 33.33, b: 33.33, c: 33.34 } }),
      group,
    );
    expect(Object.values(shares).reduce((s, v) => s + v, 0)).toBe(1000);
  });

  it('exact split keeps entered amounts', () => {
    const shares = computeShares(
      expense({ splitMode: 'exact', amountCents: 3000, shares: { a: 500, b: 2500 } }),
      group,
    );
    expect(shares).toEqual({ a: 500, b: 2500 });
  });
});

describe('balances and simplified debts', () => {
  it('computes who owes whom with minimal transfers', () => {
    const group: Group = {
      id: 'g1',
      name: 'Test',
      currency: 'EUR',
      joinCode: 'ABC123',
      createdAt: '2026-01-01T09:00:00.000Z',
      members: [
        member('a', 'Anna', '2026-01-01T09:00:00.000Z'),
        member('b', 'Marco', '2026-01-01T09:00:00.000Z'),
        member('c', 'Sara', '2026-01-01T09:00:00.000Z'),
      ],
      expenses: [expense({})],
    };
    const balances = getBalances(group);
    expect(balances).toEqual({ a: 2000, b: -1000, c: -1000 });
    const debts = simplifyDebts(balances);
    expect(debts).toHaveLength(2);
    expect(debts.every((d) => d.to === 'a')).toBe(true);
    expect(debts.reduce((s, d) => s + d.amountCents, 0)).toBe(2000);
  });

  it('no debts when everyone is even', () => {
    expect(simplifyDebts({ a: 0, b: 0 })).toEqual([]);
  });
});

describe('late joiners', () => {
  const group: Group = {
    id: 'g1',
    name: 'Test',
    currency: 'EUR',
    joinCode: 'ABC123',
    createdAt: '2026-01-01T09:00:00.000Z',
    members: [
      member('a', 'Anna', '2026-01-01T09:00:00.000Z'),
      member('b', 'Marco', '2026-01-01T09:00:00.000Z'),
      member('d', 'Luca', '2026-06-01T09:00:00.000Z'),
    ],
    expenses: [],
  };

  it('detects members who joined after the expense and are not included', () => {
    const e = expense({ shares: { a: 1, b: 1 } });
    expect(getLateJoiners(group, e).map((m) => m.id)).toEqual(['d']);
  });

  it('does not flag members who already participate', () => {
    const e = expense({ shares: { a: 1, b: 1, d: 0 } });
    expect(getLateJoiners(group, e)).toEqual([]);
  });

  it('includeMembersInExpense adds equal weight 1 / custom weight 0 without mutating original', () => {
    const e = expense({ shares: { a: 1, b: 1 } });
    const updated = includeMembersInExpense(e, ['d']);
    expect(updated.shares.d).toBe(1);
    expect(e.shares.d).toBeUndefined();
    const custom = includeMembersInExpense(expense({ splitMode: 'percent', shares: { a: 50, b: 50 } }), ['d']);
    expect(custom.shares.d).toBe(0);
  });
});

describe('validateExpense', () => {
  const group: Group = {
    id: 'g1',
    name: 'Test',
    currency: 'EUR',
    joinCode: 'ABC123',
    createdAt: '2026-01-01T09:00:00.000Z',
    members: [member('a', 'Anna', '2026-01-01T09:00:00.000Z'), member('b', 'Marco', '2026-01-01T09:00:00.000Z')],
    expenses: [],
  };

  it('accepts a valid equal expense', () => {
    expect(validateExpense({ amountCents: 1000, payerId: 'a', splitMode: 'equal', shares: { a: 1, b: 1 }, category: 'altro' as const }, group)).toBeNull();
  });

  it('rejects unbalanced exact amounts', () => {
    const error = validateExpense(
      { amountCents: 1000, payerId: 'a', splitMode: 'exact', shares: { a: 400, b: 400 }, category: 'altro' as const },
      group,
    );
    expect(error).toMatch(/somma/i);
  });

  it('rejects percentages that do not sum to 100', () => {
    const error = validateExpense(
      { amountCents: 1000, payerId: 'a', splitMode: 'percent', shares: { a: 60, b: 60 }, category: 'altro' as const },
      group,
    );
    expect(error).toMatch(/100%/);
  });

  it('rejects unknown payer', () => {
    const error = validateExpense(
      { amountCents: 1000, payerId: 'zzz', splitMode: 'equal', shares: { a: 1 }, category: 'altro' as const },
      group,
    );
    expect(error).toBeTruthy();
  });
});

describe('categories', () => {
  it('recognizes valid category ids', () => {
    expect(isExpenseCategory('ristorante')).toBe(true);
    expect(isExpenseCategory('altro')).toBe(true);
    expect(isExpenseCategory('boh')).toBe(false);
    expect(isExpenseCategory(undefined)).toBe(false);
  });

  it('falls back to altro for unknown categories', () => {
    expect(categoryDef('inesistente').id).toBe('altro');
    expect(categoryDef(undefined).id).toBe('altro');
  });

  it('suggests categories from descriptions', () => {
    expect(suggestCategory('Cena in pizzeria')).toBe('ristorante');
    expect(suggestCategory('Spesa al supermercato')).toBe('alimentari');
    expect(suggestCategory('Benzina e autostrada')).toBe('trasporto');
    expect(suggestCategory('Hotel a Roma')).toBe('alloggio');
    expect(suggestCategory('Bolletta della luce')).toBe('bollette');
    expect(suggestCategory('Cinema e biglietti')).toBe('divertimento');
    expect(suggestCategory('Qualcosa di ignoto')).toBe('altro');
  });

  it('validateExpense rejects an unknown category', () => {
    const group: Group = {
      id: 'g1', name: 'Test', currency: 'EUR', joinCode: 'ABC123',
      createdAt: '2026-01-01T09:00:00.000Z',
      members: [member('a', 'Anna', '2026-01-01T09:00:00.000Z')],
      expenses: [],
    };
    const error = validateExpense(
      { amountCents: 1000, payerId: 'a', splitMode: 'equal', shares: { a: 1 }, category: 'boh' as never },
      group,
    );
    expect(error).toMatch(/categoria/i);
  });
});

describe('creator confirmation workflow helpers', () => {
  it('creatorOf returns createdBy and falls back to payerId for legacy records', () => {
    expect(creatorOf({ createdBy: 'c', payerId: 'a' })).toBe('c');
    expect(creatorOf({ createdBy: '', payerId: 'a' })).toBe('a');
  });

  it('applyProposal replaces fields, clears pending and keeps creator', () => {
    const base = expense({ createdBy: 'a', pendingEdit: null });
    const applied = applyProposal(base, {
      description: 'Nuova',
      amountCents: 5000,
      payerId: 'b',
      date: '2026-02-02',
      category: 'trasporto',
      splitMode: 'equal',
      shares: { a: 1, b: 1 },
      proposedBy: 'b',
      proposedAt: '2026-02-01T10:00:00.000Z',
    });
    expect(applied.description).toBe('Nuova');
    expect(applied.amountCents).toBe(5000);
    expect(applied.createdBy).toBe('a');
    expect(applied.pendingEdit).toBeNull();
  });
});

describe('optimal settlement (minimum money movements)', () => {
  it('finds the 3-transfer optimum where greedy largest-first needs 4', () => {
    // Zero-sum groups {C,D} and {A,B,E}: optimum = (2-1) + (3-1) = 3 transfers.
    const balances = { a: 200, b: 300, c: 400, d: -400, e: -500 };
    const debts = simplifyDebts(balances);
    expect(debts).toHaveLength(3);

    // Applying the transfers must zero every balance.
    const after: Record<string, number> = { ...balances };
    for (const d of debts) {
      after[d.from] += d.amountCents;
      after[d.to] -= d.amountCents;
    }
    expect(Object.values(after).every((v) => v === 0)).toBe(true);
  });

  it('pairs offsetting balances in one transfer each', () => {
    const debts = simplifyDebts({ a: 500, b: -500, c: 300, d: -300 });
    expect(debts).toHaveLength(2);
  });

  it('still settles correctly with many members (greedy fallback)', () => {
    const balances: Record<string, number> = {};
    for (let i = 0; i < 16; i++) balances[`m${i}`] = (i % 2 === 0 ? 1 : -1) * (100 + i * 37);
    // Force the sum to zero
    const sum = Object.values(balances).reduce((acc, v) => acc + v, 0);
    balances.m0 -= sum;
    const debts = simplifyDebts(balances);
    const after: Record<string, number> = { ...balances };
    for (const d of debts) {
      after[d.from] += d.amountCents;
      after[d.to] -= d.amountCents;
    }
    expect(Object.values(after).every((v) => v === 0)).toBe(true);
    expect(debts.length).toBeLessThanOrEqual(15);
  });
});

describe('suggestPayer', () => {
  const group: Group = {
    id: 'g1',
    name: 'Test',
    currency: 'EUR',
    joinCode: 'ABC123',
    createdAt: '2026-01-01T09:00:00.000Z',
    members: [
      member('a', 'Anna', '2026-01-01T09:00:00.000Z'),
      member('b', 'Marco', '2026-01-01T09:00:00.000Z'),
      member('c', 'Sara', '2026-01-01T09:00:00.000Z'),
    ],
    expenses: [expense({})], // Anna paid 3000 split equally -> a +2000, b -1000, c -1000
  };

  it('suggests the member who owes the most (first on ties)', () => {
    expect(suggestPayer(group)).toBe('b');
  });

  it('ignores the excluded expense when re-suggesting for an edit', () => {
    expect(suggestPayer(group, 'e1')).toBe('a'); // all zero -> first active member
  });

  it('skips inactive members', () => {
    const g2: Group = {
      ...group,
      members: group.members.map((m) => (m.id === 'b' ? { ...m, active: false } : m)),
    };
    expect(suggestPayer(g2)).toBe('c');
  });
});

describe('percent auto-balance helpers', () => {
  it('equalPercents splits 100 equally with exact 2-decimal sum', () => {
    const result = equalPercents(['a', 'b', 'c']);
    expect(result).toEqual({ a: 33.33, b: 33.33, c: 33.34 });
    expect(Object.values(result).reduce((sum, v) => sum + v, 0)).toBeCloseTo(100, 6);
    expect(equalPercents(['a'])).toEqual({ a: 100 });
    expect(equalPercents([])).toEqual({});
  });

  it('equalizeOthersPercent keeps the total at 100 spreading the rest equally', () => {
    const next = equalizeOthersPercent({ a: 33.33, b: 33.33, c: 33.34 }, ['a', 'b', 'c'], 'a', 50);
    expect(next).toEqual({ a: 50, b: 25, c: 25 });

    const next2 = equalizeOthersPercent({ a: 50, b: 25, c: 25 }, ['a', 'b', 'c'], 'b', 10);
    expect(next2).toEqual({ a: 45, b: 10, c: 45 });
  });

  it('clamps values to 0..100 and a single participant always gets 100%', () => {
    expect(equalizeOthersPercent({ a: 0, b: 100 }, ['a', 'b'], 'a', 150)).toEqual({ a: 100, b: 0 });
    expect(equalizeOthersPercent({ a: 30 }, ['a'], 'a', 30)).toEqual({ a: 100 });
    expect(equalizeOthersPercent({ a: 50, b: 50 }, ['a', 'b'], 'a', -20)).toEqual({ a: 0, b: 100 });
  });

  it('percent preview amounts follow the percentages (50% of €100 = €50)', () => {
    const group: Group = {
      id: 'g1',
      name: 'Test',
      currency: 'EUR',
      joinCode: 'ABC123',
      createdAt: '2026-01-01T09:00:00.000Z',
      members: [
        member('a', 'Anna', '2026-01-01T09:00:00.000Z'),
        member('b', 'Marco', '2026-01-01T09:00:00.000Z'),
      ],
      expenses: [],
    };
    const percents = equalizeOthersPercent({ a: 50, b: 50 }, ['a', 'b'], 'b', 50);
    const shares = computeShares(
      expense({ splitMode: 'percent', amountCents: 10000, shares: percents }),
      group,
    );
    expect(shares).toEqual({ a: 5000, b: 5000 });
  });
});
