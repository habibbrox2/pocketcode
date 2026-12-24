// Regression checks for accessible names on icon-only controls and text inputs.
// Uses the TypeScript JSX AST so arrow-function `>` characters cannot truncate tags.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const componentsDir = join(process.cwd(), 'src', 'components');
const sources = readdirSync(componentsDir)
  .filter((name) => name.endsWith('.tsx'))
  .map((name) => ({
    name,
    code: readFileSync(join(componentsDir, name), 'utf8'),
  }));

type JsxElement = ts.JsxSelfClosingElement | ts.JsxOpeningElement;

function hasTagName(node: ts.JsxNode): node is ts.JsxElement | ts.JsxSelfClosingElement {
  return (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) && Boolean(node.tagName);
}

function eachElement(code: string, visit: (node: ts.JsxNode) => void): void {
  const file = ts.createSourceFile('component.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const walk = (node: ts.Node): void => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) visit(node);
    ts.forEachChild(node, walk);
  };
  walk(file);
}

function attr(element: JsxElement, name: string): ts.JsxAttribute | undefined {
  const found = element.attributes.properties.find(
    (prop): prop is ts.JsxAttribute => ts.isJsxAttribute(prop) && prop.name.getText() === name,
  );
  return found;
}

function hasAccessibleNameAttr(element: JsxElement): boolean {
  return Boolean(attr(element, 'aria-label') || attr(element, 'aria-labelledby'));
}

function location(code: string, node: ts.Node): string {
  const start = node.getStart();
  if (start == null || typeof start !== 'number') return "0";
  try {
    const { line } = ts.getLineAndCharacterOfPosition(code, start);
    return line != null ? `${line + 1}` : "0";
  } catch {
    return "0";
  }
}

// Static text nodes or expressions containing string literals (e.g. ternary icon labels).
function hasVisibleText(children: ts.NodeArray<ts.JsxChild>, code: string): boolean {
  return children.some((child) => {
    if (ts.isJsxText(child)) return child.getText().replace(/\s+/g, '').length > 0;
    if (ts.isJsxExpression(child) && child.expression) {
      if (ts.isStringLiteral(child.expression) || ts.isNoSubstitutionTemplateLiteral(child.expression)) {
        return child.expression.text.trim().length > 0;
      }
      if (ts.isConditionalExpression(child.expression)) {
        const whenTrue = child.expression.whenTrue;
        const whenFalse = child.expression.whenFalse;
        const literal = (expr: ts.Expression): string =>
          ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr) ? expr.text.trim() : '';
        return Boolean(literal(whenTrue) || literal(whenFalse));
      }
    }
    return false;
  });
}

function collectIds(code: string): Map<string, string> {
  const ids = new Map<string, string>();
  eachElement(code, (node) => {
    if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
    const id = attr(node, 'id');
    if (id?.initializer && ts.isStringLiteral(id.initializer)) ids.set(id.initializer.text, location(code, node));
  });
  return ids;
}

describe('accessible names in components', () => {
  it('gives every icon-only button an aria-label or aria-labelledby', () => {
    const unnamed: string[] = [];
    for (const { name, code } of sources) {
      eachElement(code, (node) => {
        if (!hasTagName(node)) return;
        const tag = node.tagName.getText();
        if (tag !== 'button') return;
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        if (hasAccessibleNameAttr(opening)) return;
        if (ts.isJsxElement(node) && hasVisibleText(node.children, code)) return;
        // JSX elements with only icon components (and no text) have no accessible name.
        const iconOnly = ts.isJsxSelfClosingElement(node)
          ? /^[A-Z]/.test(tag)
          : node.children.length > 0 && node.children.every(
              (child) => (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) &&
                /^[A-Z]/.test(child.tagName.getText()),
            );
        if (iconOnly) unnamed.push(`${name}:${location(code, node)} <${tag}>`);
      });
    }
    expect(unnamed).toEqual([]);
  });

  it('gives every placeholder-only input or textarea an accessible name', () => {
    const unnamed: string[] = [];
    for (const { name, code } of sources) {
      const ids = collectIds(code);
      eachElement(code, (node) => {
        if (!hasTagName(node)) return;
        const tag = node.tagName.getText();
        if (tag !== 'input' && tag !== 'textarea') return;
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        if (!attr(opening, 'placeholder')) return;
        if (hasAccessibleNameAttr(opening)) return;
        // Resolve aria-labelledby references to existing ids.
        const labelledBy = attr(opening, 'aria-labelledby');
        if (labelledBy?.initializer && ts.isStringLiteral(labelledBy.initializer)) {
          const targets = labelledBy.initializer.text.split(/\s+/).filter(Boolean);
          if (targets.length > 0 && targets.every((target) => ids.has(target))) return;
        }
        // Resolve <label htmlFor="id"> or wrapping <label> ancestors.
        const idAttr = attr(opening, 'id');
        const idValue = idAttr?.initializer && ts.isStringLiteral(idAttr.initializer) ? idAttr.initializer.text : null;
        let ancestor = node.parent;
        while (ancestor) {
          if (ts.isJsxElement(ancestor)) {
            const parentTag = ancestor.openingElement.tagName.getText();
            if (parentTag === 'label') return;
            const parentFor = attr(ancestor.openingElement, 'htmlFor');
            if (idValue && parentFor?.initializer && ts.isStringLiteral(parentFor.initializer) &&
                parentFor.initializer.text === idValue) return;
          }
          ancestor = ancestor.parent;
        }
        // Check for a separate <label htmlFor={id}> anywhere in the same file.
        if (idValue) {
          let hasMatchingLabel = false;
          eachElement(code, (candidate) => {
            if (ts.isJsxOpeningElement(candidate) && candidate.tagName.getText() === 'label') {
              const htmlFor = attr(candidate, 'htmlFor');
              if (htmlFor?.initializer && ts.isStringLiteral(htmlFor.initializer) && htmlFor.initializer.text === idValue) {
                hasMatchingLabel = true;
              }
            }
          });
          if (hasMatchingLabel) return;
        }
        unnamed.push(`${name}:${location(code, node)} <${tag}>`);
      });
    }
    expect(unnamed).toEqual([]);
  });
});