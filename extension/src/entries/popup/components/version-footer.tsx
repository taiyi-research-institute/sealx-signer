import CregisLogo from '@assets/svg/cregis-logo.svg?react'

const getExtensionVersion = () => {
    try {
        return chrome.runtime.getManifest().version;
    } catch {
        return '';
    }
};

export const VersionFooter = ({ className = '' }: { className?: string }) => {
    const version = getExtensionVersion();
    if (!version) return null;

    return (
        <div className={`flex flex-col items-center gap-[2px] text-[#000]/36 ${className}`}>
            <div className="text-[0.875rem] leading-[1.5]">
                Version {version}
            </div>
            <div className="flex items-center gap-[5px] text-[0.8125rem] leading-[1.4]">
                <span>Powered by</span>
                <CregisLogo className="w-[14px] h-[14px]" />
                <span className="font-[600]">Cregis</span>
            </div>
        </div>
    );
};
