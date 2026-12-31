import {
  BedDouble,
  Car,
  HeartPulse,
  ReceiptText,
  Shapes,
  ShoppingBag,
  ShoppingCart,
  Ticket,
  UtensilsCrossed,
  type LucideIcon,
} from 'lucide-react';
import { categoryDef } from '../../shared/categories.js';
import type { ExpenseCategory } from '../../shared/types.js';

export const CATEGORY_ICONS: Record<ExpenseCategory, LucideIcon> = {
  ristorante: UtensilsCrossed,
  alimentari: ShoppingCart,
  trasporto: Car,
  alloggio: BedDouble,
  bollette: ReceiptText,
  shopping: ShoppingBag,
  salute: HeartPulse,
  divertimento: Ticket,
  altro: Shapes,
};

/** Small soft-tinted badge showing category icon + label. */
export function CategoryBadge({ category }: { category: ExpenseCategory }) {
  const def = categoryDef(category);
  const Icon = CATEGORY_ICONS[def.id] ?? Shapes;
  return (
    <span
      className="cat-badge"
      style={{ background: `${def.color}26`, color: def.color }}
      title={def.label}
    >
      <Icon /> {def.label}
    </span>
  );
}

/** Rounded soft square with the category icon, used in expense rows. */
export function CategoryIconBox({ category }: { category: ExpenseCategory }) {
  const def = categoryDef(category);
  const Icon = CATEGORY_ICONS[def.id] ?? Shapes;
  return (
    <div className="cat-icon" style={{ background: `${def.color}26`, color: def.color }} aria-hidden>
      <Icon />
    </div>
  );
}
