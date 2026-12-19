const statusEl = document.getElementById("status");
const connectStatusEl = document.getElementById("connect-status");
const fileHint = document.getElementById("file-hint");
const keyHint = document.getElementById("key-hint");

function showStatus(text) {
  statusEl.textContent = text;
  if (connectStatusEl) connectStatusEl.textContent = text;
}

function formSettings() {
  return {
    railwayUrl: document.getElementById("railway-url").value.trim(),
    uploadKey: document.getElementById("upload-key").value.trim(),
    ...dates(),
  };
}

async function local(path, options = {}) {
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed");
  return data;
}

function dates() {
  return {
    fromDate: document.getElementById("from-date").value,
    toDate: document.getElementById("to-date").value,
  };
}

async function refresh() {
  const data = await local("/local/state");
  document.getElementById("railway-url").value = data.config.railwayUrl || data.defaultRailwayUrl;
  if (data.config.fromDate) document.getElementById("from-date").value = data.config.fromDate;
  if (data.config.toDate) document.getElementById("to-date").value = data.config.toDate;
  keyHint.textContent = data.config.uploadKeySet
    ? `Saved upload key ${data.config.uploadKeyHint}. Paste a new key to replace it.`
    : "No upload key saved on this PC yet.";
  document.getElementById("download-report").disabled = !data.playwright;
  document.getElementById("download-hint").textContent = data.playwright
    ? "Open Insights and sign in yourself. Try assisted download if you want this PC to fill Next Service Date Between and save the file. If that cannot finish, download the CSV or Excel file yourself and choose it here."
    : "Assisted download is not installed. Open Insights, sign in yourself, download the CSV or Excel file, then choose it below.";
  if (data.lastFile) fileHint.textContent = `Selected file: ${data.lastFile.filename}`;
  showStatus(data.status);
}

document.getElementById("save-settings").addEventListener("click", async () => {
  try {
    const data = await local("/local/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(formSettings()),
    });
    document.getElementById("upload-key").value = "";
    showStatus(data.status);
    await refresh();
  } catch (error) {
    showStatus(error.message);
  }
});

document.getElementById("test-key").addEventListener("click", async () => {
  const button = document.getElementById("test-key");
  button.disabled = true;
  showStatus("Checking upload key...");
  try {
    await local("/local/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(formSettings()),
    });
    document.getElementById("upload-key").value = "";
    const data = await local("/local/test-key", { method: "POST" });
    showStatus(data.status);
    await refresh();
    showStatus(data.status);
  } catch (error) {
    showStatus(error.message);
    await refresh().catch(() => {});
    showStatus(error.message);
  } finally {
    button.disabled = false;
  }
});

document.getElementById("clear-key").addEventListener("click", async () => {
  try {
    const data = await local("/local/clear-key", { method: "POST" });
    showStatus(data.status);
    await refresh();
  } catch (error) {
    showStatus(error.message);
  }
});

document.getElementById("open-insights").addEventListener("click", async () => {
  try {
    await local("/local/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dates()),
    });
    const data = await local("/local/open-insights", { method: "POST" });
    showStatus(data.status);
  } catch (error) {
    showStatus(error.message);
  }
});

document.getElementById("download-report").addEventListener("click", async () => {
  showStatus("Trying assisted download. Sign in to Insights in the connector browser if asked. This can take a few minutes.");
  try {
    const data = await local("/local/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dates()),
    });
    fileHint.textContent = `Selected file: ${data.file.filename}`;
    showStatus(data.status);
  } catch (error) {
    showStatus(`${error.message} Manual step: download the file in Insights, choose it here, then upload.`);
  }
});

document.getElementById("report-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const excel = /\.xlsx$/i.test(file.name);
    const data = await local("/local/choose-file", {
      method: "POST",
      headers: {
        "Content-Type": excel
          ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          : "text/csv",
        "X-Filename": file.name,
      },
      body: excel ? await file.arrayBuffer() : await file.text(),
    });
    fileHint.textContent = `Selected file: ${data.file.filename}`;
    showStatus(data.status);
  } catch (error) {
    showStatus(error.message);
  }
  event.target.value = "";
});

document.getElementById("upload-report").addEventListener("click", async () => {
  try {
    const data = await local("/local/upload", { method: "POST" });
    showStatus(data.status);
  } catch (error) {
    showStatus(error.message);
  }
});

refresh().catch((error) => showStatus(error.message));
