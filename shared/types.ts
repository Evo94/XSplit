export type SplitMode = 'equal' | 'exact' | 'percent' | 'shares';

export type ExpenseCategory =
  | 'ristorante'
  | 'alimentari'
  | 'trasporto'
  | 'alloggio'
  | 'bollette'
  | 'shopping'
  | 'salute'
  | 'divertimento'
  | 'altro';

export interface Member {
  id: string;
  name: string;
  color: string;
  joinedAt: string;
  active: boolean;
}

export interface Expense {
  id: string;
  description: string;
  amountCents: number;
  /** Member id of whoever paid the expense */
  payerId: string;
  /** ISO date (YYYY-MM-DD) */
  date: string;
  category: ExpenseCategory;
  splitMode: SplitMode;
  /**
   * Keyed by participant member id.
   * equal: ignored (every key participates equally)
   * exact: amount in cents
   * percent: percentage (0..100)
   * shares: arbitrary positive weight
   */
  shares: Record<string, number>;
  createdAt: string;
  updatedAt: string;
}

export interface Group {
  id: string;
  name: string;
  currency: string;
  joinCode: string;
  createdAt: string;
  members: Member[];
  expenses: Expense[];
}

export interface GroupSummary {
  id: string;
  name: string;
  currency: string;
  joinCode: string;
  createdAt: string;
  memberCount: number;
  expenseCount: number;
  totalCents: number;
  /** Balance of the requesting member, if known */
  myBalanceCents?: number;
}

export interface Debt {
  from: string;
  to: string;
  amountCents: number;
}

export interface CreateGroupInput {
  name: string;
  creatorName: string;
  currency?: string;
}

export interface CreateExpenseInput {
  description: string;
  amountCents: number;
  payerId: string;
  date: string;
  category?: ExpenseCategory;
  splitMode: SplitMode;
  shares: Record<string, number>;
}

export interface AddMemberInput {
  name: string;
}

export interface BulkIncludeInput {
  memberIds: string[];
  expenseIds?: string[];
  /** When true, only equal-split expenses are updated (default true) */
  equalOnly?: boolean;
}

export interface ApiError {
  error: string;
}
