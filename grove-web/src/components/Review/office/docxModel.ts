import { plainSymbols } from './symbolFonts';

interface HeaderRef { id: string; type: string }
interface SectionProps { type?: string; headerRefs?: HeaderRef[]; footerRefs?: HeaderRef[] }

/** The parts of docx-preview's parsed document corrected before it is rendered. */
export interface DocxElement {
  type: string;
  children?: DocxElement[];
  break?: string;
  sectionProps?: SectionProps;
  font?: string;
  char?: number;
}
export interface DocxModel {
  documentPart: { body: DocxElement & { props?: SectionProps } };
  numberingPart?: { domNumberings: { levelText?: string; rStyle?: Record<string, string> }[] };
}

const hasPageBreak = (element: DocxElement): boolean =>
  element.break === 'page' || !!element.children?.some(hasPageBreak);

/**
 * docx-preview starts a new page for a section one section too late, or not at
 * all. A page break at the end of the section before puts it where Word does.
 */
function breakPagesBetweenSections({ body }: DocxModel['documentPart']) {
  const ends = (body.children ?? []).filter((element) => element.sectionProps);
  ends.forEach((end, index) => {
    // How a section starts is said by the section itself, not the one before.
    const next = ends[index + 1]?.sectionProps ?? body.props;
    if (next?.type === 'continuous' || hasPageBreak(end)) return;
    end.children = [...(end.children ?? []), { type: 'run', children: [{ type: 'break', break: 'page' }] }];
  });
}

/** A section that names no header or footer of a kind has the one before it. */
function inheritHeaders({ body }: DocxModel['documentPart']) {
  const sections = [...(body.children ?? []).map((element) => element.sectionProps), body.props].filter((props) => !!props);
  for (const key of ['headerRefs', 'footerRefs'] as const) {
    let before: HeaderRef[] = [];
    for (const section of sections) {
      const own = section[key] ?? [];
      before = [...own, ...before.filter((ref) => !own.some(({ type }) => type === ref.type))];
      section[key] = before;
    }
  }
}

function replaceSymbols(element: DocxElement) {
  if (element.type === 'symbol' && element.char !== undefined) {
    const plain = plainSymbols(element.font, String.fromCharCode(element.char));
    if (plain) {
      element.char = plain.charCodeAt(0);
      element.font = 'inherit';
    }
  }
  element.children?.forEach(replaceSymbols);
}

export function correctDocxModel(model: DocxModel) {
  breakPagesBetweenSections(model.documentPart);
  inheritHeaders(model.documentPart);
  replaceSymbols(model.documentPart.body);
  for (const level of model.numberingPart?.domNumberings ?? []) {
    const plain = plainSymbols(level.rStyle?.['font-family'], level.levelText ?? '');
    if (!plain) continue;
    level.levelText = plain;
    delete level.rStyle!['font-family'];
  }
}
