import { describe, expect, it } from 'vitest';
import { correctDocxModel, type DocxElement, type DocxModel } from './docxModel';
import { plainSymbols } from './symbolFonts';

const end = (type?: string): DocxElement => ({ type: 'paragraph', sectionProps: { type }, children: [] });
const breaks = (element: DocxElement) => element.children!.filter((run) => run.children?.[0].break === 'page').length;

describe('docx model corrections', () => {
  it('starts a section on a new page unless that section is continuous', () => {
    const [first, second, third] = [end(), end('continuous'), end('nextPage')];
    third.children = [{ type: 'run', children: [{ type: 'break', break: 'page' }] }];
    correctDocxModel({ documentPart: { body: { type: 'document', children: [first, second, third], props: {} } } });
    expect([first, second, third].map(breaks)).toEqual([0, 1, 1]);
  });

  it('carries headers and footers over to sections without their own', () => {
    const [first, second] = [end(), end()];
    const [a, b, even] = [{ id: 'a', type: 'default' }, { id: 'b', type: 'default' }, { id: 'e', type: 'even' }];
    first.sectionProps!.headerRefs = [a, even];
    second.sectionProps!.headerRefs = [b];
    const props: NonNullable<DocxElement['sectionProps']> = {};
    correctDocxModel({ documentPart: { body: { type: 'document', children: [first, second], props } } });
    expect(second.sectionProps!.headerRefs).toEqual([b, even]);
    expect(props).toEqual({ headerRefs: [b, even], footerRefs: [] });
  });

  it('writes symbol-font bullets as ordinary characters', () => {
    const symbol: DocxElement = { type: 'symbol', font: 'Wingdings', char: 0xf0fc };
    const model: DocxModel = {
      documentPart: { body: { type: 'document', children: [{ type: 'run', children: [symbol] }] } },
      numberingPart: { domNumberings: [
        { levelText: '\uf0b7', rStyle: { 'font-family': 'Symbol' } },
        { levelText: '%1.', rStyle: {} },
      ] },
    };
    correctDocxModel(model);
    expect(model.numberingPart!.domNumberings).toEqual([{ levelText: '•', rStyle: {} }, { levelText: '%1.', rStyle: {} }]);
    expect(symbol).toMatchObject({ char: '✓'.charCodeAt(0), font: 'inherit' });
  });

  it('leaves other fonts and unknown symbols alone', () => {
    expect(plainSymbols('"Wingdings", sans-serif', 'Ø')).toBe('➢');
    expect(plainSymbols('Arial', 'l')).toBeNull();
    expect(plainSymbols('Wingdings', 'l\u0001')).toBeNull();
    expect(plainSymbols(undefined, 'l')).toBeNull();
  });
});
