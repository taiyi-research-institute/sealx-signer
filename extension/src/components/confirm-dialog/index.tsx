import { createPortal } from 'react-dom';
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
      // Full-screen, viewport-centered overlay. Styled INLINE (not via Tailwind
      // utilities) on purpose: this dialog is portaled to document.body, outside the
      // panel's styled subtree, and utility-class generation there is not reliable.
      // Inline styles guarantee the centering regardless of the CSS build.
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        background: 'var(--sx-overlay, rgba(16, 24, 32, 0.82))',
        zIndex: 100,
      }}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-desc"
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          width: '100%',
          maxWidth: 340,
          background: 'var(--sx-surface, #fff)',
          borderRadius: 16,
          padding: '20px 24px',
          boxShadow: 'var(--sx-shadow-raised, 0 14px 34px rgba(16,24,32,0.2))',
          boxSizing: 'border-box',
        }}
      >
        <div
          id="confirm-dialog-title"
          style={{
            color: 'var(--sx-text, #17202a)',
            fontSize: 18,
            fontWeight: 800,
            textAlign: 'center',
            marginBottom: 8,
          }}
        >
          {title}
        </div>
        <div
          id="confirm-dialog-desc"
          style={{
            color: 'var(--sx-muted, #5a6677)',
            fontSize: 14,
            fontWeight: 600,
            lineHeight: 1.55,
            textAlign: 'center',
            whiteSpace: 'pre-line',
            marginBottom: 20,
          }}
        >
          {description}
        </div>
        <div style={{ display: 'flex', gap: 12, width: '100%' }}>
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