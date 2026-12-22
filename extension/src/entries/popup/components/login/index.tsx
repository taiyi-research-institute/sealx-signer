// import { useNavigate } from 'react-router-dom';
import './styles.css';
import { Password } from '../password';
import { useCallback, useEffect, useRef, useState } from 'react';
import { login, reportPinPolicy } from '@src/core/background';
import messager from '@src/core/messager';
// import { localStorageWrapper } from 'sealx-core';
import { useRequestContext } from '@src/hooks/useRequestContextHook';
import { useGlobalContext } from '@src/hooks/useGlobalContext';
import { useSealXNavigate } from '../../hooks/useSealXNavigate';
import { lockLogin } from '../../state/session';
import { SealxTopic } from 'sealx-message';
import type { ReplyFunc } from 'sealx-message';
import { usePinInputMode } from '../../utils/pinInputMode';
import { evaluatePin } from '../../utils/pin-policy';
import { useSessionStore, useErrorStore } from '@src/core/state';
import { resolveRequestIdentity } from '@src/providers/panel-identity';
import { loginAnimatingRef, loginAnimatingMeta } from '@src/core/state/login-animating';
import sealxLogoSvg from '@assets/svg/sealx-logo.svg?raw';
import { VersionFooter } from '../version-footer';

const LOGGING_IN_DURATION_MS = 5_00;

const getPostLoginRoute = (topic?: SealxTopic) => {
  if (topic === SealxTopic.BIND_PK) return '/bind-pubkey';
  if (topic === SealxTopic.SIGN || topic === SealxTopic.BATCH_SIGN) return '/task-home';
  return null;
};

export default function Login() {
  const navigate = useSealXNavigate();
  const [password, setPassword] = useState<string>('');
  const [countdown, setCountdown] = useState<string>('');
  const { userId } = useRequestContext();
  const { attempt, setAttempt, lockTime, setLockTime, maxAttempt, maxLockTime } =
    useGlobalContext();
  const { setSession, activeTabHost, setActiveTabHost, request, session } = useRequestContext();
  // const {setUserId} = useSession()
  const setUserId = useSessionStore.use.setUserId();
  const setError = useErrorStore.use.setError();
  const reply = useRef<ReplyFunc>(null);
  const latestTopicRef = useRef<SealxTopic | undefined>(request.topic);
  const { clickToType, clickToTypeKey } = usePinInputMode(request);
  const loginCallCountRef = useRef(0);
  const loginDoneRef = useRef(false);
  const passwordChangeCountRef = useRef(0);
  const [loggingIn, setLoggingIn] = useState(false);

  console.warn('[TRACE-CONNECT:LOGIN] +++ component render +++', {
    mountTopic: request.topic,
    userId,
    activeTabHost,
    hasSession: !!session,
    sessionUserId: session?.userId,
    passwordChangeCount: passwordChangeCountRef.current,
  });

  useEffect(() => {
    console.warn('[TRACE-CONNECT:LOGIN] request.topic changed', {
      from: latestTopicRef.current,
      to: request.topic,
      hasReply: !!request.reply,
      loginDone: loginDoneRef.current,
    });
    latestTopicRef.current = request.topic;
    if (
      request.topic === SealxTopic.LOGIN ||
      request.topic === SealxTopic.CONNECT ||
      request.topic === SealxTopic.BIND_PK ||
      request.topic === SealxTopic.SIGN ||
      request.topic === SealxTopic.BATCH_SIGN
    ) {
      reply.current = request.reply ?? null;
      const identity = resolveRequestIdentity(request);
      if (!userId && identity.userId) {
        console.debug(
          '[TRACE-CONNECT:LOGIN] inferred userId from request identity',
          request,
          identity.userId,
        );
        setUserId(identity.userId);
      }
      if (!activeTabHost && identity.host) {
        console.debug(
          '[TRACE-CONNECT:LOGIN] inferred activeTabHost from request identity',
          request,
          identity.host,
        );
        setActiveTabHost(identity.host);
      }
    }
  }, [request.topic, request.reply, setUserId, userId, request, setActiveTabHost, activeTabHost]);

  // Handle deferred navigation after logging-in animation completes
  useEffect(() => {
    if (!loggingIn) return;
    const timer = setTimeout(() => {
      loginAnimatingRef.current = false;
      setLoggingIn(false);
      const finalTopic = latestTopicRef.current;
      const targetRoute = getPostLoginRoute(finalTopic);
      if (targetRoute) {
        navigate(targetRoute, { replace: true });
      } else {
        navigate('/', { replace: true });
      }
    }, LOGGING_IN_DURATION_MS);
    return () => {
      clearTimeout(timer);
      loginAnimatingRef.current = false;
    };
  }, [loggingIn, navigate]);

  // Update countdown every second when locked
  useEffect(() => {
    if (attempt === 0) {
      const updateCountdown = () => {
        const remaining = Math.max(0, lockTime - Date.now());
        const minutes = Math.floor(remaining / 60000);
        const seconds = Math.floor((remaining % 60000) / 1000);
        if (minutes === 0 && seconds === 0) {
          clearInterval(interval);
          setAttempt(maxAttempt);
          setLockTime(0);
        }
        setCountdown(
          `${minutes > 0 ? minutes + ' minutes ' : ' '}${seconds > 0 ? seconds + ' seconds' : ''}`,
        );
      };

      // Update immediately
      updateCountdown();

      // Then update every second
      const interval = setInterval(updateCountdown, 1000);
      return () => clearInterval(interval);
    } else {
      setCountdown('');
    }
  }, [attempt, lockTime, maxAttempt, setAttempt, setLockTime]);

  const handlePasswordChange = useCallback(
    async (value: string) => {
      passwordChangeCountRef.current++;
      const callIndex = passwordChangeCountRef.current;
      console.warn(`[TRACE-CONNECT:LOGIN] handlePasswordChange #${callIndex}`, {
        // Length only. `value` IS the PIN on this path (every keystroke of it), and a shorthand
        // `value,` here survived the H1 sweep because the guard regex looked for `value:`.
        valueLen: value.length,
        loginRequestTopic: request.topic,
        userId,
        activeTabHost,
        hasReply: !!reply.current,
        loginDone: loginDoneRef.current,
      });
      setPassword(value);
      if (value.length >= 6) {
        if (loginDoneRef.current) {
          console.warn(`[TRACE-CONNECT:LOGIN] SKIP — already logged in (call #${callIndex})`);
          return;
        }
        loginCallCountRef.current++;
        const loginCallIndex = loginCallCountRef.current;
        const loginRequestTopic = request.topic;
        console.warn(`[TRACE-CONNECT:LOGIN] login attempt #${loginCallIndex}`, {
          loginRequestTopic,
          userId,
          activeTabHost,
        });
        try {
          // NOTE: pepper migration is NOT run silently here anymore. Unlock works via
          // dual-material resolution (state/resolvePrivateKeyRecord), and the upgrade is offered
          // deliberately on the /security-upgrade screen (reached from Home), so the user is
          // prompted rather than silently migrated. Per-record KDF upgrades still happen
          // transparently inside getPrivateKey on this unlock.
          const res = await login(value, userId, activeTabHost);
          console.warn(`[TRACE-CONNECT:LOGIN] login result #${loginCallIndex}`, {
            resUserId: res?.userId,
            resHost: res?.host,
            resSessionId: res?.sessionId,
            resExpire: res?.expire,
          });
          // A real session always carries a sessionId. Guard on it so a malformed/empty
          // reply can never be mistaken for a successful login (defense in depth over the
          // messager fix that rejects error replies).
          if (res && res.sessionId) {
            loginDoneRef.current = true;
            // The SW never sees a raw PIN, so the rating can only happen here — the one moment the
            // wallet unlocks with the PIN in hand. Only the verdict (level + reason codes) is sent;
            // the PIN itself never leaves the panel. Best-effort: a failed report must not fail the
            // login, and 'strong' is a no-op on the SW side.
            const assessment = evaluatePin(value);
            // Report EVERY level, 'strong' included: a strong verdict must reach the SW so it can
            // CLEAR a stored weak/fair rating. Skipping strong left a PIN the user later strengthened
            // naging "your PIN is weak" for up to the 120-day freshness window.
            reportPinPolicy({ level: assessment.level, reasons: assessment.reasons }).catch(() => {});
            // login() strips authSecret at the source (core/background); res is secret-free.
            setSession(res);
            messager.session = res;
            // 仅 CONNECT/LOGIN topic 才 reply session 给 Background
            // SIGN/BIND_PK 的 reply 留给业务组件（task-home / bind-pubkey），携带最终结果
            if (request.topic === SealxTopic.CONNECT || request.topic === SealxTopic.LOGIN) {
              reply.current?.({
                session: res,
                account: {
                  userId: res.userId,
                  host: res.host,
                  pk: res.pk,
                },
              } as never);
            }
            console.warn(`[TRACE-CONNECT:LOGIN] reply sent #${loginCallIndex}`, {
              sessionUserId: res.userId,
              sessionHost: res.host,
              sessionPk: res.pk,
            });
            // Show logging-in animation — navigation deferred to animation-end effect
            loginAnimatingRef.current = true;
            loginAnimatingMeta.setAt = Date.now();
            setLoggingIn(true);
            // alert(request.topic)
          } else {
            console.warn(`[TRACE-CONNECT:LOGIN] login FAILED #${loginCallIndex} — setPassword("")`);
            setError('Incorrect PIN');
            setPassword('');
          }
        } catch (e) {
          console.warn(`[TRACE-CONNECT:LOGIN] login ERROR #${loginCallIndex}`, e);
          setError((e instanceof Error && e.message) || (typeof e === 'string' && e) || 'Incorrect PIN');
          setPassword('');
          reply.current?.({ error: e });
          const t = attempt - 1;
          setAttempt(t);
          if (t === 0) {
            const now = Date.now();
            const expire = now + maxLockTime * 60 * 1000;
            await lockLogin(expire);
            setLockTime(expire);
            setSession(null);
          }
        }
      }
    },
    [
      userId,
      activeTabHost,
      setSession,
      setError,
      request.topic,
      attempt,
      setAttempt,
      maxLockTime,
      setLockTime,
    ],
  );

  return (
    <div className="login-container w-full flex ">
      <div className="w-full min-h-[780px] flex flex-col mx-auto relative">
        <div className="sealx-logo w-full mt-[7.5rem] ">
          <span
            className="m-auto block w-[190px] h-[184px]"
            aria-label="SealX Logo"
            role="img"
            dangerouslySetInnerHTML={{ __html: sealxLogoSvg }}
          />
        </div>
        {loggingIn ? (
          <div className="login-anim-overlay mx-auto px-[1.5rem] w-full flex flex-col items-center mt-[5.7231rem] mb-[1.5rem]">
            <div className="login-anim-pulse" />
            <span className="text-[1.125rem] font-[600] text-(--sx-muted)">Verifying...</span>
          </div>
        ) : (
          <>
            <div className="mx-auto px-[1.5rem] w-full flex mt-[5.7231rem] mb-[1.5rem]">
              <Password
                key="password-input"
                password={password}
                className="w-full password-input-wrapper"
                onChange={handlePasswordChange}
                autoFocus
                readonly={attempt === 0}
                clickToType={clickToType}
                clickToTypeKey={clickToTypeKey}
              />
            </div>
            <div
              className={
                (attempt === 0 ? 'text-[#F0231E] ' : 'text-[#000]/60 ') +
                ' text-center w-full px-[1.5rem] text-[1.3125rem] leading-[1.75]'
              }
            >
              {attempt === 0
                ? `Too many incorrect attempts. Your account is locked for ${maxLockTime} minutes. ${countdown} left.`
                : `You have ${attempt} attempt${attempt !== 1 ? 's' : ''} remaining. `}
            </div>
            {/* Case-sensitivity is stated here because this is where a case mistake costs the most:
                the input never case-folds, so "Ab1234" and "ab1234" are different PINs and a locked
                user has no recovery path but the reset flow. */}
            {attempt > 0 && (
              <div className='text-center w-full px-[1.5rem] mt-[0.375rem] text-[0.875rem] font-[600] leading-[1.45] text-[#000]/45'>
                Your PIN is case-sensitive and can contain letters as well as numbers.
              </div>
            )}
          </>
        )}
        <div className="absolute bottom-[24px] w-full text-center">
          <div className="text-[#000]/36 text-[1.5625rem] leading-[2.5] font-nanum-pen">
            What you see is what you sign
          </div>
          <VersionFooter />
        </div>
      </div>
    </div>
  );
}
