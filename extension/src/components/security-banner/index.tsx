import type React from 'react';
import Button from '../button';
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
    role='status'
    className={`security-banner ${className}`}
    onClick={onClick}
  >
    <span className='security-banner-text'>{text}</span>
    {/* A real button so keyboard users get the entry point too. It is NOT wired to navigate itself:
        the container's onClick would just fire a second time, and this way there is exactly one
        navigation trigger and one set of hover/focus styles. */}
    <Button
      variant='secondary'
      className='security-banner-action'
      tabIndex={-1}
      aria-hidden='true'
    >
      {action}
    </Button>
  </div>
);

export default SecurityBanner;
