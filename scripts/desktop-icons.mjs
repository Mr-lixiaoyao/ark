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

function render(name, theme, inset, sizes = []) {
  const png = readFileSync(join(icons, "theme", theme + "-source.png"));
  if (png.readUInt32BE(16) !== png.readUInt32BE(20)) throw new Error(`${theme} 图标源文件必须为正方形`);
  // 两张底稿的外沿分别带有灰色背景和透明像素。统一裁到圆角内侧，再按平台留白。
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
      width="1024" height="1024" viewBox="0 0 1024 1024">
    <defs><clipPath id="tile"><path d="M 322 0 H 702
      C 812 0 863 10 911 38 C 942 56 968 82 986 113 C 1014 161 1024 212 1024 322 V 702
      C 1024 812 1014 863 986 911 C 968 942 942 968 911 986 C 863 1014 812 1024 702 1024 H 322
      C 212 1024 161 1014 113 986 C 82 968 56 942 38 911 C 10 863 0 812 0 702 V 322
      C 0 212 10 161 38 113 C 56 82 82 56 113 38 C 161 10 212 0 322 0 Z"/></clipPath></defs>
    <g transform="translate(${inset} ${inset}) scale(${(1024 - 2 * inset) / 1024})" clip-path="url(#tile)">
      <image x="-18" y="-18" width="1060" height="1060" xlink:href="data:image/png;base64,${png.toString("base64")}"/>
    </g>
  </svg>`;
  const input = join(work, name + ".svg");
  const output = join(work, name);
  writeFileSync(input, svg);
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
    const data = png(size);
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
  // macOS 默认图标与深浅两套 Dock 图标的底板都占 824/1024。
  const mac = render("mac", "light", 100);
  const dark = render("dark", "dark", 100, [512]);
  outputs.set("ArkTwinSailLight.icns", stableIcns(mac("icon.icns")));
  outputs.set("theme/dark.png", dark("512x512.png"));
  outputs.set("theme/light.png", mac("icon.png"));

  // Windows 每边留 1/16，16px 时保留 14px 主体，避免直接沿用 Mac 的大留白。
  const sizes = [32, 16, 20, 24, 30, 36, 40, 48, 60, 64, 72, 80, 96, 128, 256];
  const logos = [30, 44, 71, 89, 107, 142, 150, 284, 310];
  const win = render("win", "light", 64, [...new Set([...sizes, ...logos, 50, 512])]);
  outputs.set("icon.ico", packIco(sizes, size => {
    // 24/40/72px 的留白恰好落在半像素，先按目标尺寸取整，避免两侧各缩掉一列。
    const inset = size / 16;
    const frame = inset % 1 === 0.5
      ? render("win-" + size, "light", Math.floor(inset) * 1024 / size, [size])
      : win;
    return frame(`${size}x${size}.png`);
  }));
  for (const n of [32, 64, 128]) outputs.set(`${n}x${n}.png`, win(`${n}x${n}.png`));
  outputs.set("128x128@2x.png", win("256x256.png"));
  outputs.set("icon.png", win("512x512.png"));
  outputs.set("../../public/favicon.png", win("128x128.png"));
  for (const n of logos) outputs.set(`Square${n}x${n}Logo.png`, win(`${n}x${n}.png`));
  outputs.set("StoreLogo.png", win("50x50.png"));

  for (const [name, data] of outputs) writeFileSync(join(icons, name), data);
} finally {
  rmSync(work, { recursive: true, force: true });
}
