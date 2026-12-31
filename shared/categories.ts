import type { ExpenseCategory } from './types.js';

export interface CategoryDef {
  id: ExpenseCategory;
  label: string;
  /** Soft main color used for the icon chip / chart bar */
  color: string;
  /** Keywords used to auto-suggest a category from the expense description */
  keywords: string[];
}

export const DEFAULT_CATEGORY: ExpenseCategory = 'altro';

export const CATEGORIES: CategoryDef[] = [
  {
    id: 'ristorante',
    label: 'Cibo e ristoranti',
    color: '#db2777',
    keywords: [
      'cena', 'pranzo', 'colazione', 'ristorante', 'trattoria', 'pizzeria', 'pizza', 'sushi',
      'aperitivo', 'bar', 'caffè', 'gelato', 'panino', 'hamburger', 'kebab', 'brunch', 'merenda',
    ],
  },
  {
    id: 'alimentari',
    label: 'Alimentari',
    color: '#0d9488',
    keywords: [
      'supermercato', 'alimentari', 'mercato', 'frutta', 'verdura', 'drogheria', 'macelleria',
      'panetteria', 'pasticceria', 'pescheria', 'dispensa', 'colazione a casa',
    ],
  },
  {
    id: 'trasporto',
    label: 'Trasporti',
    color: '#0284c7',
    keywords: [
      'benzina', 'gasolio', 'taxi', 'treno', 'aereo', 'volo', 'parcheggio', 'autostrada',
      'pedaggio', 'bus', 'metro', 'traghetto', 'noleggio', 'autonoleggio', 'carburante', 'gommista',
    ],
  },
  {
    id: 'alloggio',
    label: 'Alloggio',
    color: '#7c3aed',
    keywords: [
      'hotel', 'airbnb', 'albergo', 'affitto', 'b&b', 'ostello', 'campeggio', 'bungalow',
      'casa vacanze', 'appartamento', 'pernottamento', 'villaggio turistico',
    ],
  },
  {
    id: 'bollette',
    label: 'Bollette e utenze',
    color: '#b45309',
    keywords: [
      'bolletta', 'bollette', 'luce', 'gas', 'acqua', 'telefono', 'internet', 'condominio',
      'elettricità', 'utenza', 'tari', 'canone',
    ],
  },
  {
    id: 'shopping',
    label: 'Shopping',
    color: '#9333ea',
    keywords: ['shopping', 'vestiti', 'scarpe', 'abbigliamento', 'regalo', 'amazon', 'negozio'],
  },
  {
    id: 'salute',
    label: 'Salute',
    color: '#e11d48',
    keywords: ['farmacia', 'medico', 'dottore', 'dentista', 'visita medica', 'medicine', 'ospedale', 'palestra', 'fisioterapia'],
  },
  {
    id: 'divertimento',
    label: 'Divertimento',
    color: '#ea580c',
    keywords: [
      'cinema', 'teatro', 'concerto', 'biglietti', 'gioco', 'giochi', 'escursione', 'tour',
      'museo', 'spettacolo', 'parco', 'piscina', 'spiaggia', 'boat', 'barca', 'noleggio barca',
    ],
  },
  { id: 'altro', label: 'Altro', color: '#64748b', keywords: [] },
];

const BY_ID = new Map(CATEGORIES.map((c) => [c.id, c]));

export function isExpenseCategory(value: unknown): value is ExpenseCategory {
  return typeof value === 'string' && BY_ID.has(value as ExpenseCategory);
}

export function categoryDef(id: ExpenseCategory | string | undefined | null): CategoryDef {
  return BY_ID.get((id ?? DEFAULT_CATEGORY) as ExpenseCategory) ?? BY_ID.get(DEFAULT_CATEGORY)!;
}

/** Suggests a category from free text (typically an expense description). */
export function suggestCategory(text: string): ExpenseCategory {
  const haystack = ` ${text.toLowerCase()} `;
  for (const def of CATEGORIES) {
    if (def.id === DEFAULT_CATEGORY) continue;
    if (def.keywords.some((k) => haystack.includes(k))) return def.id;
  }
  return DEFAULT_CATEGORY;
}
