// Keep the address alive only as long as its drawer. Old hosts and servers
// return the original bytes instead and keep using a normal Blob URL.
export function playbackAddress(response, signal, fetchImpl, nonce) {
  const path = response.headers.get("x-formicand-playback");
  if (!nonce || !/^\/desktop\/playback\/[a-f0-9]{64}$/.test(path)) return;
  const release = () => {
    void fetchImpl(path, {
      method: "DELETE",
      headers: { "x-formicand-desktop-nonce": nonce }
    }).catch((error) => console.warn("Playback cleanup failed", error.name));
  };
  if (signal.aborted) release();
  else signal.addEventListener("abort", release, { once: true });
  return path;
}
