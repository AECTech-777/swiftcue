import type { CapturedImage } from "@swiftcue/shared";
import type { ScreenCapture } from "../platform";

/**
 * Browser screen capture: the user shares a screen, window or tab once (getDisplayMedia),
 * and each capture takes a fresh frame from that share until they stop sharing.
 */
export function shareScreenCapture(): ScreenCapture {
  let stream: MediaStream | null = null;
  const live = () => stream !== null && stream.getVideoTracks().some((track) => track.readyState === "live");

  return {
    mode: "share",
    listSources: async () => [],
    sharing: live,
    stopSharing() {
      stream?.getTracks().forEach((track) => track.stop());
      stream = null;
    },
    async capture() {
      if (!live()) {
        if (!navigator.mediaDevices?.getDisplayMedia) throw new Error("This browser can't share the screen. Use Chrome or Edge.");
        try {
          stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: false });
        } catch (error) {
          stream = null;
          const name = error instanceof DOMException ? error.name : "";
          throw new Error(
            name === "NotAllowedError"
              ? "Screen sharing was cancelled. Choose the screen, window or tab that shows the problem."
              : "The browser could not share the screen.",
          );
        }
      }
      return grabFrame(stream!);
    },
  };
}

/** Takes one frame from a video stream as a PNG. The caller owns (and stops) the stream. */
export async function grabFrame(stream: MediaStream): Promise<CapturedImage> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  try {
    await video.play();
    // Wait for a decoded frame; the first one can take a moment after sharing starts.
    for (let i = 0; i < 50 && (!video.videoWidth || video.readyState < 2); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    if (!video.videoWidth) throw new Error("The shared screen sent no picture.");
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")!.drawImage(video, 0, 0);
    return { dataUrl: canvas.toDataURL("image/png"), width: canvas.width, height: canvas.height };
  } finally {
    video.pause();
    video.srcObject = null;
  }
}
