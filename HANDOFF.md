# Hait1Music v2 — HANDOFF

Краткий контекст проекта для продолжения работы в новом чате.
Репозиторий: `https://github.com/hait113/Hait1Music`
Локальная папка: `A:\projects\Hait1Music`
Цель: автономный музыкальный плеер для ~10 друзей — **Windows `.exe`** (Electron) и **Android `.apk`** (Capacitor) из одной кодовой базы, без платных серверов и мёртвых Piped/Invidious зеркал.

---

## 1. Модульная структура проекта

- `index.html` — редирект на `./www/index.html` (для обратной совместимости с GitHub Pages)
- `package.json` — конфиг Electron (`electron-builder`) и Capacitor
- `capacitor.config.json` — конфиг Android (`com.hait1.music`, `webDir: "www"`, `CapacitorHttp: { enabled: true }`)
- `android/` — инициализированный Capacitor Android-проект (`npx cap add android` + `npx cap sync android` уже выполнены)
- `.github/workflows/build.yml` — GitHub Actions для автосборки Windows `.exe` и Android `.apk`
- `electron/` — десктопная обёртка (Windows `.exe`):
  - `main.js` — локальный HTTP-сервер (`127.0.0.1:17413`) для статики `www/` + чанковый стрим-прокси `/stream` + IPC `native-fetch-json` + системный трей + глобальные медиа-клавиши
  - `preload.js` — мост `window.Hait1Native` (`isElectron`, `proxyPort`, `fetchJson`, `updateDiscordRpc`, `onMediaKey`)
  - `discord-rpc.js` — Discord Rich Presence напрямую через Windows Named Pipe (`\\?\pipe\discord-ipc-0`), без нативных C++ аддонов
- `www/` — общая фронтенд-база (ES-модули, без сборщика):
  - `index.html`, `css/style.css`, `manifest.json`, `sw.js`, `icons/icon.png` (512px), `icons/icon-192.png`
  - `js/native-bridge.js` — единый адаптер HTTP/стримов под Electron, CapacitorHttp (Android) и Web
  - `js/state.js` — состояние, `localStorage` + Telegram CloudStorage (чанки), константы, хелперы
  - `js/engine.js` — нативный YouTube Music InnerTube (поиск, радио `RDAMVM`, импорт YT-плейлистов, извлечение потоков), Audius, LRCLIB (умная чистка названий)
  - `js/audio-fx.js` — 5-полосный Web Audio эквалайзер с пресетами + `AnalyserNode` для волны под бит
  - `js/offline-cache.js` — офлайн-кэш аудио в IndexedDB (`Hait1MusicOfflineDB`)
  - `js/party.js` — «Слушать вместе» (WebRTC-комнаты через PeerJS по 6-значному коду) + коды обмена плейлистами (`h1m-pl:...`)
  - `js/player.js` — контроллер воспроизведения, Media Session API, «Моя волна» с чипами настроения, Canvas Silk Wave
  - `js/ui.js` — рендер всех экранов, кастомные модалки (EQ, Party, Плейлисты, Настройки), drag-and-drop очереди, автоскролл караоке-текста
  - `js/app.js` — инициализация, биндинги, горячие клавиши

---

## 2. Критические технические решения (НЕ ЛОМАТЬ!)

1. **Локальный HTTP-сервер вместо `file://` в Electron (`127.0.0.1:17413`)**
   - `electron/main.js` отдаёт `www/` по `http://127.0.0.1:17413/index.html`, а не через `loadFile()`.
   - Причина: на `file://` Chromium блокирует `<script type="module">` по CORS. Фиксированный порт `17413` нужен, чтобы `localStorage` и `IndexedDB` сохранялись между перезапусками.
2. **YouTube InnerTube вместо мёртвых Piped/Invidious зеркал**
   - Все старые публичные Piped (6/6) и Invidious (5/5) зеркала мертвы.
   - Поиск и радио работают через `music.youtube.com/youtubei/v1/search` (`WEB_REMIX`) и `/next` (`RDAMVM<vid>`).
   - Потоки берутся через `www.youtube.com/youtubei/v1/player` с `visitorData`: сначала клиент **`IOS`**, при неудаче — фолбэк на **`ANDROID`**.
3. **Приоритет WebM/Opus (`itag 251`) + `ffmpeg-static` для AAC-only треков**
   - Стандартный Electron не содержит проприетарный кодек `AAC` (`audio/mp4`).
   - 90% треков YouTube имеют `audio/webm; codecs="opus"` (`itag 251`) — в `engine.js` они выбираются первыми (прямой поток, полная перемотка, 0% CPU).
   - У ~10% треков на YouTube есть только `MP4/AAC` (напр., «Бассейн», «Ямакаси»). На Android они играют нативно, а в Electron `engine.js` ставит флаг `&transcode=1`, и `electron/main.js` прогоняет поток через `ffmpeg-static` (`-i pipe:0 -c:a libmp3lame -b:a 192k -f mp3 pipe:1`).
   - В `package.json` обязательно оставлять `"asarUnpack": ["node_modules/ffmpeg-static/**"]`, а в `main.js` заменять `app.asar` на `app.asar.unpacked`, иначе `ffmpeg.exe` не запустится из упакованного `.exe`.
4. **Чанковый Range-прокси по 256 КБ (`CHUNK_SIZE = 262144`) в `electron/main.js`**
   - YouTube `googlevideo.com` для `IOS`-ссылок отдаёт **`403 Forbidden`** на запросы без `Range`, с `Range: bytes=0-`, или с чанками ≥ 512 КБ (512 КБ падает на 2-м чанке).
   - Чанки ровно по **256 КБ (`262144` байт)** стабильно отдают `206 Partial Content`. Поэтому `/stream` в `main.js` сам режет запросы к `googlevideo.com` на 256 КБ чанки (и для прямого Opus, и для подачи в `ffmpeg` через `pipe:0`).
5. **Сборка Windows `.exe` без прав админа**
   - В `package.json -> build.win` стоит `"signAndEditExecutable": false`, а сборка запускается с `$env:CSC_IDENTITY_AUTO_DISCOVERY='false'`. Без этого `electron-builder` скачивает `winCodeSign-2.6.0.7z`, который падает на Windows при распаковке macOS-симлинков без прав администратора.
   - Перед пересборкой `.exe` закрывать запущенный процесс (`Stop-Process -Name 'Hait1Music*' -Force`), иначе файл в `dist/` заблокирован.
   - На ПК стоит **npm 11**, который не запускает `postinstall`-скрипты автоматически: после `npm install` нужно вручную запускать `node node_modules/electron/install.js` и `node node_modules/ffmpeg-static/install.js` (учесть это и в GitHub Actions!).
   - На ПК нет `git` и `java` в `PATH` (установлены `node v26.14.0`, `npm 11.21.3`, `python 3.11.9`).

---

## 3. Текущий статус и следующие шаги

- **Сделано:** собран свежий `dist/Hait1Music-2.0.0-Portable.exe` (~95 МБ, сборка `02:09:00`) уже с чанковым 256 КБ прокси и `ffmpeg-static`.
- **Шаг 1 (сейчас):** пользователь ещё не протестировал эту сборку — проверить воспроизведение проблемных треков («Катакомбы 2», «Бассейн», «Ямакаси»), перемотку, эквалайзер, «Мою волну», «Слушать вместе» и Discord RPC.
- **Шаг 2 (Android `.apk`):** убедиться, что в Android WebView `googlevideo.com` не упирается в тот же `403` без 256 КБ чанков (если упирается — сделать аналогичный мини-прокси/плагин или проверить поведение `ANDROID`-клиента на реальном устройстве), и проверить работу `CapacitorHttp`.
- **Шаг 3 (GitHub + CI):**
  - В `.github/workflows/build.yml` добавить запуск `node node_modules/ffmpeg-static/install.js` (на случай npm 11) и `CSC_IDENTITY_AUTO_DISCOVERY: false`.
  - Помочь пользователю залить обновлённый проект в `hait113/Hait1Music` (поставить `git` или через GitHub Desktop / веб) и прогнать первую автосборку `.exe` + `.apk` в GitHub Actions.
