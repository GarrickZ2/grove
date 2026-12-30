import { PptxViewer, RECOMMENDED_ZIP_LIMITS } from '@aiden0z/pptx-renderer';
import { hostOfficeDocument } from './officeFrameHost';
import { plainSymbols } from './symbolFonts';

const MIB = 1024 * 1024;
const root = document.getElementById('document')!;

function replaceSymbols(slide: HTMLElement) {
  for (const element of slide.querySelectorAll<HTMLElement>('[style*="font-family"]')) {
    if (element.childElementCount) continue;
    const plain = plainSymbols(element.style.fontFamily, element.textContent ?? '');
    if (!plain) continue;
    element.textContent = plain;
    element.style.fontFamily = '';
  }
}

hostOfficeDocument(async (file) => {
  const viewer = await PptxViewer.open(file, root, {
    // Decks with a video in them pass the recommended limits easily.
    zipLimits: {
      ...RECOMMENDED_ZIP_LIMITS,
      maxEntryUncompressedBytes: 128 * MIB,
      maxMediaBytes: 384 * MIB,
      maxTotalUncompressedBytes: 512 * MIB,
    },
    externalMedia: 'block',
    pdfjs: false,
    lazyMedia: true,
    lazySlides: true,
    onSlideRendered: (_index, slide) => replaceSymbols(slide),
    listOptions: { windowed: true },
  });
  if (viewer.slideCount === 0) throw new Error('Presentation has no slides');
});
