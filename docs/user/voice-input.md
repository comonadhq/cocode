# Voice input

Press the microphone or `mod+shift+d` on web or desktop to dictate into a thread, a comment, or a desktop browser annotation. **Stop** lets you review the draft. **Send** finishes and submits immediately. `Escape` discards. Browser recording needs HTTPS or `localhost`; use the desktop app for remote HTTP hosts.

## Choose where audio goes

Open **Settings → Voice → Transcribe with** (**Transcribe on** on iOS):

- **On device**: iOS 26+ defaults to on-device recognition (first use may download a speech model for offline use). macOS 26+ desktop also offers **On this Mac (Apple Speech)** (filler removal is unavailable; your dictionary applies during cleanup only).
- **Connected environment**: Select the machine and download a model there (**Use existing** links a local file or reuses Handy / Hugging Face cache; Core ML, ONNX, and MLX builds aren't supported). The host discards audio after transcription and won't silently switch hosts. M4A recordings need FFmpeg on the host's `PATH`.
- **Cloud**: Configure an API key or [secret reference](./secrets.md) on the environment to forward audio to OpenAI, Grok Voice Transcribe, OpenRouter (requests zero data retention), or ElevenLabs.

**Clean up transcripts** is off by default; turning it on sends the transcript and surrounding draft (never audio) to a [text generation model](./text-generation.md), even after local dictation.

## Send a recording

Enable **Raw audio** for compatible models, or attach an existing `.wav` or `.m4a` file. Recordings upload as soon as attached, skip transcription, and remain in sent messages. Other models still dictate. Codex needs a CLI connection for audio. [Antigravity](./providers-antigravity.md#skills-and-attachments) allows 20 MiB per audio file. [ACP Registry and local ACP agents](./providers-acp.md) that advertise audio prompts receive up to 10 MiB of WAV per message (CoCode converts M4A/AAC to WAV when FFmpeg is available on the host).

## Troubleshooting

Under **Settings → Voice → Advanced**, use **Test microphone** for 10-second local playback, **Test model** to preview raw transcription, check microphone priority, choose **Models → Use model** after downloading, or use **Unload now** (**Model memory** on iOS) to free memory when idle. Add unusual terms to your personal or project dictionary (up to 100 combined entries). To hide the microphone, turn off both transcription and raw audio, or disable **Enable dictation** on mobile.
