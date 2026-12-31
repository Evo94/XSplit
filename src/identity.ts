const MEMBER_KEY_PREFIX = 'xsplit.member.';
const NAME_KEY = 'xsplit.displayName';

export function getMemberId(groupId: string): string | null {
  try {
    return localStorage.getItem(`${MEMBER_KEY_PREFIX}${groupId}`);
  } catch {
    return null;
  }
}

export function setMemberId(groupId: string, memberId: string): void {
  try {
    localStorage.setItem(`${MEMBER_KEY_PREFIX}${groupId}`, memberId);
    const name = localStorage.getItem(NAME_KEY);
    if (!name) {
      // Filled by UI when the user enters their name
    }
  } catch {
    /* ignore */
  }
}

export function getSavedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setSavedName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name.trim());
  } catch {
    /* ignore */
  }
}

export function getJoinUrl(code: string): string {
  if (typeof window === 'undefined') return `https://xsplit.app/g/${code}`;
  return `${window.location.origin}/g/${code}`;
}

export function extractCode(input: string): string | null {
  const s = input.trim();
  if (/^[A-Za-z0-9]{6}$/.test(s)) return s.toUpperCase();
  const match = s.match(/\/g\/([A-Za-z0-9]{6})(?:[/?#]|$)/) ?? s.match(/[?&]join=([A-Za-z0-9]{6})/);
  return match ? match[1].toUpperCase() : null;
}
