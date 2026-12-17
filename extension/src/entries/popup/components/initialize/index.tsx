// import { useNavigate } from 'react-router-dom';
import './styles.css';
import { Password } from '../password';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { initializeSealx, login } from '@src/core/background';
import { useSealXNavigate } from '../../hooks/useSealXNavigate';
import { useGlobalContext } from '@src/hooks/useGlobalContext';
import { useRequestContext } from '@src/hooks/useRequestContextHook';
import { VersionFooter } from '../version-footer';
import ConfirmDialog from '@src/components/confirm-dialog';
import { PIN_LENGTH, evaluatePin, pinAdvice } from '../../utils/pin-policy';
// import type { SealxRequest } from 'sealx-message';
import type { SealxSession } from 'sealx-core';
// import { useInitializedStore } from '@src/core/state';

export default function Initialize() {
    // const navigate = useNavigate();
    const [password, setPassword] = useState<string>('');
    const [confirmPassword, setConfirmPassword] = useState<string>('');
    const [errorIndex, setErrorIndex] = useState<number>(-1);
    const [isInitializing, setIsInitializing] = useState<boolean>(false);
    const [initProgress, setInitProgress] = useState<number>(0);
    const [initError, setInitError] = useState<string>('');
    // Weak-PIN acknowledgement (advisory, never a block) and the "input was discarded" notice.
    const [pendingPin, setPendingPin] = useState<string>('');
    const [weakConfirm, setWeakConfirm] = useState<boolean>(false);
    const [weakAccepted, setWeakAccepted] = useState<boolean>(false);
    const [discarded, setDiscarded] = useState<boolean>(false);
    // const setAddress = useInitializedStore.use.setAddress()
    const [showConfirmPassword, setShowConfirmPassword] =
        useState<boolean>(false);
    const navigate = useSealXNavigate();
    const { setAddress } = useGlobalContext();
    const { setSession, activeTabHost, request, userId } = useRequestContext();

    const pinEvaluation = useMemo(() => evaluatePin(password), [password]);
    const pinAdviceLine = pinAdvice(pinEvaluation);

    const handlePasswordChange = useCallback(
        (value: string) => {
            setPassword(value);
            // Only show confirm password when exactly 6 characters are entered
            if (value.length >= PIN_LENGTH) {
                setShowConfirmPassword(true);
            }
        },
        [setPassword]
    );

    const runInitialization = useCallback(
        async (value: string) => {
                try {
                    // 开始初始化，阻止进一步输入
                    setIsInitializing(true);
                    setInitProgress(0);
                    setInitError('');

                    // 生成随机持续时间 3-5秒
                    const duration = (3000 + Math.random() * 2000);
                    const startTime = Date.now();
                    const updateInterval = 50; // 每50ms更新一次进度

                    // 启动后台初始化任务
                    const initPromise = (async () => {
                        const res = await initializeSealx(value);
                        if (res) {
                            // setAddress(res);
                            // login() strips authSecret at the source (core/background); res1 is secret-free.
                            const res1 = await login(
                                value,
                                userId,
                                activeTabHost
                            );
                            if (res1) {
                                // setSession(res1);
                                request.reply?.({
                                    session: res1,
                                    account: {
                                        host: res1.host,
                                        userId: userId,
                                        pk: res1.pk
                                    }
                                } as never);
                                return [res, res1];
                            }
                        }
                        return false;
                    })();
                    // 等待初始化完成和进度条走完
                    const [initSuccess] = await Promise.all([initPromise]);
                    if (!initSuccess) {
                        // 初始化失败
                        setInitError(
                            'Initialization failed. Please press any key to try again.'
                        );
                        setIsInitializing(false);
                        setInitProgress(0);
                    }
                    // 进度条动画
                    const progressInterval = setInterval(async () => {
                        const elapsed = Date.now() - startTime;
                        const progress = Math.min(
                            (elapsed / duration) * 100,
                            100
                        );
                        setInitProgress(progress);

                        if (progress >= 100) {
                            setInitProgress(100);
                            clearInterval(progressInterval);
                            if (!initSuccess) {
                                // Stop here. The animation used to fall through and replace the
                                // route to /initialized even after a FAILED key generation, so the
                                // user saw "Initialization failed" and then landed on the success
                                // screen with no wallet behind it.
                                return;
                            }
                            await new Promise((resolve) =>
                                setTimeout(resolve, 300)
                            );
                            if (initSuccess instanceof Array) {
                                setAddress(initSuccess[0] as string)
                                setSession(initSuccess[1] as SealxSession)
                            }

                            // 跳转到初始化完成页面
                            navigate('/initialized', {
                                replace: true,
                                state: { fromInitialize: true },
                            });
                        }
                    }, updateInterval);

                    // clearInterval(progressInterval);


                } catch (error) {
                    console.error('Initialization failed:', error);
                    setInitError(
                        'An error occurred during initialization. Please press any key to try again.'
                    );
                    setIsInitializing(false);
                    setInitProgress(0);
                }
        },
        [
            activeTabHost,
            navigate,
            request,
            setAddress,
            setSession,
            userId,
        ]
    );

    // A guessable PIN is never blocked — the product decided 6 characters is what a person can
    // actually remember, and forcing a shape people can't hold pushes them onto paper. What it does
    // cost is one explicit acknowledgement, shown before any key material is created.
    const handleConfirmPassword = useCallback(
        async (value: string) => {
            // 如果正在初始化，阻止输入
            if (isInitializing) {
                return;
            }

            setConfirmPassword(value);

            // 判断PIN完成初始化
            if (!value.startsWith(password)) {
                if (password.length <= value.length) {
                    setErrorIndex(PIN_LENGTH - 1);
                    // setConfirmPassword('')
                    // setPassword('')
                    // setShowConfirmPassword(false)
                }
                return;
            }
            if (!weakAccepted && evaluatePin(value).level === 'weak') {
                setPendingPin(value);
                setWeakConfirm(true);
                return;
            }
            await runInitialization(value);
        },
        [isInitializing, password, runInitialization, weakAccepted]
    );

    const acceptWeakPin = useCallback(async () => {
        const value = pendingPin;
        setWeakConfirm(false);
        setPendingPin('');
        setWeakAccepted(true);
        await runInitialization(value);
    }, [pendingPin, runInitialization]);

    const onDiscard = useCallback(() => {
        setDiscarded(true);
    }, []);

    const rejectWeakPin = useCallback(() => {
        // "Choose a different PIN" throws the entered value away instead of keeping a PIN the user
        // has just been told is weak.
        setWeakConfirm(false);
        setPendingPin('');
        setWeakAccepted(false);
        setPassword('');
        setConfirmPassword('');
        setErrorIndex(-1);
        setShowConfirmPassword(false);
    }, []);
    useEffect(() => {
        const handleKeyPress = () => {
            // 如果有初始化错误，按任意键重置
            if (initError) {
                setInitError('');
                setPassword('');
                setConfirmPassword('');
                setShowConfirmPassword(false);
                setDiscarded(false);
                return;
            }

            if (errorIndex > PIN_LENGTH - 2) {
                // Reset all input fields
                setPassword('');
                setConfirmPassword('');
                setErrorIndex(-1);
                setShowConfirmPassword(false);
                setDiscarded(false);
                setWeakAccepted(false);
                setPendingPin('');
                // } else if (errorIndex === 5) {
                // setErrorIndex(6);
            }
        };

        window.addEventListener('keydown', handleKeyPress);

        return () => {
            window.removeEventListener('keydown', handleKeyPress);
        };
    }, [errorIndex, initError]);
    return (
        <div className='login-container w-full '>
            <div className='w-full h-full mx-auto relative'>
                <div className='sealx-logo w-full pt-[7.5rem] font-[500] text-[1.0625rem]'>
                    <img
                        className='m-auto'
                        src='/public/logo/sealx-logo.svg'
                        alt='SealX Logo'
                    />
                </div>
                <div className='mx-auto px-[1.5rem] mt-[5.7231rem] mb-[1.5rem]'>
                    {isInitializing ? (
                        <div className='w-full flex justify-center items-center min-h-[60px]'>
                            <div className='flex flex-col items-center w-full'>
                                {/* Progress bar */}
                                <div className='w-full text-[1rem] max-w-[300px] mb-4'>
                                    <div className='text-[#00BE78] text-[0.875rem] text-center mt-2'>
                                        {Math.round(initProgress)}%
                                    </div>
                                    <div className='w-full h-[8px] bg-[#000]/10 rounded-full overflow-hidden'>
                                        <div
                                            className='h-full  bg-[#00BE78] transition-all duration-100 ease-linear'
                                            style={{
                                                width: `${initProgress}%`,
                                            }}
                                        />
                                    </div>
                                </div>

                                {/* Loading text with fade animation */}
                                <div className='text-[#000]/80 text-[1.125rem] font-[500] animate-pulse'>
                                    Initializing...
                                </div>
                            </div>
                        </div>
                    ) : !showConfirmPassword ? (
                        <Password
                                key='password-input'
                                password={password}
                                className='w-full password-input-wrapper'
                                onChange={handlePasswordChange}
                                onDiscard={onDiscard}
                                autoFocus
                            />
                        ) : (
                            <Password
                                    key='password-confirm'
                                    password={confirmPassword}
                                    className='w-full password-confirm-input-wrapper'
                                    errorIndex={errorIndex}
                                    onChange={handleConfirmPassword}
                                    autoFocus
                                />
                    )}
                </div>
                <div
                    className={
                        (errorIndex > -1 || initError
                            ? 'text-[#F0231E] '
                            : 'text-[#000]/60 ') +
                        ' text-center w-full px-[1.5rem] text-[1.3125rem] leading-[1.75]'
                    }>
                    {initError
                        ? initError
                        : isInitializing
                            ? 'Please wait while we set up your SealX Signer...'
                            : showConfirmPassword
                                ? errorIndex > -1
                                    ? 'PIN mismatch. Please press any key to re-enter.'
                                    : `Re-enter the new ${PIN_LENGTH}-character PIN.`
                                : `Set your ${PIN_LENGTH}-character PIN: letters and numbers only, and it is case-sensitive. Mixing digits with upper and lower case makes it far harder to guess.`}
                </div>
                {!isInitializing && discarded && (
                    <div
                        role="status"
                        className='text-center w-full px-[1.5rem] mt-[0.5rem] text-[0.9375rem] font-[600] leading-[1.45] text-[#F0231E]'>
                        {/* Said out loud instead of truncated in silence: the boxes accept 6
                            alphanumeric characters, and a pasted value that is longer or contains
                            symbols becomes a DIFFERENT secret than the one the user meant. */}
                        Only {PIN_LENGTH} letters and numbers are kept — the rest of what you entered
                        was not used.
                    </div>
                )}
                {!isInitializing && showConfirmPassword && errorIndex < 0 && !!pinAdviceLine && (
                    <div
                        role="status"
                        className='text-center w-full px-[1.5rem] mt-[0.5rem] text-[0.9375rem] font-[600] leading-[1.45] text-[#B45309]'>
                        {pinAdviceLine}
                    </div>
                )}
                <div className='absolute bottom-[24px] w-full text-center'>
                    <div className='text-[#000]/36 text-[1.5625rem] leading-[2.5] font-nanum-pen'>
                        What you see is what you sign
                    </div>
                    <VersionFooter />
                </div>
                <ConfirmDialog
                    open={weakConfirm}
                    title='Choose a stronger PIN?'
                    description={[
                        pinAdviceLine || 'This PIN is one of the first values an attacker tries.',
                        'A 6-character PIN is meant to be memorable, so SealX will not stop you — but the wallet can be attacked offline, where guesses are not rate-limited, and easy PINs are tried first.',
                        'Change it now, or keep it and carry on.',
                    ].join('\n\n')}
                    confirmText='Keep my PIN'
                    cancelText='Change it'
                    destructive
                    onConfirm={acceptWeakPin}
                    onCancel={rejectWeakPin}
                />
            </div>
        </div>
    );
}
