/** 文件类型字形：单色描边「纸 + 语义标记」，按语言族只用**一个**色相着色。
 *
 *  历史：这里原本是 IDEA 风格的彩色方牌（圆角底 + TS/JS 字样）。一屏 40 行文件树
 *  就是 40 个高饱和色块，既吵又显旧；而且每块都要单独绘制圆角底与内文字，鼠标
 *  扫过树时逐行重绘很明显。现在只保留"一条细线字形 + 一族一个色"，颜色照样能
 *  扫读（蓝=前端、琥珀=配置、灰=文档……），但不再是彩虹图标墙。
 */

type Family = "code" | "config" | "doc" | "style" | "shell" | "data" | "image" | "plain";

interface Kind {
  family: Family;
  /** 色相类（styles.css 里 .t-* 定义浅/深两套取值） */
  tint: string;
}

const KINDS: Record<string, Kind> = {
  // 前端
  ts: { family: "code", tint: "t-ts" },
  tsx: { family: "code", tint: "t-ts" },
  mts: { family: "code", tint: "t-ts" },
  js: { family: "code", tint: "t-js" },
  jsx: { family: "code", tint: "t-js" },
  mjs: { family: "code", tint: "t-js" },
  cjs: { family: "code", tint: "t-js" },
  css: { family: "style", tint: "t-css" },
  scss: { family: "style", tint: "t-css" },
  less: { family: "style", tint: "t-css" },
  html: { family: "code", tint: "t-html" },
  htm: { family: "code", tint: "t-html" },
  vue: { family: "code", tint: "t-html" },
  svelte: { family: "code", tint: "t-html" },

  // 后端/系统
  rs: { family: "code", tint: "t-rs" },
  py: { family: "code", tint: "t-py" },
  pyw: { family: "code", tint: "t-py" },
  go: { family: "code", tint: "t-go" },
  java: { family: "code", tint: "t-jvm" },
  kt: { family: "code", tint: "t-jvm" },
  kts: { family: "code", tint: "t-jvm" },
  cs: { family: "code", tint: "t-jvm" },
  c: { family: "code", tint: "t-c" },
  h: { family: "code", tint: "t-c" },
  cpp: { family: "code", tint: "t-c" },
  hpp: { family: "code", tint: "t-c" },
  cc: { family: "code", tint: "t-c" },
  cxx: { family: "code", tint: "t-c" },
  rb: { family: "code", tint: "t-rb" },
  php: { family: "code", tint: "t-php" },
  swift: { family: "code", tint: "t-swift" },
  dart: { family: "code", tint: "t-swift" },
  sh: { family: "shell", tint: "t-sh" },
  bash: { family: "shell", tint: "t-sh" },
  zsh: { family: "shell", tint: "t-sh" },
  fish: { family: "shell", tint: "t-sh" },

  // 数据/配置
  json: { family: "config", tint: "t-cfg" },
  jsonc: { family: "config", tint: "t-cfg" },
  yaml: { family: "config", tint: "t-cfg" },
  yml: { family: "config", tint: "t-cfg" },
  toml: { family: "config", tint: "t-cfg" },
  ini: { family: "config", tint: "t-cfg" },
  xml: { family: "config", tint: "t-cfg" },
  plist: { family: "config", tint: "t-cfg" },
  lock: { family: "config", tint: "t-lock" },
  sql: { family: "data", tint: "t-data" },
  csv: { family: "data", tint: "t-data" },
  tsv: { family: "data", tint: "t-data" },

  // 文档
  md: { family: "doc", tint: "t-md" },
  markdown: { family: "doc", tint: "t-md" },

  // 图形
  svg: { family: "image", tint: "t-img" },
  png: { family: "image", tint: "t-img" },
  jpg: { family: "image", tint: "t-img" },
  jpeg: { family: "image", tint: "t-img" },
  gif: { family: "image", tint: "t-img" },
  webp: { family: "image", tint: "t-img" },
  bmp: { family: "image", tint: "t-img" },
  ico: { family: "image", tint: "t-img" },
  icns: { family: "image", tint: "t-img" },
  avif: { family: "image", tint: "t-img" },
};

/** 无扩展名但值得单独配色的常见文件名（先匹配，再回退扩展名） */
const NAME_KINDS: Array<[RegExp, Kind]> = [
  [/^dockerfile(\.\w+)?$/i, { family: "data", tint: "t-docker" }],
  [/^makefile$/i, { family: "shell", tint: "t-sh" }],
  [/^gemfile$/i, { family: "code", tint: "t-rb" }],
  [/^\.gitignore$/, { family: "config", tint: "t-git" }],
  [/^\.gitattributes$/, { family: "config", tint: "t-git" }],
  [/^\.env(\.\w+)?$/, { family: "config", tint: "t-env" }],
  [/^license/i, { family: "doc", tint: "t-lock" }],
  [/^readme$/i, { family: "doc", tint: "t-md" }],
];

function kindForName(name: string): Kind {
  for (const [re, kind] of NAME_KINDS) if (re.test(name)) return kind;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return { family: "plain", tint: "t-plain" };
  return KINDS[name.slice(dot + 1).toLowerCase()] ?? { family: "plain", tint: "t-plain" };
}

/** 纸的轮廓 + 折角：所有类型共用，靠内部标记与色相区分 */
const PAGE = "M10 1.9H4.5a1.8 1.8 0 0 0-1.8 1.8v8.6a1.8 1.8 0 0 0 1.8 1.8h7a1.8 1.8 0 0 0 1.8-1.8V5.4zM10 1.9v3.5h3.3";

/** 内部标记：只在 16px 里留 6px 见方的空间，形状要简单到不糊 */
const MARKS: Record<Exclude<Family, "image" | "plain">, string> = {
  code: "M6.6 8.8 5.3 10l1.3 1.2M9.4 8.8 10.7 10l-1.3 1.2",
  config: "M6.9 8.6c-.8 0-.8 2.8 0 2.8M9.1 8.6c.8 0 .8 2.8 0 2.8",
  doc: "M5.2 8.5h5.6M5.2 10h5.6M5.2 11.5h3.4",
  style: "M7.1 8.5 6.4 11.4M9.4 8.5 8.7 11.4M5.4 9.4h5.4M5.3 10.7h5.3",
  shell: "M5.4 8.9 7 10.2 5.4 11.5M8.3 11.6h2.4",
  data: "M5.2 8.5h5.6v3.1H5.2zM5.2 10.1h5.6",
};

/** 图片用独立的「山 + 太阳」框，比"纸里画山"在 16px 下清楚 */
const IMAGE_GLYPH = "M3.6 3.4h8.8a1.6 1.6 0 0 1 1.6 1.6v6a1.6 1.6 0 0 1-1.6 1.6H3.6A1.6 1.6 0 0 1 2 11V5a1.6 1.6 0 0 1 1.6-1.6zM5.9 6.6a.9.9 0 1 0 0-.01M2.6 11.2l2.7-2.7 2 2 1.5-1.5 2.6 2.6";

/** 文件名 → 类型字形；未知类型是中性描边的空白纸 */
export function FileBadge({ name }: { name: string }) {
  const kind = kindForName(name);
  if (kind.family === "image") {
    return (
      <svg className={`file-glyph ${kind.tint}`} width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={IMAGE_GLYPH} />
      </svg>
    );
  }
  return (
    <svg className={`file-glyph ${kind.tint}`} width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PAGE} />
      {kind.family !== "plain" && <path d={MARKS[kind.family]} />}
    </svg>
  );
}
