import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSealXNavigate } from '../../hooks/useSealXNavigate';
import { useGlobalContext } from '@src/hooks/useGlobalContext';
import { usePopupType } from '@src/hooks/usePopupType';
import { useSessionStore } from '@src/core/state';
import { getSecurityStatus, recordSecurityPrompt } from '@src/core/background';
import SecurityBanner from '@src/components/security-banner';
import Button from '@src/components/button';
import { VersionFooter } from '../version-footer';
import './styles.css';

/** One advisory at a time; `kind` is what the SW counts against its soft cap. */
interface Advisory {
  text: string;
  action: string;
  to: string;
  state?: { reason?: string };
  kind: 'upgrade' | 'reexport' | 'pin';
}

const Home: React.FC = () => {
  const navigate = useSealXNavigate();
  const { address } = useGlobalContext();
  const [activeTabHost, setActiveTabHost] = useState('');
  const { isActionPopup, isSidePanel, isLoading: isPopupTypeLoading } = usePopupType();
  const session = useSessionStore.use.session();

  // The effect below re-runs whenever `address`/`session` change (a Home↔Key-Management remount,
  // a CONNECT reply re-setting the session), and the counted advisory state persists across those.
  // Counting on every run burned the SW's soft cap (MAX_PROMPTS=3) in a handful of renders, so the
  // "interrupt ≤3 times, then badge-only" promise collapsed to "3 Home renders, then silent". Count
  // each advisory AT MOST ONCE PER MOUNT; a remount is one fresh visit, so it may show and count again.
  const countedKinds = useRef<Set<string>>(new Set());

  // The non-blocking security advisories. Home used to REDIRECT to whichever screen owned one, which
  // hijacked first launch and made the one about the user's own PIN feel like an error page. They are
  // now offered in place, in a shared component so all of them look the same, and Home shows at most
  // ONE at a time (the most urgent) — the rest stay reachable through Key Management's badge.
  const [advisory, setAdvisory] = useState<Advisory | null>(null);
  useEffect(() => {
    if (!address || !session) return;
    let cancelled = false;
    (async () => {
      try {
        const status = await getSecurityStatus();
        if (cancelled) return;
        // Count the advisory when it is SHOWN, not when it is clicked. Counting only on click meant a
        // user who ignored the banner never incremented the soft cap and saw the same banner on every
        // Home visit forever — the "≤3 then badge-only" promise never fired. The click is a separate
        // "engaged" signal (openAdvisory navigates).
        const show = (adv: Advisory) => {
          setAdvisory(adv);
          // Count the advisory once per mount, when it is actually shown. Counting on every effect
          // run (see countedKinds) is what made the soft cap fire on renders rather than on displays.
          if (!countedKinds.current.has(adv.kind)) {
            countedKinds.current.add(adv.kind);
            recordSecurityPrompt(adv.kind).catch(() => {});
          }
        };
        if (status.needsUpgrade) {
          show({
            text: 'Security upgrade available — protect your key with a device-specific secret.',
            action: 'Review ›',
            to: '/security-upgrade',
            kind: 'upgrade',
          });
          return;
        }
        if (status.needsReexport) {
          show({
            text: "Your backup predates this key's protection — export a fresh copy and store it offline.",
            action: 'Export ›',
            to: '/key-export',
            state: { reason: 'reexport' },
            kind: 'reexport',
          });
          return;
        }
        // Last of the three: the PIN advisory is the only one about a choice the user made before
        // this build existed, and the other two are about the key's protection rather than the PIN's.
        if (status.needsPinChange) {
          show({
            text: 'Your PIN is easy to guess — a stronger one makes the wallet much harder to brute-force.',
            action: 'Change PIN ›',
            to: '/reset-pin',
            state: { reason: 'weak-pin' },
            kind: 'pin',
          });
        }
      } catch {
        /* status is advisory; never block Home */
      }
    })();
    return () => { cancelled = true; };
  }, [address, session]);

  const openAdvisory = useCallback(() => {
    if (!advisory) return;
    // Counting already happened when the banner was shown (above); this only routes the user.
    navigate(advisory.to, advisory.state ? { state: advisory.state } : undefined);
  }, [advisory, navigate]);

  useEffect(() => {
    chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
      try {
        if (!tab?.url) return;
        const url = new URL(tab.url);
        if (url.protocol === 'http:' || url.protocol === 'https:') {
          setActiveTabHost(url.host);
        }
      } catch {
        setActiveTabHost('');
      }
    });
  }, []);

  const connectedHost = session?.host || activeTabHost || '';
  const lockMinutes = useMemo(() => {
    if (!session?.expire) return null;
    return Math.max(0, Math.ceil((session.expire - Date.now()) / 60000));
  }, [session?.expire]);

  const handleAction = (option: string) => {
    // Handle different settings options here
    switch (option) {
      case 'reset-pin':
        navigate('/reset-pin');
        break;
      case 'key-manage':
        // Side Panel 模式下不需要新 tab 打开
        if (!isPopupTypeLoading && isActionPopup && !isSidePanel && chrome?.tabs?.create) {
          chrome.tabs.create({
            url: chrome.runtime.getURL('src/entries/popup/index.html#/key-manage') + '#/key-manage',
          });
        } else {
          navigate('/key-manage');
        }
        break;
      case 'set-screen-timer':
        navigate('/set-screen-timer');
        break;
      default:
        break;
    }
  };

  const formatAddress = (addr: string | null) => {
    if (!addr) return 'Not initialized';
    return addr; // Display full address
  };

  return (
    <div className="home-container flex w-full flex-col overflow-auto">
      <div className="home-panel">
        <div className="home-logo">
          <img className="home-logo-img" src="/public/logo/sealx-logo.svg" alt="SealX Logo" />
        </div>

        {advisory && (
          <SecurityBanner
            text={advisory.text}
            action={advisory.action}
            onClick={openAdvisory}
            className='home-advisory-banner'
          />
        )}

        <div className="home-status-card">
          <div className="home-status-row">
            <span className="home-status-dot" aria-hidden="true"></span>
            <span className="home-status-title">Ready</span>
          </div>
          <div className="home-address-label">Signer address</div>
          <div className="home-address-value">{formatAddress(address)}</div>
          <div className="home-session-line">
            {connectedHost ? (
              <>
                Connected to <span>{connectedHost}</span>
                {lockMinutes !== null && (
                  <>
                    {' '}
                    · locks after <span>{lockMinutes} min</span>
                  </>
                )}
              </>
            ) : (
              <span>Not connected to any website</span>
            )}
          </div>
        </div>

        <div className="home-actions">
          <Button variant="primary" onClick={() => handleAction('key-manage')}>
            Key Management
          </Button>
          <Button variant="secondary" onClick={() => handleAction('reset-pin')}>
            Reset PIN
          </Button>
          <Button variant="secondary" onClick={() => handleAction('set-screen-timer')}>
            Screen Timer
          </Button>
        </div>

        <VersionFooter className="home-version-footer" />
      </div>
    </div>
  );
};

export default Home;
