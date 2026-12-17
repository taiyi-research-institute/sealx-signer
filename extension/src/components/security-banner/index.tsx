import type React from 'react';
import './styles.css';

export interface SecurityBannerProps {
  /** Sentence describing what should be done (kept short — it is one line, not a paragraph). */
  text: string;
  /** Trailing call to action, e.g. "Change PIN ›". */
  action: string;
  /** Clicking the whole banner runs this (the banner IS the entry point). */
  onClick: () => void;
  className?: string;
}

/**
 * The persistent, non-blocking advisory used by Home and Key Management.
 *
 * One component for all of them on purpose: these previously existed as hand-copied divs in two
 * places, so the PIN one shipped with a different look from the other two. Sharing the element (and
 * its colours) is what makes "the prompts look the same" a structural fact rather than a promise.
 *
 * It is deliberately NOT a modal and NOT dismissible: the agreed posture is that advice interrupts
 * at most a few times and then becomes a permanent entry point — never a wall, and never silently
 * hidden.
 */
const SecurityBanner: React.FC<SecurityBannerProps> = ({ text, action, onClick, className = '' }) => (
  <div
    role='button'
    tabIndex={0}
    className={`security-banner ${className}`}
    onClick={onClick}
    onKeyDown={(e) => {
      // Keyboard users get the entry point too: Enter/Space activate it exactly like a click.
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        onClick()
      }
    }}
  >
    <span className='security-banner-text'>{text}</span>
    {/* The action is rendered as a plain element, NOT a focusable button: the container above is the
        single keyboardable entry point (and the single navigation trigger), so there is no
        invisible/duplicate tab stop and keyboard focus lands on the whole banner. */}
    <span className='security-banner-action sealx-button' aria-hidden='true'>{action}</span>
  </div>
);

export default SecurityBanner;
