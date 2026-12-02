// Builds the Windows desktop installer: `npm run desktop:build` (web build first, then this script).
//
// It stages a self-contained app folder in build/desktop/app — the Electron entry, the API server bundled
// into one file, the built client (dist/), resources/, skill/, the editable-PPTX pipeline and a private
// Python with every package the server's scripts import — and has electron-builder package that folder.
// The staged package.json has no dependencies, so none of the repo's node_modules are shipped; the Node
// scripts the server spawns are bundled with esbuild instead.
// Output: build/desktop/out/CanvasAnvil-Setup.exe -- no version in the name, so the download links can point at
// releases/latest/download/CanvasAnvil-Setup.exe and always fetch the newest installer.
//
// The Python is the official embeddable build from python.org plus wheels installed by this computer's
// Python (`PYTHON`, else `python` on PATH: any 3.x with pip). It is cached in build/desktop-cache, keyed by
// the version and the requirements files, so only the first build downloads it.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";
import builder from "electron-builder";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "build", "desktop");
const stage = path.join(out, "app");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const electronVersion = JSON.parse(readFileSync(path.join(root, "node_modules", "electron", "package.json"), "utf8")).version;

const PYTHON_VERSION = "3.12.10";
const PYTHON_TAG = "312";
const REQUIREMENTS = ["server/recognizer/requirements.txt", "scripts/slide-agent/requirements.txt"].map((file) => path.join(root, file));

if (!existsSync(path.join(root, "dist", "index.html"))) {
  console.error('dist/ is missing: run "npm run build" first (npm run desktop:build does both).');
  process.exit(1);
}

/** The embeddable Python with the server's packages, built once per version + requirements. */
async function preparePython() {
  const key = createHash("sha1").update(PYTHON_VERSION).update(REQUIREMENTS.map((file) => readFileSync(file, "utf8")).join("\n")).digest("hex").slice(0, 10);
  const cacheRoot = path.join(root, "build", "desktop-cache");
  const dir = path.join(cacheRoot, `python-${PYTHON_VERSION}-${key}`);
  if (existsSync(path.join(dir, ".complete"))) return dir;

  // Built in place; .complete is written last, so a half-finished folder is rebuilt next time. (No rename at
  // the end: antivirus scanning the fresh files makes renaming the folder fail with EPERM.)
  const work = dir;
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const url = `https://www.python.org/ftp/python/${PYTHON_VERSION}/python-${PYTHON_VERSION}-embed-amd64.zip`;
  console.log(`Downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const zip = path.join(cacheRoot, `python-${PYTHON_VERSION}-embed-amd64.zip`);
  writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
  // Windows' own bsdtar reads zips; Git's GNU tar (often first on PATH) reads "D:" as a remote host.
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
  execFileSync(tar, ["-xf", zip, "-C", work], { stdio: "inherit" });
  rmSync(zip, { force: true });

  // The ._pth file makes the interpreter isolated (no PYTHONPATH, no user site-packages): only its own zip,
  // its folder and the bundled site-packages are on sys.path.
  const site = path.join(work, "Lib", "site-packages");
  mkdirSync(site, { recursive: true });
  writeFileSync(path.join(work, `python${PYTHON_TAG}._pth`), `python${PYTHON_TAG}.zip\n.\nLib\\site-packages\nimport site\n`);

  const hostPython = process.env.PYTHON || "python";
  console.log(`Installing wheels with ${hostPython} -m pip`);
  execFileSync(hostPython, [
    "-m", "pip", "install", "--disable-pip-version-check", "--no-warn-script-location",
    "--target", site, "--platform", "win_amd64", "--python-version", PYTHON_VERSION.split(".").slice(0, 2).join("."),
    "--implementation", "cp", "--only-binary=:all:",
    ...REQUIREMENTS.flatMap((file) => ["-r", file]),
  ], { stdio: "inherit" });

  // Check every import the scripts need, and fetch the OCR models RapidOCR otherwise downloads on first use.
  const python = path.join(work, "python.exe");
  execFileSync(python, ["-c", "import numpy, cv2, PIL, fitz, ezdxf, pypdf, pptx, onnxruntime\nfrom rapidocr import RapidOCR\nRapidOCR()\nprint('bundled python ok')"], { stdio: "inherit" });

  writeFileSync(path.join(work, ".complete"), new Date().toISOString());
  for (const old of readdirSync(cacheRoot)) {
    if (old.startsWith("python-") && old !== path.basename(dir)) rmSync(path.join(cacheRoot, old), { recursive: true, force: true });
  }
  return dir;
}

const pythonDir = await preparePython();

rmSync(out, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

// Bundled CommonJS dependencies still call require() for Node built-ins, which an ES module lacks, hence the banner.
const nodeBundle = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  logLevel: "warning",
  banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
};

// The API server as one ES module.
await esbuild({ ...nodeBundle, entryPoints: [path.join(root, "server", "index.ts")], outfile: path.join(stage, "server.mjs") });

// The editable PPTX pipeline (scripts/slide-agent), which the server otherwise runs through tsx: one module
// beside its Python scripts and references, where server/routes/editable-export.ts looks for it.
const slideAgent = path.join(root, "scripts", "slide-agent");
const slideStage = path.join(stage, "scripts", "slide-agent");
await esbuild({ ...nodeBundle, entryPoints: [path.join(slideAgent, "pipeline.ts")], outfile: path.join(slideStage, "pipeline.mjs") });
for (const file of readdirSync(slideAgent)) if (file.endsWith(".py")) cpSync(path.join(slideAgent, file), path.join(slideStage, file));
cpSync(path.join(slideAgent, "tools"), path.join(slideStage, "tools"), { recursive: true, filter: (src) => !src.includes("__pycache__") });

// Left out to keep the installer small: packages' own test suites, bytecode caches, and OpenCV's FFmpeg
// (27 MB, for reading video; the scripts only read images).
cpSync(pythonDir, path.join(stage, "python"), {
  recursive: true,
  filter: (src) => {
    const name = path.basename(src);
    if (name === ".complete" || name === "tests" || name === "__pycache__") return false;
    return !/^opencv_videoio_ffmpeg.*\.dll$/i.test(name);
  },
});
// A ._pth file also stops Python putting the script's folder first on sys.path, and the designer's and
// pipeline's scripts import their neighbours (analyze.py imports imgio). Put it back the way python.exe does.
writeFileSync(path.join(stage, "python", "Lib", "site-packages", "sitecustomize.py"), [
  "# Written by desktop/build.mjs: restore sys.path[0], which the embeddable Python's ._pth file disables.",
  "import os, sys",
  "_arg = sys.argv[0] if sys.argv else ''",
  "if _arg in ('', '-c'):",
  "    sys.path.insert(0, '')",
  "elif _arg == '-m':",
  "    sys.path.insert(0, os.getcwd())",
  "else:",
  "    sys.path.insert(0, os.path.dirname(os.path.abspath(_arg)))",
  "",
].join("\n"));
// The Electron entry, bundled with electron-updater (the stage has no node_modules).
await esbuild({ bundle: true, platform: "node", format: "cjs", target: "node22", logLevel: "warning", external: ["electron"], entryPoints: [path.join(root, "desktop", "main.cjs")], outfile: path.join(stage, "main.cjs") });
cpSync(path.join(root, "desktop", "icon.png"), path.join(stage, "icon.png"));
// Source maps (about 40 MB) are only for debugging the web build.
cpSync(path.join(root, "dist"), path.join(stage, "dist"), { recursive: true, filter: (src) => !src.endsWith(".map") });
cpSync(path.join(root, "resources"), path.join(stage, "resources"), { recursive: true });
// Floorplan recognition runs this script when the computer has Python with its requirements.
cpSync(path.join(root, "server", "recognizer"), path.join(stage, "server", "recognizer"), {
  recursive: true,
  filter: (src) => !src.includes("__pycache__"),
});
// The skills as Settings → Skills offers them: no dependencies, caches or the user's own provider keys.
const skipDirs = new Set(["node_modules", ".git", "__pycache__"]);
cpSync(path.join(root, "skill"), path.join(stage, "skill"), {
  recursive: true,
  filter: (src) => {
    const rel = path.relative(path.join(root, "skill"), src);
    const parts = rel.split(path.sep);
    if (parts.some((part) => skipDirs.has(part))) return false;
    if (rel.endsWith(".pyc")) return false;
    // canvas-skill's copies of the other skills (about 60 MB): server/routes/skills.ts fills them in from
    // skill/<name> when canvas-skill is downloaded or installed.
    if (/^canvas-skill[\\/]skills[\\/](cad|diagram|ppt)-skill([\\/]|$)/.test(rel)) return false;
    return !/[\\/]config[\\/](image-provider|file-parser)\.json$/.test(rel);
  },
});
// The delivery check runs the designer's qa.mjs, and reads browser.mjs to find Edge / Chrome; both import
// puppeteer-core, which lives in node_modules, so ship them bundled over the copied sources.
const designerScripts = path.join("skill", "cad-skill", "designer", "scripts");
await esbuild({
  ...nodeBundle,
  entryPoints: ["qa.mjs", "browser.mjs"].map((file) => path.join(root, designerScripts, file)),
  outdir: path.join(stage, designerScripts),
  allowOverwrite: true,
  // Keep the .mjs names, so the bundles replace the sources the server runs (esbuild would write qa.js).
  outExtension: { ".js": ".mjs" },
  // ws's optional native speedups; it falls back to JavaScript without them.
  external: ["bufferutil", "utf-8-validate"],
});

writeFileSync(
  path.join(stage, "package.json"),
  JSON.stringify({ name: "canvasanvil", productName: "CanvasAnvil", version: pkg.version, description: "CanvasAnvil", author: "CanvasAnvil", license: pkg.license, main: "main.cjs" }, null, 2),
);

await builder.build({
  projectDir: stage,
  // Writes latest.yml (and the installer's .blockmap) beside the installer; the release workflow uploads them.
  publish: "never",
  win: ["nsis"],
  config: {
    appId: "com.canvasanvil.desktop",
    productName: "CanvasAnvil",
    electronVersion,
    // The Electron npm ci unpacked, when it did (a fresh install may skip it); otherwise electron-builder downloads it.
    ...(existsSync(path.join(root, "node_modules", "electron", "dist", "electron.exe")) ? { electronDist: path.join(root, "node_modules", "electron", "dist") } : {}),
    directories: { output: path.join(out, "out") },
    // The server reads resources/ and skill/ from its working directory, which cannot be inside an asar.
    asar: false,
    files: ["**/*"],
    npmRebuild: false,
    // Chromium's UI strings: only the languages the app has (55 locales would be about 47 MB).
    electronLanguages: ["zh-CN", "en-US"],
    compression: "maximum",
    // signAndEditExecutable stays on (no certificate, so nothing is signed) so the icon is written into the exe.
    win: { target: "nsis", icon: path.join(stage, "icon.png") },
    // Where the installed app looks for updates (desktop/main.cjs): this repository's GitHub Releases.
    publish: [{ provider: "github", owner: "CodingFeng101", repo: "CanvasAnvil" }],
    // Per-user install (no admin prompt) into a folder the app can write its runs/ into.
    nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, artifactName: "CanvasAnvil-Setup.${ext}" },
  },
});

console.log(`\nInstaller: ${path.join(out, "out", "CanvasAnvil-Setup.exe")} (with latest.yml and the .blockmap, for updates)`);
