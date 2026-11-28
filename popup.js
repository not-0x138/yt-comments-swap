(() => {
  'use strict';

  const DEFAULT_SETTINGS = {
    enabled: true,
    replyCollapseEnabled: true,
    sidebarWidth: 420,
    relatedColumns: 'auto',
  };

  const enabledToggle = document.getElementById('enabled-toggle');
  const replyCollapseToggle = document.getElementById('reply-collapse-toggle');
  const widthRange = document.getElementById('width-range');
  const widthValue = document.getElementById('width-value');
  const columnsSelect = document.getElementById('columns-select');
  const swapSettingsPanel = document.getElementById('swap-settings-panel');
  const statusText = document.getElementById('status-text');

  const storageArea = chrome.storage?.sync || chrome.storage?.local;
  let statusTimer = null;

  function renderUI(settings) {
    enabledToggle.checked = Boolean(settings.enabled);
    replyCollapseToggle.checked = Boolean(settings.replyCollapseEnabled);
    widthRange.value = String(settings.sidebarWidth);
    widthValue.textContent = `${settings.sidebarWidth}px`;
    columnsSelect.value = String(settings.relatedColumns);
    swapSettingsPanel.classList.toggle('disabled', !settings.enabled);
  }

  function savePartial(patch) {
    if (!storageArea) return;
    storageArea.set(patch, () => {
      statusText.textContent = '設定を保存して反映しました';
      if (statusTimer) clearTimeout(statusTimer);
      statusTimer = setTimeout(() => {
        statusText.textContent = 'YouTube動画ページで自動反映されます';
      }, 1500);
    });
  }

  if (storageArea) {
    storageArea.get(DEFAULT_SETTINGS, (items) => {
      renderUI({ ...DEFAULT_SETTINGS, ...items });
    });
  } else {
    renderUI(DEFAULT_SETTINGS);
  }

  enabledToggle.addEventListener('change', () => {
    const enabled = enabledToggle.checked;
    swapSettingsPanel.classList.toggle('disabled', !enabled);
    savePartial({ enabled });
  });

  replyCollapseToggle.addEventListener('change', () => {
    savePartial({ replyCollapseEnabled: replyCollapseToggle.checked });
  });

  widthRange.addEventListener('input', () => {
    widthValue.textContent = `${widthRange.value}px`;
  });

  widthRange.addEventListener('change', () => {
    savePartial({ sidebarWidth: Number(widthRange.value) });
  });

  columnsSelect.addEventListener('change', () => {
    savePartial({ relatedColumns: columnsSelect.value });
  });
})();
