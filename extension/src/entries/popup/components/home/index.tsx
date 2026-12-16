import React, { useEffect, useMemo, useState } from 'react';
import { useSealXNavigate } from '../../hooks/useSealXNavigate';
import { useGlobalContext } from '@src/hooks/useGlobalContext';
import { usePopupType } from '@src/hooks/usePopupType';
import { useSessionStore } from '@src/core/state';
import { getSecurityStatus, recordSecurityPrompt } from '@src/core/background';import Button from '@src/components/button';
import { VersionFooter } from '../version-footer';
import './styles.css';

const Home: React.FC = () => {
  const navigate = useSealXNavigate();
  const { address } = useGlobalContext();
  const [activeTabHost, setActiveTabHost] = useState('');
  const { isActionPopup, isSidePanel, isLoading: isPopupTypeLoading } = usePopupType();
  const session = useSessionStore.use.session();

  // Advisory security prompts (P1-9/P1-8). Only runs for an already-unlocked, initialized wallet.
  // Both are capped in the SW (badge after MAX_PROMPTS) and navigate to a normal route — never a
  // blocking overlay — so declining (or a status failure) leaves the wallet fully usable.
  // Sign/bind-initiated logins route elsewhere, so they are never interrupted by this.
  // Order matters: while the key still sits on the legacy pepper, re-exporting buys nothing, so the
  // upgrade prompt goes first and the re-export prompt only takes over once it is resolved.
  useEffect(() => {
    if (!address || !session) return;
    let cancelled = false;
    (async () => {
      try {
        const status = await getSecurityStatus();
        if (cancelled) return;
        if (status.needsUpgrade) {
          await recordSecurityPrompt('upgrade');
          if (!cancelled) navigate('/security-upgrade');
          return;
        }
        if (status.needsReexport) {
          await recordSecurityPrompt('reexport');
          if (!cancelled) navigate('/key-export', { state: { reason: 'reexport' } });
          return;
        }
        // Last of the three: the PIN advisory is the only one about a choice the user made before
        // this build existed, and the other two are about the key's protection rather than the PIN's.
        if (status.needsPinChange) {
          await recordSecurityPrompt('pin');
          if (!cancelled) navigate('/reset-pin', { state: { reason: 'weak-pin' } });
        }
      } catch {
        /* status is advisory; never block Home */
      }
    })();
    return () => { cancelled = true; };
  }, [address, session, navigate]);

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
