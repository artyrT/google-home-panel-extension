# Tasks

## 1. Логика переключения и возврата сессии

- [x] 1.1 В [js/app.js](file:///Users/admin/Documents/git/google-home-panel-extension/js/app.js) выделить helper `sessionLabel()` для подписи сохранённого типа сессии (`Сессия home.google.com` / `Вход через Google`), добавить функцию `switchToLive()` (с проверкой `hasCredentials()`, записью `{ ghMode: 'live' }`, закрытием шторки, вызовом `boot('live')` и тостом успеха без дублирования тоста ошибки), зарегистрировать `case 'resume-session'` в `handleAction()` и проверить синтаксис командой `node --check js/app.js`.
- [x] 1.2 В [js/app.js](file:///Users/admin/Documents/git/google-home-panel-extension/js/app.js) адаптировать текст тоста в `signOut()` для случая выхода из демо-режима (`Выход выполнен` вместо `Выход выполнен, включён демо-режим`), убедившись, что `switchToDemo()` по-прежнему меняет только `ghMode: 'demo'` и не затрагивает `ghMasterToken`, `ghAndroidId`, `ghAuthMode` и `lockPin`; проверить синтаксис командой `node --check js/app.js`.

## 2. UI демо-режима при сохранённой сессии

- [x] 2.1 В [js/app.js](file:///Users/admin/Documents/git/google-home-panel-extension/js/app.js) обновить `demoBanner()` так, чтобы при `hasCredentials()` показывался текст о сохранённой сессии и кнопка **Вернуться** (`data-action="resume-session"`), а без учётных данных сохранялся прежний баннер с кнопкой **Войти**; проверить оба состояния в превью `node scripts/serve.mjs` (с заданными и пустыми `hp:ghMasterToken` / `hp:ghAuthMode`).
- [x] 2.2 В [js/app.js](file:///Users/admin/Documents/git/google-home-panel-extension/js/app.js) обновить `renderStatus()` так, чтобы при `state.mode === 'demo' && hasCredentials()` строка состояния отображала `Демо-режим · сессия сохранена` и хвост `Настройки`, а без сессии — прежние `Демо-режим · примерные данные` и `Войти`; проверить в превью.
- [x] 2.3 В [js/app.js](file:///Users/admin/Documents/git/google-home-panel-extension/js/app.js) обновить `renderSheet()` так, чтобы при `state.mode === 'demo' && hasCredentials()` (вне процесса `state.signIn`) отображались строка `Сохранённая сессия` с `sessionLabel()`, кнопка **Вернуться** (`btn--filled`, `data-action="resume-session"`) и кнопка **Выйти** (`btn--outlined`, `data-action="signout"`), используя только существующие иконки из `js/icons.js`; проверить в превью, что при нажатии **Выйти** возвращается форма первичного входа.
- [x] 2.4 Обновить описание демо-режима и выхода в [README.md](file:///Users/admin/Documents/git/google-home-panel-extension/README.md), явно указав, что переключение в демо-режим сохраняет сессию и позволяет вернуться кнопкой **Вернуться**, а **Выйти** удаляет токены; убедиться, что формулировки соответствуют реализованному UI.

## 3. Проверка сценариев интеграции

- [x] 3.1 Запустить `node --check js/*.js` и проверить, что все JS-модули проходят проверку синтаксиса без ошибок.
- [x] 3.2 Проверить в браузере (через `node scripts/serve.mjs` или загруженное расширение) сквозные сценарии из [spec.md](file:///Users/admin/Documents/git/google-home-panel-extension/openspec/changes/preserve-session-in-demo-mode/specs/session-mode-switching/spec.md): (а) переход `live` (`master` и `web`) → `demo` с сохранением ключей в хранилище, (б) перезагрузка страницы/панели в `demo` с отображением сохранённой сессии, (в) возврат **Вернуться** из баннера и настроек без повторного входа с сохранением `ghMode: 'live'` после перезагрузки, (г) ошибка подключения при возврате (переход в `error` без потери данных), (д) переход `error` → `demo` → возврат, (е) **Выйти** из `demo` с полной очисткой ключей и возвратом UI первичного входа.

## Workflow follow-up

- После реализации и проверки архивировать изменение через `openspec archive preserve-session-in-demo-mode`.
