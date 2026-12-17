# ГолосТаб

Веб-приложение для iPhone: напеваете гитарное соло — получаете список нот
(а на следующих этапах — табулатуру для электрогитары, строй E A D G B E, 22 лада).

Звук не покидает телефон: распознавание идёт прямо в браузере.

## Этапы
1. ✅ Запись, прослушивание, список нот от SwiftF0, проигрывание нот звуком гитары.
2. ✅ Модули basic-pitch и pitchy, экран сравнения. Сверх плана: метроном, ритм, тональность.
3. Табулатура с выбором удобной позиции, «октава выше/ниже».
4. Правка нот и точность каждого модуля.
5. Проигрывание по кругу, сохранение соло с названием.

## Для разработчика
- `npm install`, `npm run dev` — локальный запуск, `npm test` — проверка нарезки на ноты,
  `npm run build` — сборка в `dist/`.
- Публикация: GitHub Actions (`.github/workflows/deploy.yml`) на GitHub Pages при пуше в `main`.
- Модули распознавания реализуют общий интерфейс `Transcriber` (`src/pitch/types.ts`).
  Нарезка кривой высоты на ноты — `src/pitch/segment.ts` (общая для SwiftF0 и pitchy).

## Сторонние компоненты и лицензии
- SwiftF0 — модель и код, MIT, © Lars Nieradzik, https://github.com/lars76/swift-f0
  (модель: `public/models/swift-f0.onnx`, лицензия рядом).
- onnxruntime-web — MIT, © Microsoft.
- pitchy — MIT, © Ian Johnson, https://github.com/ianprime0509/pitchy
- basic-pitch — Apache-2.0, © Spotify AB, https://github.com/spotify/basic-pitch-ts
  (модель копируется из пакета в `public/models/basic-pitch/` при сборке, лицензия рядом).
- TensorFlow.js 3.21 (зависимость basic-pitch) — Apache-2.0, © Google.
- Preact — MIT.
- HTDemucs 6s (разделение песни на дорожки) — MIT, © Meta Platforms (Alexandre Défossez, Simon Rouard), https://github.com/facebookresearch/demucs. ONNX-версия с окном 3.9 с — https://huggingface.co/Andremi/audioweb-models (MIT). Модель (57 МБ) не хранится в репозитории: её скачивает сборка (scripts/fetch-demucs.mjs) и проверяет контрольную сумму.
