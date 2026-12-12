import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  getMokuroBlockText, hasDialogue, matchesBubble, parseMokuroFileContent,
  parseMokuroPageAnalysisCacheContent, planMokuroDirectoryImport, MOKURO_ANALYSIS_CACHE_DIRNAME
} from '../src/lib/mokuro'

const dir = process.argv[2]
if (!dir) throw new Error('Usage: npm run check:mokuro -- <book directory>')
const plan = planMokuroDirectoryImport(readdirSync(dir).map(name => ({ name })))
const book = parseMokuroFileContent(readFileSync(join(dir, plan.mokuroFile.name), 'utf8'))
const cache = join(dir, MOKURO_ANALYSIS_CACHE_DIRNAME)
const stats = { pages: book.pages.length, checked: 0, rejected: 0, errors: 0, missing: 0 }
const valid = new Set<string>()
for (const name of readdirSync(cache).filter(name => /^page-\d+\.json$/.test(name))) {
  try {
    const { pageIndex, analyses, invalidCount } = parseMokuroPageAnalysisCacheContent(readFileSync(join(cache, name), 'utf8'))
    stats.checked += invalidCount
    stats.rejected += invalidCount
    if (invalidCount) console.warn(name, invalidCount, 'malformed entries')
    const page = book.pages[pageIndex]
    if (!page || pageIndex + 1 !== Number(name.slice(5, -5))) throw new Error('Wrong page')
    for (const [key, value] of Object.entries(analyses)) {
      const [, , p, b] = key.split(':')
      const block = page.blocks[Number(b)]
      stats.checked++
      if (Number(p) === pageIndex && block && matchesBubble(getMokuroBlockText(block), value)) {
        valid.add(p + ':' + b)
      } else {
        stats.rejected++
        console.warn(name, key, 'invalid or incomplete dialogue')
      }
    }
  } catch (error) {
    stats.errors++
    console.warn(name, error instanceof Error ? error.message : 'Read failure')
  }
}
book.pages.forEach((page, p) => page.blocks.forEach((block, b) => {
  if (hasDialogue(getMokuroBlockText(block)) && !valid.has(p + ':' + b)) stats.missing++
}))
console.log(stats)
if (stats.rejected || stats.errors || stats.missing) process.exitCode = 1
