import workletUrl from "./pcmWorklet.ts?worker&url";

import { SAMPLE_RATE, type Channel } from "./channel";

export type { Channel };

export interface CaptureOptions {
  /** Capture the call's audio as the interviewer. When false, the mic is the "room" channel. */
  system: boolean;
  /** "loopback": the host supplies system audio. "share": the browser asks the user to pick a tab. */
  systemMode: "loopback" | "share";
  /** Capture the microphone (as "you" with system audio, or as "room" without). */
  mic: boolean;
  micDeviceId: string;
}

export interface CaptureHandlers {
  onFrame(channel: Channel, samples: Float32Array): void;
  onLevel(channel: Channel, rms: number): void;
  /** A stream ended on its own, e.g. the user clicked "Stop sharing". */
  onEnded(channel: Channel): void;
}

export class CaptureError extends Error {
  constructor(
    message: string,
    readonly channel: Channel,
  ) {
    super(message);
  }
}

export class AudioCapture {
  private context: AudioContext | null = null;
  private streams: MediaStream[] = [];
  private nodes: AudioNode[] = [];

  /** Starts every requested source. Returns the channels that are live. */
  async start(options: CaptureOptions, handlers: CaptureHandlers): Promise<Channel[]> {
    await this.stop();
    const context = createContext();
    this.context = context;
    await context.audioWorklet.addModule(workletUrl);
    const sink = context.createGain();
    sink.gain.value = 0;
    sink.connect(context.destination);

    const live: Channel[] = [];
    try {
      if (options.system) {
        const stream = await this.systemStream(options.systemMode);
        this.attach(stream, "interviewer", sink, handlers);
        live.push("interviewer");
      }
      if (options.mic) {
        const channel: Channel = options.system ? "you" : "room";
        const stream = await this.micStream(options.micDeviceId, channel);
        this.attach(stream, channel, sink, handlers);
        live.push(channel);
      }
    } catch (error) {
      await this.stop();
      throw error;
    }
    if (context.state === "suspended") await context.resume();
    return live;
  }

  async stop(): Promise<void> {
    for (const node of this.nodes) node.disconnect();
    this.nodes = [];
    for (const stream of this.streams) for (const track of stream.getTracks()) track.stop();
    this.streams = [];
    const context = this.context;
    this.context = null;
    if (context && context.state !== "closed") await context.close();
  }

  private attach(stream: MediaStream, channel: Channel, sink: AudioNode, handlers: CaptureHandlers) {
    const context = this.context!;
    this.streams.push(stream);
    const source = context.createMediaStreamSource(stream);
    const tap = new AudioWorkletNode(context, "swiftcue-pcm-tap", { numberOfInputs: 1, numberOfOutputs: 1 });
    tap.port.onmessage = (event: MessageEvent<{ samples: Float32Array; rms: number }>) => {
      handlers.onLevel(channel, event.data.rms);
      handlers.onFrame(channel, event.data.samples);
    };
    source.connect(tap);
    tap.connect(sink);
    this.nodes.push(source, tap);
    for (const track of stream.getAudioTracks()) {
      track.addEventListener("ended", () => handlers.onEnded(channel));
    }
  }

  private async micStream(deviceId: string, channel: Channel): Promise<MediaStream> {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (error) {
      throw new CaptureError(micMessage(error), channel);
    }
  }

  private async systemStream(mode: "loopback" | "share"): Promise<MediaStream> {
    let stream: MediaStream;
    try {
      // Video is required by the API. The desktop host answers with loopback audio and no picker.
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: mode === "share" ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : true,
        ...(mode === "share" ? { systemAudio: "include", preferCurrentTab: false } : {}),
      } as DisplayMediaStreamOptions);
    } catch (error) {
      throw new CaptureError(
        mode === "share"
          ? "Sharing was cancelled. Pick the meeting tab and turn on “Share tab audio”."
          : `System audio could not be captured. ${errorText(error)}`,
        "interviewer",
      );
    }
    // Only the audio is used. Stop the picture right away.
    for (const track of stream.getVideoTracks()) {
      track.stop();
      stream.removeTrack(track);
    }
    if (stream.getAudioTracks().length === 0) {
      throw new CaptureError(
        mode === "share"
          ? "No audio was shared. Share the meeting tab again and turn on “Share tab audio”."
          : "No system audio device was found. Check that Windows has an output device.",
        "interviewer",
      );
    }
    return stream;
  }
}

/**
 * SwiftCue only listens, so the context renders to no output device ("none" sink).
 * Its clock then runs in real time even on a PC with no speakers or over Remote Desktop,
 * where a normal context can run on a fake, much faster clock and starve the capture.
 */
function createContext(): AudioContext {
  const options = { sampleRate: SAMPLE_RATE, latencyHint: "interactive" as const };
  try {
    return new AudioContext({ ...options, sinkId: { type: "none" } } as AudioContextOptions);
  } catch {
    return new AudioContext(options);
  }
}

function micMessage(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError") return "Microphone access was blocked. Allow it and try again.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "The chosen microphone was not found. Pick another one in Settings.";
  if (name === "NotReadableError") return "The microphone is in use by another app.";
  return `The microphone could not be opened. ${errorText(error)}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "";
}
