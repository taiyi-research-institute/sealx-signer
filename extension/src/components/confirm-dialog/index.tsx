import { createPortal } from 'react-dom';
import type React from 'react';
import Button from '../button';

export interface ConfirmDialogProps {
  /** Whether the dialog is visible */
  open: boolean;
  /** Title text */
  title: string;
  /** Description text */
  description: string;
  /** Confirm button text */
  confirmText?: string;
  /** Cancel button text */
  cancelText?: string;
  /** Whether confirm action is destructive (red styling) */
  destructive?: boolean;
  /** Loading state on confirm button */
  loading?: boolean;
  /** Callback when user confirms */
  onConfirm: () => void;
  /** Callback when user cancels or closes */
  onCancel: () => void;
}

/**
 * A confirmation dialog for destructive or important actions.
 * Follows UX guideline §8: confirmation-dialogs — confirm before destructive actions.
 *
 * Rendered through a PORTAL, and that is load-bearing rather than stylistic: the panel's page
 * transition wraps the routed page in a CSS `transform`, and a transform makes `position: fixed`
 * resolve against the transformed ancestor instead of the viewport. Without the portal this dialog
 * centred itself inside that wrapper (not the screen), which is exactly the "wrong position" the
 * PIN prompt shipped with.
 */
const ConfirmDialog = ({
  open,
  title,
  description,
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  destructive = false,
  loading = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) => {
  if (!open) return null;

  const dialog = (
    <div
      className="fixed inset-0 bg-[var(--sx-overlay)] flex items-center justify-center z-[100] p-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-desc"
    >
      <div className="flex flex-col items-center rounded-[16px] bg-[var(--sx-surface)] px-6 py-5 shadow-[var(--sx-shadow-raised)] w-full max-w-[340px]">
        <div
          id="confirm-dialog-title"
          className="text-[var(--sx-text)] text-[1.125rem] font-[800] mb-2 text-center"
        >
          {title}
        </div>
        <div
          id="confirm-dialog-desc"
          className="text-[var(--sx-muted)] text-[0.875rem] font-[600] leading-[1.55] mb-5 text-center whitespace-pre-line"
        >
          {description}
        </div>
        <div className="flex gap-3 w-full">
          <Button
            variant="secondary"
            onClick={onCancel}
            disabled={loading}
            className="flex-1"
          >
            {cancelText}
          </Button>
          <Button
            variant="primary"
            onClick={onConfirm}
            disabled={loading}
            loading={loading}
            className={`flex-1 ${destructive ? '!bg-[var(--sx-danger)] !border-[var(--sx-danger)] hover:!shadow-[0_10px_20px_rgba(239,68,68,0.18)]' : ''}`}
          >
            {confirmText}
          </Button>
        </div>
      </div>
    </div>
  );

  // Guarded for non-browser contexts (unit tests import this module).
  if (typeof document === 'undefined') return dialog;
  return createPortal(dialog, document.body);
};

export default ConfirmDialog;