// Month and day names are Indonesian: without a locale date-fns writes them in English.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('..', import.meta.url))

const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter(file => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))

/** Every date-fns `format(` call with month or day names in its pattern, and whether it passes a locale. */
function namedDates(file: string) {
  const text = readFileSync(join(SRC, file), 'utf8')
  // Parsing is the slow part: only a file that could hold such a call is parsed.
  if (!text.includes('date-fns') || !/MMM|EEE/.test(text)) return []
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const formats = new Set<string>()
  const found: Array<{ at: string; hasLocale: boolean }> = []
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && (node.moduleSpecifier as ts.StringLiteral).text === 'date-fns') {
      const named = node.importClause?.namedBindings
      if (named && ts.isNamedImports(named)) {
        for (const el of named.elements) if ((el.propertyName ?? el.name).text === 'format') formats.add(el.name.text)
      }
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && formats.has(node.expression.text)) {
      const [, pattern, options] = node.arguments
      if (pattern && /['"`][^'"`]*(MMM|EEE)/.test(pattern.getText(source))) {
        found.push({
          at: `${file.replaceAll('\\', '/')}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`,
          hasLocale: !!options && ts.isObjectLiteralExpression(options) &&
            options.properties.some(p => p.name?.getText(source) === 'locale'),
        })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

describe('dates with month or day names', () => {
  it('pass a locale', () => {
    const calls = sources.flatMap(namedDates)
    expect(calls.length).toBeGreaterThan(20)
    expect(calls.filter(c => !c.hasLocale).map(c => c.at)).toEqual([])
  }, 30_000)
})
