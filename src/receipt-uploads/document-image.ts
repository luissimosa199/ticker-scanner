import { createCanvas } from '@napi-rs/canvas';
import { dirname, join } from 'node:path';
import type { PDFPageProxy } from 'pdfjs-dist';
import sharp from 'sharp';
import { InferenceTerminalError } from './inference-provider';

const maxImagePixels = 32_000_000;
const maxEdge = 3200;
const formats = new Map([
  ['image/jpeg', 'jpeg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

const pdfRoot = dirname(require.resolve('pdfjs-dist/package.json'));
const pdfAssets = (folder: string) =>
  join(pdfRoot, folder).replaceAll('\\', '/') + '/';
type Bounds = [left: number, top: number, right: number, bottom: number];

function applyPoint(
  transform: number[],
  x: number,
  y: number,
): [number, number] {
  return [
    transform[0] * x + transform[2] * y + transform[4],
    transform[1] * x + transform[3] * y + transform[5],
  ];
}

async function loadPdfJs() {
  return import('pdfjs-dist/legacy/build/pdf.mjs');
}

async function scanBounds(
  page: PDFPageProxy,
  pdfjs: Awaited<ReturnType<typeof loadPdfJs>>,
): Promise<Bounds | undefined> {
  // CamScanner places the receipt and a much smaller watermark on the same page.
  // Crop only when two simple image operations make that layout unambiguous.
  const { AnnotationMode, OPS, Util } = pdfjs;
  const { fnArray, argsArray } = await page.getOperatorList({
    annotationMode: AnnotationMode.DISABLE,
  });
  const viewport = page.getViewport({ scale: 1 });
  let matrix = viewport.transform;
  const stack: number[][] = [];
  const images: Bounds[] = [];
  for (const [index, operation] of fnArray.entries()) {
    switch (operation) {
      case OPS.save:
        stack.push(matrix);
        break;
      case OPS.restore:
        matrix = stack.pop() ?? viewport.transform;
        break;
      case OPS.transform:
        matrix = Util.transform(matrix, argsArray[index]);
        break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject: {
        if (images.length === 2) return;
        const points = [
          applyPoint(matrix, 0, 0),
          applyPoint(matrix, 0, 1),
          applyPoint(matrix, 1, 0),
          applyPoint(matrix, 1, 1),
        ];
        const x = points.map(([point]) => point);
        const y = points.map(([, point]) => point);
        images.push([
          Math.min(...x),
          Math.min(...y),
          Math.max(...x),
          Math.max(...y),
        ]);
        break;
      }
      case OPS.paintImageXObjectRepeat:
      case OPS.paintInlineImageXObjectGroup:
      case OPS.paintFormXObjectBegin:
        return;
    }
  }
  if (images.length !== 2) return;

  const area = ([x, y, right, bottom]: Bounds) => (right - x) * (bottom - y);
  const [large, small] = images.sort((a, b) => area(b) - area(a));
  if (area(small) >= area(large) / 50) return;
  const [left, top, right, bottom] = large;
  const crop: Bounds = [
    Math.max(0, left),
    Math.max(0, top),
    Math.min(viewport.width, right),
    Math.min(viewport.height, bottom),
  ];
  if (crop.every(Number.isFinite) && crop[0] < crop[2] && crop[1] < crop[3]) {
    return crop;
  }
}

async function renderPdf(body: Buffer, pageNumber: number): Promise<Buffer> {
  const pdfjs = await loadPdfJs();
  const { AnnotationMode, getDocument, PasswordException, VerbosityLevel } =
    pdfjs;
  const loading = getDocument({
    data: Uint8Array.from(body),
    standardFontDataUrl: pdfAssets('standard_fonts'),
    cMapUrl: pdfAssets('cmaps'),
    iccUrl: pdfAssets('iccs'),
    wasmUrl: pdfAssets('wasm'),
    verbosity: VerbosityLevel.ERRORS,
    stopAtErrors: true,
    maxImageSize: maxImagePixels,
    canvasMaxAreaInBytes: maxImagePixels * 4,
  });
  try {
    const pdf = await loading.promise;
    if (pageNumber > pdf.numPages) {
      throw new InferenceTerminalError(
        422,
        'The requested PDF page does not exist.',
      );
    }
    const page = (await pdf.getPage(pageNumber)) as unknown as PDFPageProxy;
    const original = page.getViewport({ scale: 1 });
    const [left, top, right, bottom] = (await scanBounds(page, pdfjs)) ?? [
      0,
      0,
      original.width,
      original.height,
    ];
    const width = right - left;
    const height = bottom - top;
    const scale = Math.min(3.5, maxEdge / Math.max(width, height));
    if (!Number.isFinite(scale) || scale <= 0) {
      throw new InferenceTerminalError(
        422,
        'The PDF page has invalid dimensions.',
      );
    }
    const canvas = createCanvas(
      Math.max(1, Math.ceil(width * scale)),
      Math.max(1, Math.ceil(height * scale)),
    );
    await page.render({
      canvas: null,
      canvasContext: canvas.getContext(
        '2d',
      ) as unknown as CanvasRenderingContext2D,
      viewport: page.getViewport({ scale }),
      transform: [1, 0, 0, 1, -left * scale, -top * scale],
      annotationMode: AnnotationMode.DISABLE,
      background: '#fff',
    }).promise;

    return await canvas.encode('jpeg', 92);
  } catch (error) {
    if (error instanceof InferenceTerminalError) throw error;
    if (error instanceof PasswordException) {
      throw new InferenceTerminalError(422, 'Use an unencrypted PDF.');
    }
    throw new InferenceTerminalError(422, 'The PDF could not be rendered.');
  } finally {
    await loading.destroy();
  }
}

export async function prepareImage(
  contentType: string,
  body: Buffer,
  page = 1,
): Promise<string> {
  if (contentType === 'application/pdf') {
    return (await renderPdf(body, page)).toString('base64');
  }
  const expectedFormat = formats.get(contentType);
  if (!expectedFormat) {
    throw new InferenceTerminalError(
      415,
      'Send a JPEG, PNG, WebP, or PDF receipt.',
    );
  }
  const image = sharp(body, { limitInputPixels: maxImagePixels });
  try {
    const metadata = await image.metadata();
    if (metadata.format !== expectedFormat) {
      throw new InferenceTerminalError(
        422,
        'The file does not match its declared image type.',
      );
    }
    const jpeg = await image
      .autoOrient()
      .resize(maxEdge, maxEdge, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#fff' })
      .jpeg({ quality: 92 })
      .toBuffer();
    return jpeg.toString('base64');
  } catch (error) {
    if (error instanceof InferenceTerminalError) throw error;
    if (error instanceof Error && error.message.includes('pixel limit')) {
      throw new InferenceTerminalError(
        413,
        'The image exceeds the 32 megapixel limit.',
      );
    }
    throw new InferenceTerminalError(422, 'The image could not be decoded.');
  }
}
