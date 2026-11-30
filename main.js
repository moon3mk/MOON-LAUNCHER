const { app, BrowserWindow, ipcMain, safeStorage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const SERVER_URL = (process.env.MOON_SERVER_URL || 'http://192.168.100.16:8080').replace(/\/+$/, '');
const TOKEN_FILE = () => path.join(app.getPath('userData'), 'moon-license.dat');
const DEVICE_FILE = () => path.join(app.getPath('userData'), 'moon-device.id');

let win;
let deviceId;
let publicKey;
let licenseSessionActive = false;

async function api(endpoint, body) {
  const response = await fetch(SERVER_URL + endpoint, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000)
  });

  let data;
  try { data = await response.json(); }
  catch { throw new Error('Invalid response from license server'); }

  if (!response.ok) {
    throw new Error(data.error || `HTTP ${response.status}: License server rejected the request`);
  }
  return data;
}

async function getPublicKey() {
  if (!publicKey) {
    const data = await api('/api/public-key');
    if (!data.public_key) throw new Error('Server public key is missing');

    publicKey = crypto.createPublicKey({
      key: Buffer.from(data.public_key, 'base64'),
      format: 'der',
      type: 'spki'
    });
  }
  return publicKey;
}

function decodeBase64Url(value) {
  return Buffer.from(value, 'base64url');
}

async function verifyToken(token) {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return false;

    const payloadBytes = decodeBase64Url(parts[0]);
    const signature = decodeBase64Url(parts[1]);
    const key = await getPublicKey();

    if (!crypto.verify(null, payloadBytes, key, signature)) return false;

    const payload = JSON.parse(payloadBytes.toString('utf8'));
    if (payload.v !== 1 || payload.device !== deviceId) return false;
    if (payload.exp !== 0 && payload.exp <= Math.floor(Date.now() / 1000)) return false;

    return true;
  } catch {
    return false;
  }
}

function clearToken() {
  try { fs.rmSync(TOKEN_FILE(), { force: true }); } catch {}
}

function notify(status) {
  if (win && !win.isDestroyed()) {
    win.webContents.send('license:changed', status);
  }
}

async function checkLicense() {
  return {
    active: false,
    message: 'Enter your license key to activate this session.'
  };
}

ipcMain.handle('license:activate', async (_event, code) => {
  licenseSessionActive = false;
  try {
    if (typeof code !== 'string' || !code.trim()) {
      throw new Error('Please enter your activation key.');
    }

    await getPublicKey();

    const result = await api('/api/activate', {
      code: code.trim(),
      device_id: deviceId
    });

    if (!result.ok || !result.token || !await verifyToken(result.token)) {
      throw new Error('License token signature verification failed.');
    }

    const heartbeat = await api('/api/heartbeat', {
      token: result.token,
      device_id: deviceId
    });

    if (heartbeat.active !== true) {
      throw new Error(heartbeat.error || 'Subscription is not active.');
    }

    const status = {
      active: true,
      message: 'LICENSE ACTIVE • DEVICE VERIFIED'
    };
    licenseSessionActive = true;
    notify(status);
    return status;
  } catch (error) {
    return { active: false, message: error.message || 'Activation failed.' };
  }
});

ipcMain.handle('license:status', async () => {
  const status = await checkLicense();
  return status;
});


function isFabric12111(root) {
  try {
    const versions = path.join(root, 'versions');
    if (!fs.existsSync(versions)) return false;
    for (const entry of fs.readdirSync(versions, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = path.join(versions, entry.name, entry.name + '.json');
      if (!fs.existsSync(file)) continue;
      try {
        const v = JSON.parse(fs.readFileSync(file, 'utf8'));
        const text = JSON.stringify(v);
        if (
          /fabric-loader/i.test(v.id || entry.name) &&
          /1\.21\.11/.test((v.id || '') + ' ' + (v.inheritsFrom || '') + ' ' + entry.name) &&
          /net\.fabricmc:fabric-loader/.test(text)
        ) return true;
      } catch {}
    }
  } catch {}
  try {
    const pack = JSON.parse(fs.readFileSync(path.join(root, 'mmc-pack.json'), 'utf8'));
    const c = pack.components || [];
    return c.some(x => x.uid === 'net.minecraft' && x.version === '1.21.11') &&
           c.some(x => x.uid === 'net.fabricmc.fabric-loader');
  } catch {}
  return false;
}

function findFabricInstances() {
  const appdata = process.env.APPDATA || '';
  const candidates = new Set();
  const add = p => {
    if (!p || !fs.existsSync(p)) return;
    const full = path.resolve(p);
    if (isFabric12111(full)) candidates.add(full);
  };
  add(path.join(appdata, '.minecraft'));

  for (const base of [
    path.join(appdata, 'ModrinthApp', 'profiles'),
    path.join(appdata, 'com.modrinth.theseus', 'profiles')
  ]) {
    try {
      for (const d of fs.readdirSync(base, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const profile = path.join(base, d.name);
        add(profile);
        add(path.join(profile, '.minecraft'));
        add(path.join(profile, 'minecraft'));
      }
    } catch {}
  }
  return [...candidates];
}

ipcMain.handle('client:prepare', async () => {
  try {
    if (!licenseSessionActive) {
      throw new Error('Activate your subscription first.');
    }

    const source = app.isPackaged
      ? path.join(process.resourcesPath, 'client')
      : path.join(__dirname, 'client');

    const modFile = path.join(source, 'MOON-CLIENT-1.0.0.jar');
    const apiFile = path.join(source, 'Fabric-API-0.139.0+1.21.11.jar');

    if (!fs.existsSync(modFile) || !fs.existsSync(apiFile)) {
      throw new Error('MOON3MK client files are missing.');
    }

    const hash = crypto.createHash('sha256')
      .update(fs.readFileSync(modFile)).digest('hex');

    if (hash !== '6fbd4f0d4199db19f8ebfdc059732d6469f9ab48cac79b424e40be87241e84e7') {
      throw new Error('Client file verification failed.');
    }

    let roots = findFabricInstances();
    let selected = null;

    if (roots.length === 1) {
      selected = roots[0];
    } else if (roots.length > 1) {
      const choice = await dialog.showMessageBox(win, {
        type: 'question',
        title: 'MOON3MK - Select Minecraft',
        message: 'Choose your Fabric 1.21.11 game instance:',
        buttons: [...roots, 'Cancel'],
        cancelId: roots.length
      });
      if (choice.response < roots.length) selected = roots[choice.response];
    }

    if (!selected && roots.length === 0) {
      const choice = await dialog.showOpenDialog(win, {
        title: 'Select Minecraft instance folder',
        properties: ['openDirectory']
      });
      if (!choice.canceled && choice.filePaths[0]) {
        selected = choice.filePaths[0];
      }
    }

    if (!selected) return { ok: false, message: 'No Minecraft folder selected.' };
    if (!isFabric12111(selected)) {
      throw new Error('This folder does not contain a Fabric 1.21.11 instance. Install Fabric 1.21.11 first.');
    }

    const mods = path.join(selected, 'mods');
    fs.mkdirSync(mods, { recursive: true });

    fs.copyFileSync(modFile, path.join(mods, 'MOON-CLIENT-1.0.0.jar'));

    const apiDestination = path.join(mods, 'Fabric-API-0.139.0+1.21.11.jar');
    if (!fs.existsSync(apiDestination)) {
      fs.copyFileSync(apiFile, apiDestination);
    }

    if (win && !win.isDestroyed()) win.hide();

    return {
      ok: true,
      message: 'MOON3MK installed. Open your Minecraft launcher and start Fabric 1.21.11.',
      folder: selected
    };
  } catch (error) {
    return { ok: false, message: error.message || 'Installation failed.' };
  }
});


ipcMain.on('app:quit', () => app.quit());

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 850,
    minWidth: 360,
    minHeight: 600,
    backgroundColor: '#090711',
    autoHideMenuBar: true,
    title: 'MOON3MK PREMIUM',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });

  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('closed', () => { win = null; });
}

app.whenReady().then(async () => {
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });

  if (fs.existsSync(DEVICE_FILE())) {
    deviceId = fs.readFileSync(DEVICE_FILE(), 'utf8').trim();
  }

  if (!deviceId || deviceId.length < 16) {
    deviceId = crypto.randomUUID() + crypto.randomUUID();
    fs.writeFileSync(DEVICE_FILE(), deviceId, { mode: 0o600 });
  }

  createWindow();

});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
