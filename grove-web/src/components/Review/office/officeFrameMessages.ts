export const OFFICE_FRAME_MESSAGE = 'grove-office-preview';

export interface OfficeFrameReply {
  type: typeof OFFICE_FRAME_MESSAGE;
  state: 'ready' | 'rendered' | 'failed';
}
