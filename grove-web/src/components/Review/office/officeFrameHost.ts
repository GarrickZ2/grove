import { OFFICE_FRAME_MESSAGE, type OfficeFrameReply } from './officeFrameMessages';

/**
 * The frame's side of the preview: receives the file, has it rendered, and
 * reports back. Runs inside the sandboxed frame, never in the app's own page.
 */
export function hostOfficeDocument(render: (file: ArrayBuffer) => Promise<void>) {
  const reply = (state: OfficeFrameReply['state']) =>
    window.parent.postMessage({ type: OFFICE_FRAME_MESSAGE, state } satisfies OfficeFrameReply, '*');

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || !(event.data instanceof ArrayBuffer)) return;
    render(event.data).then(() => reply('rendered'), (cause) => {
      console.error(cause);
      reply('failed');
    });
  });
  reply('ready');
}
