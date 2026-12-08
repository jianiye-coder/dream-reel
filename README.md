# Dream Reel

A dream journal that helps you remember. Write down the fragments you wake up with, let a gentle conversation draw out the rest, and develop the dream into a picture you can keep.

**[Open Dream Reel →](https://dream-reel.vercel.app/)** · [English](#english) · [中文](#中文)

![Dream Reel](public/images/dream-reel-film-poster.jpg)

## English

### Why

Dream Reel started with my own habit of jotting dreams into a notes app. The fragments were easy to collect and hard to look back on together. I wanted one place to keep them, turn them into pictures, and notice the people, places and feelings that keep coming back, and how they connect to waking life.

Remembering a dream is a small gift: a way to know yourself a little better.

### What you can do

- **Write it down before it fades.** Type or dictate (in browsers that support speech input). Entries save as you go. Optionally note when you slept, how well, and what you ate or did before bed.
- **Remember more.** Dream Reel asks a few follow-up questions about what you wrote, to help you recover details before anything is analysed.
- **Talk through how you feel.** Switch from recalling to reflecting: how you woke up feeling, how you slept, what's on your mind. You don't need to remember a dream for this. You can download a note of your own words to bring to a counsellor; Dream Reel doesn't send it to anyone.
- **See what the dream holds.** A suggested title, emotions, people, places, symbols and sleep notes, all of which you can edit.
- **Develop it in the darkroom.** Your dream becomes an image, developed like a photograph under an amber safelight and hung up to dry. It's saved to your archive automatically, and you can download it too.
- **Look back.** A calendar, the people and places that recur across your dreams, a recap of your latest week, and Markdown or JSON export.
- **Morning Pages.** A separate private notebook for daily freewriting and sketching. It is never sent to AI.
- **English and Chinese**, switchable at any time.

### Plans

Free includes 30 dream entries, 5 analyses and 5 images each month. **Plus** ($1.99/month) has unlimited entries, plus 20 analyses and 20 images a month. Each AI reply in a conversation also counts as one analysis. Cancel anytime from your account page.

### Your privacy

- Dream text and Morning Pages are encrypted at rest (AES-256-GCM). This is not end-to-end encryption: the server decrypts your text to show it to you, and when you ask for analysis, conversation or an image, the relevant text goes to the AI provider (Groq or OpenAI for text; Flatkey or OpenAI for images).
- Everything else is stored unencrypted: title, emotions, stress score, people, places, symbols, your sleep and pre-bed notes, and the scene description used to make the image.
- Generated images are stored at public links. Anyone with an image's link can open it.
- Relationship labels, keyword aliases and the genders you set for yourself and the people in your dreams stay in your browser and don't sync between devices. Genders are sent along with image requests.
- Dictation uses your browser's own speech service (Chrome, for example, sends audio to Google), not Dream Reel.
- Dream Reel doesn't log your dreams, prompts or AI replies.
- To delete your account and everything in it, email the address below; it's done within 30 days.
- AI-generated emotions, stress scores and interpretations can be wrong. They are not a diagnosis, and Dream Reel is not therapy.

See the [Privacy Policy](https://dream-reel.vercel.app/privacy), [Terms](https://dream-reel.vercel.app/terms) and [Refund Policy](https://dream-reel.vercel.app/refund).

### How it's built

Next.js 16 (App Router), React 19 and TypeScript, with a hand-made notebook design system in plain CSS ([DESIGN.md](DESIGN.md)). It uses PostgreSQL, Auth.js and Stripe. Groq and OpenAI handle text, and Flatkey or OpenAI handle images, stored in Vercel Blob. It's hosted on Vercel.

**For developers:** every change has to pass lint, strict type checking, a dead-code check, unit and database tests, a production build and a dependency audit before it merges. The code follows [ten written rules](docs/golden-principles.md), and the configuration and operations runbook is in [docs/operations.md](docs/operations.md).

---

## 中文

### 缘起

Dream Reel 起源于我自己在备忘录里记梦的习惯。片段攒得很快，却很难放在一起回看。我想要一个地方，把梦留下来、让它变成画面，也看见那些反复出现的人、地方和情绪，以及它们和醒着的生活有什么关联。

记住一个梦，是一份小小的礼物：让你多认识自己一点。

### 你可以做什么

- **趁还没忘，先记下来。** 打字或语音输入（取决于浏览器是否支持），边写边自动保存。也可以顺手记下入睡时间、睡得好不好、睡前吃了什么、做了什么。
- **想起更多。** Dream Reel 会根据你写的内容追问几句，帮你在分析之前把细节找回来。
- **聊聊心情。** 从回忆切换到倾诉：醒来时的感受、睡眠、心里挂着的事。不记得梦也可以。还能把你自己说过的话下载成一份记录，带去和咨询师聊；Dream Reel 不会把这份记录发给任何人。
- **看见梦里有什么。** 建议标题、情绪、人物、地点、意象和睡眠观察，全部可以修改。
- **在暗房里显影。** 梦变成一张图，在琥珀色的安全灯下像照片一样慢慢显影，再挂起来晾干。图片会自动收进你的梦境档案，也可以下载。
- **回头看。** 日历、在梦里反复出现的人物与地点、最近一周的小结，以及 Markdown / JSON 导出。
- **晨间书写。** 一本独立的私人笔记本，用来每天自由书写和涂画，永远不会发给 AI。
- **中英双语**，随时切换。

### 方案

免费版每月 30 篇梦境、5 次分析、5 张图片。**Plus**（每月 $1.99）梦境篇数不限，每月 20 次分析、20 张图片。对话里 AI 的每一次回复也算一次分析。随时可在账号页取消。

### 你的隐私

- 梦境正文和晨间书写在服务器上加密保存（AES-256-GCM）。这不是端到端加密：服务器需要解密才能显示给你；当你请求分析、对话或生图时，相关文字会发送给 AI 服务商（文本用 Groq 或 OpenAI，图片用 Flatkey 或 OpenAI）。
- 其余内容不加密保存：标题、情绪、压力分数、人物、地点、意象、睡眠与睡前记录，以及用来生成图片的场景描述。
- 生成的图片存放在公开链接上，拿到链接的人可以打开。
- 档案里的人物关系、关键词别名，以及你给自己和梦中人物设置的性别，只存在你的浏览器里，不会在设备间同步；性别会随生图请求一起发送。
- 语音输入使用浏览器自带的语音服务（例如 Chrome 会把音频发给 Google），不经过 Dream Reel。
- Dream Reel 不记录你的梦境、提示词或 AI 回复。
- 想删除账号和其中的所有内容，请发邮件到下方地址，30 天内完成。
- AI 给出的情绪、压力分数和解读可能不准确，不是诊断；Dream Reel 也不是心理治疗。

详见[隐私政策](https://dream-reel.vercel.app/privacy)、[服务条款](https://dream-reel.vercel.app/terms)和[退款政策](https://dream-reel.vercel.app/refund)。

### 技术

Next.js 16（App Router）、React 19、TypeScript，界面是纯 CSS 手写的笔记本设计系统（[DESIGN.md](DESIGN.md)）。数据库是 PostgreSQL，另用 Auth.js 和 Stripe。文本 AI 用 Groq / OpenAI，图片用 Flatkey / OpenAI，存进 Vercel Blob，部署在 Vercel。

**给开发者：** 每次改动合并前都要通过 lint、严格类型检查、死代码检查、单元与数据库测试、生产构建和依赖审计。代码遵循[十条成文规则](docs/golden-principles.md)，配置与运维手册见 [docs/operations.md](docs/operations.md)。

---

[MIT License](LICENSE) · © 2026 Jiani Ye · [yejiani0831@gmail.com](mailto:yejiani0831@gmail.com)
