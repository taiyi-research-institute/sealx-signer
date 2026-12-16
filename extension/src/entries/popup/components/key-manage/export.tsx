import { useCallback, useEffect, useState } from "react"
import { useLocation } from "react-router-dom"
import { useSealXNavigate } from "../../hooks/useSealXNavigate"
import { PinPopup } from "./PinPopup"
import './styles.css'
import Warning from '@assets/svg/warning.svg?react'
import CloseEye from '@assets/svg/close-eye.svg?react'
import OpenEye from '@assets/svg/open-eye.svg?react'
import { useRequestContext } from "@src/hooks/useRequestContextHook"
import { encodeSession } from "@src/core/utils/helper"
import { hashPinLegacy, pkHex, recordSecurityPrompt } from "@src/core/background"
// import copy from 'copy-text-to-clipboard'
import { useErrorStore, useSuccessStore } from "@src/core/state"
import Radio from "@src/components/radio"
import Button from "@src/components/button"
import GoogleDriveAuthMask from "@src/components/google-drive-auth-mask"
import { GoogleDrive } from "@src/core/google/drive"
import { usePinInputMode } from "../../utils/pinInputMode"
// import { error } from "console"

declare global {
    interface Window {
        showDirectoryPicker: (options?: {
            id?: string
            mode?: 'read' | 'readwrite'
            startIn?: FileSystemHandle | 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos'
        }) => Promise<FileSystemDirectoryHandle>
    }
}


export const KeyExport = () => {
    const navigate = useSealXNavigate()
    const location = useLocation()
    const bannerReason = (location.state as { reason?: string } | null)?.reason
    // Two entry points land here: the upgrade screen right after a successful rotation, and Home when
    // the stored backup predates the current protection. Same action, different copy.
    const upgradeBanner = bannerReason === 'protection-upgrade' || bannerReason === 'reexport'
    const { request, session } = useRequestContext()
    const [tpPin, setTpPin] = useState<string>('') // 临时密码 - 改为用户输入
    const [confirmPin, setConfirmPin] = useState<string>('') // 确认密码
    const [closeEye, setCloseEye] = useState<boolean>(true)
    const [closeEyeConfirm, setCloseEyeConfirm] = useState<boolean>(true)
    const [directoryPath, setDirectoryPath] = useState('')
    const [directoryHandle, setDirectoryHandle] = useState<FileSystemDirectoryHandle | null>(null)
    const [showPinModal, setShowPinModal] = useState<boolean>(false)
    const [isAuthing, setIsAuthing] = useState<boolean>(false)
    const [exportMethod, setExportMethod] = useState<'local' | 'google-drive'>('local')
    const [googleDrive, setGoogleDrive] = useState<GoogleDrive | null>(null)
    const [googleDriveStatus, setGoogleDriveStatus] = useState<'unauthenticated' | 'authenticated' | 'uploading' | 'error'>('unauthenticated')
    const setSuccess = useSuccessStore.use.setSuccess()
    const setError = useErrorStore.use.setError()
    const { clickToType, clickToTypeKey } = usePinInputMode(request)

    // Validation states
    const [tpPinError, setTpPinError] = useState<string>('')
    const [confirmPinError, setConfirmPinError] = useState<string>('')
    const [matchError, setMatchError] = useState<string>('')

    // 初始化Google Drive
    useEffect(() => {
        const drive = new GoogleDrive('sealx')
        setGoogleDrive(drive)

        // 检查Google Drive认证状态
        const checkAuth = async () => {
            try {
                const isValid = await drive.checkTokenValidity()
                setGoogleDriveStatus(isValid ? 'authenticated' : 'unauthenticated')
            } catch (error) {
                console.error('Error checking Google Drive auth:', error)
                setGoogleDriveStatus('unauthenticated')
            }
        }

        checkAuth()
    }, [])
    // Validation functions
    const validateTpPin = useCallback((value: string): boolean => {
        if (!value || value.length < 6) {
            setTpPinError('Password must be at least 6 characters')
            return false
        }
        setTpPinError('')
        return true
    }, [])

    const validateConfirmPin = useCallback((value: string): boolean => {
        if (!value || value.length < 6) {
            setConfirmPinError('Password must be at least 6 characters')
            return false
        }
        setConfirmPinError('')
        return true
    }, [])

    const validateMatch = useCallback((tp: string, confirm: string): boolean => {
        if (tp && confirm && tp !== confirm) {
            setMatchError('Passwords do not match')
            return false
        }
        setMatchError('')
        return true
    }, [])

    // Handle blur validation
    const handleTpPinBlur = useCallback(() => {
        validateTpPin(tpPin)
        validateMatch(tpPin, confirmPin)
    }, [tpPin, confirmPin, validateTpPin, validateMatch])

    const handleConfirmPinBlur = useCallback(() => {
        validateConfirmPin(confirmPin)
        validateMatch(tpPin, confirmPin)
    }, [tpPin, confirmPin, validateConfirmPin, validateMatch])

    const onSelectDir = useCallback(async () => {
        try {
            const dirHandle = await window.showDirectoryPicker({
                mode: 'readwrite'
            })
            // Only remember the directory here. Do NOT getFileHandle(..., {create:true}) yet:
            // that creates (and truncates) sealx.key the moment the user picks a folder, which
            // wipes an existing backup before the new one is even produced. The file is created
            // at write time instead (see handleExportWithPin).
            setDirectoryHandle(dirHandle)
            setDirectoryPath(`${dirHandle.name}/sealx.key (selected)`)
        } catch (err: unknown) {
            console.error('Error selecting directory:', err)
            setDirectoryPath('')
            setDirectoryHandle(null)
            if (err && typeof err === 'object' && 'name' in err && err.name === 'AbortError') {
                // setError('User refuse')
            } else if (err && typeof err === 'object' && 'name' in err && err.name === 'SecurityError') {
                setError('Permission not allowed')
            } else {
                const errorMessage = err instanceof Error ? err.message : 'Unknown error occurred'
                setError(`Error selecting directory: ${errorMessage}`)
            }
        }
    }, [setError])
    // 处理PIN码输入和导出
    const handleExportWithPin = useCallback(async (userPin: string) => {
        // 优化验证：确保PIN码最小6位
        if (!userPin || userPin.length < 6) {
            setError('Please enter at least 6 characters for your PIN')
            return
        }

        try {
            // No pepper migration here on purpose. Running it before `pkHex` verified the PIN twice
            // (once per operation), so one typo cost TWO of the ten attempts the persistent throttle
            // allows — and it silently rotated the pepper, which the agreed flow reserves for the
            // user-confirmed /security-upgrade screen. Dual-material unlock makes it unnecessary:
            // pkHex resolves and decrypts a legacy record exactly as well as a current one.
            // 1. 调用pkHex获取加密的私钥
            const encryptedPk = await pkHex(
                userPin,
                session?.host || '',
                session?.userId || '',
                session?.expire || 0,
                session?.sessionId || ''
            )
            // H5 guard: pkHex used to return '' silently when no key was found, producing a
            // bundle that could never import ("Import key failed"). Fail loudly instead.
            if (!encryptedPk) {
                setError('Export failed: no private key found for this PIN.')
                return
            }

            // 2. 创建新的session对象，包含pk字段
            const updatedSession = {
                ...session!,
                pk: encryptedPk,
                // Marks which inner KDF this bundle uses. decodeSessionPrivateKey
                // (core/utils/helper.ts:39) only skips its MD5-era fallback when this is set;
                // without it every wrong password pays ~1.9M extra PBKDF2 rounds (sha256 inner
                // attempt + md5 attempt) and the fallback can never be retired.
                pkKdf: 'sha256-v1' as const,
            }

            // 3. 使用临时密码加密更新后的session
            //
            // The bundle key MUST be install-independent. `hashPin` mixes in the per-install pepper,
            // which would make this backup un-openable on any other installation (reinstall, new
            // machine, profile loss) — i.e. a pepper upgrade would silently turn the user's only
            // backup into trash. The pepper was never part of the backup's security anyway: the
            // recovery password is the secret, and PBKDF2+the outer cipher are what protect it.
            // `hashPinLegacy` derives from the public constant, so it is deterministic everywhere and
            // matches what every pre-rotation bundle was keyed with — old and new files both resolve
            // through VERIFY_TEMP_CODE's legacy candidate.
            const encoded = await encodeSession(hashPinLegacy(tpPin), updatedSession)

            if (exportMethod === 'local') {
                // 本地导出
                if (!directoryHandle) {
                    setError('Please select a destination directory first')
                    return
                }

                // Create/replace the file only now that we have the payload. Writing to a
                // temporary name and swapping would need a directory-level rename; creating the
                // handle at write time already stops the selection-time truncation of an older
                // backup, which was the H5 concern.
                const fileHandle = await directoryHandle.getFileHandle('sealx.key', { create: true })
                const writable = await fileHandle.createWritable()
                await writable.write(encoded)
                await writable.close()

                setSuccess('Export successful. Key file has been saved as "sealx.key".'); recordSecurityPrompt('backup').catch(() => {})
            } else {
                // Google Drive导出
                if (googleDrive && googleDriveStatus !== 'authenticated') {
                    await googleDrive.reauthorize()
                    if (!await googleDrive.checkTokenValidity()) {
                        setError('Please connect to Google Drive Failed')
                        return
                    }
                }
                if (!googleDrive || googleDriveStatus === 'unauthenticated') {
                    setError('Please connect to Google Drive first')
                    return
                }

                setGoogleDriveStatus('uploading')
                try {
                    await googleDrive.uploadFile('sealx.key', encoded)
                    setSuccess('Export successful. Key file has been uploaded to Google Drive as "sealx.key".'); recordSecurityPrompt('backup').catch(() => {})
                } catch (err) {
                    console.error('Google Drive upload failed:', err)
                    setGoogleDriveStatus('error')
                    const errorMessage = err instanceof Error ? err.message : 'Unknown error occurred'
                    setError(`Google Drive upload failed: ${errorMessage}`)
                    throw err
                } finally {
                    setGoogleDriveStatus('authenticated')
                }
            }

            // 显示成功消息并关闭模态框
            setShowPinModal(false)

            setTimeout(() => {
                navigate(-1)
            }, 1500) // Give user time to see success message
        } catch (err) {
            console.error('Export failed:', err)
            const errorMessage = err instanceof Error
                ? err.message.includes('permission')
                    ? 'Permission denied. Please select a different directory or grant permissions.'
                    : err.message
                : 'Unknown error occurred'
            setError(`Export failed: ${errorMessage}`)
            setShowPinModal(false)
            throw err // Re-throw to let PinPopup handle the error
        }
    }, [directoryHandle, session, tpPin, navigate, setError, setSuccess, exportMethod, googleDrive, googleDriveStatus])

    const onSubmit = useCallback(async () => {
        // Validate all fields
        const isTpPinValid = validateTpPin(tpPin)
        const isConfirmPinValid = validateConfirmPin(confirmPin)
        const isMatchValid = validateMatch(tpPin, confirmPin)

        if (!isTpPinValid || !isConfirmPinValid || !isMatchValid) {
            // Error messages are already set by validation functions
            return
        }

        // 点击导出时弹出PIN码输入框
        if (exportMethod === 'local') {
            if (!directoryHandle) {
                setError('Please select a destination directory first')
                return
            }
        } else {
            if (!googleDrive || googleDriveStatus === 'unauthenticated') {
                // 显示Google Drive授权mask
                setIsAuthing(true)
                try {
                    await new Promise(resolve => setTimeout(resolve, 3000)) // 确保mask显示
                    await googleDrive?.reauthorize()
                    if (googleDrive?.checkTokenValidity()) {
                        setGoogleDriveStatus('authenticated')
                        setShowPinModal(true)
                    }
                } catch (err) {
                    console.error('Google Drive authorization failed:', err)
                    setError('Google Drive authorization failed. Please try again.')
                } finally {
                    setIsAuthing(false)
                }
                return
            }
        }

        setShowPinModal(true)
    }, [directoryHandle, setError, exportMethod, googleDrive, googleDriveStatus, tpPin, confirmPin, validateTpPin, validateConfirmPin, validateMatch])
    return (
      <div className='key-manage-page'>
        {upgradeBanner && (
          <div
            role="status"
            className='mb-[1rem] rounded-[12px] border-[0.5px] border-[var(--sx-border)] bg-[var(--sx-surface)] px-[1.25rem] py-[0.875rem] text-[0.8125rem] font-[600] leading-[1.45] text-[var(--sx-text)]'
          >
            Security upgrade finished. Export a fresh backup now so the file matches your key's current
            protection, then store it offline — separate from this device.
          </div>
        )}
        <section className='key-manage-card'>
          <div className='w-full'>
            <div className='w-full rounded-[12px] border-[var(--sx-border)] px-[1.5rem] pt-[1.0625rem] pb-[1rem]'>
              <div className='title flex w-full items-center text-left font-[500] text-[1.1875rem] text-[var(--sx-muted)]'>
                Where we save the encrypted backup?
              </div>
              <div className='w-full mt-[1rem]'>
                <Radio
                  selected={exportMethod}
                  items={[
                    { label: 'Save Locally', value: 'local' },
                    { label: 'Save to Google Drive', value: 'google-drive' },
                  ]}
                  onChange={(value) =>
                    setExportMethod(value as 'local' | 'google-drive')
                  }
                />
              </div>

              {exportMethod === 'local' ? (
                <>
                  <div className='title flex w-full items-center text-left font-[500] text-[1.1875rem] text-[var(--sx-muted)] mt-[1.5rem]'>
                    Choose where to save your encrypted backup
                  </div>
                  <div className='w-full mt-[1rem] wrap-break-word hyphens-auto text-left font-[500] text-[1.5rem] leading-[1.8125] flex items-center'>
                    <input
                      id='directory-input'
                      onClick={onSelectDir}
                      value={directoryPath}
                      readOnly
                      placeholder='Select export directory'
                      className='w-2/3 text-[1rem] px-[0.75rem] pt-[0.5rem] focus:border-0! pb-[0.5625rem] rounded-[12px] bg-[var(--sx-surface-soft)] border-[var(--sx-border)] focus:border-[var(--sx-focus)] focus:outline-none border cursor-pointer'
                      aria-label='Export directory path'
                    />
                    <Button
                      variant='primary'
                      onClick={onSelectDir}
                      className='px-[1.5rem]! pb-[0.5rem]! pt-[0.375rem]! text-[1.25rem]! ml-[0.75rem]'
                    >
                      Select
                    </Button>
                  </div>
                </>
              ) : (
                <></>
              )}
            </div>
            <div className=' mt-[1.5rem]  w-full rounded-[12px] border-[0.5px] border-[var(--sx-border)] px-[1.5rem] pt-[1.0625rem] pb-[1rem]'>
              <div className='title flex w-full items-center text-left font-[500] text-[1.1875rem] text-[var(--sx-muted)]'>
                Recovery Password
              </div>
              <div className=' w-full flex mt-[1rem] items-center wrap-break-word hyphens-auto text-left font-[500] text-[1.5rem] leading-[1.8125]'>
                <div className='flex-1 relative'>
                  <input
                    autoFocus
                    type={closeEye ? 'password' : 'text'}
                    value={tpPin}
                    onChange={(e) => {
                      const newValue = e.target.value;
                      setTpPin(newValue);
                      // Clear error when user starts typing
                      if (tpPinError) setTpPinError('');
                      if (matchError) setMatchError('');
                      // Validate in real-time if confirmPin exists
                      if (confirmPin) {
                        validateMatch(newValue, confirmPin);
                      }
                    }}
                    onBlur={handleTpPinBlur}
                    placeholder='Enter recovery password'
                    className={`w-full text-[1rem] px-[0.75rem] pt-[0.5rem] focus:border-0! pb-[0.5625rem] rounded-[12px] bg-[var(--sx-surface-soft)] border ${tpPinError ? 'border-[var(--sx-danger)]' : 'border-[var(--sx-border)]'} focus:border-[var(--sx-focus)] focus:outline-none`}
                    aria-label='Recovery password'
                  />
                  {tpPinError && (
                    <div className='text-[var(--sx-danger)] text-[0.875rem] mt-1'>
                      {tpPinError}
                    </div>
                  )}
                </div>
                <div className='ml-[1.5rem] cursor-pointer'>
                  {closeEye ? (
                    <CloseEye
                      onClick={() => {
                        setCloseEye(false);
                      }}
                    ></CloseEye>
                  ) : (
                    <OpenEye
                      onClick={() => {
                        setCloseEye(true);
                      }}
                    ></OpenEye>
                  )}
                </div>
              </div>

              {/* Password Confirmation Field */}
              <div className=' w-full flex mt-[1rem] items-center wrap-break-word hyphens-auto text-left font-[500] text-[1.5rem] leading-[1.8125]'>
                <div className='flex-1 relative'>
                  <input
                    type={closeEyeConfirm ? 'password' : 'text'}
                    value={confirmPin}
                    onChange={(e) => {
                      const newValue = e.target.value;
                      setConfirmPin(newValue);
                      // Clear error when user starts typing
                      if (confirmPinError) setConfirmPinError('');
                      if (matchError) setMatchError('');
                      // Validate in real-time if tpPin exists
                      if (tpPin) {
                        validateMatch(tpPin, newValue);
                      }
                    }}
                    onBlur={handleConfirmPinBlur}
                    placeholder='Confirm recovery password'
                    className={`w-full text-[1rem] px-[0.75rem] pt-[0.5rem] focus:border-0! pb-[0.5625rem] rounded-[12px] bg-[var(--sx-surface-soft)] border ${confirmPinError || matchError ? 'border-[var(--sx-danger)]' : 'border-[var(--sx-border)]'} focus:border-[var(--sx-focus)] focus:outline-none`}
                    aria-label='Confirm recovery password'
                  />
                  {(confirmPinError || matchError) && (
                    <div className='text-[var(--sx-danger)] text-[0.875rem] mt-1'>
                      {confirmPinError || matchError}
                    </div>
                  )}
                </div>
                <div className='ml-[1.5rem] cursor-pointer'>
                  {closeEyeConfirm ? (
                    <CloseEye
                      onClick={() => {
                        setCloseEyeConfirm(false);
                      }}
                    ></CloseEye>
                  ) : (
                    <OpenEye
                      onClick={() => {
                        setCloseEyeConfirm(true);
                      }}
                    ></OpenEye>
                  )}
                </div>
              </div>

              <div className=' relative text-[var(--sx-warning)] pl-[2.5rem] mt-[0.75rem] text-[1rem] font-[500] leading-[1.5] flex text-left'>
                <Warning className=' absolute left-[0px] top-[6px] mr-[0.8281rem] text-[var(--sx-warning)] w-[24px] h-[24px]' />
                Please enter a recovery password (minimum 6 characters). This
                password will be used to encrypt your signature key backup. Make
                sure to save it securely.
              </div>
            </div>

            <div className='font-[500] text-[1.1875rem] text-left mt-[1.5rem] bg-[var(--sx-brand-soft)] mb-[1.5rem]  w-full rounded-[12px] border-[0.5px] border-[var(--sx-border)] px-[1.5rem] pt-[1.0625rem] pb-[1rem]'>
              After exporting the key file, please securely back up both the
              file and its password. Both are required to recover the key in
              case of emergency.
            </div>
          </div>
        </section>
        <div className='w-full mt-[1.5rem] key-action-grid'>
          <Button variant='secondary' onClick={() => navigate(-1)}>
            Cancel
          </Button>
          <Button
            variant='primary'
            onClick={onSubmit}
            className='w-[346px]'
            disabled={
              (exportMethod === 'local' && !directoryHandle) ||
              !tpPin ||
              tpPin.length < 6 ||
              tpPin !== confirmPin ||
              !!tpPinError ||
              !!confirmPinError ||
              !!matchError
            }
          >
            Export Now
          </Button>
        </div>

        {/* PIN码输入模态框 */}
        {showPinModal && (
          <PinPopup
            onSubmit={handleExportWithPin}
            onClose={() => setShowPinModal(false)}
            title='Enter Your PIN'
            description='Please enter your 6-digit PIN to export the key'
            processingText='Exporting...'
            clickToType={clickToType}
            clickToTypeKey={clickToTypeKey}
          />
        )}

        {/* Google Drive授权mask */}
        <GoogleDriveAuthMask visible={isAuthing} />
      </div>
    );
}
