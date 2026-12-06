// Confirmation dialogs (replace every confirm()): `await confirm({...})`
// resolves true/false; components/ConfirmHost.svelte renders the request.

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** confirm button styled as destructive */
  danger?: boolean;
}

interface Pending extends ConfirmRequest {
  resolve: (ok: boolean) => void;
}

export const dialogs = $state({ current: null as Pending | null });

export function confirm(request: ConfirmRequest): Promise<boolean> {
  // One at a time: a new request cancels the previous one
  dialogs.current?.resolve(false);
  return new Promise((resolve) => {
    dialogs.current = { ...request, resolve };
  });
}

export function settleConfirm(ok: boolean) {
  const pending = dialogs.current;
  dialogs.current = null;
  pending?.resolve(ok);
}
