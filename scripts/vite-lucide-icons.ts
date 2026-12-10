import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import ts from 'typescript'
import type { Plugin } from 'vite'

const packageName = 'lucide-react'

function readIconEntries(root: string): Map<string, string> {
  const requireFromProject = createRequire(path.join(root, 'package.json'))
  const icons = new Map<string, string>()

  try {
    const manifestPath = requireFromProject.resolve(`${packageName}/package.json`)
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    // Only expand a side-effect-free barrel with publicly reachable subpaths.
    if (manifest.sideEffects !== false || manifest.exports || typeof manifest.module !== 'string') return icons

    const packageRoot = path.dirname(manifestPath)
    const entryPath = path.resolve(packageRoot, manifest.module)
    const entry = ts.createSourceFile(entryPath, readFileSync(entryPath, 'utf8'), ts.ScriptTarget.Latest)
    for (const statement of entry.statements) {
      if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier ||
          !ts.isStringLiteral(statement.moduleSpecifier) || !statement.exportClause ||
          !ts.isNamedExports(statement.exportClause)) continue

      const exportPath = statement.moduleSpecifier.text
      if (!/^\.\/icons\/[\w-]+\.m?js$/.test(exportPath)) continue

      const iconPath = path.resolve(path.dirname(entryPath), exportPath)
      const iconSpecifier = `${packageName}/${path.relative(packageRoot, iconPath).split(path.sep).join('/')}`
      for (const specifier of statement.exportClause.elements) {
        if (specifier.propertyName?.text === 'default') icons.set(specifier.name.text, iconSpecifier)
      }
    }
  } catch {
    // When the package format changes, keep using its normal entry point.
    return new Map()
  }

  return icons
}

export default function lucideBuildIcons(): Plugin {
  let sourceRoot = ''
  let icons = new Map<string, string>()

  return {
    name: 'lucide-build-icons',
    apply: 'build',
    enforce: 'pre',

    configResolved(config) {
      if (config.build.sourcemap) return
      sourceRoot = path.resolve(config.root, 'src')
      icons = readIconEntries(config.root)
    },

    transform(code, id) {
      if (icons.size === 0 || !/\.[jt]sx?$/.test(id) || !code.includes(packageName)) return null
      const relativePath = path.relative(sourceRoot, id)
      if (path.isAbsolute(relativePath) || relativePath === '..' || relativePath.startsWith(`..${path.sep}`)) return null

      const source = ts.createSourceFile(id, code, ts.ScriptTarget.Latest)
      const edits: { start: number; end: number; text: string }[] = []

      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
            statement.moduleSpecifier.text !== packageName || statement.attributes) continue

        const clause = statement.importClause
        if (!clause || clause.isTypeOnly || clause.name || !clause.namedBindings ||
            !ts.isNamedImports(clause.namedBindings)) continue

        const imports = clause.namedBindings.elements
        const values = imports.filter(item => !item.isTypeOnly)
        const types = imports.filter(item => item.isTypeOnly)
        const from = (item: ts.ImportSpecifier) => icons.get((item.propertyName ?? item.name).text)
        if (values.length === 0 || values.some(item => !from(item))) continue

        const lines = values.map(item => `import ${item.name.text} from ${JSON.stringify(from(item))};`)
        if (types.length > 0) {
          const names = types.map(item => item.propertyName ? `${item.propertyName.text} as ${item.name.text}` : item.name.text)
          lines.push(`import type { ${names.join(', ')} } from '${packageName}';`)
        }
        edits.push({ start: statement.getStart(source), end: statement.end, text: lines.join('\n') })
      }

      if (edits.length === 0) return null
      let transformed = code
      for (const { start, end, text } of edits.reverse()) {
        transformed = transformed.slice(0, start) + text + transformed.slice(end)
      }
      return { code: transformed, map: null }
    },
  }
}
