import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// Every window of the tablet goes through Sheet, which holds the focus, takes Escape and announces the window.
const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const files = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .map((f) => f.replaceAll('\\', '/'))
  .filter((f) => /\.tsx$/.test(f) && !/\.test\.tsx$/.test(f))

interface Tag { where: string; attrs: Map<string, string> }

function sheetTags(file: string): Tag[] {
  const source = ts.createSourceFile(file, readFileSync(join(src, file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const out: Tag[] = []
  const visit = (node: ts.Node): void => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(source) === 'Sheet') {
      const attrs = new Map<string, string>()
      for (const a of node.attributes.properties) {
        if (ts.isJsxAttribute(a)) attrs.set(a.name.getText(source), a.initializer?.getText(source) ?? '')
      }
      out.push({ where: `${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`, attrs })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return out
}

const tags = files.flatMap(sheetTags)

describe('use of Sheet', () => {
  it('finds the windows', () => {
    expect(tags.length).toBeGreaterThan(20)
  })

  it('gives every window a name', () => {
    const nameless = tags.filter(({ attrs }) => !attrs.has('ariaLabel') && (!attrs.has('title') || /\bundefined\b/.test(attrs.get('title')!)))
    expect(nameless.map((t) => t.where)).toEqual([])
  })

  it('lets Escape close every window', () => {
    expect(tags.filter(({ attrs }) => !attrs.has('onClose') && !attrs.has('onEscape')).map((t) => t.where)).toEqual([])
  })

  it('leaves no overlay made by hand', () => {
    const allowed: Record<string, number> = {
      'components/ui/Sheet.tsx': 3,
      'cashier/ShiftBar.tsx': 1, // the click-away of the small shift popover
      'cashier/ShiftRecapPanel.tsx': 1, // the shift detail on a narrow screen
      'cashier/BundleSlotPicker.tsx': 1, // never shown: the Promo sheet always renders it inline
      'cashier/BxgyRewardModal.tsx': 1, // the same
    }
    const found = Object.fromEntries(
      files.map((f) => [f, readFileSync(join(src, f), 'utf8').match(/fixed inset-0/g)?.length ?? 0] as const).filter(([, n]) => n > 0),
    )
    expect(found).toEqual(allowed)
  })
})
