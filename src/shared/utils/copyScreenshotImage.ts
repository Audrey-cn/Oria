/** Errors a user can understand and act on when a screenshot copy fails. */
export type CopyScreenshotError =
  | 'missing-image'
  | 'unsupported-image'
  | 'clipboard-unavailable'
  | 'conversion-failed'
  | 'clipboard-rejected';

export interface CopyScreenshotImageMessages {
  /** Explains that only a local image reference is available and cannot be pasted as an image. */
  readonly missingImage: string;
  /** Explains the screenshot format is not a supported image data URL. */
  readonly unsupportedImage: string;
  /** Explains the environment cannot place an image on the clipboard. */
  readonly clipboardUnavailable: string;
  /** Explains the screenshot could not be converted to PNG. */
  readonly conversionFailed: string;
  /** Explains the system clipboard refused the image. */
  readonly clipboardRejected: string;
}

export const copyScreenshotImageErrorsZh: CopyScreenshotImageMessages = {
  missingImage: '这次截图没有可复制的图片数据，只保存了本机引用，无法作为图片粘贴。',
  unsupportedImage: '截图不是受支持的图片格式，无法复制为图片。',
  clipboardUnavailable: '当前环境不支持把图片写入剪贴板，请使用系统截图工具。',
  conversionFailed: '截图转换为 PNG 失败，无法复制为图片。',
  clipboardRejected: '系统剪贴板拒绝了这张截图，请检查剪贴板权限后重试。',
};

export const copyScreenshotImageErrorsEn: CopyScreenshotImageMessages = {
  missingImage:
    'This screenshot has no copyable image data — only a local reference — so it cannot be pasted as an image.',
  unsupportedImage:
    'The screenshot is not a supported image format and cannot be copied as an image.',
  clipboardUnavailable:
    'This environment cannot write images to the clipboard. Use the system screenshot tool instead.',
  conversionFailed:
    'The screenshot could not be converted to PNG, so it cannot be copied as an image.',
  clipboardRejected:
    'The system clipboard refused this screenshot. Check clipboard permission and retry.',
};

const DATA_URL_PATTERN = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/i;
const PNG_MIME = 'image/png';

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('decode'));
    image.src = source;
  });
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob !== 'function') {
      reject(new Error('toBlob'));
      return;
    }
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('toBlob'))), PNG_MIME);
  });
}

/** Copy a screenshot as image data only. Leave the clipboard untouched on failure. */
export async function copyScreenshotImage(
  imageDataUrl: string,
  messages: CopyScreenshotImageMessages = copyScreenshotImageErrorsEn,
  isCurrent: () => boolean = () => true
): Promise<void> {
  const raw = imageDataUrl.trim();
  if (!raw) throw assignCode(new Error(messages.missingImage), 'missing-image');
  const match = DATA_URL_PATTERN.exec(raw);
  if (!match) throw assignCode(new Error(messages.unsupportedImage), 'unsupported-image');
  const mimeType = match[1].toLowerCase();
  const base64 = match[2];
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw assignCode(new Error(messages.clipboardUnavailable), 'clipboard-unavailable');
  }

  let pngBlob: Blob;
  try {
    if (mimeType === 'png') {
      pngBlob = base64ToBlob(base64, PNG_MIME);
    } else {
      const bitmap = await loadImage(raw);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.naturalWidth || bitmap.width;
      canvas.height = bitmap.naturalHeight || bitmap.height;
      if (!canvas.width || !canvas.height) throw new Error('decode');
      const context = canvas.getContext('2d');
      if (!context) throw new Error('decode');
      context.drawImage(bitmap, 0, 0);
      pngBlob = await canvasToPngBlob(canvas);
    }
  } catch {
    throw assignCode(new Error(messages.conversionFailed), 'conversion-failed');
  }

  try {
    if (!isCurrent()) return;
    await navigator.clipboard.write([new ClipboardItem({ [PNG_MIME]: pngBlob })]);
  } catch {
    throw assignCode(new Error(messages.clipboardRejected), 'clipboard-rejected');
  }
}

function assignCode<T extends Error>(error: T, code: CopyScreenshotError): T {
  Object.assign(error, { code });
  return error;
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mimeType });
}
