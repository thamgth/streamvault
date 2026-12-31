import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function getFolderPresets(defaultDownloadsDir) {
  const home = os.homedir();
  const isMac = process.platform === 'darwin';
  const videosLabel = isMac ? 'Vidéos (Movies)' : 'Vidéos';
  const videosDir = path.join(home, isMac ? 'Movies' : 'Videos');
  return [
    { id: 'default', label: 'Dossier StreamVault', path: path.resolve(defaultDownloadsDir) },
    { id: 'downloads', label: 'Téléchargements', path: path.join(home, 'Downloads') },
    { id: 'videos', label: videosLabel, path: videosDir },
    { id: 'desktop', label: 'Bureau', path: path.join(home, 'Desktop') }
  ];
}

export async function validateAndEnsureDirectory(dirPath) {
  const raw = String(dirPath || '').trim().replace(/^["']|["']$/g, '');
  if (!raw) {
    throw new Error('Veuillez indiquer un chemin de dossier valide.');
  }
  if (!path.isAbsolute(raw)) {
    throw new Error('Veuillez indiquer un chemin absolu (ex. C:\\Users\\...\\Videos).');
  }
  const resolved = path.resolve(raw);
  await fsp.mkdir(resolved, { recursive: true });
  const stat = await fsp.stat(resolved);
  if (!stat.isDirectory()) {
    throw new Error('Le chemin indiqué ne correspond pas à un dossier.');
  }
  // Verify write permission with a tiny probe file
  const probe = path.join(resolved, `.streamvault-write-test-${Date.now()}`);
  try {
    await fsp.writeFile(probe, 'ok', 'utf8');
    await fsp.unlink(probe);
  } catch {
    throw new Error(`Impossible d’écrire dans le dossier « ${resolved} ». Vérifiez les permissions.`);
  }
  return resolved;
}

export class SettingsStore {
  constructor({ dataDir, defaultDownloadsDir }) {
    this.dataDir = dataDir;
    this.defaultDownloadsDir = path.resolve(defaultDownloadsDir);
    this.filePath = path.join(dataDir, 'settings.json');
    this.data = {
      downloadsDir: this.defaultDownloadsDir,
      askBeforeDownload: false
    };
  }

  async init() {
    await fsp.mkdir(this.dataDir, { recursive: true });
    await fsp.mkdir(this.defaultDownloadsDir, { recursive: true });
    try {
      const raw = await fsp.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.downloadsDir === 'string' && path.isAbsolute(parsed.downloadsDir)) {
          this.data.downloadsDir = path.resolve(parsed.downloadsDir);
        }
        if (typeof parsed.askBeforeDownload === 'boolean') {
          this.data.askBeforeDownload = parsed.askBeforeDownload;
        }
      }
    } catch {
      // First launch — keep defaults
    }
  }

  getPublicState() {
    return {
      downloadsDir: this.data.downloadsDir,
      defaultDownloadsDir: this.defaultDownloadsDir,
      askBeforeDownload: this.data.askBeforeDownload,
      presets: getFolderPresets(this.defaultDownloadsDir)
    };
  }

  async update(patch = {}) {
    if (patch.downloadsDir !== undefined) {
      this.data.downloadsDir = await validateAndEnsureDirectory(patch.downloadsDir);
    }
    if (typeof patch.askBeforeDownload === 'boolean') {
      this.data.askBeforeDownload = patch.askBeforeDownload;
    }
    await this.save();
    return this.getPublicState();
  }

  async resetDownloadsDir() {
    this.data.downloadsDir = this.defaultDownloadsDir;
    await fsp.mkdir(this.defaultDownloadsDir, { recursive: true });
    await this.save();
    return this.getPublicState();
  }

  async save() {
    const tmp = `${this.filePath}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    await fsp.rename(tmp, this.filePath);
  }
}

export async function openNativeFolderPicker(initialDir = '') {
  if (process.platform === 'win32') {
    const safeInitial = initialDir && path.isAbsolute(initialDir) ? initialDir : os.homedir();
    const psScript = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$dlg.Description = "Choisissez le dossier de téléchargement StreamVault"',
      '$dlg.ShowNewFolderButton = $true',
      `if (Test-Path -LiteralPath ${JSON.stringify(safeInitial).replace(/"/g, "'")}) { $dlg.SelectedPath = ${JSON.stringify(safeInitial).replace(/"/g, "'")} }`,
      '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }',
      '$res = $dlg.ShowDialog($owner)',
      '$owner.Dispose()',
      'if ($res -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }'
    ].join('; ');

    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-STA', '-WindowStyle', 'Hidden', '-Command', psScript],
        { timeout: 120000, windowsHide: true }
      );
      const selected = String(stdout || '').trim();
      return selected ? { selected: path.resolve(selected), cancelled: false } : { selected: null, cancelled: true };
    } catch (err) {
      throw new Error('Impossible d’ouvrir le sélecteur de dossier Windows. Vous pouvez saisir le chemin manuellement.');
    }
  }

  if (process.platform === 'darwin') {
    const safeInitial = initialDir && path.isAbsolute(initialDir) ? initialDir : os.homedir();
    const escaped = safeInitial.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const script = [
      'try',
      `  set defaultLoc to POSIX file "${escaped}"`,
      '  set chosen to choose folder with prompt "Choisissez le dossier de téléchargement StreamVault" default location defaultLoc',
      '  return POSIX path of chosen',
      'on error number -128',
      '  return ""',
      'end try'
    ].join('\n');
    try {
      const { stdout } = await execFileAsync('osascript', ['-e', script], { timeout: 120000 });
      const selected = String(stdout || '').trim();
      return selected ? { selected: path.resolve(selected), cancelled: false } : { selected: null, cancelled: true };
    } catch {
      try {
        const { stdout } = await execFileAsync(
          'osascript',
          ['-e', 'POSIX path of (choose folder with prompt "Choisissez le dossier de téléchargement StreamVault")'],
          { timeout: 120000 }
        );
        const selected = String(stdout || '').trim();
        return selected ? { selected: path.resolve(selected), cancelled: false } : { selected: null, cancelled: true };
      } catch {
        return { selected: null, cancelled: true };
      }
    }
  }

  throw new Error('Le sélecteur natif est disponible sous Windows/macOS. Saisissez le chemin du dossier manuellement.');
}
