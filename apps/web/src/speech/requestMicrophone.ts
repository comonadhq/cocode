export async function openMicrophone(microphoneId: string, signal?: AbortSignal) {
  const open = async () => {
    signal?.throwIfAborted();
    const constraints = { audio: microphoneId ? { deviceId: { exact: microphoneId } } : true };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      const name = typeof error === "object" && error !== null && "name" in error ? error.name : "";
      if (!microphoneId || (name !== "OverconstrainedError" && name !== "NotFoundError")) {
        throw error;
      }
      signal?.throwIfAborted();
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }
    if (signal?.aborted) {
      stream.getTracks().forEach((track) => track.stop());
      signal.throwIfAborted();
    }
    return stream;
  };

  try {
    return await open();
  } catch (error) {
    signal?.throwIfAborted();
    const bridge = window.desktopBridge;
    if (
      !(error instanceof DOMException) ||
      (error.name !== "NotReadableError" && error.name !== "NotFoundError") ||
      bridge?.getClientPlatform() !== "linux" ||
      !(await bridge.restartAudioService?.().catch(() => false))
    ) {
      throw error;
    }
    return open();
  }
}
