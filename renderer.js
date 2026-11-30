const keyInput = document.getElementById('licenseKey');
const statusText = document.getElementById('status');
const activateBtn = document.getElementById('activateBtn');
const playBtn = document.getElementById('playBtn');

function goTo(id) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
}

function showStatus(status) {
  statusText.textContent = status.message || (status.active ? 'LICENSE ACTIVE' : 'NOT ACTIVATED');
  playBtn.disabled = !status.active;
  document.getElementById('licenseStatus')?.replaceChildren(
    document.createTextNode(status.active ? 'ACTIVATED' : 'NOT ACTIVATED')
  );
}

activateBtn.addEventListener('click', async () => {
  const key = keyInput.value.trim();

  if (!key) {
    statusText.textContent = 'Please enter your activation key.';
    keyInput.focus();
    return;
  }

  activateBtn.disabled = true;
  statusText.textContent = 'Connecting to MOON3MK license server...';

  try {
    const result = await window.moon.activate(key);
    showStatus(result);
    if (result.active) keyInput.value = '';
  } catch (error) {
    showStatus({ active: false, message: error.message });
  } finally {
    activateBtn.disabled = false;
  }
});

playBtn.addEventListener('click', async () => {
  playBtn.disabled = true;
  statusText.textContent = 'Finding Fabric 1.21.11 and preparing MOON3MK...';

  try {
    const result = await window.moon.prepareClient();
    statusText.textContent = result.message;

    if (result.ok) {
      statusText.textContent =
        'MOON3MK installed successfully. Open your Minecraft launcher now.';
      setTimeout(() => window.moon.quitLoader(), 1800);
      return;
    }
  } catch (error) {
    statusText.textContent = error.message || 'Preparation failed.';
  }

  playBtn.disabled = false;
});

window.moon.onStatus(showStatus);

window.moon.getStatus()
  .then(showStatus)
  .catch(() => showStatus({
    active: false,
    message: 'Unable to check license status.'
  }));
