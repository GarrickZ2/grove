import { parseAsync, renderDocument, type Options } from 'docx-preview';
import { correctDocxModel } from './docxModel';
import { hostOfficeDocument } from './officeFrameHost';

const PAGE_MARGIN = 16;
const root = document.getElementById('document')!;

/** Pages keep the paper's width, so a narrow panel shrinks them to fit. */
function fitPages() {
  root.style.zoom = '1';
  const widest = Math.max(0, ...[...root.querySelectorAll<HTMLElement>('section.docx')].map((page) => page.offsetWidth));
  if (widest) root.style.zoom = String(Math.min(1, (document.documentElement.clientWidth - PAGE_MARGIN * 2) / widest));
}

// The frame has no address of its own: a link to a place in the document is
// scrolled to here, and any other opens outside when it is an ordinary one.
document.addEventListener('click', (event) => {
  const link = event.target instanceof Element ? event.target.closest('a') : null;
  if (!link) return;
  const href = link.getAttribute('href') ?? '';
  if (href.startsWith('#')) {
    event.preventDefault();
    document.getElementById(href.slice(1))?.scrollIntoView();
  } else if (!/^(https?|mailto):/i.test(href)) {
    event.preventDefault();
  }
});

const OPTIONS: Partial<Options> = {
  className: 'docx',
  ignoreLastRenderedPageBreak: false,
  renderAltChunks: false,
  useBase64URL: true,
};

hostOfficeDocument(async (file) => {
  const model = await parseAsync(file, OPTIONS);
  correctDocxModel(model);
  root.replaceChildren(...await renderDocument(model, OPTIONS));
  fitPages();
  window.addEventListener('resize', fitPages);
});
