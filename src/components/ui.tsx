import { Check, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { initials } from '../../shared/money.js';
import type { Member } from '../../shared/types.js';

export function Avatar({ member, size }: { member: Member; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <div
      className={`avatar${size === 'sm' ? ' sm' : size === 'lg' ? ' lg' : ''}`}
      style={{ background: member.color }}
      aria-hidden
    >
      {initials(member.name)}
    </div>
  );
}

export function AvatarStack({ members, max = 4 }: { members: Member[]; max?: number }) {
  const shown = members.slice(0, max);
  const extra = members.length - shown.length;
  return (
    <div className="avatar-stack">
      {shown.map((m) => (
        <Avatar key={m.id} member={m} size="sm" />
      ))}
      {extra > 0 && (
        <div className="avatar sm" style={{ background: '#c7cbe0', color: '#3f4368' }}>
          +{extra}
        </div>
      )}
    </div>
  );
}

export function Sheet({
  title,
  onClose,
  children,
  actions,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle" />
        <div className="sheet-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Chiudi">
            <X />
          </button>
        </div>
        {children}
        {actions && <div className="sheet-actions">{actions}</div>}
      </div>
    </div>
  );
}

export function Toast({ message }: { message: string }) {
  return (
    <div className="toast" role="status">
      <Check />
      <span>{message}</span>
    </div>
  );
}

export function ConfirmModal({
  title,
  message,
  confirmLabel,
  danger,
  onConfirm,
  onClose,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet
      title={title}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Annulla
          </button>
          <button type="button" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </>
      }
    >
      <p style={{ margin: '0 0 4px', color: 'var(--ink-2)' }}>{message}</p>
    </Sheet>
  );
}
