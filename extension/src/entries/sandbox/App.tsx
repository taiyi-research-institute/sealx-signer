import { layoutRender, parseSignContent, type SignContent } from 'sealx-core';
import './App.css'

// This page is a manifest `sandbox.pages` document, so it runs on an opaque
// origin (event.origin === "null") and cannot be origin-authenticated. Reply to
// the exact frame that messaged us (event.source) and target its origin; for an
// opaque origin this must be "*", which is safe for a point-to-point reply to a
// single known source window.
const replyToSource = (source: MessageEventSource | null, payload: unknown, origin: string) => {
    // postMessage's second targetOrigin arg is typed as WindowPostMessageOptions on the
    // MessageEventSource generic; the string overload is correct for a WindowProxy reply.
    (source as WindowProxy | null)?.postMessage(payload, origin)
}

window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return
    const { type, signContent, template, context, messageId } = event.data as {
        type: string,
        signContent: SignContent,
        template: string,
        context: unknown
        messageId: string
    };
    if (type === 'parseContent') {
        try {
            replyToSource(event.source, { type: 'contentParsed', output: parseSignContent(signContent), messageId }, '*');
        } catch (err) {
            const errorMessage = err instanceof Error ? err.message : String(err);
            replyToSource(event.source, { type: 'error', error: errorMessage, messageId }, '*');
        }
    } else if (type === 'render' && template && context) {
        try {
            replyToSource(event.source, { type: 'rendered', output: layoutRender((template), context), messageId }, '*');
        } catch (err) {
            const errorMessage = err instanceof Error ? err.message : String(err);
            replyToSource(event.source, { type: 'error', error: errorMessage, messageId }, '*');
        }
    }
});

function App() {
    return (
        <div></div>
    )
}

export default App
