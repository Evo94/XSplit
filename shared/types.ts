export type SplitMode = 'equal' | 'exact' | 'percent' | 'shares' | 'consumption';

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

/** A proposed edit to an expense, awaiting confirmation by the expense creator. */
export interface ExpenseProposal {
  description: string;
  amountCents: number;
  payerId: string;
  /** ISO date (YYYY-MM-DD) */
  date: string;
  category: ExpenseCategory;
  splitMode: SplitMode;
  shares: Record<string, number>;
  /** Member id who proposed the change */
  proposedBy: string;
  /** ISO timestamp */
  proposedAt: string;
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
  /** Member id of whoever created the expense (only they can confirm edits / delete) */
  createdBy: string;
  /** Pending edit proposed by another member, awaiting confirmation by the creator */
  pendingEdit?: ExpenseProposal | null;
  splitMode: SplitMode;
  /**
   * Keyed by participant member id.
   * equal: ignored (every key participates equally)
   * exact: amount in cents
   * percent: percentage (0..100)
   * shares: arbitrary positive weight
   * consumption: consumption units (e.g. beers) — amount split proportionally to units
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

export interface UpdateExpenseResult {
  group: Group;
  expense: Expense;
  /** true when the change was applied immediately (actor is the creator), false when stored as a proposal */
  applied: boolean;
}

export interface CreateExpenseInput {
  /** Member performing the action (creator-tracking / edit-confirmation workflow) */
  actorMemberId?: string;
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
  /** Member performing the action; expenses created by others become proposals instead of direct edits */
  actorMemberId?: string;
  memberIds: string[];
  expenseIds?: string[];
  /** When true, only equal-split expenses are updated (default true) */
  equalOnly?: boolean;
}

export interface ApiError {
  error: string;
}
