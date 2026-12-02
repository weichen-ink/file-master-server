const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const YAML = require('yaml');
const { MONITOR_SECTIONS, normalizeMonitoring, validateMonitoring } = require('./monitor-config');
const { isPathWithin } = require('./file-security');
const { ensurePrivateFile, writePrivateFile } = require('./private-files');

const ROOT_DIR = path.resolve(__dirname, '../..');
const LEGACY_CONFIG_PATH = path.join(ROOT_DIR, 'config.yaml');
const CONFIG_DIR = process.env.FILE_MASTER_CONFIG_DIR ? path.resolve(process.env.FILE_MASTER_CONFIG_DIR) : ROOT_DIR;
const CONFIG_PATH = process.env.FILE_MASTER_CONFIG_PATH
  ? path.resolve(process.env.FILE_MASTER_CONFIG_PATH)
  : path.join(CONFIG_DIR, 'config.yaml');
const EXAMPLE_CONFIG_PATH = path.join(ROOT_DIR, 'config.example.yaml');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const STORAGE_DIR = path.join(ROOT_DIR, 'storage');
const TRASH_DIR = path.join(STORAGE_DIR, 'trash');
const UPLOAD_TMP_DIR = path.join(STORAGE_DIR, 'tmp');
const POSITIONED_WATERMARK_FIELDS = ['pos', 'scale', 'margin', 'opacity', 'min_width'];
const TEXT_WATERMARK_FIELDS = ['text', 'font', 'color', 'color_dark'];
const WATERMARK_STYLE_FIELDS = {
  image: POSITIONED_WATERMARK_FIELDS,
  text: [...TEXT_WATERMARK_FIELDS, ...POSITIONED_WATERMARK_FIELDS],
  tile: [...TEXT_WATERMARK_FIELDS, 'opacity', 'min_width']
};
const scopedWatermarkKey = (style, field) => `watermark_${style}_${field === 'text' ? 'content' : field}`;

function resolveWatermarkStyle(config) {
  const style = config.watermark_type || 'image';
  const fields = Object.hasOwn(WATERMARK_STYLE_FIELDS, style) ? WATERMARK_STYLE_FIELDS[style] : [];
  const effective = { ...config };
  for (const field of fields) {
    const value = config[scopedWatermarkKey(style, field)];
    if (value !== undefined && value !== null) effective['watermark_' + field] = value;
  }
  return effective;
}

const WATERMARK_TILE_DENSITIES = ['sparse', 'normal', 'dense'];
const OFFICIAL_UPSTREAM_REPO = 'https://github.com/weichen-ink/file-master-server.git';

let cachedConfig = null;
let lastConfigRevision = '';

function ensureConfigLocation() {
  if (!cachedConfig && CONFIG_PATH !== LEGACY_CONFIG_PATH && !fs.existsSync(CONFIG_PATH) && fs.existsSync(LEGACY_CONFIG_PATH)) {
    ensurePrivateFile(LEGACY_CONFIG_PATH);
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.copyFileSync(LEGACY_CONFIG_PATH, CONFIG_PATH);
  }
  ensurePrivateFile(CONFIG_PATH);
}

function isConfigInitialized() {
  ensureConfigLocation();
  return Boolean(cachedConfig) || fs.existsSync(CONFIG_PATH);
}

function hashPasswordString(plainPassword) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(plainPassword), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function getExampleConfigTemplate() {
  if (fs.existsSync(EXAMPLE_CONFIG_PATH)) {
    return fs.readFileSync(EXAMPLE_CONFIG_PATH, 'utf8');
  }
  return `site_name: File Master Server
port: 3210
language: en
base_url: http://localhost:3210
trust_proxy: loopback
hot_update: true
upstream_repo: ${OFFICIAL_UPSTREAM_REPO}
upstream_mirror: ""
upstream_branch: main
admin_path: admin
username: admin
password: ""
max_login_attempts: 3
api_token: ""
monitoring:
  enabled: false
  sections:
    service: true
    resources: false
    storage: false
    files: false
    backup: false
image_host:
  raw_secret_path: raw
  pub_secret_path: pub
  rename_alias_days: 7
  trash_retention_days: 0
  enable_optimization: true
  upload_rate_limit: 1200
  webp_quality: 82
  max_width: 1920
  watermark_enable: true
  watermark_type: image
  watermark_tile_density: normal
  watermark_pos: bottom-right
  watermark_opacity: 0.65
  watermark_scale: 0.16
  watermark_margin: 24
  watermark_min_width: 320
  watermark_image: ./wm-light.png
  watermark_image_dark: ./wm-dark.png
  watermark_auto_contrast: true
  watermark_text: "© File Master"
  watermark_color: "#ffffff"
  watermark_color_dark: "#111827"
  watermark_font: system
backup:
  enabled: true
  retention: 7
  schedule: "03:00"
  local_dir: "./data/backups"
  rclone_target: ""
  bark_url: ""
`;
}

let cachedTemplateDefaults = null;
function getTemplateDefaults() {
  if (!cachedTemplateDefaults) {
    try {
      cachedTemplateDefaults = YAML.parse(getExampleConfigTemplate()) || {};
    } catch {
      cachedTemplateDefaults = {};
    }
  }
  return cachedTemplateDefaults;
}

function validateWatermarkImagePath(wmImage, defaultVal = './wm-light.png') {
  const rel = String(wmImage || defaultVal).trim() || defaultVal;
  const resolved = path.resolve(ROOT_DIR, rel);
  if (!isPathWithin(resolved, ROOT_DIR)) {
    throw new Error('Invalid watermark_image path: must reside within the server root directory');
  }
  return rel;
}

function normalizeParsedConfig(parsed = {}, needsSetup = false) {
  const defaults = getTemplateDefaults();
  const defImg = defaults.image_host || {};
  const img = parsed.image_host || {};
  const rawWatermarkImg = img.watermark_image || defImg.watermark_image || './wm-light.png';
  let safeWatermarkImg = './wm-light.png';
  try {
    safeWatermarkImg = validateWatermarkImagePath(rawWatermarkImg, './wm-light.png');
  } catch {
    safeWatermarkImg = './wm-light.png';
  }

  const rawWatermarkDark = img.watermark_image_dark || defImg.watermark_image_dark || './wm-dark.png';
  let safeWatermarkDark = './wm-dark.png';
  try {
    safeWatermarkDark = validateWatermarkImagePath(rawWatermarkDark, './wm-dark.png');
  } catch {
    safeWatermarkDark = './wm-dark.png';
  }

  return {
    needsSetup,
    language: /^zh(?:-|$)/i.test(String(parsed.language || defaults.language || 'en')) ? 'zh' : 'en',
    site_name: parsed.site_name || defaults.site_name || 'File Master Server',
    port: Number(parsed.port) || Number(defaults.port) || 3210,
    base_url: String(parsed.base_url || defaults.base_url || 'http://localhost:3210').replace(/\/+$/, ''),
    trust_proxy:
      parsed.trust_proxy !== undefined
        ? parsed.trust_proxy
        : defaults.trust_proxy !== undefined
          ? defaults.trust_proxy
          : 'loopback',
    hot_update: parsed.hot_update !== false,
    upstream_repo: OFFICIAL_UPSTREAM_REPO,
    upstream_mirror: String(parsed.upstream_mirror ?? defaults.upstream_mirror ?? '').trim(),
    upstream_branch: String(parsed.upstream_branch || defaults.upstream_branch || 'main').trim() || 'main',
    admin_path: String(parsed.admin_path || defaults.admin_path || 'admin').replace(/^\/+|\/+$/g, '') || 'admin',
    username: String(parsed.username || defaults.username || 'admin'),
    password: String(parsed.password || ''),
    max_login_attempts: Number(parsed.max_login_attempts) || Number(defaults.max_login_attempts) || 3,
    api_token: String(parsed.api_token || ''),
    monitoring: normalizeMonitoring(parsed.monitoring),
    console: { card_copy_format: ["raw", "webp", "markdown_raw", "markdown_webp"].includes(parsed.console?.card_copy_format) ? parsed.console.card_copy_format : "raw" },
    image_host: {
      ...defImg,
      ...img,
      raw_secret_path:
        String(img.raw_secret_path || defImg.raw_secret_path || 'raw')
          .trim()
          .replace(/^\/+|\/+$/g, '') || 'raw',
      pub_secret_path:
        String(img.pub_secret_path || defImg.pub_secret_path || 'pub')
          .trim()
          .replace(/^\/+|\/+$/g, '') || 'pub',
      enable_optimization: img.enable_optimization !== false,
      rename_alias_days: Number.isInteger(Number(img.rename_alias_days)) && Number(img.rename_alias_days)>=1 && Number(img.rename_alias_days)<=365 ? Number(img.rename_alias_days) : 7,
      trash_retention_days: Number.isInteger(Number(img.trash_retention_days)) && Number(img.trash_retention_days)>=0 && Number(img.trash_retention_days)<=3650 ? Number(img.trash_retention_days) : 0,
      upload_rate_limit: img.upload_rate_limit !== undefined ? Number(img.upload_rate_limit) : 1200,
      watermark_tile_density: WATERMARK_TILE_DENSITIES.includes(img.watermark_tile_density)
        ? img.watermark_tile_density
        : 'normal',
      watermark_image: safeWatermarkImg,
      watermark_image_dark: safeWatermarkDark,
      watermark_auto_contrast: img.watermark_auto_contrast !== false
    },
    backup: {
      frequency: String(parsed.backup?.frequency || "daily"),
      weekday: Number(parsed.backup?.weekday ?? 0),
      monthday: Number(parsed.backup?.monthday ?? 1),
      cron_expression: String(parsed.backup?.cron_expression || ""),
      enabled: (parsed.backup?.enabled !== undefined) ? (parsed.backup.enabled !== false && parsed.backup.enabled !== 'false') : true,
      retention: Math.max(1, Number(parsed.backup?.retention) || Number(defaults.backup?.retention) || 7),
      schedule: String(parsed.backup?.schedule || defaults.backup?.schedule || '03:00').trim(),
      local_dir: String(parsed.backup?.local_dir ?? defaults.backup?.local_dir ?? './data/backups').trim() || './data/backups',
      rclone_target: String(parsed.backup?.rclone_target ?? defaults.backup?.rclone_target ?? '').trim(),
      bark_url: String(parsed.backup?.bark_url ?? defaults.backup?.bark_url ?? '').trim()
    }
  };
}

/**
 * Initializes config.yaml from the web setup wizard based on config.example.yaml.
 */
function initializeConfigFromSetup(setupData = {}) {
  if (isConfigInitialized()) {
    throw new Error('Server is already initialized');
  }
  const template = getExampleConfigTemplate();
  const doc = YAML.parseDocument(template);

  const siteName = String(setupData.site_name || 'File Master Server').trim() || 'File Master Server';
  const port = Number(setupData.port) || 3210;
  const baseUrl = String(setupData.base_url || `http://localhost:${port}`).trim().replace(/\/+$/, '');
  const adminPath = String(setupData.admin_path || 'admin').trim().replace(/^\/+|\/+$/g, '') || 'admin';
  const username = String(setupData.username || 'admin').trim() || 'admin';
  const plainPassword = String(setupData.password || '').trim();
  if (!plainPassword) {
    throw new Error('Password cannot be empty');
  }

  const hashedPassword = hashPasswordString(plainPassword);
  const apiToken =
    String(setupData.api_token || '').trim() || 'fm_' + crypto.randomBytes(16).toString('hex');
  const rawPath =
    String(setupData.raw_secret_path || 'raw').trim().replace(/^\/+|\/+$/g, '') || 'raw';
  const pubPath =
    String(setupData.pub_secret_path || 'pub').trim().replace(/^\/+|\/+$/g, '') || 'pub';
  const enableOptimization = setupData.enable_optimization !== false && setupData.enable_optimization !== 'false';
  const webpQuality = Number(setupData.webp_quality) || 82;
  const maxWidth = setupData.max_width !== undefined ? Number(setupData.max_width) : 1920;
  const watermarkEnable = setupData.watermark_enable !== false && setupData.watermark_enable !== 'false';

  doc.set('site_name', siteName);
  doc.set('port', port);
  doc.set('base_url', baseUrl);
  doc.set('admin_path', adminPath);
  doc.set('username', username);
  doc.set('password', hashedPassword);
  doc.set('api_token', apiToken);

  doc.setIn(['image_host', 'raw_secret_path'], rawPath);
  doc.setIn(['image_host', 'pub_secret_path'], pubPath);
  doc.setIn(['image_host', 'enable_optimization'], enableOptimization);
  doc.setIn(['image_host', 'webp_quality'], webpQuality);
  doc.setIn(['image_host', 'max_width'], maxWidth);
  doc.setIn(['image_host', 'watermark_enable'], watermarkEnable);

  return saveRawConfigYaml(doc.toString());
}

let configOverride = null;

function setConfigOverride(override) {
  configOverride = override;
}

/**
 * Dynamically loads and caches config.yaml from the root directory.
 * If config.yaml does not exist yet, returns uninitialized defaults for setup wizard mode.
 */
function getConfig() {
  if (configOverride) {
    return configOverride;
  }
  try {
    ensureConfigLocation();
    if (!fs.existsSync(CONFIG_PATH) && !cachedConfig) {
      return normalizeParsedConfig(YAML.parse(getExampleConfigTemplate()), true);
    }
    const stat = fs.statSync(CONFIG_PATH);
    const rev = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    if (!cachedConfig || rev !== lastConfigRevision) {
      const { parsed } = readConfigSnapshot();
      cachedConfig = normalizeParsedConfig(parsed, false);
      lastConfigRevision = rev;
    }
    return cachedConfig;
  } catch {
    // Keep authentication and in-flight work on the last known good snapshot.
    // Parser messages may contain credentials; never log their source excerpts.
    if (cachedConfig) return cachedConfig;
    throw invalidStoredConfig();
  }
}

/**
 * Reads module-specific JSON data from data/<moduleName>.json.
 */
function readJsonData(moduleName, defaultData = []) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const filePath = path.join(DATA_DIR, `${moduleName}.json`);
  if (!fs.existsSync(filePath)) return defaultData;
  ensurePrivateFile(filePath);
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    console.error(`[Data] Failed to parse ${moduleName}.json:`, err.message);
    return defaultData;
  }
}

// Critical state must never turn a read/parse failure into a successful empty state.
const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
function readCriticalJsonData(moduleName, defaultData, validate = isRecord) {
  const file = path.join(DATA_DIR, `${moduleName}.json`);
  let raw;
  try { ensurePrivateFile(file); raw = fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return defaultData; throw stateError(moduleName, error); }
  try {
    const value = JSON.parse(raw);
    if (!validate(value)) throw new Error('Invalid data structure');
    return value;
  } catch (error) { throw stateError(moduleName, error); }
}
function stateError(name, cause) {
  return Object.assign(new Error(`Cannot read ${name}.json; restore this file before continuing`, { cause }),
    { status: 503, code: 'STATE_INVALID' });
}
function dataRevision(moduleName) {
  try { const s = fs.statSync(path.join(DATA_DIR, `${moduleName}.json`)); return `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`; }
  catch (error) { if (error.code === 'ENOENT') return 'missing'; throw stateError(moduleName, error); }
}

/**
 * Atomically writes data to data/<moduleName>.json using a temporary file.
 */
function writeJsonData(moduleName, data) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const filePath = path.join(DATA_DIR, `${moduleName}.json`);
  const tmpPath = `${filePath}.tmp`;
  writePrivateFile(tmpPath, JSON.stringify(data, null, 2));
  fs.renameSync(tmpPath, filePath);
}

/**
 * Returns raw config.yaml string including comments and formatting.
 */
function getRawConfigYaml() {
  return readConfigSnapshot().raw;
}

/** Web editor excludes credentials entirely; reveal only applies to the explicit token action. */
function configRevision(raw = getRawConfigYaml()) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}
function redactConfigForClient(cfg, rawYaml, revealSecrets = false) {
  const safeConfig = { ...cfg, password: '', api_token: revealSecrets ? cfg.api_token : '',
    hasPassword: Boolean(cfg.password), hasApiToken: Boolean(cfg.api_token) };
  // Remove the retired credential before any old configuration reaches the browser.
  delete safeConfig.totp_secret;
  delete safeConfig.hasTotp;
  let safeRawYaml = '';
  try {
    const doc = YAML.parseDocument(String(rawYaml || ''));
    if (doc.errors.length) throw doc.errors[0];
    if (!YAML.isMap(doc.contents)) throw new Error('Configuration must be a mapping');
    for (const key of ['password', 'api_token', 'totp_secret']) doc.delete(key);
    safeRawYaml = doc.toString();
  } catch {
    // Do not turn a malformed credential-bearing file into a successful empty
    // editor value: a reload would silently discard the user's draft.
    throw Object.assign(new Error('Cannot load configuration; repair the server configuration file and retry'),
      { status: 503, code: 'CONFIG_INVALID' });
  }
  return { config: safeConfig, rawYaml: safeRawYaml, revision: configRevision(String(rawYaml || '')) };
}

function invalidStoredConfig() {
  return Object.assign(new Error('Cannot load configuration; repair the server configuration file and retry'),
    { status: 503, code: 'CONFIG_INVALID' });
}

function parseStoredConfig(raw, requireCredentials = true) {
  const doc = YAML.parseDocument(raw);
  if (doc.errors.length || !YAML.isMap(doc.contents)) throw invalidStoredConfig();
  const parsed = doc.toJS();
  if (requireCredentials && (typeof parsed.username !== 'string' || !parsed.username.trim() ||
    typeof parsed.password !== 'string' || !parsed.password.trim() ||
    typeof parsed.api_token !== 'string')) throw invalidStoredConfig();
  return { raw, doc, parsed, revision: configRevision(raw) };
}

// All editor reads and mutations validate the stored source before revision checks.
// Only a never-initialized installation may use the setup template.
function readConfigSnapshot() {
  try {
    ensureConfigLocation();
    const exists = fs.existsSync(CONFIG_PATH);
    if (!exists && cachedConfig) throw invalidStoredConfig();
    return parseStoredConfig(exists ? fs.readFileSync(CONFIG_PATH, 'utf8') : getExampleConfigTemplate(), exists);
  } catch { throw invalidStoredConfig(); }
}

function checkConfigRevision(snapshot, revision) {
  if (revision && revision !== snapshot.revision) {
    throw Object.assign(new Error('CONFIG_CHANGED'), { status: 409 });
  }
}

function prepareEditorConfigYaml(rawText, revision) {
  const snapshot = readConfigSnapshot();
  checkConfigRevision(snapshot, revision);
  const doc = YAML.parseDocument(String(rawText));
  if (doc.errors.length) throw doc.errors[0];
  if (doc.has('password') || doc.has('api_token')) throw new Error('EDIT_CREDENTIALS_IN_SECURITY');
  const existingCfg = isConfigInitialized() ? normalizeParsedConfig(snapshot.parsed, false) : null;
  return { ...prepareRawConfigYaml(rawText, existingCfg), before: snapshot.parsed, sourceRevision: snapshot.revision };
}
function configurationChanges(before, after, prefix = '') {
  const result = [];
  for (const key of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) {
    if (['password','api_token','totp_secret'].includes(key)) continue;
    const left = before?.[key], right = after?.[key], name = prefix ? prefix + '.' + key : key;
    if (left && right && typeof left === 'object' && typeof right === 'object' && !Array.isArray(left) && !Array.isArray(right)) {
      result.push(...configurationChanges(left, right, name));
    } else if (JSON.stringify(left) !== JSON.stringify(right)) {
      result.push({ key: name, before: left ?? null, after: right ?? null });
    }
  }
  return result;
}

/**
 * Prepares config.yaml content without writing it, enforcing security invariants
 * (password scrypt hashing, preserving existing secrets when blanked by redacted editor,
 * locking upstream_repo, and validating watermark_image path boundaries).
 */
function prepareRawConfigYaml(rawText, passedExistingCfg = null) {
  const doc = YAML.parseDocument(String(rawText));
  if (doc.errors.length > 0) throw doc.errors[0];
  const parsed = doc.toJS();
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid YAML format: root element must be a key-value object');
  }
  if (parsed.image_host !== undefined &&
    (!parsed.image_host || typeof parsed.image_host !== 'object' || Array.isArray(parsed.image_host))) {
    throw new Error('Invalid YAML format: image_host must be a key-value object');
  }
  if (parsed.image_host?.rename_alias_days !== undefined && (!Number.isInteger(parsed.image_host.rename_alias_days) || parsed.image_host.rename_alias_days<1 || parsed.image_host.rename_alias_days>365)) {
    throw new Error('Old filename retention must be a whole number from 1 to 365 days');
  }
  if (parsed.image_host?.trash_retention_days !== undefined && (!Number.isInteger(parsed.image_host.trash_retention_days) || parsed.image_host.trash_retention_days<0 || parsed.image_host.trash_retention_days>3650)) {
    throw new Error('Recycle bin auto-purge retention must be a whole number from 0 to 3650 days');
  }

  if (parsed.image_host?.watermark_tile_density !== undefined &&
      !WATERMARK_TILE_DENSITIES.includes(parsed.image_host.watermark_tile_density)) {
    throw new Error('Watermark tile density must be sparse, normal, or dense');
  }

  if(parsed.language !== undefined && !['en','zh','en-US','zh-CN'].includes(parsed.language))throw new Error('Terminal language must be en or zh');
  if(parsed.monitoring !== undefined)validateMonitoring(parsed.monitoring);
  const existingCfg = passedExistingCfg || (isConfigInitialized() ? getConfig() : null);
  const rawPass = parsed.password !== undefined ? String(parsed.password).trim() : '';
  const rawToken = parsed.api_token !== undefined ? String(parsed.api_token).trim() : '';

  // 1. Enforce password hashing & preserve existing password if submitted blank on an initialized server
  if (!rawPass) {
    if (existingCfg && existingCfg.password) {
      doc.set('password', existingCfg.password);
    }
  } else if (!rawPass.startsWith('scrypt:')) {
    doc.set('password', hashPasswordString(rawPass));
  }

  // 2. Preserve existing api_token if submitted blank on an initialized server
  if (!rawToken && existingCfg && existingCfg.api_token) {
    doc.set('api_token', existingCfg.api_token);
  }

  // Retire the legacy field on the next normal save.
  doc.delete('totp_secret');

  // 4. Lock upstream_repo to official repository if present
  if (doc.has('upstream_repo')) {
    doc.set('upstream_repo', OFFICIAL_UPSTREAM_REPO);
  }

  // 5. Validate watermark_image path boundary
  if (parsed.image_host && parsed.image_host.watermark_image !== undefined) {
    const safeWm = validateWatermarkImagePath(parsed.image_host.watermark_image, './wm-light.png');
    doc.setIn(['image_host', 'watermark_image'], safeWm);
  }
  if (parsed.image_host && parsed.image_host.watermark_image_dark !== undefined) {
    const safeWmDark = validateWatermarkImagePath(parsed.image_host.watermark_image_dark, './wm-dark.png');
    doc.setIn(['image_host', 'watermark_image_dark'], safeWmDark);
  }

  const yaml = doc.toString();
  if (existingCfg) validatePreparedCredentials(yaml);
  return { yaml, config: normalizeParsedConfig(doc.toJS(), false) };
}

function validatePreparedCredentials(raw) {
  try { parseStoredConfig(raw); }
  catch {
    throw new Error('Configuration must include a non-empty username and password, and an API token string');
  }
}

function writePreparedConfig(prepared) {
  // Validate before touching disk, including callers outside the HTTP editor.
  validatePreparedCredentials(prepared.yaml);
  if (prepared.sourceRevision && isConfigInitialized()) checkConfigRevision(readConfigSnapshot(), prepared.sourceRevision);
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  const tmpPath = `${CONFIG_PATH}.tmp`;
  writePrivateFile(tmpPath, prepared.yaml);
  fs.renameSync(tmpPath, CONFIG_PATH);
  lastConfigRevision = '';
  return getConfig();
}

function saveRawConfigYaml(rawText) {
  return writePreparedConfig(prepareRawConfigYaml(rawText));
}

const IMAGE_PROCESSING_CONFIG_KEYS = [
  'enable_optimization',
  'webp_quality',
  'max_width',
  'watermark_enable',
  'watermark_type',
  'watermark_tile_density',
  'watermark_pos',
  'watermark_opacity',
  'watermark_scale',
  'watermark_margin',
  'watermark_min_width',
  'watermark_image',
  'watermark_image_dark',
  'watermark_auto_contrast',
  'watermark_text',
  'watermark_color',
  'watermark_color_dark',
  'watermark_font',
  ...Object.entries(WATERMARK_STYLE_FIELDS).flatMap(([style, fields]) =>
    fields.map(field => scopedWatermarkKey(style, field)))
];

/**
 * Updates specific config fields via AST nodes, preserving existing comments and structure.
 */
function prepareConfigPatch(patch = {}, revision = '') {
  const snapshot = readConfigSnapshot();
  checkConfigRevision(snapshot, revision);
  const doc = snapshot.doc;

  const topKeys = [
    'site_name',
    'language',
    'port',
    'base_url',
    'trust_proxy',
    'hot_update',
    'upstream_mirror',
    'upstream_branch',
    'admin_path',
    'username',
    'password',
    'max_login_attempts',
    'api_token'
  ];

  for (const key of topKeys) {
    if (patch[key] !== undefined) {
      if ((key === 'password' || key === 'api_token') && patch[key] === '') {
        continue;
      }
      doc.set(key, patch[key]);
    }
  }

  if (patch.image_host && typeof patch.image_host === 'object') {
    const imgKeys = [
      'raw_secret_path',
      'pub_secret_path',
      'rename_alias_days',
      'trash_retention_days',
      ...IMAGE_PROCESSING_CONFIG_KEYS
    ];
    for (const k of imgKeys) {
      if (patch.image_host[k] !== undefined) {
        doc.setIn(['image_host', k], patch.image_host[k]);
      }
    }
  }

  if(patch.monitoring !== undefined) {
    validateMonitoring(patch.monitoring);
    if(patch.monitoring.enabled !== undefined)doc.setIn(['monitoring','enabled'],patch.monitoring.enabled);
    for(const key of MONITOR_SECTIONS)if(patch.monitoring.sections?.[key] !== undefined)doc.setIn(['monitoring','sections',key],patch.monitoring.sections[key]);
  }

  if (patch.console?.card_copy_format !== undefined) {
    if (!["raw", "webp", "markdown_raw", "markdown_webp"].includes(patch.console.card_copy_format)) throw new Error('Invalid card copy format');
    doc.setIn(['console', 'card_copy_format'], patch.console.card_copy_format);
  }

  if (patch.backup && typeof patch.backup === 'object') {
    const backupKeys = [
      'enabled',
      'frequency',
      'weekday',
      'monthday',
      'cron_expression',
      'retention',
      'schedule',
      'local_dir',
      'rclone_target',
      'bark_url'
    ];
    for (const k of backupKeys) {
      if (patch.backup[k] !== undefined) {
        if (k === 'enabled') {
          doc.setIn(['backup', k], patch.backup[k] !== false && patch.backup[k] !== 'false');
        } else if (k === 'retention') {
          doc.setIn(['backup', k], Math.max(1, Number(patch.backup[k]) || 7));
        } else {
          doc.setIn(['backup', k], String(patch.backup[k] ?? '').trim());
        }
      }
    }
  }

  const existingCfg = isConfigInitialized() ? normalizeParsedConfig(snapshot.parsed, false) : null;
  return { ...prepareRawConfigYaml(doc.toString(), existingCfg), sourceRevision: snapshot.revision };
}

function updateConfigPreservingComments(patch = {}) {
  return writePreparedConfig(prepareConfigPatch(patch));
}

module.exports = {
  ROOT_DIR,
  CONFIG_PATH,
  EXAMPLE_CONFIG_PATH,
  OFFICIAL_UPSTREAM_REPO,
  DATA_DIR,
  STORAGE_DIR,
  TRASH_DIR,
  UPLOAD_TMP_DIR,
  isConfigInitialized,
  initializeConfigFromSetup,
  getConfig,
  setConfigOverride,
  getRawConfigYaml,
  redactConfigForClient,
  configRevision,
  prepareEditorConfigYaml,
  configurationChanges,
  validateWatermarkImagePath,
  resolveWatermarkStyle,
  prepareRawConfigYaml,
  prepareConfigPatch,
  writePreparedConfig,
  saveRawConfigYaml,
  updateConfigPreservingComments,
  IMAGE_PROCESSING_CONFIG_KEYS,
  readJsonData,
  readCriticalJsonData,
  isRecord,
  dataRevision,
  writeJsonData
};
