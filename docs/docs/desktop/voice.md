# Voice

You can dictate messages and have replies read aloud. Speech is processed on your Mac by [Kesha Voice Kit](https://github.com/drakulavich/kesha-voice-kit), which Keryx does not include; you install it from Settings.

## Set it up

1. Open **Settings → Integrations → Voice**. It lists the parts: the `kesha` command, the speech models and voices, and pause detection.
2. Install what is missing with the button beside each part. The output shows as it runs, and you can cancel a step.
3. The microphone and speaker buttons appear beside the message box once `kesha` is found.

Kesha 2.11 and later install on macOS 15 or later only. On an older macOS the install buttons are off, and what is already installed keeps working. When npm has a newer version, the row of the command offers **Update to x.y.z**.

## Dictate

Press the microphone button and speak; press it again to finish. You send the message yourself. Dictation needs Apple silicon, and macOS asks for microphone access the first time.

With pause detection installed, each phrase is written down at the pause that ends it. Nothing is heard while a phrase is being written, so wait for "Listening" before the next one. Without it, the whole text appears when you finish. The first recording after an install takes about 20 seconds to start.

## Hear replies

- The **speaker button beside the message box** is off by default. Turned on, it reads the end of every finished turn.
- The **speaker button under a turn** reads that turn once.

A longer reply is not read word for word: the session's model first retells it in two to eight sentences, without code, paths or links. That is one more model request, and its tokens count for the session. The text stays under the turn as **Recap**. A short reply is read as written.

## Choose voices and speed

Under **Reading aloud and dictation** you choose a voice for Russian and one for everything else, or **Automatic**, which goes by the language of the text. The speed (0.8× to 1.5×) and the pause that ends a dictated phrase (0.6 to 2.5 seconds) are there too.

## Better recognition for more languages

Two optional models can be added once the engine is installed:

| Model | Languages | Size |
|---|---|---|
| **GigaAM** | Better Russian, and Belarusian, Kazakh, Uzbek and others. For voice notes sent to the assistant; live dictation uses the default model | About 790 MB with pause detection |
| **Cohere Transcribe** | Arabic, Chinese, Japanese, Korean, Vietnamese. Apple silicon only | About 530 MB |

## When a download fails

On a network that inspects secure connections, Kesha's downloader can refuse the certificate. The app then repeats the download through a local mirror that uses the certificates macOS trusts, and Kesha still checks every file. This path has not been tried in a released app yet.

In the assistant's Telegram topics, voice messages are written down with Kesha too.
