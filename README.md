# Hait1Music v2

Автономный музыкальный плеер для себя и кентов — **Windows `.exe`** (Electron) и **Android `.apk`** (Capacitor) из одной кодовой базы.

## Фичи
- **Нативный YouTube Music движок** (прямой InnerTube API без мёртвых Piped/Invidious зеркал) + Audius
- **«Моя волна»** с выбором настроения (Всё / Энергия / Чилл / Ночь / Открытия) на базе YouTube Music Radio
- **5-полосный Web Audio Эквалайзер** + пресеты (Bass Boost, Phonk, Вокал, Ночной, Рок)
- **Живая волна на Canvas**, реагирующая на бит трека
- **Офлайн-кэш треков** (кнопка ⬇ на треках)
- **«Слушать вместе»** (WebRTC-комнаты по 6-значному коду без сервера)
- **Обмен плейлистами** с кентами + **импорт YouTube-плейлистов по ссылке**
- **Караоке-тексты (LRCLIB)** с умной чисткой названий и автоскроллом
- **Windows `.exe`**: Discord Rich Presence, системный трей, глобальные медиа-клавиши

## Команды
```powershell
npm install
npm start                # запустить десктоп-приложение на ПК
npm run build:win        # собрать Windows .exe (portable + установщик) в папку dist/
```

## Автосборка `.exe` и `.apk` на GitHub
При пуше в ветку `main` запускается GitHub Actions (`.github/workflows/build.yml`), который сам собирает:
- `Hait1Music-Windows-EXE` (`.exe` установщик и portable)
- `Hait1Music-Android-APK` (`.apk` для Android)

Скачать готовые файлы можно во вкладке **Actions** в репозитории GitHub.
