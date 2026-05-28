const http = require("http");
const fs = require("fs");
const path = require("path");
const childProcess = require("child_process");
const crypto = require("crypto");

const ROOT = __dirname;
const STATIC_DIR = path.join(ROOT, "static");
const CONFIG_DIR = path.join(ROOT, "config");
const WORK_DIR = path.join(ROOT, "work");
const DEFAULT_OUTPUT_DIR = path.join(ROOT, "output");

function loadLocalEnv() {
  const envPath = path.join(ROOT, ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    const key = match[1];
    const value = match[2].replace(/^["']|["']$/g, "");
    if (!process.env[key]) process.env[key] = value;
  }
}

loadLocalEnv();

const RUNNINGHUB_TTS_URL =
  "https://www.runninghub.cn/openapi/v2/rhart-audio/text-to-audio/speech-2.8-turbo";
const RUNNINGHUB_QUERY_URL = "https://www.runninghub.cn/openapi/v2/query";
const RUNNINGHUB_UPLOAD_URL = "https://www.runninghub.cn/openapi/v2/media/upload/binary";
const RUNNINGHUB_VOICE_CLONE_URL =
  "https://www.runninghub.cn/openapi/v2/rhart-audio/text-to-audio/voice-clone";
const MINIMAX_TTS_URL = "https://api.minimaxi.com/v1/t2a_async_v2";
const MINIMAX_QUERY_URL = "https://api.minimaxi.com/v1/query/t2a_async_query_v2";
const MINIMAX_FILE_RETRIEVE_URL = "https://api.minimaxi.com/v1/files/retrieve";
const MINIMAX_UPLOAD_URL = "https://api.minimaxi.com/v1/files/upload";
const MINIMAX_VOICE_CLONE_URL = "https://api.minimaxi.com/v1/voice_clone";
const DEEPSEEK_CHAT_URL = "https://api.deepseek.com/chat/completions";

const DEFAULT_DEEPSEEK_MODEL = "deepseek-v4-pro";
const DEFAULT_RUNNINGHUB_API_KEY = "";
const DEFAULT_MINIMAX_API_KEY = "";
const DEFAULT_DEEPSEEK_API_KEY = "";

const SUPPORTED_EMOTIONS = new Set([
  "happy",
  "sad",
  "angry",
  "fearful",
  "disgusted",
  "surprised",
  "neutral",
]);

const OFFICIAL_INTERJECTIONS = new Set([
  "(laughs)",
  "(chuckle)",
  "(coughs)",
  "(clear-throat)",
  "(groans)",
  "(breath)",
  "(pant)",
  "(inhale)",
  "(exhale)",
  "(gasps)",
  "(sniffs)",
  "(sighs)",
  "(snorts)",
  "(burps)",
  "(lip-smacking)",
  "(humming)",
  "(hissing)",
  "(emm)",
  "(whistles)",
  "(sneezes)",
  "(crying)",
  "(applause)",
]);

const SYSTEM_VOICES = [
  "Wise_Woman",
  "Friendly_Person",
  "Inspirational_girl",
  "Deep_Voice_Man",
  "Calm_Woman",
  "Casual_Guy",
  "Lively_Girl",
  "Patient_Man",
  "Young_Knight",
  "Determined_Man",
  "Lovely_Girl",
  "Decent_Boy",
  "Imposing_Manner",
  "Elegant_Man",
  "Abbess",
  "Sweet_Girl_2",
  "Exuberant_Girl",
];

const FALLBACK_VOICES = ["Young_Knight", "Calm_Woman", "Elegant_Man", "Lovely_Girl", "Deep_Voice_Man"];
const jobs = new Map();
let lastOutputDir = DEFAULT_OUTPUT_DIR;

for (const dir of [STATIC_DIR, CONFIG_DIR, WORK_DIR, DEFAULT_OUTPUT_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

function sendJson(res, data, status = 200) {
  const payload = Buffer.from(JSON.stringify(data, null, 2), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": payload.length,
  });
  res.end(payload);
}

function sendFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const types = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
  };
  const body = fs.readFileSync(filePath);
  res.writeHead(200, {
    "Content-Type": types[ext] || "application/octet-stream",
    "Content-Length": body.length,
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function sanitizeFilename(value) {
  return (
    String(value || "unknown")
      .trim()
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .slice(0, 80) || "unknown"
  );
}

function sanitizeLineForFilename(value) {
  return sanitizeFilename(String(value || "").replace(/\s+/g, "")).slice(0, 36);
}

function safeCharacterName(value) {
  return String(value || "旁白").trim() || "旁白";
}

function normalizeOfficialInterjections(value) {
  const tags = String(value || "").match(/\([a-z-]+\)/gi) || [];
  return tags
    .map((tag) => tag.toLowerCase())
    .filter((tag) => OFFICIAL_INTERJECTIONS.has(tag))
    .slice(0, 2)
    .join(" ");
}

function defaultInterjectionFor(row) {
  const line = String(row.line || "");
  const emotion = SUPPORTED_EMOTIONS.has(row.emotion) ? row.emotion : "neutral";
  const intensity = Math.max(0, Math.min(1, Number(row.intensity ?? 0.5)));
  const high = intensity >= 0.75;

  if (/哈|笑|开心|高兴|太好了/.test(line)) return high ? "(laughs)" : "(chuckle)";
  if (/喘|急促|跑|慌/.test(line)) return high ? "(pant)" : "(breath)";
  if (/叹|唉|……|\.{3,}|沉默|无奈/.test(line)) return "(sighs)";
  if (/哭|呜|难过|崩溃/.test(line)) return "(crying)";
  if (/咳/.test(line)) return "(coughs)";
  if (/嗯|呃|那个/.test(line)) return "(emm)";

  if (emotion === "fearful" || emotion === "surprised") return "(gasps)";
  if (emotion === "sad") return high ? "(crying)" : "(sighs)";
  if (emotion === "happy") return high ? "(laughs)" : "(chuckle)";
  if (emotion === "angry") return high ? "(breath)" : "";
  if (emotion === "disgusted") return "(snorts)";
  return "";
}

function guessEmotion(text) {
  let emotion = "neutral";
  let intensity = 0.45;
  let speed = 1.0;
  let pitch = 0;
  let prefix = "";

  if (/(哈哈|太好了|开心|高兴|笑)/.test(text)) {
    emotion = "happy";
    intensity = 0.7;
    speed = 1.08;
    pitch = 1;
    if (text.includes("笑")) prefix = "(laughs) ";
  }
  if (/(别过来|救命|害怕|恐惧|快跑|危险)/.test(text)) {
    emotion = "fearful";
    intensity = 0.8;
    speed = 1.14;
    pitch = 2;
    prefix = "(gasps) ";
  }
  if (/(混蛋|闭嘴|够了|可恶|愤怒|杀了)/.test(text)) {
    emotion = "angry";
    intensity = 0.82;
    speed = 1.1;
    pitch = 1;
  }
  if (/(对不起|再也|失去|哭|难过|悲伤)/.test(text)) {
    emotion = "sad";
    intensity = 0.72;
    speed = 0.88;
    pitch = -1;
    if (text.includes("哭")) prefix = "(crying) ";
  }
  if (/(什么|不可能|竟然|怎么会)/.test(text)) {
    emotion = "surprised";
    intensity = Math.max(intensity, 0.68);
    speed = 1.08;
    pitch = 1;
  }
  if (/[！!]/.test(text)) intensity = Math.min(1, intensity + 0.12);
  if (/(……|\.\.\.)/.test(text)) {
    speed = Math.min(speed, 0.92);
    prefix ||= "(sighs) ";
  }
  return { emotion, intensity, speed, pitch, prefix };
}

function parseScript(script) {
  const rows = [];
  let scene = "SC01";
  let sceneCount = 1;
  let index = 1;
  let currentCharacter = "";

  for (const rawLine of String(script || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^(第?\s*\d+\s*[场幕集]|场景\s*\d+|scene\s*\d+)/i.test(line)) {
      scene = `SC${String(sceneCount).padStart(2, "0")}`;
      sceneCount += 1;
      continue;
    }

    let character = "旁白";
    let text = line;
    const match = line.match(/^([^：:]{1,24})[：:]\s*(.+)$/);
    if (match) {
      character = safeCharacterName(match[1]);
      text = match[2].trim();
      currentCharacter = character;
    } else if (/^(旁白|画外音)/.test(line)) {
      character = "旁白";
      text = line.replace(/^(旁白|画外音)[：:\s]*/, "").trim();
    } else if (currentCharacter && /^[“"]/.test(line)) {
      character = currentCharacter;
      text = line.replace(/^[“"]|[”"]$/g, "");
    }

    if (!text) continue;
    const guessed = guessEmotion(text);
    rows.push({
      scene,
      index: String(index).padStart(3, "0"),
      character,
      line: text,
      emotion: guessed.emotion,
      intensity: guessed.intensity,
      speed: guessed.speed,
      pitch: guessed.pitch,
      volume: 1,
      text_prefix: guessed.prefix,
    });
    index += 1;
  }
  return rows;
}

function extractJsonRows(content) {
  const text = String(content || "").trim();
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed.rows)) return parsed.rows;
  } catch {}

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return extractJsonRows(fenced[1]);

  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start >= 0 && end > start) {
    return JSON.parse(text.slice(start, end + 1));
  }
  throw new Error("DeepSeek 没有返回可解析的 JSON。");
}

function normalizeRows(items) {
  return items
    .map((item, idx) => {
      const line = String(item.line || item.text || item.dialogue || "").trim();
      const emotion = SUPPORTED_EMOTIONS.has(item.emotion) ? item.emotion : "neutral";
      const prefix = normalizeOfficialInterjections(item.text_prefix || item.prefix || "");
      return {
        scene: String(item.scene || "SC01").trim() || "SC01",
        index: String(item.index || idx + 1).padStart(3, "0"),
        character: safeCharacterName(item.character),
        line,
        emotion,
        intensity: Math.max(0, Math.min(1, Number(item.intensity ?? 0.5))),
        speed: 1,
        pitch: 0,
        volume: 1,
        text_prefix: prefix ? `${prefix} ` : "",
      };
    })
    .filter((row) => row.line);
}

function isLikelyVisualDescription(row) {
  const character = safeCharacterName(row.character);
  const line = String(row.line || "");
  if (character !== "旁白") return false;
  if (/^(片头|片尾|转场|黑场|白场|镜头|画面|场景|字幕)[。.!！：:、\s]*$/i.test(line)) return true;
  if (/(镜头|画面|视角|REC|录制|摄像机|特写|远景|近景|俯拍|推近|拉远|切到|淡入|淡出|闪回|屏幕|对话框|输入栏|显示|花店|角落|落下|亮着|盯着|看着|走向|转身|表情|动作|正在|通讯器)/.test(line)) {
    return true;
  }
  return false;
}

function filterVisualDescriptions(rows) {
  return rows.filter((row) => !isLikelyVisualDescription(row));
}

async function parseScriptWithDeepSeek(payload) {
  const apiKey = payload.deepSeekApiKey || process.env.DEEPSEEK_API_KEY || DEFAULT_DEEPSEEK_API_KEY;
  if (!apiKey) throw new Error("缺少 DeepSeek API Key。");

  const model = payload.deepSeekModel || DEFAULT_DEEPSEEK_MODEL;
  const characterNames = (payload.characters || [])
    .map((item) => item.character)
    .filter(Boolean)
    .join("、");

  const systemPrompt = [
    "你是动画番剧配音导演和剧本统筹。",
    "请把用户剧本拆成配音任务，只输出 JSON 对象，不要解释。",
    'JSON 对象格式必须是：{"rows":[...],"audit":{"omissions":[],"removed_visual_descriptions":[],"ambiguous_speakers":[]}}。',
    "rows 每一项字段必须为：scene,index,character,line,emotion,intensity,speed,pitch,volume,text_prefix。",
    "emotion 只能使用：neutral,happy,sad,angry,fearful,disgusted,surprised。",
    "intensity 是 0 到 1，用来表示表演强度；speed 必须固定输出 1，pitch 必须固定输出 0，volume 必须固定输出 1，不要用变速、变调、变音量表达情绪。",
    "只提取需要配音的内容：角色对白、明确标注的旁白、明确标注的画外音、广播/系统音/内心独白。",
    "严禁把画面描述、动作描述、镜头描述、环境描述、分镜说明当作旁白。比如“雨声越来越大”“他转身离开”“镜头推进”“废墟中只剩两人喘息”都不是台词，除非原文明确写了“旁白：”。",
    "如果原文明确写“旁白：”“画外音：”“广播：”“系统：”，才可以把对应内容作为配音台词。",
    "遇到第一人称台词必须尽量匹配到具体角色名：例如“我是谁”“我不能输”不能把 character 写成“我”，要根据上下文写成真实角色名；实在无法判断才放入 audit.ambiguous_speakers，不要瞎填。",
    "每句对白必须有明确说话人。不要输出 character 为“我”“他”“她”“男人”“女人”等泛称，除非剧本里就是角色名。",
    "text_prefix 是重要的表演控制字段，请积极使用 MiniMax 官方支持的英文括号语气词，但只在台词确实需要时使用，最多 1-2 个。",
    "官方语气词只能从这些里面选择：(laughs)、(chuckle)、(coughs)、(clear-throat)、(groans)、(breath)、(pant)、(inhale)、(exhale)、(gasps)、(sniffs)、(sighs)、(snorts)、(burps)、(lip-smacking)、(humming)、(hissing)、(emm)、(whistles)、(sneezes)、(crying)、(applause)。",
    "示例：害怕/惊讶可用 (gasps)，难过可用 (sighs) 或 (crying)，开心可用 (chuckle) 或 (laughs)，紧张喘息可用 (breath)/(pant)，犹豫可用 (emm)。",
    "保留中文台词原文，不要改写台词。index 用 001、002 这种三位字符串。",
    "输出前自我审查：1 是否遗漏明确对白/旁白；2 是否误把画面描述放进 rows；3 是否存在第一人称或代词说话人未匹配角色名。把审查结果写入 audit。",
  ].join("\n");

  const userPrompt = [
    characterNames ? `已配置角色：${characterNames}` : "没有预设角色，请自动识别角色。",
    "请分析下面剧本，重点识别角色、台词和角色情绪：",
    payload.script || "",
  ].join("\n\n");

  const body = {
    model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    thinking: { type: "disabled" },
    response_format: { type: "json_object" },
    max_tokens: 12000,
  };

  const data = await postJson(DEEPSEEK_CHAT_URL, apiKey, body);
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error(`DeepSeek 返回为空：${JSON.stringify(data)}`);
  return filterVisualDescriptions(normalizeRows(extractJsonRows(content)));
}

function loadCharacters() {
  const configPath = path.join(CONFIG_DIR, "characters.json");
  if (fs.existsSync(configPath)) {
    try {
      return JSON.parse(fs.readFileSync(configPath, "utf8"));
    } catch {
      return [];
    }
  }
  return [];
}

function saveCharacters(characters) {
  fs.writeFileSync(path.join(CONFIG_DIR, "characters.json"), JSON.stringify(characters || [], null, 2), "utf8");
}

function loadAppSettings() {
  const settingsPath = path.join(CONFIG_DIR, "settings.json");
  if (fs.existsSync(settingsPath)) {
    try {
      return JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    } catch {
      return {};
    }
  }
  return {};
}

function saveAppSettings(settings) {
  fs.writeFileSync(path.join(CONFIG_DIR, "settings.json"), JSON.stringify(settings || {}, null, 2), "utf8");
}

function suggestedCharacter(character, index = 0) {
  const name = safeCharacterName(character);
  return {
    character: name,
    voice_id: "",
    default_speed: 1,
    default_pitch: 0,
    default_volume: 1,
    sample_url: "",
    auto_created: true,
  };
}

function mergeMissingCharacters(characters, rows) {
  const merged = [...(characters || [])];
  const existing = new Set(merged.map((item) => safeCharacterName(item.character)));
  const added = [];
  for (const row of rows || []) {
    const name = safeCharacterName(row.character);
    if (!existing.has(name)) {
      const item = suggestedCharacter(name, merged.length);
      merged.push(item);
      added.push(item);
      existing.add(name);
    }
  }
  return { merged, added };
}

function saveScriptCsv(rows, episode) {
  const fields = ["scene", "index", "character", "line", "emotion", "intensity", "speed", "pitch", "volume", "text_prefix"];
  const escapeCsv = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const csv = [fields.join(","), ...rows.map((row) => fields.map((field) => escapeCsv(row[field])).join(","))].join("\n");
  const filePath = path.join(WORK_DIR, `${sanitizeFilename(episode)}_script.csv`);
  fs.writeFileSync(filePath, "\ufeff" + csv, "utf8");
  return filePath;
}

async function postJson(url, apiKey, body, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!response.ok) {
    throw new Error(data.errorMessage || data.message || text || `HTTP ${response.status}`);
  }
  return data;
}

async function postJsonWithRetry(url, apiKey, body, options = {}) {
  const retries = Number(options.retries ?? 2);
  const timeoutMs = Number(options.timeoutMs ?? 30000);
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await postJson(url, apiKey, body, timeoutMs);
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        await sleep(1200 + attempt * 800);
      }
    }
  }
  throw lastError;
}

async function getJson(url, apiKey, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!response.ok) {
    throw new Error(data?.base_resp?.status_msg || data.errorMessage || data.message || text || `HTTP ${response.status}`);
  }
  return data;
}

function emotionToOfficialControls(row) {
  const emotion = SUPPORTED_EMOTIONS.has(row.emotion) ? row.emotion : "neutral";
  const intensity = Math.max(0, Math.min(1, Number(row.intensity ?? 0.5)));
  const high = intensity >= 0.75;
  const officialPrefix = normalizeOfficialInterjections(row.text_prefix || "") || defaultInterjectionFor(row);
  const controls = {
    prefix: officialPrefix ? `${officialPrefix} ` : "",
    speed: 1,
    vol: 1,
    pitch: 0,
    modifyPitch: 0,
    modifyIntensity: Math.round(intensity * 5),
    timbre: 0,
    soundEffects: "",
  };

  if (emotion === "angry") {
    controls.modifyIntensity = high ? 6 : 4;
  } else if (emotion === "fearful") {
    controls.prefix ||= "(gasps) ";
    controls.modifyIntensity = high ? 6 : 4;
  } else if (emotion === "sad") {
    controls.prefix ||= high ? "(crying) " : "(sighs) ";
    controls.modifyIntensity = high ? 6 : 4;
  } else if (emotion === "happy") {
    controls.prefix ||= high ? "(laughs) " : "";
    controls.modifyIntensity = high ? 5 : 3;
  } else if (emotion === "surprised") {
    controls.prefix ||= "(gasps) ";
    controls.modifyIntensity = high ? 6 : 4;
  } else if (emotion === "disgusted") {
    controls.prefix ||= "(snorts) ";
    controls.modifyIntensity = high ? 5 : 3;
  } else {
    controls.modifyIntensity = Math.min(2, controls.modifyIntensity);
  }

  return {
    prefix: controls.prefix,
    voice_setting: {
      speed: Math.max(0.5, Math.min(2, controls.speed)),
      vol: Math.max(0.1, Math.min(10, controls.vol)),
      pitch: Math.max(-12, Math.min(12, Math.round(controls.pitch))),
    },
    voice_modify: {
      pitch: Math.max(-12, Math.min(12, Math.round(controls.modifyPitch))),
      intensity: Math.max(0, Math.min(10, Math.round(controls.modifyIntensity))),
      timbre: Math.max(-12, Math.min(12, Math.round(controls.timbre))),
    },
  };
  if (controls.soundEffects) {
    result.voice_modify.sound_effects = controls.soundEffects;
  }
  return result;
}

async function createMiniMaxTask(apiKey, row, config, onLog, idx, total, pronunciationDict = []) {
  const controls = emotionToOfficialControls(row);
  const text = `${controls.prefix || ""}${row.line || ""}`.trim();
  const format = row.output_format || "wav";
  const requestBody = {
    model: "speech-2.8-turbo",
    text,
    language_boost: "auto",
    voice_setting: {
      voice_id: config.voice_id,
      ...controls.voice_setting,
    },
    pronunciation_dict: {
      tone: pronunciationDict,
    },
    audio_setting: {
      audio_sample_rate: 32000,
      bitrate: 128000,
      format,
      channel: 2,
    },
    voice_modify: controls.voice_modify,
  };
  onLog(
    `[${idx + 1}/${total}] MiniMax 参数：model=${requestBody.model} voice=${config.voice_id} speed=1 vol=1 pitch=0 emotion=${row.emotion || "neutral"} intensity=${requestBody.voice_modify.intensity}`,
  );
  const submitted = await postJsonWithRetry(MINIMAX_TTS_URL, apiKey, requestBody, {
    retries: 2,
    timeoutMs: 20000,
  });
  const statusCode = submitted?.base_resp?.status_code;
  if (statusCode && statusCode !== 0) {
    throw new Error(submitted?.base_resp?.status_msg || JSON.stringify(submitted));
  }
  const taskId = submitted.task_id || submitted.taskId;
  if (!taskId) throw new Error(`MiniMax 提交失败：${JSON.stringify(submitted)}`);
  return taskId;
}

async function queryMiniMaxTask(apiKey, taskId) {
  const url = `${MINIMAX_QUERY_URL}?task_id=${encodeURIComponent(taskId)}`;
  return await getJson(url, apiKey, 10000);
}

async function retrieveMiniMaxFile(apiKey, fileId) {
  const url = `${MINIMAX_FILE_RETRIEVE_URL}?file_id=${encodeURIComponent(fileId)}`;
  const data = await getJson(url, apiKey, 10000);
  const downloadUrl = data?.file?.download_url || data?.download_url || data?.url;
  if (!downloadUrl) throw new Error(`未拿到下载链接：${JSON.stringify(data)}`);
  return downloadUrl;
}

async function downloadFile(url, outputPath) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, buffer);
}

function extractAudioFromTar(buffer) {
  let offset = 0;
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    if (!name) break;
    const sizeText = header.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim();
    const size = parseInt(sizeText || "0", 8);
    const start = offset + 512;
    const end = start + size;
    if (/\.(mp3|wav|m4a|aac)$/i.test(name)) {
      return {
        name,
        bytes: buffer.subarray(start, end),
      };
    }
    offset = start + Math.ceil(size / 512) * 512;
  }
  return null;
}

async function downloadMiniMaxAudio(url, outputPath) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const tarAudio = extractAudioFromTar(buffer);
  if (tarAudio) {
    const ext = path.extname(tarAudio.name) || path.extname(outputPath) || ".mp3";
    const finalPath = outputPath.replace(/\.[^.]+$/, ext);
    fs.writeFileSync(finalPath, tarAudio.bytes);
    return finalPath;
  }
  fs.writeFileSync(outputPath, buffer);
  return outputPath;
}

function isAudioFile(filePath) {
  return /\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(filePath);
}

function listAudioSamples(folder) {
  if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) {
    throw new Error("声音样本文件夹不存在。");
  }
  const files = fs
    .readdirSync(folder, { withFileTypes: true })
    .filter((item) => item.isFile())
    .map((item) => path.join(folder, item.name))
    .filter(isAudioFile);
  return files.map((file) => ({
    name: path.basename(file, path.extname(file)),
    file,
  }));
}

function matchSampleToCharacter(character, samples) {
  const clean = (value) => String(value || "").replace(/[\s_\-（）()【】\[\].]/g, "").toLowerCase();
  const target = clean(character);
  if (!target) return null;
  return (
    samples.find((sample) => clean(sample.name) === target) ||
    samples.find((sample) => clean(sample.name).includes(target) || target.includes(clean(sample.name))) ||
    null
  );
}

function parseDataUrl(dataUrl) {
  const match = String(dataUrl || "").match(/^data:([^;]+);base64,(.+)$/);
  if (!match) throw new Error("文件数据格式错误。");
  return {
    mimeType: match[1],
    buffer: Buffer.from(match[2], "base64"),
  };
}

async function uploadMedia(payload) {
  const apiKey = payload.apiKey || process.env.RUNNINGHUB_API_KEY || DEFAULT_RUNNINGHUB_API_KEY;
  if (!apiKey) throw new Error("缺少 RunningHub API Key。");

  const parsed = parseDataUrl(payload.dataUrl);
  const filename = sanitizeFilename(payload.filename || "voice-sample.wav");
  const form = new FormData();
  form.append("file", new Blob([parsed.buffer], { type: parsed.mimeType }), filename);

  const response = await fetch(RUNNINGHUB_UPLOAD_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!response.ok || data.code !== 0) {
    throw new Error(data.message || data.errorMessage || text || "上传失败");
  }
  return data.data;
}

async function uploadRunningHubFile(apiKey, filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`样本文件不存在：${filePath || ""}`);
  }
  const form = new FormData();
  form.append("file", new Blob([fs.readFileSync(filePath)]), path.basename(filePath));
  const response = await fetch(RUNNINGHUB_UPLOAD_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!response.ok || data.code !== 0) {
    throw new Error(data.message || data.errorMessage || text || "RunningHub 上传失败");
  }
  const url = data?.data?.download_url;
  if (!url) throw new Error(`上传成功但没有 download_url：${JSON.stringify(data)}`);
  return url;
}

async function cloneRunningHubVoice(apiKey, character, filePath) {
  const audioUrl = await uploadRunningHubFile(apiKey, filePath);
  const voiceId = makeCloneVoiceId(character, filePath);
  const body = {
    audio: audioUrl,
    custom_voice_id: voiceId,
    text: `${character}声音克隆测试。`,
    accuracy: 0.7,
    need_noise_reduction: true,
    need_volume_normalization: true,
    model: "speech-02-hd",
  };
  const submitted = await postJsonWithRetry(RUNNINGHUB_VOICE_CLONE_URL, apiKey, body, {
    retries: 1,
    timeoutMs: 30000,
  });
  if (submitted.errorCode || submitted.status === "FAILED") {
    throw new Error(submitted.errorMessage || JSON.stringify(submitted));
  }
  const taskId = submitted.taskId;
  if (!taskId) throw new Error(`RunningHub 克隆提交失败：${JSON.stringify(submitted)}`);

  for (let i = 0; i < 60; i += 1) {
    await sleep(2_000);
    const queried = await postJson(RUNNINGHUB_QUERY_URL, apiKey, { taskId }, 10000);
    const status = queried.status || "RUNNING";
    if (status === "SUCCESS") {
      return {
        voice_id: voiceId,
        task_id: taskId,
        audio_url: audioUrl,
        result: queried,
      };
    }
    if (status === "FAILED") {
      throw new Error(queried.errorMessage || JSON.stringify(queried.failedReason || queried));
    }
  }
  throw new Error(`RunningHub 克隆任务超时：${taskId}`);
}

function makeCloneVoiceId(character, samplePath) {
  const hash = crypto
    .createHash("sha1")
    .update(`${character}:${samplePath}:${Date.now()}`)
    .digest("hex")
    .slice(0, 12);
  return `v_${hash}`;
}

async function uploadMiniMaxVoiceFile(apiKey, filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`样本文件不存在：${filePath || ""}`);
  }
  const form = new FormData();
  form.append("purpose", "voice_clone");
  form.append("file", new Blob([fs.readFileSync(filePath)]), path.basename(filePath));
  const response = await fetch(MINIMAX_UPLOAD_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!response.ok || (data?.base_resp?.status_code && data.base_resp.status_code !== 0)) {
    throw new Error(data?.base_resp?.status_msg || data.message || text || "上传 MiniMax 声音样本失败");
  }
  const fileId = data?.file?.file_id || data?.file_id;
  if (!fileId) throw new Error(`上传成功但没有 file_id：${JSON.stringify(data)}`);
  return fileId;
}

async function cloneMiniMaxVoice(apiKey, character, filePath) {
  const fileId = await uploadMiniMaxVoiceFile(apiKey, filePath);
  const voiceId = makeCloneVoiceId(character, filePath);
  const body = {
    file_id: fileId,
    voice_id: voiceId,
    need_noise_reduction: true,
    need_volume_normalization: true,
  };
  const data = await postJsonWithRetry(MINIMAX_VOICE_CLONE_URL, apiKey, body, {
    retries: 1,
    timeoutMs: 60000,
  });
  if (data?.base_resp?.status_code && data.base_resp.status_code !== 0) {
    throw new Error(data.base_resp.status_msg || JSON.stringify(data));
  }
  return { voice_id: data.voice_id || voiceId, file_id: fileId };
}

async function cloneMissingVoices(payload) {
  const apiKey = payload.apiKey || process.env.MINIMAX_API_KEY || DEFAULT_MINIMAX_API_KEY;
  if (!apiKey) throw new Error("缺少 MiniMax API Key。");
  const characters = payload.characters || [];
  const results = [];
  for (const character of characters) {
    if (character.voice_id) {
      results.push({ character: character.character, status: "SKIPPED", reason: "已有 voice_id" });
      continue;
    }
    const samplePath = character.local_sample_path;
    if (!samplePath) {
      results.push({ character: character.character, status: "FAILED", error: "没有本地样本路径" });
      continue;
    }
    try {
      const cloned = await cloneMiniMaxVoice(apiKey, character.character, samplePath);
      character.voice_id = cloned.voice_id;
      character.clone_file_id = cloned.file_id;
      results.push({ character: character.character, status: "SUCCESS", voice_id: cloned.voice_id });
    } catch (error) {
      results.push({ character: character.character, status: "FAILED", error: error.message });
    }
  }
  saveCharacters(characters);
  return { characters, results };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveCharacterConfig(characterMap, row, autoIndex) {
  const name = safeCharacterName(row.character);
  const current = characterMap.get(name);
  if (current && current.voice_id) return { config: current, autoCreated: false };

  const fallback = suggestedCharacter(name, autoIndex);
  if (current) {
    fallback.sample_url = current.sample_url || "";
    fallback.local_sample_path = current.local_sample_path || "";
  }
  characterMap.set(name, fallback);
  return { config: fallback, autoCreated: true };
}

async function generateAudio(payload, onLog = () => {}) {
  const apiKey = payload.apiKey || process.env.MINIMAX_API_KEY || DEFAULT_MINIMAX_API_KEY;
  if (!apiKey) throw new Error("缺少 MiniMax API Key。");

  const characterMap = new Map(
    (payload.characters || [])
      .filter((item) => item.character)
      .map((item) => [safeCharacterName(item.character), item]),
  );
  const episode = sanitizeFilename(payload.episode || "episode");
  let outputDir = payload.outputDir || DEFAULT_OUTPUT_DIR;
  if (!path.isAbsolute(outputDir)) outputDir = path.resolve(ROOT, outputDir);
  outputDir = path.join(outputDir, episode);
  fs.mkdirSync(outputDir, { recursive: true });

  const rows = payload.rows || [];
  const results = [];
  onLog(`开始生成：共 ${rows.length} 句台词。`);

  const uniqueCharacters = new Map();
  const cloneFailures = new Map();
  for (const row of rows) {
    const name = safeCharacterName(row.character);
    if (!uniqueCharacters.has(name)) {
      uniqueCharacters.set(name, resolveCharacterConfig(characterMap, row, 0).config);
    }
  }
  for (const [character, config] of uniqueCharacters.entries()) {
    if (!config.voice_id && config.local_sample_path) {
      cloneFailures.set(character, "生成阶段禁止自动克隆。请先手动克隆并保存 voice_id。");
    }
  }

  const workItems = [];
  const missingVoiceRows = [];
  for (const [idx, row] of rows.entries()) {
    const { config, autoCreated } = resolveCharacterConfig(characterMap, row, idx);
    const character = safeCharacterName(row.character);
    if (!config.voice_id) {
      const reason = config.local_sample_path
        ? `样本克隆失败，未获得 voice_id：${cloneFailures.get(character) || "未知错误"}`
        : "没有匹配到声音样本，也没有 voice_id。";
      missingVoiceRows.push({ idx, character, reason });
      continue;
    }
    workItems.push({ idx, row, config, character });
  }

  if (missingVoiceRows.length) {
    const details = missingVoiceRows
      .map((item) => `${item.character}（第 ${item.idx + 1} 句：${item.reason}）`)
      .join("；");
    onLog(`生成已停止：以下角色没有可用 voice_id：${details}`);
    throw new Error(`以下角色没有可用 voice_id，不能生成：${details}`);
  }

  async function generateOne(item) {
    const { idx, row, config, character } = item;
    try {
      onLog(`[${idx + 1}/${rows.length}] 提交 MiniMax 官方任务：${character} - ${row.line.slice(0, 24)}`);
      const taskId = await createMiniMaxTask(
        apiKey,
        row,
        config,
        onLog,
        idx,
        rows.length,
        payload.pronunciationDict || [],
      );
      onLog(`[${idx + 1}/${rows.length}] task_id=${taskId}，等待 MiniMax 生成。`);

      let final = null;
      for (let i = 0; i < Number(payload.maxPolls || 120); i += 1) {
        await sleep(Number(payload.pollSeconds || 2) * 1000);
        let queried;
        try {
          queried = await queryMiniMaxTask(apiKey, taskId);
        } catch (error) {
          onLog(`[${idx + 1}/${rows.length}] 查询暂时失败，继续重试：${error.message}`);
          continue;
        }
        const status = queried.status || queried.task_status || queried.taskStatus || "RUNNING";
        onLog(`[${idx + 1}/${rows.length}] MiniMax 状态：${status}`);
        if (["Success", "SUCCESS", "success", "Failed", "FAILED", "failed"].includes(status)) {
          final = queried;
          break;
        }
      }
      if (!final) throw new Error(`任务超时：${taskId}`);
      const finalStatus = final.status || final.task_status || final.taskStatus;
      if (!["Success", "SUCCESS", "success"].includes(finalStatus)) {
        throw new Error(final?.base_resp?.status_msg || final.errorMessage || JSON.stringify(final));
      }

      const fileId = final.file_id || final.fileId || final.audio_file_id || final?.result?.file_id;
      if (!fileId) throw new Error(`任务成功但没有 file_id：${JSON.stringify(final)}`);
      const url = await retrieveMiniMaxFile(apiKey, fileId);
      const outputFormat = row.output_format || "wav";
      const filename = `${sanitizeFilename(row.index)}_${sanitizeFilename(character)}_${sanitizeLineForFilename(row.line)}.${outputFormat}`;
      const outputPath = path.join(outputDir, filename);
      const savedPath = await downloadMiniMaxAudio(url, outputPath);
      onLog(`[${idx + 1}/${rows.length}] 已保存：${path.basename(savedPath)}`);
      results[idx] = { row, status: "SUCCESS", taskId, file: savedPath, url, voice_id: config.voice_id, provider: "minimax" };
    } catch (error) {
      onLog(`[${idx + 1}/${rows.length}] 失败：${character} - ${error.message}`);
      results[idx] = { row, status: "FAILED", error: error.message, voice_id: config.voice_id };
    }
  }

  const concurrency = Math.max(1, Math.min(2, Number(payload.concurrency || 1)));
  onLog(`生成并发：${concurrency} 线。`);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, workItems.length) }, async () => {
    while (cursor < workItems.length) {
      const item = workItems[cursor];
      cursor += 1;
      await generateOne(item);
    }
  });
  await Promise.all(workers);

  const manifest = path.join(outputDir, "manifest.json");
  const finalResults = results.filter(Boolean);
  fs.writeFileSync(manifest, JSON.stringify(finalResults, null, 2), "utf8");
  saveScriptCsv(rows, episode);
  saveCharacters(Array.from(characterMap.values()));
  lastOutputDir = outputDir;
  const ok = finalResults.filter((item) => item.status === "SUCCESS").length;
  const failed = finalResults.filter((item) => item.status === "FAILED").length;
  const skipped = finalResults.filter((item) => item.status === "SKIPPED").length;
  onLog(`生成完成：成功 ${ok}，失败 ${failed}，跳过 ${skipped}。`);
  onLog(`保存目录：${outputDir}`);
  onLog(`清单文件：${manifest}`);
  return { outputDir, results: finalResults, manifest, characters: Array.from(characterMap.values()) };
}

function createJob(payload) {
  const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const job = {
    id,
    status: "RUNNING",
    logs: [],
    result: null,
    error: "",
    createdAt: new Date().toISOString(),
  };
  jobs.set(id, job);

  const onLog = (message) => {
    job.logs.push({ time: new Date().toLocaleTimeString(), message });
    if (job.logs.length > 1000) job.logs.shift();
  };

  generateAudio(payload, onLog)
    .then((result) => {
      job.status = "SUCCESS";
      job.result = result;
    })
    .catch((error) => {
      job.status = "FAILED";
      job.error = error.message || String(error);
      onLog(`生成任务失败：${job.error}`);
    });

  return job;
}

async function handlePost(req, res) {
  const body = await readBody(req);
  if (req.url === "/api/config") {
    saveCharacters(body.characters || []);
    if (body.settings) saveAppSettings(body.settings);
    return sendJson(res, { ok: true });
  }
  if (req.url === "/api/parse-script") {
    const rows =
      body.parser === "deepseek"
        ? await parseScriptWithDeepSeek(body)
        : filterVisualDescriptions(normalizeRows(parseScript(body.script || "")));
    const csvPath = saveScriptCsv(rows, body.episode || "episode");
    const characterMerge = mergeMissingCharacters(body.characters || [], rows);
    return sendJson(res, {
      rows,
      csvPath,
      characters: characterMerge.merged,
      addedCharacters: characterMerge.added,
    });
  }
  if (req.url === "/api/generate") {
    return sendJson(res, createJob(body));
  }
  if (req.url === "/api/upload-media") {
    return sendJson(res, await uploadMedia(body));
  }
  if (req.url === "/api/open-folder") {
    const requested = body.path || lastOutputDir || DEFAULT_OUTPUT_DIR;
    const folder = fs.existsSync(requested) && fs.statSync(requested).isFile() ? path.dirname(requested) : requested;
    if (!folder || !fs.existsSync(folder)) throw new Error("文件夹不存在。");
    childProcess.spawn("explorer.exe", [folder], { detached: true, stdio: "ignore" }).unref();
    return sendJson(res, { ok: true, folder });
  }
  if (req.url === "/api/map-samples") {
    const folder = body.folder;
    const samples = listAudioSamples(folder);
    const characters = body.characters || [];
    const mapped = characters.map((item) => {
      const sample = matchSampleToCharacter(item.character, samples);
      return sample ? { ...item, local_sample_path: sample.file, sample_name: sample.name } : item;
    });
    const matched = mapped.filter((item) => item.local_sample_path).length;
    return sendJson(res, { characters: mapped, samples, matched });
  }
  if (req.url === "/api/clone-voices") {
    return sendJson(res, await cloneMissingVoices(body));
  }
  return sendJson(res, { error: "Not found" }, 404);
}

function handleGet(req, res) {
  const requestUrl = new URL(req.url, "http://127.0.0.1");
  if (requestUrl.pathname === "/api/audio") {
    const filePath = requestUrl.searchParams.get("path");
    if (!filePath || !path.isAbsolute(filePath) || !fs.existsSync(filePath) || !isAudioFile(filePath)) {
      return sendJson(res, { error: "Audio not found" }, 404);
    }
    return sendFile(res, filePath);
  }
  if (requestUrl.pathname === "/api/config") {
    return sendJson(res, {
      characters: loadCharacters(),
      systemVoices: SYSTEM_VOICES,
      defaultOutputDir: DEFAULT_OUTPUT_DIR,
      settings: loadAppSettings(),
    });
  }
  if (requestUrl.pathname === "/api/job") {
    const job = jobs.get(requestUrl.searchParams.get("id"));
    if (!job) return sendJson(res, { error: "Job not found" }, 404);
    return sendJson(res, job);
  }

  const safePath = requestUrl.pathname === "/" ? "index.html" : decodeURIComponent(requestUrl.pathname.replace(/^\//, ""));
  const filePath = path.resolve(STATIC_DIR, safePath);
  if (filePath.startsWith(STATIC_DIR) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    return sendFile(res, filePath);
  }
  return sendJson(res, { error: "Not found" }, 404);
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "GET") return handleGet(req, res);
    if (req.method === "POST") return await handlePost(req, res);
    return sendJson(res, { error: "Method not allowed" }, 405);
  } catch (error) {
    return sendJson(res, { error: error.message || String(error) }, 400);
  }
});

const port = Number(process.env.PORT || 8765);
server.listen(port, "127.0.0.1", () => {
  console.log(`AI dubbing workbench started: http://127.0.0.1:${port}`);
});
