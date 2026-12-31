import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import pkg from './package.json';

/** Antepone a dist/sw.js la lista de archivos publicados (igual que OMNI ARENA). */
function offlineFiles(): Plugin {
  let out = '';
  return {
    name: 'directorio-offline-files',
    apply: 'build',
    configResolved: (config) => {
      out = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const files = readdirSync(out, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(out, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
        .filter((file) => file !== 'sw.js')
        .sort();
      const code = readFileSync(join(out, 'sw.js'), 'utf8');
      // Cambia con cualquier archivo o con el propio service worker: así el navegador nota la versión nueva.
      const hash = createHash('sha256').update(code);
      for (const file of files) hash.update(file).update(readFileSync(join(out, file)));
      const info = { version: hash.digest('hex').slice(0, 12), files: files.map((file) => `./${file}`) };
      writeFileSync(join(out, 'sw.js'), `self.DIR_BUILD = ${JSON.stringify(info)};\n${code}`);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [offlineFiles()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_DATE__: JSON.stringify(new Date().toLocaleDateString('sv')),
  },
});
