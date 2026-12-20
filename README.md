# Home Panel — Google Home в боковой панели Chrome (Material Design 3)

Расширение для Google Chrome (Manifest V3, side panel), которое управляет **настоящим
аккаунтом Google Home** прямо из браузера — без Home Assistant, Docker и сторонних серверов.
Панель общается с тем же внутренним API **Foyer**, который использует приложение Google Home
для Android и веб-версия `home.google.com`.

![Home Panel](icons/icon128.png)

## Возможности

- **Обзор** — сводка «активно N из M», температура от термостата, поиск, фильтр по комнатам, избранное.
- **Устройства**:
  - свет — вкл/выкл, яркость, температура света (кельвины);
  - розетки, выключатели и умные приборы — вкл/выкл;
  - термостат Nest — режимы (`off`, `heat`, `cool`, `eco`, …), цель ±0.5°, текущая температура;
  - замки — запирание и отпирание с **PIN-кодом** (Google запрашивает PIN при отпирании);
  - колонки, ТВ и дисплеи — громкость, без звука, play/pause/stop;
  - датчики и камеры — только отображение статуса.
- **Комнаты** — комнаты из вашего дома Google, превью устройств и счётчики активности.
- **Камеры** — плитки камер со статусом и кнопкой перехода в Google Home (видеопоток в расширении недоступен, см. «Ограничения»).
- **Рутины** — автоматизации Google Home, которые можно запустить вручную (по голосу/кнопке).
  Рутины по расписанию и условиям показываются неактивными.
- **Демо-режим** — 18 примерных устройств и 5 рутин, чтобы посмотреть интерфейс без входа в аккаунт
  (PIN в демо-режиме: `1234`).
- **Темы**: авто / светлая / тёмная. Токены — baseline-палитра Material 3, Roboto (кириллица и
  латиница) и Material Symbols Outlined упакованы в расширение, так что интернет для интерфейса не нужен.
- **Автообновление**: опрос состояний каждые 10 секунд, перечитывание списка устройств раз в 5 минут,
  кнопка ручного обновления.

## Установка

1. Откройте `chrome://extensions`.
2. Включите **Режим разработчика**.
3. **Загрузить распакованное расширение** → выберите папку `home-panel`.
4. Нажмите на иконку расширения на панели — откроется боковая панель.

При первом запуске включён демо-режим. Чтобы подключить свой дом, нажмите на строку состояния
(или шестерёнку) и выберите один из способов входа.

### Способ 1 — «Войти через Google» (как в приложении Google Home)

1. Нажмите **Войти через Google** — откроется настоящая страница входа Google
   (`accounts.google.com/EmbeddedSetup`). Пароль вводится только на google.com, панель его не видит.
2. После входа Google ставит cookie `oauth_token` (начинается с `oauth2_4/…`). Панель забирает его,
   меняет на master token (`aas_et/…`) через `android.clients.google.com/auth` и сама закрывает вкладку.
3. Панель подключается к дому и сохраняет master token локально.

### Способ 2 — «Использовать вход с home.google.com» (без повторного входа)

Если вы уже вошли в Google в этом Chrome (например, открывали `home.google.com`), панель возьмёт
cookies `SAPISID` / `__Secure-1PAPISID` / `__Secure-3PAPISID` для `google.com` и будет подписывать
запросы заголовком `SAPISIDHASH` с публичным веб-ключом — так же, как это делает `home.google.com`.

### Способ 3 — вручную

В разделе «Ввести токен вручную» можно вставить:

- `oauth_token` (`oauth2_4/…`) — панель сама обменяет его на master token;
- готовый master token (`aas_et/…`).

**Демо** — переключает панель в демо-режим, сохраняя текущую сессию и токены в `chrome.storage.local`:
вернуться обратно к Google Home можно кнопкой **Вернуться** в баннере демо-режима или в настройках.

**Выйти** — стирает токены из `chrome.storage.local` (в том числе прямо из демо-режима) и возвращает экран входа в демо-режиме.

## Как это устроено

- Транспорт: `POST https://googlehomefoyer-pa.clients6.google.com/$rpc/google.internal.home.foyer.v1.<Service>/<Method>`
  с телом `application/json+protobuf` — вложенные JSON-массивы, повторяющие protobuf-сообщения
  (номера полей = индексы массива). Ответ может начинаться с XSSI-префикса `)]}'`, он отбрасывается.
- Авторизация по master token: `gpsoauth` → короткоживущий bearer для scope
  `oauth2:https://www.googleapis.com/auth/homegraph` с client id приложения Google Home для Android
  (`com.google.android.apps.chromecast.app`). При 401/403 токен сбрасывается и запрос повторяется один раз.
- Авторизация по веб-сессии: `Authorization: SAPISIDHASH <ts>_<sha1(ts + " " + SAPISID + " " + "https://home.google.com")>`
  + `X-Goog-Api-Key` (публичный ключ веб-клиента) + `X-Goog-AuthUser: 0`.
- Используемые методы: `StructuresService/GetHomeGraph`, `HomeControlService/GetTraits`,
  `HomeControlService/UpdateTraits`, `AutomationService/ListAutomations`, `AutomationService/ExecuteAutomation`.
- Запись свойств: `onOff`, `brightness`, `color.colorTemperature`, `volume.currentVolume`,
  `volume.isMuted`, `lockUnlock.isLocked` (+ `pin` при отпирании), `temperatureSetting`
  (`mode` + уставка в единицах отображения устройства), `mediaState.playbackState`.
- Протокол восстановлен по открытым исследованиям внутреннего API Google Home
  (в частности, проект `ericmigi/googlehome-mcp` и `docs/PROTOCOL.md` / `docs/TRAITS.md`).

## Архитектура

```
manifest.json        MV3: sidePanel + storage + cookies + host_permissions на Google
background.js        открывает side panel по клику на иконку
sidepanel.html       разметка оболочки
css/tokens.css       токены Material 3 (цвета, типографика, форма, motion)
css/app.css          компоненты: app bar, карточки, switch, slider, chips, sheet, snackbar
css/fonts.css        @font-face Roboto (сгенерирован)
fonts/*.woff2        Roboto 400/500/700, latin + cyrillic
js/icons.js          Material Symbols Outlined (сгенерирован)
js/foyer-codec.js    кодирование/декодирование позиционных JSON-массивов Foyer
js/gpsoauth.js       обмен oauth_token → master token → bearer (android.clients.google.com/auth)
js/foyer.js          FoyerAuth (bearer), WebSessionAuth (SAPISIDHASH), FoyerClient (RPC), cookie-хелперы
js/google.js         бэкенд GoogleHome: граф дома, комнаты, устройства, опрос, управление
js/demo.js           демо-бэкенд с тем же интерфейсом
js/model.js          маппинг устройств Foyer в типы контролов, иконки и подписи
js/app.js            состояние, рендер, обработка действий, вход/выход
js/util.js           хелперы (storage, ripple, экранирование, redactSecrets)
scripts/             генераторы иконок/шрифтов и dev-сервер
```

`GoogleHome` и `DemoHome` реализуют один интерфейс (`devices`, `rooms`, `automations`, `onStates`,
`onConnection`, `connect`, `refresh`, `setOnOff`, `setBrightness`, `setColorTemperature`,
`setVolume`, `setMuted`, `setLocked`, `setThermostat`, `mediaCommand`, `runAutomation`),
поэтому UI не знает, откуда данные.

## Разработка и проверка

```bash
node scripts/serve.mjs        # превью в обычном браузере: http://localhost:8765/sidepanel.html
node scripts/fetch-icons.mjs  # перегенерировать js/icons.js из Material Symbols
node scripts/fetch-fonts.mjs  # перегенерировать css/fonts.css и fonts/
powershell -File scripts/make-icons.ps1   # перерисовать PNG-иконки расширения
node --check js/*.js          # проверка синтаксиса (в package.json стоит "type": "module")
```

Для локальных тестов без аккаунта Google в `chrome.storage.local` (или `localStorage` с префиксом
`hp:` в превью) можно переопределить адреса API ключами `foyerBase` и `authBase` — на них
переключаются `FoyerClient` и `GpsOAuth`. В обычном режиме эти ключи пусты и используются
настоящие адреса Google. В репозитории есть самопроверки кодека/интеграции, гонявшие панель против
локального мок-сервера Foyer + gpsoauth (включая реальный Chrome 159 с загруженным unpacked-расширением:
вход по master token, вход через `oauth_token`, веб-сессия, ручной токен, управление светом,
термостатом, замком с PIN, медиа и рутинами).

## Ограничения и риски

- **Неофициальный API.** Foyer — внутренний API Google; он может измениться или сломаться в любой
  момент без предупреждения. Расширение не связано с Google. Использование внутреннего API может
  противоречить условиям использования Google — вы делаете это на свой риск.
- **Проверка на реальном аккаунте.** Код проверен на мок-сервере, повторяющем протокол, но не
  тестировался на живом аккаунте Google. Если Google изменил формат запроса/ответа или требует
  дополнительных заголовков, подключение может не сработать — в этом случае пригодятся логи из
  консоли панели (секреты в сообщениях об ошибках маскируются).
- **Вход через EmbeddedSetup.** Страница `accounts.google.com/EmbeddedSetup` предназначена для
  встроенных WebView; в обычной вкладке Chrome Google может её заблокировать. Тогда используйте
  способ 2 (`home.google.com`) или ручной токен.
- **Хранение секретов.** Master token (или сессия через cookies) даёт доступ к вашему дому и
  хранится в `chrome.storage.local` в открытом виде — это локальное хранилище профиля Chrome, оно
  не синхронизируется между устройствами. Не ставьте расширение на общий компьютер. При выходе токен
  стирается из хранилища.
- **PIN замка.** PIN запрашивается у вас и отправляется только в Google в запросе отпирания.
  Если включить «Запомнить PIN», он сохраняется в `chrome.storage.local` в открытом виде; по
  умолчанию PIN не запоминается.
- **Камеры.** В протоколе Foyer нет метода получения снимка или видеопотока, поэтому камеры
  показываются только плитками со статусом; для просмотра видео откроется `home.google.com`.
- **Несколько домов.** Панель работает с первым домом (structure) из `GetHomeGraph`; переключателя
  домов нет. Добавление, удаление и переименование устройств/комнат не поддерживаются.
- **Рутины.** Запускаются только автоматизации с флагом ручного запуска; расписания и условия
  отображаются, но не запускаются.
- **Медиа.** Доступны громкость, mute и play/pause/stop; переключение треков и выбор источника в
  протоколе не описаны и не поддерживаются. Цветной RGB-свет не настраивается — только температура света.
- **Однопользовательский режим.** Расширение читает cookies Google только для входа; пароль и
  содержимое страниц оно не видит. `host_permissions` ограничены доменами Google, необходимыми для
  работы API и cookie-входа.
- Для личного использования расширение ставится как unpacked; для публикации в Chrome Web Store
  потребуется отдельное обоснование разрешений `cookies` и `host_permissions`.
