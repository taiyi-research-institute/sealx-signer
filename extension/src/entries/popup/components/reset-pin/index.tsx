// import { useNavigate } from 'react-router-dom';
import './styles.css';
import { Password } from '../password';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { checkPin, reportPinPolicy, resetSealxPin } from '@src/core/background';
import { useSealXNavigate } from '../../hooks/useSealXNavigate';
import { useGlobalContext } from '@src/hooks/useGlobalContext';
// import { localStorageWrapper } from 'sealx-core';
import { lockLogin } from '../../state/session';
import { useRequestContext } from '@src/hooks/useRequestContextHook';
import { useSessionStore } from '@src/core/state/session';
import { usePinInputMode } from '../../utils/pinInputMode';
import ConfirmDialog from '@src/components/confirm-dialog';
import { PIN_LENGTH, evaluatePin, pinAdvice } from '../../utils/pin-policy';

export default function ResetPin() {
    // const navigate = useNavigate();
    const [password, setPassword] = useState<string>('');
    const [confirmPassword, setConfirmPassword] = useState<string>('');
    const [errorIndex, setErrorIndex] = useState<number>(-1);
    const [showConfirmPassword, setShowConfirmPassword] = useState<boolean>(false);
    const [oldPasswordPass, setOldPasswordPass] = useState<number>(0)
    // Weak-PIN acknowledgement for the NEW pin only (advisory, never a block) + discard notice.
    const [pendingPin, setPendingPin] = useState<string>('')
    const [weakConfirm, setWeakConfirm] = useState<boolean>(false)
    const [weakAccepted, setWeakAccepted] = useState<boolean>(false)
    const [discarded, setDiscarded] = useState<boolean>(false)
    const onDiscard = useCallback(() => setDiscarded(true), [])
    const navigate = useSealXNavigate()
    const { setAddress } = useGlobalContext()
    const { attempt, setAttempt, lockTime, setLockTime, maxAttempt, maxLockTime } = useGlobalContext()
    const [countdown, setCountdown] = useState<string>(''); // Store formatted countdown
    const { request } = useRequestContext()
    const { address } = useGlobalContext()
    const logout = useSessionStore.use.logout()
    const { clickToType, clickToTypeKey } = usePinInputMode(request)


    // Update countdown every second when locked
    useEffect(() => {
        if (attempt === 0) {
            const updateCountdown = () => {
                const remaining = Math.max(0, lockTime - Date.now());
                const minutes = Math.floor(remaining / 60000);
                const seconds = Math.floor((remaining % 60000) / 1000);
                if (minutes === 0 && seconds === 0) {
                    clearInterval(interval)
                    setAttempt(maxAttempt)
                    setLockTime(0)
                }
                setCountdown(`${minutes > 0 ? minutes + ' minutes' : ''}${seconds > 0 ? seconds + ' seconds' : ''}`);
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
    const showError = useMemo(() => {
        return errorIndex > -1 || oldPasswordPass === 2
    }, [errorIndex, oldPasswordPass])

    // Only the replacement PIN is rated — the old PIN is an authentication input, not a choice, and
    // nagging about it would be noise the user cannot act on.
    const pinEvaluation = useMemo(
        () => evaluatePin(oldPasswordPass === 1 ? password : ''),
        [oldPasswordPass, password],
    )
    const pinAdviceLine = pinAdvice(pinEvaluation)

    const tip = useMemo(() => {
        if (oldPasswordPass === 1)
            return showConfirmPassword ? (errorIndex > -1 ? 'PIN mismatch. Please press any key to re-enter.' : `Re-enter the new ${PIN_LENGTH}-character PIN.`) : (`Reset your ${PIN_LENGTH}-character PIN: letters and numbers only, and it is case-sensitive. Mixing digits with upper and lower case makes it far harder to guess.`)
        else if (oldPasswordPass === 2)
            return attempt === 0 ? (`Too many incorrect attempts. Your account is locked for ${maxLockTime} minutes. ${countdown} left.`) :
                (`You have ${attempt} attempt${attempt !== 1 ? 's' : ''} remaining. `)
        else
            return 'Enter your current PIN. It is case-sensitive.'
    }, [attempt, countdown, errorIndex, maxLockTime, oldPasswordPass, showConfirmPassword])

    useEffect(() => {
        if (password.length > 0 && confirmPassword.length > 0 && !password.startsWith(confirmPassword)) {
            setErrorIndex(confirmPassword.length - 1);
        } else {
            setErrorIndex(-1);
        }
    }, [password, confirmPassword]);
    const [old, setOld] = useState<string>('')

    const handlePasswordChange = useCallback(async (value: string) => {
        setPassword(value);
        if (oldPasswordPass !== 1 && value.length === PIN_LENGTH) {
            // No pre-migration here: it would verify this PIN a second time (checkPin below already
            // counts the failure), and the pepper upgrade is user-confirmed on /security-upgrade.
            const res = await checkPin(value)
            if (res) {
                //
                // old = value
                setOld(value)
                setOldPasswordPass(1)
                setPassword('')
                setAttempt(maxAttempt)
                // Fresh slate for the replacement PIN's advisory state.
                setDiscarded(false)
                setWeakAccepted(false)
            } else {
                //
                setOldPasswordPass(2)
                const t = attempt - 1
                setAttempt(t)
                setPassword('')
                if (t === 0) {
                    const now = Date.now();
                    const expire = now + maxLockTime * 60 * 1000
                    await lockLogin(expire)
                    setLockTime(expire);
                    logout()
                }
            }
        } else {
            if (value.length >= PIN_LENGTH)
                setTimeout(() => setShowConfirmPassword(value.length >= PIN_LENGTH), 200);
        }

    }, [oldPasswordPass, setAttempt, maxAttempt, attempt, maxLockTime, setLockTime, logout, setOld])

    const applyReset = useCallback(async (value: string, acknowledged = false) => {
        const res = await resetSealxPin(address, old, value)
        if (res) {
            // Refresh the stored verdict for the PIN just set: a weak/fair one keeps the advisory
            // armed, a strong one sends nothing (the SW keeps no rating). `acknowledged` says the
            // user has already seen the reason in the dialog, so a knowingly-weak PIN gets the quiet
            // badge instead of the Home interrupt on the very next login.
            const assessment = evaluatePin(value)
            // Report every level, 'strong' included — a strong verdict CLEARS a stored weak rating.
            reportPinPolicy({ level: assessment.level, reasons: assessment.reasons, acknowledged }).catch(() => {})
            // 自动登录
            navigate('/', { replace: true })
            setAddress(res)
        }
        return res
    }, [address, old, navigate, setAddress])

    const handleConfirmPassword = useCallback(async (value: string) => {
        setConfirmPassword(value);
        if (value.length === 0 && confirmPassword.length === 0) {
            setTimeout(() => setShowConfirmPassword(false), 200);
        }

        // 判断PIN完成初始化
        if (value !== password) return;

        // A guessable replacement PIN costs one acknowledgement, never a block: the PIN stays
        // 6 characters by product decision, so the only lever left is steering away from the values
        // that are guessed first. "Use it anyway" is offered because a forced shape nobody can
        // remember is traded for a sticky note, which is a worse secret.
        if (!weakAccepted && evaluatePin(value).level === 'weak') {
            setPendingPin(value)
            setWeakConfirm(true)
            return
        }
        await applyReset(value)
    }, [confirmPassword, password, weakAccepted, applyReset])

    const acceptWeakPin = useCallback(async () => {
        const value = pendingPin
        setWeakConfirm(false)
        setPendingPin('')
        setWeakAccepted(true)
        await applyReset(value, true)
    }, [pendingPin, applyReset])

    const rejectWeakPin = useCallback(() => {
        // Throw the just-typed PIN away rather than keeping a value the user was told is weak.
        setWeakConfirm(false)
        setPendingPin('')
        setWeakAccepted(false)
        setPassword('')
        setConfirmPassword('')
        setErrorIndex(-1)
        setShowConfirmPassword(false)
    }, [])

    return (
        <div className="login-container ">
            <div className='w-full min-h-full mx-auto relative'>
                <div className='sealx-logo w-full pt-[5rem] font-[500] text-[1.0625rem]'>
                    <img className='m-auto' src="/public/logo/sealx-logo.svg" alt="SealX Logo" />
                </div>
                <div className='mx-auto px-[1.5rem] mt-[5.7231rem] mb-[1.5rem]'>
                    {
                        !showConfirmPassword ? (
                            <Password
                                key="password-input"
                                readonly={attempt === 0}
                                password={password}
                                className='w-full password-input-wrapper'
                                onChange={handlePasswordChange}
                                onDiscard={oldPasswordPass === 1 ? onDiscard : undefined}
                                autoFocus
                                clickToType={clickToType}
                                clickToTypeKey={clickToTypeKey}
                            />
                        ) : (
                            <Password
                                key="password-confirm"
                                password={confirmPassword}
                                className='w-full password-confirm-input-wrapper'
                                errorIndex={errorIndex}
                                onChange={handleConfirmPassword}
                                autoFocus
                                clickToType={clickToType}
                                clickToTypeKey={clickToTypeKey}
                            />
                        )
                    }
                </div>
                <div className={(showError ? 'text-[#F0231E] ' : 'text-[#000]/60 ') + ' text-center w-full px-[1.5rem] text-[1.3125rem] leading-[1.75]'}>
                    {tip}
                </div>
                {oldPasswordPass === 1 && discarded && (
                    <div
                        role="status"
                        className='text-center w-full px-[1.5rem] mt-[0.5rem] text-[0.9375rem] font-[600] leading-[1.45] text-[#F0231E]'>
                        {/* The boxes keep 6 alphanumeric characters; say so instead of silently
                            mangling a pasted value into a different secret. */}
                        Only {PIN_LENGTH} letters and numbers are kept — the rest of what you entered
                        was not used.
                    </div>
                )}
                {oldPasswordPass === 1 && showConfirmPassword && errorIndex < 0 && !!pinAdviceLine && (
                    <div
                        role="status"
                        className='text-center w-full px-[1.5rem] mt-[0.5rem] text-[0.9375rem] font-[600] leading-[1.45] text-[#B45309]'>
                        {pinAdviceLine}
                    </div>
                )}
                <div className=' text-[#000]/36 text-[1.5625rem] leading-[2.5] font-nanum-pen absolute bottom-[32px]  w-full text-center'>Sign What You See</div>
                <ConfirmDialog
                    open={weakConfirm}
                    title='Keep this PIN?'
                    description={[
                        pinAdviceLine || 'This PIN is one of the first values an attacker tries.',
                        'You are changing the PIN that unlocks this wallet. A stronger one is worth the two extra seconds now.',
                        'Keep it as it is, or go back and type a different one.',
                    ].join('\n\n')}
                    confirmText='Keep this PIN'
                    cancelText='Try another'
                    destructive
                    onConfirm={acceptWeakPin}
                    onCancel={rejectWeakPin}
                />
            </div>
        </div>
    );
}
