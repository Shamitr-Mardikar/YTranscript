const MAX_FREE_USES = 3;

let usesLeft = MAX_FREE_USES;
let directoryHandle = null;

function setStatus(message, type = "info") {
  // No dedicated status area in the UI anymore.
  // Log everything, and show a simple alert on success when transcript is done.
  console.log("[YTranscript]", type, message);

  if (type === "success" && message.includes("Transcript saved")) {
    alert("Summary generated!");
  }
}

function updateUsageUI() {
  const usageEl = document.getElementById("usage-count");
  const button = document.getElementById("summarize-button");

  if (usageEl) {
    usageEl.textContent = String(usesLeft);
  }

  if (button) {
    button.disabled = usesLeft <= 0;
  }

  if (usesLeft <= 0) {
    setStatus("Free limit reached. No free uses left.", "warning");
  }
}

function loadUsage() {
  return new Promise((resolve) => {
    chrome.storage.local.get(["usesLeft"], (result) => {
      if (chrome.runtime.lastError) {
        console.error(chrome.runtime.lastError);
        usesLeft = MAX_FREE_USES;
      } else {
        const stored = result.usesLeft;
        if (typeof stored === "number" && stored >= 0) {
          usesLeft = stored;
        } else {
          usesLeft = MAX_FREE_USES;
        }
      }
      updateUsageUI();
      resolve(usesLeft);
    });
  });
}

function saveUsage() {
  return new Promise((resolve) => {
    chrome.storage.local.set({ usesLeft }, () => {
      if (chrome.runtime.lastError) {
        console.error(chrome.runtime.lastError);
      }
      updateUsageUI();
      resolve();
    });
  });
}

function extractYouTubeVideoId(urlString) {
  try {
    const url = new URL(urlString);

    if (url.hostname === "youtu.be" || url.hostname === "www.youtu.be") {
      return url.pathname.slice(1) || null;
    }

    if (
      url.hostname === "www.youtube.com" ||
      url.hostname === "youtube.com" ||
      url.hostname.endsWith(".youtube.com")
    ) {
      if (url.pathname === "/watch") {
        return url.searchParams.get("v");
      }
      if (url.pathname.startsWith("/shorts/")) {
        return url.pathname.split("/")[2] || null;
      }
      const v = url.searchParams.get("v");
      if (v) return v;
    }
  } catch (e) {
    console.error("Invalid URL", e);
  }
  return null;
}

async function pickDirectory() {
  if (!window.showDirectoryPicker) {
    setStatus(
      "Directory picker not supported in this browser. The transcript will be saved via download instead.",
      "warning"
    );
    return;
  }

  try {
    directoryHandle = await window.showDirectoryPicker();
    const pathInput = document.getElementById("directory-path");
    if (pathInput) {
      pathInput.value = directoryHandle.name || "Selected folder";
    }
    setStatus("Folder selected. Ready to save transcript.", "success");
  } catch (err) {
    if (err.name !== "AbortError") {
      console.error(err);
      setStatus("Could not select folder.", "error");
    }
  }
}

async function saveTranscriptToFile(videoId, transcriptText) {
  const fileName = `ytranscript-${videoId}.txt`;

  // Preferred: File System Access API when a folder was chosen
  if (directoryHandle && directoryHandle.getFileHandle) {
    try {
      const fileHandle = await directoryHandle.getFileHandle(fileName, {
        create: true,
      });
      const writable = await fileHandle.createWritable();
      await writable.write(transcriptText);
      await writable.close();
      return;
    } catch (err) {
      console.error("Failed to write via File System Access API:", err);
      // Fall through to downloads API
    }
  }

  // Fallback: use downloads API (requires "downloads" permission in manifest)
  const blob = new Blob([transcriptText], { type: "text/plain" });
  const url = URL.createObjectURL(blob);

  return new Promise((resolve, reject) => {
    if (!chrome.downloads || !chrome.downloads.download) {
      setStatus(
        "Cannot save file automatically. 'downloads' permission may be missing.",
        "error"
      );
      URL.revokeObjectURL(url);
      reject(new Error("chrome.downloads.download not available"));
      return;
    }

    chrome.downloads.download(
      {
        url,
        filename: fileName,
        saveAs: !directoryHandle,
      },
      (downloadId) => {
        URL.revokeObjectURL(url);
        if (chrome.runtime.lastError || !downloadId) {
          console.error(chrome.runtime.lastError);
          reject(chrome.runtime.lastError);
        } else {
          resolve();
        }
      }
    );
  });
}

async function handleSummarizeClick() {
  if (usesLeft <= 0) {
    setStatus("No free uses left.", "warning");
    return;
  }

  setStatus("Detecting active YouTube tab...", "info");

  chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
    if (!tabs || !tabs.length) {
      setStatus("No active tab found.", "error");
      return;
    }

    const tab = tabs[0];
    const url = tab.url || tab.pendingUrl;
    if (!url) {
      setStatus("Cannot read URL from the active tab.", "error");
      return;
    }

    const videoId = extractYouTubeVideoId(url);
    if (!videoId) {
      setStatus("This does not look like a YouTube video URL.", "error");
      return;
    }

    setStatus("Fetching transcript from backend...", "info");

    try {
      const response = await fetch(
        `http://localhost:8000/transcript/${encodeURIComponent(videoId)}`
      );

      if (!response.ok) {
        setStatus(
          `Backend error: ${response.status} ${response.statusText}`,
          "error"
        );
        return;
      }

      const transcriptText = await response.text();
      if (!transcriptText || !transcriptText.trim()) {
        setStatus("Received an empty transcript from backend.", "warning");
        return;
      }

      setStatus("Saving transcript...", "info");
      await saveTranscriptToFile(videoId, transcriptText);

      // Decrement usage on successful save
      usesLeft = Math.max(0, usesLeft - 1);
      await saveUsage();

      setStatus("Transcript saved successfully.", "success");
    } catch (err) {
      console.error(err);
      setStatus("Failed to fetch or save transcript.", "error");
    }
  });
}

document.addEventListener("DOMContentLoaded", async () => {
  await loadUsage();

  const dirButton = document.getElementById("directory-picker");
  const summarizeButton = document.getElementById("summarize-button");

  if (dirButton) {
    dirButton.addEventListener("click", pickDirectory);
  }
  if (summarizeButton) {
    summarizeButton.addEventListener("click", handleSummarizeClick);
  }
});

