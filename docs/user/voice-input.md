# Voice input

Dictate into a thread, a comment or a desktop browser annotation. Stop recording to review the transcript in your draft.

## Choose where audio goes

On web and desktop, choose a destination in **Settings → Voice → Transcribe with** before you record.

- **On this Mac (Apple Speech)** keeps audio on your Mac. It requires macOS 26 or later. Apple Speech handles silence itself. Filler removal is unavailable. Your dictionary applies during cleanup only.
- **A connected environment** transcribes audio on that host over your authenticated connection. It discards the audio after transcription. CoCode never switches to another host automatically.
- **OpenAI, Grok Voice Transcribe and OpenRouter** receive audio through the environment you choose. Configure an API key or [secret reference](./secrets.md) on that environment. With OpenRouter, you can choose a transcription model. CoCode requests zero data retention.

Choose **Off** to disable voice input on this device.

On iOS 26 or later, CoCode uses on-device transcription by default. The first use can download a speech model for offline use. To use a paired environment or cloud provider, open **Settings → Voice → Transcribe on**. Turn off **Enable dictation** to cancel a recording and hide the microphone on this device. Your destination stays the same when you turn dictation back on.

## Set up a local transcription model

Choose an environment in **Settings → Voice**. Review the suggested model and its size before you select **Download**.

Open **Advanced** to browse models by language. Select **Use model** for an installed model. CoCode can reuse files from Handy or the Hugging Face cache. On web and desktop, **Use existing** links a model file on the environment. CoCode cannot use Core ML, ONNX or MLX builds here.

Under **Advanced**, you can also configure streaming transcription, hardware and the idle unload timeout. **Auto** tries the CPU once if the GPU fails.

## Dictate and shortcuts

Press the microphone to start. Press **Stop voice input** to put the transcript in the original draft. You can switch threads or open Settings while you record. If you discard that draft or the destination disconnects, CoCode cancels dictation.

To submit when transcription finishes, select **Send**, **Save**, **Comment** or **Submit** while recording. On iOS, press and hold **Stop voice input** to cancel. If you leave the thread, CoCode cancels the pending send.

On web and desktop, use `mod+shift+d` to start or stop dictation. Press `Esc` to discard the recording. Choose **Auto**, **Hold** or **Toggle** in **Settings → Voice → Advanced → Dictation shortcut**. You can change the shortcut in [Keybindings](./keybindings.md).

## Improve recognition and cleanup

Choose a language or **Auto** in **Settings → Voice**. Under **Advanced**, you can enable **Translate to English** on supported models, filter silence and remove filler words.

Add names and spelling corrections to your personal or project dictionary under **Advanced**. Project entries take priority. The combined limit is 100 entries.

**Clean up transcripts** is off by default. It sends the transcript and nearby draft text to your [text generation model](./text-generation.md) or your chosen cleanup model. The model receives no audio. Under **Advanced**, you can change the instructions and the **Correction cue**, such as "scratch that". Press **Skip** during cleanup to insert the original transcript.

## Microphones and testing

Rank microphones in **Settings → Voice → Advanced**. CoCode uses the first connected microphone in the list.

On web and desktop, **Test microphone** plays back ten seconds of audio locally without transcription. **Test model** previews the transcript without cleanup.

Browser recording requires HTTPS or `localhost`. Use the desktop app for remote servers that use plain HTTP.
