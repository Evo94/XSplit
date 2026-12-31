import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  Clock,
  XCircle,
  Equal,
  Percent,
  Scale,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  allocateEqual,
  computeShares,
  equalPercents,
  equalizeOthersPercent,
  creatorOf,
  formatMoney,
  getLateJoiners,
  parseAmountToCents,
  suggestPayer,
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

function fmtPercent(value: number): string {
  return value.toFixed(2).replace('.', ',');
}

export function ExpenseForm({
  group,
  expense,
  currentMemberId,
  onSave,
  onRequestDelete,
  onConfirmProposal,
  onRejectProposal,
  onCancelProposal,
  onClose,
}: {
  group: Group;
  expense?: Expense;
  currentMemberId?: string | null;
  onSave: (input: CreateExpenseInput) => Promise<{ applied: boolean }>;
  onRequestDelete?: () => void;
  onConfirmProposal?: () => Promise<void>;
  onRejectProposal?: () => Promise<void>;
  onCancelProposal?: () => Promise<void>;
  onClose: () => void;
}) {
  const editing = Boolean(expense);
  const creatorId = expense ? creatorOf(expense) : null;
  const creatorMember = creatorId ? group.members.find((m) => m.id === creatorId) : undefined;
  const isCreator = Boolean(expense && currentMemberId && creatorId && currentMemberId === creatorId);
  const pending = expense?.pendingEdit ?? null;
  const isProposer = Boolean(pending && currentMemberId && pending.proposedBy === currentMemberId);
  const proposerMember = pending ? group.members.find((m) => m.id === pending.proposedBy) : undefined;
  const [proposalBusy, setProposalBusy] = useState(false);
  const [proposalError, setProposalError] = useState<string | null>(null);

  const runProposalAction = async (fn?: () => Promise<void>) => {
    if (!fn) return;
    setProposalError(null);
    setProposalBusy(true);
    try {
      await fn();
    } catch (e) {
      setProposalError(e instanceof Error ? e.message : 'Errore durante l’operazione.');
    } finally {
      setProposalBusy(false);
    }
  };

  const pendingDiff = useMemo(() => {
    if (!expense || !pending) return [] as string[];
    const lines: string[] = [];
    const memberName = (id: string) => group.members.find((m) => m.id === id)?.name ?? '?';
    if (pending.description !== expense.description) lines.push(`Descrizione: «${expense.description}» → «${pending.description}»`);
    if (pending.amountCents !== expense.amountCents)
      lines.push(`Importo: ${formatMoney(expense.amountCents, group.currency)} → ${formatMoney(pending.amountCents, group.currency)}`);
    if (pending.payerId !== expense.payerId) lines.push(`Ha pagato: ${memberName(expense.payerId)} → ${memberName(pending.payerId)}`);
    if (pending.date !== expense.date) lines.push(`Data: ${expense.date} → ${pending.date}`);
    if (pending.category !== expense.category)
      lines.push(`Categoria: ${categoryDef(expense.category).label} → ${categoryDef(pending.category).label}`);
    if (pending.splitMode !== expense.splitMode) lines.push('Modalità di divisione modificata');
    try {
      const oldShares = computeShares(expense, group);
      const proposedExpense: Expense = { ...expense, ...pending };
      const newShares = computeShares(proposedExpense, group);
      const ids = new Set([...Object.keys(oldShares), ...Object.keys(newShares)]);
      for (const id of ids) {
        const before = oldShares[id] ?? 0;
        const after = newShares[id] ?? 0;
        if (before !== after) {
          lines.push(`${memberName(id)}: ${formatMoney(before, group.currency)} → ${formatMoney(after, group.currency)}`);
        }
      }
    } catch {
      /* diff quote non disponibile */
    }
    return lines;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expense, pending, group]);
  // Creator (and the proposer) review/edit the pending proposal values directly in the form.
  const formSource = useMemo(() => {
    if (expense && pending && (isCreator || isProposer)) {
      return {
        description: pending.description,
        amountCents: pending.amountCents,
        payerId: pending.payerId,
        date: pending.date,
        category: pending.category,
        splitMode: pending.splitMode,
        shares: pending.shares,
      };
    }
    return expense;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expense, pending]);

  const lateJoiners = useMemo(
    () => (expense ? getLateJoiners(group, expense) : []),
    [expense, group],
  );
  const lateIds = useMemo(() => new Set(lateJoiners.map((m) => m.id)), [lateJoiners]);

  const initialIncluded = useMemo(() => {
    if (formSource) {
      const set = new Set(Object.keys(formSource.shares));
      if (formSource.splitMode === 'equal') lateJoiners.forEach((m) => set.add(m.id));
      return set;
    }
    return new Set(group.members.filter((m) => m.active).map((m) => m.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expense]);

  const initialValues = useMemo(() => {
    const values: Record<string, string> = {};
    for (const m of group.members) {
      if (formSource && m.id in formSource.shares) {
        const v = formSource.shares[m.id];
        values[m.id] = formSource.splitMode === 'exact' ? centsToInput(v) : String(v);
      } else if (formSource?.splitMode === 'shares') {
        values[m.id] = '1';
      } else {
        values[m.id] = '';
      }
    }
    return values;
  }, [expense, group.members]);

  const [description, setDescription] = useState(formSource?.description ?? '');
  const [amountStr, setAmountStr] = useState(formSource ? centsToInput(formSource.amountCents) : '');
  const [payerId, setPayerId] = useState(
    formSource?.payerId ??
      (currentMemberId && group.members.some((m) => m.id === currentMemberId)
        ? currentMemberId
        : group.members.find((m) => m.active)?.id ?? group.members[0]?.id ?? ''),
  );
  const [date, setDate] = useState(formSource?.date ?? todayISO());
  const [mode, setMode] = useState<SplitMode>(formSource?.splitMode ?? 'equal');
  const [category, setCategory] = useState<ExpenseCategory>(formSource?.category ?? 'altro');
  const [categoryTouched, setCategoryTouched] = useState(Boolean(expense));
  const [included, setIncluded] = useState<Set<string>>(initialIncluded);
  const [values, setValues] = useState<Record<string, string>>(initialValues);
  const [balanceSetting, setBalanceSetting] = useState<'equa' | 'personalizzata'>('equa');
  const [fixedMemberId, setFixedMemberId] = useState<string | null>(null);
  const [fixedAmountStr, setFixedAmountStr] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const amountCents = parseAmountToCents(amountStr) ?? 0;

  const suggestedPayerId = useMemo(() => (!editing ? suggestPayer(group) : null), [editing, group]);
  const suggestedPayer = suggestedPayerId ? group.members.find((m) => m.id === suggestedPayerId) : undefined;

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
      createdBy: expense?.createdBy ?? payerId,
      pendingEdit: null,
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
      const adding = !next.has(memberId);
      if (adding) next.add(memberId);
      else next.delete(memberId);
      if (mode === 'percent') {
        if (balanceSetting === 'equa') {
          const eq = equalPercents([...next]);
          setValues((vals) => ({
            ...vals,
            ...Object.fromEntries(Object.entries(eq).map(([k, v]) => [k, fmtPercent(v)])),
          }));
        } else if (adding) {
          setValues((vals) => (vals[memberId] ? vals : { ...vals, [memberId]: '' }));
        }
      } else if (adding && mode === 'shares') {
        setValues((vals) => (vals[memberId] ? vals : { ...vals, [memberId]: '1' }));
      }
      return next;
    });
  };

  const setValue = (memberId: string, v: string) => setValues((prev) => ({ ...prev, [memberId]: v }));

  const equalizePercents = () => {
    const ids = [...included];
    if (!ids.length) return;
    const eq = equalPercents(ids);
    setValues((prev) => ({
      ...prev,
      ...Object.fromEntries(Object.entries(eq).map(([k, v]) => [k, fmtPercent(v)])),
    }));
  };

  /** Percent input handler: in "Equa" mode the others adapt automatically (total always 100%). */
  const handlePercentChange = (memberId: string, raw: string) => {
    setValues((prev) => {
      const parsed = Number(raw.replace(',', '.'));
      if (balanceSetting !== 'equa' || raw.trim() === '' || !Number.isFinite(parsed)) {
        return { ...prev, [memberId]: raw };
      }
      const current: Record<string, number> = {};
      for (const id of included) current[id] = Number((prev[id] ?? '').replace(',', '.')) || 0;
      const next = equalizeOthersPercent(current, [...included], memberId, parsed);
      const merged = { ...prev, [memberId]: raw };
      for (const [id, v] of Object.entries(next)) {
        if (id !== memberId) merged[id] = fmtPercent(v);
      }
      return merged;
    });
  };

  const handleModeChange = (nextMode: SplitMode) => {
    setMode(nextMode);
    if (nextMode === 'percent' && balanceSetting === 'equa' && included.size > 0) {
      equalizePercents();
    }
  };

  const handleBalanceSetting = (next: 'equa' | 'personalizzata') => {
    setBalanceSetting(next);
    if (next === 'equa' && mode === 'percent') equalizePercents();
  };

  /** Exact-mode shortcut: one member covers a fixed amount (e.g. their own beers), the rest is split equally. */
  const applyFixedPlusEqualRest = () => {
    const memberId = fixedMemberId ?? [...included][0];
    const fixedCents = parseAmountToCents(fixedAmountStr);
    if (!memberId || !included.has(memberId)) {
      setError('Seleziona un partecipante incluso per l’importo fisso.');
      return;
    }
    if (fixedCents === null || fixedCents < 0 || fixedCents > amountCents) {
      setError('Inserisci un importo fisso valido, non superiore al totale.');
      return;
    }
    setError(null);
    const others = [...included].filter((id) => id !== memberId);
    const rest = allocateEqual(amountCents - fixedCents, others);
    setValues((prev) => {
      const next = { ...prev, [memberId]: centsToInput(fixedCents) };
      for (const id of others) next[id] = centsToInput(rest[id] ?? 0);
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
      actorMemberId: currentMemberId ?? undefined,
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
            {saving ? 'Salvataggio…' : editing ? (isCreator && pending ? 'Salva la tua versione' : isCreator ? 'Salva modifiche' : 'Proponi modifica') : 'Aggiungi spesa'}
          </button>
        </>
      }
    >
      {error && (
        <div className="error-banner">
          <AlertTriangle /> <span>{error}</span>
        </div>
      )}

      {editing && !isCreator && (
        <div className="info-banner">
          <Clock />
          <span>
            Questa spesa è stata creata da <strong>{creatorMember?.name ?? 'un altro membro'}</strong>. Puoi proporre una
            modifica: diventerà attiva solo quando <strong>{creatorMember?.name ?? 'il creatore'}</strong> la confermerà.
          </span>
        </div>
      )}

      {pending && (
        <div className="late-section" style={{ marginBottom: 12 }}>
          <h4>
            <Clock /> Modifica in attesa
            {proposerMember ? ` proposta da ${proposerMember.name}` : ''}
            {pending.proposedAt ? ` · ${pending.proposedAt.slice(0, 10)}` : ''}
          </h4>
          {proposalError && (
            <div className="error-banner">
              <AlertTriangle /> <span>{proposalError}</span>
            </div>
          )}
          {pendingDiff.length > 0 ? (
            <ul style={{ margin: '0 0 10px', paddingLeft: 18, fontSize: 13.5, color: '#78350f' }}>
              {pendingDiff.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          ) : (
            <p style={{ margin: '0 0 10px', fontSize: 13.5, color: '#78350f' }}>La proposta non cambia valori rispetto alla spesa attuale.</p>
          )}
          {isCreator ? (
            <>
            <p style={{ margin: '0 0 10px', fontSize: 13.5, color: '#92400e' }}>
              Puoi anche modificare i campi qui sotto e poi salvare: verrà applicata la tua versione. Il pulsante conferma applica la proposta così com'è.
            </p>
            <div className="flex-gap">
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={proposalBusy}
                onClick={() => void runProposalAction(onRejectProposal)}
              >
                <XCircle /> Rifiuta
              </button>
              <button
                type="button"
                className="btn btn-teal btn-sm"
                disabled={proposalBusy}
                onClick={() => void runProposalAction(onConfirmProposal)}
              >
                <CheckCircle2 /> {proposalBusy ? 'Attendo…' : 'Conferma e applica'}
              </button>
            </div>
            </>
          ) : isProposer ? (
            <button
              type="button"
              className="btn btn-sm"
              disabled={proposalBusy}
              onClick={() => void runProposalAction(onCancelProposal)}
            >
              <XCircle /> Annulla la mia proposta
            </button>
          ) : (
            <p className="small-note" style={{ margin: 0, color: '#92400e' }}>
              In attesa che {creatorMember?.name ?? 'il creatore'} confermi o rifiuti. Se invii una nuova modifica, sostituisce questa proposta.
            </p>
          )}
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
          {!editing && suggestedPayer && suggestedPayerId !== payerId && (
            <p className="small-note" style={{ marginTop: 6 }}>
              💡 Smart: se paga <strong>{suggestedPayer.name}</strong> (attualmente in debito), servono meno movimenti per
              saldare tutto.{' '}
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ padding: '2px 10px', fontSize: 12.5, verticalAlign: 'middle' }}
                onClick={() => setPayerId(suggestedPayerId!)}
              >
                Usa suggerimento
              </button>
            </p>
          )}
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
            onClick={() => handleModeChange(id)}
          >
            <Icon /> {label}
          </button>
        ))}
      </div>

      {mode === 'percent' && (
        <>
          <div className="segmented" style={{ marginBottom: 8 }} role="tablist" aria-label="Bilanciamento percentuali">
            <button
              type="button"
              role="tab"
              aria-selected={balanceSetting === 'equa'}
              className={balanceSetting === 'equa' ? 'active' : ''}
              onClick={() => handleBalanceSetting('equa')}
            >
              <Equal /> Equa (automatica)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={balanceSetting === 'personalizzata'}
              className={balanceSetting === 'personalizzata' ? 'active' : ''}
              onClick={() => handleBalanceSetting('personalizzata')}
            >
              <SlidersHorizontal /> Personalizzata
            </button>
          </div>
          <p className="small-note" style={{ margin: '0 0 10px' }}>
            {balanceSetting === 'equa'
              ? 'Modificando una percentuale, le altre si adattano restando uguali tra loro: il totale è sempre 100% e accanto a ciascuno vedi subito l’importo €.'
              : 'Nessun automatismo: imposta tu le percentuali a mano (il totale deve fare 100%).'}
          </p>
          {balanceSetting === 'personalizzata' && (
            <button type="button" className="btn btn-teal btn-sm mb0" onClick={equalizePercents} style={{ marginBottom: 10 }}>
              <Sparkles /> Percentuali eque tra i selezionati
            </button>
          )}
        </>
      )}

      {mode === 'exact' && amountCents > 0 && included.size > 1 && (
        <div className="card" style={{ padding: 12, marginBottom: 12, background: 'var(--surface-2)' }}>
          <p style={{ margin: '0 0 8px', fontSize: 13.5, fontWeight: 700 }}>
            Uno paga un importo fisso, il resto equo tra gli altri
          </p>
          <p className="small-note" style={{ margin: '0 0 10px' }}>
            Es. lui da solo ha bevuto €50 di birre: fissa €50 per lui e il resto si divide in parti uguali.
          </p>
          <div className="flex-gap" style={{ alignItems: 'stretch' }}>
            <select
              className="input"
              aria-label="Membro con importo fisso"
              value={fixedMemberId ?? [...included][0] ?? ''}
              onChange={(e) => setFixedMemberId(e.target.value)}
            >
              {[...included].map((id) => {
                const m = group.members.find((mm) => mm.id === id);
                return (
                  <option key={id} value={id}>
                    {m?.name ?? '?'}
                  </option>
                );
              })}
            </select>
            <input
              className="input"
              inputMode="decimal"
              placeholder="Importo fisso"
              aria-label="Importo fisso"
              value={fixedAmountStr}
              onChange={(e) => setFixedAmountStr(e.target.value)}
            />
            <button type="button" className="btn btn-teal btn-sm" style={{ flex: 'none' }} onClick={applyFixedPlusEqualRest}>
              Applica
            </button>
          </div>
        </div>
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
                      onChange={(e) =>
                        mode === 'percent'
                          ? handlePercentChange(member.id, e.target.value)
                          : setValue(member.id, e.target.value)
                      }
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

      {editing && isCreator && onRequestDelete && (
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
