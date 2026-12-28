// The encoder of a recording (`record.rs`), run in a tab of its own that nobody sees, never in the
// page under test: it draws each picture of the page with the agent's pointer and the step's name on
// it, and turns that into video with the browser's own encoder.
(width, height, bar) => {
  const canvas = new OffscreenCanvas(width, height + bar);
  const ctx = canvas.getContext("2d", { alpha: false });
  let out = [];
  let failed = null;
  let config = null;
  let picture = null;
  let keyAt = -Infinity;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig?.description) config = meta.decoderConfig.description;
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      out.push({ key: chunk.type === "key", at: Math.round(chunk.timestamp / 1000), data: data.toBase64() });
    },
    error: (e) => { failed = e; },
  });

  const drain = () => {
    if (failed) throw failed;
    const done = { chunks: out, config: config && new Uint8Array(config).toBase64() };
    out = [];
    return done;
  };

  const draw = ({ caption, pointer }) => {
    ctx.fillStyle = "#1b1b1f";
    ctx.fillRect(0, 0, width, height + bar);
    if (picture) {
      const scale = Math.min(width / picture.width, height / picture.height);
      const [w, h] = [picture.width * scale, picture.height * scale];
      const [x, y] = [(width - w) / 2, (height - h) / 2];
      ctx.drawImage(picture, x, y, w, h);
      if (pointer) {
        // The pointer comes in shares of the page's size.
        const [px, py, s] = [x + pointer.x * w, y + pointer.y * h, bar / 36];
        if (pointer.pressed) {
          ctx.beginPath();
          ctx.arc(px, py, 18 * s, 0, 2 * Math.PI);
          ctx.fillStyle = "rgba(255, 90, 60, .35)";
          ctx.fill();
          ctx.lineWidth = 3 * s;
          ctx.strokeStyle = "rgb(255, 90, 60)";
          ctx.stroke();
        }
        const arrow = new Path2D("M0 0 L0 17 L4.5 13 L7.5 20 L10.5 18.7 L7.5 12 L13 12 Z");
        ctx.save();
        ctx.translate(px, py);
        ctx.scale(s, s);
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = "#fff";
        ctx.stroke(arrow);
        ctx.fillStyle = "#111";
        ctx.fill(arrow);
        ctx.restore();
      }
    }
    ctx.fillStyle = "#f2f2f5";
    ctx.font = `${Math.round(bar * 0.42)}px system-ui, sans-serif`;
    ctx.textBaseline = "middle";
    ctx.fillText(caption, bar * 0.4, height + bar / 2, width - bar * 0.8);
  };

  globalThis.recorder = {
    /**
     * Picks the format; H.264 plays everywhere, VP9 is for a Chrome without it. In software where Chrome
     * can: a Mac's own encoder was seen to take 10 seconds and more to hand over a dozen last pictures.
     */
    async start() {
      const pixels = width * (height + bar);
      const common = { width, height: height + bar, bitrate: Math.min(4e6, Math.max(6e5, pixels * 1.5)), framerate: 15, latencyMode: "realtime" };
      const formats = [];
      for (const hardwareAcceleration of ["prefer-software", "no-preference"]) {
        for (const codec of ["avc1.640033", "avc1.4d0033", "avc1.42e033"]) formats.push({ codec, hardwareAcceleration });
      }
      for (const { codec, hardwareAcceleration } of [...formats, { codec: "vp09.00.50.08" }]) {
        const wanted = { ...common, codec, hardwareAcceleration, ...(codec.startsWith("avc1") && { avc: { format: "avc" } }) };
        if ((await VideoEncoder.isConfigSupported(wanted)).supported) {
          encoder.configure(wanted);
          return codec;
        }
      }
      throw new Error("this Chrome has no video encoder");
    },
    /** Add what the page shows at `at` ms (`jpeg` only when it changed). Returns what is encoded so far. */
    async add(at, jpeg, overlay) {
      if (jpeg) {
        picture?.close();
        picture = await createImageBitmap(new Blob([Uint8Array.fromBase64(jpeg)], { type: "image/jpeg" }));
      }
      draw(overlay);
      const frame = new VideoFrame(canvas, { timestamp: at * 1000 });
      const keyFrame = at - keyAt >= 5000;
      if (keyFrame) keyAt = at;
      encoder.encode(frame, { keyFrame });
      frame.close();
      return drain();
    },
    async finish() {
      await encoder.flush();
      return drain();
    },
  };
  return globalThis.recorder.start();
}
