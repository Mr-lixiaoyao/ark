/** IDEA 风格文件类型徽标：按扩展名/文件名映射到「彩色圆角底 + 类型标识」，
 *  未知类型回退为通用文件图标。与 lang.ts 的映射对齐并扩展。 */

interface BadgeDef {
  text: string;
  cls: string;
  /** 真=黑字（浅色底，如 JS/JSON 黄底）；假=白字 */
  dark?: boolean;
}

const FILE_BADGES: Record<string, BadgeDef> = {
  // 前端
  ts: { text: "TS", cls: "b-ts" },
  tsx: { text: "TSX", cls: "b-ts" },
  mts: { text: "TS", cls: "b-ts" },
  js: { text: "JS", cls: "b-js", dark: true },
  jsx: { text: "JSX", cls: "b-js", dark: true },
  mjs: { text: "JS", cls: "b-js", dark: true },
  cjs: { text: "JS", cls: "b-js", dark: true },
  json: { text: "{}", cls: "b-json", dark: true },
  jsonc: { text: "{}", cls: "b-json", dark: true },
  html: { text: "</>", cls: "b-html" },
  htm: { text: "</>", cls: "b-html" },
  vue: { text: "VUE", cls: "b-vue" },
  svelte: { text: "S", cls: "b-svelte" },
  css: { text: "#", cls: "b-css" },
  scss: { text: "SCSS", cls: "b-css" },
  less: { text: "LESS", cls: "b-css" },
  md: { text: "MD", cls: "b-md" },
  markdown: { text: "MD", cls: "b-md" },

  // 后端/系统
  rs: { text: "RS", cls: "b-rs" },
  py: { text: "PY", cls: "b-py" },
  pyw: { text: "PY", cls: "b-py" },
  go: { text: "GO", cls: "b-go" },
  java: { text: "JAVA", cls: "b-java" },
  c: { text: "C", cls: "b-c" },
  h: { text: "H", cls: "b-c" },
  cpp: { text: "C++", cls: "b-cpp" },
  hpp: { text: "C++", cls: "b-cpp" },
  cc: { text: "C++", cls: "b-cpp" },
  cxx: { text: "C++", cls: "b-cpp" },
  cs: { text: "C#", cls: "b-cs" },
  rb: { text: "RB", cls: "b-rb" },
  php: { text: "PHP", cls: "b-php" },
  sh: { text: ">_", cls: "b-sh" },
  bash: { text: ">_", cls: "b-sh" },
  zsh: { text: ">_", cls: "b-sh" },
  fish: { text: ">_", cls: "b-sh" },
  kt: { text: "KT", cls: "b-kt" },
  kts: { text: "KT", cls: "b-kt" },
  swift: { text: "SW", cls: "b-swift" },
  dart: { text: "DART", cls: "b-dart" },

  // 数据/配置
  yaml: { text: "Y", cls: "b-yaml" },
  yml: { text: "Y", cls: "b-yaml" },
  toml: { text: "T", cls: "b-toml" },
  ini: { text: "INI", cls: "b-toml" },
  xml: { text: "<>", cls: "b-xml" },
  plist: { text: "<>", cls: "b-xml" },
  sql: { text: "SQL", cls: "b-sql" },
  csv: { text: "CSV", cls: "b-csv" },
  tsv: { text: "CSV", cls: "b-csv" },
  lock: { text: "L", cls: "b-lock" },

  // 图形
  svg: { text: "IMG", cls: "b-img" },
  png: { text: "IMG", cls: "b-img" },
  jpg: { text: "IMG", cls: "b-img" },
  jpeg: { text: "IMG", cls: "b-img" },
  gif: { text: "IMG", cls: "b-img" },
  webp: { text: "IMG", cls: "b-img" },
  bmp: { text: "IMG", cls: "b-img" },
  ico: { text: "IMG", cls: "b-img" },
  icns: { text: "IMG", cls: "b-img" },
  avif: { text: "IMG", cls: "b-img" },
};

/** 无扩展名但 IDEA 有专属图标的常见文件名（最后参与的匹配优先） */
const NAME_BADGES: Array<[RegExp, BadgeDef]> = [
  [/^dockerfile(\.\w+)?$/i, { text: "D", cls: "b-docker" }],
  [/^makefile$/i, { text: "MK", cls: "b-mk" }],
  [/^gemfile$/i, { text: "G", cls: "b-rb" }],
  [/^\.gitignore$/, { text: "GI", cls: "b-git" }],
  [/^\.gitattributes$/, { text: "GA", cls: "b-git" }],
  [/^\.env(\.\w+)?$/, { text: "ENV", cls: "b-env" }],
  [/^license/i, { text: "L", cls: "b-lock" }],
  [/^readme$/i, { text: "MD", cls: "b-md" }],
];

function badgeForName(name: string): BadgeDef | null {
  for (const [re, def] of NAME_BADGES) {
    if (re.test(name)) return def;
  }
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return FILE_BADGES[name.slice(dot + 1).toLowerCase()] ?? null;
}

const FileGlyphIcon = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <path d="M9.5 1H3.5A1.5 1.5 0 0 0 2 2.5v11A1.5 1.5 0 0 0 3.5 15h9a1.5 1.5 0 0 0 1.5-1.5V5.5L9.5 1zM10 5.5V2.26L13.24 5.5H10z" />
  </svg>
);

/** 图片类型用「山 + 太阳」小图，比字母更直观 */
const ImageGlyphIcon = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
    <circle cx="5.2" cy="5.8" r="1.1" />
    <path d="m2.8 12 3.4-3.4 2.4 2.4 1.6-1.6 2.9 2.6" />
  </svg>
);

/** 文件名 → 类型徽标；未知类型返回通用文件图标 */
export function FileBadge({ name }: { name: string }) {
  const badge = badgeForName(name);
  if (!badge) return <FileGlyphIcon />;
  if (badge.cls === "b-img") return <ImageGlyphIcon />;
  return (
    <span className={`file-badge ${badge.cls} ${badge.dark ? "b-dark" : ""}`} aria-hidden="true">
      {badge.text}
    </span>
  );
}