const { forecastBackup } = require('./backup-schedule');
const fs = require('node:fs');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const YAML = require('yaml');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { ROOT_DIR, CONFIG_PATH, DATA_DIR, STORAGE_DIR, UPLOAD_TMP_DIR, getConfig, readCriticalJsonData, dataRevision, writeJsonData } = require('./config');
const { openPrivateFile, ensurePrivateFile, writePrivateFile } = require('./private-files');
const { appendAuditLog } = require('./audit');
const { mutateAssets } = require('../modules/image-host/mutation-queue');

const execFileAsync = promisify(execFile);

let activeBackupJob = null;

function resolveBackupDir(configuredDir) {
  if (!configuredDir || typeof configuredDir !== 'string' || !configuredDir.trim()) {
    return path.join(DATA_DIR, 'backups');
  }
  const trimmed = configuredDir.trim();
  if (path.isAbsolute(trimmed)) {
    return path.normalize(trimmed);
  }
  return path.resolve(ROOT_DIR, trimmed);
}

function formatBackupTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const hh = pad(date.getHours());
  const mm = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  return `${y}${m}${d}-${hh}${mm}${ss}`;
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return (bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 2) + ' ' + units[i];
}

function validateSafeBarkUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Bark URL 格式无效');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Bark URL 仅支持 http 或 https 协议');
  }
  if (!parsed.hostname) {
    throw new Error('Bark URL 缺少主机名');
  }
  return parsed.href.replace(/\/+$/, '');
}

function assertSafeRcloneTarget(target) {
  const cleanTarget = String(target || '').trim();
  if (!cleanTarget) {
    throw new Error('请填写有效的 rclone 远程备份目标，例如 remote:backups');
  }
  if (cleanTarget.startsWith('-')) {
    throw new Error('Rclone 目标路径不能以 "-" 开头');
  }
  return cleanTarget;
}

async function sendBarkNotification({ barkUrl, title, body, isError = false }) {
  if (!barkUrl || typeof barkUrl !== 'string' || !barkUrl.trim()) {
    return { skipped: true, reason: 'Bark URL not configured' };
  }

  let cleanUrl;
  try {
    cleanUrl = validateSafeBarkUrl(barkUrl.trim());
  } catch (err) {
    console.warn('[Backup] Blocked unsafe Bark URL:', err.message);
    return { success: false, error: err.message };
  }

  const payload = {
    title: title || 'File Master 通知',
    body: body || '',
    group: 'File Master',
    badge: isError ? 1 : undefined,
    level: isError ? 'timeSensitive' : 'active'
  };

  try {
    const res = await fetch(cleanUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    });

    if (!res.ok) {
      // Fallback for servers that only accept GET: https://api.day.app/KEY/title/body
      const getUrl = `${cleanUrl}/${encodeURIComponent(payload.title)}/${encodeURIComponent(payload.body)}?group=${encodeURIComponent('File Master')}`;
      const getRes = await fetch(getUrl, {
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
      });
      if (!getRes.ok) {
        throw new Error(`Bark HTTP ${getRes.status}: ${getRes.statusText}`);
      }
    }
    return { success: true };
  } catch (err) {
    console.error('[Backup] Bark notification failed:', err.message);
    return { success: false, error: err.message };
  }
}

const RCLONE_CHECK_TIMEOUT_MS = 15000;
const RCLONE_CHECK_ATTEMPTS = 2;

async function probeRclone({ timeoutMs = RCLONE_CHECK_TIMEOUT_MS, attempts = RCLONE_CHECK_ATTEMPTS } = {}) {
  const maxAttempts = Math.max(1, Number(attempts) || 1);
  let lastResult = { available: false, installed: false, code: 'ERROR', reason: 'rclone check failed' };

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await execFileAsync('rclone', ['version'], { timeout: timeoutMs });
      return { available: true, installed: true, code: null, reason: null };
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return { available: false, installed: false, code: 'ENOENT', reason: 'rclone not installed' };
      }

      const timedOut = Boolean(err && (err.killed || err.code === 'ETIMEDOUT' || err.signal === 'SIGTERM'));
      if (timedOut) {
        lastResult = {
          available: false,
          installed: true,
          code: 'ETIMEDOUT',
          reason: `rclone version timed out after ${timeoutMs}ms`
        };
        if (attempt < maxAttempts) continue;
        return lastResult;
      }

      const detail = String(err?.stderr || err?.message || 'rclone check failed').trim();
      return {
        available: false,
        installed: true,
        code: err?.code || 'ERROR',
        reason: detail
      };
    }
  }

  return lastResult;
}

async function checkRcloneInstalled(options) {
  const probe = await probeRclone(options);
  return probe.available;
}

async function testBarkNotification(barkUrl) {
  if (!barkUrl || !barkUrl.trim()) {
    throw new Error('请提供有效的 Bark 推送地址');
  }
  const res = await sendBarkNotification({
    barkUrl,
    title: 'File Master 测试通知',
    body: `这是一条来自 File Master 服务端的测试提醒。网络连通正常！\n测试时间: ${new Date().toLocaleString()}`,
    isError: false
  });
  if (!res.success) {
    throw new Error(res.error || '推送失败，请检查 Bark URL 是否正确');
  }
  return { success: true, message: 'Bark 测试推送已送达！' };
}

async function testRcloneTarget(target) {
  const cleanTarget = assertSafeRcloneTarget(target);
  const probe = await probeRclone();
  if (!probe.available) {
    if (!probe.installed) {
      throw new Error('服务器未检测到 rclone 命令行工具。请确认在服务器终端已安装 rclone。');
    }
    throw new Error(`Rclone 环境检测失败: ${probe.reason}`);
  }

  try {
    // Try to ensure directory exists or list it
    await execFileAsync('rclone', ['mkdir', cleanTarget], { timeout: 15000 });
    const { stdout } = await execFileAsync('rclone', ['lsjson', cleanTarget, '--max-depth', '1'], { timeout: 15000 });
    return {
      success: true,
      message: `连通成功！目标路径 [${cleanTarget}] 正常可用。`,
      filesCount: JSON.parse(stdout || '[]').length
    };
  } catch (err) {
    throw new Error(`Rclone 连通失败: ${err.message}`);
  }
}

function getLocalBackupFiles(backupDir) {
  if (!fs.existsSync(backupDir)) return [];
  try {
    const files = fs.readdirSync(backupDir);
    return files
      .filter((f) => f.startsWith('filemaster-') && f.endsWith('.tar.gz'))
      .map((f) => {
        const fullPath = path.join(backupDir, f);
        const st = fs.lstatSync(fullPath);
        if (!st.isFile() || fullPath === activeBackupJob?.archivePath) return null;
        ensurePrivateFile(fullPath);
        return {
          filename: f,
          path: fullPath,
          size: st.size,
          sizeFormatted: formatBytes(st.size),
          mtime: st.mtimeMs,
          createdAt: new Date(st.mtimeMs).toISOString()
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

function rotateLocalBackups(backupDir, retentionLimit) {
  const files = getLocalBackupFiles(backupDir);
  const deleted = [];
  if (files.length > retentionLimit) {
    const toDelete = files.slice(retentionLimit);
    for (const f of toDelete) {
      try {
        fs.unlinkSync(f.path);
        deleted.push(f.filename);
      } catch (err) {
        console.warn(`[Backup] Failed to remove expired backup ${f.filename}:`, err.message);
      }
    }
  }
  return { kept: Math.min(files.length, retentionLimit), deleted };
}

function executeRcloneWithProgress(args, logStep, timeoutMs = 20 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    const child = spawn('rclone', args);
    let stdout = '';
    let stderr = '';
    let timer = null;

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch {}
        reject(new Error(`rclone operation timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
    }

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (const line of lines) {
        if (line.includes('Transferred:') || line.includes('ETA') || line.includes('%')) {
          logStep(`[Rclone] ${line}`);
        }
      }
    });

    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        const errMsg = stderr.trim() || `rclone process exited with code ${code}`;
        reject(new Error(errMsg));
      }
    });
  });
}

async function syncAndRotateRclone(archivePath, rcloneTarget, retentionLimit, logStep) {
  const cleanTarget = assertSafeRcloneTarget(rcloneTarget);
  logStep(`[Rclone] Uploading ${path.basename(archivePath)} to ${cleanTarget}...`);

  await executeRcloneWithProgress([
    'copy',
    archivePath,
    cleanTarget,
    '--stats=5s',
    '--stats-one-line'
  ], logStep, 20 * 60 * 1000);
  logStep(`[Rclone] Upload completed successfully.`);

  // Rotate remote backups if retention limit is specified
  try {
    const { stdout } = await execFileAsync('rclone', [
      'lsjson',
      cleanTarget,
      '--include',
      'filemaster-*.tar.gz'
    ], { timeout: 30000 });

    const remoteFiles = JSON.parse(stdout || '[]');
    // Sort by ModTime descending
    remoteFiles.sort((a, b) => new Date(b.ModTime).getTime() - new Date(a.ModTime).getTime());

    if (remoteFiles.length > retentionLimit) {
      const expired = remoteFiles.slice(retentionLimit);
      logStep(`[Rclone] Cleaning up ${expired.length} expired remote backup(s)...`);
      for (const ef of expired) {
        const remoteFilePath = `${cleanTarget.replace(/\/+$/, '')}/${ef.Path}`;
        try {
          await execFileAsync('rclone', ['deletefile', remoteFilePath], { timeout: 15000 });
          logStep(`[Rclone] Removed remote backup: ${ef.Path}`);
        } catch (delErr) {
          logStep(`[Rclone] Warning: failed to delete remote ${ef.Path}: ${delErr.message}`);
        }
      }
    }
  } catch (rotErr) {
    logStep(`[Rclone] Remote retention cleanup note: ${rotErr.message}`);
  }
}

function isSubpathOrSame(targetPath, basePath) {
  const rel = path.relative(path.resolve(basePath), path.resolve(targetPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function validateBackupLocalDir(localDir) {
  const resolved = path.resolve(localDir);
  const forbiddenExact = [
    path.resolve(ROOT_DIR),
    path.resolve(DATA_DIR),
    path.resolve(STORAGE_DIR)
  ];
  if (forbiddenExact.includes(resolved) || isSubpathOrSame(resolved, path.join(STORAGE_DIR, 'raw'))) {
    throw new Error('backup.local_dir 不能指向根目录、data 根目录或 storage/raw 目录');
  }
}

function copyFileOrHardlinkSync(src, dest, hardlink = false) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (hardlink) {
    try {
      fs.linkSync(src, dest);
      return;
    } catch (err) {
      if (err.code !== 'EXDEV' && err.code !== 'EPERM' && err.code !== 'EACCES') {
        throw err;
      }
    }
  }
  fs.copyFileSync(src, dest);
}

function copyDirFilteredSync(srcDir, destDir, shouldExclude, { hardlinkFiles = false } = {}) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (shouldExclude(srcPath, entry.name, entry)) continue;
    if (entry.isDirectory()) {
      copyDirFilteredSync(srcPath, destPath, shouldExclude, { hardlinkFiles });
    } else if (entry.isFile()) {
      copyFileOrHardlinkSync(srcPath, destPath, hardlinkFiles);
    }
  }
}

async function performBackup({ manual = false } = {}) {
  if (activeBackupJob) {
    throw new Error('备份任务正在进行中，请稍候...');
  }

  const previous = readBackupState();
  const statusRevision = dataRevision('backup_status');
  const lastSuccessAt = previous?.lastSuccessAt ||
    (previous?.success && previous.rcloneSuccess !== false ? previous.completedAt : null);
  const recordStatus = value => {
    // Do not overwrite corruption or an external replacement introduced mid-job.
    readBackupState();
    if (dataRevision('backup_status') !== statusRevision) {
      throw Object.assign(new Error('Backup state changed during this job; inspect backup_status.json before retrying'),
        { status: 503, code: 'STATE_CHANGED' });
    }
    writeJsonData('backup_status', value);
  };
  const cfg = getConfig();
  const backupCfg = cfg.backup || {};
  const retentionLimit = Math.max(1, Number(backupCfg.retention) || 7);
  const localDir = resolveBackupDir(backupCfg.local_dir);
  validateBackupLocalDir(localDir);
  const rcloneTarget = (backupCfg.rclone_target || '').trim();
  const barkUrl = (backupCfg.bark_url || '').trim();

  const startedAt = Date.now();
  const logs = [];
  const logStep = (msg) => {
    const entry = `[${new Date().toLocaleTimeString('en-US', { hour12: false })}] ${msg}`;
    logs.push(entry);
    if (activeBackupJob) {
      activeBackupJob.currentStep = msg;
    }
    console.log(`[Backup] ${msg}`);
  };

  activeBackupJob = {
    startedAt,
    manual,
    currentStep: `Starting ${manual ? 'manual' : 'scheduled'} full backup...`,
    logs
  };

  let snapshotDir = null;
  let archiveWorkDir = null;
  try {
    logStep(`Starting ${manual ? 'manual' : 'scheduled'} full backup...`);
    fs.mkdirSync(localDir, { recursive: true });

    let snapBaseDir = os.tmpdir();
    try {
      fs.mkdirSync(UPLOAD_TMP_DIR, { recursive: true });
      snapBaseDir = UPLOAD_TMP_DIR;
    } catch {}
    snapshotDir = fs.mkdtempSync(path.join(snapBaseDir, 'fm-backup-snap-'));

    const defaultBackupsDir = path.resolve(path.join(DATA_DIR, 'backups'));
    const resolvedLocalDir = path.resolve(localDir);
    const relBackupDir = isSubpathOrSame(resolvedLocalDir, ROOT_DIR)
      ? path.relative(ROOT_DIR, resolvedLocalDir).split(path.sep).join('/')
      : '';
    const shouldExcludeFromSnapshot = (srcPath, entryName) => {
      if (entryName.endsWith('.tmp')) return true;
      const resolvedSrc = path.resolve(srcPath);
      if (resolvedSrc === defaultBackupsDir || resolvedSrc === resolvedLocalDir) return true;
      return false;
    };

    const targets = await mutateAssets(async () => {
      const staged = [];

      let snapshotCfg = getConfig();
      if (fs.existsSync(CONFIG_PATH) && fs.statSync(CONFIG_PATH).isFile()) {
        const rawConfigText = fs.readFileSync(CONFIG_PATH, 'utf8');
        const destConfigPath = path.join(snapshotDir, 'config.yaml');
        fs.mkdirSync(path.dirname(destConfigPath), { recursive: true });
        writePrivateFile(destConfigPath, rawConfigText);
        staged.push('config.yaml');
        try {
          const parsed = YAML.parse(rawConfigText);
          if (parsed && typeof parsed === 'object') snapshotCfg = parsed;
        } catch {}
      }

      const rootFileCandidates = new Set([
        'config.example.yaml',
        'wm-light.png',
        'wm-dark.png',
        'watermark.png',
        'watermark-dark.png'
      ]);
      try {
        if (snapshotCfg.image_host?.watermark_image) {
          const rel = path.relative(ROOT_DIR, path.resolve(ROOT_DIR, snapshotCfg.image_host.watermark_image));
          if (!rel.startsWith('..') && !path.isAbsolute(rel)) rootFileCandidates.add(rel);
        }
        if (snapshotCfg.image_host?.watermark_image_dark) {
          const rel = path.relative(ROOT_DIR, path.resolve(ROOT_DIR, snapshotCfg.image_host.watermark_image_dark));
          if (!rel.startsWith('..') && !path.isAbsolute(rel)) rootFileCandidates.add(rel);
        }
      } catch {}

      for (const cand of rootFileCandidates) {
        const srcPath = path.join(ROOT_DIR, cand);
        if (fs.existsSync(srcPath) && fs.statSync(srcPath).isFile()) {
          copyFileOrHardlinkSync(srcPath, path.join(snapshotDir, cand), false);
          staged.push(cand);
        }
      }

      if (fs.existsSync(DATA_DIR)) {
        copyDirFilteredSync(DATA_DIR, path.join(snapshotDir, 'data'), shouldExcludeFromSnapshot, { hardlinkFiles: false });
        staged.push('data');
      }

      const rawStorageDir = path.join(STORAGE_DIR, 'raw');
      if (fs.existsSync(rawStorageDir)) {
        copyDirFilteredSync(rawStorageDir, path.join(snapshotDir, 'storage', 'raw'), shouldExcludeFromSnapshot, { hardlinkFiles: true });
        staged.push('storage/raw');
      }

      return staged;
    });

    if (targets.length === 0) {
      throw new Error('未在磁盘上找到可备份的有效目标目录');
    }

    const timestamp = formatBackupTimestamp(new Date());
    const archiveFilename = `filemaster-full-${timestamp}-${randomUUID()}.tar.gz`;
    const archivePath = path.join(localDir, archiveFilename);

    // Pass a securely opened descriptor to tar. No public-readable interval and
    // no child-process reopening of an attacker-controlled temporary pathname.
    archiveWorkDir = fs.mkdtempSync(path.join(localDir, '.fm-archive-'));
    activeBackupJob.archivePath = path.join(archiveWorkDir, 'archive.tmp');
    const archiveFd = openPrivateFile(activeBackupJob.archivePath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL);
    logStep(`Targets (${targets.length}): ${targets.join(', ')}`);
    const tarExcludes = ['--exclude=data/backups', '--exclude=*.tmp'];
    if (relBackupDir) tarExcludes.push(`--exclude=${relBackupDir}`);
    const tarArgs = ['-czf', '-', ...tarExcludes, '-C', snapshotDir, ...targets];
    const hasCpulimit = process.platform === 'linux' && (fs.existsSync('/usr/bin/cpulimit') || fs.existsSync('/bin/cpulimit'));
    logStep(`Packing into ${archiveFilename} (gzip=-1, priority=low${hasCpulimit ? ', cpulimit=50%' : ''})...`);
    const cmd = hasCpulimit ? 'cpulimit' : (process.platform === 'win32' ? 'tar' : 'nice');
    const args = hasCpulimit
      ? ['-q', '-l', '50', '-f', '--', 'nice', '-n', '19', 'tar', ...tarArgs]
      : (process.platform === 'win32' ? tarArgs : ['-n', '19', 'tar', ...tarArgs]);
    try {
      await new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { timeout: 30 * 60 * 1000,
          env: { ...process.env, GZIP: '-1' }, stdio: ['ignore', archiveFd, 'pipe'] });
        let stderr = '';
        child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-65536); });
        child.on('error', reject);
        child.on('close', (code, signal) => code === 0 ? resolve() :
          reject(new Error(`Archive command failed (${signal || code}): ${stderr.trim()}`)));
      });
    } finally { fs.closeSync(archiveFd); }

    if (fs.existsSync(archivePath)) throw new Error('Backup archive already exists; refusing to replace it');
    fs.renameSync(activeBackupJob.archivePath, archivePath);
    if (!fs.existsSync(archivePath)) {
      throw new Error('创建归档文件失败，未生成压缩包');
    }

    const stat = fs.statSync(archivePath);
    const archiveSize = stat.size;
    const formattedSize = formatBytes(archiveSize);
    const durationSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    logStep(`Archive created: ${archivePath} (${formattedSize}, ${durationSec}s).`);

    // Rotate local backups
    const rotation = rotateLocalBackups(localDir, retentionLimit);
    const prunedHint = rotation.deleted.length ? ` (removed: ${rotation.deleted.join(', ')})` : '';
    logStep(`Local retention (limit ${retentionLimit}): kept ${rotation.kept}, pruned ${rotation.deleted.length}${prunedHint}.`);

    let rcloneSuccess = null;
    let rcloneError = null;

    if (rcloneTarget) {
      const rcloneProbe = await probeRclone();
      if (rcloneProbe.available) {
        try {
          await syncAndRotateRclone(archivePath, rcloneTarget, retentionLimit, logStep);
          rcloneSuccess = true;
        } catch (rErr) {
          rcloneSuccess = false;
          rcloneError = rErr.message;
          logStep(`[Rclone] Upload failed: ${rErr.message}`);
        }
      } else if (!rcloneProbe.installed) {
        rcloneSuccess = false;
        rcloneError = '服务器未安装 rclone 命令行工具';
        logStep(`[Rclone] Skipped upload: rclone not installed`);
      } else {
        rcloneSuccess = false;
        rcloneError = `rclone 检测异常: ${rcloneProbe.reason}`;
        logStep(`[Rclone] Skipped upload: ${rcloneProbe.reason}`);
      }
    }

    // Bark notification
    let barkSuccess = null;
    if (barkUrl) {
      const targetHint = rcloneTarget
        ? (rcloneSuccess ? `已同步至: ${rcloneTarget}` : `⚠️ 同步失败: ${rcloneError}`)
        : `本地保存: ${localDir}`;
      const barkBody = `归档大小: ${formattedSize}\n耗时: ${durationSec}s\n${targetHint}\n本地保留最近 ${retentionLimit} 份`;
      const barkRes = await sendBarkNotification({
        barkUrl,
        title: '✅ File Master 备份成功',
        body: barkBody,
        isError: false
      });
      barkSuccess = barkRes.success;
      logStep(`Bark notification ${barkRes.success ? 'delivered' : 'failed: ' + barkRes.error}`);
    }

    const result = {
      success: true,
      archiveFilename,
      archivePath,
      archiveSize,
      archiveSizeFormatted: formattedSize,
      durationMs: Date.now() - startedAt,
      durationSec,
      retentionLimit,
      rcloneTarget: rcloneTarget || null,
      rcloneSuccess,
      rcloneError,
      barkSuccess,
      completedAt: new Date().toISOString(),
      logs
    };

    result.lastSuccessAt = rcloneSuccess !== false ? result.completedAt : lastSuccessAt;
    recordStatus(result);
    appendAuditLog({
      action: 'automated_backup',
      mode: manual ? 'manual' : 'scheduled',
      archiveFilename,
      size: archiveSize,
      durationSec,
      rcloneSuccess
    });

    return result;
  } catch (err) {
    const durationSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    logStep(`Backup failed: ${err.message}`);

    const failureRecord = {
      success: false,
      error: err.message,
      durationMs: Date.now() - startedAt,
      durationSec,
      completedAt: new Date().toISOString(),
      logs
    };

    failureRecord.lastSuccessAt = lastSuccessAt;
    recordStatus(failureRecord);

    if (barkUrl) {
      sendBarkNotification({
        barkUrl,
        title: '⚠️ File Master 备份失败',
        body: `备份执行异常: ${err.message}\n耗时: ${durationSec}s`,
        isError: true
      }).catch(() => {});
    }

    throw err;
  } finally {
    try {
      if (snapshotDir) fs.rmSync(snapshotDir, { recursive: true, force: true });
    } finally {
      try { if (archiveWorkDir) fs.rmSync(archiveWorkDir, { recursive: true, force: true }); }
      finally { activeBackupJob = null; }
    }
  }
}

function readBackupState() {
  return readCriticalJsonData('backup_status', null);
}

// Monitoring deliberately excludes logs, archive paths and remote credentials.
function getBackupMonitorState() {
  const cfg=getConfig().backup || {};
  // Keep malformed state distinguishable from "never run" so health reports
  // backup_unavailable, while reusing centralized private-file handling.
  const last=readBackupState();
  const status=activeBackupJob ? 'running' : cfg.enabled===false ? 'disabled' : !last ? 'never_run' : last.success===false ? 'failed' : last.rcloneSuccess===false ? 'partial' : last.success===true ? 'success' : 'unknown';
  const iso=value=>value && Number.isFinite(new Date(value).getTime()) ? new Date(value).toISOString():null;
  return {enabled:cfg.enabled!==false, status, isRunning:Boolean(activeBackupJob),
    lastResult:!last?null:last.success===false?'failed':last.rcloneSuccess===false?'partial':last.success===true?'success':'unknown',
    lastCompletedAt:iso(last?.completedAt),
    lastSuccessAt:iso(last?.lastSuccessAt || (last?.success && last.rcloneSuccess!==false?last.completedAt:null)),
    nextRunAt:cfg.enabled===false?null:iso(forecastBackup(cfg).nextRunAt)};
}

function getBackupStatus() {
  const cfg = getConfig();
  const backupCfg = cfg.backup || {};
  const localDir = resolveBackupDir(backupCfg.local_dir);
  const status = readBackupState();
  const localBackups = getLocalBackupFiles(localDir);

  const isBackingUp = activeBackupJob !== null;
  return {
    ...forecastBackup(backupCfg),
    config: {
      enabled: backupCfg.enabled !== false,
      frequency: backupCfg.frequency || 'daily',
      schedule: String(backupCfg.schedule || '03:00'),
      weekday: Number(backupCfg.weekday ?? 0),
      monthday: Number(backupCfg.monthday ?? 1),
      cron_expression: backupCfg.cron_expression || '',
      retention: Math.max(1, Number(backupCfg.retention) || 7),
      local_dir: backupCfg.local_dir || './data/backups',
      resolved_dir: localDir,
      rclone_target: backupCfg.rclone_target || '',
      bark_url: backupCfg.bark_url || ''
    },
    lastBackup: status,
    localBackupsCount: localBackups.length,
    recentBackups: localBackups.slice(0, 5),
    isBackingUp,
    currentStep: activeBackupJob ? activeBackupJob.currentStep : '',
    liveLogs: activeBackupJob ? activeBackupJob.logs : (status?.logs || [])
  };
}

function listBackupArchives() {
  return getLocalBackupFiles(resolveBackupDir(getConfig().backup?.local_dir))
    .map(({filename, size, createdAt}) => ({filename, size, createdAt}));
}
function resolveBackupArchive(filename) {
  if (typeof filename !== 'string' || !/^filemaster-[a-zA-Z0-9_.-]+\.tar\.gz$/.test(filename) || path.basename(filename) !== filename) return null;
  if (!listBackupArchives().some(file => file.filename === filename)) return null;
  return path.join(resolveBackupDir(getConfig().backup?.local_dir), filename);
}

module.exports = {
  getBackupMonitorState,
  performBackup,
  listBackupArchives,
  resolveBackupArchive,
  sendBarkNotification,
  testBarkNotification,
  testRcloneTarget,
  probeRclone,
  checkRcloneInstalled,
  getBackupStatus,
  resolveBackupDir,
  isBackupInProgress: () => activeBackupJob !== null
};

