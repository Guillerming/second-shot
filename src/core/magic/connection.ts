export type ApiId = 'claude' | 'openai';

export interface Connection {
  readonly id: string;
  readonly label: string;
  readonly ready: boolean;
  /** Only present for API connections. The key itself never comes back. */
  readonly saved?: boolean;
}

export interface MagicSettings {
  readonly selected: string | null;
  readonly connections: readonly Connection[];
}

/** A disconnected choice must never send the next question to another provider. */
export function activeConnection(settings: MagicSettings): Connection | undefined {
  return settings.connections.find((c) => c.id === settings.selected && c.ready);
}
