#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const sourceWebDir = path.join(rootDir, 'packages', 'web-ide');
const outputWebDir = path.join(distDir, 'web');
const outputAssetsDir = path.join(outputWebDir, 'assets');
const sourceWebAssetsDir = path.join(sourceWebDir, 'assets');
// Шрифты — один набор на весь сайт (packages/fonts → docs/fonts; стилевая база 1.6.4).
const sourceFontsDir = path.join(rootDir, 'packages', 'fonts');
const outputFontsDir = path.join(outputWebDir, 'fonts');
const monacoSourceDir = path.join(rootDir, 'node_modules', 'monaco-editor', 'min', 'vs');
const monacoOutputDir = path.join(outputWebDir, 'monaco', 'vs');
const rendererSourceDir = path.join(rootDir, 'packages', 'gui-renderer');
const rendererOutputDir = path.join(outputWebDir, 'gui-renderer');
const papaParseSource = path.join(rootDir, 'node_modules', 'papaparse', 'papaparse.min.js');
const markedSource = path.join(rootDir, 'node_modules', 'marked', 'lib', 'marked.umd.js');
const domPurifySource = path.join(rootDir, 'node_modules', 'dompurify', 'dist', 'purify.min.js');
const vendorOutputDir = path.join(outputWebDir, 'vendor');
const browserEntry = path.join(distDir, 'src', 'browser.js');
const sqlJsWasmSource = path.join(rootDir, 'node_modules', 'sql.js', 'dist', 'sql-wasm-browser.wasm');
// Шрифт холста рендерера и его лицензии — из единой папки шрифтов (см. copyRendererFonts).
const RENDERER_FONT_FILES = ['SourceCodePro-Regular.woff2', 'SourceCodePro-LICENSE.txt', 'SourceCodePro-COPYRIGHT.txt'];
// Хост кадра-рендерера на сайте: сообщения рендерера (rendererReady, guiEvent, …)
// уходят родительской странице как { type: 'idylliumGuiEvent', message }.
const SITE_GUI_HOST_BOOTSTRAP = "window.IdylliumGuiHost = { postMessage: function(message) { var target = window.location.origin && window.location.origin !== 'null' ? window.location.origin : '*'; parent.postMessage({ type: 'idylliumGuiEvent', message: message }, target); } };";

if (!fs.existsSync(browserEntry)) {
  console.error('Browser entry was not found. Run npm run build first.');
  process.exit(1);
}

fs.rmSync(outputWebDir, { recursive: true, force: true });
fs.mkdirSync(outputAssetsDir, { recursive: true });

for (const item of ['app.css', 'monaco-fixes.css', 'sw-preview.js']) {
  fs.copyFileSync(path.join(sourceWebDir, item), path.join(outputWebDir, item));
}
// Шапка IDE — из единого источника (tools/site-nav.ts → dist/tools после tsc):
// лого, версия, бейдж и три общих дропдауна подставляются на место маркеров.
const siteNav = require(path.join(rootDir, 'dist', 'tools', 'site-nav.js'));
const rootPackageVersion = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version;
fs.writeFileSync(
  path.join(outputWebDir, 'index.html'),
  siteNav.injectSiteTopbar(fs.readFileSync(path.join(sourceWebDir, 'index.html'), 'utf8'), 'ide', { prefix: '', version: rootPackageVersion, host: 'ide' }),
  'utf8',
);
// app.js не копируется, а собирается esbuild'ом из ES-модулей
// packages/web-ide/src/ (наивный линкер ушёл на пенсию 2026-08-29,
// когда ядро переехало на esbuild). Артефакт — прежний одиночный
// classic-скрипт: file:// и index.html не меняются.
fs.writeFileSync(path.join(outputWebDir, 'app.js'), bundleWebIdeApp(path.join(sourceWebDir, 'src', 'main.js')), 'utf8');
// Версия берётся из корневого package.json (единственный источник) и
// подставляется в шапку IDE скриптом version.js через version.json.
fs.copyFileSync(path.join(rootDir, 'packages', 'docs', 'version.js'), path.join(outputWebDir, 'version.js'));
fs.writeFileSync(path.join(outputWebDir, 'version.json'), `${JSON.stringify({ version: rootPackageVersion }, null, 2)}\n`);
if (fs.existsSync(sourceFontsDir)) {
  fs.cpSync(sourceFontsDir, outputFontsDir, { recursive: true });
}
if (fs.existsSync(sourceWebAssetsDir)) {
  fs.cpSync(sourceWebAssetsDir, outputAssetsDir, { recursive: true });
}
if (!fs.existsSync(monacoSourceDir)) {
  console.error('Monaco editor was not found. Run npm install first.');
  process.exit(1);
}
fs.cpSync(monacoSourceDir, monacoOutputDir, { recursive: true });

fs.cpSync(rendererSourceDir, rendererOutputDir, { recursive: true });
copyRendererFonts(sourceFontsDir, rendererOutputDir);
if (!fs.existsSync(papaParseSource)) {
  console.error('Papa Parse was not found. Run npm install first.');
  process.exit(1);
}
if (!fs.existsSync(markedSource) || !fs.existsSync(domPurifySource)) {
  console.error('Markdown preview dependencies were not found. Run npm install first.');
  process.exit(1);
}
fs.mkdirSync(vendorOutputDir, { recursive: true });
fs.copyFileSync(papaParseSource, path.join(vendorOutputDir, 'papaparse.min.js'));
fs.copyFileSync(markedSource, path.join(vendorOutputDir, 'marked.umd.js'));
fs.copyFileSync(domPurifySource, path.join(vendorOutputDir, 'purify.min.js'));
// QR для «Поделиться» (1.6.1): кодер и декодер лежат рядом и грузятся лениво —
// только когда человек нажал «Показать QR» или «Открыть проект из QR-картинки».
for (const [name, source] of [
  ['qrcode.js', path.join(rootDir, 'node_modules', 'qrcode-generator', 'dist', 'qrcode.js')],
  ['jsQR.js', path.join(rootDir, 'node_modules', 'jsqr', 'dist', 'jsQR.js')],
]) {
  if (!fs.existsSync(source)) {
    console.error(`QR dependency was not found: ${name}. Run npm install first.`);
    process.exit(1);
  }
  fs.copyFileSync(source, path.join(vendorOutputDir, name));
}
// jsQR — Apache-2.0: копия лицензии едет рядом с файлом (у qrcode-generator MIT-шапка внутри самого файла).
fs.copyFileSync(path.join(rootDir, 'node_modules', 'jsqr', 'LICENSE'), path.join(vendorOutputDir, 'jsQR-LICENSE.txt'));
if (!fs.existsSync(sqlJsWasmSource)) {
  console.error('sql.js WASM was not found. Run npm install first.');
  process.exit(1);
}
fs.copyFileSync(sqlJsWasmSource, path.join(outputAssetsDir, 'sql-wasm-browser.wasm'));
fs.writeFileSync(path.join(outputWebDir, 'gui-preview.html'), guiPreviewHtml(), 'utf8');
fs.writeFileSync(path.join(outputWebDir, 'gui-demo.html'), guiDemoHtml(), 'utf8');
const bundledCore = browserBundle(browserEntry);
validateBrowserBundle(bundledCore)
  .then(() => {
    fs.writeFileSync(path.join(outputAssetsDir, 'idyllium-web-core.js'), bundledCore, 'utf8');
    console.log(`Idyllium Web IDE built at ${path.relative(rootDir, outputWebDir)}`);
  })
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });

// Ядро для браузера собирает esbuild (замена самодельного бандлера,
// 2026-08-29): вход — тот же скомпилированный tsc dist/src/browser.js,
// выход — прежний одиночный classic-скрипт с глобалом Idyllium.
// Node-встроенные модули подменяются стабами из tools/browser-stubs/
// (перенос прежних заглушек), fontkit берётся браузерной сборкой через
// его собственное поле "browser". Без минификации (вердикт владельца):
// docs/ в git, диффы должны оставаться читаемыми; charset=utf8 — русские
// тексты ошибок хранятся буквами, не эскейпами.
function bundleWebIdeApp(entryFile) {
  const esbuild = require('esbuild');
  const result = esbuild.buildSync({
    entryPoints: [entryFile],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    charset: 'utf8',
    banner: { js: '/* Собран tools/build-web-ide.js (esbuild) из packages/web-ide/src/ — править источники, не этот файл. */' },
    logLevel: 'warning',
  });
  if (result.errors.length > 0) {
    throw new Error(`esbuild failed on app.js: ${result.errors.map((error) => error.text).join('; ')}`);
  }
  return result.outputFiles[0].text;
}

function browserBundle(entryFile) {
  const esbuild = require('esbuild');
  const result = esbuild.buildSync({
    entryPoints: [entryFile],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'Idyllium',
    platform: 'browser',
    target: 'es2022',
    charset: 'utf8',
    // На странице Web IDE живёт AMD-загрузчик Monaco с глобальным `define`. UMD-библиотека,
    // которая первым делом спрашивает `define.amd` (qrcode-generator), зарегистрировалась бы
    // у него и НИЧЕГО не отдала бы ядру. Внутри бандла AMD нет — говорим это прямо.
    define: { 'define.amd': 'undefined' },
    alias: {
      buffer: path.join(__dirname, 'browser-stubs', 'buffer.js'),
      fs: path.join(__dirname, 'browser-stubs', 'fs.js'),
      path: path.join(__dirname, 'browser-stubs', 'path.js'),
    },
    banner: {
      js: [
        '/* Generated by tools/build-web-ide.js (esbuild) */',
        // Стаб process — как в прежнем бандлере: пути ядра считаются от
        // виртуального корня проекта.
        'if (typeof globalThis.process === "undefined") { globalThis.process = { cwd: function () { return "/workspace"; } }; }',
      ].join('\n'),
    },
    logLevel: 'warning',
  });
  if (result.errors.length > 0) {
    throw new Error(`esbuild failed: ${result.errors.map((error) => error.text).join('; ')}`);
  }
  return result.outputFiles[0].text;
}

async function validateBrowserBundle(source) {
  const amdDefine = function define() {};
  amdDefine.amd = {};
  const context = {
    ArrayBuffer,
    DataView,
    TextDecoder,
    TextEncoder,
    Uint8Array,
    URL,
    clearTimeout,
    console,
    define: amdDefine,
    setTimeout,
  };
  context.window = context;
  context.globalThis = context;
  vm.runInNewContext(source, context, {
    filename: 'idyllium-web-core.js',
    timeout: 10000,
  });
  if (!context.Idyllium || typeof context.Idyllium.prepareIdylliumBrowserProgram !== 'function') {
    throw new Error('Generated browser core did not expose prepareIdylliumBrowserProgram');
  }

  // Сквозная проба: собранное ядро обязано скомпилировать и ВЫПОЛНИТЬ
  // программу — сборщик, потерявший модуль рантайма, падает здесь, а не
  // у первого ученика (страж введён при переезде на esbuild, 2026-08-29).
  const clickWav = fs.readFileSync(path.join(rootDir, 'packages', 'docs', 'book-assets', 'click.wav'));
  const prepared = await context.Idyllium.prepareIdylliumBrowserProgram({
    entryFile: '/workspace/main.idyl',
    files: {
      '/workspace/main.idyl': `use console;
use audio;

main() {
    audio.Sound click;
    click.load_from_file("click.wav");
    click.play();
    console.writeln("сборка жива: ", 2 + 2);
}`,
      '/workspace/click.wav': { bytes: new Uint8Array(clickWav) },
    },
  });
  if (!prepared.compilation.success) {
    throw new Error(`bundle smoke program does not compile: ${prepared.compilation.diagnosticsText}`);
  }
  await prepared.run();
  const output = prepared.runtime && typeof prepared.runtime.getOutput === 'function'
    ? prepared.runtime.getOutput()
    : null;
  if (output !== 'сборка жива: 4\n') {
    throw new Error(`bundle smoke program output mismatch: ${JSON.stringify(output)}`);
  }
  // У учебного PCM WAV длительность равна размеру данных, делённому на байты в секунду.
  const expectedDuration = clickWav.readUInt32LE(40) / clickWav.readUInt32LE(28);
  const [sound] = prepared.runtime.getAudio();
  if (sound?.properties.duration !== expectedDuration || sound.commands[0]?.action !== 'play') {
    throw new Error('Browser audio did not load and play the lesson WAV with its expected duration');
  }
}

// Шрифт холста по умолчанию (IdylliumCanvasDefault в renderer.css) — из единой папки шрифтов сайта:
// у рендерера своей копии нет (стилевая база, этап 6), файл кладётся рядом с ним сборкой вместе с лицензией.
function copyRendererFonts(fontsDir, rendererDir) {
  const target = path.join(rendererDir, 'fonts');
  fs.mkdirSync(target, { recursive: true });
  for (const name of RENDERER_FONT_FILES) {
    const source = path.join(fontsDir, name);
    if (!fs.existsSync(source)) {
      console.error(`Renderer font file was not found: ${source}`);
      process.exit(1);
    }
    fs.copyFileSync(source, path.join(target, name));
  }
}

function guiPreviewHtml() {
  const guiRenderer = require(path.join(rendererSourceDir, 'index.js'));
  return guiRenderer.renderGuiWebviewHtml({
    cssUri: 'gui-renderer/renderer.css',
    iconsUri: 'gui-renderer/icons.js',
    hostBootstrap: SITE_GUI_HOST_BOOTSTRAP,
    nonce: 'idyllium-web',
    scriptUri: 'gui-renderer/renderer.js',
    state: { windows: [], canvases: [], modals: [], output: '' },
  });
}

// Кадр демонстраций учебника (стилевая база 1.6.4, этап 5): тот же рендерер без
// строки-тулбара, перетаскивания и крестиков; снимок программы урока присылает
// страница учебника (app.js, элемент <idyl-gui-demo>) сообщением snapshot.
function guiDemoHtml() {
  const guiRenderer = require(path.join(rendererSourceDir, 'index.js'));
  return guiRenderer.renderGuiWebviewHtml({
    cssUri: 'gui-renderer/renderer.css',
    demo: true,
    iconsUri: 'gui-renderer/icons.js',
    hostBootstrap: SITE_GUI_HOST_BOOTSTRAP,
    nonce: 'idyllium-web',
    scriptUri: 'gui-renderer/renderer.js',
    state: { windows: [], canvases: [], modals: [], output: '' },
  });
}
