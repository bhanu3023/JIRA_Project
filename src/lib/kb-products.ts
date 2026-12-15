// Product types a KB article is filed under. Shared by the API (validation)
// and the KB page (filter chips, editor picker). Release notes don't use it.
export const KB_PRODUCTS = [
  { key: 'content', label: 'Content' },
  { key: 'message', label: 'Message' },
  { key: 'email', label: 'Email' },
  { key: 'ai_governance', label: 'AI Governance' },
  // Was "Migrate AI"; the key stays so articles already filed keep it.
  { key: 'migrate_ai', label: 'Agentic Migration' },
  { key: 'agents_migration', label: 'Agents Migration' },
] as const;

export type KbProduct = (typeof KB_PRODUCTS)[number]['key'];

export function parseKbProduct(value: unknown): KbProduct | null {
  return KB_PRODUCTS.some((p) => p.key === value) ? (value as KbProduct) : null;
}

export function kbProductLabel(value: string | null | undefined): string | null {
  return KB_PRODUCTS.find((p) => p.key === value)?.label || null;
}
