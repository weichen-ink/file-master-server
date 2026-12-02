const field = (key, label, type = "text", extra = {}) => ({
  key,
  label,
  type,
  ...extra,
});
const select = (key, label, options, extra) =>
  field(key, label, "select", { options, ...extra });
const bool = (key, label, extra) =>
  select(
    key,
    label,
    [
      [true, "statusOn"],
      [false, "statusOff"],
    ],
    { boolean: true, ...extra },
  );
const number = (key, label, min, max, step = 1, extra) =>
  field(key, label, "number", { min, max, step, ...extra });

export const watermarkStyles = [
  ["image", "optWatermarkImg"],
  ["text", "optWatermarkText"],
  ["tile", "optWatermarkTile"],
];

const styleField = (style, def) => {
  const suffix = def.key.slice("watermark_".length);
  return {
    ...def,
    key: `watermark_${style}_${suffix === "text" ? "content" : suffix}`,
    legacyKey: def.key,
  };
};
const position = select("watermark_pos", "lblWatermarkPos", [
  ["bottom-right", "optPosBottomRight"],
  ["bottom-left", "optPosBottomLeft"],
  ["top-right", "optPosTopRight"],
  ["top-left", "optPosTopLeft"],
  ["center", "optPosCenter"],
]);
const scale = number("watermark_scale", "lblWatermarkScale", 0.01, 1, 0.01, { required: true });
const margin = number("watermark_margin", "lblWatermarkMargin", 0, 10000, 1, { required: true });
const opacity = number("watermark_opacity", "lblWatermarkOpacity", 0.1, 1, 0.01, { required: true });
const minWidth = number("watermark_min_width", "lblWatermarkMinWidth", 0, 100000, 1, { required: true });
const positionedFields = [position, scale, opacity, margin, minWidth];
const textFields = [
  field("watermark_text", "lblWatermarkText"),
  select("watermark_font", "lblWatermarkFont", [["system", "optFontSystem"]]),
  field("watermark_color", "lblWatermarkColorLight"),
  field("watermark_color_dark", "lblWatermarkColorDark"),
];

export const watermarkDefaults = [
  bool("watermark_enable", "lblWatermarkEnable"),
  select("watermark_type", "lblWatermarkType", watermarkStyles),
  bool("watermark_auto_contrast", "lblWatermarkAutoContrast"),
];
export const watermarkStyleFields = {
  image: [
    field("watermark_image", "lblWatermarkImageLight"),
    field("watermark_image_dark", "lblWatermarkImageDark"),
    ...positionedFields.map(def => styleField("image", def)),
  ],
  text: [...textFields, ...positionedFields].map(def => styleField("text", def)),
  tile: [
    ...textFields.map(def => styleField("tile", def)),
    select("watermark_tile_density", "lblWatermarkTileDensity", [
      ["sparse", "optTileDensitySparse"],
      ["normal", "optTileDensityNormal"],
      ["dense", "optTileDensityDense"],
    ], { defaultValue: "normal" }),
    ...[opacity, minWidth].map(def => styleField("tile", def)),
  ],
};

export const schemas = {
  general: [
    select("language", "lblServerLanguage", [
      ["zh", "optLangZh"],
      ["en", "optLangEn"],
    ]),
    select("card_copy_format", "cardCopyFormat", [
      ["raw", "rawLink"],
      ["webp", "webpLink"],
      ["markdown_raw", "markdownRaw"],
      ["markdown_webp", "markdownWebp"],
    ]),
    field("site_name", "lblSiteName", "text", { required: true }),
    field("base_url", "lblBaseUrl", "url", { required: true }),
    number("port", "lblPort", 1, 65535),
    field("raw_secret_path", "lblRawSecretPath", "text", { required: true, help: "rawSecretPathHelp" }),
    field("pub_secret_path", "lblPubSecretPath", "text", { required: true, help: "pubSecretPathHelp" }),
    number("rename_alias_days", "renameAliasDays", 1, 365, 1, {help:"renameAliasDaysHelp"}),
    number("trash_retention_days", "trashRetentionDays", 0, 3650, 1, {help:"trashRetentionDaysHelp"}),
  ],
  security: [
    field("username", "lblUsername", "text", { required: true }),
    field("password", "loginPassword", "password"),
    field("admin_path", "lblAdminPath", "text", { required: true }),
    number("max_login_attempts", "lblMaxLoginAttempts", 1, 100),
    field("api_token", "lblApiToken", "password"),

  ],
  media: [
    bool("enable_optimization", "lblEnableOptimization"),
    number("webp_quality", "lblWebpQuality", 10, 100, 1, {
      when: (d) => d.enable_optimization,
    }),
    number("max_width", "lblMaxWidth", 0, 100000, 1, {
      when: (d) => d.enable_optimization,
    }),
    ...watermarkDefaults,
    ...Object.values(watermarkStyleFields).flat(),
  ],
  backup: [
    bool("enabled", "lblBackupEnabled"),
    select("frequency", "lblBackupFrequency", [
      ["daily", "optFreqDaily"],
      ["hourly_12", "optFreq12h"],
      ["hourly_6", "optFreq6h"],
      ["hourly_4", "optFreq4h"],
      ["hourly_2", "optFreq2h"],
      ["hourly_1", "optFreqHourly"],
      ["interval_2d", "optFreq2d"],
      ["interval_3d", "optFreq3d"],
      ["weekly", "optFreqWeekly"],
      ["monthly", "optFreqMonthly"],
      ["cron", "optFreqCron"],
    ]),
    field("schedule", "lblBackupBaseTime", "time", {
      when: (d) => d.frequency !== "cron",
      required: true,
    }),
    select(
      "weekday",
      "lblWeekday",
      [
        "weekdaySun",
        "weekdayMon",
        "weekdayTue",
        "weekdayWed",
        "weekdayThu",
        "weekdayFri",
        "weekdaySat",
      ].map((label, i) => [i, label]),
      { numeric: true, when: (d) => d.frequency === "weekly" },
    ),
    number("monthday", "lblMonthday", 1, 31, 1, {
      when: (d) => d.frequency === "monthly",
    }),
    field("cron_expression", "lblCronExpression", "text", {
      when: (d) => d.frequency === "cron",
      required: true,
    }),
    number("retention", "lblBackupRetention", 1, 100),
    field("local_dir", "lblBackupLocalDir", "text", { required: true }),
    field("rclone_target", "lblBackupRclone", "text", {help:"backupRemoteHelp"}),
    field("bark_url", "lblBackupBark", "password"),
  ],
  monitoring: [
    field('monitor_enabled','monitorEnabled','checkbox',{boolean:true}),
    ...['service','resources','storage','files','backup'].map(key=>field('monitor_'+key,'monitor_'+key,'checkbox',{boolean:true,when:d=>d.monitor_enabled})),
  ],
  updates: [
    bool("mirror_enabled", "enableUpdateProxy"),
    select("mirror_preset", "mirrorSource", [
      ["", "mirrorDirect"],
      ["https://ghproxy.net/", "ghproxy.net"],
      ["https://gh-proxy.com/", "gh-proxy.com"],
      ["https://mirror.ghproxy.com/", "mirror.ghproxy.com"],
      ["custom", "mirrorCustom"],
    ]),
    field("upstream_mirror", "mirrorUrl", "url", {
      when: (d) => d.mirror_preset === "custom",
    }),
  ],
};
schemas.compression = schemas.media.filter(
  (def) => !def.key.startsWith("watermark_"),
);
schemas.watermark = schemas.media.filter((def) =>
  def.key.startsWith("watermark_"),
);
schemas.site = [...schemas.general, ...schemas.security, ...schemas.monitoring];
export function sectionValues(name, cfg) {
  const source = ["media", "compression", "watermark"].includes(name)
    ? cfg.image_host
    : name === "backup"
      ? cfg.backup
      : cfg;
  const result = Object.fromEntries(
    (schemas[name] || []).map(({ key, type, boolean, numeric, options, defaultValue, legacyKey }) => [
      key,
      source?.[key] ?? source?.[legacyKey] ?? defaultValue ??
        (boolean
          ? false
          : type === "number"
            ? 0
            : numeric
              ? 0
              : (options?.[0]?.[0] ?? "")),
    ]),
  );
  if (["general", "site"].includes(name))
    Object.assign(result, {
      raw_secret_path: cfg.image_host.raw_secret_path,
      pub_secret_path: cfg.image_host.pub_secret_path,
      card_copy_format: cfg.console?.card_copy_format || "raw",
      rename_alias_days: cfg.image_host.rename_alias_days ?? 7,
      trash_retention_days: cfg.image_host.trash_retention_days ?? 0,
    });
  if(name==='site') {
    result.monitor_enabled=cfg.monitoring?.enabled===true;
    for(const key of ['service','resources','storage','files','backup'])result['monitor_'+key]=cfg.monitoring?.sections?.[key] ?? key==='service';
  }
  if (name === "updates") {
    result.mirror_enabled = Boolean(cfg.upstream_mirror);
    result.mirror_preset = !cfg.upstream_mirror ? "https://ghproxy.net/" : [
      "https://ghproxy.net/", "https://gh-proxy.com/", "https://mirror.ghproxy.com/",
    ].includes(cfg.upstream_mirror) ? cfg.upstream_mirror : "custom";
  }
  if (["security", "site"].includes(name))
    Object.assign(result, {password: "", api_token: ""});
  return result;
}
export function sectionPatch(name, values, baseline) {
  const allowed = Object.fromEntries(
    schemas[name]
      .filter(({ key, legacyKey }) => !legacyKey || !baseline || values[key] !== baseline[key])
      .map(({ key }) => [key, values[key]]),
  );
  if (["media", "compression", "watermark"].includes(name))
    return { image_host: allowed };
  if (name === "backup") return { backup: allowed };
  if (["general", "site"].includes(name)) {
    const { raw_secret_path, pub_secret_path, card_copy_format, rename_alias_days, trash_retention_days, ...base } =
      allowed;
    const monitoringKeys=Object.keys(base).filter(key=>key.startsWith('monitor_'));
    if(name==='site' && monitoringKeys.some(key=>base[key]!==undefined)) {
      base.monitoring={enabled:base.monitor_enabled,sections:Object.fromEntries(['service','resources','storage','files','backup'].filter(key=>base['monitor_'+key]!==undefined).map(key=>[key,base['monitor_'+key]]))};
    }
    for(const key of monitoringKeys)delete base[key];
    if (!base.password) delete base.password;
    if (!base.api_token) delete base.api_token;
    return {
      ...base,
      console: { card_copy_format },
      image_host: { raw_secret_path, pub_secret_path, ...(rename_alias_days===undefined ? {} : {rename_alias_days}), ...(trash_retention_days===undefined ? {} : {trash_retention_days}) },
    };
  }
  if (name === "security") {
    const base = { ...allowed };
    if (!base.password) delete base.password;
    if (!base.api_token) delete base.api_token;
    return base;
  }
  if (name === "updates")
    return {
      upstream_mirror: allowed.mirror_enabled === false ? "" :
        allowed.mirror_preset === "custom"
          ? allowed.upstream_mirror
          : allowed.mirror_preset,
    };
  return allowed;
}
