import { getTheme } from "../theme.mjs";
import { openImagePreview } from "./viewer.mjs";
import { mountClientIntegration } from "./operations.mjs";
import {
  schemas, sectionValues, sectionPatch, watermarkDefaults, watermarkStyles, watermarkStyleFields,
} from "./settings-schema.mjs";
import { t } from "../locale.mjs";
import {
  e,
  button,
  heading,
  notice,
  actions,
  confirm,
  toast,
  icon,
  dialog,
  copy,
} from "../ui.mjs";

function fieldHtml(def, value) {
  const attrs = `id="f_${e(def.key)}" name="${e(def.key)}" ${def.required ? "required" : ""}`;
  if(def.type==='checkbox')return `<div class="field monitor-option" data-field="${e(def.key)}"><label class="check"><input ${attrs} type="checkbox" ${value?'checked':''}><span>${e(t(def.label))}</span></label></div>`;
  const options = def.options?.map(([optionValue, label, disabled]) => `<option value="${e(optionValue)}"
    ${String(optionValue) === String(value) ? "selected" : ""} ${disabled ? "disabled" : ""}>${e(t(label))}</option>`).join("");
  const secret=def.type==='password';
  const input=`<input ${attrs} type="${def.type}" value="${e(value)}" ${secret?`autocomplete="${def.key==='password'?'new-password':'off'}" spellcheck="false" placeholder="${e(t('secretKeep'))}"`:""} ${def.min!=null?`min="${def.min}"`:""} ${def.max!=null?`max="${def.max}"`:""} ${def.step!=null?`step="${def.step}"`:""}>`;
  const toggle=secret?`<button type="button" class="secret-toggle" data-action="toggle-secret" data-key="${e(def.key)}" title="${e(t('btnShowSecret'))}" aria-label="${e(t('btnShowSecret'))} · ${e(t(def.label))}" aria-pressed="false">${icon('eye')}</button>`:"";
  const control=secret?`<div class="secret-control">${input}${toggle}</div>`:input;
  const test=def.key==='rclone_target'?button('testConnection','test-rclone'):def.key==='bark_url'?button('testPush','test-bark'):def.key==='api_token'?button('copyCurrentToken','copy-current-token','secondary','copy'):"";
  return `<div class="field" data-field="${e(def.key)}"><label for="f_${e(def.key)}">${e(t(def.label))}</label>${def.type==='select'?`<select ${attrs}>${options}</select>`:`<div class="input-row">${control}${test}</div>`}${def.help?`<small class="muted">${e(t(def.help))}</small>`:""}<span class="field-error" id="error_${e(def.key)}"></span></div>`;
}
const watermarkSamples = [
  ["light", "watermarkSampleLight"],
  ["dark", "watermarkSampleDark"],
];

function samplePreview(style) {
  return `<aside class="watermark-preview" data-preview-style="${style}" aria-label="${e(t("watermarkPreview"))}">
    <button type="button" class="watermark-sample-image" disabled
      aria-label="${e(t("largePreview"))}" title="${e(t("largePreview"))}">${icon("image")}</button>
    <div class="watermark-sample-switch" role="group" aria-label="${e(t("chooseSample"))}">
      ${watermarkSamples.map(([sample, label], index) => `
        <button type="button" class="watermark-sample-choice" data-preview-sample="${sample}" aria-pressed="${index === 0}">
          ${e(t(label))}
        </button>`).join("")}
    </div>
    <p class="muted" role="status"></p>
  </aside>`;
}

function watermarkHelpHtml(id, emoji, title, description, details) {
  return `<section class="watermark-help" aria-labelledby="${id}">
    <h4 id="${id}"><span aria-hidden="true">${emoji}</span> ${e(t(title))}</h4>
    <p>${e(t(description))}</p>
    ${details}
  </section>`;
}

function watermarkNotesHtml() {
  const commands = [
    ["Debian / Ubuntu", "apt install -y fonts-noto-cjk fonts-wqy-zenhei"],
    ["Alpine (Docker)", "apk add font-noto-cjk"],
  ];
  const urlHelp = watermarkHelpHtml("watermark-url-title", "🔗", "watermarkUrlTitle", "cardWmGuideDesc", `
    <ul class="watermark-url-guide">
      ${[...watermarkStyles, ["1", "watermarkForce"], ["0", "watermarkWithout"]].map(([value, label]) =>
        `<li><code>?wm=${value}</code><span>${e(t(label))}</span></li>`
      ).join("")}
    </ul>
    <p>
      ${e(t("watermarkUrlExample"))} <code>photo.jpg?wm=tile</code> · ${e(t("watermarkUrlAppend"))} <code>&amp;wm=tile</code>
    </p>
    <p>${e(t("watermarkUrlAliases"))}</p>`);
  const fontHelp = watermarkHelpHtml("watermark-font-title", "💡", "watermarkFontTipTitle", "watermarkFontTipDesc", `
    <ul class="watermark-font-commands">${commands.map(([platform, command]) => `
      <li class="watermark-cmd-row">
        <span class="watermark-cmd-label">${e(platform)}</span>
        <span class="watermark-cmd-code">
          <code>${e(command)}</code>
          <button type="button" class="icon-button" data-action="copy-font-cmd" data-cmd="${e(command)}"
            title="${e(t("copy"))}" aria-label="${e(t("copy"))} · ${e(platform)}">${icon("copy")}</button>
        </span>
      </li>`).join("")}</ul>`);
  return `<aside class="watermark-notes" aria-labelledby="watermark-notes-title">
    <h3 id="watermark-notes-title">${e(t("watermarkNotes"))}</h3>
    ${urlHelp}
    ${fontHelp}
  </aside>`;
}
function sectionFields(name,state,ctx, installedFonts) {
  const render=keys=>keys.map(key=>schemas[name].find(def=>def.key===key)).filter(Boolean).map(def=>fieldHtml(def,state.draft[def.key])).join('');
  const section=(title,keys,extra="",id="")=>`<section ${id?`id="${id}" `:""}class="panel form-section"><h2>${e(t(title))}</h2><div class="fields">${render(keys)}${extra}</div></section>`;
  if(name==='site') {
    const nav=`<nav class="settings-anchors" aria-label="${e(t('site'))}">${[['sec-identity','siteIdentity'],['sec-account','accountAccess'],['sec-links','fileLinks'],['sec-monitor','monitorTitle']].map(([id,key])=>`<a class="settings-anchor" href="#${id}" data-anchor="${id}">${e(t(key))}</a>`).join('')}</nav>`;
    return nav + section('siteIdentity',['site_name'], `<div class="field"><label for="appearance-select">${e(t('theme'))}</label><select id="appearance-select" data-theme-select>${[['auto','themeAuto'],['light','themeLight'],['dark','themeDark']].map(([value,label])=>`<option value="${value}" ${getTheme()===value?'selected':''}>${e(t(label))}</option>`).join('')}</select></div>${render(['language','port','base_url'])}`,'sec-identity') + section('accountAccess',['username','password','admin_path','max_login_attempts','api_token'],'','sec-account') + section('fileLinks',['raw_secret_path','pub_secret_path','card_copy_format','rename_alias_days','trash_retention_days'],'','sec-links') + `<section id="sec-monitor" class="panel form-section monitoring-settings"><h2>${e(t('monitorTitle'))}</h2><p class="muted">${e(t('monitorAccessHelp'))}</p><div class="fields">${render(['monitor_enabled'])}</div><div id="monitor-details"><h3>${e(t('monitorOutput'))}</h3><div class="monitor-options">${render(['monitor_service','monitor_resources','monitor_storage','monitor_files','monitor_backup'])}</div><div class="field monitor-endpoint"><label for="monitor-url">${e(t('monitorEndpoint'))}</label><div class="input-row"><input id="monitor-url" readonly value="${e(ctx.config.base_url+'/api/health')}">${button('copy','copy-monitor-url','secondary','copy')}</div><small class="muted">${e(t('monitorAuthHelp'))}</small></div><div class="monitor-preview-action">${button('monitorPreview','preview-monitor')}<small id="monitor-preview-hint" class="muted"></small></div></div></section>`;
  }
  if (name === "media") {
    const fields = defs => defs.map(def => {
      const value = state.draft[def.key];
      if (def.legacyKey !== "watermark_font") return fieldHtml(def, value);
      const options = [...def.options, ...installedFonts.map(({ id, label }) => [id, label])];
      if (value && !options.some(([id]) => id === value)) options.unshift([value, "watermarkUnavailableFont", true]);
      return fieldHtml({ ...def, options }, value);
    }).join("");
    const styleSections = watermarkStyles.map(([style, label]) => `
      <section class="watermark-style" aria-labelledby="watermark-style-${style}">
        <h3 id="watermark-style-${style}">${e(t(label))}</h3>
        <div class="watermark-style-layout">
          <div class="fields">${fields(watermarkStyleFields[style])}</div>
          ${samplePreview(style)}
        </div>
      </section>
    `).join("");
    return `
      <section class="panel form-section media-compression">
        <h2>${e(t("compression"))}</h2>
        <div class="fields">${fields(schemas.compression)}</div>
      </section>
      <section class="panel form-section watermark-panel">
        <h2>${e(t("watermark"))}</h2>
        <section class="watermark-style watermark-defaults" aria-labelledby="watermark-defaults-title">
          <h3 id="watermark-defaults-title">${e(t("watermarkDefaultSettings"))}</h3>
          <div class="fields">${fields(watermarkDefaults)}</div>
        </section>
        <div class="watermark-styles">${styleSections}</div>
        ${watermarkNotesHtml()}
      </section>`;
  }
  return `<div class="fields">${schemas[name].map(def=>fieldHtml(def,state.draft[def.key])).join('')}</div>`;
}

export async function mountSettings(ctx, root, route, signal) {
  const name = route.section;
  const isMedia = name === "media";
  await ctx.loadConfig();
  if (signal.aborted) return;
  const help = {
    general: "addressHelp",
    site: "connectionSettingsChange",
    security: "securityHelp",
    compression: "mediaHelp",
    watermark: "mediaHelp",
    backup: "backupHelp",
    advanced: "advancedHelp",
  }[name];
  if (name === "integration") return mountClientIntegration(ctx, root, signal);
  if (name === "advanced") return mountAdvanced(ctx, root, signal);
  if (name === "updates") return ctx.mountUpdates(root, signal);
  const { fonts } = isMedia ? await ctx.api.watermarkFonts(signal).catch(() => ({ fonts: [] })) : { fonts: [] };
  if (signal.aborted) return;
  const state = ctx.drafts.section(name, sectionValues(name, ctx.config));
  const stacked = name === "site" || name === "media";
  const formHtml = `<form id="section-form" class="${stacked ? "settings-form-stack" : "panel"}" novalidate>${name === "backup" ? `<h2>${e(t("backupSettings"))}</h2>` : ""}${sectionFields(name,state,ctx,fonts)}<div id="section-error" role="alert"></div><footer class="save-bar"><strong id="save-state"></strong><div class="actions">${button("discard", "discard")}<button class="button primary" type="submit" id="save-section">${e(t("save"))}</button></div></footer></form>`;
  root.innerHTML =
    heading(name, help) +
    `<div class="settings-layout${isMedia ? " media-settings-layout" : ""}"><div class="settings-content">${name === "backup" ? `<section class="panel" id="backup-runtime"></section>${formHtml}<section class="panel restore-guide"><h2>${e(t("restoreGuide"))}</h2><p>${e(t("restorePlain"))}</p></section>` : formHtml}</div></div>`;
  if (name === "site") {
    for (const link of root.querySelectorAll("[data-anchor]")) {
      link.addEventListener("click", (ev) => {
        ev.preventDefault();
        root.querySelector(`#${link.dataset.anchor}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }
  let schedulePreview = () => {};
  const form = root.querySelector("#section-form");
  let lastEditedControl;
  const sync = () => {
    const dirtySet = new Set(ctx.drafts.dirtyKeys?.(name) || []);
    for (const def of schemas[name]) {
      const wrap = form.querySelector(`[data-field="${def.key}"]`);
      const visible = !def.when || def.when(state.draft);
      wrap.hidden = !visible;
      wrap.classList.toggle("is-dirty", visible && dirtySet.has(def.key));
      wrap.querySelector("input,select").disabled = !visible || state.saving;
    }
    if(name==='site') {
      form.querySelector('#monitor-details').hidden=!state.draft.monitor_enabled;
      form.querySelector('[data-action="preview-monitor"]').disabled=state.saving || ctx.drafts.dirty(name) || !ctx.config.monitoring?.enabled;
      form.querySelector('#monitor-preview-hint').textContent=ctx.drafts.dirty(name)?t('monitorSaveFirst'):'';
    }
    const pending = state.saving || ctx.drafts.dirty(name);
    const saveBar = form.querySelector(".save-bar");
    if (isMedia && pending) saveBar.classList.add("preserve-save-space");
    if (pending || !isMedia) {
      root.querySelector("#save-state").textContent = t(state.saving ? "saving" : pending ? "unsaved" : "");
    }
    saveBar.hidden = !pending;
    root.querySelector("#save-section").disabled =
      state.saving || !ctx.drafts.dirty(name);
    root.querySelector('[data-action="discard"]').disabled =
      state.saving || !ctx.drafts.dirty(name);
  };
  form.addEventListener(
    "input",
    (event) => {
      const def = schemas[name].find((f) => f.key === event.target.name);
      if (!def) return;
      lastEditedControl = event.target;
      const raw = event.target.type==='checkbox'?event.target.checked:event.target.value;
      ctx.drafts.edit(
        name,
        def.key,
        def.boolean
          ? def.type==='checkbox' ? raw : raw === "true"
          : def.type === "number" || def.numeric
            ? raw === ""
              ? ""
              : Number(raw)
            : raw,
      );
      sync();
      schedulePreview(def.key);
    },
    { signal },
  );
  form.addEventListener("change", () => sync(), { signal });
  form.addEventListener(
    "submit",
    async (event) => {
      event.preventDefault();
      if (state.saving || !form.reportValidity()) return;
      const sensitiveKeys = name === 'site'
        ? ['username','password','api_token','admin_path','max_login_attempts','base_url','port','raw_secret_path','pub_secret_path']
        : name === 'general' ? ['base_url','port','raw_secret_path','pub_secret_path'] : [];
      if (name === 'security' || sensitiveKeys.some(key => state.draft[key] !== state.baseline[key])) {
        if (!(await confirm(t(name), t('connectionSettingsChange')))) return;
      }
      const active = document.activeElement;
      const focusTarget = isMedia && (active?.id === "save-section" ? lastEditedControl : active);
      state.saving = true;
      sync();
      root.querySelector("#section-error").textContent = "";
      try {
        const session = ctx.sessionVersion;
        const data = await ctx.api.save(sectionPatch(name, state.draft, state.baseline), ctx.configRevision);
        ctx.acceptConfig(data, name, session);
        toast(t("configSaved"));
        ctx.drafts.accept(name, sectionValues(name, data.config));
        if (data.adminPathChanged) {
          location.assign("/" + data.newAdminPath + "#/settings/site");
          return;
        }
        await ctx.refreshStatus();
        ctx.invalidateFiles();
        if (signal.aborted) return;
        if (!isMedia) {
          ctx.render();
          return;
        }
        // Keep the mounted form and previews so saving cannot reset scroll or sample selection.
        for (const { key } of schemas.media) {
          const control = form.elements.namedItem(key);
          const savedValue = String(state.draft[key] ?? "");
          if (control.value !== savedValue) {
            control.value = savedValue;
            schedulePreview(key);
          }
        }
      } catch (error) {
        if (!signal.aborted) {
          const isConflict = error.message === "CONFIG_CHANGED";
          const message = isConflict ? t("rawStale") : error.message;
          const reloadBtn = isConflict
            ? `<div class="actions"><button type="button" class="button quiet" data-action="reload-latest">${e(t("reloadLatest"))}</button></div>`
            : "";
          const errEl = root.querySelector("#section-error");
          errEl.innerHTML = notice(message, "danger") + reloadBtn;
          const btn = errEl.querySelector('[data-action="reload-latest"]');
          if (btn) {
            btn.onclick = async () => {
              btn.disabled = true;
              try {
                await ctx.reloadConfig();
                if (!signal.aborted) ctx.render();
              } catch (reloadErr) {
                btn.disabled = false;
                if (!signal.aborted) toast(reloadErr.message);
              }
            };
          }
        }
      } finally {
        state.saving = false;
        if (!signal.aborted) {
          sync();
          if (focusTarget?.isConnected && document.activeElement === document.body) {
            focusTarget.focus({ preventScroll: true });
          }
        }
      }
    },
    { signal },
  );
  actions(
    root,
    {
      discard: () => {
        ctx.drafts.discard(name);
        ctx.render();
      },
      "toggle-secret": async (target) => {
        const input = root.querySelector(`#f_${target.dataset.key}`);
        if (target.dataset.key === 'api_token') {
          if (input.type === 'password' && !state.draft.api_token) {
            const result = await ctx.api.config(true);
            if (signal.aborted) return;
            if (!state.draft.api_token) input.value = result.config.api_token || '';
          } else if (input.type !== 'password' && !state.draft.api_token) input.value = '';
        }
        input.type = input.type === "password" ? "text" : "password";
        const revealed=input.type!=="password",label=t(revealed?"btnHideSecret":"btnShowSecret");
        target.innerHTML=icon(revealed?"eyeOff":"eye");
        target.setAttribute("title",label);
        target.setAttribute("aria-label",label+" · "+t(schemas[name].find(def=>def.key===target.dataset.key).label));
        target.setAttribute("aria-pressed",String(revealed));
      },
      "copy-current-token": async () => {
        const result = await ctx.api.config(true);
        if (!signal.aborted) await copy(result.config.api_token);
      },
      'copy-monitor-url':()=>copy(ctx.config.base_url+'/api/health'),
      'preview-monitor':async()=>{
        const result=await ctx.api.healthPreview({signal});
        if(!signal.aborted)await dialog(t('monitorPreview'),`<p class="muted">${e(t('monitorPreviewHelp'))} · HTTP ${e(result.httpStatus)}</p><pre class="code-panel monitor-json">${e(JSON.stringify(result.data,null,2))}</pre>`,{symbol:"status"});
      },
      "test-rclone": async () => {
        if (!state.draft.rclone_target) throw new Error(t("required"));
        await ctx.api.testBackup("rclone", state.draft.rclone_target);
        toast(t("connected"));
      },
      "test-bark": async () => {
        if (!state.draft.bark_url) throw new Error(t("required"));
        await ctx.api.testBackup("bark", state.draft.bark_url);
        toast(t("completed"));
      },
      "copy-font-cmd": async (target) => {
        const cmd = target?.dataset?.cmd;
        if (cmd) await copy(cmd);
      },
    },
    signal,
  );
  sync();
  if (ctx.highlightDirty) {
    ctx.highlightDirty = false;
    const firstDirty = form.querySelector(".field.is-dirty");
    if (firstDirty) {
      firstDirty.scrollIntoView?.({ behavior: "smooth", block: "center" });
      for (const el of form.querySelectorAll(".field.is-dirty")) {
        el.classList.add("is-dirty-pulse");
        setTimeout(() => el.classList.remove("is-dirty-pulse"), 1800);
      }
    }
  }
  if (name === "backup")
    ctx.mountBackup(root.querySelector("#backup-runtime"), signal);
  if (isMedia) schedulePreview = mountWatermarkPreviews(ctx, root, state, signal);
}

function mountWatermarkPreviews(ctx, root, state, signal) {
  let queue = Promise.resolve();
  const previews = watermarkStyles.map(([style]) => {
    const card = root.querySelector(`[data-preview-style="${style}"]`);
    const buttons = card.querySelectorAll("[data-preview-sample]");
    const output = card.querySelector(".watermark-sample-image");
    const status = card.querySelector('[role="status"]');
    let selection = watermarkSamples[0];
    let revision = 0;
    let timer;
    let objectUrl;
    let previewBlob;
    let previewLabel;

    const refresh = (delay = 0) => {
      const current = ++revision;
      clearTimeout(timer);
      status.textContent = t("renderingPreview");
      status.classList.add("sr-only");
      output.setAttribute("aria-busy", "true");
      timer = setTimeout(() => {
        queue = queue.then(async () => {
          if (signal.aborted || current !== revision) return;
          const [sample, label] = selection;
          const { image_host: imageHost } = sectionPatch("media", state.draft, state.baseline);
          imageHost.watermark_type = style;
          imageHost.watermark_enable = true;
          try {
            const blob = await ctx.api.previewDraft({ sample, image_host: imageHost }, signal);
            if (signal.aborted || current !== revision) return;
            if (objectUrl) URL.revokeObjectURL(objectUrl);
            previewBlob = blob;
            previewLabel = t(label);
            objectUrl = URL.createObjectURL(blob);
            output.innerHTML = `<img src="${e(objectUrl)}" alt="${e(previewLabel)}">`;
            output.disabled = false;
            status.textContent = imageHost.enable_optimization ? "" : t("optimizationOff");
            status.classList.toggle("sr-only", imageHost.enable_optimization);
          } catch (error) {
            if (!signal.aborted && current === revision) {
              if (objectUrl) URL.revokeObjectURL(objectUrl);
              objectUrl = undefined;
              previewBlob = undefined;
              output.disabled = true;
              output.innerHTML = icon("image");
              status.textContent = error.message;
              status.classList.remove("sr-only");
            }
          } finally {
            if (!signal.aborted && current === revision) output.removeAttribute("aria-busy");
          }
        });
      }, delay);
    };

    output.addEventListener("click", () => {
      if (previewBlob) openImagePreview({ src: previewBlob, filename: previewLabel, signal, compact: true });
    }, { signal });
    buttons.forEach((button, index) => button.addEventListener("click", () => {
      const sample = watermarkSamples[index];
      if (sample === selection && (objectUrl || output.hasAttribute("aria-busy"))) return;
      selection = sample;
      for (const option of buttons) option.setAttribute("aria-pressed", String(option === button));
      refresh();
    }, { signal }));
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }, { once: true });
    refresh();
    return { style, refresh };
  });

  return key => {
    const shared = key === "watermark_auto_contrast" || schemas.compression.some(def => def.key === key);
    for (const { style, refresh } of previews) {
      if (shared || watermarkStyleFields[style].some(def => def.key === key)) refresh(450);
    }
  };
}

async function mountAdvanced(ctx, root, signal) {
  const state=ctx.drafts.section('advanced',{raw:ctx.rawYaml,revision:ctx.configRevision});
  root.innerHTML=heading('advanced')+`<div class="settings-content"><form class="panel configuration-editor" id="yaml-form"><div class="editor-heading"><span class="editor-filename">config.yaml</span><p>${e(t('configEditorHelp'))}</p></div><label class="sr-only" for="rawYamlEditor">${e(t('advanced'))}</label><textarea id="rawYamlEditor" name="raw" class="code-editor" spellcheck="false" aria-describedby="yaml-error">${e(state.draft.raw)}</textarea><p class="editor-secret-note">${e(t('credentialsManagedIn'))}<a href="#/settings/site">${e(t('site'))}</a>${e(t('credentialsManagedAfter'))}</p><div id="yaml-error" role="alert"></div><footer class="save-bar"><span id="yaml-state"></span><div class="actions">${button('reloadConfigFile','reload-latest')}${button('discard','discard')}${button('saveConfigFile','validate','primary')}</div></footer></form></div>`;
  const editor=root.querySelector('#rawYamlEditor');
  let reloading=false;
  const sync=()=>{
    if(signal.aborted)return;const dirty=ctx.drafts.dirty('advanced');
    const busy=Boolean(state.saving)||reloading;
    editor.disabled=busy;
    root.querySelector('[data-action="validate"]').disabled=busy||!dirty;
    root.querySelector('[data-action="reload-latest"]').disabled=busy;
    root.querySelector('[data-action="discard"]').hidden=!dirty;
    root.querySelector('[data-action="discard"]').disabled=busy;
    root.querySelector('#yaml-state').textContent=reloading?t('loading'):state.saving?t('saving'):'';
  };
  editor.addEventListener('input',()=>{ctx.drafts.edit('advanced','raw',editor.value);editor.removeAttribute('aria-invalid');root.querySelector('#yaml-error').replaceChildren();sync();},{signal});
  const fieldName=key=>{
    const leaf=key.split('.').at(-1), def=Object.values(schemas).flat().find(def=>def.key===leaf);
    return def?t(def.label):t(key);
  };
  const valueText=value=>value===null?t('notSet'):typeof value==='boolean'?t(value?'enabled':'disabled'):typeof value==='object'?JSON.stringify(value):String(value);
  const errorText=error=>{
    if(error.details?.code==='CONFIG_INVALID')return t('configFileUnavailable');
    if(error.message==='EDIT_CREDENTIALS_IN_SECURITY')return t('credentialsEditorError');
    if(error.message==='CONFIG_CHANGED')return t('rawStale');
    const line=error.details?.line;
    if(line){
      const code=error.details.code;
      const reason=t(code==='DUPLICATE_KEY'?'yamlDuplicate':code==='MISSING_CHAR'?'yamlMissingChar':code==='TAB_AS_INDENT'?'yamlTabs':'yamlFormatError');
      const start=editor.value.split('\n').slice(0,line-1).reduce((total,value)=>total+value.length+1,0);
      editor.focus();editor.setSelectionRange(start,start+(editor.value.split('\n')[line-1]?.length||0));
      return t('yamlLineError',{line,reason});
    }
    return error.message;
  };
  const reloadLatest=async(askToReplace)=>{
    if(state.saving||reloading)return;
    reloading=true;sync();
    try {
      if(askToReplace && ctx.drafts.dirty('advanced')) {
        const accepted=await dialog(t('replaceConfigDraftTitle'),`<p>${e(t('replaceConfigDraftHelp'))}</p>`,{submit:t('reloadConfigFile'),cancel:t('backToEdit'),symbol:'settings'});
        if(!accepted||signal.aborted)return;
      }
      await ctx.reloadConfig();
      if(signal.aborted)return;
      ctx.drafts.accept('advanced',{raw:ctx.rawYaml,revision:ctx.configRevision});
      ctx.rawStale=false;ctx.render();
    } catch(error) {
      if(!signal.aborted)root.querySelector('#yaml-error').innerHTML=notice(errorText(error),'danger');
    } finally {reloading=false;sync();}
  };
  if(ctx.rawStale)root.querySelector('#yaml-error').innerHTML=notice(t('rawStale'),'danger');
  actions(root,{
    'reload-latest':()=>reloadLatest(true),
    discard:()=>reloadLatest(false),
    validate:async()=>{
      if(state.saving||reloading)return;state.saving=true;sync();
      const error=root.querySelector('#yaml-error');error.replaceChildren();
      try{
        if(ctx.rawStale)throw new Error('CONFIG_CHANGED');
        if(Object.keys(schemas).some(name=>ctx.drafts.dirty(name)))throw new Error(t('rawConflict'));
        const session=ctx.sessionVersion;
        const preview=await ctx.api.validateRaw(state.draft.raw,state.draft.revision);if(signal.aborted)return;
        if(preview.changes?.length){
          const accepted=await dialog(t('reviewConfigChanges'),`<ul class="config-changes">${preview.changes.map(change=>`<li><strong>${e(fieldName(change.key))}</strong><div><span>${e(valueText(change.before))}</span><span aria-label="${e(t('changesTo'))}">→</span><span>${e(valueText(change.after))}</span></div></li>`).join('')}</ul>${preview.changes.some(change=>['admin_path','username','base_url','port'].includes(change.key))?notice(t('connectionSettingsChange'),'warning'):''}`,{submit:t('confirmSave'),cancel:t('backToEdit'),symbol:"settings"});
          if(!accepted || signal.aborted)return;
        }
        const result=await ctx.api.saveRaw(state.draft.raw,state.draft.revision);
        ctx.acceptConfig(result,'advanced',session);ctx.drafts.accept('advanced',{raw:result.rawYaml,revision:result.revision});ctx.rawStale=false;
        ctx.invalidateFiles();await ctx.refreshStatus();toast(t('rawSaved'));
        if(result.adminPathChanged)location.assign('/'+result.newAdminPath+'#/settings/advanced');else ctx.render();
      }catch(err){if(!signal.aborted){if(err.message==='CONFIG_CHANGED')ctx.rawStale=true;editor.disabled=false;editor.setAttribute('aria-invalid','true');error.innerHTML=notice(errorText(err),'danger');}}
      finally{state.saving=false;sync();}
    }
  },signal);sync();
}
