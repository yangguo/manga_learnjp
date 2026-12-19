import { parseArgs } from 'node:util'
import { basename } from 'node:path'
import { upload } from './manga-drive'
import { loadEnvConfig } from '@next/env'
import { prepareVolume, withVolume } from './manga-source'
import { analyze, collect, pack } from './manga-analysis'

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      run: { type: 'boolean' },
      upload: { type: 'boolean' },
      'budget-cny': { type: 'string' },
      concurrency: { type: 'string', default: '2' }
    }
  })
  const run = !!values.run
  const concurrency = Number(values.concurrency)
  const budget = Number(values['budget-cny'] ?? 0)
  if (
    !positionals.length ||
    (values.upload && !run) ||
    !Number.isFinite(budget) ||
    budget < 0 ||
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 4
  ) {
    throw Error('Usage: npm run manga -- INPUT... [--run [--budget-cny N] [--concurrency 1-4] [--upload]]')
  }
  for (const input of positionals) {
    const volume = await prepareVolume(input)
    const { dir } = volume
    console.log({ input, dir, run, budget })
    await withVolume(volume, run, async (source) => {
      if (!source) return console.log('Requires Colab OCR')
      const state = await collect(source, dir)
      console.log({
        pages: source.book.pages.length,
        covered: Object.keys(state.notes).length,
        pending: state.jobs.length
      })
      if (!run) return
      if (state.jobs.length) {
        if (!budget) throw Error('Paid requests require --budget-cny N')
        loadEnvConfig(process.cwd())
        const env = process.env
        if (
          env.OPENAI_FORMAT_API_URL?.replace(/\/$/, '') !== 'https://api.deepseek.com' ||
          env.OPENAI_FORMAT_MODEL !== 'deepseek-flash' ||
          !env.OPENAI_FORMAT_API_KEY
        )
          throw Error('Check DeepSeek configuration')
        await analyze(state, dir, concurrency, budget, env.OPENAI_FORMAT_API_KEY)
      }
      const result = await pack(source, state.notes, dir)
      console.log(result)
      if (values.upload) {
        loadEnvConfig(process.cwd())
        const name =
          basename(volume.path).replace(/(\.mangajp)?\.(zip|pdf)$/i, '') +
          '-' +
          result.hash.slice(0, 12) +
          '.mangajp.zip'
        console.log(await upload(result.file, result.hash, name, process.env.GOOGLE_DRIVE_ACCESS_TOKEN ?? ''))
      }
    })
  }
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Pipeline failed')
  process.exitCode = 1
})
