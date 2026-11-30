// Captures microphone PCM at the provider's rate and plays 24 kHz replies.
export function downsampleToPcm16(input: Float32Array, inputRate: number, outputRate = 16_000) {
  if (outputRate > inputRate) throw new Error("The output sample rate must not exceed the input rate.");

  const ratio = inputRate / outputRate;
  const output = new ArrayBuffer(Math.floor(input.length / ratio) * 2);
  const view = new DataView(output);

  for (let index = 0; index < output.byteLength / 2; index += 1) {
    const start = Math.floor(index * ratio);
    const end = Math.max(start + 1, Math.floor((index + 1) * ratio));
    let total = 0;
    for (let sample = start; sample < end && sample < input.length; sample += 1) total += input[sample];
    const value = Math.max(-1, Math.min(1, total / (end - start)));
    view.setInt16(index * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
  }

  return output;
}

export type CallAudio = {
  close: () => Promise<void>;
  play: (pcm: ArrayBuffer, itemId: string) => void;
  stopPlayback: () => { id: string; playedMs: number } | null;
};

export async function createCallAudio(
  onMicrophoneAudio: (pcm: ArrayBuffer) => void,
  onPlaybackIdle: () => void,
  inputSampleRate: number,
): Promise<CallAudio> {
  const context = new AudioContext();
  let stream: MediaStream;
  try {
    await context.resume();
    await context.audioWorklet.addModule("/pcm-capture-worklet.js");
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { autoGainControl: true, echoCancellation: true, noiseSuppression: true },
    });
  } catch (error) {
    await context.close();
    throw error;
  }

  const source = context.createMediaStreamSource(stream);
  const capture = new AudioWorkletNode(context, "carely-pcm-capture", { numberOfOutputs: 0 });
  const playing = new Set<AudioBufferSourceNode>();
  let nextStartTime = 0;
  let audioItem: { id: string; startedAt: number } | null = null;

  capture.port.onmessage = (event: MessageEvent<Float32Array>) => {
    onMicrophoneAudio(downsampleToPcm16(event.data, context.sampleRate, inputSampleRate));
  };
  source.connect(capture);

  function stopPlayback() {
    const interrupted = audioItem && playing.size ? {
      id: audioItem.id,
      playedMs: Math.max(0, Math.floor((context.currentTime - audioItem.startedAt) * 1000)),
    } : null;
    audioItem = null;
    for (const node of playing) node.stop();
    playing.clear();
    nextStartTime = context.currentTime;
    return interrupted;
  }

  return {
    play(pcm, itemId) {
      const view = new DataView(pcm);
      const sampleCount = Math.floor(view.byteLength / 2);
      if (!sampleCount) return;

      const buffer = context.createBuffer(1, sampleCount, 24_000);
      const channel = buffer.getChannelData(0);
      for (let index = 0; index < sampleCount; index += 1) {
        channel[index] = view.getInt16(index * 2, true) / 0x8000;
      }

      const node = context.createBufferSource();
      node.buffer = buffer;
      node.connect(context.destination);
      node.onended = () => {
        if (playing.delete(node) && !playing.size) onPlaybackIdle();
      };
      const startAt = Math.max(context.currentTime + 0.02, nextStartTime);
      if (audioItem?.id !== itemId) audioItem = { id: itemId, startedAt: startAt };
      node.start(startAt);
      nextStartTime = startAt + buffer.duration;
      playing.add(node);
    },
    stopPlayback,
    async close() {
      stopPlayback();
      source.disconnect();
      capture.disconnect();
      stream.getTracks().forEach((track) => track.stop());
      await context.close();
    },
  };
}
