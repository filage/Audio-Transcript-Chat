# Примеры для «Эха»

Источник — [leshinsky/ru-youtube-diarization](https://huggingface.co/datasets/leshinsky/ru-youtube-diarization). В карточке набора указана лицензия [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0). Звуковые фрагменты нарезаны и перекодированы в моно MP3, 24 кГц, 80 кбит/с. JSON содержит результат локальной обработки Whisper Medium и ECAPA, возможны ошибки и пропуски. Короткие сводки подготовлены вручную.

| Файл | Исходная дорожка | Интервал |
| --- | --- | --- |
| voices | movie_podcast.wav | 12:50–15:50 |
| casting | movie_podcast.wav | 26:20–27:20 |
| festival | movie_podcast.wav | 02:30–03:30 |
| numbers | astrology.wav | 56:05–57:05 |

POST /api/chats/examples добавляет независимые транскрипты в рабочую область. Повторный вызов пропускает существующие примеры. Для повторного распознавания можно выбрать любой MP3 из этой папки в форме добавления записи.
