// 只导出桌面资源。直接运行 tauri icon 会把同一份留白套到所有平台，还会覆盖移动端。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
const icons = fileURLToPath(new URL("../src-tauri/icons/", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "ark-icons-"));
const outputs = new Map();

function render(name, source, inset, sizes = []) {
  const svg = readFileSync(join(icons, source), "utf8");
  if (!svg.includes('viewBox="0 0 1024 1024"') || !svg.includes("</defs>")) {
    throw new Error(`请检查 ${source} 的画布和渐变定义`);
  }
  const scale = (1024 - 2 * inset) / 1024;
  const frame = `<g transform="translate(${inset} ${inset}) scale(${scale})">`;
  const input = join(work, name + ".svg");
  const output = join(work, name);
  writeFileSync(input, svg.replace("</defs>", "</defs>" + frame).replace("</svg>", "</g></svg>"));
  execFileSync(process.execPath, [cli, "icon", input, "-o", output,
    ...sizes.flatMap(size => ["--png", String(size)])], { stdio: ["ignore", "ignore", "pipe"] });
  return file => readFileSync(join(output, file));
}

// Tauri 以随机顺序输出 ICNS 块。固定顺序，避免重复生成时产生无意义的二进制差异。
function stableIcns(data) {
  const chunks = [];
  for (let pos = 8; pos < data.length;) {
    const length = data.readUInt32BE(pos + 4);
    if (length < 8 || pos + length > data.length) throw new Error("ICNS 数据块长度无效");
    chunks.push(data.subarray(pos, pos + length));
    pos += length;
  }
  return Buffer.concat([data.subarray(0, 8), ...chunks.sort(Buffer.compare)]);
}

// Tauri 窗口默认取 ICO 的第一帧。其余帧覆盖 Windows 100%–400% 缩放下的标题栏、任务栏与开始菜单。
function packIco(sizes, png) {
  const directory = Buffer.alloc(6 + 16 * sizes.length);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(sizes.length, 4);
  let offset = directory.length;
  const frames = sizes.map((size, i) => {
    const data = png(size + "x" + size + ".png");
    const entry = 6 + i * 16;
    directory[entry] = directory[entry + 1] = size === 256 ? 0 : size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(data.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += data.length;
    return data;
  });
  return Buffer.concat([directory, ...frames]);
}

try {
  // macOS 的图标底板占 824/1024。默认图标与 Dock 深色图标共用同一份矢量源。
  const mac = render("mac", "icon-source.svg", 100);
  const light = render("light", "theme/light-source.svg", 100, [512]);
  outputs.set("ArkSail.icns", stableIcns(mac("icon.icns")));
  outputs.set("theme/dark.png", mac("icon.png"));
  outputs.set("theme/light.png", light("512x512.png"));

  // Windows 每边留 1/16，16px 时保留 14px 主体，避免直接沿用 Mac 的大留白。
  const sizes = [32, 16, 20, 24, 30, 36, 40, 48, 60, 64, 72, 80, 96, 128, 256];
  const logos = [30, 44, 71, 89, 107, 142, 150, 284, 310];
  const win = render("win", "icon-source.svg", 64, [...new Set([...sizes, ...logos, 50])]);
  outputs.set("icon.ico", packIco(sizes, win));
  for (const n of logos) outputs.set(`Square${n}x${n}Logo.png`, win(`${n}x${n}.png`));
  outputs.set("StoreLogo.png", win("50x50.png"));

  for (const [name, data] of outputs) writeFileSync(join(icons, name), data);
} finally {
  rmSync(work, { recursive: true, force: true });
}
