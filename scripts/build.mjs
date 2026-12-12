// Build de publicação: junta os módulos de js/ em um único arquivo (dist/js/app.js) para o servidor
// receber 1 requisição de JS em vez de ~120 (o WordPress devolvia 503 na rajada de módulos).
// O código-fonte continua em ES Modules puros, sem bundler no desenvolvimento.
// Uso: npm run build  ->  publicar o conteúdo de dist/
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

const hashOf = (content) => createHash('sha256').update(content).digest('hex').slice(0, 10);

await rm(dist, { recursive: true, force: true });
await mkdir(path.join(dist, 'js'), { recursive: true });

// Sem `splitting`, o import() dinâmico (DwsimImporter -> UndoController) entra no mesmo arquivo.
await build({
    entryPoints: [path.join(root, 'js', 'App.js')],
    outfile: path.join(dist, 'js', 'app.js'),
    bundle: true,
    format: 'esm',
    minify: true,
    sourcemap: true,
    target: ['es2020'],
    legalComments: 'none',
    logLevel: 'warning'
});

await cp(path.join(root, 'css'), path.join(dist, 'css'), { recursive: true });
await cp(path.join(root, 'assets'), path.join(dist, 'assets'), { recursive: true });

// Hash no query string: o navegador/cache do WordPress pega a versão nova a cada publicação.
const jsHash = hashOf(await readFile(path.join(dist, 'js', 'app.js')));
const cssHash = hashOf(await readFile(path.join(dist, 'css', 'style.css')));

const html = await readFile(path.join(root, 'index.html'), 'utf8');
const scriptTag = '<script type="module" src="js/App.js"></script>';
const cssTag = 'href="css/style.css"';
if (!html.includes(scriptTag) || !html.includes(cssTag)) {
    throw new Error('index.html mudou: atualize as tags procuradas em scripts/build.mjs.');
}
const builtHtml = html
    .replace(scriptTag, `<script type="module" src="js/app.js?v=${jsHash}"></script>`)
    .replace(cssTag, `href="css/style.css?v=${cssHash}"`);
await writeFile(path.join(dist, 'index.html'), builtHtml);

console.log(`dist/ pronto (js ${jsHash}, css ${cssHash})`);
