import {
  AlertTriangle,
  Calculator,
  Equal,
  Percent,
  Scale,
  Sparkles,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  computeShares,
  formatMoney,
  getLateJoiners,
  parseAmountToCents,
  todayISO,
  validateExpense,
} from '../../shared/money.js';
import { CATEGORIES, categoryDef, suggestCategory } from '../../shared/categories.js';
import type { CreateExpenseInput, Expense, ExpenseCategory, Group, SplitMode } from '../../shared/types.js';
import { CATEGORY_ICONS } from './categoryIcons.tsx';
import { Avatar, Sheet } from './ui.tsx';

const MODES: { id: SplitMode; label: string; icon: typeof Equal }[] = [
  { id: 'equal', label: 'Equa', icon: Equal },
  { id: 'exact', label: 'Importi', icon: Calculator },
  { id: 'percent', label: '%', icon: Percent },
  { id: 'shares', label: 'Quote', icon: Scale },
];

function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2).replace('.', ',');
}

export function ExpenseForm({
  group,
  expense,
  currentMemberId,
  onSave,
  onRequestDelete,
  onClose,
}: {
  group: Group;
  expense?: Expense;
  currentMemberId?: string | null;
  onSave: (input: CreateExpenseInput) => Promise<void>;
  onRequestDelete?: () => void;
  onClose: () => void;
}) {
  const editing = Boolean(expense);
  const lateJoiners = useMemo(
    () => (expense ? getLateJoiners(group, expense) : []),
    [expense, group],
  );
  const lateIds = useMemo(() => new Set(lateJoiners.map((m) => m.id)), [lateJoiners]);

  const initialIncluded = useMemo(() => {
    if (expense) {
      const set = new Set(Object.keys(expense.shares));
      if (expense.splitMode === 'equal') lateJoiners.forEach((m) => set.add(m.id));
      return set;
    }
    return new Set(group.members.filter((m) => m.active).map((m) => m.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expense]);

  const initialValues = useMemo(() => {
    const values: Record<string, string> = {};
    for (const m of group.members) {
      if (expense && m.id in expense.shares) {
        const v = expense.shares[m.id];
        values[m.id] = expense.splitMode === 'exact' ? centsToInput(v) : String(v);
      } else if (expense?.splitMode === 'shares') {
        values[m.id] = '1';
      } else {
        values[m.id] = '';
      }
    }
    return values;
  }, [expense, group.members]);

  const [description, setDescription] = useState(expense?.description ?? '');
  const [amountStr, setAmountStr] = useState(expense ? centsToInput(expense.amountCents) : '');
  const [payerId, setPayerId] = useState(
    expense?.payerId ??
      (currentMemberId && group.members.some((m) => m.id === currentMemberId)
        ? currentMemberId
        : group.members.find((m) => m.active)?.id ?? group.members[0]?.id ?? ''),
  );
  const [date, setDate] = useState(expense?.date ?? todayISO());
  const [mode, setMode] = useState<SplitMode>(expense?.splitMode ?? 'equal');
  const [category, setCategory] = useState<ExpenseCategory>(expense?.category ?? 'altro');
  const [categoryTouched, setCategoryTouched] = useState(Boolean(expense));
  const [included, setIncluded] = useState<Set<string>>(initialIncluded);
  const [values, setValues] = useState<Record<string, string>>(initialValues);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const amountCents = parseAmountToCents(amountStr) ?? 0;

  const buildShares = (): Record<string, number> => {
    const shares: Record<string, number> = {};
    for (const id of included) {
      if (mode === 'equal') shares[id] = 1;
      else if (mode === 'exact') shares[id] = parseAmountToCents(values[id] ?? '') ?? 0;
      else if (mode === 'percent') shares[id] = Number((values[id] ?? '').replace(',', '.')) || 0;
      else shares[id] = Number((values[id] ?? '').replace(',', '.')) || 0;
    }
    return shares;
  };

  const previewShares = useMemo(() => {
    if (!included.size || amountCents <= 0) return {} as Record<string, number>;
    const temp: Expense = {
      id: expense?.id ?? 'preview',
      description,
      amountCents,
      payerId,
      date,
      category,
      splitMode: mode,
      shares: buildSharesSafe(),
      createdAt: expense?.createdAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    try {
      return computeShares(temp, group);
    } catch {
      return {} as Record<string, number>;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [included, values, mode, amountCents, payerId, date, description, expense, group]);

  function buildSharesSafe(): Record<string, number> {
    const shares: Record<string, number> = {};
    for (const id of included) {
      if (mode === 'equal') shares[id] = 1;
      else if (mode === 'exact') shares[id] = parseAmountToCents(values[id] ?? '') ?? 0;
      else shares[id] = Number((values[id] ?? '').replace(',', '.')) || 0;
    }
    return shares;
  }

  const exactSum = useMemo(
    () => [...included].reduce((s, id) => s + (parseAmountToCents(values[id] ?? '') ?? 0), 0),
    [included, values],
  );
  const percentSum = useMemo(
    () => [...included].reduce((s, id) => s + (Number((values[id] ?? '').replace(',', '.')) || 0), 0),
    [included, values],
  );

  const toggleIncluded = (memberId: string) => {
    setIncluded((prev) => {
      const next = new Set(prev);
      if (next.has(memberId)) {
        next.delete(memberId);
      } else {
        next.add(memberId);
        setValues((vals) => {
          if (vals[memberId]) return vals;
          if (mode === 'shares') return { ...vals, [memberId]: '1' };
          if (mode === 'percent') {
            const count = next.size;
            return { ...vals, [memberId]: count ? (100 / count).toFixed(2).replace('.', ',') : '' };
          }
          return vals;
        });
      }
      return next;
    });
  };

  const setValue = (memberId: string, v: string) => setValues((prev) => ({ ...prev, [memberId]: v }));

  const equalizePercents = () => {
    const ids = [...included];
    if (!ids.length) return;
    const each = Math.floor((100 / ids.length) * 100) / 100;
    setValues((prev) => {
      const next = { ...prev };
      ids.forEach((id, i) => {
        if (i === ids.length - 1) {
          const others = each * (ids.length - 1);
          next[id] = (100 - others).toFixed(2).replace('.', ',');
        } else {
          next[id] = each.toFixed(2).replace('.', ',');
        }
      });
      return next;
    });
  };

  const handleSave = async () => {
    setError(null);
    const cents = parseAmountToCents(amountStr);
    if (cents === null || cents <= 0) {
      setError('Inserisci un importo valido maggiore di zero (es. 12,50).');
      return;
    }
    const input: CreateExpenseInput = {
      description: description.trim() || 'Spesa',
      amountCents: cents,
      payerId,
      date: date || todayISO(),
      category,
      splitMode: mode,
      shares: buildShares(),
    };
    const validationError = validateExpense(
      { amountCents: cents, splitMode: mode, shares: input.shares, payerId, category },
      group,
    );
    if (validationError) {
      setError(validationError);
      return;
    }
    setSaving(true);
    try {
      await onSave(input);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Errore durante il salvataggio.');
    } finally {
      setSaving(false);
    }
  };

  const footerNote = (): { text: string; cls: string } => {
    if (mode === 'equal') {
      const each = previewShares[Object.keys(previewShares)[0]];
      if (each !== undefined && included.size > 0) {
        return { text: `Quota a testa: ${formatMoney(each, group.currency)}`, cls: 'info' };
      }
      return { text: 'Ogni partecipante paga una quota uguale.', cls: 'info' };
    }
    if (mode === 'exact') {
      const remaining = amountCents - exactSum;
      if (!amountCents) return { text: 'Inserisci importo e quote per ogni persona.', cls: 'info' };
      if (remaining === 0) return { text: 'Totale corretto ✓', cls: 'ok' };
      return {
        text:
          remaining > 0
            ? `Mancano ${formatMoney(remaining, group.currency)} da assegnare`
            : `Superi il totale di ${formatMoney(-remaining, group.currency)}`,
        cls: 'bad',
      };
    }
    if (mode === 'percent') {
      const diff = Math.round((100 - percentSum) * 100) / 100;
      if (diff === 0) return { text: 'Le percentuali sommano a 100% ✓', cls: 'ok' };
      return { text: `Somma attuale: ${percentSum.toFixed(2).replace('.', ',')}%`, cls: 'bad' };
    }
    return { text: 'Le quote definiscono le proporzioni (es. Anna 1, Marco 2 = Marco paga il doppio).', cls: 'info' };
  };

  const note = footerNote();

  return (
    <Sheet
      title={editing ? 'Modifica spesa' : 'Nuova spesa'}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Annulla
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void handleSave()} disabled={saving}>
            {saving ? 'Salvataggio…' : editing ? 'Salva modifiche' : 'Aggiungi spesa'}
          </button>
        </>
      }
    >
      {error && (
        <div className="error-banner">
          <AlertTriangle /> <span>{error}</span>
        </div>
      )}

      {editing && lateJoiners.length > 0 && (
        <div className="info-banner">
          <UserPlus />
          <span>
            <strong>{lateJoiners.map((m) => m.name).join(', ')}</strong> si {lateJoiners.length === 1 ? 'è unito' : 'sono uniti'} dopo
            questa spesa. Includili qui sotto per dividere anche con loro.
          </span>
        </div>
      )}

      <div className="field">
        <label htmlFor="exp-desc">Descrizione</label>
        <input
          id="exp-desc"
          className="input"
          placeholder="Es. Cena, benzina, affitto…"
          value={description}
          onChange={(e) => {
            setDescription(e.target.value);
            if (!categoryTouched) setCategory(suggestCategory(e.target.value));
          }}
        />
      </div>

      <div className="field">
        <label>Categoria</label>
        <div className="category-grid" role="radiogroup" aria-label="Categoria spesa">
          {CATEGORIES.map((def) => {
            const Icon = CATEGORY_ICONS[def.id];
            const isSelected = category === def.id;
            return (
              <button
                key={def.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                className={`category-option${isSelected ? ' selected' : ''}`}
                style={isSelected ? { borderColor: def.color, background: `${def.color}1f` } : undefined}
                onClick={() => {
                  setCategory(def.id);
                  setCategoryTouched(true);
                }}
              >
                <span style={{ color: def.color, display: 'grid', placeItems: 'center' }}>
                  <Icon />
                </span>
                {def.label}
              </button>
            );
          })}
        </div>
        {!categoryTouched && category !== 'altro' && (
          <p className="small-note" style={{ marginTop: 2 }}>
            Categoria suggerita dalla descrizione: {categoryDef(category).label}
          </p>
        )}
      </div>

      <div className="field">
        <label htmlFor="exp-amount">Importo totale ({group.currency})</label>
        <input
          id="exp-amount"
          className="input input-amount"
          inputMode="decimal"
          placeholder="0,00"
          value={amountStr}
          onChange={(e) => setAmountStr(e.target.value)}
        />
      </div>

      <div className="row">
        <div className="field">
          <label htmlFor="exp-payer">Ha pagato</label>
          <select id="exp-payer" className="input" value={payerId} onChange={(e) => setPayerId(e.target.value)}>
            {group.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
                {m.active ? '' : ' (inattivo)'}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="exp-date">Data</label>
          <input id="exp-date" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>

      <div className="field" style={{ marginBottom: 8 }}>
        <label>Come dividere</label>
      </div>
      <div className="segmented" role="tablist" aria-label="Modalità di divisione">
        {MODES.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={mode === id}
            className={mode === id ? 'active' : ''}
            onClick={() => setMode(id)}
          >
            <Icon /> {label}
          </button>
        ))}
      </div>

      {mode === 'percent' && (
        <button type="button" className="btn btn-teal btn-sm mb0" onClick={equalizePercents} style={{ marginBottom: 10 }}>
          <Sparkles /> Percentuali eque tra i selezionati
        </button>
      )}

      <div>
        {group.members.map((member) => {
          const isIncluded = included.has(member.id);
          const isLate = lateIds.has(member.id);
          return (
            <div key={member.id} className={`participant-row${isIncluded ? ' included' : ''}`}>
              <button
                type="button"
                className={`checkbox${isIncluded ? ' on' : ''}`}
                onClick={() => toggleIncluded(member.id)}
                aria-label={isIncluded ? `Escludi ${member.name}` : `Includi ${member.name}`}
                aria-pressed={isIncluded}
              >
                {isIncluded && <span style={{ fontSize: 15, lineHeight: 1 }}>✓</span>}
              </button>
              <Avatar member={member} size="sm" />
              <div className="pname">
                {member.name}
                {isLate && <span className="tag warn" style={{ marginLeft: 6 }}>Nuovo</span>}
                {!member.active && <span className="tag" style={{ marginLeft: 6 }}>non attivo</span>}
              </div>
              {isIncluded && mode !== 'equal' && (
                <div className="flex-gap" style={{ alignItems: 'center', flex: 'none' }}>
                  <div className="pval">
                    <input
                      inputMode="decimal"
                      aria-label={`Valore per ${member.name}`}
                      placeholder="0"
                      value={values[member.id] ?? ''}
                      onChange={(e) => setValue(member.id, e.target.value)}
                    />
                  </div>
                  <span className="psuffix">{mode === 'exact' ? group.currency : mode === 'percent' ? '%' : 'quote'}</span>
                </div>
              )}
              {isIncluded && previewShares[member.id] !== undefined && (
                <span className="preview-share">{formatMoney(previewShares[member.id], group.currency)}</span>
              )}
            </div>
          );
        })}
      </div>

      <p className={`form-foot-note ${note.cls}`}>{note.text}</p>

      {editing && onRequestDelete && (
        <button
          type="button"
          className="btn btn-danger btn-block"
          onClick={onRequestDelete}
          style={{ marginTop: 4 }}
        >
          <Trash2 /> Elimina spesa
        </button>
      )}
    </Sheet>
  );
}
