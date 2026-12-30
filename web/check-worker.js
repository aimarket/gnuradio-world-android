// Shared by both of check.html's tests: "ping" is the 24-worker /
// Atomics test; "compute" is the 1-vs-4 thread timing test (plain JS
// busy-work, not WASM -- this page checks the browser's threading, not GNU
// Radio itself).
self.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === 'ping') {
    const i32 = new Int32Array(msg.sab);
    const res = Atomics.wait(i32, msg.index, 0, 4000);
    postMessage({ type: 'pong', index: msg.index, res });
  } else if (msg.type === 'compute') {
    let sum = 0;
    for (let i = msg.start; i < msg.end; i++) sum += i * i;
    postMessage({ type: 'computeDone', sum });
  }
};
