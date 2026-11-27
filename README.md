# Voice Reader

Reads PDFs aloud in a natural voice, on iPhone and Android. Free, private (nothing leaves the
phone), and works offline after the first use. Installable from the browser: no App Store,
no Play Store, no fees.

## Features

- **Natural voice** using [Kokoro](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX), an
  open-source voice model that runs on the phone. There are 8 voices (US and UK). The phone's
  built-in voice is the low-power fallback.
- **Smart cleanup without AI cost.** It skips running headers, footers, page numbers, footnote
  markers and `[12]`-style citations. It reads two-column pages in order, rejoins words split
  across lines, and finds headings, lists, captions and tables.
- **Speaks like a person.** "5 km" becomes "5 kilometers", "e.g." becomes "for example", "$5.2M"
  becomes "5.2 million dollars", FBI is spelled out but NASA is said as a word, and links are
  shortened to "example dot com". Headings and paragraphs get natural pauses.
- **Tables** are described briefly ("a table with 3 rows and 3 columns: …"). Tap one to hear every row.
- **Reference lists** are skipped by default, with one tap to hear them.
- **Key points mode** reads only the most important sentences of each section.
- **Ask the document** by typing or speaking a question. It finds where the document answers it
  and reads that part aloud. Asking "summarize this" gives a quick summary.
- **Scanned PDFs** (photos of pages) are recognized on the phone with Tesseract. This runs once
  per document, and the same cleanup (headers, page numbers, headings) applies.
- **Smart answers (beta, opt-in).** A small AI model (Qwen2.5 0.5B, about 0.5 GB, downloaded
  once) runs on the phone. It turns the passages the search found into a short spoken answer and
  can explain the current part in simple words. It runs only when you ask, sees only a few short
  passages, caches its answers, and unloads after 2 idle minutes.
- Chapters from the PDF outline or detected headings, highlighted text that follows the voice,
  tap any sentence to jump to it, 0.8–2× speed, lock-screen controls, and it remembers where
  you stopped.

## How it saves battery

| Technique | Effect |
|---|---|
| Rules first, models only when needed | Cleanup, key points and search are plain code that runs in milliseconds |
| Burst-then-sleep buffering | Prepares about 40 s of audio, stops, and refills only when under ~13 s, so the processor can idle |
| Nothing while paused | Pausing stops all voice work |
| Audio cache (250 MB, oldest removed first) | Replaying or going back costs nothing |
| Speed changes via playback rate | Changing speed never re-generates audio |
| Adaptive engine | Uses the graphics chip when it has one. Switches to the phone voice when the battery is under 15%, or when the phone can't keep up with real time |
| Cheap search first, AI second | The language model never reads the whole document, only the 3 passages search found |
| Lazy loading, auto-unload | The model loads only when you press play, and unloads after 4 idle minutes or when the app is in the background |
| Multi-threading (`_headers`) | The voice finishes each sentence sooner, so the phone gets back to sleep faster |

The **Settings → Voice and battery** menu has four options: Auto, Best quality, Balanced and
Battery saver.

## Put it on your phone

You need to host the built app once. It's free:

1. Go to [Cloudflare Pages](https://pages.cloudflare.com), choose **Create → Pages → Connect to
   Git**, and pick this repository. This works with private repositories.
2. Use these build settings: root directory `voice-reader`, build command `npm run build`, output
   directory `dist`.
3. Open the `*.pages.dev` link in **Safari** on your iPhone, then tap **Share → Add to Home
   Screen**. On Android, open it in Chrome and choose **Install app**.

The first time you press play, the voice downloads once (about 90 MB), so use Wi-Fi for that.

## Develop

```bash
npm install          # .npmrc skips a native postinstall the browser app doesn't need
npm run dev          # http://localhost:5173
npm test             # unit tests: PDF layout, speech rules, buffering, power planning, search
npm run build && npm run e2e   # real-browser test (voice and AI models replaced by fakes; OCR is real)
npm run fixtures     # regenerate test PDFs (needs Python + reportlab)
```

## Code map

- `src/text/layout.ts`: PDF geometry to reading-order blocks (columns, headers, tables, headings)
- `src/text/speakable.ts`: rewrites text the way a person would say it
- `src/text/segment.ts`: sentences, voice-sized chunks, pauses, chapters
- `src/power/power.ts`: device detection and voice/battery plan
- `src/player/`: burst buffering and the player (natural and phone voice, lock-screen controls)
- `src/tts/`: Kokoro worker, phone voice, WAV encoding
- `src/smart/`: key points (TF-IDF), ask-the-document (BM25), and the optional on-device language model
- `src/pdf/ocr.ts`: on-device text recognition for scanned pages
- `src/store/db.ts`: library, progress and audio cache in IndexedDB

## What still needs testing on a real phone

The automated tests cover the whole app in a real browser engine, but the voice model and the
language model are replaced by stand-ins there, because the test machine can't download them.
On your phone, check:

- the natural voice's speed. Auto switches to the phone voice by itself if the phone is too slow.
- listening with the screen locked. iOS may pause web apps in the background; the app prepares
  audio ahead to cover this.
- smart answers on older iPhones, which may not have enough memory for the 0.5 GB model.
