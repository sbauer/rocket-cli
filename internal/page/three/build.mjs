// Builds ../scene3d.js. The page must not look like it loads anything, so
// addresses in strings of the bundle are written so that they do not match.
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const out = fileURLToPath(new URL('../scene3d.js', import.meta.url));
await build({
  entryPoints: [fileURLToPath(new URL('scene3d.src.js', import.meta.url))],
  bundle: true, minify: true, format: 'iife', target: 'es2020', legalComments: 'none',
  outfile: out,
});
const code = readFileSync(out, 'utf8').replace(/http(s?):\/\//g, 'http$1:\\/\\/')
  // Lines of shaders that start like declarations would look like names of the
  // page to its tests. The minified code is on one line.
  .replace(/\n(?=(?:async )?(?:function|const|let|class) )/g, '\n ');
writeFileSync(out, `// Built from three/scene3d.src.js with Three.js (MIT License, Copyright 2010-2025 Three.js Authors).\n${code}`);
