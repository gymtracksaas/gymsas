export const PHOTO_ACCEPT = "image/jpeg,image/png,image/webp";
export const MAX_SOURCE_BYTES = 25 * 1_048_576;
export const MAX_ZOOM = 4;
const MAX_SOURCE_PIXELS = 80_000_000;
const WORK_EDGE = 1600;
const EXPORT_EDGE = 512;
const MAX_UPLOAD_BYTES = 1_048_576;

export type PhotoCrop = { zoom: number; x: number; y: number };
export const CENTERED_CROP: PhotoCrop = { zoom: 1, x: 0.5, y: 0.5 };

type Size = { width: number; height: number };

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function photoFileError(file: Pick<File, "size" | "type">): string | null {
  if (!PHOTO_ACCEPT.split(",").includes(file.type)) return "Choisissez une image JPEG, PNG ou WebP.";
  if (file.size === 0) return "Ce fichier est vide. Choisissez une autre photo.";
  if (file.size > MAX_SOURCE_BYTES) return "Cette photo dépasse 25 Mo. Choisissez-en une plus légère.";
  return null;
}

export function boundedSize({ width, height }: Size): Size {
  const scale = Math.min(1, WORK_EDGE / Math.min(width, height), (WORK_EDGE * 2) / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function cropSquare({ width, height }: Size, crop: PhotoCrop) {
  const side = Math.min(width, height) / clamp(crop.zoom, 1, MAX_ZOOM);
  return { left: (width - side) * clamp(crop.x, 0, 1), top: (height - side) * clamp(crop.y, 0, 1), side };
}

export function dragCrop(size: Size, crop: PhotoCrop, move: { x: number; y: number }, viewport: number): PhotoCrop {
  const { side } = cropSquare(size, crop);
  const shift = (position: number, delta: number, free: number) =>
    free < 1 ? position : clamp(position - (delta * side) / viewport / free, 0, 1);
  return { ...crop, x: shift(crop.x, move.x, size.width - side), y: shift(crop.y, move.y, size.height - side) };
}

export async function openPhoto(file: File): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Photo cannot be opened"));
      image.src = url;
    });
    const natural = { width: image.naturalWidth, height: image.naturalHeight };
    if (natural.width < 1 || natural.height < 1 || natural.width * natural.height > MAX_SOURCE_PIXELS) {
      throw new Error("Unsupported photo dimensions");
    }
    const canvas = document.createElement("canvas");
    Object.assign(canvas, boundedSize(natural));
    paint(canvas, image, 0, 0, natural.width, natural.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function drawCrop(target: HTMLCanvasElement, photo: HTMLCanvasElement, crop: PhotoCrop): void {
  const { left, top, side } = cropSquare(photo, crop);
  paint(target, photo, left, top, side, side);
}

export async function exportCrop(photo: HTMLCanvasElement, crop: PhotoCrop): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = EXPORT_EDGE;
  canvas.height = EXPORT_EDGE;
  drawCrop(canvas, photo, crop);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
  if (!blob || blob.type !== "image/jpeg" || blob.size > MAX_UPLOAD_BYTES) throw new Error("Photo export failed");
  return blob;
}

function paint(target: HTMLCanvasElement, source: CanvasImageSource, left: number, top: number, width: number, height: number) {
  const context = target.getContext("2d");
  if (!context) throw new Error("Canvas is unavailable");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, target.width, target.height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(source, left, top, width, height, 0, 0, target.width, target.height);
}
