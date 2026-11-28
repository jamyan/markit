import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

export default defineConfig({
  plugins: [vue(), {
    name: 'mark-it-app-shell',
    apply: 'build',
    async writeBundle({ dir }) {
      if (!dir) throw new Error('Mark it requires a build output directory')
      const workerPath = join(dir, 'sw.js')
      const worker = await readFile(workerPath, 'utf8')
      const entries = await readdir(dir, { recursive: true, withFileTypes: true })
      const files = entries.filter(entry => entry.isFile())
        .map(entry => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'))
        .filter(path => path !== 'sw.js' && !path.endsWith('.map'))
        .sort()
      const revision = createHash('sha256').update(worker)
      for (const path of files) {
        const file = await readFile(join(dir, path))
        revision.update(JSON.stringify([path, file.length])).update(file)
      }
      await writeFile(workerPath, worker
        .replace('BUILD_REVISION', revision.digest('hex').slice(0, 24))
        .replace('/* BUILD_SHELL */ []', JSON.stringify(files.map(path => '/' + path.split('/').map(encodeURIComponent).join('/')))))
    },
  }],
  server: { proxy: { '/api': 'http://127.0.0.1:8000' } },
})
