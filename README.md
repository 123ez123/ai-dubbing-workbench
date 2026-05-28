# AI 自动配音工作台

本项目是一个本地运行的网页工具，用于把动画番剧剧本拆分成角色台词，再调用 MiniMax 生成带情绪的本地 WAV 配音。

## 功能

- 使用 DeepSeek 拆分剧本、识别角色、台词、情绪和官方语气词
- 自动按本地声音样本文件夹匹配角色
- 使用 MiniMax `speech-2.8-turbo` 批量生成 WAV
- 新角色可手动克隆音色，克隆前有二次确认
- 批量生成不会自动克隆，避免误消耗余额
- 语速、音高、音量固定，情绪主要靠官方语气词和强度表达

## 启动

安装 Node.js 后，在项目目录运行：

```powershell
node server.js
```

然后打开：

```text
http://127.0.0.1:8765
```

也可以双击 `启动配音工作台.bat`。

## API Key

不要把真实 API Key 提交到 GitHub。推荐用环境变量：

```powershell
$env:MINIMAX_API_KEY="你的 MiniMax API Key"
$env:DEEPSEEK_API_KEY="你的 DeepSeek API Key"
node server.js
```

也可以在界面的“运行设置”里临时输入。

## 常用流程

1. 在“运行设置”里填写声音样本文件夹和输出文件夹。
2. 输入剧本，点击“拆分剧本”。
3. 检查拆分结果里的角色、情绪、语气词和台词。
4. 如果有新角色没有 `voice_id`，展开“音色克隆”，手动克隆缺失音色。
5. 点击“批量生成配音”。
6. 在右侧播放结果，或点击“打开文件夹”查看 WAV 文件。

## 不会提交到仓库的内容

`.gitignore` 默认排除了：

- `output/` 生成音频
- `work/` 临时文件
- `角色声音/` 本地声音样本
- `config/*.json` 本地配置和 voice_id
- `.env` 本地密钥文件

如果要在另一台电脑复用角色 `voice_id`，请手动备份本机的 `config/characters.json`。
