/** Local file reads failed before the submit callback. A remote message cannot prove this. */
export class PromptAttachmentUnavailableError extends Error {
  constructor(options?: ErrorOptions) {
    super('A selected attachment is unavailable. Select it again.', options);
  }
}
