let characters = [];
let systemVoices = [];
let rows = [];
let pollTimer = null;
let lastOutputDir = "";

const $ = (id) => document.getElementById(id);

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function setBusy(isBusy, label = "") {
  $("parseBtn").disabled = isBusy;
  $("generateBtn").disabled = isBusy;
  $("quickGenerateBtn").disabled = isBusy;
  $("cloneVoicesBtn").disabled = isBusy;
  $("saveConfigBtn").disabled = isBusy;
  if (label) $("statusText").textContent = label;
  document.body.classList.toggle("is-busy", isBusy);
}

function setProgress(percent, title, detail = "") {
  $("progressBar").style.width = `${Math.max(0, Math.min(100, percent))}%`;
  $("progressTitle").textContent = title;
  $("progressDetail").textContent = detail;
}

function log(message) {
  const now = new Date().toLocaleTimeString();
  $("logOutput").textContent += `[${now}] ${message}\n`;
  $("logOutput").scrollTop = $("logOutput").scrollHeight;
}

async function api(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error || "请求失败");
  return data;
}

async function loadConfig() {
  const res = await fetch("/api/config");
  const data = await res.json();
  characters = data.characters || [];
  systemVoices = data.systemVoices || [];
  $("outputDirInput").value = data.defaultOutputDir || "output";
  $("sampleFolderInput").value = data.settings?.sampleFolder || "";
  renderCharacters();
}

function renderCharacters() {
  $("charactersBody").innerHTML = characters
    .map(
      (item, index) => `
      <tr class="${item.voice_id ? "" : "missing-voice"}">
        <td><input data-c-index="${index}" data-field="character" value="${escapeHtml(item.character || "")}" /></td>
        <td><input data-c-index="${index}" data-field="voice_id" list="voiceList" value="${escapeHtml(item.voice_id || "")}" /></td>
        <td>
          <input data-c-index="${index}" data-field="local_sample_path" value="${escapeHtml(item.local_sample_path || "")}" placeholder="自动匹配后显示样本路径" />
        </td>
        <td>${renderVoiceStatus(item)}</td>
        <td><button class="small-btn" data-delete-character="${index}" title="删除角色">×</button></td>
      </tr>`
    )
    .join("");

  let list = document.querySelector("#voiceList");
  if (!list) {
    list = document.createElement("datalist");
    list.id = "voiceList";
    document.body.appendChild(list);
  }
  list.innerHTML = systemVoices.map((voice) => `<option value="${voice}"></option>`).join("");
  renderQuickCharacters();
}

function renderVoiceStatus(item) {
  if (item.voice_id) return `<span class="status-tag ready">可生成</span>`;
  if (item.local_sample_path || item.sample_url) return `<span class="status-tag warn">需克隆</span>`;
  return `<span class="status-tag missing">缺样本</span>`;
}

function renderQuickCharacters() {
  $("quickCharacterSelect").innerHTML = characters
    .filter((item) => item.character && item.voice_id)
    .map((item) => `<option value="${escapeHtml(item.character)}">${escapeHtml(item.character)} - ${escapeHtml(item.voice_id)}</option>`)
    .join("");
}

function syncCharactersFromDom() {
  document.querySelectorAll("[data-c-index]").forEach((input) => {
    const index = Number(input.dataset.cIndex);
    const field = input.dataset.field;
    characters[index][field] = input.type === "number" ? Number(input.value) : input.value.trim();
  });
}

function renderRows() {
  $("rowsBody").innerHTML = rows
    .map(
      (row, index) => `
      <tr>
        <td>${escapeHtml(row.scene)}</td>
        <td>${escapeHtml(row.index)}</td>
        <td><input data-r-index="${index}" data-field="character" value="${escapeHtml(row.character || "")}" /></td>
        <td>
          <select data-r-index="${index}" data-field="emotion">
            ${["neutral", "happy", "sad", "angry", "fearful", "disgusted", "surprised"]
              .map((emotion) => `<option value="${emotion}" ${emotion === row.emotion ? "selected" : ""}>${emotion}</option>`)
              .join("")}
          </select>
        </td>
        <td><input data-r-index="${index}" data-field="text_prefix" value="${escapeHtml(row.text_prefix || "")}" placeholder="如 (sighs)" /></td>
        <td><span class="fixed-param">语速 1 / 音高 0</span></td>
        <td class="line-cell"><input data-r-index="${index}" data-field="line" value="${escapeHtml(row.line || "")}" /></td>
      </tr>`
    )
    .join("");
}

function syncRowsFromDom() {
  document.querySelectorAll("[data-r-index]").forEach((input) => {
    const index = Number(input.dataset.rIndex);
    const field = input.dataset.field;
    rows[index][field] = input.type === "number" ? Number(input.value) : input.value.trim();
  });
}

function addMissingCharacters(newCharacters) {
  const existing = new Set(characters.map((item) => item.character));
  const added = [];
  for (const item of newCharacters || []) {
    if (!existing.has(item.character)) {
      characters.push(item);
      existing.add(item.character);
      added.push(item.character);
    }
  }
  if (added.length) {
    renderCharacters();
    log(`已自动添加角色：${added.join("、")}。请按需要修改 voice_id。`);
  }
}

async function mapSamplesFromFolder({ quiet = false } = {}) {
  syncCharactersFromDom();
  const folder = $("sampleFolderInput").value.trim();
  if (!folder) {
    if (!quiet) throw new Error("请输入声音样本文件夹路径。");
    return null;
  }
  const data = await api("/api/map-samples", { folder, characters });
  characters = data.characters || characters;
  renderCharacters();
  await api("/api/config", { characters, settings: { sampleFolder: folder } });
  log(`已扫描 ${data.samples.length} 个音频样本，自动匹配 ${data.matched} 个角色。`);
  const missingSamples = characters.filter((item) => !item.local_sample_path && !item.sample_url).map((item) => item.character);
  const missingVoiceIds = characters.filter((item) => !item.voice_id).map((item) => item.character);
  if (missingSamples.length) {
    log(`未匹配声音样本：${missingSamples.join("、")}。`);
  }
  if (missingVoiceIds.length) {
    log(`缺少 voice_id：${missingVoiceIds.join("、")}。批量生成不会自动克隆，需要手动克隆并保存后再生成。`);
  }
  return data;
}

function renderResults(results = []) {
  const successful = results.filter((item) => item.status === "SUCCESS" && item.file);
  if (!successful.length) {
    $("resultsList").innerHTML = `<div class="empty-results">还没有可播放的音频。</div>`;
    return;
  }
  $("resultsList").innerHTML = successful
    .map((item) => {
      const src = `/api/audio?path=${encodeURIComponent(item.file)}`;
      const title = `${item.row?.index || ""}_${item.row?.character || ""}_${item.row?.line || ""}`;
      return `
        <div class="result-item">
          <div class="result-meta">
            <strong>${escapeHtml(title)}</strong>
            <span>${escapeHtml(item.file)}</span>
          </div>
          <audio controls preload="none" src="${src}"></audio>
        </div>
      `;
    })
    .join("");
}

$("addCharacterBtn").addEventListener("click", () => {
  syncCharactersFromDom();
  characters.push({
    character: "新角色",
    voice_id: "",
    default_speed: 1,
    default_pitch: 0,
    default_volume: 1,
    sample_url: "",
  });
  renderCharacters();
});

$("charactersBody").addEventListener("click", (event) => {
  const button = event.target.closest("[data-delete-character]");
  if (!button) return;
  syncCharactersFromDom();
  characters.splice(Number(button.dataset.deleteCharacter), 1);
  renderCharacters();
});

$("charactersBody").addEventListener("change", async (event) => {
  const input = event.target.closest("[data-upload-sample]");
  if (!input || !input.files || !input.files[0]) return;
  try {
    syncCharactersFromDom();
    const index = Number(input.dataset.uploadSample);
    const file = input.files[0];
    setBusy(true, "上传中");
    setProgress(20, "正在上传声音样本", file.name);
    log(`上传声音样本：${file.name}`);
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    const data = await api("/api/upload-media", {
      apiKey: $("apiKeyInput").value.trim(),
      filename: file.name,
      dataUrl,
    });
    characters[index].sample_url = data.download_url || "";
    renderCharacters();
    setProgress(100, "样本上传成功", "还需要 voice-clone 接口把样本 URL 变成 voice_id。");
    log(`样本上传成功：${characters[index].sample_url}`);
    log("下一步需要 voice-clone 接口把这个样本 URL 变成 voice_id。");
  } catch (error) {
    setProgress(100, "样本上传失败", error.message);
    log(`样本上传失败：${error.message}`);
  } finally {
    setBusy(false, "待命");
  }
});

$("saveConfigBtn").addEventListener("click", async () => {
  try {
    syncCharactersFromDom();
    await api("/api/config", { characters, settings: { sampleFolder: $("sampleFolderInput").value.trim() } });
    log("角色表已保存。");
    setProgress(100, "角色表已保存", "配置已写入本地 config/characters.json。");
  } catch (error) {
    log(`保存失败：${error.message}`);
  }
});

$("cloneVoicesBtn").addEventListener("click", async () => {
  try {
    syncCharactersFromDom();
    const missing = characters.filter((item) => !item.voice_id && item.local_sample_path);
    if (!missing.length) throw new Error("没有可克隆的缺失音色。请先自动匹配样本。");
    const names = missing.map((item) => item.character).join("、");
    const confirmed = window.confirm(
      `即将调用 MiniMax 克隆 ${missing.length} 个角色音色，可能产生费用。\n\n角色：${names}\n\n确认开始克隆吗？`,
    );
    if (!confirmed) {
      log(`已取消克隆：${names}`);
      setProgress(100, "已取消克隆", "没有调用 MiniMax 克隆接口。");
      return;
    }
    setBusy(true, "正在克隆");
    setProgress(10, "正在克隆缺失音色", `共 ${missing.length} 个角色。`);
    log(`开始克隆缺失音色：${names}`);
    const data = await api("/api/clone-voices", {
      apiKey: $("apiKeyInput").value.trim(),
      characters,
    });
    characters = data.characters || characters;
    renderCharacters();
    const ok = data.results.filter((item) => item.status === "SUCCESS");
    const failed = data.results.filter((item) => item.status === "FAILED");
    for (const item of ok) log(`克隆成功：${item.character} -> ${item.voice_id}`);
    for (const item of failed) log(`克隆失败：${item.character} - ${item.error}`);
    await api("/api/config", { characters, settings: { sampleFolder: $("sampleFolderInput").value.trim() } });
    setProgress(100, "克隆完成", `成功 ${ok.length}，失败 ${failed.length}。`);
  } catch (error) {
    setProgress(100, "克隆失败", error.message);
    log(`克隆失败：${error.message}`);
  } finally {
    setBusy(false, "待命");
  }
});

$("parseBtn").addEventListener("click", async () => {
  try {
    syncCharactersFromDom();
    setBusy(true, "正在拆分");
    setProgress(15, "正在分析剧本", "DeepSeek 正在识别角色、台词和角色情绪。");
    log("开始拆分剧本。");
    const data = await api("/api/parse-script", {
      episode: $("episodeInput").value.trim() || "episode",
      script: $("scriptInput").value,
      parser: $("parserSelect").value,
      deepSeekApiKey: $("deepSeekKeyInput").value.trim(),
      deepSeekModel: $("deepSeekModelInput").value.trim() || "deepseek-v4-pro",
      characters,
    });
    rows = data.rows || [];
    characters = data.characters || characters;
    $("csvPath").textContent = data.csvPath || "";
    renderCharacters();
    renderRows();
    setProgress(100, "拆分完成", `共 ${rows.length} 句台词，已自动补齐角色表。`);
    log(`拆分完成：${rows.length} 句台词。`);
    addMissingCharacters(data.addedCharacters);
    if ($("sampleFolderInput").value.trim()) {
      setProgress(90, "正在匹配角色声音", "根据声音样本文件夹自动匹配。");
      await mapSamplesFromFolder({ quiet: true });
      setProgress(100, "拆分与匹配完成", `共 ${rows.length} 句台词。`);
    }
  } catch (error) {
    setProgress(100, "拆分失败", error.message);
    log(`拆分失败：${error.message}`);
  } finally {
    setBusy(false, "待命");
  }
});

async function pollJob(jobId) {
  let seenLogs = 0;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    try {
      const res = await fetch(`/api/job?id=${encodeURIComponent(jobId)}`);
      const job = await res.json();
      if (!res.ok || job.error) throw new Error(job.error || "读取任务失败");

      for (const item of (job.logs || []).slice(seenLogs)) {
        log(item.message);
      }
      seenLogs = (job.logs || []).length;

      const match = $("logOutput").textContent.match(/\[(\d+)\/(\d+)\]/g);
      if (match && match.length) {
        const last = match[match.length - 1].match(/\[(\d+)\/(\d+)\]/);
        if (last) setProgress((Number(last[1]) / Number(last[2])) * 100, "正在生成配音", `${last[1]} / ${last[2]}`);
      }

      if (job.status === "SUCCESS" || job.status === "FAILED") {
        clearInterval(pollTimer);
        pollTimer = null;
        const result = job.result;
        if (result?.characters) {
          characters = result.characters;
          renderCharacters();
        }
        if (result?.outputDir) lastOutputDir = result.outputDir;
        if (job.status === "SUCCESS") {
          const ok = result.results.filter((item) => item.status === "SUCCESS").length;
          const failed = result.results.filter((item) => item.status === "FAILED").length;
          renderResults(result.results);
          setProgress(100, "生成完成", `成功 ${ok}，失败 ${failed}。`);
          $("statusText").textContent = "生成完成";
        } else {
          setProgress(100, "生成失败", job.error);
          $("statusText").textContent = "生成失败";
        }
        setBusy(false, $("statusText").textContent);
      }
    } catch (error) {
      clearInterval(pollTimer);
      pollTimer = null;
      setBusy(false, "生成失败");
      setProgress(100, "生成失败", error.message);
      log(`生成失败：${error.message}`);
    }
  }, 1200);
}

$("generateBtn").addEventListener("click", async () => {
  try {
    syncCharactersFromDom();
    syncRowsFromDom();
    if (!rows.length) throw new Error("请先拆分剧本。");
    setBusy(true, "正在生成");
    setProgress(5, "正在创建生成任务", "马上开始提交 MiniMax，批量生成不会自动克隆。");
    log("开始批量生成配音。");
    const pronunciationDict = $("dictInput").value
      .split(/[，,]/)
      .map((item) => item.trim())
      .filter(Boolean);

    const job = await api("/api/generate", {
      episode: $("episodeInput").value.trim() || "episode",
      apiKey: $("apiKeyInput").value.trim(),
      outputDir: $("outputDirInput").value.trim(),
      pronunciationDict,
      characters,
      rows,
      maxPolls: 45,
      pollSeconds: 2,
    });
    setProgress(8, "生成任务已创建", `任务 ID：${job.id}`);
    pollJob(job.id);
  } catch (error) {
    setBusy(false, "生成失败");
    setProgress(100, "生成失败", error.message);
    log(`生成失败：${error.message}`);
  }
});

$("quickGenerateBtn").addEventListener("click", async () => {
  try {
    syncCharactersFromDom();
    const character = $("quickCharacterSelect").value;
    const line = $("quickTextInput").value.trim();
    if (!character) throw new Error("请先在角色音色表里配置一个角色 voice_id。");
    if (!line) throw new Error("请输入补录台词。");

    const quickRows = [
      {
        scene: "补录",
        index: new Date().toTimeString().slice(0, 8).replaceAll(":", ""),
        character,
        line,
        emotion: $("quickEmotionSelect").value,
        intensity: Number($("quickIntensityInput").value || 0.75),
        speed: 1,
        pitch: 0,
        volume: 1,
        text_prefix: "",
        output_format: "wav",
      },
    ];

    setBusy(true, "正在补录");
    setProgress(5, "正在创建补录任务", character);
    log(`开始补录：${character} - ${line}`);
    const job = await api("/api/generate", {
      episode: `${$("episodeInput").value.trim() || "EP01"}_补录`,
      apiKey: $("apiKeyInput").value.trim(),
      outputDir: $("outputDirInput").value.trim(),
      pronunciationDict: [],
      characters,
      rows: quickRows,
      maxPolls: 45,
      pollSeconds: 2,
    });
    setProgress(8, "补录任务已创建", `任务 ID：${job.id}`);
    pollJob(job.id);
  } catch (error) {
    setBusy(false, "补录失败");
    setProgress(100, "补录失败", error.message);
    log(`补录失败：${error.message}`);
  }
});

$("clearLogBtn").addEventListener("click", () => {
  $("logOutput").textContent = "";
});

$("mapSamplesBtn").addEventListener("click", async () => {
  try {
    await mapSamplesFromFolder();
  } catch (error) {
    log(`自动匹配样本失败：${error.message}`);
  }
});

$("openFolderBtn").addEventListener("click", async () => {
  try {
    await api("/api/open-folder", { path: lastOutputDir || $("outputDirInput").value.trim() });
    log("已打开输出文件夹。");
  } catch (error) {
    log(`打开文件夹失败：${error.message}`);
  }
});

$("sampleFolderInput").addEventListener("change", async () => {
  try {
    syncCharactersFromDom();
    await api("/api/config", {
      characters,
      settings: { sampleFolder: $("sampleFolderInput").value.trim() },
    });
    log("声音样本文件夹路径已保存。");
  } catch (error) {
    log(`保存样本文件夹路径失败：${error.message}`);
  }
});

loadConfig().catch((error) => log(`初始化失败：${error.message}`));
renderResults([]);
