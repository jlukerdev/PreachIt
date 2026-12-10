// The chat (Ask your library) in the renderer: whether it shows, and why
// not. The rule is main's (src/main/chat/availability.js), which decides;
// this copy only decides what to show. Both run over
// tests/fixtures/chat_availability_cases.json so they never disagree.

import type { AppConfig } from './types';

export type ChatOffReason = 'off' | 'claude-off' | 'no-key';

export interface ChatStatus {
  available: boolean;
  reason: ChatOffReason | null;
  /** reason 'no-key' because a saved key can't be read on this machine */
  keyUnreadable: boolean;
}

type ChatConfig = Pick<AppConfig, 'enableChat' | 'enableClaudeIntegration' | 'hasApiKey' | 'apiKeyUnreadable'>;

/** Checked in main's order, so the message names the first thing to fix */
export function chatStatus(config: Partial<ChatConfig> | null | undefined): ChatStatus {
  const c = config ?? {};
  if (c.enableChat !== true) return { available: false, reason: 'off', keyUnreadable: false };
  if (c.enableClaudeIntegration !== true) return { available: false, reason: 'claude-off', keyUnreadable: false };
  if (c.hasApiKey !== true) return { available: false, reason: 'no-key', keyUnreadable: c.apiKeyUnreadable === true };
  return { available: true, reason: null, keyUnreadable: false };
}

export function chatOffMessage(reason: ChatOffReason | null | undefined, keyUnreadable = false): string {
  switch (reason) {
    case 'off':
      return 'Turn on Ask your library in Settings › AI';
    case 'claude-off':
      return 'Claude is turned off in Settings › AI';
    case 'no-key':
      return keyUnreadable ? 'The saved API key can’t be read here: enter it again' : 'Add an API key in Settings › AI';
    default:
      return '';
  }
}
