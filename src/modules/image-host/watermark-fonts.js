const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const run = promisify(execFile);
const COMMON_FONTS = [
  ['pingfang', 'PingFang SC', '苹方-简', '蘋方-簡'],
  ['yahei', 'Microsoft YaHei', '微软雅黑'],
  ['heiti', 'Heiti SC', '黑体-简', '黑體-簡'],
  ['songti', 'Songti SC', '宋体-简', '宋體-簡'],
  ['kaiti', 'Kaiti SC', '楷体-简', '楷體-簡', 'KaiTi'],
  ['simsun', 'SimSun', '宋体'],
  ['noto-sans-cjk', 'Noto Sans CJK SC', 'Noto Sans SC'],
  ['noto-serif-cjk', 'Noto Serif CJK SC', 'Noto Serif SC'],
  ['source-han-sans', 'Source Han Sans SC', '思源黑体'],
  ['source-han-serif', 'Source Han Serif SC', '思源宋体'],
  ['wqy-microhei', 'WenQuanYi Micro Hei', '文泉驿微米黑'],
  ['wqy-zenhei', 'WenQuanYi Zen Hei', '文泉驿正黑'],
  ['arial', 'Arial'],
  ['helvetica', 'Helvetica Neue', 'Helvetica'],
  ['segoe', 'Segoe UI'],
  ['inter', 'Inter'],
  ['roboto', 'Roboto'],
  ['noto-sans', 'Noto Sans'],
  ['dejavu-sans', 'DejaVu Sans'],
  ['georgia', 'Georgia'],
  ['times', 'Times New Roman'],
  ['courier', 'Courier New'],
  ['jetbrains-mono', 'JetBrains Mono'],
  ['impact', 'Impact'],
];

const normalize = name => name.trim().toLowerCase();
let fontScan;
let expires = 0;

async function installedFamilies() {
  try {
    const { stdout } = await run('fc-list', ['--format', '%{family}\n'], { timeout: 2000, maxBuffer: 2 * 1024 * 1024 });
    return new Set(stdout.split(/[\n,]/).map(normalize));
  } catch {
    // macOS ships System Information even on installations without Fontconfig CLI tools.
    if (process.platform !== 'darwin') return new Set();
    try {
      const { stdout } = await run('/usr/sbin/system_profiler', ['-json', 'SPFontsDataType', '-detailLevel', 'mini'],
        { timeout: 4500, maxBuffer: 12 * 1024 * 1024 });
      const names = new Set();
      for (const font of JSON.parse(stdout).SPFontsDataType ?? []) {
        if (font.enabled === 'no' || font.valid === 'no') continue;
        for (const face of font.typefaces ?? []) {
          if (face.family && face.enabled !== 'no' && face.valid !== 'no') names.add(normalize(face.family));
        }
      }
      return names;
    } catch {
      return new Set();
    }
  }
}

function installedWatermarkFonts() {
  if (!fontScan || Date.now() >= expires) {
    expires = Date.now() + 60_000;
    fontScan = installedFamilies().then(names => COMMON_FONTS.flatMap(([id, label, ...aliases]) => {
      const family = [label, ...aliases].find(candidate => names.has(normalize(candidate)));
      return family ? [{ id, label, family }] : [];
    }));
  }
  return fontScan;
}

module.exports = { installedWatermarkFonts };
