const { app, BrowserWindow, ipcMain, powerMonitor, safeStorage, nativeImage, Tray, Menu } = require('electron');
const { autoUpdater } = require('electron-updater');
const fs = require('node:fs');
const path = require('node:path');
const { createAgentController } = require('./agent-core.cjs');

let mainWindow;
let tray;
let isQuitting = false;
const configPath = path.join(__dirname, 'agent-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const secureFile = () => path.join(app.getPath('userData'), 'agent-auth.bin');

const agent = createAgentController({
  firebaseApiKey: firebaseConfig.apiKey,
  readAuthBytes: () => {
    try {
      return fs.readFileSync(secureFile());
    } catch {
      return null;
    }
  },
  writeAuthBytes: (buf) => fs.writeFileSync(secureFile(), buf),
  isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
  encryptString: (s) => safeStorage.encryptString(s),
  decryptString: (b) => safeStorage.decryptString(b),
  fetchImpl: (...args) => fetch(...args),
  captureScreenshot: async () => {
    const screenshotDesktop = (await import('screenshot-desktop')).default;
    const raw = await screenshotDesktop({ format: 'jpg' });
    // Keep the Firestore fallback below its 1 MiB document limit.
    const image = nativeImage.createFromBuffer(raw);
    const resized = image.resize({ width: 1600, height: 900, quality: 'good' });
    let compressed = resized.toJPEG(55);
    if (compressed.length > 650 * 1024) compressed = resized.toJPEG(40);
    if (compressed.length > 650 * 1024) {
      compressed = image.resize({ width: 1280, height: 720, quality: 'good' }).toJPEG(32);
    }
    if (compressed.length > 650 * 1024) {
      throw new Error('Screenshot is too large after compression; capture was skipped safely.');
    }
    return compressed;
  },
  getActiveWindow: async () => {
    const activeWinModule = await import('active-win');
    return activeWinModule.default();
  },
  getIdleSeconds: () => powerMonitor.getSystemIdleTime(),
  onStatusUpdate: (payload) => {
    mainWindow?.webContents.send('agent:status-update', payload);
    updateTrayMenu();
  },
});

function updateTrayMenu() {
  if (!tray) return;
  const status = agent.getStatus();
  const running = status.state !== 'paused' && status.state !== 'auth_required';
  tray.setToolTip(running
    ? 'ACE HRMS Monitoring Agent — running in background'
    : 'ACE HRMS Monitoring Agent — stopped');
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: 'Open ACE HRMS Monitoring Agent',
      click: () => {
        if (!mainWindow || mainWindow.isDestroyed()) createWindow();
        mainWindow.show();
        mainWindow.focus();
      },
    },
    { type: 'separator' },
    {
      label: running ? 'Monitoring is running' : 'Monitoring is stopped',
      enabled: false,
    },
    {
      label: 'Stop Agent',
      enabled: running,
      click: () => {
        agent.stop();
        updateTrayMenu();
      },
    },
  ]));
}

function createTray() {
  // Small branded tray icon; the app remains visible in the Windows notification area.
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect x="1" y="1" width="30" height="30" rx="8" fill="#ff513f"/><path d="M16 6 27 26h-5l-2-4h-8l-2 4H5L16 6zm0 9-2.5 5h5L16 15z" fill="#fff"/></svg>';
  tray = new Tray(nativeImage.createFromDataURL('data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')));
  tray.setToolTip('ACE HRMS Monitoring Agent');
  tray.on('click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    mainWindow.show();
    mainWindow.focus();
  });
  updateTrayMenu();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 620,
    height: 660,
    minWidth: 500,
    minHeight: 580,
    title: 'ACE HRMS Monitoring Agent',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  agent.loadAuth();
  createWindow();
  createTray();
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => mainWindow?.webContents.send('agent:update-status', { state: 'checking' }));
  autoUpdater.on('update-available', (info) => mainWindow?.webContents.send('agent:update-status', { state: 'available', version: info.version }));
  autoUpdater.on('update-not-available', () => mainWindow?.webContents.send('agent:update-status', { state: 'current' }));
  autoUpdater.on('download-progress', (progress) => mainWindow?.webContents.send('agent:update-status', { state: 'downloading', percent: Math.round(progress.percent) }));
  autoUpdater.on('update-downloaded', (info) => mainWindow?.webContents.send('agent:update-status', { state: 'downloaded', version: info.version }));
  autoUpdater.on('error', (error) => mainWindow?.webContents.send('agent:update-status', { state: 'error', message: error.message }));
  if (app.isPackaged) setTimeout(() => autoUpdater.checkForUpdates().catch(() => {}), 8000);
});
// Closing the window hides the UI; it must not stop monitoring.
app.on('window-all-closed', () => {});
app.on('before-quit', () => {
  isQuitting = true;
  agent.stop();
  if (tray) {
    tray.destroy();
    tray = null;
  }
});

ipcMain.handle('agent:set-api', async (_event, nextUrl) => agent.setApiBase(nextUrl));
ipcMain.handle('agent:login', async (_event, creds) => agent.login(creds));
ipcMain.handle('agent:consent', async (_event, accepted) => agent.acceptConsent(accepted));
ipcMain.handle('agent:start', async () => {
  try {
    agent.start();
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});
ipcMain.handle('agent:stop', async () => {
  agent.stop();
  return { success: true };
});
ipcMain.handle('agent:withdraw', async () => agent.withdraw());
ipcMain.handle('agent:status', async () => agent.getStatus());

ipcMain.handle('agent:install-update', async () => { autoUpdater.quitAndInstall(); return { success: true }; });
