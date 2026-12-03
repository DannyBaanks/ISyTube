// Estampa la identidad del build en public/ (build.json, build-info.js, sw.js, index.html).
// Uso: node scripts/stamp-build.mjs [--sha <sha>]
// En GitHub Actions toma GITHUB_SHA automáticamente.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const arg = (k) => {
  const i = process.argv.indexOf(k);
  return i > -1 ? process.argv[i + 1] : undefined;
};

const dir = 'public';
const rawSha = (arg('--sha') || process.env.GITHUB_SHA || 'dev0000').trim();
const sha = /^[0-9a-f]{7,40}$/i.test(rawSha) ? rawSha.toLowerCase() : 'dev0000';
const short = sha.slice(0, 7);
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const builtAt = new Date().toISOString();
const cache = `isytube-shell-${version}-${short}`;
const build = { version, sha, short, builtAt, cache };
const json = JSON.stringify(build, null, 2);

writeFileSync(join(dir, 'build.json'), json + '\n');
writeFileSync(
  join(dir, 'build-info.js'),
  `// @@BUILD_START@@\nexport const BUILD = ${JSON.stringify(build)};\n// @@BUILD_END@@\n`,
);

// Actualizar CACHE y lista SHELL en sw.js
const swPath = join(dir, 'sw.js');
let sw = readFileSync(swPath, 'utf8');
sw = sw.replace(/const CACHE = '[^']+';/, `const CACHE = '${cache}';`);
sw = sw.replace(/\.\/app\.css(?:\?v=[^']+)?/g, `./app.css?v=${short}`);
sw = sw.replace(/\.\/app\.js(?:\?v=[^']+)?/g, `./app.js?v=${short}`);
writeFileSync(swPath, sw);

// Actualizar ?v= en index.html
const htmlPath = join(dir, 'index.html');
let html = readFileSync(htmlPath, 'utf8');
html = html.replace(/\.\/app\.css(?:\?v=[^"]+)?/g, `./app.css?v=${short}`);
html = html.replace(/\.\/app\.js(?:\?v=[^"]+)?/g, `./app.js?v=${short}`);
writeFileSync(htmlPath, html);

console.log(`stamp-build: ${version} (${short}) -> ${cache}`);
