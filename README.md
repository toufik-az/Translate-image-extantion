# Manga Translator

[![Download for Firefox](docs/download-firefox.svg)](https://github.com/toufik-az/Translate-image-extantion/releases/latest/download/manga-translator.xpi)

Mozilla-signed extension · Firefox 140+ on desktop · [Installation instructions](#install-in-firefox) · [Release notes](https://github.com/toufik-az/Translate-image-extantion/releases/latest)

Manga Translator is a Firefox extension for reading manga and webtoons in another language. It finds text inside images and places the translation over the speech bubbles. You can also switch to a reading panel if you prefer a plain text view.

English, French, and Arabic text recognition works out of the box. Japanese, Korean, Chinese, and a multilingual mode are available too, with language files downloaded on first use. Translation requires an internet connection.

## Screenshots

These Firefox screenshots show automatic translation on original sample pages. The extension recognized the dialogue locally and sent the text to Google Translate.

| Vertical Japanese | Automatic Arabic translation |
| --- | --- |
| ![Three Japanese speech bubbles](docs/screenshots/vertical-ja.png) | ![The same bubbles translated into Arabic](docs/screenshots/vertical-ar.png) |

| English | Automatic Arabic translation |
| --- | --- |
| ![Three English speech bubbles](docs/screenshots/auto-original.png) | ![English sample automatically translated into Arabic](docs/screenshots/auto-arabic.png) |

Choose **Translate this page** for a single tab or **Auto-translate this site** for future visits. The address below the switch identifies the site.

<img src="docs/screenshots/popup.png" alt="Japanese to Arabic with site auto-translation enabled on the local sample reader" width="320">

<details>
<summary>See the French translation</summary>

![The sample page translated into French](docs/screenshots/translation-fr.png)

</details>

## Install in Firefox

1. [Download the signed manga-translator.xpi](https://github.com/toufik-az/Translate-image-extantion/releases/latest/download/manga-translator.xpi). If Firefox offers to install it, review the permissions and confirm.
2. If the file downloads instead, open `about:addons` in Firefox, click the gear icon, choose **Install Add-on From File** and select the downloaded XPI.
3. Open or refresh a chapter, click the extension icon, and choose **Translate from** and **Translate to**.
4. Turn on **Translate this page** for the current tab or **Auto-translate this site** for matching tabs and future visits.

**To update**, download the latest XPI from the same link and install it over the previous version. This GitHub release requires manual updates.

The site choice stays on this device and overrides the all-sites default in Advanced settings. Pause a single tab with **Translate this page**. Resetting preferences removes all site choices.

For an English chapter you want to read in Arabic, choose English as the source and Arabic as the target. Choosing a specific source language is usually faster and more reliable than the multilingual option.

## While you're reading

The extension reads two images at once by default. In **Advanced settings → Pages processed at once**, choose one to reduce memory usage or three for more parallel processing. Each worker loads its own OCR model. Jump+ processes the visible spread. Other readers prioritize visible images and prepare up to five more while you read. You can sit on the same page and let it catch up. If you jump ahead during a fight scene, the queue moves to your new position after the current image finishes processing.

The buffer follows your reading position. It stops after those five images until you scroll farther. Images must already exist in the page; the extension picks up newly added chapter images as they appear.

- **In-place** puts translations over each detected speech region. Hover to peek at the original. Click a translation to enlarge it. Choose **Correct original text** to fix a recognition error and translate that bubble again. Corrections last for the current view.
- **Reading panel** shows the image's translations in a text card, with the original text available underneath.
- **Show original** hides the translations. The round buttons on an image let you toggle that image or read it again.
- **Select image or area** lets you drag around a visible image or bubble, even when automatic detection finds nothing. Press Escape to cancel.

If an image request fails, the popup shows the error and offers **Retry failed images**. Advanced settings has controls for text size, colors, translation services, and automatic translation on new pages.

## Recognition and translation

Text recognition runs in your browser using Tesseract. English, French, and Arabic models are included in the repository. Other language models download from `tessdata.projectnaptha.com` when needed.

Image processing stays in the browser. The recognized text goes to the translation service you choose: Google Translate, MyMemory, or LibreTranslate. You can use your own LibreTranslate server and API key. Preferences and cached translations are stored by the extension.

Firefox requests consent for website content and browsing information used by image requests. Sending a LibreTranslate API key needs a separate optional permission, requested when you save it in Advanced settings. See the [privacy policy](PRIVACY.md) for the data sent to each service and how to clear saved data.

For Japanese, the Google option groups up to eight nearby text regions per request in reading order. If the number of returned lines changes, the extension retries each region separately.

The default Google Translate endpoint is unofficial and may stop working or limit requests. MyMemory has usage quotas, and LibreTranslate services may require an API key. The extension reports service errors rather than switching providers automatically.

## What can still go wrong

Small lettering, unusual fonts, rotated text, sound effects, and busy backgrounds can confuse the OCR. Text split across separate image files can also lose context. Selecting a missed bubble often helps, but recognition won't always match Google Lens. Vertical Japanese text recognition is experimental.

On [Shonen Jump+](https://shonenjumpplus.com/episode/17106567254445541090), choose **Japanese** as the source and leave **Recognize vertical Japanese text** enabled. The extension reads the visible page canvases as you turn pages. On other sites it scans image elements. Use **Select image or area** for canvas readers and CSS backgrounds that it misses. Cropped or transformed images can also affect translation placement.

## Build a package

With Python 3 and Node.js installed, run:

```sh
npm run package
```

This creates `dist/manga-translator-3.2.0.xpi` with the extension code and OCR files. The package still needs Mozilla signing for permanent Firefox installation. You can load `manifest.json` directly while developing; the extension doesn't need an npm install.

The extension ID in `manifest.json` identifies this project to Firefox and Mozilla's signing service. Keep it unchanged when submitting updates. For an existing submission, use its **Upload a New Version** action rather than creating another add-on.

For development, open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and select `manifest.json`. Firefox removes temporary extensions on restart.

For a release, [submit the built XPI to Mozilla for signing](https://extensionworkshop.com/documentation/publish/submitting-an-add-on/). Attach the signed file to the latest GitHub release as `manga-translator.xpi` so the download button keeps working.

## Regression checks

Run `npm test` for the local JavaScript tests. After building the XPI, run `python tests/firefox_auto.py` with Firefox, geckodriver and Selenium installed. The integration test uses a temporary profile and sends sample dialogue to Google Translate, with MyMemory as a fallback if no translation is returned. It saves screenshots under `.test-artifacts`.

## License

The extension uses the [MIT license](LICENSE). Bundled Tesseract files and language data keep their upstream licenses; see [libs/LICENSE-tesseract.txt](libs/LICENSE-tesseract.txt) and [libs/README.md](libs/README.md).
