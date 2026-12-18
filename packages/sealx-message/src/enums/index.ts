/**
 * Actions that can be requested from the SealX service
 */
export enum SealxTopic {
    /** Request to connect to a wallet/account */
    CONNECT = 'connect',

    /** Check if the plugin is activated */
    CHECK_ACTIVED = 'check-actived',

    /** Connection established */
    CONNECTED = 'connected',

    /** Request to disconnect from current wallet/account */
    DISCONNECT = 'disconnect',
    /** Request to sign a single message/transaction */
    SIGN = 'sign',

    REMOTE_SIGN = 'remote-sign',

    SIGN_RESPONSE = 'sign-response',
    /** Request to sign multiple messages/transactions in batch */
    BATCH_SIGN = 'batch-sign',
    /** Request to delete/revoke a signature */
    DEL_SIGN = 'del-sign',

    /** Request to get the current tab ID */
    GET_TAB_ID = 'get-tab-id',

    /** Request to get the current extension ID */
    GET_EXTENSION_ID = 'get-extension-id',

    /** Request to get the current account information */
    GET_ACCOUNT = 'get-account',

    /** Check initialized */
    CHECK_INITIALIZED = 'check-initialized',

    /** Check if the current session has expired */
    CHECK_SESSION_EXPIRED = 'check-session-expired',

    /** Verify the provided PIN code */
    CHECK_PIN = 'check-pin',

    /** Migrate a PIN-keyed private-key record from the legacy pepper to the current one */
    KEY_MIGRATE = 'key-migrate',

    /** Read the panel-facing protection-upgrade / re-export status (panel-only) */
    GET_SECURITY_STATUS = 'get-security-status',

    /** Record that a security prompt was shown, so the SW can cap nagging (panel-only) */
    RECORD_SECURITY_PROMPT = 'record-security-prompt',

    /** Report the PIN strength the panel just measured, for the post-login advisory (panel-only) */
    RECORD_PIN_POLICY = 'record-pin-policy',

    /** Initialize the SealX service */
    INITIALIZE = 'initialize',

    GET_SCREEN_OFF_TIMER = 'get-screen-off-timer',

    SET_SCREEN_OFF_TIMER = 'set-screen-off-timer',

    RESET_PIN = 'reset-pin',

    LOGIN = 'login',

    CHECK_ACTIVE = 'check-active',
    BIND_PK = 'bind-pk',

    IMPORT_KEY = 'import-key',

    /** Export private key as hex */
    PK_HEX = 'pk-hex',

    CLOSE = 'close',

    /** Verify temporary code for import */
    VERIFY_TEMP_CODE = 'verify-temp-code',

    /** Locate element in the page by data-key attribute */
    LOCATE_ELEMENT = 'locate-element',

    /** All topics */
    ALL = '*',

    /** Panel close event — forwarded to web page when side panel is closed */
    PANEL_CLOSE = 'sealx-panel-close'
}


/**
 * Communication channels used in the SealX extension
 */
export enum MessageChannel {
    /** Background script communication */
    BACKGROUND = 'background',
    /** Popup window communication */
    POPUP = 'popup',
    /** Options page communication */
    OPTIONS = 'options',
    /** Sidebar panel communication */
    SIDEBAR = 'sidebar',
    /** Extension-level communication */
    EXTENSION = 'extension',
    /** Content script communication */
    CONTENT = 'content',
    /** In-page script communication */
    INPAGE = 'inpage',
    /** Iframe communication */
    IFRAME = 'iframe',
    /** All channels */
    ALL = '*'
}
